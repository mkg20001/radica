// TASK-084 phases B and C: libp2p framing and peer-id check, the rtc-node client, mixed webview/rust media and the
// call window's `rust` contract. TASK-092: rtc-node protocol v3 (hello, grants, live framing), the audio downgrade, and
// the call window's `hostMedia` and local-node approval. Sockets, devices, codecs and the DOM are fakes: no rtc-node,
// camera or window.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AUDIO_PROTOCOL, VIDEO_PROTOCOL, createCallLibp2p, createPeerGate, packChunk, parseChunk } from "../src/callLibp2p.ts";
import { createCallMedia, sdpHasVideo } from "../src/callMedia.ts";
import { RtcNode, helloParams, type RtcChannel } from "../src/rtcNode.ts";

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
  close() {
    this.closed = true;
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
