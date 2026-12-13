// TASK-084 phases B and C: libp2p framing and peer-id check, the rtc-node client, mixed webview/rust media and the
// call window's `rust` contract. TASK-092: rtc-node protocol v3 (hello, grants, live framing), the audio downgrade, and
// the call window's `hostMedia` and local-node approval. Sockets, devices, codecs and the DOM are fakes: no rtc-node,
// camera or window.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  AUDIO_PROTOCOL,
  FRAME_MAX,
  KEY_REQUEST,
  VIDEO_PROTOCOL,
  createCallLibp2p,
  createPeerGate,
  detectCallVideo,
  fitFrame,
  nextGrab,
  packChunk,
  parseChunk,
  type CallVideoError,
} from "../src/callLibp2p.ts";
import type { CallDevices } from "../src/callDevices.ts";
import { createCallMedia, sdpHasVideo } from "../src/callMedia.ts";
import { RtcNode, helloParams, type RtcChannel } from "../src/rtcNode.ts";
import {
  chooseIncoming,
  getCallSettings,
  hostConfig,
  migrateCallSettings,
  outgoingLegs,
  setCallEngine,
  setCallTransportEnabled,
  type CallEngine,
  type CallMediaKind,
  type CallSettings,
  type CallTransport,
  type HostBackend,
} from "../src/calls.ts";
import { safeStorage } from "../src/storage.ts";

const settle = () => new Promise<void>((done) => setImmediate(done));
const g = globalThis as any;

// ---- framing ----

const chunk = (type: "key" | "delta", timestamp: number, data: number[]) =>
  packChunk({ type, timestamp, byteLength: data.length, copyTo: (into) => into.set(data) });

test("calls libp2p: a chunk survives the wire, also from inside a larger buffer", () => {
  for (const type of ["key", "delta"] as const) {
    const wire = chunk(type, 123_456_789, [1, 2, 3]);
    assert.equal(wire.length, 12);
    assert.equal(wire[0], type === "key" ? 1 : 2);
    const framed = new Uint8Array(4 + wire.length); // as rtc-node delivers it, after the channel id
    framed.set(wire, 4);
    const got = parseChunk(framed.subarray(4))!;
    assert.deepEqual([got.type, got.timestamp, [...got.data]], [type, 123_456_789, [1, 2, 3]]);
  }
});

test("calls libp2p: the shared test vector of contract 8 (the Rust engine checks the same bytes)", () => {
  const wire = chunk("key", 20_000, [1, 2, 3]);
  assert.deepEqual([...wire], [0x01, 0x40, 0xd3, 0x88, 0, 0, 0, 0, 0, 0x01, 0x02, 0x03]);
  const got = parseChunk(new Uint8Array([0x01, 0x40, 0xd3, 0x88, 0, 0, 0, 0, 0, 0x01, 0x02, 0x03]))!;
  assert.deepEqual([got.type, got.timestamp, [...got.data]], ["key", 20_000, [1, 2, 3]]);
});

test("calls libp2p: wrong type, empty, oversized or unusable chunks are dropped", () => {
  const ok = chunk("key", 1, [9]);
  assert.equal(parseChunk(new Uint8Array(0)), null);
  assert.equal(parseChunk(ok.subarray(0, 9)), null, "header only");
  for (const type of [0, 3, 255]) {
    const bad = ok.slice();
    bad[0] = type;
    assert.equal(parseChunk(bad), null, `type ${type}`);
  }
  for (const ts of [NaN, Infinity, -Infinity, 2 ** 53, 1e300]) assert.equal(parseChunk(chunk("key", ts, [9])), null, `ts ${ts}`);
  const max = new Uint8Array(512 * 1024);
  max[0] = 1;
  assert.ok(parseChunk(max));
  const over = new Uint8Array(512 * 1024 + 1);
  over[0] = 1;
  assert.equal(parseChunk(over), null);
});

// ---- peer-id check ----

const fakeChannel = (peer: string) => ({ peer, resets: 0, reset() { this.resets++; } });

test("calls libp2p: only the PeerId of the sealed signal gets through, held until it is known", () => {
  const accepted: string[] = [];
  const gate = createPeerGate<ReturnType<typeof fakeChannel>>((c) => accepted.push(c.peer));
  const [early, stranger] = [fakeChannel("bob"), fakeChannel("eve")];
  gate.offer(early);
  gate.offer(stranger);
  assert.deepEqual([accepted, early.resets, stranger.resets], [[], 0, 0]);
  gate.verify("bob");
  assert.deepEqual([accepted, early.resets, stranger.resets], [["bob"], 0, 1]);
  const [late, other] = [fakeChannel("bob"), fakeChannel("eve")];
  gate.offer(late);
  gate.offer(other);
  assert.deepEqual([accepted, other.resets], [["bob", "bob"], 1]);
});

test("calls libp2p: unverified channels held are capped, and an empty PeerId lets nobody in", () => {
  const accepted: string[] = [];
  const gate = createPeerGate<ReturnType<typeof fakeChannel>>((c) => accepted.push(c.peer));
  const channels = Array.from({ length: 10 }, () => fakeChannel("bob"));
  channels.forEach(gate.offer);
  assert.deepEqual(channels.map((c) => c.resets), [0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  gate.verify("");
  const unnamed = fakeChannel("");
  gate.offer(unnamed);
  assert.deepEqual(accepted, []);
});

// ---- rtc-node client ----

/** rtc-node's side of the WebSocket: answers requests, and `say` / `frame` push events and data. */
class FakeSocket {
  static last: FakeSocket;
  static refuse = false;
  /** The `ok` of hello: v3 nests our identity under `regular`. A function sees the request. */
  static hello: object | ((m: any) => object) = { regular: { peerId: "me", hint: "my-hint" } };
  /** Errors the next `register` requests get, in order (TASK-096: `protocol_taken`). */
  static registerErrors: { code?: string; message?: string }[] = [];
  url: string;
  protocol: string;
  requests: any[] = [];
  frames: Uint8Array[] = [];
  closed = false;
  failOpens = 0;
  private channels = 0;
  onopen?: () => void;
  onerror?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: unknown }) => void;

  constructor(url: string, protocol: string) {
    this.url = url;
    this.protocol = protocol;
    FakeSocket.last = this;
    queueMicrotask(() => (FakeSocket.refuse ? this.onerror?.() : this.onopen?.()));
  }
  send(data: string | Uint8Array) {
    if (typeof data !== "string") return void this.frames.push(data);
    const m = JSON.parse(data);
    this.requests.push(m);
    let reply: object = { ok: {} };
    if (m.op === "hello") reply = { ok: typeof FakeSocket.hello === "function" ? FakeSocket.hello(m) : FakeSocket.hello };
    if (m.op === "graph") reply = { ok: { svg: "<svg/>" } };
    if (m.op === "open") reply = this.failOpens-- > 0 ? { err: { message: "no route" } } : { ok: { ch: ++this.channels } };
    if (m.op === "register" && FakeSocket.registerErrors.length) reply = { err: FakeSocket.registerErrors.shift()! };
    queueMicrotask(() => this.say({ id: m.id, ...reply }));
  }
  say(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  frame(ch: number, body: Uint8Array) {
    const bytes = new Uint8Array(4 + body.length);
    new DataView(bytes.buffer).setUint32(0, ch);
    bytes.set(body, 4);
    this.onmessage?.({ data: bytes.buffer });
  }
  /** TASK-103: with `holdClose`, `close()` only starts the closing handshake; `finishClose()` is the socket's `close`
   *  event (also: the node closing the socket on its own). */
  static holdClose = false;
  close() {
    this.closed = true;
    if (!FakeSocket.holdClose) this.onclose?.();
  }
  finishClose() {
    this.onclose?.();
  }
  resets = () => this.requests.filter((r) => r.op === "reset").map((r) => r.ch);
  of = (op: string) => this.requests.filter((r) => r.op === op);
}
g.WebSocket = FakeSocket;
const V3 = "ws://127.0.0.1:1/v3";
const IDENTITY = { regular: { peerId: "me", hint: "my-hint" } };
const UI = "http://127.0.0.1:7700/approve/abc";
/** A challenge reply to hello; `rejected` when the token we sent is no good. */
const challenge = (rejected?: string) => () => ({ challenge: { ui: UI }, ...(rejected ? { rejected } : {}) });

test("calls libp2p: rtc-node client routes channels, spends credit and fails what is pending", async () => {
  const node = await RtcNode.connect(V3, { token: "t" });
  const ws = FakeSocket.last;
  assert.deepEqual([ws.url, ws.protocol, node.peerId, node.hint], [V3, "libp2p-rtc.v3", "me", "my-hint"]);

  const incoming: RtcChannel[] = [];
  await node.register("/p", (c) => incoming.push(c));
  ws.say({ ev: "incoming", ch: 7, peer: "bob", protocol: "/p" });
  ws.say({ ev: "incoming", ch: 8, peer: "bob", protocol: "/unknown" });
  assert.deepEqual([incoming.length, ws.resets()], [1, [8]]);

  const got: number[][] = [];
  incoming[0].addEventListener("message", (e) => got.push([...(e as CustomEvent<Uint8Array>).detail]));
  ws.onmessage!({ data: new Uint8Array([1, 2, 3]).buffer }); // too short for a channel id
  ws.frame(99, new Uint8Array([5]));
  ws.frame(7, new Uint8Array([4, 2]));
  assert.deepEqual(got, [[4, 2]]);

  const out = await node.open("bob", "/p");
  assert.equal(out.send(new Uint8Array([1])), false, "no credit yet");
  ws.say({ ev: "credit", ch: out.id, messages: 1 });
  assert.equal(out.send(new Uint8Array([1])), true);
  assert.equal(out.send(new Uint8Array([1])), false, "credit spent");
  assert.deepEqual([...ws.frames[0]], [0, 0, 0, out.id, 1]);

  const events: string[] = [];
  for (const e of ["closed", "eof"]) out.addEventListener(e, () => events.push(e));
  node.addEventListener("close", () => events.push("node"));
  ws.say({ ev: "eof", ch: out.id });
  const pending = node.request("slow");
  ws.onclose!();
  await assert.rejects(pending, /closed/);
  assert.deepEqual([events, out.closed, out.send(new Uint8Array([1]))], [["eof", "closed", "node"], true, false]);
});

test("calls libp2p: a node that refuses the socket is an error", async () => {
  FakeSocket.refuse = true;
  await assert.rejects(RtcNode.connect(V3, { token: "bad" }), /Cannot reach rtc-node/);
  FakeSocket.refuse = false;
});

test("calls libp2p v3: the exact hello of contract 6, the token as a grant and the scopes asked for", async () => {
  const window = await RtcNode.connect(V3, { token: "secret" });
  assert.deepEqual(FakeSocket.last.of("hello"), [
    { id: 1, op: "hello", version: 3, regular: { tor: true }, app: "Radica", scopes: { protocols: ["/radica/"], status: false }, auth: { token: "secret" } },
  ]);
  assert.equal(FakeSocket.last.url, V3, "the token never rides in the URL");
  assert.deepEqual([window.token, window.tokenRejected], [null, false]);
  window.close();

  const host = await RtcNode.connect(V3, { statusScope: true });
  assert.deepEqual(FakeSocket.last.of("hello")[0], { id: 1, op: "hello", ...helloParams(undefined, true) });
  assert.deepEqual([FakeSocket.last.of("hello")[0].auth, FakeSocket.last.of("hello")[0].scopes.status], [null, true]);
  assert.equal(await host.graph(), "<svg/>");
  host.close();
  assert.deepEqual(helloParams("", false).auth, null, "an empty token is no token");
});

test("calls libp2p v3: identity only from ok.regular; a v1-shaped reply is no identity", async () => {
  FakeSocket.hello = { peerId: "v1-style", hint: "h" };
  await assert.rejects(RtcNode.connect(V3, { token: "t" }), /no identity/);
  assert.equal(FakeSocket.last.closed, true, "the socket is closed again");
  FakeSocket.hello = { regular: { peerId: "me" }, token: "issued" };
  const node = await RtcNode.connect(V3, { token: "t" });
  assert.deepEqual([node.peerId, node.hint, node.token], ["me", "", "issued"]);
  node.close();
  FakeSocket.hello = IDENTITY;
});

test("calls libp2p v3: a challenge asks the user, and the grant brings a token and the identity", async () => {
  FakeSocket.hello = challenge();
  const asked: string[] = [];
  let ask!: () => void;
  const prompted = new Promise<void>((r) => (ask = r));
  const connecting = RtcNode.connect(V3, { statusScope: true, onPermission: (ui) => (asked.push(ui), ask()) });
  await prompted;
  assert.deepEqual(asked, [UI]);
  FakeSocket.last.say({ ev: "auth", granted: true, token: "granted-token", hello: { regular: { peerId: "approved", hint: "ah" } } });
  const node = await connecting;
  assert.deepEqual([node.peerId, node.hint, node.token, node.tokenRejected], ["approved", "ah", "granted-token", false]);
  node.close();
  FakeSocket.hello = IDENTITY;
});

test("calls libp2p v3: a denied approval is an error, and so is a challenge nobody can answer", async () => {
  FakeSocket.hello = challenge();
  let ask!: () => void;
  const prompted = new Promise<void>((r) => (ask = r));
  const connecting = RtcNode.connect(V3, { onPermission: () => ask() });
  await prompted;
  FakeSocket.last.say({ ev: "auth", granted: false });
  await assert.rejects(connecting, /Radica was not allowed on this rtc-node/);
  assert.equal(FakeSocket.last.closed, true);

  FakeSocket.hello = challenge("unknown token");
  await assert.rejects(RtcNode.connect(V3, { token: "stale" }), /did not accept Radica's token \(unknown token\)/);
  FakeSocket.hello = IDENTITY;
});

test("calls libp2p v3: a rejected token is flagged, then the approval replaces it", async () => {
  FakeSocket.hello = challenge("revoked");
  let ask!: () => void;
  const prompted = new Promise<void>((r) => (ask = r));
  const connecting = RtcNode.connect(V3, { token: "old", onPermission: () => ask() });
  await prompted;
  FakeSocket.last.say({ ev: "auth", granted: true, token: "new", hello: IDENTITY });
  const node = await connecting;
  assert.deepEqual([node.tokenRejected, node.token, node.peerId], [true, "new", "me"]);
  node.close();
  FakeSocket.hello = IDENTITY;
});

test("calls libp2p v3: framing on register and open, gap events, and only the regular identity's hint", async () => {
  const node = await RtcNode.connect(V3, { token: "t" });
  const ws = FakeSocket.last;
  await node.register("/radica/call/audio/1", () => {}, { framing: "live" });
  await node.register("/plain", () => {});
  const ch = await node.open("bob", "/radica/call/audio/1", { hint: "", framing: "live" });
  assert.deepEqual(ws.of("register").map(({ protocol, framing }) => ({ protocol, framing })), [
    { protocol: "/radica/call/audio/1", framing: "live" },
    { protocol: "/plain", framing: undefined },
  ]);
  assert.deepEqual(ws.of("open")[0], { id: 4, op: "open", peer: "bob", protocol: "/radica/call/audio/1", framing: "live" }, "no empty hint key");

  const gaps: number[] = [];
  ch.addEventListener("gap", (e) => gaps.push((e as CustomEvent<number>).detail));
  ws.say({ ev: "gap", ch: ch.id, lost: 3 });
  ws.say({ ev: "gap", ch: ch.id, lost: "x" });
  assert.deepEqual(gaps, [3, 0]);

  const hints: string[] = [];
  node.addEventListener("hint", (e) => hints.push((e as CustomEvent<string>).detail));
  ws.say({ ev: "hint", as: "onion", hint: "onion-hint" });
  ws.say({ ev: "hint", as: "regular", hint: "fresh" });
  ws.say({ ev: "hint", hint: 5 });
  assert.deepEqual([hints, node.hint], [["fresh"], "fresh"]);
  node.close();
});

// ---- libp2p media: who is heard ----

const decoded: number[][] = [];
const stopped: string[] = [];
class FakeStream {
  tracks: any[] = [];
  addTrack(t: any) { this.tracks.push(t); }
  removeTrack(t: any) { this.tracks = this.tracks.filter((x) => x !== t); }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
}
g.MediaStream = FakeStream;
let captured: MediaStreamConstraints[] = [];
let withTracks = false;
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    mediaDevices: {
      getUserMedia: async (c: MediaStreamConstraints) => {
        captured.push(c);
        const s = new FakeStream();
        // libp2p tests keep no tracks, so there is nothing to encode
        if (withTracks)
          for (const kind of c.video ? ["audio", "video"] : ["audio"]) s.addTrack({ kind, enabled: true, stop: () => stopped.push(kind) });
        return s;
      },
    },
  },
});
g.AudioContext = class {
  currentTime = 0;
  async resume() {}
  async close() {}
  createMediaStreamDestination() {
    const stream = new FakeStream();
    stream.addTrack({ kind: "audio" });
    return { stream };
  }
};
g.AudioDecoder = class {
  state = "unconfigured";
  configure() { this.state = "configured"; }
  decode(c: { data: Uint8Array }) { decoded.push([...c.data]); }
  close() { this.state = "closed"; }
};
g.EncodedAudioChunk = class {
  data: Uint8Array;
  constructor(init: { data: Uint8Array }) { this.data = init.data; }
};

function libp2pMedia(t: TestContext) {
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  decoded.length = 0;
  captured = [];
  withTracks = false;
  const states: string[] = [];
  let remotes = 0;
  const media = createCallLibp2p({ url: V3, token: "t" }, { onState: (s) => states.push(s), onRemoteStream: () => remotes++ });
  const opens = () => FakeSocket.last.requests.filter((r) => r.op === "open").map(({ peer, protocol, hint }) => ({ peer, protocol, hint }));
  const incoming = (ch: number, peer: string, protocol = AUDIO_PROTOCOL) => FakeSocket.last.say({ ev: "incoming", ch, peer, protocol });
  return { media, states, remotes: () => remotes, opens, incoming };
}

test("calls libp2p: the callee hears only the caller named in the invite", async (t) => {
  const m = libp2pMedia(t);
  assert.deepEqual(await m.media.answer("audio", { p2p: { peerId: "caller", hint: "h" } }), { p2p: { peerId: "me", hint: "my-hint" } });
  await settle();
  const ws = FakeSocket.last;
  assert.deepEqual(ws.of("hello")[0].auth, { token: "t" });
  assert.equal(ws.of("hello")[0].scopes.status, false, "the call window asks for no status scope");
  assert.deepEqual(ws.of("register").map((r) => [r.protocol, r.framing]), [[VIDEO_PROTOCOL, "live"], [AUDIO_PROTOCOL, "live"]]);
  assert.deepEqual(m.opens(), [{ peer: "caller", protocol: AUDIO_PROTOCOL, hint: "h" }], "audio only: no video channel");
  assert.deepEqual(ws.of("open").map((r) => r.framing), ["live"]);

  m.incoming(50, "stranger");
  m.incoming(51, "caller", VIDEO_PROTOCOL); // video in a voice call
  assert.deepEqual([ws.resets(), m.states], [[50, 51], []]);
  m.incoming(52, "caller");
  assert.deepEqual([m.states, m.remotes()], [["connected"], 1]);

  ws.frame(50, chunk("key", 1, [6, 6]));
  ws.frame(52, new Uint8Array([3, 0, 0, 0, 0, 0, 0, 0, 0, 7])); // unknown chunk type
  ws.frame(52, chunk("key", 1, [5, 5]));
  assert.deepEqual(decoded, [[5, 5]]);

  ws.say({ ev: "closed", ch: 52 });
  assert.deepEqual(m.states, ["connected", "disconnected"]);
  t.mock.timers.tick(15_000);
  assert.deepEqual(m.states, ["connected", "disconnected", "failed"]);

  m.media.close();
  assert.equal(ws.closed, true, "the socket to rtc-node is closed");
});

test("calls libp2p: the caller holds channels until the answer names the callee", async (t) => {
  const m = libp2pMedia(t);
  await m.media.offer("audio");
  m.incoming(60, "callee");
  m.incoming(61, "stranger");
  assert.deepEqual([FakeSocket.last.resets(), m.states, m.opens()], [[], [], []]);
  FakeSocket.last.failOpens = 1;
  await m.media.accept({ p2p: { peerId: "callee", hint: "h" } });
  assert.deepEqual([FakeSocket.last.resets(), m.states], [[61], ["connected"]]);
  await settle();
  t.mock.timers.tick(2000); // the first open failed: again, without the hint
  await settle();
  assert.deepEqual(m.opens().map((o) => [o.peer, o.hint]), [["callee", "h"], ["callee", undefined]]);
  m.media.close();
});

g.MediaStreamTrackProcessor = class {
  readable = { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {} }) };
};

test("calls libp2p: a video caller whose callee took it as voice opens audio only and drops the camera", async (t) => {
  const m = libp2pMedia(t);
  withTracks = true;
  stopped.length = 0;
  await m.media.offer("video");
  assert.deepEqual([m.media.localStream!.getVideoTracks().length, m.media.audioOnly], [1, false]);
  await m.media.accept({ p2p: { peerId: "callee", hint: "h" }, media: "audio" });
  await settle();
  assert.deepEqual(m.opens(), [{ peer: "callee", protocol: AUDIO_PROTOCOL, hint: "h" }], "no video channel opened");
  assert.deepEqual([stopped, m.media.localStream!.getVideoTracks().length, m.media.localStream!.getAudioTracks().length], [["video"], 0, 1]);
  assert.equal(m.media.audioOnly, true);
  m.incoming(70, "callee", VIDEO_PROTOCOL); // the callee's video, should it open one anyway
  assert.deepEqual(FakeSocket.last.resets(), [70]);
  m.media.close();
  withTracks = false;
});

test("calls libp2p: a video call accepted as video opens both channels", async (t) => {
  const m = libp2pMedia(t);
  await m.media.offer("video");
  await m.media.accept({ p2p: { peerId: "callee", hint: "" } });
  await settle();
  assert.deepEqual(m.opens().map((o) => o.protocol).sort(), [AUDIO_PROTOCOL, VIDEO_PROTOCOL].sort());
  assert.equal(m.media.audioOnly, false);
  m.media.close();
});

test("calls libp2p: a local node's challenge drops the stored grant, asks for approval and keeps the new token", async (t) => {
  t.mock.method(console, "warn", () => {});
  FakeSocket.hello = challenge("unknown token");
  const said: unknown[] = [];
  const media = createCallLibp2p({ url: V3, token: "stored", local: true }, { onState: () => {}, onRemoteStream: () => {} }, {
    onApproval: (ui) => said.push(["approve", ui]),
    onToken: (token) => said.push(["token", token]),
  });
  const offering = media.offer("audio");
  for (let i = 0; i < 5 && said.length < 2; i++) await settle();
  assert.deepEqual(said, [["token", null], ["approve", UI]]);
  FakeSocket.last.say({ ev: "auth", granted: true, token: "fresh", hello: IDENTITY });
  assert.deepEqual(await offering, { p2p: { peerId: "me", hint: "my-hint" } });
  assert.deepEqual(said.at(-1), ["token", "fresh"]);
  media.close();

  // the built-in node: no approval hook is ever used, and a challenge is an error
  said.length = 0;
  const builtin = createCallLibp2p({ url: V3, token: "t" }, { onState: () => {}, onRemoteStream: () => {} }, {
    onApproval: (ui) => said.push(["approve", ui]),
    onToken: (token) => said.push(["token", token]),
  });
  await assert.rejects(builtin.offer("audio"), /did not accept/);
  assert.deepEqual(said, []);
  builtin.close();
  FakeSocket.hello = IDENTITY;
});

test("calls libp2p: no offer or answer without a PeerId, and no devices after hang up", async (t) => {
  const m = libp2pMedia(t);
  await assert.rejects(m.media.answer("audio", { sdp: "o" }), /no offer/);
  await assert.rejects(m.media.accept({ p2p: { peerId: "p", hint: "" } }), /no answer/);
  assert.equal(captured.length, 0, "no device was opened");
  m.media.close();
  await assert.rejects(m.media.offer("audio"), /ended/);
});

// ---- webview side of a call with a rust device ----

const SDP_AUDIO = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const SDP_VIDEO = `${SDP_AUDIO}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n`;
const SDP_REFUSED = `${SDP_AUDIO}m=video 0 UDP/TLS/RTP/SAVPF 96\r\n`;

test("calls rust: a refused or absent video line means no video", () => {
  assert.equal(sdpHasVideo(SDP_VIDEO), true);
  assert.equal(sdpHasVideo(SDP_AUDIO), false);
  assert.equal(sdpHasVideo(SDP_REFUSED), false);
});

test("calls rust: a webview video call with an audio-only peer releases the camera", async () => {
  g.RTCPeerConnection = class {
    iceGatheringState = "complete";
    localDescription: unknown;
    addTrack() {}
    async createOffer() { return { type: "offer", sdp: SDP_VIDEO }; }
    async createAnswer() { return { type: "answer", sdp: SDP_AUDIO }; }
    async setLocalDescription(d: unknown) { this.localDescription = d; }
    async setRemoteDescription() {}
    close() {}
  };
  const deps = { onState: () => {}, onRemoteStream: () => {} };
  withTracks = true;

  const caller = createCallMedia(deps);
  await caller.offer("video");
  assert.equal(caller.audioOnly, false);
  stopped.length = 0;
  await caller.accept({ sdp: SDP_REFUSED });
  assert.deepEqual([stopped, caller.audioOnly, caller.localStream!.getVideoTracks().length], [["video"], true, 0]);
  caller.close();
  assert.deepEqual(stopped, ["video", "audio"]);

  captured = [];
  const callee = createCallMedia(deps);
  await callee.answer("video", { sdp: SDP_AUDIO });
  assert.deepEqual([captured[0].video, callee.audioOnly], [false, true], "the camera never turns on");
  callee.close();
  withTracks = false;
});

// ---- the call window with the `rust` backend ----

/** A fresh call window module (its own `radicaCall`) on fake DOM and IPC. */
async function callWindow(t: TestContext, tag: string) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const elements = new Map<string, any>();
  const element = () => ({
    hidden: true, textContent: "", dataset: {} as Record<string, string>, attrs: {} as Record<string, string>, listeners: {} as Record<string, () => void>,
    classList: { add() {}, remove() {} },
    getAttribute(n: string) { return this.attrs[n] ?? null; },
    setAttribute(n: string, v: string) { this.attrs[n] = v; },
    addEventListener(type: string, f: () => void) { this.listeners[type] = f; },
  });
  const $ = (id: string) => elements.get(id) ?? elements.set(id, element()).get(id);
  const posted: any[] = [];
  g.document = { getElementById: (id: string) => $(id.replace("call-", "")), documentElement: element() };
  g.window = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    ipc: { postMessage: (m: string) => posted.push(JSON.parse(m.replace(/^cw:/, ""))) },
  };
  captured = [];
  await import(`../src/callWindow.ts?${tag}`);
  const take = () => posted.splice(0);
  assert.deepEqual(take(), [{ v: 1, ev: "ready" }]);
  return { $, take };
}

test("calls rust: the window is controls only", async (t) => {
  const { $, take } = await callWindow(t, "rust");
  const call = "1".repeat(32);
  g.window.radicaCall({ v: 1, op: "open", call, role: "callee", media: "audio", backend: "rust", peer: { key: "k", name: "Bob" }, offer: "o" });
  assert.deepEqual([$("name").textContent, $("accept").hidden, $("audio-only").hidden, $("camera").hidden], ["Bob", false, false, true]);
  assert.deepEqual(take(), [], "nothing happens before Accept");

  $("accept").listeners.click();
  $("mute").listeners.click();
  $("mute").listeners.click();
  assert.deepEqual(take(), [
    { v: 1, call, ev: "accept" },
    { v: 1, call, ev: "mute", on: true },
    { v: 1, call, ev: "mute", on: false },
  ]);
  assert.equal(captured.length, 0, "the host holds the microphone, not the webview");

  g.window.radicaCall({ v: 1, op: "state", call, state: "connected" });
  assert.equal($("status").textContent, "Connected");
  g.window.radicaCall({ v: 1, op: "state", call, state: "failed", message: "No microphone was found" });
  assert.deepEqual([$("status").textContent, $("mute").hidden, $("hangup").hidden], ["No microphone was found", true, true]);
  assert.deepEqual(take(), [], "the host tells the page itself");
});

// ---- the call window with libp2p (TASK-092) ----

test("calls libp2p: with hostMedia the window is controls only and the host gets mute", async (t) => {
  const { $, take } = await callWindow(t, "host-media");
  const before = FakeSocket.last;
  const call = "2".repeat(32);
  g.window.radicaCall({ v: 1, op: "open", call, role: "caller", media: "video", backend: "libp2p", hostMedia: true, peer: { key: "k", name: "Bob" } });
  await settle();
  assert.deepEqual([$("audio-only").hidden, $("camera").hidden, $("mute").hidden, $("hangup").hidden], [false, true, false, false]);
  assert.equal($("stage").dataset.media, "audio");
  $("mute").listeners.click();
  assert.deepEqual(take(), [{ v: 1, call, ev: "mute", on: true }], "no offer from the window: the host makes it");
  assert.equal(FakeSocket.last, before, "the window never talks to rtc-node");
  assert.equal(captured.length, 0, "nor opens the microphone");
  g.window.radicaCall({ v: 1, op: "state", call, state: "approval" });
  assert.equal($("status").textContent, "Approve Radica in your browser…");
  $("hangup").listeners.click();
  assert.deepEqual(take(), [{ v: 1, call, ev: "hangup" }]);
});

test("calls libp2p: the window posts node_approve and node_token for a local node, then answers", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { $, take } = await callWindow(t, "local-node");
  FakeSocket.hello = challenge("unknown token");
  const call = "3".repeat(32);
  g.window.radicaCall({
    v: 1, op: "open", call, role: "callee", media: "audio", backend: "libp2p", peer: { key: "k", name: "Bob" },
    node: V3, nodeToken: "stored", nodeLocal: true, p2p: { peerId: "caller", hint: "" },
  });
  assert.deepEqual(take(), [], "nothing before Accept");
  $("accept").listeners.click();
  for (let i = 0; i < 10 && posted(take, 2); i++) await settle();
  const first = pending.splice(0);
  assert.deepEqual(first, [
    { v: 1, call, ev: "node_token", token: null },
    { v: 1, call, ev: "node_approve", ui: UI },
  ]);
  assert.equal($("status").textContent, "Approve Radica in your browser…");
  assert.deepEqual(FakeSocket.last.of("hello")[0].auth, { token: "stored" });
  FakeSocket.last.say({ ev: "auth", granted: true, token: "fresh", hello: IDENTITY });
  for (let i = 0; i < 10 && posted(take, 2); i++) await settle();
  assert.deepEqual(pending.splice(0), [
    { v: 1, call, ev: "node_token", token: "fresh" },
    { v: 1, call, ev: "answer", p2p: { peerId: "me", hint: "my-hint" } },
  ]);
  $("hangup").listeners.click();
  assert.deepEqual(take(), [{ v: 1, call, ev: "hangup" }]);
  assert.equal(FakeSocket.last.closed, true, "hang up closes the socket to rtc-node");
  FakeSocket.hello = IDENTITY;
});

const pending: any[] = [];
/** Moves what the window posted into `pending`; true while fewer than `n` are there. */
function posted(take: () => any[], n: number): boolean {
  pending.push(...take());
  return pending.length < n;
}

// ---- TASK-095: two switches, the migration and the legacy mirror ----

const KEYS = ["radica_calls_enabled", "radica_call_backend", "radica_call_webrtc", "radica_call_libp2p", "radica_call_engine"];
const stored = (o: Record<string, string | null>) => (k: string) => o[k] ?? null;

test("calls 095 settings: the migration table, every old radica_calls_enabled x radica_call_backend", () => {
  const backends = [null, "auto", "webview", "rust", "libp2p", "carrier-pigeon"];
  for (const enabled of [null, "0", "1", "true"])
    for (const backend of backends) {
      const on = enabled === "1";
      const want: CallSettings = {
        webrtc: on && backend !== "libp2p",
        libp2p: on && backend === "libp2p",
        engine: backend === "webview" || backend === "rust" ? backend : "auto",
      };
      const got = migrateCallSettings(stored({ radica_calls_enabled: enabled, radica_call_backend: backend }));
      assert.deepEqual(got, want, `enabled=${enabled} backend=${backend}`);
    }
});

test("calls 095 settings: once either new key is stored, the new keys win over the old ones", () => {
  const old = { radica_calls_enabled: "1", radica_call_backend: "libp2p" };
  assert.deepEqual(migrateCallSettings(stored({ ...old, radica_call_webrtc: "1" })), { webrtc: true, libp2p: false, engine: "auto" });
  assert.deepEqual(migrateCallSettings(stored({ ...old, radica_call_libp2p: "0" })), { webrtc: false, libp2p: false, engine: "auto" });
  assert.deepEqual(migrateCallSettings(stored({ ...old, radica_call_webrtc: "0", radica_call_libp2p: "1", radica_call_engine: "rust" })), { webrtc: false, libp2p: true, engine: "rust" });
  assert.deepEqual(migrateCallSettings(stored({ radica_call_webrtc: "yes", radica_call_libp2p: "true", radica_call_engine: "webview" })), { webrtc: false, libp2p: false, engine: "webview" }, "only '1' is on");
  assert.deepEqual(migrateCallSettings(stored({ radica_call_webrtc: "1", radica_call_engine: "carrier-pigeon" })).engine, "auto");
  // an engine stored without either switch (never written alone, but read the same) beats the old backend
  assert.deepEqual(migrateCallSettings(stored({ ...old, radica_call_backend: "rust", radica_call_engine: "webview" })), { webrtc: true, libp2p: false, engine: "webview" });
});

test("calls 095 settings: the first read stores the migrated keys; every write mirrors the old ones for an older binary", () => {
  const prev = g.__radicaNative;
  g.__radicaNative = undefined; // no host: syncHostConfig is a no-op
  for (const k of KEYS) safeStorage.removeItem(k);
  safeStorage.setItem("radica_calls_enabled", "1");
  safeStorage.setItem("radica_call_backend", "libp2p");
  assert.deepEqual(getCallSettings(), { webrtc: false, libp2p: true, engine: "auto" });
  assert.deepEqual(KEYS.map((k) => safeStorage.getItem(k)), ["1", "libp2p", "0", "1", "auto"], "migrated keys written, old ones untouched");
  safeStorage.setItem("radica_call_backend", "rust"); // an older binary writes later: the new keys still win
  assert.deepEqual(getCallSettings(), { webrtc: false, libp2p: true, engine: "auto" });

  const mirror = () => [safeStorage.getItem("radica_calls_enabled"), safeStorage.getItem("radica_call_backend")];
  setCallTransportEnabled("webrtc", true);
  assert.deepEqual(mirror(), ["1", "libp2p"], "libp2p on: an older binary uses libp2p (and keeps the node up)");
  setCallEngine("rust");
  assert.deepEqual(mirror(), ["1", "libp2p"]);
  setCallTransportEnabled("libp2p", false);
  assert.deepEqual(mirror(), ["1", "rust"], "libp2p off: the WebRTC engine");
  setCallTransportEnabled("webrtc", false);
  assert.deepEqual(mirror(), ["0", "rust"], "both off: calls off, the engine kept");
  assert.deepEqual(getCallSettings(), { webrtc: false, libp2p: false, engine: "rust" });
  setCallEngine("carrier-pigeon" as CallEngine);
  assert.deepEqual([getCallSettings().engine, mirror()], ["auto", ["0", "auto"]]);
  setCallTransportEnabled("libp2p", true);
  assert.deepEqual([getCallSettings(), mirror()], [{ webrtc: false, libp2p: true, engine: "auto" }, ["1", "libp2p"]]);
  // the mirror read back through the migration (a downgrade, then an upgrade with the new keys lost) means the same
  assert.deepEqual(migrateCallSettings(stored({ radica_calls_enabled: "1", radica_call_backend: "libp2p" })), getCallSettings());
  for (const k of KEYS) safeStorage.removeItem(k);
  g.__radicaNative = prev;
});

test("calls 095 settings: hostConfig keeps the TASK-092 wire, backend libp2p exactly while the libp2p switch is on", () => {
  const url = "ws://127.0.0.1:7700/v3";
  for (const webrtc of [false, true])
    for (const libp2p of [false, true])
      for (const engine of ["auto", "webview", "rust"] as const)
        assert.deepEqual(hostConfig({ webrtc, libp2p, engine }, "local", url), { v: 1, op: "config", calls: webrtc || libp2p, backend: libp2p ? "libp2p" : engine, node: "local", localUrl: url }, `${webrtc} ${libp2p} ${engine}`);
});

// ---- TASK-095: outgoing legs, the callee's choice, the interop matrix ----

/** Platform capabilities (`call::backends_on`, `audioOnly`): Windows, macOS, Linux, Android (no `dual`, no audioOnly field). */
const PLATFORM = {
  W: { caps: ["webview", "rust", "libp2p"], audioOnly: ["rust"], dual: true },
  M: { caps: ["webview", "rust", "libp2p"], audioOnly: ["rust", "libp2p"], dual: true },
  L: { caps: ["rust", "libp2p"], audioOnly: ["rust", "libp2p"], dual: true },
  A: { caps: ["webview"], audioOnly: ["rust"], dual: false },
} satisfies Record<string, { caps: HostBackend[]; audioOnly: HostBackend[]; dual: boolean }>;
type Platform = keyof typeof PLATFORM;
const BOTH: CallSettings = { webrtc: true, libp2p: true, engine: "auto" };
const WEBRTC: CallSettings = { webrtc: true, libp2p: false, engine: "auto" };
const LIBP2P: CallSettings = { webrtc: false, libp2p: true, engine: "auto" };

test("calls 095 legs: outgoingLegs per platform, with and without a dual host", () => {
  const legs = (p: Platform, s: CallSettings, media: CallMediaKind = "video", dual: boolean = PLATFORM[p].dual) =>
    outgoingLegs(s, PLATFORM[p].caps, PLATFORM[p].audioOnly, dual, media);
  assert.deepEqual(legs("W", BOTH), { legs: [{ transport: "webrtc", backend: "webview" }, { transport: "libp2p", backend: "libp2p" }], media: "video" });
  assert.deepEqual(legs("W", BOTH, "video", false), { legs: [{ transport: "webrtc", backend: "webview" }], media: "video" }, "no dual: one leg, WebRTC first");
  assert.deepEqual(legs("W", LIBP2P, "video", false), { legs: [{ transport: "libp2p", backend: "libp2p" }], media: "video" });
  assert.deepEqual(legs("W", { ...BOTH, engine: "rust" }), { legs: [{ transport: "webrtc", backend: "rust" }, { transport: "libp2p", backend: "libp2p" }], media: "video", audioOnly: ["webrtc"] });
  assert.deepEqual(legs("W", { ...BOTH, engine: "rust" }, "audio"), { legs: [{ transport: "webrtc", backend: "rust" }, { transport: "libp2p", backend: "libp2p" }], media: "audio" }, "a voice call names no voice-only legs");
  assert.deepEqual(legs("M", BOTH), { legs: [{ transport: "webrtc", backend: "webview" }, { transport: "libp2p", backend: "libp2p" }], media: "video", audioOnly: ["libp2p"] });
  assert.deepEqual(legs("M", { ...BOTH, engine: "rust" }), { legs: [{ transport: "webrtc", backend: "rust" }, { transport: "libp2p", backend: "libp2p" }], media: "audio" });
  assert.deepEqual(legs("L", BOTH), { legs: [{ transport: "webrtc", backend: "rust" }, { transport: "libp2p", backend: "libp2p" }], media: "audio" }, "every Linux leg is voice only");
  assert.deepEqual(legs("L", { ...BOTH, engine: "webview" }), { legs: [{ transport: "libp2p", backend: "libp2p" }], media: "audio" }, "no webview on Linux: the WebRTC leg is gone");
  assert.deepEqual(legs("A", BOTH), { legs: [{ transport: "webrtc", backend: "webview" }], media: "video" });
  assert.equal(legs("A", LIBP2P), null, "Android has no libp2p");
  assert.equal(legs("A", { ...WEBRTC, engine: "rust" }), null);
  assert.equal(legs("W", { webrtc: false, libp2p: false, engine: "auto" }), null);
  assert.equal(outgoingLegs(BOTH, [], [], true, "audio"), null, "a browser");
});

test("calls 095 legs: chooseIncoming prefers libp2p, offers to enable, and declines what cannot run here", () => {
  const choose = (p: Platform, offers: CallTransport[], s: CallSettings, dual: boolean = PLATFORM[p].dual) => chooseIncoming(offers, s, PLATFORM[p].caps, dual);
  const answer = (transport: CallTransport, backend: HostBackend) => ({ kind: "answer", transport, backend });
  const enable = (transport: CallTransport, backend: HostBackend) => ({ kind: "enable", transport, backend });
  const no = { kind: "unsupported" };
  assert.deepEqual(choose("W", ["webrtc", "libp2p"], BOTH), answer("libp2p", "libp2p"));
  assert.deepEqual(choose("W", ["webrtc"], BOTH), answer("webrtc", "webview"));
  assert.deepEqual(choose("W", ["webrtc"], { ...BOTH, engine: "rust" }), answer("webrtc", "rust"));
  assert.deepEqual(choose("L", ["webrtc"], BOTH), answer("webrtc", "rust"));
  assert.deepEqual(choose("W", ["webrtc", "libp2p"], WEBRTC), answer("webrtc", "webview"), "on beats off: no prompt");
  assert.deepEqual(choose("W", ["webrtc", "libp2p"], LIBP2P), answer("libp2p", "libp2p"));
  assert.deepEqual(choose("W", ["libp2p"], WEBRTC), enable("libp2p", "libp2p"));
  assert.deepEqual(choose("L", ["webrtc"], LIBP2P), enable("webrtc", "rust"));
  assert.deepEqual(choose("W", ["webrtc"], LIBP2P), enable("webrtc", "webview"));
  assert.deepEqual(choose("W", ["webrtc"], { ...LIBP2P, engine: "rust" }), enable("webrtc", "rust"), "the stored engine");
  assert.deepEqual(choose("W", ["libp2p"], WEBRTC, false), no, "no dual host: nobody to ask");
  assert.deepEqual(choose("A", ["libp2p"], WEBRTC), no, "Android has no libp2p");
  assert.deepEqual(choose("A", ["libp2p"], WEBRTC, true), no, "nothing to enable that runs here");
  assert.deepEqual(choose("A", ["webrtc", "libp2p"], WEBRTC), answer("webrtc", "webview"));
  assert.deepEqual(choose("L", ["webrtc"], { ...WEBRTC, engine: "webview" }), no, "the engine asked for is not here");
  assert.deepEqual(choose("W", [], BOTH), no);
});

/** One call through the plan's rules: the caller's legs and invite, the callee's choice and accept media, the caller's
 *  downgrade (calls.ts `start`/`sendInvite`, `incoming`, `onSignal` accept). → `{ transport, media }`, or the decline. */
function interop(caller: Platform, cs: CallSettings, callee: Platform, es: CallSettings, media: CallMediaKind = "video") {
  const from = PLATFORM[caller];
  const to = PLATFORM[callee];
  const plan = outgoingLegs(cs, from.caps, from.audioOnly, from.dual, media);
  if (!plan) return { result: "cannot call" };
  const offers = plan.legs.map((l) => l.transport);
  const choice = chooseIncoming(offers, es, to.caps, to.dual);
  if (choice.kind === "unsupported") return { result: "unsupported" };
  const t = choice.transport;
  const calleeMedia: CallMediaKind = to.audioOnly.includes(choice.backend) || plan.audioOnly?.includes(t) ? "audio" : plan.media;
  const leg = plan.legs.find((l) => l.transport === t)!;
  const final: CallMediaKind = plan.media === "video" && calleeMedia === "video" && !from.audioOnly.includes(leg.backend) ? "video" : "audio";
  return { result: choice.kind === "enable" ? `enable ${t}` : t, media: final };
}

test("calls 095 legs: the interop matrix, transport and media of a video call", () => {
  const rows: [Platform, CallSettings, Platform, CallSettings, { result: string; media?: CallMediaKind }][] = [
    ["W", BOTH, "W", BOTH, { result: "libp2p", media: "video" }],
    ["W", BOTH, "M", BOTH, { result: "libp2p", media: "audio" }], // the flagged cost: libp2p preferred, callee voice only
    ["W", BOTH, "L", BOTH, { result: "libp2p", media: "audio" }],
    ["L", BOTH, "W", BOTH, { result: "libp2p", media: "audio" }],
    ["L", BOTH, "M", BOTH, { result: "libp2p", media: "audio" }],
    ["M", BOTH, "W", BOTH, { result: "libp2p", media: "audio" }], // invite audioOnly: ["libp2p"]
    ["W", { ...BOTH, engine: "rust" }, "W", BOTH, { result: "libp2p", media: "video" }],
    ["M", { ...BOTH, engine: "rust" }, "W", BOTH, { result: "libp2p", media: "audio" }],
    ["W", BOTH, "W", WEBRTC, { result: "webrtc", media: "video" }], // webview <-> webview
    ["L", BOTH, "W", WEBRTC, { result: "webrtc", media: "audio" }], // rust on the caller
    ["W", BOTH, "L", WEBRTC, { result: "webrtc", media: "audio" }], // rust on the callee
    ["W", BOTH, "W", LIBP2P, { result: "libp2p", media: "video" }],
    ["W", WEBRTC, "W", BOTH, { result: "webrtc", media: "video" }],
    ["W", WEBRTC, "L", BOTH, { result: "webrtc", media: "audio" }],
    ["L", WEBRTC, "L", BOTH, { result: "webrtc", media: "audio" }], // the headless e2e's WebRTC-only A -> both B
    ["L", BOTH, "L", WEBRTC, { result: "webrtc", media: "audio" }], // and both A -> WebRTC-only B
    ["L", BOTH, "L", BOTH, { result: "libp2p", media: "audio" }], // and both <-> both
    ["W", LIBP2P, "W", BOTH, { result: "libp2p", media: "video" }],
    ["W", WEBRTC, "W", LIBP2P, { result: "enable webrtc", media: "video" }],
    ["L", LIBP2P, "L", WEBRTC, { result: "enable libp2p", media: "audio" }], // the e2e's enable case
    ["W", BOTH, "A", WEBRTC, { result: "webrtc", media: "video" }],
    ["W", { ...BOTH, engine: "rust" }, "A", WEBRTC, { result: "webrtc", media: "audio" }],
    ["W", WEBRTC, "A", WEBRTC, { result: "webrtc", media: "video" }],
    ["W", LIBP2P, "A", WEBRTC, { result: "unsupported" }],
    ["A", WEBRTC, "W", BOTH, { result: "webrtc", media: "video" }],
  ];
  for (const [caller, cs, callee, es, want] of rows) {
    const name = (s: CallSettings) => (s.webrtc && s.libp2p ? "both" : s.webrtc ? "WebRTC" : "libp2p") + (s.engine === "auto" ? "" : `/${s.engine}`);
    assert.deepEqual(interop(caller, cs, callee, es), want, `${caller} ${name(cs)} -> ${callee} ${name(es)}`);
  }
  // an older host (no `dual`): one leg, WebRTC when on, else libp2p
  const old = { ...PLATFORM.W, dual: false };
  assert.deepEqual(outgoingLegs(BOTH, old.caps, old.audioOnly, false, "audio")?.legs.map((l) => l.transport), ["webrtc"]);
  assert.deepEqual(outgoingLegs(LIBP2P, old.caps, old.audioOnly, false, "audio")?.legs.map((l) => l.transport), ["libp2p"]);
});

// ---- TASK-095: a libp2p leg prepared without devices ----

test("calls 095 libp2p: prepare connects and registers, opens no device; accept captures what the answer takes", async (t) => {
  const m = libp2pMedia(t);
  assert.deepEqual(await m.media.prepare("video"), { p2p: { peerId: "me", hint: "my-hint" } });
  const ws = FakeSocket.last;
  assert.deepEqual(ws.of("register").map((r) => r.protocol), [VIDEO_PROTOCOL, AUDIO_PROTOCOL]);
  assert.deepEqual([captured.length, m.opens()], [0, []], "no microphone or camera while ringing, no channel opened");
  m.incoming(80, "callee");
  assert.deepEqual(ws.resets(), [], "held until the answer names the callee");
  await m.media.accept({ p2p: { peerId: "callee", hint: "h" }, media: "audio" });
  await settle();
  assert.deepEqual(captured.map((c) => c.video), [false], "taken as voice: the microphone only, once");
  assert.equal(m.media.audioOnly, true);
  assert.deepEqual(m.opens(), [{ peer: "callee", protocol: AUDIO_PROTOCOL, hint: "h" }]);
  m.media.close();

  // the losing leg: closed before any answer, it never opened a device and its socket is gone
  t.mock.timers.reset();
  const loser = libp2pMedia(t);
  await loser.media.prepare("audio");
  loser.media.close();
  assert.deepEqual([captured.length, FakeSocket.last.closed], [0, true]);

  // accepted as video: microphone and camera, both channels
  t.mock.timers.reset();
  const video = libp2pMedia(t);
  await video.media.prepare("video");
  await video.media.accept({ p2p: { peerId: "callee", hint: "" } });
  await settle();
  assert.deepEqual(captured.map((c) => !!c.video), [true]);
  assert.deepEqual(video.opens().map((o) => o.protocol).sort(), [AUDIO_PROTOCOL, VIDEO_PROTOCOL].sort());
  video.media.close();
});

// ---- TASK-096: window video (element capture, video-only mode, key requests, detection) ----

test("calls 096: fitFrame fits 640x360, keeps the aspect, never enlarges, even sides >= 2; null before a picture", () => {
  assert.deepEqual(FRAME_MAX, { width: 640, height: 360 });
  assert.deepEqual(fitFrame(1280, 720), { width: 640, height: 360 }, "the WebKit mock camera's 720p");
  assert.deepEqual(fitFrame(640, 360), { width: 640, height: 360 });
  assert.deepEqual(fitFrame(640, 480), { width: 480, height: 360 }, "4:3 limited by the height");
  assert.deepEqual(fitFrame(1920, 800), { width: 640, height: 266 }, "wide limited by the width");
  assert.deepEqual(fitFrame(720, 1280), { width: 202, height: 360 }, "portrait");
  assert.deepEqual(fitFrame(320, 240), { width: 320, height: 240 }, "never enlarged");
  assert.deepEqual(fitFrame(321, 241), { width: 320, height: 240 }, "odd sides made even");
  assert.deepEqual(fitFrame(1, 1), { width: 2, height: 2 });
  assert.deepEqual(fitFrame(4000, 2), { width: 640, height: 2 }, "never below 2");
  for (const [w, h] of [[0, 0], [0, 360], [640, 0], [NaN, 360], [-640, 360], [640, -1]]) assert.equal(fitFrame(w, h), null, `${w}x${h}`);
});

test("calls 096: nextGrab paces 50 ms slots against the start and skips missed ones", () => {
  assert.deepEqual(nextGrab(0, 0, 0), { n: 1, delay: 50 });
  assert.deepEqual(nextGrab(0, 1, 50), { n: 2, delay: 50 });
  assert.deepEqual(nextGrab(0, 1, 60), { n: 2, delay: 40 }, "a late timer does not drift");
  assert.deepEqual(nextGrab(0, 1, 100), { n: 2, delay: 0 }, "exactly on the slot: now");
  assert.deepEqual(nextGrab(0, 1, 230), { n: 5, delay: 20 }, "slots 2..4 missed (throttled): skipped, not caught up");
  assert.deepEqual(nextGrab(1000, 3, 1149), { n: 4, delay: 51 });
  for (let n = 0, now = 0; n < 40; n++) {
    const next = nextGrab(0, n, now);
    assert.equal(next.n, n + 1);
    now += next.delay;
  }
});

/** WebCodecs and canvas fakes for window video. Encoders and decoders are driven by hand (`emit`, `picture`). */
const vid = { encoders: [] as FakeVideoEncoder[], decoders: [] as FakeVideoDecoder[], frames: [] as FakeVideoFrame[], draws: 0, audioContexts: 0 };
class FakeVideoEncoder {
  state = "unconfigured";
  encodeQueueSize = 0;
  configs: any[] = [];
  keys: boolean[] = [];
  output: (c: any) => void;
  error: (e: unknown) => void;
  constructor(init: { output: (c: any) => void; error: (e: unknown) => void }) {
    this.output = init.output;
    this.error = init.error;
    vid.encoders.push(this);
  }
  configure(c: any) { this.configs.push(c); this.state = "configured"; }
  encode(_frame: unknown, o?: { keyFrame?: boolean }) { this.keys.push(!!o?.keyFrame); }
  close() { this.state = "closed"; }
  emit(type: "key" | "delta") { this.output({ type, timestamp: 0, byteLength: 2, copyTo: (into: Uint8Array) => into.set([7, 7]) }); }
}
class FakeVideoDecoder {
  state = "unconfigured";
  decodeQueueSize = 0;
  config: any;
  chunks: string[] = [];
  output: (f: any) => void;
  constructor(init: { output: (f: any) => void }) {
    this.output = init.output;
    vid.decoders.push(this);
  }
  configure(c: any) { this.config = c; this.state = "configured"; }
  decode(c: { type: string }) { this.chunks.push(c.type); }
  close() { this.state = "closed"; }
  picture(w = 640, h = 360) { this.output({ displayWidth: w, displayHeight: h, close() {} }); }
}
class FakeVideoFrame {
  ts: number;
  w: number;
  h: number;
  closed = false;
  constructor(src: { width: number; height: number }, init: { timestamp: number }) {
    this.ts = init.timestamp;
    this.w = src.width;
    this.h = src.height;
    vid.frames.push(this);
  }
  close() { this.closed = true; }
}
const fakeCanvas = () => ({
  width: 0, height: 0,
  getContext: () => ({ drawImage: () => vid.draws++ }),
  captureStream: () => ({ getVideoTracks: () => [{ kind: "video", canvas: true }] }),
});
type FakeTrack = { kind: string; enabled: boolean; readyState: string; stop(): void };

/** A window-video (default: video-only) libp2p media on WebKit (no MediaStreamTrackProcessor), our `#call-local` a fake
 *  `<video>`, `performance.now` and `setTimeout` on one mocked clock (`advance`). */
function windowVideo(t: TestContext, o: { audio?: boolean; camera?: () => Promise<FakeStream>; play?: () => Promise<void>; preview?: boolean } = {}) {
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const saved = { mstp: g.MediaStreamTrackProcessor, doc: g.document, ctx: g.AudioContext, enc: g.VideoEncoder, dec: g.VideoDecoder, frame: g.VideoFrame, chunk: g.EncodedVideoChunk };
  delete g.MediaStreamTrackProcessor;
  const Ctx = saved.ctx;
  g.AudioContext = class extends Ctx { constructor() { super(); vid.audioContexts++; } };
  Object.assign(g, {
    VideoEncoder: FakeVideoEncoder, VideoDecoder: FakeVideoDecoder, VideoFrame: FakeVideoFrame,
    EncodedVideoChunk: class { constructor(init: object) { Object.assign(this, init); } },
    document: { createElement: () => fakeCanvas() },
  });
  t.after(() => {
    Object.assign(g, { MediaStreamTrackProcessor: saved.mstp, document: saved.doc, AudioContext: saved.ctx, VideoEncoder: saved.enc, VideoDecoder: saved.dec, VideoFrame: saved.frame, EncodedVideoChunk: saved.chunk });
    FakeSocket.registerErrors = [];
  });
  Object.assign(vid, { encoders: [], decoders: [], frames: [], draws: 0, audioContexts: 0 });
  const tracks: FakeTrack[] = [];
  const asked: MediaStreamConstraints[] = [];
  t.mock.method(g.navigator.mediaDevices, "getUserMedia", async (c: MediaStreamConstraints) => {
    asked.push(c);
    if (o.camera) return o.camera();
    const s = new FakeStream();
    for (const kind of [...(c.audio ? ["audio"] : []), ...(c.video ? ["video"] : [])]) {
      const track: FakeTrack = { kind, enabled: true, readyState: "live", stop() { this.readyState = "ended"; } };
      tracks.push(track);
      s.addTrack(track);
    }
    return s;
  });
  const preview = { muted: false, srcObject: null as unknown, readyState: 0, videoWidth: 0, videoHeight: 0, plays: 0, play() { this.plays++; return o.play ? o.play() : Promise.resolve(); } };
  const states: string[] = [];
  const errors: CallVideoError[] = [];
  const remotes: FakeStream[] = [];
  const fallbacks: string[] = [];
  const media = createCallLibp2p(
    { url: V3, token: "t" },
    { onState: (s) => states.push(s), onRemoteStream: (s) => remotes.push(s as unknown as FakeStream), onDeviceFallback: (k) => fallbacks.push(k) },
    { onVideoError: (r) => errors.push(r) },
    { audio: o.audio ?? false, ...(o.preview === false ? {} : { preview: preview as unknown as HTMLVideoElement }) },
  );
  const advance = (ms: number) => {
    for (let i = 0; i < ms; i++) {
      now++;
      t.mock.timers.tick(1);
    }
  };
  const ws = () => FakeSocket.last;
  const opens = () => ws().of("open").map((r) => r.protocol);
  /** What we sent on channel `ch`, without its id. */
  const sentOn = (ch: number) => ws().frames.filter((f) => new DataView(f.buffer, f.byteOffset).getUint32(0) === ch).map((f) => [...f.subarray(4)]);
  const picture = () => {
    preview.readyState = 4;
    preview.videoWidth = 1280;
    preview.videoHeight = 720;
  };
  return { media, preview, tracks, asked, states, errors, remotes, fallbacks, advance, ws, opens, sentOn, picture, enc: () => vid.encoders.at(-1)!, dec: () => vid.decoders.at(-1)! };
}
const CALLEE = { p2p: { peerId: "callee", hint: "h" } };

test("calls 096 element capture: the camera plays in #call-local, grabs skip until it has a picture, then pace at 50 ms", async (t) => {
  const v = windowVideo(t);
  await v.media.prepare("video");
  await v.media.accept(CALLEE);
  await settle();
  assert.deepEqual(v.asked, [{ video: { width: 640, height: 360, frameRate: 20 } }], "video only, no microphone asked");
  assert.equal(v.preview.srcObject, v.media.localStream, "the module itself puts the camera in the preview");
  assert.deepEqual([v.preview.muted, v.preview.plays], [true, 1]);
  assert.deepEqual(v.opens(), [VIDEO_PROTOCOL]);

  v.advance(200);
  assert.deepEqual([vid.draws, vid.encoders.length, vid.frames.length], [0, 0, 0], "readyState < 2: nothing drawn or encoded");
  v.preview.readyState = 2; // HAVE_CURRENT_DATA but no size yet
  v.advance(50);
  assert.deepEqual([vid.draws, vid.frames.length], [0, 0], "no picture size yet: skipped");

  v.picture();
  v.advance(50);
  const enc = v.enc();
  assert.equal(vid.frames.length, 1);
  assert.deepEqual(enc.configs, [{ codec: "vp8", width: 640, height: 360, bitrate: 600_000, framerate: 20, latencyMode: "realtime" }], "1280x720 drawn at 640x360");
  assert.deepEqual([vid.frames[0].w, vid.frames[0].h], [640, 360]);
  v.advance(500);
  assert.equal(vid.frames.length, 11, "one grab per 50 ms slot");
  const ts = vid.frames.map((f) => f.ts);
  assert.deepEqual(ts.slice(1).map((x, i) => x - ts[i]), Array(10).fill(50_000), "timestamps in µs since the loop started");
  assert.equal(ts[0], 300_000);
  assert.equal(vid.frames.every((f) => f.closed), true, "every VideoFrame closed after encode");

  // a throttled timer (hidden window): the late slots are skipped, not caught up in a burst
  const before = vid.frames.length;
  const late = vid.frames.at(-1)!.ts;
  const timers = t.mock.timers;
  t.mock.method(performance, "now", () => 1000 + late / 1000 + 230 + 0); // the clock jumps 230 ms before the timer fires
  timers.tick(50);
  assert.equal(vid.frames.length, before + 1, "one grab for the missed slots");
  v.media.close();
});

test("calls 096 element capture: keyframes on needKey and every 40, no-credit drops, queue limit, size change reconfigures", async (t) => {
  const v = windowVideo(t);
  await v.media.prepare("video");
  v.picture(); // the camera has a picture as soon as it plays: the loop's first slot grabs
  await v.media.accept(CALLEE);
  await settle();
  const enc = v.enc();
  const ch = 1; // the only channel we opened: video
  assert.deepEqual(enc.keys, [true], "the first frame is a key (needKey)");
  enc.emit("key"); // no credit yet: dropped, still needs a key
  assert.deepEqual([v.sentOn(ch).length, v.media.videoStats()!.sent], [0, 0]);
  v.advance(50);
  assert.deepEqual(enc.keys, [true, true]);
  v.ws().say({ ev: "credit", ch, messages: 1 });
  enc.emit("key");
  assert.deepEqual([v.sentOn(ch).length, v.sentOn(ch)[0].slice(0, 1), v.media.videoStats()!.sent], [1, [1], 1], "a key, packChunk framing");
  v.advance(50 * 41);
  assert.equal(enc.keys.length, 43);
  // after the credit: the every-40 slot is a key (the "two keys at start" of core-2's note), then 39 deltas, then a key
  assert.deepEqual(enc.keys.slice(2).map((k, i) => (k ? i : -1)).filter((i) => i >= 0), [0, 40]);

  enc.emit("delta"); // credit spent: the receiver is behind, so the next frame is a key
  assert.equal(v.media.videoStats()!.sent, 1);
  v.advance(50);
  assert.equal(enc.keys.at(-1), true, "needKey after a send without credit");
  v.ws().say({ ev: "credit", ch, messages: 5 });
  enc.emit("delta"); // still waiting for a key: deltas are dropped
  assert.equal(v.sentOn(ch).length, 1);
  enc.emit("key");
  enc.emit("delta");
  assert.deepEqual([v.sentOn(ch).map((f) => f[0]), v.media.videoStats()!.sent], [[1, 1, 2], 3]);

  // the encoder is behind: the grab is skipped (no frame made)
  const frames = vid.frames.length;
  enc.encodeQueueSize = 3;
  v.advance(50);
  assert.equal(vid.frames.length, frames);
  enc.encodeQueueSize = 2;
  v.advance(50);
  assert.equal(vid.frames.length, frames + 1, "encodeQueueSize <= 2 encodes");

  // the camera changes size: same encoder, reconfigured, and a key
  v.preview.videoWidth = 640;
  v.preview.videoHeight = 480;
  v.advance(50);
  assert.equal(vid.encoders.length, 1);
  assert.deepEqual(enc.configs.map((c) => `${c.width}x${c.height}`), ["640x360", "480x360"]);
  assert.deepEqual([vid.frames.at(-1)!.w, vid.frames.at(-1)!.h, enc.keys.at(-1)], [480, 360, true]);

  // camera off: the track is disabled (black frames still go out)
  v.media.setCameraOff(true);
  assert.equal(v.tracks[0].enabled, false);
  v.media.setCameraOff(false);
  assert.equal(v.tracks[0].enabled, true);

  // the track ends: the loop stops
  v.tracks[0].readyState = "ended";
  const n = vid.frames.length;
  v.advance(300);
  assert.equal(vid.frames.length, n);
  v.media.close();
  assert.equal(enc.state, "closed");
});

test("calls 096 video-only: no AudioContext, registers, takes and opens only video, never onState", async (t) => {
  const v = windowVideo(t);
  assert.deepEqual(await v.media.prepare("video"), { p2p: { peerId: "me", hint: "my-hint" } });
  const ws = v.ws();
  assert.deepEqual(ws.of("register").map((r) => [r.protocol, r.framing]), [[VIDEO_PROTOCOL, "live"]]);
  assert.deepEqual([v.asked.length, v.opens()], [0, []], "prepare opens no camera and no channel");
  ws.say({ ev: "incoming", ch: 90, peer: "callee", protocol: AUDIO_PROTOCOL }); // not registered: the node's client resets it
  ws.say({ ev: "incoming", ch: 91, peer: "callee", protocol: VIDEO_PROTOCOL });
  ws.say({ ev: "incoming", ch: 92, peer: "eve", protocol: VIDEO_PROTOCOL });
  assert.deepEqual(ws.resets(), [90], "video held until the answer names the callee");
  await v.media.accept(CALLEE);
  await settle();
  assert.deepEqual(ws.resets(), [90, 92]);
  assert.deepEqual(v.opens(), [VIDEO_PROTOCOL], "no audio channel");
  assert.equal(ws.of("register").length, 1, "accept reuses prepare's session");
  assert.equal(vid.audioContexts, 0, "no AudioContext");

  // the other side's video: the stream is told only at the first picture
  ws.frame(91, chunk("delta", 1, [5, 5]));
  assert.deepEqual(v.dec().chunks, [], "a delta before any key is skipped");
  ws.frame(91, chunk("key", 2, [5, 5]));
  ws.frame(91, chunk("delta", 3, [5, 5]));
  assert.deepEqual(v.dec().chunks, ["key", "delta"]);
  assert.deepEqual(v.dec().config, { codec: "vp8", optimizeForLatency: true });
  assert.equal(v.remotes.length, 0, "no stream before a picture: a blank one would pass the filter");
  v.dec().picture();
  v.dec().picture();
  assert.deepEqual([v.remotes.length, v.remotes[0].getVideoTracks().length, v.media.videoStats()!.decoded], [1, 1, 2]);

  // stalls and closes are the host's business here
  ws.say({ ev: "stalled", ch: 91 });
  ws.say({ ev: "closed", ch: 91 });
  ws.say({ ev: "stalled", ch: 1 });
  v.advance(16_000);
  assert.deepEqual([v.states, v.errors], [[], []]);
  v.media.close();
  assert.equal(ws.closed, true);
});

test("calls 096 video-only: a callee answers on prepare's session; accept media audio releases everything", async (t) => {
  const v = windowVideo(t);
  await v.media.prepare("video");
  const ws = v.ws();
  assert.deepEqual(await v.media.answer("video", { p2p: { peerId: "caller", hint: "hc" } }), { p2p: { peerId: "me", hint: "my-hint" } });
  await settle();
  assert.equal(FakeSocket.last, ws, "one session");
  assert.deepEqual([v.asked.length, ws.of("open").map((r) => [r.peer, r.protocol, r.hint])], [1, [["caller", VIDEO_PROTOCOL, "hc"]]]);
  v.media.close();

  t.mock.timers.reset();
  const voice = windowVideo(t);
  await voice.media.prepare("video");
  await voice.media.accept({ ...CALLEE, media: "audio" });
  assert.deepEqual([voice.media.audioOnly, voice.asked.length, voice.ws().closed, voice.opens()], [true, 0, true, []], "voice: no camera, session closed");
  await assert.rejects(voice.media.prepare("video"), /ended/);
});

for (const name of ["NotFoundError", "NotAllowedError", "NotReadableError"]) {
  test(`calls 096 video-only: a camera failing with ${name} leaves the call receive-only`, async (t) => {
    const v = windowVideo(t, { camera: () => Promise.reject(Object.assign(new Error(name), { name })) });
    await v.media.prepare("video");
    await v.media.accept(CALLEE); // does not throw
    await settle();
    assert.deepEqual([v.errors, v.opens(), v.media.localStream], [["camera"], [], null], "nothing opened: we send nothing");
    v.ws().say({ ev: "incoming", ch: 91, peer: "callee", protocol: VIDEO_PROTOCOL });
    v.ws().frame(91, chunk("key", 1, [5]));
    v.dec().picture();
    assert.deepEqual([v.remotes.length, v.media.videoStats()], [1, { sent: 0, decoded: 1, keyRequests: 0 }], "we still see them");
    assert.deepEqual(v.states, []);
    v.media.close();
  });
}

test("calls 096 video-only: a preview that never plays (5 s) or is missing is a camera failure; the camera is released", async (t) => {
  const v = windowVideo(t, { play: () => new Promise<void>(() => {}) });
  await v.media.prepare("video");
  const accepting = v.media.accept(CALLEE);
  await settle();
  assert.deepEqual(v.errors, []);
  v.advance(4999);
  await settle();
  assert.deepEqual(v.errors, [], "still waiting");
  v.advance(1);
  await accepting;
  assert.deepEqual([v.errors, v.tracks.map((x) => x.readyState), v.preview.srcObject, v.opens()], [["camera"], ["ended"], null, []]);
  v.media.close();

  t.mock.timers.reset();
  const bare = windowVideo(t, { preview: false });
  await bare.media.prepare("video");
  await bare.media.accept(CALLEE);
  assert.deepEqual([bare.errors, bare.tracks.map((x) => x.readyState)], [["camera"], ["ended"]]);
  bare.media.close();
});

test("calls 096 video-only: an encoder error goes receive-only; the session closing stops video, the call goes on", async (t) => {
  const v = windowVideo(t);
  await v.media.prepare("video");
  v.picture(); // the camera has a picture as soon as it plays: the loop's first slot grabs
  await v.media.accept(CALLEE);
  await settle();
  v.ws().say({ ev: "incoming", ch: 91, peer: "callee", protocol: VIDEO_PROTOCOL });
  v.enc().error(new Error("encoder broke"));
  assert.deepEqual([v.errors, v.enc().state, v.tracks[0].readyState, v.preview.srcObject], [["encoder"], "closed", "ended", null]);
  assert.deepEqual(v.ws().resets(), [1], "our sending channel reset");
  const frames = vid.frames.length;
  v.advance(200);
  assert.equal(vid.frames.length, frames, "the grab loop stopped");
  v.enc().error(new Error("again"));
  assert.deepEqual(v.errors, ["encoder"], "told once");
  v.ws().frame(91, chunk("key", 1, [5]));
  assert.deepEqual(v.dec().chunks, ["key"], "still receiving");

  v.ws().close(); // rtc-node went away
  assert.deepEqual([v.errors, v.states], [["encoder", "node"], []]);
  await assert.rejects(v.media.accept(CALLEE), /no answer/);
});

test("calls 096 video-only: protocol_taken is retried once after a second; a second refusal, or audio mode, fails", async (t) => {
  let v = windowVideo(t);
  FakeSocket.registerErrors = [{ code: "protocol_taken", message: "taken" }];
  let done = false;
  const prep = v.media.prepare("video").then(() => (done = true));
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(done, false);
  v.advance(999);
  await settle();
  assert.equal(done, false, "waits a second");
  v.advance(1);
  await prep;
  assert.deepEqual(v.ws().of("register").map((r) => r.protocol), [VIDEO_PROTOCOL, VIDEO_PROTOCOL]);
  v.media.close();

  t.mock.timers.reset();
  v = windowVideo(t);
  FakeSocket.registerErrors = [{ code: "protocol_taken" }, { code: "protocol_taken" }];
  const twice = assert.rejects(v.media.prepare("video"), /protocol_taken/);
  for (let i = 0; i < 5; i++) await settle();
  v.advance(1000);
  await twice;
  v.media.close();

  t.mock.timers.reset();
  v = windowVideo(t);
  FakeSocket.registerErrors = [{ code: "other", message: "boom" }];
  await assert.rejects(v.media.prepare("video"), /boom/, "only protocol_taken is retried");
  v.media.close();

  t.mock.timers.reset();
  v = windowVideo(t, { audio: true });
  FakeSocket.registerErrors = [{ code: "protocol_taken", message: "taken" }];
  await assert.rejects(v.media.prepare("video"), /taken/, "a whole call (Windows) does not retry");
  v.media.close();
});

test("calls 096 key requests: a gap skips to the next key and asks for one (<= 1/s, counted only when sent)", async (t) => {
  const v = windowVideo(t);
  await v.media.prepare("video");
  await v.media.accept(CALLEE);
  await settle();
  const ws = v.ws();
  ws.say({ ev: "incoming", ch: 91, peer: "callee", protocol: VIDEO_PROTOCOL });
  ws.frame(91, chunk("key", 1, [5]));
  ws.frame(91, chunk("delta", 2, [5]));
  ws.say({ ev: "gap", ch: 91, lost: 2 }); // no credit to answer on
  assert.deepEqual([v.sentOn(91), v.media.videoStats()!.keyRequests], [[], 0], "no credit: not sent, not counted");
  ws.frame(91, chunk("delta", 3, [5]));
  assert.deepEqual(v.dec().chunks, ["key", "delta"], "deltas after a gap are useless");
  ws.say({ ev: "credit", ch: 91, messages: 10 });
  ws.say({ ev: "gap", ch: 91, lost: 1 }); // the next gap tries again
  assert.deepEqual([v.sentOn(91), v.media.videoStats()!.keyRequests], [[[KEY_REQUEST]], 1]);
  ws.say({ ev: "gap", ch: 91, lost: 1 });
  v.advance(999);
  ws.say({ ev: "gap", ch: 91, lost: 1 });
  assert.equal(v.media.videoStats()!.keyRequests, 1, "at most once a second");
  v.advance(1);
  ws.say({ ev: "gap", ch: 91, lost: 1 });
  assert.deepEqual([v.sentOn(91).length, v.media.videoStats()!.keyRequests], [2, 2]);
  ws.frame(91, chunk("key", 4, [5]));
  ws.frame(91, chunk("delta", 5, [5]));
  assert.deepEqual(v.dec().chunks, ["key", "delta", "key", "delta"], "the key resumes the picture");

  // a gap on a channel that is no longer the current one asks nothing
  ws.say({ ev: "incoming", ch: 93, peer: "callee", protocol: VIDEO_PROTOCOL });
  assert.ok(ws.resets().includes(91), "the newer channel replaces the old one");
  v.advance(1000);
  ws.say({ ev: "gap", ch: 91, lost: 1 });
  assert.equal(v.media.videoStats()!.keyRequests, 2);

  // a decoder that failed starts over at the next key and asks for one
  ws.say({ ev: "credit", ch: 93, messages: 10 });
  ws.frame(93, chunk("key", 6, [5]));
  const broken = v.dec();
  broken.state = "closed";
  ws.frame(93, chunk("delta", 7, [5]));
  assert.notEqual(v.dec(), broken, "a fresh decoder");
  assert.deepEqual([v.dec().chunks, v.sentOn(93), v.media.videoStats()!.keyRequests], [[], [[KEY_REQUEST]], 3]);
  ws.frame(93, chunk("key", 8, [5]));
  assert.deepEqual(v.dec().chunks, ["key"]);
  v.media.close();
});

test("calls 096 key requests: [3] on our sending channel makes the next frame a key; anything else does not", async (t) => {
  const v = windowVideo(t);
  await v.media.prepare("video");
  v.picture(); // the camera has a picture as soon as it plays: the loop's first slot grabs
  await v.media.accept(CALLEE);
  await settle();
  const enc = v.enc();
  v.ws().say({ ev: "credit", ch: 1, messages: 100 });
  enc.emit("key");
  v.advance(100);
  const keys = () => enc.keys.slice(3); // after the start's two keys and one delta
  assert.deepEqual(enc.keys, [true, true, false]);
  for (const bytes of [[KEY_REQUEST, 0], [2], []]) v.ws().frame(1, new Uint8Array(bytes));
  v.ws().say({ ev: "incoming", ch: 91, peer: "callee", protocol: VIDEO_PROTOCOL });
  v.ws().frame(91, new Uint8Array([KEY_REQUEST])); // on the channel we receive: not a request to us
  v.advance(50);
  assert.deepEqual(keys(), [false]);
  v.ws().frame(1, new Uint8Array([KEY_REQUEST]));
  v.advance(50);
  assert.deepEqual(keys(), [false, true], "asked: a key");
  enc.emit("key");
  v.advance(50);
  assert.deepEqual(keys(), [false, true, false]);
  assert.equal(parseChunk(new Uint8Array([KEY_REQUEST])), null, "a key request is never a chunk");
  v.media.close();
});

test("calls 096 key requests: a whole call (Windows) asks too", async (t) => {
  const v = windowVideo(t, { audio: true });
  g.MediaStreamTrackProcessor = class { readable = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) }; };
  await v.media.offer("video");
  await v.media.accept(CALLEE);
  await settle();
  const ws = v.ws();
  assert.deepEqual(ws.of("register").map((r) => r.protocol), [VIDEO_PROTOCOL, AUDIO_PROTOCOL]);
  ws.say({ ev: "incoming", ch: 91, peer: "callee", protocol: VIDEO_PROTOCOL });
  ws.say({ ev: "credit", ch: 91, messages: 1 });
  ws.say({ ev: "gap", ch: 91, lost: 1 });
  assert.deepEqual([v.sentOn(91), v.media.videoStats()!.keyRequests], [[[KEY_REQUEST]], 1]);
  assert.deepEqual(v.states, ["connected"]);
  v.media.close();
});

test("calls 096: the WebRTC media has no video counts", () => {
  assert.equal(createCallMedia({ onState: () => {}, onRemoteStream: () => {} }).videoStats(), null);
});

/** A webview for `detectCallVideo`: everything there and supported, unless overridden. */
function webview(o: { enc?: unknown; dec?: unknown; asked?: any[] } = {}) {
  const asked = o.asked ?? [];
  const check = (which: string, answer: unknown) => async (config: unknown) => {
    asked.push([which, config]);
    return typeof answer === "function" ? answer() : answer;
  };
  return {
    VideoEncoder: { isConfigSupported: check("encoder", "enc" in o ? o.enc : { supported: true }) },
    VideoDecoder: { isConfigSupported: check("decoder", "dec" in o ? o.dec : { supported: true }) },
    VideoFrame: class {},
    HTMLCanvasElement: { prototype: { captureStream() {} } },
    navigator: { mediaDevices: { getUserMedia() {} } },
  };
}

test("calls 096 detectCallVideo: true only with every class and both VP8 configs supported, asked exactly", async () => {
  const asked: any[] = [];
  assert.equal(await detectCallVideo(webview({ asked })), true);
  assert.deepEqual(asked, [
    ["encoder", { codec: "vp8", width: 640, height: 360, bitrate: 600_000, framerate: 20, latencyMode: "realtime" }],
    ["decoder", { codec: "vp8", optimizeForLatency: true }],
  ]);
  const without = (path: string) => {
    const env: any = webview();
    const keys = path.split(".");
    let o = env;
    for (const k of keys.slice(0, -1)) o = o[k];
    delete o[keys.at(-1)!];
    return env;
  };
  for (const path of ["VideoEncoder", "VideoDecoder", "VideoFrame", "VideoEncoder.isConfigSupported", "VideoDecoder.isConfigSupported", "HTMLCanvasElement", "HTMLCanvasElement.prototype.captureStream", "navigator", "navigator.mediaDevices", "navigator.mediaDevices.getUserMedia"])
    assert.equal(await detectCallVideo(without(path)), false, `without ${path}`);
  assert.equal(await detectCallVideo({}), false, "a bare env");
  assert.equal(await detectCallVideo(null), false, "no env at all");
});

test("calls 096 detectCallVideo: unsupported, rejected or thrown checks are false", async () => {
  for (const [enc, dec] of [
    [{ supported: false }, { supported: true }],
    [{ supported: true }, { supported: false }],
    [{ supported: "yes" }, { supported: true }],
    [null, { supported: true }],
    [{ supported: true }, () => Promise.reject(new Error("no"))],
  ])
    assert.equal(await detectCallVideo(webview({ enc, dec })), false, JSON.stringify([enc, dec]));
  const env: any = webview();
  env.VideoEncoder.isConfigSupported = () => {
    throw new TypeError("bad config");
  };
  assert.equal(await detectCallVideo(env), false, "a synchronous throw");
});

test("calls 096 detectCallVideo: no answer within 2 s is false", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let result: boolean | undefined;
  void detectCallVideo(webview({ enc: () => new Promise(() => {}) })).then((r) => (result = r));
  await settle();
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(result, undefined);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(result, false);
});

// ---- TASK-106: the chosen camera and microphone on the webview paths ----

type DevInfo = { kind: string; deviceId: string; label: string };
const DEVS: DevInfo[] = [
  { kind: "audioinput", deviceId: "mic1", label: "Mock audio device 1" },
  { kind: "audioinput", deviceId: "mic2", label: "Mock audio device 2" },
  { kind: "videoinput", deviceId: "cam1", label: "Mock video device 1" },
  { kind: "videoinput", deviceId: "cam2", label: "Mock video device 2" },
];
const CAM1 = { label: "Mock video device 1", web: "cam1" };
const CAM2 = { label: "Mock video device 2", web: "cam2" };
const MIC2 = { label: "Mock audio device 2", web: "mic2" };
const CAM_C = { width: 640, height: 360, frameRate: 20 };
const settleAll = async () => {
  for (let i = 0; i < 10; i++) await settle();
};

/** One device's capture track: `ended` listeners (`unplug`: the browser ends it, no `stop()`), and the frames a
 *  MediaStreamTrackProcessor reads (`push`); `read` is done once the track ends. */
class DevTrack {
  kind: string;
  label: string;
  deviceId: string;
  enabled = true;
  readyState = "live";
  private log: string[];
  private ended: (() => void)[] = [];
  private frames: unknown[] = [];
  private waiting: ((r: { value?: unknown; done: boolean }) => void) | null = null;
  constructor(kind: string, label: string, deviceId: string, log: string[]) {
    this.kind = kind;
    this.label = label;
    this.deviceId = deviceId;
    this.log = log;
  }
  getSettings() { return { deviceId: this.deviceId }; }
  addEventListener(ev: string, f: () => void) { if (ev === "ended") this.ended.push(f); }
  stop() {
    if (this.readyState === "ended") return;
    this.readyState = "ended";
    this.log.push(`stop:${this.label}`);
    this.finish();
  }
  unplug() {
    this.readyState = "ended";
    this.finish();
    for (const f of this.ended) f();
  }
  push(value: unknown) {
    const w = this.waiting;
    this.waiting = null;
    if (w) w({ value, done: false });
    else this.frames.push(value);
  }
  read(): Promise<{ value?: unknown; done: boolean }> {
    if (this.frames.length) return Promise.resolve({ value: this.frames.shift(), done: false });
    if (this.readyState === "ended") return Promise.resolve({ done: true });
    return new Promise((r) => (this.waiting = r));
  }
  private finish() {
    const w = this.waiting;
    this.waiting = null;
    w?.({ done: true });
  }
}

/** `navigator.mediaDevices` as WebKit's mock capture devices behave (TASK-106 probe): an exact unknown id rejects with
 *  `OverconstrainedError`, no id opens the first device of the kind. `unplug(id)` takes a device away and ends its live
 *  tracks; `refuse` makes every `getUserMedia` reject. One per test (it restores the previous one after it). */
function devicesMachine(t: TestContext) {
  const nav = g.navigator;
  const saved = nav.mediaDevices;
  const m = {
    list: DEVS.map((d) => ({ ...d })),
    asked: [] as any[],
    tracks: [] as DevTrack[],
    log: [] as string[],
    refuse: null as Error | null,
    unplug(id: string) {
      m.list = m.list.filter((d) => d.deviceId !== id);
      for (const tr of m.tracks) if (tr.deviceId === id && tr.readyState === "live") tr.unplug();
    },
    track: (label: string) => m.tracks.filter((x) => x.label === label).at(-1)!,
  };
  nav.mediaDevices = {
    enumerateDevices: async () => m.list.map((d) => ({ ...d })),
    getUserMedia: async (c: MediaStreamConstraints) => {
      m.asked.push(structuredClone(c));
      if (m.refuse) throw m.refuse;
      const s = new FakeStream();
      for (const kind of ["audio", "video"] as const) {
        const want = c[kind];
        if (!want) continue;
        const exact = typeof want === "object" ? (want.deviceId as { exact?: string } | undefined)?.exact : undefined;
        const of = m.list.filter((d) => d.kind === `${kind}input`);
        const dev = exact ? of.find((d) => d.deviceId === exact) : of[0];
        if (!dev) throw Object.assign(new Error("no such device"), { name: "OverconstrainedError" });
        const tr = new DevTrack(kind, dev.label, dev.deviceId, m.log);
        m.tracks.push(tr);
        s.addTrack(tr);
      }
      return s;
    },
  };
  t.after(() => {
    nav.mediaDevices = saved;
  });
  return m;
}

/** A peer connection with real-looking senders (`replaceTrack` logged next to the tracks' `stop`). */
let pcLog: string[] = [];
class SwitchPC {
  static last: SwitchPC;
  iceGatheringState = "complete";
  localDescription: unknown;
  senders: any[] = [];
  transceivers: any[] = [];
  constructor() {
    SwitchPC.last = this;
  }
  private sender(track: any) {
    const log = pcLog;
    const s = { track, async replaceTrack(t: any) { log.push(`replace:${t.label}`); s.track = t; } };
    this.senders.push(s);
    return s;
  }
  addTrack(track: any) {
    const s = this.sender(track);
    this.transceivers.push({ sender: s, receiver: { track: { kind: track.kind } } });
    return s;
  }
  addTransceiver(kind: string) {
    const s = this.sender(null);
    this.transceivers.push({ sender: s, receiver: { track: { kind } } });
    return { sender: s };
  }
  getSenders() { return this.senders; }
  getTransceivers() { return this.transceivers; }
  async createOffer() { return { type: "offer", sdp: SDP_VIDEO }; }
  async createAnswer() { return { type: "answer", sdp: SDP_VIDEO }; }
  async setLocalDescription(d: unknown) { this.localDescription = d; }
  async setRemoteDescription() {}
  close() {}
}

function webrtcSwitch(t: TestContext, devices?: CallDevices) {
  t.mock.method(console, "warn", () => {});
  const m = devicesMachine(t);
  const savedPC = g.RTCPeerConnection;
  pcLog = m.log;
  g.RTCPeerConnection = SwitchPC;
  t.after(() => {
    g.RTCPeerConnection = savedPC;
  });
  const fallbacks: string[] = [];
  const media = createCallMedia({ onState() {}, onRemoteStream() {}, onDeviceFallback: (k) => fallbacks.push(k) }, devices ? { devices } : {});
  const live = (kind: string) => media.localStream!.getTracks().find((x) => x.kind === kind) as unknown as DevTrack;
  const sender = (kind: string) => SwitchPC.last.transceivers.find((x) => x.receiver.track.kind === kind).sender;
  return { m, media, fallbacks, live, sender };
}

test("calls 106 callMedia: the chosen devices open exact; a switch replaceTracks the new one, then stops the old, toggles kept", async (t) => {
  const r = webrtcSwitch(t, { videoIn: CAM1 });
  await r.media.offer("video");
  assert.deepEqual(r.m.asked, [{ audio: true, video: { deviceId: { exact: "cam1" } } }]);
  const stream = r.media.localStream!;
  r.media.setMuted(true);
  r.media.setCameraOff(true);
  const [oldCam, mic] = [r.live("video"), r.live("audio")];
  r.m.log.length = 0;

  await r.media.setDevices({ videoIn: CAM2 });
  assert.deepEqual(r.m.asked.at(-1), { video: { deviceId: { exact: "cam2" } } }, "only the changed kind is opened");
  assert.deepEqual(r.m.log, ["replace:Mock video device 2", "stop:Mock video device 1"], "sent first, then the old camera stops");
  assert.equal(r.media.localStream, stream, "the same stream object");
  assert.deepEqual(stream.getTracks().map((x: any) => [x.kind, x.label, x.enabled]), [["audio", "Mock audio device 1", false], ["video", "Mock video device 2", false]], "mute and camera off kept");
  assert.deepEqual([r.sender("video").track.label, r.sender("audio").track, oldCam.readyState], ["Mock video device 2", mic, "ended"]);
  assert.equal(SwitchPC.last.senders.length, 2, "no new sender, no renegotiation");

  const n = r.m.asked.length;
  await r.media.setDevices({ videoIn: { ...CAM2 }, audioOut: { label: "Speakers" } });
  assert.equal(r.m.asked.length, n, "same inputs (a speaker change only): nothing reopened");
  await r.media.setDevices({ videoIn: CAM2, audioIn: MIC2 });
  assert.deepEqual(r.m.asked.at(-1), { audio: { deviceId: { exact: "mic2" } } });
  assert.deepEqual([r.sender("audio").track.label, r.live("audio").enabled, mic.readyState], ["Mock audio device 2", false, "ended"]);
  assert.deepEqual(r.fallbacks, []);
  r.media.close();
  await r.media.setDevices({ videoIn: CAM1 });
  assert.equal(r.m.asked.length, n + 1, "after close: nothing opens");
});

test("calls 106 callMedia: prepared leg: the choice is stored while ringing, opened at accept, switched on the prepared senders", async (t) => {
  const r = webrtcSwitch(t);
  await r.media.prepare("video");
  await r.media.setDevices({ audioIn: MIC2 });
  assert.deepEqual(r.m.asked, [], "no device while ringing");
  await r.media.accept({ sdp: SDP_VIDEO });
  assert.deepEqual(r.m.asked, [{ audio: { deviceId: { exact: "mic2" } }, video: true }]);
  assert.deepEqual([r.sender("audio").track.label, r.sender("video").track.label], ["Mock audio device 2", "Mock video device 1"]);
  await r.media.setDevices({ audioIn: MIC2, videoIn: CAM2 });
  assert.deepEqual([r.sender("video").track.label, r.live("video").label, SwitchPC.last.senders.length], ["Mock video device 2", "Mock video device 2", 2]);
  r.media.close();
});

test("calls 106 callMedia: a video call that turned voice-only opens no camera on a switch", async (t) => {
  const r = webrtcSwitch(t);
  await r.media.prepare("video");
  await r.media.accept({ sdp: SDP_AUDIO });
  assert.equal(r.media.audioOnly, true);
  await r.media.setDevices({ videoIn: CAM2 });
  assert.deepEqual(r.m.asked, [{ audio: true, video: false }]);
  r.media.close();
});

test("calls 106 callMedia: setDevices never rejects; fallback is told only for a chosen kind (gone at a switch or unplugged)", async (t) => {
  const r = webrtcSwitch(t, { audioIn: MIC2 });
  await r.media.offer("video");
  assert.equal(r.live("video").label, "Mock video device 1");
  const firstCam = r.live("video");

  // the default camera unplugged: the next default, nothing to tell (no camera was chosen)
  r.m.unplug("cam1");
  await settleAll();
  assert.deepEqual([r.live("video").label, r.sender("video").track.label, r.fallbacks], ["Mock video device 2", "Mock video device 2", []]);

  // refused: resolves, the camera on stays on
  const cam = r.live("video");
  r.m.refuse = Object.assign(new Error("denied"), { name: "NotAllowedError" });
  await r.media.setDevices({ audioIn: MIC2, videoIn: { label: "Mock video device 2", web: "other-id" } });
  assert.deepEqual([r.live("video"), cam.readyState, r.fallbacks], [cam, "live", []]);
  r.m.refuse = null;

  // a chosen camera that is gone: its default, said once
  await r.media.setDevices({ audioIn: MIC2, videoIn: { label: "Mock video device 9", web: "cam9" } });
  assert.deepEqual(r.fallbacks, ["videoIn"]);
  assert.deepEqual([r.live("video").label, r.live("video") === cam, cam.readyState], ["Mock video device 2", false, "ended"]);

  // a late ended of a track no longer in use changes nothing
  const asked = r.m.asked.length;
  firstCam.unplug();
  cam.unplug();
  await settleAll();
  assert.equal(r.m.asked.length, asked);

  // the chosen microphone unplugged: its default, said
  r.m.unplug("mic2");
  await settleAll();
  assert.deepEqual(r.fallbacks, ["videoIn", "audioIn"]);
  assert.deepEqual([r.live("audio").label, r.sender("audio").track.label], ["Mock audio device 1", "Mock audio device 1"]);

  r.media.close();
  r.m.unplug("mic1");
  await settleAll();
  assert.deepEqual([r.m.asked.length, r.fallbacks.length], [asked + 1, 2], "after close: nothing");
});

/** WebCodecs fakes for a whole libp2p call on WebView2 (MediaStreamTrackProcessor reads the `DevTrack`s). */
class FakeAudioEncoder {
  static all: FakeAudioEncoder[] = [];
  state = "unconfigured";
  config: any;
  encoded = 0;
  constructor() { FakeAudioEncoder.all.push(this); }
  configure(c: any) { this.config = c; this.state = "configured"; }
  encode() { this.encoded++; }
  close() { this.state = "closed"; }
}
class DevProcessor {
  readable: any;
  constructor({ track }: { track: DevTrack }) {
    this.readable = { getReader: () => ({ read: () => track.read(), cancel: async () => {} }) };
  }
}

function mstpCall(t: TestContext, devices?: CallDevices) {
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = devicesMachine(t);
  const saved = { mstp: g.MediaStreamTrackProcessor, enc: g.VideoEncoder, aenc: g.AudioEncoder };
  Object.assign(g, { MediaStreamTrackProcessor: DevProcessor, VideoEncoder: FakeVideoEncoder, AudioEncoder: FakeAudioEncoder });
  t.after(() => Object.assign(g, { MediaStreamTrackProcessor: saved.mstp, VideoEncoder: saved.enc, AudioEncoder: saved.aenc }));
  vid.encoders = [];
  FakeAudioEncoder.all = [];
  const fallbacks: string[] = [];
  const media = createCallLibp2p({ url: V3, token: "t" }, { onState() {}, onRemoteStream() {}, onDeviceFallback: (k) => fallbacks.push(k) }, {}, devices ? { devices } : {});
  const live = (kind: string) => media.localStream!.getTracks().find((x) => x.kind === kind) as unknown as DevTrack;
  const frame = (w: number, h: number) => ({ displayWidth: w, displayHeight: h, close() {} });
  const sound = () => ({ sampleRate: 48_000, numberOfChannels: 1, close() {} });
  const chOf = (protocol: string) => FakeSocket.last.of("open").findIndex((r) => r.protocol === protocol) + 1;
  return { m, media, fallbacks, live, frame, sound, chOf, enc: () => vid.encoders.at(-1)! };
}

test("calls 106 libp2p MSTP: a camera switch restarts its loop on the same encoder with a key next; a microphone switch gets a new encoder", async (t) => {
  const c = mstpCall(t, { videoIn: CAM1 });
  await c.media.offer("video");
  await c.media.accept(CALLEE);
  await settleAll();
  assert.deepEqual(c.m.asked, [{ audio: { channelCount: 1 }, video: { ...CAM_C, deviceId: { exact: "cam1" } } }]);
  FakeSocket.last.say({ ev: "credit", ch: c.chOf(VIDEO_PROTOCOL), messages: 20 });
  const [cam1, mic1] = [c.live("video"), c.live("audio")];
  cam1.push(c.frame(1280, 720));
  mic1.push(c.sound());
  await settleAll();
  const enc = c.enc();
  assert.deepEqual([enc.configs.map((x) => `${x.width}x${x.height}`), enc.keys, FakeAudioEncoder.all.length], [["1280x720"], [true], 1]);
  enc.emit("key");
  enc.emit("delta");
  assert.equal(c.media.videoStats()!.sent, 2);

  c.m.log.length = 0;
  await c.media.setDevices({ videoIn: CAM2 });
  assert.deepEqual(c.m.asked.at(-1), { video: { ...CAM_C, deviceId: { exact: "cam2" } } }, "the camera alone, the call's constraints");
  assert.deepEqual([c.m.log, c.live("video").label, c.live("audio")], [["stop:Mock video device 1"], "Mock video device 2", mic1]);
  enc.emit("delta");
  assert.equal(c.media.videoStats()!.sent, 2, "needKey: no delta before the next key");
  c.live("video").push(c.frame(640, 480));
  await settleAll();
  assert.equal(vid.encoders.length, 1, "the same encoder");
  assert.deepEqual([enc.configs.map((x) => `${x.width}x${x.height}`), enc.keys], [["1280x720", "640x480"], [true, true]], "reconfigured for the new size, a key");
  enc.emit("key");
  assert.equal(c.media.videoStats()!.sent, 3);
  cam1.push(c.frame(1280, 720)); // the old camera's loop has ended
  await settleAll();
  assert.equal(enc.keys.length, 2);

  await c.media.setDevices({ videoIn: CAM2, audioIn: MIC2 });
  assert.deepEqual(c.m.asked.at(-1), { audio: { channelCount: 1, deviceId: { exact: "mic2" } } });
  await settleAll();
  assert.equal(FakeAudioEncoder.all[0].state, "closed", "the old loop closed its own encoder");
  c.live("audio").push(c.sound());
  await settleAll();
  assert.deepEqual(FakeAudioEncoder.all.map((e) => [e.state, e.encoded]), [["closed", 1], ["configured", 1]]);
  assert.deepEqual(c.fallbacks, []);
  c.media.close();
});

test("calls 106 libp2p MSTP: a call taken as voice opens no camera on a switch; the microphone still switches", async (t) => {
  const c = mstpCall(t);
  await c.media.offer("video");
  await c.media.accept({ ...CALLEE, media: "audio" });
  await settleAll();
  await c.media.setDevices({ videoIn: CAM2 });
  assert.deepEqual([c.m.asked.length, c.media.localStream!.getVideoTracks().length], [1, 0]);
  await c.media.setDevices({ videoIn: CAM2, audioIn: MIC2 });
  assert.deepEqual([c.m.asked.length, c.live("audio").label], [2, "Mock audio device 2"]);
  c.media.close();
});

test("calls 106 libp2p element: a camera switch plays the new one in the preview, a key next, timestamps strictly increasing", async (t) => {
  const v = windowVideo(t);
  const m = devicesMachine(t);
  await v.media.setDevices({ videoIn: CAM2 });
  await v.media.prepare("video");
  assert.deepEqual(m.asked, [], "stored before capture");
  v.picture();
  await v.media.accept(CALLEE);
  await settleAll();
  assert.deepEqual(m.asked, [{ video: { ...CAM_C, deviceId: { exact: "cam2" } } }]);
  assert.equal(v.preview.srcObject, v.media.localStream);
  const ch = 1;
  v.ws().say({ ev: "credit", ch, messages: 50 });
  const enc = v.enc();
  enc.emit("key");
  v.advance(200);
  assert.equal(v.sentOn(ch).length, 1);
  const before = vid.frames.length;
  const old = v.media.localStream!.getVideoTracks()[0] as unknown as DevTrack;

  await v.media.setDevices({ videoIn: CAM1 });
  assert.equal(v.preview.plays, 2, "the new camera plays first");
  assert.equal((v.preview.srcObject as FakeStream).getVideoTracks()[0].label, "Mock video device 1");
  assert.deepEqual([old.readyState, (v.media.localStream!.getVideoTracks()[0] as any).label], ["ended", "Mock video device 1"]);
  enc.emit("delta");
  assert.equal(v.sentOn(ch).length, 1, "needKey after the switch");
  v.advance(500);
  const after = vid.frames.length - before;
  assert.ok(after >= 10 && after <= 12, `one loop left: ${after} frames in 500 ms`);
  assert.equal(enc.keys[before], true, "the new loop's first frame is a key");
  const ts = vid.frames.map((f) => f.ts);
  assert.ok(ts.every((x, i) => i === 0 || x > ts[i - 1]), `strictly increasing: ${ts.slice(before - 2, before + 3)}`);
  enc.emit("key");
  assert.equal(v.sentOn(ch).length, 2);
  assert.deepEqual([vid.encoders.length, v.fallbacks, v.errors], [1, [], []]);
  v.media.close();
});

test("calls 106 libp2p element: after a switch the preview plays localStream itself; no played stream holds a stopped camera, close detaches first", async (t) => {
  // core-5 fix: WebKitGTK froze the call window on Hang up when the preview played a second stream holding local's track.
  const v = windowVideo(t);
  devicesMachine(t);
  const pv = v.preview as typeof v.preview & { pause(): void; pauses: number };
  pv.pauses = 0;
  pv.pause = () => void pv.pauses++;
  /** Tracks of the stream the preview plays when `tr` stops (null: no stream). */
  const atStop = new Map<DevTrack, unknown[] | null>();
  const watch = (tr: DevTrack) => {
    const stop = tr.stop.bind(tr);
    tr.stop = () => {
      atStop.set(tr, pv.srcObject ? [...(pv.srcObject as FakeStream).getTracks()] : null);
      stop();
    };
  };
  await v.media.prepare("video");
  v.picture();
  await v.media.accept(CALLEE);
  await settleAll();
  const local = v.media.localStream!;
  const cam1 = local.getVideoTracks()[0] as unknown as DevTrack;
  watch(cam1);

  await v.media.setDevices({ videoIn: CAM2 });
  assert.equal(v.preview.srcObject, v.media.localStream, "one stream: the preview plays localStream after the switch");
  assert.equal(v.media.localStream, local, "the same MediaStream object");
  const cam2 = local.getVideoTracks()[0] as unknown as DevTrack;
  assert.deepEqual([cam1.readyState, cam2.label, local.getVideoTracks().length], ["ended", "Mock video device 2", 1]);
  assert.ok(atStop.has(cam1) && !atStop.get(cam1)?.includes(cam1), "the old camera stopped while in no stream the preview plays");
  watch(cam2);

  await v.media.setDevices({ videoIn: CAM1 });
  assert.equal(v.preview.srcObject, v.media.localStream, "still one stream after a second switch");
  assert.ok(atStop.has(cam2) && !atStop.get(cam2)?.includes(cam2), "nor the second one");
  const cam1b = local.getVideoTracks()[0] as unknown as DevTrack;
  watch(cam1b);

  v.media.close();
  assert.deepEqual([atStop.get(cam1b), v.preview.srcObject, pv.pauses >= 1], [null, null, true], "close: preview paused and emptied before the camera stops");
  assert.equal(cam1b.readyState, "ended");
});

test("calls 106 libp2p element: a new camera that does not play is stopped and the old one stays in the preview", async (t) => {
  let fail = false;
  const v = windowVideo(t, { play: () => (fail ? Promise.reject(new Error("no play")) : Promise.resolve()) });
  const m = devicesMachine(t);
  await v.media.prepare("video");
  v.picture();
  await v.media.accept(CALLEE);
  await settleAll();
  const old = v.media.localStream!.getVideoTracks()[0] as unknown as DevTrack;
  fail = true;
  await v.media.setDevices({ videoIn: CAM2 }); // resolves
  assert.equal(m.track("Mock video device 2").readyState, "ended");
  assert.deepEqual([old.readyState, v.preview.srcObject === v.media.localStream, v.media.localStream!.getVideoTracks()[0] === (old as any)], ["live", true, true]);
  assert.deepEqual([v.fallbacks, v.errors], [[], []]);
  v.media.close();
});

test("calls 106 libp2p video-only: an unplugged chosen camera falls back to the default; with none left it is receive-only", async (t) => {
  const v = windowVideo(t);
  const m = devicesMachine(t);
  await v.media.setDevices({ videoIn: CAM2 });
  await v.media.prepare("video");
  v.picture();
  await v.media.accept(CALLEE);
  await settleAll();
  m.unplug("cam2");
  await settleAll();
  assert.deepEqual([v.fallbacks, v.errors, (v.media.localStream!.getVideoTracks()[0] as any).label], [["videoIn"], [], "Mock video device 1"]);
  assert.equal((v.preview.srcObject as FakeStream).getVideoTracks()[0].label, "Mock video device 1");
  m.unplug("cam1");
  await settleAll();
  assert.deepEqual([v.errors, v.media.localStream, v.preview.srcObject, v.fallbacks], [["camera"], null, null, ["videoIn"]], "receive-only, no second notice");
  const asked = m.asked.length;
  await v.media.setDevices({ videoIn: CAM1 });
  assert.equal(m.asked.length, asked, "receive-only stays receive-only");
  v.media.close();
});

// ---- TASK-103: window release (close promises; the window releases on the host's op "end") ----

const isPromise = (p: unknown): p is Promise<unknown> => !!p && typeof (p as Promise<unknown>).then === "function";
/** The state of what `f` returns, read after a settle; a synchronous throw counts as a rejection. */
function watch(f: () => unknown, what: string) {
  let p: unknown;
  try {
    p = f();
  } catch (e) {
    p = Promise.reject(e);
  }
  assert.ok(isPromise(p), `${what} returns a promise`);
  const s = { v: "pending" as "pending" | "resolved" | "rejected" };
  p.then(() => (s.v = "resolved"), () => (s.v = "rejected"));
  return s;
}
const settled = async () => {
  for (let i = 0; i < 5; i++) await settle();
};
/** Sockets close only when the test says (`finishClose`). */
function holdClose(t: TestContext) {
  FakeSocket.holdClose = true;
  t.after(() => {
    FakeSocket.holdClose = false;
    FakeSocket.refuse = false;
  });
}
const noMedia = { onState: () => {}, onRemoteStream: () => {} };

test("calls 103 rtcNode: close() resolves only after the socket's close event, at once when already gone, never rejects", async (t) => {
  holdClose(t);
  const node = await RtcNode.connect(V3, { token: "t" });
  const ws = FakeSocket.last;
  const first = watch(() => node.close(), "RtcNode.close()");
  const second = watch(() => node.close(), "RtcNode.close() twice");
  await settled();
  assert.deepEqual([ws.closed, node.closed, first.v, second.v], [true, false, "pending", "pending"], "asked to close, the socket not closed yet");
  ws.finishClose();
  await settled();
  assert.deepEqual([node.closed, first.v, second.v], [true, "resolved", "resolved"]);
  const after = watch(() => node.close(), "RtcNode.close() after the close event");
  await settled();
  assert.equal(after.v, "resolved", "already closed: at once");

  // the node closed the socket first
  const dropped = await RtcNode.connect(V3, { token: "t" });
  FakeSocket.last.finishClose();
  const late = watch(() => dropped.close(), "RtcNode.close() of a dropped session");
  await settled();
  assert.equal(late.v, "resolved");

  // a socket whose close throws: resolved, not rejected (and not thrown)
  const odd = await RtcNode.connect(V3, { token: "t" });
  FakeSocket.last.close = () => {
    throw new Error("InvalidAccessError");
  };
  const thrown = watch(() => odd.close(), "RtcNode.close() on a throwing socket");
  await settled();
  assert.equal(thrown.v, "resolved");
});

test("calls 103 libp2p: close() resolves only after its rtc-node socket closed; without a session at once; never rejects", async (t) => {
  holdClose(t);
  t.mock.method(console, "warn", () => {});
  const media = createCallLibp2p({ url: V3, token: "t" }, noMedia);
  await media.prepare("audio");
  const ws = FakeSocket.last;
  const s = watch(() => media.close(), "createCallLibp2p close()");
  await settled();
  assert.deepEqual([ws.closed, s.v], [true, "pending"], "the socket is closing; close waits for it");
  ws.finishClose();
  await settled();
  assert.equal(s.v, "resolved");
  const again = watch(() => media.close(), "createCallLibp2p close() again");
  await settled();
  assert.equal(again.v, "resolved");

  // video-only (window video) the same
  const video = createCallLibp2p({ url: V3, token: "t" }, noMedia, {}, { audio: false });
  await video.prepare("video");
  const vws = FakeSocket.last;
  const v = watch(() => video.close(), "video-only close()");
  await settled();
  assert.equal(v.v, "pending");
  vws.finishClose();
  await settled();
  assert.equal(v.v, "resolved");

  const idle = watch(() => createCallLibp2p({ url: V3, token: "t" }, noMedia).close(), "close() with no session");
  await settled();
  assert.equal(idle.v, "resolved", "no session, nothing to wait for");
});

test("calls 103 libp2p: close() while the session is still connecting waits for that session's close", async (t) => {
  holdClose(t);
  t.mock.method(console, "warn", () => {});
  const media = createCallLibp2p({ url: V3, token: "t" }, noMedia, {}, { audio: false });
  const preparing = media.prepare("video");
  preparing.catch(() => {});
  const ws = FakeSocket.last; // made synchronously by RtcNode.connect
  const s = watch(() => media.close(), "close() during connect");
  await settled();
  assert.deepEqual([ws.closed, s.v], [true, "pending"], "the late session is closed, and close waits for its socket");
  ws.finishClose();
  await settled();
  assert.equal(s.v, "resolved");
  await assert.rejects(preparing, /ended/);

  // a session that never comes (the node refuses): resolved, not rejected
  FakeSocket.refuse = true;
  const refused = createCallLibp2p({ url: V3, token: "t" }, noMedia);
  refused.prepare("audio").catch(() => {});
  const r = watch(() => refused.close(), "close() of a refused session");
  await settled();
  assert.equal(r.v, "resolved");
});

test("calls 103 callMedia: the WebRTC close() resolves at once, prepared or never used", async (t) => {
  const saved = g.RTCPeerConnection;
  t.after(() => (g.RTCPeerConnection = saved));
  const pcs: { closed: boolean }[] = [];
  g.RTCPeerConnection = class {
    iceGatheringState = "complete";
    localDescription: unknown;
    closed = false;
    constructor() { pcs.push(this); }
    addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
    async createOffer() { return { type: "offer", sdp: SDP_AUDIO }; }
    async setLocalDescription(d: unknown) { this.localDescription = d; }
    close() { this.closed = true; }
  };
  const m = createCallMedia(noMedia);
  await m.prepare("audio");
  const s = watch(() => m.close(), "createCallMedia close()");
  await settled();
  assert.deepEqual([pcs[0].closed, s.v], [true, "resolved"], "pc.close() is synchronous");
  const idle = watch(() => createCallMedia(noMedia).close(), "createCallMedia close() unused");
  await settled();
  assert.equal(idle.v, "resolved");
});

/** WebCodecs, canvas capture and the camera API as `detectCallVideo` asks for them (window video's verdict yes). */
function videoCapable(t: TestContext) {
  const keys = ["VideoEncoder", "VideoDecoder", "VideoFrame", "HTMLCanvasElement"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, g[k]]));
  const supported = async () => ({ supported: true });
  g.VideoEncoder = Object.assign(class extends FakeVideoEncoder {}, { isConfigSupported: supported });
  g.VideoDecoder = Object.assign(class extends FakeVideoDecoder {}, { isConfigSupported: supported });
  g.VideoFrame = FakeVideoFrame;
  g.HTMLCanvasElement = class { captureStream() {} };
  t.after(() => Object.assign(g, saved));
}
const PEER_BOB = { key: "k", name: "Bob" };
/** A Linux/macOS window-video libp2p `open` (audio in the host, video in the window's own rtc-node session). */
const wvOpen = (call: string, role: "caller" | "callee" = "caller") => ({
  v: 1, op: "open", call, role, media: "video", backend: "libp2p", hostMedia: true, windowVideo: true, node: V3, nodeToken: "wt", peer: PEER_BOB,
  ...(role === "callee" ? { p2p: { peerId: "caller", hint: "" } } : {}),
});
/** Posts until `ev` shows up (at most a few rounds). */
async function until(take: () => any[], ev: string): Promise<any[]> {
  const got: any[] = [];
  for (let i = 0; i < 20 && !got.some((m) => m.ev === ev); i++) {
    await settle();
    got.push(...take());
  }
  return got;
}

test("calls 103 window: op end from the host closes the window-video session, then posts released once (remote hang-up)", async (t) => {
  holdClose(t);
  videoCapable(t);
  t.mock.method(console, "warn", () => {});
  const { $, take } = await callWindow(t, "release-remote");
  const call = "a".repeat(32);
  const before = FakeSocket.last;
  g.window.radicaCall(wvOpen(call));
  const verdict = await until(take, "video");
  assert.deepEqual(verdict.filter((m) => m.ev === "video"), [{ v: 1, call, ev: "video", ok: true }], "window video registered its session");
  const ws = FakeSocket.last;
  assert.notEqual(ws, before);
  assert.deepEqual([ws.url, ws.of("register").map((r) => r.protocol), ws.closed], [V3, [VIDEO_PROTOCOL], false]);

  g.window.radicaCall({ v: 1, op: "end", call: "b".repeat(32) }); // another call's end: ignored
  await settled();
  assert.deepEqual([ws.closed, take()], [false, []]);

  g.window.radicaCall({ v: 1, op: "end", call });
  assert.equal(ws.closed, true, "the window closes its rtc-node session on the host's end");
  assert.deepEqual([$("status").textContent, $("hangup").hidden, $("mute").hidden], ["Call ended", true, true], "finish ran");
  await settled();
  assert.deepEqual(take(), [], "released waits for the socket's close");
  ws.finishClose();
  await settled();
  assert.deepEqual(take(), [{ v: 1, call, ev: "released" }]);

  g.window.radicaCall({ v: 1, op: "end", call });
  await settled();
  assert.deepEqual(take(), [], "released once per call");
});

test("calls 103 window: after a local Hang up the host's op end gets released once, only then", async (t) => {
  holdClose(t);
  videoCapable(t);
  t.mock.method(console, "warn", () => {});
  const { $, take } = await callWindow(t, "release-local");
  const call = "c".repeat(32);
  g.window.radicaCall(wvOpen(call));
  await until(take, "video");
  const ws = FakeSocket.last;
  $("hangup").listeners.click();
  assert.equal(ws.closed, true, "Hang up closes the session at once (finish)");
  assert.deepEqual(take(), [{ v: 1, call, ev: "hangup" }]);
  ws.finishClose();
  await settled();
  assert.deepEqual(take(), [], "no released before the host's end");

  g.window.radicaCall({ v: 1, op: "end", call });
  await settled();
  assert.deepEqual(take(), [{ v: 1, call, ev: "released" }], "the window already ended: released all the same");
  g.window.radicaCall({ v: 1, op: "end", call });
  await settled();
  assert.deepEqual(take(), [], "once");
});

test("calls 103 window: a session whose close hangs is released at RELEASE_MAX_MS (600 ms), not before", async (t) => {
  holdClose(t);
  videoCapable(t);
  t.mock.method(console, "warn", () => {});
  const { take } = await callWindow(t, "release-hung");
  const call = "d".repeat(32);
  g.window.radicaCall(wvOpen(call));
  await until(take, "video");
  const ws = FakeSocket.last;
  g.window.radicaCall({ v: 1, op: "end", call });
  assert.equal(ws.closed, true);
  await settled();
  t.mock.timers.tick(599);
  await settled();
  assert.deepEqual(take(), [], "before the bound");
  t.mock.timers.tick(1);
  await settled();
  assert.deepEqual(take(), [{ v: 1, call, ev: "released" }], "at the bound, the socket still closing");
  ws.finishClose();
  await settled();
  assert.deepEqual(take(), [], "the late close event posts nothing more");
});

test("calls 103 window: controls only (rust) or a ringing callee: op end posts released at once; Windows' whole-libp2p window too", async (t) => {
  holdClose(t);
  t.mock.method(console, "warn", () => {});
  const rust = await callWindow(t, "release-rust");
  const call = "e".repeat(32);
  g.window.radicaCall({ v: 1, op: "open", call, role: "callee", media: "audio", backend: "rust", peer: PEER_BOB, offer: "o" });
  g.window.radicaCall({ v: 1, op: "end", call });
  await settled();
  assert.deepEqual(rust.take(), [{ v: 1, call, ev: "released" }], "nothing to release");
  assert.equal(rust.$("status").textContent, "Call ended");
  assert.deepEqual([rust.$("accept").hidden, rust.$("decline").hidden], [true, true]);

  // Windows: the window carries the whole libp2p call (audio + video) on its own session. Its microphone loop needs a
  // MediaStreamTrackProcessor (an earlier test's double `windowVideo()` restore can leave it undefined).
  const mstp = g.MediaStreamTrackProcessor;
  t.after(() => (g.MediaStreamTrackProcessor = mstp));
  g.MediaStreamTrackProcessor = class {
    readable = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
  };
  t.mock.timers.reset();
  const win = await callWindow(t, "release-windows");
  const wcall = "f".repeat(32);
  g.window.radicaCall({ v: 1, op: "open", call: wcall, role: "callee", media: "audio", backend: "libp2p", peer: PEER_BOB, node: V3, nodeToken: "t", p2p: { peerId: "caller", hint: "" } });
  win.$("accept").listeners.click();
  const answered = await until(win.take, "answer");
  assert.ok(answered.some((m) => m.ev === "answer"), "answered on the window's session");
  const ws = FakeSocket.last;
  g.window.radicaCall({ v: 1, op: "end", call: wcall });
  assert.equal(ws.closed, true, "the window closes its session on the host's end");
  await settled();
  assert.deepEqual(win.take(), []);
  ws.finishClose();
  await settled();
  assert.deepEqual(win.take(), [{ v: 1, call: wcall, ev: "released" }]);
});
