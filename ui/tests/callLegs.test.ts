// Run with: npm test
// TASK-095 test-4: the call window's legs (callLegs.ts) and the webview leg prepared without devices (callMedia.ts
// `prepare`). A dual caller offers WebRTC and libp2p at once; devices open only on the leg the callee chose, the other
// closes. Also the callee's "Enable … and answer". The media factories are fakes that count captures; `callMedia` runs on
// a fake `RTCPeerConnection` and a fake `getUserMedia`. No window, device or rtc-node.
import test from "node:test";
import assert from "node:assert/strict";
import * as callLegsModule from "../src/callLegs.ts";
import { createCallLegs, createEnableCallee, nodeAccess, type CallLegsDeps } from "../src/callLegs.ts";
import { createCallMedia, type CallMedia, type CallMediaDeps } from "../src/callMedia.ts";
import type { CallDescription, CallMediaKind, WindowOpen } from "../src/calls.ts";

const g = globalThis as any;
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((done) => setImmediate(done));
};
const CALL = "1".repeat(32);
const PEER = { key: "b".repeat(64), name: "Bob" };
const NODE = "ws://127.0.0.1:41234/v3";
const P2P_B = { peerId: "12D3KooWbob", hint: "hb" };

/** A fake `CallMedia`: `prepare` resolves (or fails) when the test says; `accept`/`answer` count as a capture. */
type Fake = CallMedia & { name: string; deps: CallMediaDeps; closed: boolean; captures: number; toggles: string[]; devices: unknown[]; resolve(d?: CallDescription): void; reject(e: Error): void; accepted: unknown[]; answered: unknown[]; released(): void; failRelease(e: Error): void };
function fakeMedia(name: string, deps: CallMediaDeps, log: string[]): Fake {
  let settle!: { resolve(d: CallDescription): void; reject(e: Error): void };
  // TASK-103: `close()` returns a promise that settles when the test says (its session's socket closed)
  let release!: { resolve(): void; reject(e: Error): void };
  const closing = new Promise<void>((resolve, reject) => (release = { resolve, reject }));
  closing.catch(() => {}); // a failed close nobody awaits is no unhandled rejection
  const desc: CallDescription = name.startsWith("webrtc") ? { sdp: `${name}-offer` } : { p2p: { peerId: "12D3KooWme", hint: "hm" } };
  const m = {
    name, deps, closed: false, captures: 0, toggles: [] as string[], devices: [] as unknown[], accepted: [] as unknown[], answered: [] as unknown[],
    resolve: (d: CallDescription = desc) => settle.resolve(d),
    released: () => release.resolve(),
    failRelease: (e: Error) => release.reject(e),
    reject: (e: Error) => settle.reject(e),
    prepare(media: CallMediaKind) {
      log.push(`${name}.prepare(${media})`);
      return new Promise<CallDescription>((resolve, reject) => (settle = { resolve, reject }));
    },
    async accept(answer: unknown) {
      log.push(`${name}.accept`);
      m.captures++;
      m.accepted.push(answer);
    },
    async answer(media: CallMediaKind, offer: unknown) {
      log.push(`${name}.answer(${media})`);
      m.captures++;
      m.answered.push(offer);
      return name.startsWith("webrtc") ? { sdp: `${name}-answer` } : { p2p: { peerId: "12D3KooWme", hint: "hm" } };
    },
    async offer() {
      throw new Error("a dual leg never uses offer");
    },
    setMuted(on: boolean) { m.toggles.push(`mute:${on}`); },
    setCameraOff(on: boolean) { m.toggles.push(`camera:${on}`); },
    setDevices(d: unknown) {
      log.push(`${name}.setDevices`);
      m.devices.push(d);
      return Promise.resolve();
    },
    close() {
      log.push(`${name}.close`);
      m.closed = true;
      return closing;
    },
    localStream: null,
    audioOnly: false,
  };
  return m as unknown as Fake;
}

/** The deps a window gives `createCallLegs`: fake factories, what it posts, its own media handlers. */
function rig() {
  const log: string[] = [];
  const posted: Record<string, unknown>[] = [];
  const made: Fake[] = [];
  const states: string[] = [];
  const streams: unknown[] = [];
  const fallbacks: string[] = [];
  const access: unknown[] = [];
  const deps: CallLegsDeps = {
    webrtc: (d) => {
      const m = fakeMedia(`webrtc${made.length}`, d, log);
      made.push(m);
      return m;
    },
    libp2p: (a, d) => {
      access.push(a);
      const m = fakeMedia(`libp2p${made.length}`, d, log);
      made.push(m);
      return m;
    },
    post: (msg) => posted.push(msg),
    media: { onState: (s) => states.push(s), onRemoteStream: (s) => streams.push(s), onDeviceFallback: (k) => fallbacks.push(k) },
  };
  return { deps, log, posted, made, states, streams, fallbacks, access, take: () => posted.splice(0) };
}

const open = (o: Partial<WindowOpen> = {}): WindowOpen => ({ v: 1, op: "open", call: CALL, role: "caller", media: "video", backend: "webview", peer: PEER, ...o });
const dual = (also: WindowOpen["also"] = { backend: "libp2p", node: NODE, nodeToken: "tok" }, o: Partial<WindowOpen> = {}) => open({ also, ...o });

test("callLegs: nodeAccess from an open, its also, or op node; nothing without a URL", () => {
  assert.deepEqual(nodeAccess({ node: NODE }), { url: NODE });
  assert.deepEqual(nodeAccess({ node: NODE, nodeToken: "t", nodeLocal: true }), { url: NODE, token: "t", local: true });
  assert.deepEqual(nodeAccess({ node: NODE, nodeToken: "" }), { url: NODE }, "an empty token is none");
  assert.equal(nodeAccess({}), null);
  assert.equal(nodeAccess({ nodeToken: "t" }), null);
});

test("callLegs: both window legs prepare at once, each posts its offer with its transport, nothing is captured", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  assert.deepEqual(r.log, ["webrtc0.prepare(video)", "libp2p1.prepare(video)"]);
  assert.deepEqual(r.access, [{ url: NODE, token: "tok" }]);
  r.made[1].resolve();
  r.made[0].resolve();
  await settle();
  assert.deepEqual(r.take(), [
    { ev: "offer", transport: "libp2p", p2p: { peerId: "12D3KooWme", hint: "hm" } },
    { ev: "offer", transport: "webrtc", sdp: "webrtc0-offer" },
  ]);
  assert.deepEqual(r.made.map((m) => m.captures), [0, 0], "no device while ringing");
  assert.deepEqual([legs.chosen, legs.current, legs.transports.sort()], [null, null, ["libp2p", "webrtc"]]);
});

test("callLegs: the answer closes the loser and captures on the chosen leg only, with the toggles stored before it", async () => {
  for (const [chosen, loser] of [["libp2p", "webrtc"], ["webrtc", "libp2p"]] as const) {
    const r = rig();
    const legs = createCallLegs(dual(), r.deps);
    legs.start();
    r.made.forEach((m) => m.resolve());
    await settle();
    r.take();
    legs.setMuted(true);
    legs.setCameraOff(true);
    assert.deepEqual(r.made.map((m) => m.toggles), [[], []], "kept, not applied, before the choice");
    const answer = chosen === "libp2p" ? { p2p: P2P_B, media: "audio" as const } : { sdp: "answer-sdp" };
    const got = await legs.answer(chosen, answer);
    const [win, lose] = chosen === "webrtc" ? r.made : [r.made[1], r.made[0]];
    assert.equal(got, win, chosen);
    assert.deepEqual([win.closed, lose.closed], [false, true], `${loser} closed`);
    assert.deepEqual([win.captures, lose.captures], [1, 0]);
    assert.deepEqual(win.toggles, ["mute:true", "camera:true"]);
    assert.deepEqual(win.accepted, [answer]);
    assert.ok(r.log.indexOf(`${lose.name}.close`) < r.log.indexOf(`${win.name}.accept`), "the loser is closed before the devices open");
    assert.deepEqual([legs.chosen, legs.current, legs.transports], [chosen, win, [chosen]]);
    // only the chosen leg reaches the window's media handlers
    lose.deps.onState("connected");
    lose.deps.onRemoteStream("loser-stream" as any);
    win.deps.onState("connected");
    win.deps.onRemoteStream("winner-stream" as any);
    assert.deepEqual([r.states, r.streams], [["connected"], ["winner-stream"]]);
    legs.setMuted(false);
    assert.deepEqual(win.toggles.at(-1), "mute:false", "after the choice: straight to the chosen leg");
    assert.deepEqual(r.take(), [], "a window leg: nothing to tell the host");
    await assert.rejects(legs.answer(chosen, answer), /no answer/, "once");
  }
});

test("callLegs: a host-carried leg is controls only: the window opens nothing for it and tells the host mute", async () => {
  // Linux/macOS: rust WebRTC in the host and native libp2p in the host
  const r = rig();
  const legs = createCallLegs(dual({ backend: "libp2p", hostMedia: true }, { backend: "rust", hostMedia: true, media: "audio" }), r.deps);
  legs.start();
  assert.deepEqual([r.made.length, r.take()], [0, []], "both legs are the host's: no window media, no offer from here");
  legs.setMuted(true);
  assert.deepEqual(r.take(), [], "stored until the choice");
  assert.equal(await legs.answer("libp2p", { p2p: P2P_B }), "host");
  assert.deepEqual(r.take(), [{ ev: "mute", on: true }], "the stored mute goes to the host once chosen");
  legs.setMuted(false);
  assert.deepEqual(r.take(), [{ ev: "mute", on: false }]);
  assert.equal(legs.current, "host");

  // macOS, engine webview: a window WebRTC leg and a host libp2p leg; libp2p chosen → the webview leg closes
  const m = rig();
  const mixed = createCallLegs(dual({ backend: "libp2p", hostMedia: true }), m.deps);
  mixed.start();
  m.made[0].resolve();
  await settle();
  assert.deepEqual(m.take(), [{ ev: "offer", transport: "webrtc", sdp: "webrtc0-offer" }]);
  assert.equal(await mixed.answer("libp2p", { p2p: P2P_B }), "host");
  assert.deepEqual([m.made[0].closed, m.made[0].captures], [true, 0], "the webview never opened the camera or microphone");
});

test("callLegs: a libp2p window leg without node access waits for the host's node, once", async () => {
  const r = rig();
  const legs = createCallLegs(dual({ backend: "libp2p" }), r.deps);
  legs.start();
  assert.deepEqual(r.log, ["webrtc0.prepare(video)"]);
  assert.deepEqual(legs.transports.sort(), ["libp2p", "webrtc"], "pending, still a leg");
  await assert.rejects(legs.answer("libp2p", { p2p: P2P_B }), /no answer/, "a pending leg cannot be chosen");
  legs.node({}); // no URL
  assert.equal(r.made.length, 1);
  legs.node({ node: NODE, nodeToken: "late", nodeLocal: true });
  legs.node({ node: NODE }); // twice
  assert.deepEqual(r.access, [{ url: NODE, token: "late", local: true }]);
  assert.deepEqual(r.log, ["webrtc0.prepare(video)", "libp2p1.prepare(video)"]);
  r.made[1].resolve();
  await settle();
  assert.deepEqual(r.take(), [{ ev: "offer", transport: "libp2p", p2p: { peerId: "12D3KooWme", hint: "hm" } }]);

  // node after the choice, or after hang up: ignored
  const r2 = rig();
  const legs2 = createCallLegs(dual({ backend: "libp2p" }), r2.deps);
  legs2.start();
  r2.made[0].resolve();
  await settle();
  await legs2.answer("webrtc", { sdp: "a" });
  legs2.node({ node: NODE });
  assert.equal(r2.made.length, 1);
  const r3 = rig();
  const legs3 = createCallLegs(dual({ backend: "libp2p" }), r3.deps);
  legs3.start();
  legs3.closeAll();
  legs3.node({ node: NODE });
  assert.equal(r3.made.length, 1);
});

test("callLegs: drop closes a leg; its offer arriving later is not posted; the chosen leg cannot be dropped", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  legs.drop("libp2p"); // in the same tick as the open (the page dropped it before the window was ready)
  assert.equal(r.made[1].closed, true);
  r.made[1].resolve();
  r.made[0].resolve();
  await settle();
  assert.deepEqual(r.take(), [{ ev: "offer", transport: "webrtc", sdp: "webrtc0-offer" }]);
  await assert.rejects(legs.answer("libp2p", { p2p: P2P_B }), /no answer/);
  await legs.answer("webrtc", { sdp: "a" });
  legs.drop("webrtc");
  assert.equal(r.made[0].closed, false, "the chosen leg stays");
  legs.drop("libp2p"); // gone already: nothing
});

test("callLegs: a leg failing before the choice posts error with its transport; after the choice failures are the window's", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  r.made[1].reject(Object.assign(new Error("rtc-node refused"), { name: "NodeError" }));
  await settle();
  assert.deepEqual(r.take(), [{ ev: "error", code: "NodeError", message: "rtc-node refused", transport: "libp2p" }]);
  assert.deepEqual([r.made[1].closed, legs.transports], [true, ["webrtc"]]);
  r.made[0].resolve();
  await settle();
  r.take();
  r.made[0].deps.onState("failed"); // the connection fails while ringing
  assert.deepEqual(r.take(), [{ ev: "error", code: "Error", message: "The connection failed", transport: "webrtc" }]);
  assert.deepEqual([r.made[0].closed, legs.transports, r.states], [true, [], []], "not the window's state: the page drops the leg");

  const r2 = rig();
  const legs2 = createCallLegs(dual(), r2.deps);
  legs2.start();
  r2.made.forEach((m) => m.resolve());
  await settle();
  await legs2.answer("libp2p", { p2p: P2P_B });
  r2.take();
  r2.made[1].deps.onState("failed");
  assert.deepEqual([r2.take(), r2.states], [[], ["failed"]], "the chosen leg's failure ends the call in the window");
});

test("callLegs: closeAll releases every window leg and later offers are dropped", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  legs.closeAll();
  assert.deepEqual(r.made.map((m) => m.closed), [true, true]);
  r.made.forEach((m) => m.resolve());
  await settle();
  assert.deepEqual([r.take(), legs.transports, r.made.map((m) => m.captures)], [[], [], [0, 0]]);
  await assert.rejects(legs.answer("webrtc", { sdp: "a" }), /no answer/);
});

// ---- the callee's "Enable … and answer" ----

const enableOpen = (o: Partial<WindowOpen>) => open({ role: "callee", ...o });

test("enable callee: nothing before the click; host media → enable then controls only, mute to the host", async () => {
  const r = rig();
  const e = createEnableCallee(enableOpen({ backend: "libp2p", hostMedia: true, enable: "libp2p", p2p: P2P_B, media: "audio" }), r.deps);
  assert.equal(e.transport, "libp2p");
  e.setMuted(true);
  assert.deepEqual([r.take(), r.made.length], [[], 0], "ringing: nothing told, nothing made");
  assert.equal(await e.enable(), "host");
  assert.deepEqual(r.take(), [{ ev: "enable" }, { ev: "mute", on: true }]);
  e.setMuted(false);
  assert.deepEqual(r.take(), [{ ev: "mute", on: false }]);
  assert.equal(e.media, null);
  await assert.rejects(e.enable(), /ended/, "one click");

  const rust = rig();
  const er = createEnableCallee(enableOpen({ backend: "rust", enable: "webrtc", offer: "o", media: "audio" }), rust.deps);
  assert.equal(er.transport, "webrtc");
  assert.equal(await er.enable(), "host", "rust: the host answers");
  assert.deepEqual(rust.take(), [{ ev: "enable" }]);
});

test("enable callee: webview → enable, then answers the offer itself with its devices, once clicked", async () => {
  const r = rig();
  const e = createEnableCallee(enableOpen({ backend: "webview", enable: "webrtc", offer: "the-offer" }), r.deps);
  e.setCameraOff(true);
  const leg = await e.enable();
  assert.equal(leg, r.made[0]);
  assert.deepEqual(r.made[0].answered, [{ sdp: "the-offer" }]);
  assert.deepEqual(r.made[0].toggles, ["mute:false", "camera:true"]);
  assert.deepEqual(r.take(), [{ ev: "enable" }, { ev: "answer", sdp: "webrtc0-answer" }]);
  assert.equal(r.made[0].deps, r.deps.media, "the window's own handlers");
  e.close();
  assert.equal(r.made[0].closed, true);
});

test("enable callee: libp2p in the window waits for the host's node, then answers; a hang up while waiting rejects", async () => {
  const r = rig();
  const e = createEnableCallee(enableOpen({ backend: "libp2p", enable: "libp2p", p2p: P2P_B }), r.deps);
  e.node({ node: NODE }); // before the click: ignored
  assert.equal(r.made.length, 0);
  const answering = e.enable();
  assert.deepEqual([r.take(), r.made.length], [[{ ev: "enable" }], 0], "rtc-node may still be downloading");
  e.node({}); // no URL
  e.node({ node: NODE, nodeToken: "tok" });
  const leg = await answering;
  assert.equal(leg, r.made[0]);
  assert.deepEqual(r.access, [{ url: NODE, token: "tok" }]);
  assert.deepEqual(r.made[0].answered, [{ p2p: P2P_B }]);
  assert.deepEqual(r.take(), [{ ev: "answer", p2p: { peerId: "12D3KooWme", hint: "hm" } }]);

  const r2 = rig();
  const e2 = createEnableCallee(enableOpen({ backend: "libp2p", enable: "libp2p", p2p: P2P_B }), r2.deps);
  const waiting = e2.enable();
  e2.close();
  await assert.rejects(waiting, /ended/);
  e2.node({ node: NODE });
  assert.equal(r2.made.length, 0);

  // node access already in the open (Windows, the node was up): answers at once
  const r3 = rig();
  const e3 = createEnableCallee(enableOpen({ backend: "libp2p", enable: "libp2p", p2p: P2P_B, node: NODE }), r3.deps);
  assert.equal(await e3.enable(), r3.made[0]);
});

// ---- callMedia.prepare: the webview leg's offer without devices ----

class FakeStream {
  tracks: any[];
  constructor(tracks: any[] = []) { this.tracks = [...tracks]; }
  addTrack(t: any) { this.tracks.push(t); }
  removeTrack(t: any) { this.tracks = this.tracks.filter((x) => x !== t); }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
}
g.MediaStream = FakeStream;
const order: string[] = [];
const gum: MediaStreamConstraints[] = [];
const stopped: string[] = [];
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    mediaDevices: {
      getUserMedia: async (c: MediaStreamConstraints) => {
        order.push("getUserMedia");
        gum.push(c);
        return new FakeStream((c.video ? ["audio", "video"] : ["audio"]).map((kind) => ({ kind, enabled: true, stop: () => stopped.push(kind) })));
      },
    },
  },
});
const SDP_AUDIO = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const SDP_VIDEO = `${SDP_AUDIO}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n`;
const pcs: any[] = [];
g.RTCPeerConnection = class {
  iceGatheringState = "complete";
  localDescription: unknown;
  transceivers: { kind: string; init: any; replaced: any[] }[] = [];
  closed = false;
  constructor() { pcs.push(this); }
  addTrack() { throw new Error("prepare uses transceivers"); }
  addTransceiver(kind: string, init: any) {
    const t = { kind, init, replaced: [] as any[] };
    this.transceivers.push(t);
    return { sender: { replaceTrack: async (track: any) => void t.replaced.push(track.kind) } };
  }
  async createOffer() { return { type: "offer", sdp: this.transceivers.some((t) => t.kind === "video") ? SDP_VIDEO : SDP_AUDIO }; }
  async setLocalDescription(d: unknown) { this.localDescription = d; }
  async setRemoteDescription(d: { type: string }) { order.push(`setRemoteDescription(${d.type})`); }
  close() { this.closed = true; }
};
const reset = () => {
  order.length = 0;
  gum.length = 0;
  stopped.length = 0;
  pcs.length = 0;
};
const mediaDeps = { onState: () => {}, onRemoteStream: () => {} };

test("callMedia prepare: one sendrecv transceiver per kind on one stream, the offer, no getUserMedia", async () => {
  reset();
  const m = createCallMedia(mediaDeps);
  assert.deepEqual(await m.prepare("video"), { sdp: SDP_VIDEO });
  const [pc] = pcs;
  assert.deepEqual(pc.transceivers.map((t: any) => [t.kind, t.init.direction]), [["audio", "sendrecv"], ["video", "sendrecv"]]);
  assert.equal(pc.transceivers[0].init.streams[0], pc.transceivers[1].init.streams[0], "one shared stream: the far side gets one");
  assert.deepEqual([gum.length, m.localStream], [0, null], "no device opened while ringing");
  const voice = createCallMedia(mediaDeps);
  assert.deepEqual(await voice.prepare("audio"), { sdp: SDP_AUDIO });
  assert.deepEqual(pcs[1].transceivers.map((t: any) => t.kind), ["audio"]);
  assert.equal(gum.length, 0);
});

test("callMedia prepare: accept sets the answer first, then captures only what the answer takes, into the senders", async () => {
  const cases: [CallMediaKind, CallDescription & { media?: CallMediaKind }, boolean, boolean][] = [
    ["video", { sdp: SDP_VIDEO }, true, false],
    ["video", { sdp: SDP_AUDIO }, false, true], // the callee refused video (rust)
    ["video", { sdp: SDP_VIDEO, media: "audio" }, false, true], // taken as voice
    ["audio", { sdp: SDP_VIDEO }, false, false], // a voice call stays one
  ];
  for (const [media, answer, video, audioOnly] of cases) {
    reset();
    const m = createCallMedia(mediaDeps);
    await m.prepare(media);
    await m.accept(answer);
    const label = `${media} ← ${JSON.stringify(answer).slice(0, 60)}`;
    assert.deepEqual(order, ["setRemoteDescription(answer)", "getUserMedia"], label);
    assert.deepEqual(gum, [{ audio: true, video }], label);
    assert.equal(m.audioOnly, audioOnly, label);
    assert.deepEqual(pcs[0].transceivers.map((t: any) => t.replaced), media === "video" ? [["audio"], video ? ["video"] : []] : [["audio"]], label);
    assert.equal(m.localStream!.getVideoTracks().length, video ? 1 : 0, label);
    m.close();
    assert.deepEqual([pcs[0].closed, stopped.sort()], [true, (video ? ["audio", "video"] : ["audio"]).sort()], `${label}: close releases`);
  }
});

test("callMedia prepare: the losing leg closed before any answer never opened a device", async () => {
  reset();
  const m = createCallMedia(mediaDeps);
  await m.prepare("video");
  m.close();
  assert.deepEqual([gum.length, pcs[0].closed, stopped], [0, true, []]);
  await assert.rejects(m.prepare("video"), /ended/);
  await assert.rejects(m.accept({ sdp: SDP_VIDEO }), /no answer/);
  assert.equal(gum.length, 0);
});

// ---- TASK-106: the device choice held until a leg is chosen ----

const CAM2 = { label: "Mock video device 2", web: "cam2" };
const MIC2 = { label: "Mock audio device 2", web: "mic2" };

test("callLegs 106: setDevices is kept until the answer, given to the chosen leg before its accept, live after; never the loser", async () => {
  for (const chosen of ["libp2p", "webrtc"] as const) {
    const r = rig();
    const legs = createCallLegs(dual(), r.deps);
    legs.start();
    r.made.forEach((m) => m.resolve());
    await settle();
    r.take();
    await legs.setDevices({ videoIn: CAM2 }); // resolves at once
    await legs.setDevices({ videoIn: CAM2, audioIn: MIC2 }); // the last choice wins
    assert.deepEqual(r.made.map((m) => m.devices), [[], []], `${chosen}: kept, not applied, before the choice`);
    const got = (await legs.answer(chosen, chosen === "libp2p" ? { p2p: P2P_B } : { sdp: "answer-sdp" })) as Fake;
    const lose = r.made.find((m) => m !== got)!;
    assert.deepEqual([got.devices, lose.devices], [[{ videoIn: CAM2, audioIn: MIC2 }], []], chosen);
    assert.ok(r.log.indexOf(`${got.name}.setDevices`) < r.log.indexOf(`${got.name}.accept`), `${chosen}: stored before accept opens the devices`);
    await legs.setDevices({ audioIn: MIC2 });
    assert.deepEqual([got.devices.at(-1), lose.devices], [{ audioIn: MIC2 }, []], `${chosen}: live after the choice`);
    assert.deepEqual(r.take(), [], "a window leg: nothing for the host");
  }
});

test("callLegs 106: a host-carried leg gets nothing from setDevices (the window posts ev devices itself)", async () => {
  const r = rig();
  const legs = createCallLegs(dual({ backend: "libp2p", hostMedia: true }), r.deps);
  legs.start();
  r.made[0].resolve();
  await settle();
  r.take();
  await legs.setDevices({ audioIn: MIC2 });
  assert.equal(await legs.answer("libp2p", { p2p: P2P_B }), "host");
  await legs.setDevices({ videoIn: CAM2 });
  assert.deepEqual([r.made[0].devices, r.take()], [[], []], "the closed webview leg never got it, the host is not told here");
  // no leg at all, or closed: resolves, nothing
  const none = createCallLegs(dual(), rig().deps);
  await none.setDevices({ videoIn: CAM2 });
});

test("callLegs 106: a device fallback reaches the window from the chosen leg only", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  r.made.forEach((m) => m.resolve());
  await settle();
  r.made.forEach((m) => m.deps.onDeviceFallback?.("videoIn")); // before the choice: no leg has devices
  assert.deepEqual(r.fallbacks, []);
  await legs.answer("webrtc", { sdp: "a" });
  r.made[1].deps.onDeviceFallback?.("audioIn"); // the loser
  r.made[0].deps.onDeviceFallback?.("videoIn");
  assert.deepEqual(r.fallbacks, ["videoIn"]);
});

test("enable callee 106: setDevices kept until the media is made, applied before answer, live after; host media gets nothing", async () => {
  const r = rig();
  const e = createEnableCallee(enableOpen({ backend: "webview", enable: "webrtc", offer: "the-offer" }), r.deps);
  await e.setDevices({ videoIn: CAM2 });
  assert.equal(r.made.length, 0);
  const leg = (await e.enable()) as Fake;
  assert.deepEqual(leg.devices, [{ videoIn: CAM2 }]);
  assert.ok(r.log.indexOf("webrtc0.setDevices") < r.log.indexOf("webrtc0.answer(video)"), "stored before answer opens the devices");
  await e.setDevices({ audioIn: MIC2 });
  assert.deepEqual(leg.devices.at(-1), { audioIn: MIC2 });
  assert.equal(leg.deps, r.deps.media, "its fallback reaches the window directly");

  const h = rig();
  const eh = createEnableCallee(enableOpen({ backend: "libp2p", hostMedia: true, enable: "libp2p", p2p: P2P_B }), h.deps);
  await eh.setDevices({ audioIn: MIC2 });
  assert.equal(await eh.enable(), "host");
  await eh.setDevices({ audioIn: MIC2 });
  assert.deepEqual([h.made.length, h.take()], [0, [{ ev: "enable" }]], "the window posts ev devices itself");
});

test("callLegs 106 with the real webview leg: no device while ringing, the chosen devices open exact at the answer", async () => {
  reset();
  const r = rig();
  const legs = createCallLegs(dual(), { ...r.deps, webrtc: (d) => createCallMedia(d) });
  legs.start();
  r.made[0].resolve(); // the libp2p fake
  await settle();
  await legs.setDevices({ videoIn: CAM2, audioIn: MIC2 });
  assert.equal(gum.length, 0, "no device while ringing");
  await legs.answer("webrtc", { sdp: SDP_VIDEO });
  assert.deepEqual(gum, [{ audio: { deviceId: { exact: "mic2" } }, video: { deviceId: { exact: "cam2" } } }]);
  assert.deepEqual(pcs[0].transceivers.map((t: any) => t.replaced), [["audio"], ["video"]]);
  legs.closeAll();
});

// ---- TASK-103: window release (close promises, releaseWithin) ----

type ReleaseApi = {
  releaseWithin?: (ps: ReadonlyArray<Promise<unknown> | void | null | undefined>, ms: number) => Promise<void>;
  RELEASE_MAX_MS?: number;
};
/** Read off the module namespace, so a missing export fails only these tests, not the whole file. */
const release = callLegsModule as unknown as ReleaseApi;
const isPromise = (p: unknown): p is Promise<unknown> => !!p && typeof (p as Promise<unknown>).then === "function";
/** The state of `p`, read after a settle. `p` must be a promise. */
function watch(p: unknown, what: string) {
  assert.ok(isPromise(p), `${what} returns a promise`);
  const s = { v: "pending" as "pending" | "resolved" | "rejected" };
  p.then(() => (s.v = "resolved"), () => (s.v = "rejected"));
  return s;
}

test("callLegs 103: RELEASE_MAX_MS is 600 (below the host's 1 s CLOSE_GRACE) and releaseWithin is exported", () => {
  assert.equal(release.RELEASE_MAX_MS, 600);
  assert.equal(typeof release.releaseWithin, "function");
});

test("callLegs 103: releaseWithin settles once every promise settled (rejections and non-promises included), never rejects", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(typeof release.releaseWithin, "function", "releaseWithin is exported");
  const within = release.releaseWithin!;
  const empty = watch(within([], 600), "releaseWithin([])");
  await settle();
  assert.equal(empty.v, "resolved", "nothing to wait for: at once");

  const nothing = watch(within([undefined, null, undefined], 600), "releaseWithin(no promises)");
  await settle();
  assert.equal(nothing.v, "resolved", "void, null and undefined are nothing to wait for");

  let a!: () => void;
  let b!: (e: Error) => void;
  const pa = new Promise<void>((r) => (a = r));
  const pb = new Promise<void>((_, r) => (b = r));
  const s = watch(within([pa, undefined, pb, null], 600), "releaseWithin");
  await settle();
  assert.equal(s.v, "pending", "waits for every promise");
  a();
  await settle();
  assert.equal(s.v, "pending", "one is still out");
  b(new Error("close failed"));
  await settle();
  assert.equal(s.v, "resolved", "a rejected close counts as settled, and releaseWithin does not reject");
});

test("callLegs 103: releaseWithin resolves at ms when a close hangs, not before; a rejection never makes it reject", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(typeof release.releaseWithin, "function", "releaseWithin is exported");
  const within = release.releaseWithin!;
  const hung = new Promise<void>(() => {});
  const s = watch(within([hung, Promise.resolve()], 600), "releaseWithin(hung)");
  await settle();
  t.mock.timers.tick(599);
  await settle();
  assert.equal(s.v, "pending", "before the bound");
  t.mock.timers.tick(1);
  await settle();
  assert.equal(s.v, "resolved", "at the bound");

  const failing = watch(within([Promise.reject(new Error("x")), hung], 600), "releaseWithin(rejected + hung)");
  await settle();
  assert.equal(failing.v, "pending");
  t.mock.timers.tick(600);
  await settle();
  assert.equal(failing.v, "resolved");
});

test("callLegs 103: closeAll() resolves only after every leg's close resolved, even after one failed; never rejects", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  const s = watch(legs.closeAll(), "closeAll()");
  assert.deepEqual(r.made.map((m) => m.closed), [true, true], "every leg asked to close at once");
  await settle();
  assert.equal(s.v, "pending", "no leg released yet");
  r.made[0].released();
  await settle();
  assert.equal(s.v, "pending", "the libp2p leg's socket is still closing");
  r.made[1].failRelease(new Error("socket error"));
  await settle();
  assert.equal(s.v, "resolved", "a failed close counts as done, closeAll does not reject");

  // a second closeAll: nothing left, at once
  const again = watch(legs.closeAll(), "closeAll() again");
  await settle();
  assert.equal(again.v, "resolved");
});

test("callLegs 103: closeAll() waits for the chosen leg; a loser closed at the answer and host legs are not waited for", async () => {
  const r = rig();
  const legs = createCallLegs(dual(), r.deps);
  legs.start();
  r.made.forEach((m) => m.resolve());
  await settle();
  await legs.answer("libp2p", { p2p: P2P_B });
  assert.deepEqual(r.made.map((m) => m.closed), [true, false], "the WebRTC loser closed at the answer");
  const s = watch(legs.closeAll(), "closeAll()");
  await settle();
  assert.equal(s.v, "pending", "the chosen libp2p leg's session is still closing");
  r.made[1].released();
  await settle();
  assert.equal(s.v, "resolved");

  const h = rig();
  const hosted = createCallLegs(dual({ backend: "libp2p", hostMedia: true }, { hostMedia: true }), h.deps);
  hosted.start();
  assert.equal(h.made.length, 0, "both legs are the host's");
  const none = watch(hosted.closeAll(), "closeAll() with host legs only");
  await settle();
  assert.equal(none.v, "resolved", "nothing in the window to release");
});

test("enable callee 103: close() waits for its media's close; without media (host, not clicked, waiting) at once; never rejects", async () => {
  const r = rig();
  const e = createEnableCallee(enableOpen({ backend: "webview", enable: "webrtc", offer: "the-offer" }), r.deps);
  await e.enable();
  const s = watch(e.close(), "EnableCallee.close()");
  await settle();
  assert.deepEqual([r.made[0].closed, s.v], [true, "pending"]);
  r.made[0].released();
  await settle();
  assert.equal(s.v, "resolved");

  const f = rig();
  const ef = createEnableCallee(enableOpen({ backend: "webview", enable: "webrtc", offer: "o" }), f.deps);
  await ef.enable();
  const failed = watch(ef.close(), "EnableCallee.close() (failing media)");
  f.made[0].failRelease(new Error("socket error"));
  await settle();
  assert.equal(failed.v, "resolved", "a failed close does not reject");

  for (const [label, o, click] of [
    ["not clicked", { backend: "webview", enable: "webrtc", offer: "o" }, false],
    ["host media", { backend: "libp2p", hostMedia: true, enable: "libp2p", p2p: P2P_B }, true],
    ["waiting for the node", { backend: "libp2p", enable: "libp2p", p2p: P2P_B }, true],
  ] as const) {
    const x = rig();
    const ex = createEnableCallee(enableOpen(o as Partial<WindowOpen>), x.deps);
    if (click) ex.enable().catch(() => {});
    const idle = watch(ex.close(), `EnableCallee.close() (${label})`);
    await settle();
    assert.equal(idle.v, "resolved", label);
  }
});

test("callMedia 103: the WebRTC close() resolves at once, prepared or never used", async () => {
  reset();
  const m = createCallMedia(mediaDeps);
  await m.prepare("video");
  const s = watch(m.close(), "createCallMedia close()");
  await settle();
  assert.deepEqual([pcs[0].closed, s.v], [true, "resolved"], "pc.close() is synchronous");
  const idle = watch(createCallMedia(mediaDeps).close(), "createCallMedia close() (unused)");
  await settle();
  assert.equal(idle.v, "resolved");
});
