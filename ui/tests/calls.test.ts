// TASK-084 phase A: signaling, gating and the page side of calls. `freenet.ts` and `callGlue.ts` are the real ones:
// the hook below only stubs the wasm/css/url assets node cannot load, and the image model (its verdict is
// `globalThis.__verdict`). No window, camera, microphone or network.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import * as ed from "@noble/ed25519";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  CALL_POLL_MS,
  CONNECT_TIMEOUT_MS,
  IDLE_POLL_MS,
  INVITE_MAX_AGE_MS,
  RING_TIMEOUT_MS,
  SETUP_TIMEOUT_MS,
  DEFAULT_LOCAL_NODE_URL,
  callAudioOnly,
  callCaps,
  callVideoInWindow,
  canUseRtcNode,
  createCallController,
  getLocalNodeUrl,
  getRtcNodeMode,
  hasMessageFrom,
  isValidLocalNodeUrl,
  setLocalNodeUrl,
  setRtcNodeMode,
  syncHostConfig,
  DUAL_WAIT_MS,
  chooseIncoming,
  getCallSettings,
  getCallsEnabled,
  getCallDevices,
  hasCallDevices,
  onCallDevicesChange,
  setCallDevices,
  SETUP_CALL,
  inboxPollMs,
  offeredTransports,
  parseCallSignal,
  pendingCallEntries,
  readCallEvent,
  setCallEngine,
  setCallTransportEnabled,
  transportsHere,
  unheardCallText,
  webrtcBackend,
  type CallEngine,
  type CallSignal,
  type CallTransport,
  type HostBackend,
  type HostMessage,
} from "../src/calls.ts";
import type { CallDevices } from "../src/callDevices.ts";
import { compactLog, stateSlotFor, type LogEntry } from "../src/logfold.ts";
import { RADICA_MAINTAINER } from "../src/types.ts";
import { safeStorage } from "../src/storage.ts";

const MODEL = `export const Moderator = { load: async () => ({ analyze: async () => {
  if (!globalThis.__verdict) throw new Error("scan failed");
  return globalThis.__verdict;
} }) };`;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@desert-ant-labs/moderator") return { url: "stub:model", shortCircuit: true };
    if (/\.(wasm|css)$|\?url$|\.wasm\?/.test(spec)) return { url: "stub:asset", shortCircuit: true };
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (url === "stub:asset") return { format: "module", source: "export default ''", shortCircuit: true };
    if (url === "stub:model") return { format: "module", source: MODEL, shortCircuit: true };
    return next(url, ctx);
  },
});
delete (globalThis as any).BroadcastChannel; // the client singleton would keep the test process open
const { FreenetClient, freenet } = await import("../src/freenet.ts");
const { initCalls, openDeviceSetup, startCall } = await import("../src/callGlue.ts");

const ME = "a".repeat(64);
const PEER = "b".repeat(64);
const OTHER = "c".repeat(64);
const CALL = "1".repeat(32);

/** This device's two call switches and the WebRTC engine (TASK-095; replaces the old single backend setting). */
const setCalls = (webrtc: boolean, libp2p: boolean, engine: CallEngine = "auto") => {
  setCallEngine(engine);
  setCallTransportEnabled("webrtc", webrtc);
  setCallTransportEnabled("libp2p", libp2p);
};
/** Calls on or off the way the old `setCallsEnabled` did with the default backend: WebRTC (Automatic) alone. */
const callsOn = (on: boolean) => setCalls(on, false);

const setBridge = (backends: unknown, extra: object = {}) => {
  (globalThis as any).__radicaNative = { callCapabilities: () => JSON.stringify({ v: 1, backends }), call: () => {}, ...extra };
};

const sig = (o: Partial<CallSignal> = {}): CallSignal => ({
  v: 1, call: CALL, kind: "invite", from: PEER, to: ME, media: "video", transport: "webrtc", sdp: "offer-sdp", ...o,
});

function rig(
  t: TestContext,
  o: { canRing?: (p: string) => boolean; heardFrom?: (p: string) => boolean; send?: () => unknown; debug?: () => boolean; devices?: () => CallDevices | undefined } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setBridge(["webview"]);
  callsOn(true);
  const sent: { peer: string; s: CallSignal }[] = [];
  const host: HostMessage[] = [];
  const notes: string[] = [];
  /** The notes given `long` (TASK-113: the unheard ring timeout). */
  const longNotes: string[] = [];
  const clock = { now: 1_000_000 };
  const calls = createCallController({
    me: ME,
    send: (peer, s) => {
      sent.push({ peer, s });
      return o.send?.() as Promise<unknown> | undefined;
    },
    host: (m) => host.push(m),
    canRing: o.canRing ?? (() => true),
    peerName: (p) => (p === PEER ? "Bob" : "Carol"),
    notify: (x, long) => (notes.push(x), long && longNotes.push(x)),
    now: () => clock.now,
    ...(o.heardFrom ? { heardFrom: o.heardFrom } : {}),
    ...(o.debug ? { debug: o.debug } : {}),
    ...(o.devices ? { devices: o.devices } : {}),
  });
  const callId = () => (host.find((m) => m.op === "open") as { call: string }).call;
  const ring = (s: Partial<CallSignal> = {}, age = 0) => calls.onSignal(sig(s), s.from ?? PEER, clock.now - age);
  return { calls, sent, host, notes, longNotes, clock, callId, ring, ops: () => host.map((m) => m.op), kinds: () => sent.map((x) => `${x.s.kind}${x.s.reason ? `:${x.s.reason}` : ""}`) };
}

// ---- parsing ----

test("calls: a signal from decrypted JSON keeps only known fields", () => {
  const ok = parseCallSignal({ ...sig(), node: "ws://evil", reason: "nonsense" });
  assert.deepEqual(ok, sig());
  assert.equal(parseCallSignal(sig({ kind: "hangup", sdp: undefined, reason: "timeout" }))!.reason, "timeout");
  const p2p = { peerId: "id", hint: "h" };
  assert.deepEqual(parseCallSignal(sig({ transport: "libp2p", sdp: undefined, p2p: { ...p2p, extra: 1 } as any }))!.p2p, p2p);
});

test("calls: anything else is not a signal", () => {
  const bad: unknown[] = [
    null, 5, "invite", [], {},
    { ...sig(), v: 2 },
    { ...sig(), call: "short" },
    { ...sig(), call: "G".repeat(32) },
    { ...sig(), call: 5 },
    { ...sig(), kind: "ring" },
    { ...sig(), from: "alice" },
    { ...sig(), to: ME.toUpperCase() },
    { ...sig(), media: "screen" },
    { ...sig(), transport: "sip" },
    { ...sig(), sdp: undefined },
    { ...sig(), sdp: 42 },
    { ...sig(), sdp: "x".repeat(32 * 1024 + 1) },
    { ...sig(), kind: "accept", sdp: "" },
    { ...sig(), transport: "libp2p" }, // libp2p needs p2p, an sdp does not do
    { ...sig(), transport: "libp2p", p2p: { peerId: "x".repeat(129), hint: "h" } },
  ];
  for (const x of bad) assert.equal(parseCallSignal(x), null, JSON.stringify(x)?.slice(0, 80));
});

// ---- log entries ----

const entry = (author: string, body: object | string, s: string, ts = 1): LogEntry => ({
  author, id: s, ts, sig: s, body: typeof body === "string" ? body : JSON.stringify(body),
});

test("calls: only sealed signals for me are delivered, mine first, each once", () => {
  const sealed = (to: string) => ({ type: "call_signal", to, text: "e2e:aa:bb" });
  const entries = [
    entry(PEER, sealed(ME), "invite", 1),
    entry(ME, sealed(PEER), "my-accept", 2),
    entry(PEER, sealed(OTHER), "for-someone-else"),
    entry(PEER, { type: "call_signal", to: ME, text: "plain invite" }, "unsealed"),
    entry(PEER, { type: "dm_ref", to: ME, text: "e2e:aa:bb" }, "other-type"),
    entry(PEER, "{not json", "broken"),
  ];
  const seen = new Set<string>();
  assert.deepEqual(pendingCallEntries(entries, ME, seen).map((x) => x.e.sig), ["my-accept", "invite"]);
  assert.deepEqual(pendingCallEntries(entries, ME, seen), []);
});

test("calls: one log slot per author and peer, so signals replace each other", () => {
  const slot = (to: string) => stateSlotFor({ type: "call_signal", to });
  assert.match(slot(PEER)!, /^call_signal:[0-9a-f]{24}$/);
  assert.equal(slot(PEER), slot(PEER));
  assert.notEqual(slot(PEER), slot(ME));
  const kept = compactLog(`inbox/${ME}`, {
    old: entry(PEER, { type: "call_signal", to: ME }, "a", 1),
    new: entry(PEER, { type: "call_signal", to: ME }, "b", 2),
    other: entry(OTHER, { type: "call_signal", to: ME }, "c", 1),
  });
  assert.deepEqual(Object.keys(kept).sort(), ["new", "other"]);
});

// ---- settings, capabilities, transport ----

test("calls: off by default, an unknown stored engine reads as auto", () => {
  assert.equal(getCallsEnabled(), false);
  assert.deepEqual(getCallSettings(), { webrtc: false, libp2p: false, engine: "auto" });
  safeStorage.setItem("radica_call_engine", "carrier-pigeon");
  assert.equal(getCallSettings().engine, "auto");
  safeStorage.removeItem("radica_call_engine");
});

test("calls: capabilities only from a native app that offers them", (t) => {
  const old = (globalThis as any).__radicaNative;
  t.after(() => ((globalThis as any).__radicaNative = old));
  delete (globalThis as any).__radicaNative;
  assert.deepEqual(callCaps(), []);
  (globalThis as any).__radicaNative = { callCapabilities: () => '{"v":1,"backends":["webview"]}' }; // no `call`
  assert.deepEqual(callCaps(), []);
  for (const caps of ["", "not json", "null", '{"v":2,"backends":["webview"]}', '{"v":1}']) {
    (globalThis as any).__radicaNative = { call: () => {}, callCapabilities: () => caps };
    assert.deepEqual(callCaps(), [], caps);
  }
  setBridge(["sip", "webview"]);
  assert.deepEqual(callCaps(), ["webview"]);
});

test("calls: transport and backend table", () => {
  const all = ["webview", "rust", "libp2p"] as const;
  assert.equal(webrtcBackend("auto", all), "webview");
  assert.equal(webrtcBackend("auto", ["rust", "libp2p"]), "rust");
  assert.equal(webrtcBackend("rust", all), "rust");
  assert.equal(webrtcBackend("rust", ["webview"]), null);
  assert.equal(webrtcBackend("webview", ["rust"]), null);
  assert.equal(webrtcBackend("auto", ["libp2p"]), null);
  assert.equal(webrtcBackend("auto", []), null);
  assert.deepEqual(transportsHere(all), ["webrtc", "libp2p"]);
  assert.deepEqual(transportsHere(["rust"]), ["webrtc"]);
  assert.deepEqual(transportsHere(["libp2p"]), ["libp2p"]);
  assert.deepEqual(transportsHere([]), []);
  // TASK-095 on purpose: a libp2p-only callee no longer answers a WebRTC invite as `auto` would; it is asked first
  const libp2pOnly = { webrtc: false, libp2p: true, engine: "auto" } as const;
  assert.deepEqual(chooseIncoming(["webrtc"], libp2pOnly, all, true), { kind: "enable", transport: "webrtc", backend: "webview" });
  assert.deepEqual(chooseIncoming(["webrtc"], libp2pOnly, all, false), { kind: "unsupported" }, "no dual host to ask");
  // and ringing alone still never makes a callee download the sidecar: it is the prompt's button that does
  const webrtcOnly = { webrtc: true, libp2p: false, engine: "auto" } as const;
  assert.deepEqual(chooseIncoming(["libp2p"], webrtcOnly, all, true), { kind: "enable", transport: "libp2p", backend: "libp2p" });
  assert.deepEqual(chooseIncoming(["libp2p"], webrtcOnly, ["webview"], true), { kind: "unsupported" });
});

test("calls: a call event counts only from the page itself or its shell", () => {
  const parent = {};
  const win = { parent };
  const msg = { v: 1, ev: "hangup", call: CALL };
  const data = { type: "radica_call", msg };
  assert.equal(readCallEvent({ data, source: parent }, win), msg);
  assert.equal(readCallEvent({ data, source: win }, win), msg);
  assert.equal(readCallEvent({ data, source: {} }, win), null);
  assert.equal(readCallEvent({ data, source: null }, win), null);
  for (const d of [null, "x", { type: "radica_mesh", msg }, { type: "radica_call" }, { type: "radica_call", msg: { ...msg, v: 2 } }, { type: "radica_call", msg: { v: 1, ev: "hangup" } }])
    assert.equal(readCallEvent({ data: d, source: parent }, win), null);
});

// ---- controller ----

test("calls: outgoing call from open to connected, with the invite sent once", (t) => {
  const r = rig(t);
  assert.equal(r.calls.start(PEER, "video"), true);
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: r.callId(), role: "caller", media: "video", backend: "webview", peer: { key: PEER, name: "Bob" } });
  assert.match(r.callId(), /^[0-9a-f]{32}$/);
  assert.equal(r.sent.length, 0);
  const call = r.callId();
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: OTHER.slice(0, 32), sdp: "x" }); // another call
  r.calls.onWindowEvent({ v: 1, ev: "offer", call }); // nothing in it
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, sdp: "o" });
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, sdp: "o2" });
  assert.deepEqual(r.sent.map((x) => x.s), [sig({ call, from: ME, to: PEER, sdp: "o" })]);

  r.ring({ call, kind: "accept", from: OTHER, sdp: "a" }); // not the person I called
  r.ring({ call, kind: "accept", sdp: "a", transport: "libp2p" });
  assert.equal(r.host.length, 1);
  r.ring({ call, kind: "accept", sdp: "a" });
  assert.deepEqual(r.host[1], { v: 1, op: "answer", call, sdp: "a" });
  r.calls.onWindowEvent({ v: 1, ev: "connected", call });
  r.ring({ call, kind: "decline" }); // too late to decline
  t.mock.timers.tick(10 * CONNECT_TIMEOUT_MS);
  assert.deepEqual(r.ops(), ["open", "answer"]);
  r.ring({ call, kind: "hangup", sdp: undefined });
  assert.deepEqual(r.ops(), ["open", "answer", "end"]);
});

test("calls: nothing starts with calls off, no capability, or a call already on", (t) => {
  const r = rig(t);
  callsOn(false);
  assert.equal(r.calls.start(PEER, "audio"), false);
  setCalls(true, false, "rust"); // this app has only the webview
  assert.equal(r.calls.start(PEER, "audio"), false);
  setCalls(true, false, "auto");
  assert.equal(r.calls.start(PEER, "audio"), true);
  assert.equal(r.calls.start(OTHER, "audio"), false);
  assert.equal(r.host.length, 1);
});

test("calls: an unanswered outgoing call times out and says so to the other side", (t) => {
  const r = rig(t);
  r.calls.start(PEER, "audio");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
  t.mock.timers.tick(RING_TIMEOUT_MS - 1);
  assert.deepEqual(r.ops(), ["open"]);
  t.mock.timers.tick(1);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.notes, ["No answer from Bob"]);
});

test("calls: a call whose invite never left needs no signal", (t) => {
  const r = rig(t);
  r.calls.start(PEER, "audio");
  r.calls.end();
  r.calls.start(PEER, "audio");
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r.sent, []);
  assert.deepEqual(r.ops(), ["open", "end", "open", "end"]);
});

test("calls: an accepted call that never connects fails", (t) => {
  const r = rig(t);
  r.ring();
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, sdp: "a" });
  assert.deepEqual(r.kinds(), ["accept"]);
  t.mock.timers.tick(CONNECT_TIMEOUT_MS);
  assert.deepEqual(r.kinds(), ["accept", "hangup:failed"]);
  assert.deepEqual(r.notes, ["The call failed"]);
});

test("calls: an unanswered incoming call goes quiet without a signal", (t) => {
  const r = rig(t);
  r.ring();
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "video", backend: "webview", peer: { key: PEER, name: "Bob" }, offer: "offer-sdp" });
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r.sent, []);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.notes, ["Missed call from Bob"]);
});

test("calls: strangers, calls off and browsers are met with silence", (t) => {
  const r = rig(t, { canRing: (p) => p === PEER });
  r.ring({ from: OTHER });
  callsOn(false);
  r.ring({ call: "2".repeat(32) });
  callsOn(true);
  delete (globalThis as any).__radicaNative;
  r.ring({ call: "3".repeat(32) });
  assert.deepEqual(r.host, []);
  assert.deepEqual(r.sent, []);
  assert.deepEqual(r.notes, []);
});

test("calls: forged from, wrong to, stale and duplicate invites do not ring", (t) => {
  const r = rig(t);
  r.calls.onSignal(sig({ from: OTHER }), PEER, r.clock.now); // `from` is not the entry's author
  r.calls.onSignal(sig({ from: ME }), PEER, r.clock.now);
  r.ring({ to: OTHER });
  r.ring({ call: "2".repeat(32) }, INVITE_MAX_AGE_MS + 1);
  r.calls.onSignal(sig({ from: ME, to: PEER }), ME, r.clock.now); // my own invite, from another device
  assert.deepEqual(r.host, []);
  r.ring({}, INVITE_MAX_AGE_MS);
  r.calls.end();
  r.ring();
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.kinds(), ["decline:declined"]);
});

test("calls: a hang up that arrives first cancels its invite", (t) => {
  const r = rig(t);
  r.ring({ kind: "hangup", sdp: undefined });
  r.ring();
  assert.deepEqual(r.host, []);
});

test("calls: what another of my devices answered stops the ringing here", (t) => {
  for (const kind of ["accept", "decline"] as const) {
    const r = rig(t);
    r.ring();
    r.calls.onSignal(sig({ kind, from: ME, to: PEER }), ME, r.clock.now);
    assert.deepEqual(r.ops(), ["open", "end"], kind);
    assert.deepEqual(r.sent, []);
    r.calls.onSignal(sig({ kind, from: ME, to: PEER, call: "2".repeat(32) }), ME, r.clock.now);
    r.ring({ call: "2".repeat(32) }); // answered before it rang here
    assert.equal(r.host.length, 2);
    t.mock.timers.reset();
  }
});

test("calls: my accept coming back does not end the call it answered", (t) => {
  const r = rig(t);
  r.ring();
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, sdp: "a" });
  r.calls.onSignal(r.sent[0].s, ME, r.clock.now);
  assert.deepEqual(r.ops(), ["open"]);
});

test("calls: a second caller is told I am busy and the call goes on", (t) => {
  const r = rig(t);
  r.ring();
  r.ring({ from: OTHER, call: "2".repeat(32) });
  assert.deepEqual(r.sent.map((x) => [x.peer, x.s.kind, x.s.reason, x.s.call]), [[OTHER, "decline", "busy", "2".repeat(32)]]);
  assert.deepEqual(r.ops(), ["open"]);
});

test("calls: an invite this device cannot take is declined as unsupported", (t) => {
  const r = rig(t);
  r.ring({ transport: "libp2p", sdp: undefined, p2p: { peerId: "p", hint: "h" } });
  assert.deepEqual(r.kinds(), ["decline:unsupported"]);
  assert.deepEqual(r.host, []);
});

test("calls: only the other party can end my call", (t) => {
  const r = rig(t);
  r.ring();
  r.ring({ kind: "hangup", from: OTHER, sdp: undefined });
  r.ring({ kind: "hangup", call: "2".repeat(32), sdp: undefined });
  assert.deepEqual(r.ops(), ["open"]);
  r.ring({ kind: "hangup", sdp: undefined, reason: "timeout" });
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.notes, ["Missed call from Bob"]);
});

test("calls: what the window says ends the call, with a reason the other side knows", (t) => {
  const cases = [
    [{ ev: "decline" }, "decline:declined"],
    [{ ev: "closed" }, "decline:declined"],
    [{ ev: "error", code: "NotAllowedError", message: "No microphone" }, "decline:failed"],
    [{ ev: "hangup", reason: "rm -rf" }, "decline:declined"],
  ] as const;
  for (const [msg, kind] of cases) {
    const r = rig(t);
    r.ring();
    r.calls.onWindowEvent({ v: 1, call: CALL, ...msg } as any);
    assert.deepEqual(r.kinds(), [kind], msg.ev);
    assert.deepEqual(r.ops(), ["open", "end"], msg.ev);
    if (msg.ev === "error") assert.deepEqual(r.notes, ["No microphone"]);
    t.mock.timers.reset();
  }
});

test("calls: a signal that cannot be sent ends the call", async (t) => {
  const r = rig(t, { send: () => Promise.reject(new Error("offline")) });
  r.calls.start(PEER, "audio");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.notes, ["Could not send the call signal"]);
});

// ---- TASK-088: ringing counts from the invite written; what the inbox poll needs ----

const flush = () => new Promise((done) => setImmediate(done));
/** A `send` the test settles by hand, oldest signal first. */
function held() {
  const queue: (() => void)[] = [];
  return {
    send: () => new Promise<void>((ok) => void queue.push(ok)),
    release: async () => {
      queue.shift()!();
      await flush();
    },
  };
}

test("calls: the caller rings RING_TIMEOUT_MS from the invite written, not from the window opening", async (t) => {
  const w = held();
  const r = rig(t, { send: w.send });
  r.calls.start(PEER, "audio");
  t.mock.timers.tick(4_000); // ICE gathering
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
  t.mock.timers.tick(20_000); // sealing, PoW, the GET of a peer inbox this node never fetched
  await w.release();
  t.mock.timers.tick(RING_TIMEOUT_MS - 1);
  assert.deepEqual(r.ops(), ["open"]);
  t.mock.timers.tick(1);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
  assert.deepEqual(r.notes, ["No answer from Bob"]);
});

test("calls: an invite write that never ends still stops ringing RING_TIMEOUT_MS after the offer", (t) => {
  const r = rig(t, { send: () => new Promise(() => {}) });
  r.calls.start(PEER, "audio");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
  t.mock.timers.tick(RING_TIMEOUT_MS - 1);
  assert.deepEqual(r.ops(), ["open"]);
  t.mock.timers.tick(1);
  assert.deepEqual(r.ops(), ["open", "end"]);
});

test("calls: a failed invite write closes the call and does not ring again", async (t) => {
  const r = rig(t, { send: () => Promise.reject(new Error("offline")) });
  r.calls.start(PEER, "audio");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
  await flush();
  assert.deepEqual(r.ops(), ["open", "end"]);
  t.mock.timers.tick(10 * RING_TIMEOUT_MS);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.kinds(), ["invite"], "no hang up for a call that was closed");
  assert.deepEqual(r.notes, ["Could not send the call signal"]);
});

test("calls: an invite written after the answer came keeps the connect timer", async (t) => {
  const w = held();
  const r = rig(t, { send: w.send });
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, sdp: "o" });
  t.mock.timers.tick(5_000);
  r.ring({ call, kind: "accept", sdp: "a" }); // the node passed the invite on before the push returned
  t.mock.timers.tick(5_000);
  await w.release();
  t.mock.timers.tick(CONNECT_TIMEOUT_MS - 5_000);
  assert.deepEqual(r.kinds(), ["invite", "hangup:failed"]);
  assert.deepEqual(r.notes, ["The call failed"]);
});

test("calls: an invite written after its call ended leaves the next call alone", async (t) => {
  const w = held();
  const r = rig(t, { send: w.send });
  r.calls.start(PEER, "audio");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o1" });
  r.calls.end();
  r.calls.start(PEER, "audio");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: (r.host.at(-1) as { call: string }).call, sdp: "o2" });
  t.mock.timers.tick(30_000);
  await w.release(); // the first call's invite
  await w.release(); // its hang up
  t.mock.timers.tick(10_000);
  await w.release(); // the second call's invite, 40 s in
  t.mock.timers.tick(RING_TIMEOUT_MS - 1);
  assert.deepEqual(r.ops(), ["open", "end", "open"]);
  t.mock.timers.tick(1);
  assert.deepEqual(r.ops(), ["open", "end", "open", "end"]);
});

test("calls: waiting() from ringing until connected, on either side", (t) => {
  const r = rig(t);
  assert.equal(r.calls.waiting(), false, "no call");
  r.calls.start(PEER, "audio");
  const call = r.callId();
  assert.equal(r.calls.waiting(), true, "caller, before the invite");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, sdp: "o" });
  assert.equal(r.calls.waiting(), true, "caller, ringing");
  r.ring({ call, kind: "accept", sdp: "a" });
  assert.equal(r.calls.waiting(), true, "caller, connecting");
  r.calls.onWindowEvent({ v: 1, ev: "connected", call });
  assert.equal(r.calls.waiting(), false, "caller, connected");
  r.calls.end();
  assert.equal(r.calls.waiting(), false, "ended");
  r.ring();
  assert.equal(r.calls.waiting(), true, "callee, ringing");
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, sdp: "a" });
  assert.equal(r.calls.waiting(), true, "callee, after Accept");
  r.calls.onWindowEvent({ v: 1, ev: "connected", call: CALL });
  assert.equal(r.calls.waiting(), false, "callee, connected");
  r.calls.end();
  r.ring({ call: "2".repeat(32) });
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.equal(r.calls.waiting(), false, "missed");
});

test("calls: how often the inbox is re-read", () => {
  for (const visible of [true, false]) for (const waiting of [true, false]) assert.equal(inboxPollMs({ on: false, visible, waiting }), null, "calls off");
  assert.equal(inboxPollMs({ on: true, visible: true, waiting: true }), CALL_POLL_MS);
  assert.equal(inboxPollMs({ on: true, visible: false, waiting: true }), CALL_POLL_MS, "a call window may cover the page");
  assert.equal(inboxPollMs({ on: true, visible: true, waiting: false }), IDLE_POLL_MS);
  assert.equal(inboxPollMs({ on: true, visible: false, waiting: false }), null);
  assert.deepEqual([CALL_POLL_MS, IDLE_POLL_MS], [2_000, 10_000]);
});

// ---- libp2p and rust backends (phases B and C) ----

const P2P = { peerId: "p", hint: "h" };
const libp2pInvite = { transport: "libp2p", sdp: undefined, p2p: P2P } as const;

test("calls: a libp2p invite is unsupported without the capability, or with it off and no dual host to ask", (t) => {
  const r = rig(t);
  setCalls(false, true); // on, but this app has no libp2p
  r.ring(libp2pInvite);
  setBridge(["webview", "libp2p"]);
  setCalls(true, false, "rust"); // the app has it, off, and an older host cannot show the enable prompt
  r.ring({ ...libp2pInvite, call: "2".repeat(32) });
  assert.deepEqual(r.kinds(), ["decline:unsupported", "decline:unsupported"]);
  assert.deepEqual(r.host, []);
});

test("calls: the caller hears why a call is unsupported", (t) => {
  const r = rig(t);
  setCalls(false, true); // libp2p only, and this app has no libp2p
  assert.equal(r.calls.start(PEER, "video"), false);
  assert.deepEqual(r.notes.splice(0), ["This app cannot make calls with the selected backend"]);
  assert.deepEqual([r.host, r.sent], [[], []]);
  setCalls(true, false);
  r.calls.start(PEER, "video");
  const call = r.callId();
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, sdp: "o" });
  r.ring({ call, kind: "decline", sdp: undefined, reason: "unsupported" });
  assert.deepEqual(r.notes, ["Bob cannot take this call with their call settings"]);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.kinds(), ["invite"], "no second signal back");
});

test("calls: libp2p carries the PeerId both ways", (t) => {
  const r = rig(t);
  setBridge(["webview", "libp2p"]);
  setCalls(false, true);
  r.ring(libp2pInvite);
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "video", backend: "libp2p", peer: { key: PEER, name: "Bob" }, p2p: P2P });
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: { peerId: "mine", hint: "" } });
  assert.deepEqual(r.sent.map((x) => [x.s.kind, x.s.transport, x.s.p2p?.peerId]), [["accept", "libp2p", "mine"]]);
});

test("calls: a libp2p caller waits for the download, then rings from the invite", (t) => {
  const r = rig(t);
  setBridge(["libp2p"]);
  setCalls(false, true);
  r.calls.start(PEER, "audio");
  t.mock.timers.tick(SETUP_TIMEOUT_MS - 1);
  assert.deepEqual(r.ops(), ["open"]);
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), p2p: P2P });
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
  assert.deepEqual(r.ops(), ["open", "end"]);

  r.calls.start(PEER, "audio"); // and one whose download never ends
  t.mock.timers.tick(SETUP_TIMEOUT_MS);
  assert.deepEqual(r.ops(), ["open", "end", "open", "end"]);
  assert.equal(r.sent.length, 2, "no invite left, so nothing to say");
});

test("calls: a rust device makes and takes voice calls only", (t) => {
  const r = rig(t);
  setBridge(["rust"]);
  r.ring(); // a video invite
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "audio", backend: "rust", peer: { key: PEER, name: "Bob" }, offer: "offer-sdp" });
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, sdp: "a" });
  assert.equal(r.sent[0].s.media, "audio");
  r.calls.end();
  r.calls.start(PEER, "video");
  const open = r.host.at(-1) as Extract<HostMessage, { op: "open" }>;
  assert.deepEqual([open.backend, open.media], ["rust", "audio"]);
});

// ---- TASK-092: audio-only backends, the downgrade, rtc-node settings ----

/** A desktop bridge with full capabilities JSON; `rtc` collects what `rtcHost` sends (omit it with `rtc: false`). */
function desktop(caps: object, o: { rtc?: boolean } = {}) {
  const sent: any[] = [];
  (globalThis as any).__radicaNative = {
    callCapabilities: () => JSON.stringify({ v: 1, ...caps }),
    call: () => {},
    ...(o.rtc === false ? {} : { rtc: (json: string) => sent.push(JSON.parse(json)) }),
  };
  return sent;
}

test("calls: audioOnly caps make libp2p voice only here, both ways; absent means rust only", (t) => {
  const r = rig(t);
  desktop({ backends: ["libp2p"], audioOnly: ["rust", "libp2p"] });
  setCalls(false, true);
  assert.deepEqual(callAudioOnly(), ["rust", "libp2p"]);
  r.ring({ ...libp2pInvite, media: "video" });
  assert.deepEqual([r.host[0].op, (r.host[0] as any).media, (r.host[0] as any).backend], ["open", "audio", "libp2p"]);
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: P2P });
  assert.equal(r.sent[0].s.media, "audio", "the accept tells the caller it is voice");
  r.calls.end();
  r.calls.start(PEER, "video");
  assert.equal((r.host.at(-1) as any).media, "audio");
  r.calls.end();

  desktop({ backends: ["libp2p"] }); // Windows, or an app from before TASK-092
  assert.deepEqual(callAudioOnly(), ["rust"]);
  r.calls.start(PEER, "video");
  assert.equal((r.host.at(-1) as any).media, "video");
  r.calls.end();
  for (const audioOnly of ["libp2p", null, 5, {}]) {
    desktop({ backends: ["libp2p"], audioOnly });
    assert.deepEqual(callAudioOnly(), ["rust"], JSON.stringify(audioOnly));
  }
  desktop({ backends: ["libp2p"], audioOnly: ["libp2p", "bogus"] });
  assert.deepEqual(callAudioOnly(), ["libp2p"], "unknown names dropped");
  (globalThis as any).__radicaNative = undefined;
  assert.deepEqual(callAudioOnly(), ["rust"], "a browser");
});

test("calls: a voice accept of my video call sends the window answer with media audio, once", (t) => {
  const r = rig(t);
  desktop({ backends: ["libp2p"] });
  setCalls(false, true);
  const accept = (media: "audio" | "video", mine: "audio" | "video") => {
    r.host.length = 0;
    r.calls.start(PEER, mine);
    const call = r.callId();
    r.calls.onWindowEvent({ v: 1, ev: "offer", call, p2p: P2P });
    r.ring({ call, kind: "accept", transport: "libp2p", media, sdp: undefined, p2p: { peerId: "callee", hint: "" } });
    const answer = r.host.find((m) => m.op === "answer");
    r.calls.end();
    return answer;
  };
  assert.deepEqual(accept("audio", "video"), { v: 1, op: "answer", call: (r.host[0] as any).call, media: "audio", p2p: { peerId: "callee", hint: "" } });
  assert.equal("media" in accept("video", "video")!, false, "video taken as video");
  assert.equal("media" in accept("audio", "audio")!, false, "a voice call stays a voice call: nothing to downgrade");
});

test("calls: isValidLocalNodeUrl accepts only a loopback ws:// /v3 with an explicit port, as the host does", () => {
  const good = ["ws://127.0.0.1:7700/v3", "ws://localhost:1/v3", "ws://[::1]:65535/v3", DEFAULT_LOCAL_NODE_URL];
  const bad = [
    "", "ws://127.0.0.1/v3", "ws://127.0.0.1:0/v3", "ws://127.0.0.1:65536/v3", "ws://127.0.0.1:123456/v3",
    "wss://127.0.0.1:7700/v3", "http://127.0.0.1:7700/v3", "ws://127.0.0.2:7700/v3", "ws://192.168.1.2:7700/v3",
    "ws://example.com:7700/v3", "ws://LOCALHOST:7700/v3", "ws://127.0.0.1:7700/v1", "ws://127.0.0.1:7700/v3/",
    "ws://127.0.0.1:7700/", "ws://127.0.0.1:7700/v3?token=x", "ws://127.0.0.1:7700/v3#f", "ws://u:p@127.0.0.1:7700/v3",
    "ws://localhost.evil.com:7700/v3", "ws://127.0.0.1:7700/v3\n", " ws://127.0.0.1:7700/v3", "ws://[::1]/v3",
  ];
  for (const u of good) assert.equal(isValidLocalNodeUrl(u), true, u);
  for (const u of bad) assert.equal(isValidLocalNodeUrl(u), false, JSON.stringify(u));
  for (const x of [null, undefined, 7700, {}]) assert.equal(isValidLocalNodeUrl(x as any), false, String(x));
});

test("calls: rtc-node mode and local URL default, persist, and never keep an invalid URL", () => {
  for (const k of ["radica_rtc_node_mode", "radica_rtc_local_url"]) safeStorage.removeItem(k);
  (globalThis as any).__radicaNative = undefined;
  assert.deepEqual([getRtcNodeMode(), getLocalNodeUrl()], ["builtin", "ws://127.0.0.1:7700/v3"]);
  setRtcNodeMode("local");
  assert.equal(getRtcNodeMode(), "local");
  assert.equal(safeStorage.getItem("radica_rtc_node_mode"), "local");
  setRtcNodeMode("bogus" as any);
  assert.equal(getRtcNodeMode(), "builtin");
  safeStorage.setItem("radica_rtc_node_mode", "LOCAL");
  assert.equal(getRtcNodeMode(), "builtin");

  assert.equal(setLocalNodeUrl("  ws://localhost:9000/v3 "), true);
  assert.equal(getLocalNodeUrl(), "ws://localhost:9000/v3", "trimmed");
  assert.equal(setLocalNodeUrl("ws://10.0.0.1:9000/v3"), false);
  assert.equal(getLocalNodeUrl(), "ws://localhost:9000/v3", "an invalid URL leaves the saved one");
  safeStorage.setItem("radica_rtc_local_url", "ws://evil.example:1/v3");
  assert.equal(getLocalNodeUrl(), DEFAULT_LOCAL_NODE_URL, "a bad stored value reads as the default");
  for (const k of ["radica_rtc_node_mode", "radica_rtc_local_url"]) safeStorage.removeItem(k);
});

test("calls: every settings setter sends exactly one config to the host, none without bridge.rtc", () => {
  for (const k of ["radica_rtc_node_mode", "radica_rtc_local_url"]) safeStorage.removeItem(k);
  setCalls(false, false);
  const sent = desktop({ backends: ["webview", "libp2p"], rtcNode: true });
  const config = (calls: boolean, backend: string, node: string, localUrl: string) => ({ v: 1, op: "config", calls, backend, node, localUrl });
  setCallTransportEnabled("webrtc", true);
  assert.deepEqual(sent.splice(0), [config(true, "auto", "builtin", DEFAULT_LOCAL_NODE_URL)]);
  setCallEngine("rust");
  assert.deepEqual(sent.splice(0), [config(true, "rust", "builtin", DEFAULT_LOCAL_NODE_URL)]);
  setCallTransportEnabled("libp2p", true); // the built-in node runs exactly while libp2p is on: the wire says "libp2p"
  assert.deepEqual(sent.splice(0), [config(true, "libp2p", "builtin", DEFAULT_LOCAL_NODE_URL)]);
  setCallTransportEnabled("webrtc", false);
  assert.deepEqual(sent.splice(0), [config(true, "libp2p", "builtin", DEFAULT_LOCAL_NODE_URL)]);
  setRtcNodeMode("local");
  assert.deepEqual(sent.splice(0), [config(true, "libp2p", "local", DEFAULT_LOCAL_NODE_URL)]);
  assert.equal(setLocalNodeUrl("ws://[::1]:7701/v3"), true);
  assert.deepEqual(sent.splice(0), [config(true, "libp2p", "local", "ws://[::1]:7701/v3")]);
  assert.equal(setLocalNodeUrl("ws://[::1]:7701/v2"), false);
  assert.deepEqual(sent.splice(0), [], "nothing saved, nothing sent");
  syncHostConfig();
  assert.equal(sent.splice(0).length, 1);

  desktop({ backends: ["webview", "libp2p"], rtcNode: true }, { rtc: false });
  assert.doesNotThrow(() => {
    setCalls(false, false);
    setRtcNodeMode("builtin");
    setLocalNodeUrl(DEFAULT_LOCAL_NODE_URL);
    syncHostConfig();
  });
  assert.deepEqual(sent, [], "no bridge.rtc: nothing sent anywhere");
  (globalThis as any).__radicaNative = { call: () => {}, callCapabilities: () => "", rtc: () => { throw new Error("host gone"); } };
  assert.doesNotThrow(() => callsOn(false), "a throwing bridge does not break the setting");
  assert.equal(getCallsEnabled(), false);
  for (const k of ["radica_rtc_node_mode", "radica_rtc_local_url"]) safeStorage.removeItem(k);
});

test("calls: canUseRtcNode needs rtcNode, the libp2p capability and bridge.rtc", () => {
  desktop({ backends: ["webview", "libp2p"], rtcNode: true });
  assert.equal(canUseRtcNode(), true);
  desktop({ backends: ["webview", "libp2p"], rtcNode: true }, { rtc: false });
  assert.equal(canUseRtcNode(), false, "no rtc method");
  desktop({ backends: ["webview"], rtcNode: true });
  assert.equal(canUseRtcNode(), false, "no libp2p build here");
  desktop({ backends: ["webview", "libp2p"] });
  assert.equal(canUseRtcNode(), false, "rtcNode absent (Android, older apps)");
  desktop({ backends: ["webview", "libp2p"], rtcNode: "true" });
  assert.equal(canUseRtcNode(), false, "only the boolean true");
  (globalThis as any).__radicaNative = undefined;
  assert.equal(canUseRtcNode(), false, "a browser");
});

// ---- TASK-095: both transports side by side ----

/** A plain object without its `undefined` keys (what a parsed signal looks like). */
const clean = <T,>(o: T): T => JSON.parse(JSON.stringify(o));
const P2P_A = { peerId: "12D3KooWalice", hint: "ha" };
const P2P_B = { peerId: "12D3KooWbob", hint: "hb" };
/** Windows: webview + rust WebRTC, libp2p in the window (video). macOS: native libp2p, voice only. Linux: no webview. */
const W_CAPS = { backends: ["webview", "rust", "libp2p"], audioOnly: ["rust"], rtcNode: true, dual: true };
const M_CAPS = { backends: ["webview", "rust", "libp2p"], audioOnly: ["rust", "libp2p"], rtcNode: true, dual: true };
const L_CAPS = { backends: ["rust", "libp2p"], audioOnly: ["rust", "libp2p"], rtcNode: true, dual: true };
const dualInvite = (o: Partial<CallSignal> = {}) => sig({ p2p: P2P_B, ...o });
/** For `ring` (which fills in `sig`'s defaults, an sdp too): a libp2p-only invite. */
const P2P_ONLY = { transport: "libp2p", sdp: undefined, p2p: P2P_B } as const;
const offerEv = (call: string, transport: CallTransport, o: object = {}) =>
  ({ v: 1, ev: "offer", call, transport, ...(transport === "webrtc" ? { sdp: "o-sdp" } : { p2p: P2P_A }), ...o }) as const;

/** The pre-095 page (TASK-092, a9870b40), copied: what an older client does with what a new one sends. */
const old = {
  parse(x: unknown): CallSignal | null {
    const s = x as Record<string, any> | null;
    const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
    const isKey = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
    if (!s || s.v !== 1 || typeof s.call !== "string" || !/^[0-9a-f]{32}$/.test(s.call)) return null;
    if (!["invite", "accept", "decline", "hangup"].includes(s.kind) || !isKey(s.from) || !isKey(s.to)) return null;
    if (!["audio", "video"].includes(s.media) || !["webrtc", "libp2p"].includes(s.transport)) return null;
    const out: CallSignal = { v: 1, call: s.call, kind: s.kind, from: s.from, to: s.to, media: s.media, transport: s.transport };
    if (isStr(s.sdp, 32 * 1024)) out.sdp = s.sdp;
    if (s.p2p && isStr(s.p2p.peerId, 128) && typeof s.p2p.hint === "string" && s.p2p.hint.length <= 8 * 1024) out.p2p = { peerId: s.p2p.peerId, hint: s.p2p.hint };
    if (["busy", "declined", "unsupported", "timeout", "ended", "failed"].includes(s.reason)) out.reason = s.reason;
    if ((out.kind === "invite" || out.kind === "accept") && !(out.transport === "webrtc" ? out.sdp : out.p2p)) return null;
    return out;
  },
  localBackend(setting: "auto" | "webview" | "rust" | "libp2p", transport: CallTransport, caps: readonly HostBackend[]): HostBackend | null {
    if (transport === "libp2p") return setting === "libp2p" && caps.includes("libp2p") ? "libp2p" : null;
    const wanted: HostBackend[] = setting === "webview" || setting === "rust" ? [setting] : ["webview", "rust"];
    return wanted.find((b) => caps.includes(b)) ?? null;
  },
  /** The old caller's accept check (`s.transport !== c.transport` → ignored). */
  takesAccept: (invite: CallSignal, accept: CallSignal) => accept.kind === "accept" && accept.transport === invite.transport,
};

test("calls 095: a dual invite keeps both offers with WebRTC the primary; setup needs no description", () => {
  const dual = dualInvite();
  assert.deepEqual(parseCallSignal(dual), dual);
  assert.deepEqual(offeredTransports(dual), ["webrtc", "libp2p"]);
  assert.deepEqual(offeredTransports(sig()), ["webrtc"]);
  assert.deepEqual(offeredTransports(clean(sig({ transport: "libp2p", sdp: undefined, p2p: P2P_B }))), ["libp2p"]);
  assert.deepEqual(offeredTransports({}), []);
  // the primary's own field must be there, whatever else is
  assert.equal(parseCallSignal({ ...dual, transport: "libp2p", p2p: undefined }), null);
  assert.equal(parseCallSignal({ ...dual, sdp: undefined }), null);
  const setup = clean(sig({ kind: "setup", transport: "libp2p", sdp: undefined }));
  assert.deepEqual(parseCallSignal(setup), setup, "setup: no sdp, no p2p");
  assert.deepEqual(parseCallSignal({ ...setup, transport: "webrtc" }), { ...setup, transport: "webrtc" });
  assert.equal(parseCallSignal({ ...setup, kind: "setup2" }), null);
});

test("calls 095: audioOnly is filtered to known transports, deduped, in order, kept only on invites", () => {
  const a = (audioOnly: unknown, kind: CallSignal["kind"] = "invite") => parseCallSignal({ ...dualInvite({ kind }), audioOnly })?.audioOnly;
  assert.deepEqual(a(["libp2p"]), ["libp2p"]);
  assert.deepEqual(a(["libp2p", "sip", "libp2p", "webrtc"]), ["webrtc", "libp2p"]);
  for (const bad of [[], ["sip"], [5, null], "libp2p", { libp2p: true }, null, undefined]) assert.equal(a(bad), undefined, JSON.stringify(bad));
  for (const kind of ["accept", "decline", "hangup", "setup"] as const) assert.equal(a(["libp2p"], kind), undefined, kind);
});

test("calls 095: an older callee answers a new caller's dual invite on WebRTC, whatever its own setting", (t) => {
  // the invite a new caller with both switches on really writes
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  r.calls.start(PEER, "video");
  const call = r.callId();
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  r.calls.onWindowEvent(offerEv(call, "libp2p"));
  const invite = r.sent[0].s;
  assert.deepEqual([invite.kind, invite.transport, invite.sdp, invite.p2p], ["invite", "webrtc", "o-sdp", P2P_A]);

  // the old client reads it: its `transport` and its field
  const seen = old.parse(JSON.parse(JSON.stringify(invite)))!;
  assert.ok(seen, "an older client still parses the dual invite");
  assert.equal(seen.transport, "webrtc");
  for (const caps of [["webview"], ["webview", "rust", "libp2p"], ["rust", "libp2p"]] as HostBackend[][]) {
    assert.ok(old.localBackend("auto", seen.transport, caps), `auto on ${caps}`);
    // the libp2p setting answered a WebRTC invite as `auto` would (pre-095 behaviour): no `unsupported` here either
    assert.ok(old.localBackend("libp2p", seen.transport, caps), `libp2p on ${caps}`);
  }
  // only a device with no WebRTC backend at all declines it, as it declined any WebRTC call before
  assert.equal(old.localBackend("libp2p", seen.transport, ["libp2p"]), null);
  assert.equal(old.localBackend("rust", seen.transport, ["webview"]), null);

  // the old callee's accept (transport webrtc, its sdp) is taken by the new caller: the WebRTC leg wins
  r.ring({ call, kind: "accept", transport: "webrtc", media: "video", sdp: "old-answer" });
  assert.deepEqual(r.host.find((m) => m.op === "answer"), { v: 1, op: "answer", call, transport: "webrtc", sdp: "old-answer" });
});

test("calls 095: a new callee answers an older caller's single invite, and the old caller takes the accept", (t) => {
  for (const [invite, mine] of [
    [sig({ media: "audio" }), { sdp: "my-answer" }],
    [sig({ media: "audio", ...P2P_ONLY }), { p2p: P2P_A }],
  ] as const) {
    const r = rig(t);
    desktop(W_CAPS);
    setCalls(true, true);
    r.ring(invite);
    assert.equal(offeredTransports(r.host[0] as any).length <= 1, true);
    const open = r.host[0] as Extract<HostMessage, { op: "open" }>;
    assert.equal(open.enable, undefined, "both on: Accept / Decline, no enable prompt");
    r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, ...mine });
    const accept = r.sent[0].s;
    assert.equal(accept.transport, invite.transport);
    const seen = old.parse(JSON.parse(JSON.stringify(accept)))!;
    assert.ok(seen && old.takesAccept(invite, seen), `the old caller takes a ${invite.transport} accept`);
    assert.equal("audioOnly" in accept, false);
    t.mock.timers.reset();
  }
});

test("calls 095: an older client drops the new setup signal", () => {
  assert.equal(old.parse(clean(sig({ kind: "setup", transport: "libp2p", sdp: undefined }))), null);
});

test("calls 095: a dual caller opens both legs, waits for both offers and invites once with both", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  assert.equal(r.calls.start(PEER, "video"), true);
  const call = r.callId();
  assert.deepEqual(r.host[0], { v: 1, op: "open", call, role: "caller", media: "video", backend: "webview", peer: { key: PEER, name: "Bob" }, also: "libp2p" });
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  r.calls.onWindowEvent(offerEv(call, "webrtc", { sdp: "again" })); // a second offer of the same leg
  assert.deepEqual(r.sent, [], "no invite with one leg still preparing");
  r.calls.onWindowEvent(offerEv(call, "libp2p"));
  assert.deepEqual(r.sent.map((x) => x.s), [clean(sig({ call, from: ME, to: PEER, sdp: "o-sdp", p2p: P2P_A }))]);
  r.calls.onWindowEvent(offerEv(call, "libp2p", { p2p: P2P_B })); // after the invite: ignored
  t.mock.timers.tick(DUAL_WAIT_MS * 2);
  assert.deepEqual(r.ops(), ["open"], "no drop once both offers are in");
  assert.equal(r.sent.length, 1);
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
});

test("calls 095: after DUAL_WAIT_MS the missing leg is dropped and the invite carries the other one", (t) => {
  for (const [first, missing] of [["webrtc", "libp2p"], ["libp2p", "webrtc"]] as const) {
    const r = rig(t);
    desktop(W_CAPS);
    setCalls(true, true);
    r.calls.start(PEER, "audio");
    const call = r.callId();
    r.calls.onWindowEvent(offerEv(call, first));
    t.mock.timers.tick(DUAL_WAIT_MS - 1);
    assert.deepEqual([r.ops(), r.sent.length], [["open"], 0], first);
    t.mock.timers.tick(1);
    assert.deepEqual(r.host[1], { v: 1, op: "drop", call, transport: missing });
    const invite = r.sent[0].s;
    assert.deepEqual([invite.transport, offeredTransports(invite)], [first, [first]], `${first}: the invite's primary is what is left`);
    r.calls.onWindowEvent(offerEv(call, missing)); // too late
    assert.equal(r.sent.length, 1);
    // the late leg is not offered: an accept on it is ignored
    r.ring(clean({ call, kind: "accept", transport: missing, sdp: missing === "webrtc" ? "a" : undefined, p2p: missing === "libp2p" ? P2P_B : undefined }));
    assert.equal(r.host.some((m) => m.op === "answer"), false);
    r.calls.end(); // its invite's write settles later and would re-arm the ring timer on real timers
    t.mock.timers.reset();
  }
});

test("calls 095: a dual leg failing before the invite is dropped; the call fails only with no leg left", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent({ v: 1, ev: "error", call, code: "failed", message: "rtc-node did not start", transport: "libp2p" });
  assert.deepEqual(r.host[1], { v: 1, op: "drop", call, transport: "libp2p" });
  assert.deepEqual(r.notes, [], "the other leg goes on, nothing to tell");
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  assert.deepEqual(r.sent.map((x) => [x.s.kind, offeredTransports(x.s)]), [["invite", ["webrtc"]]], "invited at once, no wait");
  r.calls.end();

  // a relay engine's tagged hang up `failed` before the choice drops only that leg too
  r.calls.start(PEER, "audio");
  const call2 = (r.host.at(-1) as { call: string }).call;
  r.calls.onWindowEvent({ v: 1, ev: "hangup", call: call2, reason: "failed", transport: "webrtc" });
  assert.deepEqual(r.host.at(-1), { v: 1, op: "drop", call: call2, transport: "webrtc" });
  r.calls.onWindowEvent({ v: 1, ev: "error", call: call2, code: "failed", message: "No node", transport: "libp2p" });
  assert.deepEqual(r.host.slice(-2), [{ v: 1, op: "drop", call: call2, transport: "libp2p" }, { v: 1, op: "end", call: call2 }]);
  assert.deepEqual(r.notes, ["No node"]);
  assert.deepEqual(r.kinds(), ["invite", "hangup:ended"], "the second call never invited: no signal");
});

test("calls 095: the accept's transport picks the leg; host answer names it; the chosen leg's voice only downgrades", (t) => {
  const run = (caps: object, media: "audio" | "video", accept: Partial<CallSignal>) => {
    const r = rig(t);
    desktop(caps);
    setCalls(true, true);
    r.calls.start(PEER, media);
    const call = r.callId();
    r.calls.onWindowEvent(offerEv(call, "webrtc"));
    r.calls.onWindowEvent(offerEv(call, "libp2p"));
    r.ring(clean({ call, kind: "accept", sdp: undefined, ...accept }));
    t.mock.timers.reset();
    return { open: r.host[0] as Extract<HostMessage, { op: "open" }>, invite: r.sent[0].s, answer: r.host.find((m) => m.op === "answer"), r, call };
  };
  // Windows both → Windows: libp2p, video kept
  let x = run(W_CAPS, "video", { transport: "libp2p", media: "video", p2p: P2P_B });
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, transport: "libp2p", p2p: P2P_B });
  assert.equal(x.r.calls.waiting(), true);
  // … whose callee is voice only on libp2p (macOS/Linux): the accept says audio
  x = run(W_CAPS, "video", { transport: "libp2p", media: "audio", p2p: P2P_B });
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, media: "audio", transport: "libp2p", p2p: P2P_B });
  // … or a WebRTC callee: only the sdp goes to the host
  x = run(W_CAPS, "video", { transport: "webrtc", media: "video", sdp: "answer-sdp", p2p: P2P_B });
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, transport: "webrtc", sdp: "answer-sdp" });
  // macOS, engine webview: the invite says libp2p is voice only here, and a libp2p accept downgrades
  x = run(M_CAPS, "video", { transport: "libp2p", media: "video", p2p: P2P_B });
  assert.deepEqual([x.open.media, x.invite.media, x.invite.audioOnly], ["video", "video", ["libp2p"]]);
  assert.equal((x.answer as { media?: string }).media, "audio");
  // Linux: every leg voice only → a voice invite, nothing to downgrade
  x = run(L_CAPS, "video", { transport: "libp2p", media: "audio", p2p: P2P_B });
  assert.deepEqual([x.open.backend, x.open.media, x.invite.media, "audioOnly" in x.invite], ["rust", "audio", "audio", false]);
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, transport: "libp2p", p2p: P2P_B });
  // a voice call is never "downgraded"
  x = run(W_CAPS, "audio", { transport: "libp2p", media: "audio", p2p: P2P_B });
  assert.equal("media" in x.answer!, false);
});

test("calls 095: an accept on a leg lost after the invite fails the call; one on an unknown leg is ignored", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  r.calls.onWindowEvent(offerEv(call, "libp2p"));
  r.calls.onWindowEvent({ v: 1, ev: "error", call, code: "failed", message: "gone", transport: "libp2p" });
  assert.deepEqual(r.host.at(-1), { v: 1, op: "drop", call, transport: "libp2p" });
  assert.deepEqual(r.kinds(), ["invite"], "the WebRTC offer still stands");
  r.ring({ call, kind: "accept", transport: "libp2p", sdp: undefined, p2p: P2P_B });
  assert.deepEqual(r.kinds(), ["invite", "hangup:failed"]);
  assert.deepEqual(r.notes, ["The call failed"]);
  assert.deepEqual(r.ops(), ["open", "drop", "end"]);
});

test("calls 095: after the choice a dropped leg's last word is ignored, the chosen leg's ends the call", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  r.calls.onWindowEvent(offerEv(call, "libp2p"));
  r.ring({ call, kind: "accept", transport: "libp2p", sdp: undefined, p2p: P2P_B });
  r.calls.onWindowEvent({ v: 1, ev: "hangup", call, reason: "failed", transport: "webrtc" });
  r.calls.onWindowEvent({ v: 1, ev: "error", call, code: "failed", transport: "webrtc" });
  assert.deepEqual(r.ops(), ["open", "answer"]);
  r.calls.onWindowEvent({ v: 1, ev: "connected", call });
  r.calls.onWindowEvent({ v: 1, ev: "hangup", call, transport: "libp2p" });
  assert.deepEqual(r.ops(), ["open", "answer", "end"]);
  assert.deepEqual(r.kinds(), ["invite", "hangup:ended"]);
  assert.equal(r.sent[1].s.transport, "libp2p", "the hang up names the chosen transport");
});

test("calls 095: one switch on a dual host is a single call, byte for byte as before", (t) => {
  for (const [webrtc, libp2p, backend] of [[true, false, "webview"], [false, true, "libp2p"]] as const) {
    const r = rig(t);
    desktop(W_CAPS);
    setCalls(webrtc, libp2p);
    r.calls.start(PEER, "audio");
    const call = r.callId();
    assert.deepEqual(r.host[0], { v: 1, op: "open", call, role: "caller", media: "audio", backend, peer: { key: PEER, name: "Bob" } });
    r.calls.onWindowEvent(webrtc ? { v: 1, ev: "offer", call, sdp: "o" } : { v: 1, ev: "offer", call, p2p: P2P_A });
    const invite = r.sent[0].s;
    assert.deepEqual(offeredTransports(invite), [webrtc ? "webrtc" : "libp2p"]);
    r.ring(clean({ call, kind: "accept", transport: invite.transport, sdp: webrtc ? "a" : undefined, p2p: libp2p ? P2P_B : undefined }));
    assert.deepEqual(r.host[1], clean({ v: 1, op: "answer", call, sdp: webrtc ? "a" : undefined, p2p: libp2p ? P2P_B : undefined }), "no transport in a single call's answer");
    t.mock.timers.reset();
  }
  // no `dual` in the caps (Android, an older desktop): one leg, WebRTC first, even with both on
  t.mock.timers.reset();
  const r = rig(t);
  desktop({ ...W_CAPS, dual: undefined });
  setCalls(true, true);
  r.calls.start(PEER, "audio");
  assert.deepEqual([(r.host[0] as any).backend, "also" in r.host[0]], ["webview", false]);
});

test("calls 095: a callee with both on answers a dual invite on libp2p, with only its description", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  r.ring(dualInvite());
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "video", backend: "libp2p", peer: { key: PEER, name: "Bob" }, p2p: P2P_B });
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: P2P_A, sdp: "stray" });
  assert.deepEqual(r.sent.map((x) => x.s), [clean(sig({ kind: "accept", from: ME, to: PEER, transport: "libp2p", sdp: undefined, p2p: P2P_A }))]);
  r.calls.end();

  // the caller's libp2p is voice only (audioOnly), or this device's is: a voice call either way
  for (const [caps, invite] of [[W_CAPS, dualInvite({ call: "2".repeat(32), audioOnly: ["libp2p"] })], [L_CAPS, dualInvite({ call: "3".repeat(32) })]] as const) {
    r.host.length = 0;
    r.sent.length = 0;
    desktop(caps);
    r.ring(invite);
    assert.deepEqual([(r.host[0] as any).backend, (r.host[0] as any).media], ["libp2p", "audio"]);
    r.calls.onWindowEvent({ v: 1, ev: "answer", call: invite.call, p2p: P2P_A });
    assert.equal(r.sent[0].s.media, "audio");
    r.calls.end();
  }
  // a callee with WebRTC alone answers the same invite on WebRTC: sdp only to the window
  r.host.length = 0;
  r.sent.length = 0;
  desktop(W_CAPS);
  setCalls(true, false);
  r.ring(dualInvite({ call: "4".repeat(32) }));
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: "4".repeat(32), role: "callee", media: "video", backend: "webview", peer: { key: PEER, name: "Bob" }, offer: "offer-sdp" });
});

test("calls 095: Enable libp2p and answer: the setting sticks, setup goes out, the callee waits SETUP_TIMEOUT_MS", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, false);
  const invite = P2P_ONLY;
  r.ring(invite);
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "video", backend: "libp2p", peer: { key: PEER, name: "Bob" }, p2p: P2P_B, enable: "libp2p" });
  assert.equal(getCallSettings().libp2p, false, "ringing turns nothing on");
  assert.deepEqual(r.sent, []);
  r.calls.onWindowEvent({ v: 1, ev: "enable", call: CALL });
  assert.equal(getCallSettings().libp2p, true, "turned on, and it sticks");
  assert.equal(getCallSettings().webrtc, true, "the other switch is left as it was");
  assert.deepEqual(r.sent.map((x) => x.s), [clean(sig({ kind: "setup", from: ME, to: PEER, transport: "libp2p", sdp: undefined }))]);
  r.calls.onWindowEvent({ v: 1, ev: "enable", call: CALL }); // twice
  assert.equal(r.sent.length, 1);
  t.mock.timers.tick(RING_TIMEOUT_MS * 2);
  assert.deepEqual(r.ops(), ["open"], "rtc-node's first download takes longer than a ring");
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: P2P_A });
  assert.deepEqual(r.kinds(), ["setup", "accept"]);
  assert.deepEqual([r.sent[1].s.transport, r.sent[1].s.p2p], ["libp2p", P2P_A]);

  // and a setup that never ends: told, declined `failed`
  t.mock.timers.reset();
  const r2 = rig(t);
  desktop(W_CAPS);
  setCalls(true, false);
  r2.ring({ ...invite, call: "5".repeat(32) });
  r2.calls.onWindowEvent({ v: 1, ev: "enable", call: "5".repeat(32) });
  t.mock.timers.tick(SETUP_TIMEOUT_MS - 1);
  assert.deepEqual(r2.ops(), ["open"]);
  t.mock.timers.tick(1);
  assert.deepEqual(r2.kinds(), ["setup", "decline:failed"]);
  assert.deepEqual(r2.notes, ["libp2p did not start in time"]);
  assert.equal(getCallSettings().libp2p, true, "the switch stays on");
});

test("calls 095: Enable libp2p and answer, the node fails: told why, declined failed, the switch stays on", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, false);
  r.ring(P2P_ONLY);
  r.calls.onWindowEvent({ v: 1, ev: "enable", call: CALL });
  r.calls.onWindowEvent({ v: 1, ev: "error", call: CALL, code: "failed", message: "download refused (403)" });
  assert.deepEqual(r.notes, ["libp2p is not available: download refused (403)"]);
  assert.deepEqual(r.kinds(), ["setup", "decline:failed"]);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.equal(getCallSettings().libp2p, true);
});

test("calls 095: Enable WebRTC and answer: no setup signal, the usual ring timer", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(false, true);
  r.ring(sig({ media: "audio" }));
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "audio", backend: "webview", peer: { key: PEER, name: "Bob" }, offer: "offer-sdp", enable: "webrtc" });
  r.calls.onWindowEvent({ v: 1, ev: "enable", call: CALL });
  assert.deepEqual([getCallSettings().webrtc, getCallSettings().libp2p, r.sent.length], [true, true, 0]);
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, sdp: "a" });
  assert.deepEqual(r.kinds(), ["accept"]);
  r.calls.end();

  // an answer whose `enable` never came through still turns the switch on
  setCalls(false, true);
  r.ring(sig({ call: "6".repeat(32), media: "audio" }));
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: "6".repeat(32), sdp: "a" });
  assert.equal(getCallSettings().webrtc, true);
  // and the enable event means nothing in a call that has no prompt
  r.calls.end();
  setCalls(true, false);
  r.sent.length = 0;
  r.ring(sig({ call: "7".repeat(32), media: "audio" }));
  r.calls.onWindowEvent({ v: 1, ev: "enable", call: "7".repeat(32) });
  assert.deepEqual([r.sent.length, getCallSettings().libp2p], [0, false]);
});

test("calls 095: the enable prompt needs a dual host; strangers and calls off never get one", (t) => {
  const r = rig(t, { canRing: (p) => p === PEER });
  desktop({ ...W_CAPS, dual: false });
  setCalls(true, false);
  r.ring(P2P_ONLY);
  assert.deepEqual([r.kinds(), r.host], [["decline:unsupported"], []]);
  desktop(W_CAPS);
  r.ring({ ...P2P_ONLY, call: "2".repeat(32), from: OTHER });
  setCalls(false, false);
  r.ring({ ...P2P_ONLY, call: "3".repeat(32) });
  assert.deepEqual([r.kinds(), r.host], [["decline:unsupported"], []], "silence: no prompt, no decline");
});

test("calls 095: the caller hears setup: rings SETUP_TIMEOUT_MS and tells the window, once, from the callee only", (t) => {
  const r = rig(t);
  desktop(W_CAPS);
  setCalls(true, true);
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  r.calls.onWindowEvent(offerEv(call, "libp2p"));
  const setup = (o: Partial<CallSignal> = {}) => r.ring(clean({ call, kind: "setup", transport: "libp2p", sdp: undefined, ...o }));
  setup({ from: OTHER });
  assert.deepEqual(r.ops(), ["open"], "not the person I called");
  t.mock.timers.tick(RING_TIMEOUT_MS - 10);
  setup();
  setup();
  assert.deepEqual(r.host[1], { v: 1, op: "peer_setup", call });
  assert.equal(r.host.length, 2, "once");
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r.ops(), ["open", "peer_setup"], "still ringing past the usual minute");
  t.mock.timers.tick(SETUP_TIMEOUT_MS - RING_TIMEOUT_MS);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
  assert.deepEqual(r.notes, ["No answer from Bob"]);

  // a WebRTC-only call has nothing to set up
  t.mock.timers.reset();
  const r2 = rig(t);
  desktop(W_CAPS);
  setCalls(true, false);
  r2.calls.start(PEER, "audio");
  const call2 = r2.callId();
  r2.calls.onWindowEvent({ v: 1, ev: "offer", call: call2, sdp: "o" });
  r2.ring(clean({ call: call2, kind: "setup", transport: "libp2p", sdp: undefined }));
  assert.deepEqual(r2.ops(), ["open"]);
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r2.kinds(), ["invite", "hangup:timeout"]);
});

test("calls 095: my own setup from another device stops the ringing here, not on the device that sent it", (t) => {
  const r = rig(t);
  r.ring();
  r.calls.onSignal(clean(sig({ kind: "setup", from: ME, to: PEER, transport: "libp2p", sdp: undefined })), ME, r.clock.now);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.sent, []);
  r.ring(); // the same call does not ring again
  assert.deepEqual(r.ops(), ["open", "end"]);

  t.mock.timers.reset();
  const r2 = rig(t);
  desktop(W_CAPS);
  setCalls(true, false);
  r2.ring({ ...P2P_ONLY, call: "8".repeat(32) });
  r2.calls.onWindowEvent({ v: 1, ev: "enable", call: "8".repeat(32) });
  r2.calls.onSignal(r2.sent[0].s, ME, r2.clock.now); // my own setup, back through my inbox
  assert.deepEqual(r2.ops(), ["open"]);
});

// ---- TASK-095: Debug mode's call PeerIds ----

test("calls 095 debug: no debug message to the window with Debug mode off", (t) => {
  const r = rig(t, { debug: () => false });
  desktop(W_CAPS);
  setCalls(true, true);
  r.ring(dualInvite());
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: P2P_A });
  r.calls.onWindowEvent({ v: 1, ev: "connected", call: CALL });
  r.calls.debugModeChanged();
  assert.equal(r.host.some((m) => m.op === "debug"), false);
  assert.deepEqual(r.calls.debug(), { transport: "libp2p", me: P2P_A.peerId, peer: P2P_B.peerId, confirmed: true, path: null, call: CALL, peerKey: PEER, role: "callee", state: "connected" }, "the Debug view can still read it");
});

test("calls 095 debug: callee: peer from the invite, me from my answer, confirmed at connected, path, then off and on", (t) => {
  let on = true;
  const r = rig(t, { debug: () => on });
  desktop(W_CAPS);
  setCalls(true, true);
  assert.equal(r.calls.debug(), null, "no call");
  const dbg = () => r.host.filter((m) => m.op === "debug").map((m) => (m as any).info);
  const info = (o: object) => ({ transport: "libp2p", me: null, peer: P2P_B.peerId, confirmed: false, path: null, ...o });
  r.ring(dualInvite());
  assert.deepEqual(r.ops(), ["open", "debug"], "right after the open");
  assert.deepEqual(dbg(), [info({})]);
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: P2P_A });
  r.calls.onWindowEvent({ v: 1, ev: "frame", call: CALL, jpeg: "x" } as any); // nothing changed: not sent again
  r.calls.onWindowEvent({ v: 1, ev: "connected", call: CALL });
  r.calls.onWindowEvent({ v: 1, ev: "path", call: CALL, path: "relayed" });
  r.calls.onWindowEvent({ v: 1, ev: "path", call: CALL, path: "sideways" as any });
  assert.deepEqual(dbg(), [info({}), info({ me: P2P_A.peerId }), info({ me: P2P_A.peerId, confirmed: true }), info({ me: P2P_A.peerId, confirmed: true, path: "relayed" })]);
  assert.deepEqual(r.calls.debug(), { ...info({ me: P2P_A.peerId, confirmed: true, path: "relayed" }), call: CALL, peerKey: PEER, role: "callee", state: "connected" });
  on = false;
  r.calls.debugModeChanged();
  r.calls.debugModeChanged();
  assert.deepEqual(r.host.filter((m) => m.op === "debug").at(-1), { v: 1, op: "debug", call: CALL, info: null });
  assert.equal(dbg().filter((x) => x === null).length, 1, "info: null once");
  r.calls.onWindowEvent({ v: 1, ev: "path", call: CALL, path: "direct" });
  assert.equal(dbg().at(-1), null, "nothing while off");
  on = true;
  r.calls.debugModeChanged();
  assert.deepEqual(dbg().at(-1), info({ me: P2P_A.peerId, confirmed: true, path: "direct" }), "on again mid-call: the whole line");
  r.calls.end();
  assert.equal(r.calls.debug(), null);
});

test("calls 095 debug: dual caller: me from my libp2p offer, peer and transport at the accept; WebRTC clears the ids", (t) => {
  for (const chosen of ["libp2p", "webrtc"] as const) {
    const r = rig(t, { debug: () => true });
    desktop(W_CAPS);
    setCalls(true, true);
    r.calls.start(PEER, "audio");
    const call = r.callId();
    const dbg = () => r.host.filter((m) => m.op === "debug").map((m) => (m as any).info);
    assert.deepEqual(dbg(), [{ transport: null, me: null, peer: null, confirmed: false, path: null }]);
    r.calls.onWindowEvent(offerEv(call, "webrtc"));
    r.calls.onWindowEvent(offerEv(call, "libp2p"));
    assert.deepEqual(dbg().at(-1), { transport: null, me: P2P_A.peerId, peer: null, confirmed: false, path: null });
    r.ring(clean({ call, kind: "accept", transport: chosen, sdp: chosen === "webrtc" ? "a" : undefined, p2p: chosen === "libp2p" ? P2P_B : undefined }));
    r.calls.onWindowEvent({ v: 1, ev: "connected", call });
    const want = chosen === "libp2p"
      ? { transport: "libp2p", me: P2P_A.peerId, peer: P2P_B.peerId, confirmed: true, path: null }
      : { transport: "webrtc", me: null, peer: null, confirmed: false, path: null };
    assert.deepEqual(dbg().at(-1), want, chosen);
    assert.deepEqual(r.calls.debug(), { ...want, call, peerKey: PEER, role: "caller", state: "connected" });
    if (chosen === "webrtc") assert.equal(dbg().length, 3, "connected changes nothing in a WebRTC call: not sent again");
    t.mock.timers.reset();
  }
});

// ---- the real client: gate, sealing, delivery ----

type Person = { pk: string; identity: any };
async function person(): Promise<Person> {
  const sk = ed.utils.randomPrivateKey();
  const pk = bytesToHex(await ed.getPublicKeyAsync(sk));
  const sign = async (m: string) => bytesToHex(await ed.signAsync(new TextEncoder().encode(m), sk));
  return { pk, identity: { pubkey: pk, secretKey: sk, encPub: pk, sign } };
}

/** The real client for `who`, without its network: other people's keys are their persona keys (plus `devices`). */
function client(who: Person, devices: string[] = []) {
  const c = new FreenetClient() as any;
  c.me = who.pk;
  c.identity = who.identity;
  c.logs.scheduleRetry = () => 0;
  c.encPubOf = async (pk: string) => pk;
  c.encPubsOf = async (pk: string) => [pk, ...(pk === who.pk ? [] : devices)];
  c.heard = [] as [CallSignal, string][];
  c.onCallSignal((s: CallSignal, author: string) => c.heard.push([s, author]));
  /** The inbox as it arrives from the network. */
  c.arrive = async () => {
    c.applyLog(`inbox/${who.pk}`);
    await c.callQueue;
  };
  return c;
}

const log = (name: string): LogEntry[] => Object.values(JSON.parse(safeStorage.getItem(`freenet_log_${name}`) ?? "{}"));
const put = (name: string, entries: LogEntry[]) =>
  safeStorage.setItem(`freenet_log_${name}`, JSON.stringify(Object.fromEntries(entries.map((e) => [`${e.author}:${e.id}`, e]))));
const wrote = (me: string, peer: string, sender: string) =>
  safeStorage.setItem(`freenet_chat_${[me, peer].sort().join(":")}`, JSON.stringify([{ id: "m", sender, text: "hi", timestamp: 1 }]));

test("calls: only someone I have written to can ring me, never blocked or hidden", async () => {
  const [me, peer, stranger] = [await person(), await person(), await person()];
  const c = client(me);
  callsOn(true);
  assert.equal(c.canRingMe(peer.pk), false, "no conversation");
  wrote(me.pk, peer.pk, peer.pk);
  assert.equal(c.canRingMe(peer.pk), false, "writing to me is not enough");
  wrote(me.pk, peer.pk, me.pk);
  assert.equal(c.canRingMe(peer.pk), true);
  assert.equal(c.canRingMe(stranger.pk), false);
  assert.equal(c.canRingMe(me.pk), false);
  assert.equal(c.canRingMe(""), false);
  callsOn(false);
  assert.equal(c.canRingMe(peer.pk), false);
  setCalls(false, true);
  assert.equal(c.canRingMe(peer.pk), true, "libp2p alone is calls on");
  callsOn(true);

  safeStorage.setItem("radica_hidden_users", JSON.stringify([peer.pk]));
  assert.equal(c.canRingMe(peer.pk), false, "hidden on this device");
  safeStorage.removeItem("radica_hidden_users");

  const block = (owner: string, id: string) => put(`blocklist/${owner}`, [entry(owner, { type: "block", target: peer.pk, on: true }, id)]);
  block(me.pk, "mine");
  assert.equal(c.canRingMe(peer.pk), false, "blocked by me");
  put(`blocklist/${me.pk}`, []);
  block(RADICA_MAINTAINER, "curator");
  assert.equal(c.canRingMe(peer.pk), false, "hidden by the curator I trust by default");
  put(`blocklist/${RADICA_MAINTAINER}`, []);
  assert.equal(c.canRingMe(peer.pk), true);
});

test("calls: invite and answer travel sealed, and leave no chat message or notification", async () => {
  const [alice, bob] = [await person(), await person()];
  const [a, b] = [client(alice), client(bob)];
  const offer = sig({ from: alice.pk, to: bob.pk, sdp: "SECRET-OFFER-SDP c=IN IP4 203.0.113.7" });
  const chatKey = `freenet_chat_${[alice.pk, bob.pk].sort().join(":")}`;

  await a.sendCallSignal(alice.identity, bob.pk, offer);
  const [e] = log(`inbox/${bob.pk}`);
  assert.equal(e.author, alice.pk);
  assert.equal(e.id, stateSlotFor({ type: "call_signal", to: bob.pk }));
  assert.ok(!e.body.includes("SECRET-OFFER") && !e.body.includes(CALL), "the signal is not readable in the log");
  assert.deepEqual(log(`inbox/${alice.pk}`), [], "an invite is not copied to my inbox");

  await b.arrive();
  await b.arrive();
  assert.deepEqual(b.heard, [[offer, alice.pk]]);
  assert.equal(safeStorage.getItem(`freenet_notifs_${bob.pk}`), null);
  assert.equal(safeStorage.getItem(`freenet_chat_peers_${bob.pk}`), null);
  assert.equal(safeStorage.getItem(chatKey), null);

  const answer = sig({ kind: "accept", from: bob.pk, to: alice.pk, sdp: "answer-sdp" });
  await b.sendCallSignal(bob.identity, alice.pk, answer);
  await b.callQueue;
  await a.arrive();
  assert.deepEqual(a.heard, [[answer, bob.pk]]);
  assert.equal(log(`inbox/${bob.pk}`).filter((x) => x.author === bob.pk).length, 1, "copy for my other devices");

  // a second device of Bob's, starting now: his own answer is heard before the invite it answered
  const b2 = client(bob);
  await b2.arrive();
  assert.deepEqual(b2.heard.map(([s]: [CallSignal]) => s.kind), ["accept", "invite"]);

  await a.sendCallSignal(alice.identity, bob.pk, sig({ kind: "hangup", from: alice.pk, to: bob.pk, sdp: undefined }));
  assert.equal(log(`inbox/${bob.pk}`).filter((x) => x.author === alice.pk).length, 1, "the hang up replaced the invite");
});

test("calls: a sealed signal replayed under another author does not ring", async (t) => {
  const [alice, bob, mallory] = [await person(), await person(), await person()];
  const [a, b] = [client(alice), client(bob)];
  await a.sendCallSignal(alice.identity, bob.pk, sig({ from: alice.pk, to: bob.pk }));
  const [stolen] = log(`inbox/${bob.pk}`);
  // Mallory signs Alice's ciphertext (keeping her key in `enc_pub`) as her own entry
  put(`inbox/${bob.pk}`, [{ ...stolen, author: mallory.pk, sig: "mallory-sig" }]);
  await b.arrive();
  assert.equal(b.heard.length, 1, "it decrypts");
  assert.equal(b.heard[0][0].from, alice.pk);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  setBridge(["webview"]);
  callsOn(true);
  const host: HostMessage[] = [];
  const calls = createCallController({ me: bob.pk, send: () => {}, host: (m) => host.push(m), canRing: () => true, peerName: () => "", notify: () => {} });
  const [signal, author] = b.heard[0];
  calls.onSignal(signal, author, Date.now());
  assert.deepEqual(host, [], "`from` is not the author");
});

test("calls: unreadable and malformed signals are skipped, later ones still arrive", async (t) => {
  t.mock.method(console, "warn", () => {});
  const [alice, bob, carol] = [await person(), await person(), await person()];
  const { encryptDirectMessage } = await import("../src/crypto.ts");
  const body = (text: string, extra: object = {}) => ({ type: "call_signal", to: bob.pk, enc_pub: carol.pk, text, ...extra });
  put(`inbox/${bob.pk}`, [
    entry(carol.pk, body("e2e:00:00"), "garbage", 1),
    entry(carol.pk, body("e2e:00:00", { enc_pub: "zz", copies: "nonsense" }), "bad-key", 2),
    entry(carol.pk, body(await encryptDirectMessage(carol.identity.secretKey, bob.pk, "not json")), "not-json", 3),
    entry(carol.pk, body(await encryptDirectMessage(carol.identity.secretKey, bob.pk, '{"v":1}')), "not-a-signal", 4),
  ]);
  const b = client(bob);
  await b.arrive();
  assert.deepEqual(b.heard, []);
  await client(alice).sendCallSignal(alice.identity, bob.pk, sig({ from: alice.pk, to: bob.pk }));
  await b.arrive();
  assert.equal(b.heard.length, 1);
});

test("calls: device copies are dropped so a large signal still fits a log entry", async () => {
  const [alice, bob] = [await person(), await person()];
  const devices = (await Promise.all(Array.from({ length: 8 }, person))).map((p) => p.pk);
  const offer = sig({ from: alice.pk, to: bob.pk, sdp: "x".repeat(8 * 1024) });
  await client(alice, devices).sendCallSignal(alice.identity, bob.pk, offer);
  const [e] = log(`inbox/${bob.pk}`);
  const copies = Object.keys(JSON.parse(e.body).copies);
  assert.ok(Buffer.byteLength(e.body) <= 64 * 1024, `${e.body.length} bytes`);
  assert.ok(copies.length >= 1 && copies.length <= 4, `${copies.length} copies`);
  for (const k of copies) assert.ok(devices.slice(-4).includes(k), "the newest device keys are kept");
  // the same sealing serves direct messages, which keep a copy for every device
  const chat = await client(alice, devices).sealDirect(alice.identity, bob.pk, "hi");
  assert.deepEqual(Object.keys(chat.copies).sort(), [...devices].sort());
  const b = client(bob);
  await b.arrive();
  assert.deepEqual(b.heard, [[offer, alice.pk]]);
});

test("calls: a second call between the same two people rings, and its accept reaches the caller (TASK-088)", async () => {
  const [alice, bob] = [await person(), await person()];
  const [a, b] = [client(alice), client(bob)];
  for (const c of [a, b]) c.logs.grind = () => 0; // proof of work is the node's check, not this test's
  const at = (ms: number) => (a.logs.now = b.logs.now = () => ms);
  /** `write` reaches the node, whose change notification reaches `to`, which still holds what it had before. */
  const viaNode = async (to: any, name: string, write: () => Promise<unknown>) => {
    const key = `freenet_log_${name}`;
    const before = safeStorage.getItem(key);
    await write();
    const remote = safeStorage.getItem(key)!;
    if (before === null) safeStorage.removeItem(key);
    else safeStorage.setItem(key, before);
    await to.logChanged(name, { state: JSON.stringify({ entries: JSON.parse(remote) }) });
    await to.callQueue;
  };
  const heard = (c: any, from: string) => c.heard.filter(([, au]: [CallSignal, string]) => au === from).map(([s]: [CallSignal]) => `${s.kind}:${s.call[0]}`);
  for (const [n, call] of [[1, "4".repeat(32)], [2, "5".repeat(32)]] as const) {
    at(n * 100_000);
    await viaNode(b, `inbox/${bob.pk}`, () => a.sendCallSignal(alice.identity, bob.pk, sig({ call, from: alice.pk, to: bob.pk })));
    at(n * 100_000 + 1_000);
    await viaNode(a, `inbox/${alice.pk}`, () => b.sendCallSignal(bob.identity, alice.pk, sig({ call, kind: "accept", from: bob.pk, to: alice.pk, sdp: "answer" })));
    // Bob's own copy of his accept (for his other devices) is written in the background: wait, so both sides hold it
    const copied = () => log(`inbox/${bob.pk}`).some((e) => e.author === bob.pk && e.ts === n * 100_000 + 1_000);
    for (let i = 0; i < 1000 && !copied(); i++) await flush();
    assert.ok(copied());
  }
  assert.deepEqual(heard(b, alice.pk), ["invite:4", "invite:5"], "the second invite rings");
  assert.deepEqual(heard(a, bob.pk), ["accept:4", "accept:5"], "the second accept arrives");
});

// ---- callGlue: what the window cannot do ----

test("calls: the page checks frames fail-closed, reports and hides, only for the current call", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const [me, peer] = [await person(), await person()];
  const toHost: any[] = [];
  setBridge(["webview"], { call: (json: string) => toHost.push(JSON.parse(json)) });
  callsOn(true);

  let listener: (e: unknown) => void = () => {};
  const shell = {};
  (globalThis as any).window = { parent: shell, addEventListener: (_: string, f: typeof listener) => (listener = f) };
  const el = () => ({ appendChild() {}, setAttribute() {}, addEventListener() {}, remove() {}, classList: { add() {}, remove() {} }, style: {}, dataset: {} });
  (globalThis as any).document = { baseURI: "https://radica.localhost/", getElementById: (id: string) => (id.startsWith("toast-") ? el() : null), createElement: el, body: el() };

  const reports: unknown[][] = [];
  const hidden: string[] = [];
  const sent: CallSignal[] = [];
  let onSignal: (s: CallSignal, author: string, ts: number) => void = () => {};
  Object.assign(freenet, {
    canRingMe: () => true,
    isBlocked: () => false,
    sendCallSignal: async (_: unknown, __: string, s: CallSignal) => void sent.push(s),
    onCallSignal: (cb: typeof onSignal) => ((onSignal = cb), () => {}),
    reportPost: async (...args: unknown[]) => void reports.push(args),
  });
  let isHidden = false;
  initCalls({ identity: () => me.identity, peerName: () => "Bob", isHidden: () => isHidden, hideAuthor: (pk) => hidden.push(pk) });
  assert.deepEqual(toHost.splice(0), [{ v: 1, op: "reset" }]);

  const fromWindow = (msg: object, source: unknown = shell) => listener({ data: { type: "radica_call", msg: { v: 1, call: CALL, ...msg } }, source });
  const invite = (call: string) => onSignal(sig({ from: peer.pk, to: me.pk, call }), peer.pk, Date.now());
  invite(CALL);
  assert.equal(toHost.splice(0)[0].op, "open");

  fromWindow({ ev: "report", reason: "forged" }, {}); // not from the page or its shell
  fromWindow({ ev: "hide", call: "2".repeat(32) });
  fromWindow({ ev: "frame", jpeg: 5 });
  assert.deepEqual([reports, hidden, toHost], [[], [], []]);

  // the on-device filter's verdict goes back to the window; a scan that fails keeps the video blurred
  const check = async (verdict: object | null) => {
    (globalThis as any).__verdict = verdict;
    fromWindow({ ev: "frame", jpeg: btoa("a frame") });
    for (let i = 0; i < 500 && !toHost.length; i++) await new Promise((done) => setImmediate(done));
    return toHost.splice(0);
  };
  const verdict = (blocked: boolean, label?: string) => [{ v: 1, op: "verdict", call: CALL, blocked, ...(label ? { label } : {}) }];
  assert.deepEqual(await check(null), verdict(true, "Blurred: the on-device filter could not check this video"));
  assert.deepEqual(await check({ isNSFW: false, score: 0.1 }), verdict(false));
  assert.deepEqual(await check({ isNSFW: false, score: 0.5 }), verdict(true, "Blurred: sensitive content"));
  assert.deepEqual(await check({ isNSFW: true, score: 0.9 }), verdict(true, "Blurred: sensitive content"));

  fromWindow({ ev: "report", reason: "abuse" });
  assert.deepEqual(reports, [[peer.pk, `call:${CALL}`, "abuse"]], "my blocklist only: no moderators flag");

  fromWindow({ ev: "hide" });
  assert.deepEqual(hidden, [peer.pk]);
  assert.deepEqual(sent.map((s) => s.kind), ["decline"]);
  assert.deepEqual(toHost.splice(0), [{ v: 1, op: "end", call: CALL }]);

  // hidden from another device while on the line
  invite("3".repeat(32));
  toHost.length = 0;
  isHidden = true;
  t.mock.timers.tick(2000);
  assert.deepEqual(toHost, [{ v: 1, op: "end", call: "3".repeat(32) }]);
});

test("calls: the page re-reads my inbox while a call waits and while idle on screen, and fetches the peer's (TASK-088)", async (t) => {
  t.mock.method(console, "warn", () => {});
  const [me, peer] = [await person(), await person()];
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 5_000_000 });
  const toHost: any[] = [];
  setBridge(["webview"], { call: (json: string) => toHost.push(JSON.parse(json)) });
  callsOn(true);

  let listener: (e: unknown) => void = () => {};
  const shell = {};
  (globalThis as any).window = { parent: shell, addEventListener: (_: string, f: typeof listener) => (listener = f) };
  const el = () => ({ appendChild() {}, setAttribute() {}, addEventListener() {}, remove() {}, classList: { add() {}, remove() {} }, style: {}, dataset: {} });
  const doc = { hidden: false, baseURI: "https://radica.localhost/", getElementById: (id: string) => (id.startsWith("toast-") ? el() : null), createElement: el, body: el() };
  (globalThis as any).document = doc;

  const reads: string[] = [];
  let onSignal: (s: CallSignal, author: string, ts: number) => void = () => {};
  Object.assign(freenet, {
    canRingMe: () => true,
    hasHeardFrom: () => true, // TASK-113: no unheard warning here
    isBlocked: () => false,
    sendCallSignal: async () => {},
    onCallSignal: (cb: typeof onSignal) => ((onSignal = cb), () => {}),
    refreshLog: async (name: string, force?: boolean, urgent?: boolean) => void reads.push(`${name}${force ? " forced" : ""}${urgent ? " urgent" : ""}`),
  });
  let identity: any = me.identity;
  initCalls({ identity: () => identity, peerName: () => "Bob", isHidden: () => false, hideAuthor: () => {} });

  const mine = `inbox/${me.pk} forced urgent`;
  const warm = `inbox/${peer.pk} urgent`; // not forced: a GET already done or on its way is enough
  // one interval at a time: a single long tick would run every interval at its end time
  const over = (ms: number) => {
    for (let i = 0; i < ms; i += 2_000) t.mock.timers.tick(2_000);
    return reads.splice(0);
  };
  const times = (n: number) => Array(n).fill(mine);
  const fromWindow = (msg: object) => listener({ data: { type: "radica_call", msg: { v: 1, ...msg } }, source: shell });

  assert.deepEqual(over(60_000), times(6), "idle and visible: every 10 s");
  doc.hidden = true;
  assert.deepEqual(over(60_000), [], "idle and hidden: never");

  // caller, while the call window covers the page
  await startCall(peer.pk, "audio");
  const call = toHost.findLast((m) => m.op === "open").call;
  assert.deepEqual(reads.splice(0), [warm]);
  assert.deepEqual(over(10_000), times(5), "waiting for an answer: every 2 s");
  fromWindow({ ev: "offer", call, sdp: "o" });
  onSignal(sig({ call, kind: "accept", from: peer.pk, to: me.pk, sdp: "a" }), peer.pk, Date.now());
  assert.deepEqual(over(4_000), times(2), "connecting");
  fromWindow({ ev: "connected", call });
  assert.deepEqual(over(60_000), [], "connected, hidden");
  fromWindow({ ev: "hangup", call });

  // callee: ringing, then after Accept
  const call2 = "6".repeat(32);
  onSignal(sig({ call: call2, from: peer.pk, to: me.pk }), peer.pk, Date.now());
  assert.equal(toHost.at(-1).op, "open");
  assert.deepEqual(reads.splice(0), [warm]);
  assert.deepEqual(over(4_000), times(2), "ringing here");
  fromWindow({ ev: "answer", call: call2, sdp: "a" });
  assert.deepEqual(over(4_000), times(2), "after Accept");
  fromWindow({ ev: "connected", call: call2 });
  assert.deepEqual(over(10_000), []);
  fromWindow({ ev: "hangup", call: call2 });

  doc.hidden = false;
  callsOn(false);
  assert.deepEqual(over(60_000), [], "calls off");
  callsOn(true);
  identity = null;
  assert.deepEqual(over(60_000), [], "no identity");
  identity = me.identity;
  assert.equal(over(10_000).length, 1, "back on");
});

// ---- TASK-096: window video on Linux/macOS (videoInWindow caps, the per-call verdict's voice tag) ----

/** A Linux/macOS host with window video: `audioOnly` still lists libp2p (for older pages), `videoInWindow` takes it out. */
const L_WV = { ...L_CAPS, videoInWindow: ["libp2p"] };
const M_WV = { ...M_CAPS, videoInWindow: ["libp2p"] };

test("calls 096: videoInWindow caps take libp2p out of audioOnly; an older host keeps libp2p voice only", () => {
  desktop(L_WV);
  assert.deepEqual([callVideoInWindow(), callAudioOnly()], [["libp2p"], ["rust"]]);
  desktop(M_WV);
  assert.deepEqual([callVideoInWindow(), callAudioOnly()], [["libp2p"], ["rust"]]);
  desktop(L_CAPS); // a pre-096 host
  assert.deepEqual([callVideoInWindow(), callAudioOnly()], [[], ["rust", "libp2p"]]);
  desktop({ ...W_CAPS, videoInWindow: [] }); // Windows: the window carries the whole libp2p call
  assert.deepEqual([callVideoInWindow(), callAudioOnly()], [[], ["rust"]]);
  for (const videoInWindow of ["libp2p", null, 5, {}, ["bogus"], [7]]) {
    desktop({ ...L_CAPS, videoInWindow });
    assert.deepEqual([callVideoInWindow(), callAudioOnly()], [[], ["rust", "libp2p"]], JSON.stringify(videoInWindow));
  }
  desktop({ backends: ["libp2p"], videoInWindow: ["libp2p", "rust", "bogus"] });
  assert.deepEqual(callVideoInWindow(), ["rust", "libp2p"], "known names, in backend order");
  assert.deepEqual(callAudioOnly(), [], "the rust default minus what the window does");
  (globalThis as any).__radicaNative = undefined;
  assert.deepEqual([callVideoInWindow(), callAudioOnly()], [[], ["rust"]], "a browser");
});

test("calls 096: a single libp2p caller on a new Linux host opens video; its offer's voice tag makes the invite voice", (t) => {
  const run = (caps: object, tag: object) => {
    const r = rig(t);
    desktop(caps);
    setCalls(false, true);
    r.calls.start(PEER, "video");
    const call = r.callId();
    r.calls.onWindowEvent({ v: 1, ev: "offer", call, p2p: P2P_A, ...tag } as never);
    const out = { open: r.host[0] as Extract<HostMessage, { op: "open" }>, invite: r.sent[0]?.s, r, call };
    t.mock.timers.reset();
    return out;
  };
  let x = run(L_WV, {});
  assert.deepEqual([x.open.backend, x.open.media, "windowVideo" in x.open], ["libp2p", "video", false], "the page never sets windowVideo");
  assert.deepEqual([x.invite.media, "audioOnly" in x.invite, x.invite.p2p], ["video", false, P2P_A], "verdict yes: a video invite");
  x = run(L_WV, { media: "audio" });
  assert.deepEqual([x.invite.media, "audioOnly" in x.invite], ["audio", false], "verdict no: a voice invite");
  // its accept (voice, as asked) is passed on with media audio: the window drops what video it had
  x.r.ring({ call: x.call, kind: "accept", transport: "libp2p", media: "audio", sdp: undefined, p2p: P2P_B });
  assert.deepEqual(x.r.host.find((m) => m.op === "answer"), { v: 1, op: "answer", call: x.call, media: "audio", p2p: P2P_B });
  // a pre-096 host: voice from the start, as before
  x = run(L_CAPS, {});
  assert.deepEqual([x.open.media, x.invite.media], ["audio", "audio"]);
});

test("calls 096: accept downgrade on a voice-tagged leg, even when the accept says video", (t) => {
  const r = rig(t);
  desktop(L_WV);
  setCalls(false, true);
  r.calls.start(PEER, "video");
  const call = r.callId();
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, p2p: P2P_A, media: "audio" });
  r.ring({ call, kind: "accept", transport: "libp2p", media: "video", sdp: undefined, p2p: P2P_B });
  assert.deepEqual(r.host.find((m) => m.op === "answer"), { v: 1, op: "answer", call, media: "audio", p2p: P2P_B });
  r.calls.end();
  t.mock.timers.reset();

  // untagged: video taken as video, no media in the answer
  const v = rig(t);
  desktop(L_WV);
  setCalls(false, true);
  v.calls.start(PEER, "video");
  const call2 = v.callId();
  v.calls.onWindowEvent({ v: 1, ev: "offer", call: call2, p2p: P2P_A });
  v.ring({ call: call2, kind: "accept", transport: "libp2p", media: "video", sdp: undefined, p2p: P2P_B });
  assert.deepEqual(v.host.find((m) => m.op === "answer"), { v: 1, op: "answer", call: call2, p2p: P2P_B });
});

test("calls 096: a dual Linux caller: rust is voice, libp2p video by its verdict; invite media/audioOnly and the downgrade follow", (t) => {
  const run = (tag: object, accept: Partial<CallSignal>) => {
    const r = rig(t);
    desktop(L_WV);
    setCalls(true, true);
    r.calls.start(PEER, "video");
    const call = r.callId();
    r.calls.onWindowEvent(offerEv(call, "webrtc"));
    r.calls.onWindowEvent(offerEv(call, "libp2p", tag));
    r.ring(clean({ call, kind: "accept", sdp: undefined, ...accept }));
    const out = { open: r.host[0] as Extract<HostMessage, { op: "open" }>, invite: r.sent[0].s, answer: r.host.find((m) => m.op === "answer"), call };
    t.mock.timers.reset();
    return out;
  };
  let x = run({}, { transport: "libp2p", media: "video", p2p: P2P_B });
  assert.deepEqual([x.open.backend, x.open.media, x.open.also], ["rust", "video", "libp2p"]);
  assert.deepEqual([x.invite.media, x.invite.audioOnly], ["video", ["webrtc"]], "the rust leg is voice only, libp2p carries video");
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, transport: "libp2p", p2p: P2P_B }, "video kept");

  x = run({ media: "audio" }, { transport: "libp2p", media: "audio", p2p: P2P_B });
  assert.deepEqual([x.invite.media, "audioOnly" in x.invite], ["audio", false], "verdict no: every leg voice, a voice invite");
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, media: "audio", transport: "libp2p", p2p: P2P_B }, "the window was opened for video: told voice");

  x = run({}, { transport: "webrtc", media: "video", sdp: "answer-sdp" });
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, media: "audio", transport: "webrtc", sdp: "answer-sdp" }, "the rust leg chosen: voice");

  // a tagged leg is voice whatever the accept says
  x = run({ media: "audio" }, { transport: "libp2p", media: "video", p2p: P2P_B });
  assert.deepEqual(x.answer, { v: 1, op: "answer", call: x.call, media: "audio", transport: "libp2p", p2p: P2P_B });
});

test("calls 096: macOS dual caller (webview + window video): no audioOnly; a tagged libp2p offer names it", (t) => {
  for (const [tag, want] of [[{}, { media: "video" }], [{ media: "audio" }, { media: "video", audioOnly: ["libp2p"] }]] as const) {
    const r = rig(t);
    desktop(M_WV);
    setCalls(true, true);
    r.calls.start(PEER, "video");
    const call = r.callId();
    r.calls.onWindowEvent(offerEv(call, "webrtc"));
    r.calls.onWindowEvent(offerEv(call, "libp2p", tag));
    const invite = r.sent[0].s;
    assert.deepEqual(clean({ media: invite.media, audioOnly: invite.audioOnly }), want, JSON.stringify(tag));
    r.ring(clean({ call, kind: "accept", transport: "libp2p", media: "video", sdp: undefined, p2p: P2P_B }));
    const answer = r.host.find((m) => m.op === "answer") as { media?: string };
    assert.equal(answer.media, "media" in tag ? "audio" : undefined, "a tagged leg downgrades the call at the accept");
    r.calls.end();
    t.mock.timers.reset();
  }
});

test("calls 096: a callee on a new Linux host opens video; a voice-tagged answer makes the accept voice", (t) => {
  const run = (caps: object, invite: Partial<CallSignal>, answer: object) => {
    const r = rig(t);
    desktop(caps);
    setCalls(false, true);
    r.ring({ ...P2P_ONLY, ...invite });
    const open = r.host[0] as Extract<HostMessage, { op: "open" }>;
    r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: P2P_A, ...answer } as never);
    const out = { open, accept: r.sent[0]?.s };
    r.calls.end();
    t.mock.timers.reset();
    return out;
  };
  let x = run(L_WV, {}, {});
  assert.deepEqual([x.open.backend, x.open.media, x.accept.kind, x.accept.media, x.accept.p2p], ["libp2p", "video", "accept", "video", P2P_A]);
  x = run(L_WV, {}, { media: "audio" });
  assert.deepEqual([x.open.media, x.accept.media], ["video", "audio"], "the verdict was no: the accept says voice");
  x = run(L_WV, { media: "audio" }, {});
  assert.deepEqual([x.open.media, x.accept.media], ["audio", "audio"], "a voice call stays voice");
  x = run(L_WV, { audioOnly: ["libp2p"] }, {});
  assert.deepEqual([x.open.media, x.accept.media], ["audio", "audio"], "the caller's libp2p is voice only (an older Linux/macOS caller)");
  x = run(L_CAPS, {}, {});
  assert.deepEqual([x.open.media, x.accept.media], ["audio", "audio"], "a pre-096 host: voice, as before");
});

// ---- TASK-106: the call device choice (storage, capability, open.devices, the glue) ----

const CAM2 = { label: "Mock video device 2", web: "cam2" };
const MIC2 = { label: "Fake microphone 2", native: "0123456789abcdef" };
/** A desktop host whose caps have (or lack) TASK-106's `devices`. */
const devicesHost = (devices: unknown, extra: object = {}) => {
  (globalThis as any).__radicaNative = { callCapabilities: () => JSON.stringify({ v: 1, backends: ["webview"], ...(devices === undefined ? {} : { devices }) }), call: () => {}, ...extra };
};

test("calls 106: the device choice is stored parsed, read back, and an empty one removes the key", (t) => {
  t.mock.method(console, "warn", () => {});
  safeStorage.removeItem("radica_call_devices");
  assert.deepEqual(getCallDevices(), {});
  const saved = setCallDevices({ videoIn: { ...CAM2, extra: 1 }, audioIn: MIC2, screen: { label: "x" } });
  assert.deepEqual(saved, { videoIn: CAM2, audioIn: MIC2 });
  assert.deepEqual(JSON.parse(safeStorage.getItem("radica_call_devices")!), { videoIn: CAM2, audioIn: MIC2 }, "stored already clean");
  assert.deepEqual(getCallDevices(), { videoIn: CAM2, audioIn: MIC2 });
  for (const raw of ["not json", "[1,2]", "null", "5", '{"videoIn":{"label":""}}']) {
    safeStorage.setItem("radica_call_devices", raw);
    assert.deepEqual(getCallDevices(), {}, `corrupt ${raw}`);
  }
  safeStorage.setItem("radica_call_devices", JSON.stringify({ audioIn: { label: " Mic ", web: "a\nb", native: "BAD" } }));
  assert.deepEqual(getCallDevices(), { audioIn: { label: "Mic" } }, "a hand-edited value is parsed on read");
  setCallDevices({ videoIn: CAM2 });
  assert.deepEqual(setCallDevices({}), {});
  assert.equal(safeStorage.getItem("radica_call_devices"), null, "the defaults leave no key");
  setCallDevices({ videoIn: CAM2 });
  setCallDevices("junk");
  assert.equal(safeStorage.getItem("radica_call_devices"), null, "junk is the defaults too");
});

test("calls 106: every setCallDevices tells the listeners the clean choice; a throwing one does not stop the rest", (t) => {
  t.mock.method(console, "warn", () => {});
  const heard: CallDevices[] = [];
  const offA = onCallDevicesChange(() => {
    throw new Error("listener bug");
  });
  const offB = onCallDevicesChange((d) => heard.push(d));
  setCallDevices({ audioIn: { ...MIC2, junk: true } });
  setCallDevices({});
  assert.deepEqual(heard, [{ audioIn: MIC2 }, {}]);
  offB();
  offA();
  setCallDevices({ videoIn: CAM2 });
  assert.equal(heard.length, 2, "unsubscribed");
  setCallDevices({});
});

test("calls 106: hasCallDevices only with caps devices === true; SETUP_CALL is reserved", (t) => {
  const old = (globalThis as any).__radicaNative;
  t.after(() => ((globalThis as any).__radicaNative = old));
  devicesHost(true);
  assert.equal(hasCallDevices(), true);
  for (const v of [undefined, false, "true", 1, {}]) {
    devicesHost(v);
    assert.equal(hasCallDevices(), false, JSON.stringify(v));
  }
  delete (globalThis as any).__radicaNative;
  assert.equal(hasCallDevices(), false, "a browser");
  assert.equal(SETUP_CALL, "setup");
});

test("calls 106: open carries devices only when the deps give an object, parsed, on both sides", (t) => {
  // no dep (Android, older desktops through the glue): no field, byte for byte as before
  let r = rig(t);
  r.calls.start(PEER, "video");
  assert.equal("devices" in r.host[0], false);
  r.calls.end();
  t.mock.timers.reset();

  r = rig(t, { devices: () => undefined });
  r.calls.start(PEER, "video");
  assert.equal("devices" in r.host[0], false, "undefined: none");
  r.calls.end();
  t.mock.timers.reset();

  r = rig(t, { devices: () => ({}) });
  r.calls.start(PEER, "audio");
  assert.deepEqual((r.host[0] as any).devices, {}, "{} is sent: the window shows its menu with the defaults");
  r.calls.end();
  t.mock.timers.reset();

  let choice: unknown = { videoIn: { ...CAM2, node: "ws://evil" }, audioIn: MIC2, bogus: 1 };
  r = rig(t, { devices: () => choice as CallDevices });
  r.calls.start(PEER, "video");
  assert.deepEqual((r.host[0] as any).devices, { videoIn: CAM2, audioIn: MIC2 }, "parsed before it leaves");
  r.calls.end();
  t.mock.timers.reset();

  // the callee's open too, read at the time of the open
  r = rig(t, { devices: () => choice as CallDevices });
  choice = { audioOut: { label: "Speakers" } };
  r.ring();
  const open = r.host.find((m) => m.op === "open") as any;
  assert.deepEqual([open.role, open.devices], ["callee", { audioOut: { label: "Speakers" } }]);
  r.calls.end();
});

test("calls 106 glue: devices with the capability only; ev devices is saved; setup events never reach the controller", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const [me, peer] = [await person(), await person()];
  const toHost: any[] = [];
  const toasts: string[] = [];
  devicesHost(true, { call: (json: string) => toHost.push(JSON.parse(json)) });
  callsOn(true);
  safeStorage.removeItem("radica_call_devices");

  let listener: (e: unknown) => void = () => {};
  const shell = {};
  (globalThis as any).window = { parent: shell, addEventListener: (_: string, f: typeof listener) => (listener = f) };
  const el = () => ({ appendChild() {}, setAttribute() {}, addEventListener() {}, remove() {}, classList: { add() {}, remove() {} }, style: {}, dataset: {}, textContent: "" });
  const status = { appendChild: (e: { textContent: string }) => toasts.push(e.textContent) };
  (globalThis as any).document = { hidden: true, baseURI: "https://radica.localhost/", getElementById: (id: string) => (id === "toast-status" ? status : id.startsWith("toast-") ? el() : null), createElement: el, body: el() };
  const sent: CallSignal[] = [];
  let onSignal: (s: CallSignal, author: string, ts: number) => void = () => {};
  Object.assign(freenet, {
    canRingMe: () => true,
    hasHeardFrom: () => true, // TASK-113: no unheard warning here
    isBlocked: () => false,
    sendCallSignal: async (_: unknown, __: string, s: CallSignal) => void sent.push(s),
    onCallSignal: (cb: typeof onSignal) => ((onSignal = cb), () => {}),
    refreshLog: async () => {},
  });
  initCalls({ identity: () => me.identity, peerName: () => "Bob", isHidden: () => false, hideAuthor: () => {} });
  toHost.length = 0;
  const fromWindow = (msg: object, source: unknown = shell) => listener({ data: { type: "radica_call", msg: { v: 1, ...msg } }, source });
  const heard: CallDevices[] = [];
  const off = onCallDevicesChange((d) => heard.push(d));
  t.after(off);

  // Settings' Choose…: the setup window with the current choice
  setCallDevices({ videoIn: CAM2 });
  heard.length = 0;
  assert.equal(openDeviceSetup(), true);
  assert.deepEqual(toHost.splice(0), [{ v: 1, op: "setup", devices: { videoIn: CAM2 } }]);

  // its Save: the page keeps the choice (parsed), listeners told; nothing goes to the host or the controller
  fromWindow({ ev: "devices", call: SETUP_CALL, devices: { audioIn: MIC2, videoIn: { label: "" }, extra: 1 } });
  assert.deepEqual([getCallDevices(), heard, toHost], [{ audioIn: MIC2 }, [{ audioIn: MIC2 }], []]);
  fromWindow({ ev: "devices", call: SETUP_CALL, devices: { videoIn: CAM2 } }, {}); // not from the page or its shell
  assert.deepEqual(getCallDevices(), { audioIn: MIC2 });
  fromWindow({ ev: "closed", call: SETUP_CALL });
  fromWindow({ ev: "hangup", call: SETUP_CALL });
  fromWindow({ ev: "error", call: SETUP_CALL, code: "busy" });
  assert.deepEqual([toHost, sent], [[], []], "setup events are not a call's");
  assert.deepEqual(toasts.splice(0), ["Hang up first: during a call, choose devices in the call window's Devices menu."]);

  // a call: its open carries the saved choice
  await startCall(peer.pk, "video");
  const open = toHost.splice(0).find((m) => m.op === "open");
  assert.deepEqual(open.devices, { audioIn: MIC2 });
  const call = open.call;

  // during the call: Choose… is refused with a toast and nothing sent; setup events still do not touch the call
  assert.equal(openDeviceSetup(), false);
  assert.deepEqual([toHost, toasts.splice(0).length], [[], 1]);
  fromWindow({ ev: "hangup", call: SETUP_CALL });
  fromWindow({ ev: "error", call: SETUP_CALL, code: "failed" });
  assert.deepEqual(toHost, [], "the current call goes on");

  // the call window's Devices menu: saved, the call goes on
  fromWindow({ ev: "devices", call, devices: { videoIn: CAM2 } });
  assert.deepEqual([getCallDevices(), heard.at(-1), toHost], [{ videoIn: CAM2 }, { videoIn: CAM2 }, []]);
  fromWindow({ ev: "hangup", call });
  assert.equal(openDeviceSetup(), true, "after the call: allowed again");
  toHost.length = 0;

  // a host without the capability: no devices in open, no setup
  devicesHost(undefined, { call: (json: string) => toHost.push(JSON.parse(json)) });
  assert.equal(openDeviceSetup(), false);
  assert.deepEqual([toHost, toasts], [[], []], "nothing sent, no toast");
  await startCall(peer.pk, "audio");
  const plain = toHost.find((m) => m.op === "open");
  assert.equal("devices" in plain, false);
  fromWindow({ ev: "hangup", call: plain.call });
  setCallDevices({});
});

// ---- TASK-113: a call to someone who never wrote back says why it cannot ring ----

test("calls 113: hasMessageFrom is one message with sender === who", () => {
  assert.equal(hasMessageFrom([], PEER), false, "empty room");
  assert.equal(hasMessageFrom([{ sender: ME }, { sender: OTHER }, {}], PEER), false, "other senders only");
  assert.equal(hasMessageFrom([{ sender: ME }, { sender: PEER }], PEER), true, "the peer wrote");
  assert.equal(hasMessageFrom([{ sender: PEER }], ""), false, "empty who");
  assert.equal(hasMessageFrom([{}, { sender: undefined }], ""), false, "empty who never matches a missing sender");
  assert.equal(hasMessageFrom([null as any, { sender: PEER }], PEER), true, "a broken entry in the copy is skipped");
  assert.equal(hasMessageFrom([{ sender: PEER.toUpperCase() }], PEER), false, "exact key only");
});

test("calls 113: unheardCallText wording", () => {
  assert.equal(unheardCallText("Bob"), "Bob hasn't written to you yet, so the call can't ring. Ask them to reply first.");
  assert.equal(unheardCallText("Carol (testnet)"), "Carol (testnet) hasn't written to you yet, so the call can't ring. Ask them to reply first.");
});

test("calls 113: an unheard caller's ring timeout says why, long; the signal is still hangup:timeout", (t) => {
  const asked: string[] = [];
  let heard = false;
  const r = rig(t, { heardFrom: (p) => (asked.push(p), heard) });
  r.calls.start(PEER, "audio");
  assert.deepEqual(asked, [PEER], "asked once, at start, about the peer");
  r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
  heard = true; // a reply arriving mid-ring: their side already dropped the invite
  t.mock.timers.tick(RING_TIMEOUT_MS - 1);
  assert.deepEqual([r.ops(), r.notes], [["open"], []]);
  t.mock.timers.tick(1);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual(r.notes, [unheardCallText("Bob")]);
  assert.deepEqual(r.longNotes, [unheardCallText("Bob")], "shown long");
  assert.deepEqual(asked, [PEER], "not asked again at the timeout");
});

test("calls 113: a heard caller, or no heardFrom dep, still gets 'No answer from Bob', not long", (t) => {
  for (const o of [{ heardFrom: () => true }, {}]) {
    t.mock.timers.reset();
    const r = rig(t, o);
    r.calls.start(PEER, "audio");
    r.calls.onWindowEvent({ v: 1, ev: "offer", call: r.callId(), sdp: "o" });
    t.mock.timers.tick(RING_TIMEOUT_MS);
    assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
    assert.deepEqual([r.notes, r.longNotes], [["No answer from Bob"], []]);
  }
});

test("calls 113: unheard, but the callee said setup (it did ring): the plain timeout text", (t) => {
  const r = rig(t, { heardFrom: () => false });
  desktop(W_CAPS);
  setCalls(true, true);
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent(offerEv(call, "webrtc"));
  r.calls.onWindowEvent(offerEv(call, "libp2p"));
  r.ring(clean({ call, kind: "setup", transport: "libp2p", sdp: undefined }));
  t.mock.timers.tick(SETUP_TIMEOUT_MS);
  assert.deepEqual(r.kinds(), ["invite", "hangup:timeout"]);
  assert.deepEqual([r.notes, r.longNotes], [["No answer from Bob"], []]);
});

test("calls 113: unheard caller whose call was accepted but never connects: 'The call failed'", (t) => {
  const r = rig(t, { heardFrom: () => false });
  r.calls.start(PEER, "audio");
  const call = r.callId();
  r.calls.onWindowEvent({ v: 1, ev: "offer", call, sdp: "o" });
  r.ring({ call, kind: "accept", sdp: "a" });
  t.mock.timers.tick(CONNECT_TIMEOUT_MS);
  assert.deepEqual([r.notes, r.longNotes], [["The call failed"], []]);
});

test("calls 113: the callee side is unchanged: a missed call, and canRing false still drops silently", (t) => {
  const r = rig(t, { heardFrom: () => false });
  r.ring();
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual(r.sent, []);
  assert.deepEqual(r.ops(), ["open", "end"]);
  assert.deepEqual([r.notes, r.longNotes], [["Missed call from Bob"], []]);

  t.mock.timers.reset();
  const r2 = rig(t, { canRing: () => false, heardFrom: () => false });
  r2.ring();
  t.mock.timers.tick(RING_TIMEOUT_MS);
  assert.deepEqual([r2.sent, r2.host, r2.notes], [[], [], []], "no window, no reply, no note");
});

test("calls 113: hasHeardFrom reads my copy of the DM for a message from the peer", async (t) => {
  const doc = (globalThis as any).document; // an earlier glue test's stub has no addEventListener for the real client
  delete (globalThis as any).document;
  t.after(() => void ((globalThis as any).document = doc));
  const [me, peer, stranger] = [await person(), await person(), await person()];
  const c = client(me);
  callsOn(true);
  assert.equal(c.hasHeardFrom(peer.pk), false, "no conversation");
  wrote(me.pk, peer.pk, me.pk);
  assert.equal(c.hasHeardFrom(peer.pk), false, "only I wrote");
  assert.equal(c.canRingMe(peer.pk), true, "they may ring me, but I have not heard from them");
  wrote(me.pk, peer.pk, peer.pk);
  assert.equal(c.hasHeardFrom(peer.pk), true);
  assert.equal(c.canRingMe(peer.pk), false, "the two rules ask about different senders");
  assert.equal(c.hasHeardFrom(stranger.pk), false);
  assert.equal(c.hasHeardFrom(me.pk), false, "not for me");
  assert.equal(c.hasHeardFrom(""), false, "not for an empty peer");
  callsOn(false);
  assert.equal(c.hasHeardFrom(peer.pk), true, "independent of my call switches");
  callsOn(true);
  safeStorage.setItem(`freenet_chat_${[me.pk, peer.pk].sort().join(":")}`, JSON.stringify({ sender: peer.pk }));
  assert.equal(c.hasHeardFrom(peer.pk), false, "not an array: no message");
  const signedOut = new FreenetClient() as any;
  assert.equal(signedOut.hasHeardFrom(peer.pk), false, "signed out");
});

/** A DOM just big enough for `dialogs.ts` (the confirm) and `showToast`: elements keep children, attributes, text and
 *  click listeners; `#toast-status` keeps the toasts and whether they went out. */
function dialogDom() {
  type El = { children: El[]; attrs: Record<string, string>; className: string; textContent: string; listeners: Record<string, ((e: unknown) => void)[]>; out: boolean; [k: string]: any };
  const make = (): El => {
    const e: El = {
      children: [], attrs: {}, className: "", textContent: "", listeners: {}, out: false, style: {}, dataset: {},
      appendChild: (c: El) => void e.children.push(c),
      setAttribute: (k: string, v: string) => void (e.attrs[k] = v),
      addEventListener: (k: string, f: (ev: unknown) => void) => void (e.listeners[k] ??= []).push(f),
      remove: () => void (body.children = body.children.filter((x) => x !== e)),
      focus() {}, select() {},
      classList: { add: (c: string) => void (c === "toast-out" && (e.out = true)), remove() {} },
    };
    return e;
  };
  const body = make();
  const toasts: El[] = [];
  const status = { appendChild: (e: El) => void toasts.push(e) };
  const find = (e: El, ok: (x: El) => boolean): El | undefined => (ok(e) ? e : e.children.map((c) => find(c, ok)).find(Boolean));
  /** The dialog on screen: its message and buttons; `ok()` / `cancel()` click them. */
  const dialog = () => {
    const d = body.children.at(-1);
    if (!d) return null;
    const btn = (attr: string) => find(d, (x) => attr in x.attrs)!;
    const click = (b: El) => b.listeners.click.forEach((f) => f({}));
    return {
      message: find(d, (x) => x.className === "app-dialog-message")!.textContent,
      okLabel: btn("data-dialog-ok").textContent,
      cancelLabel: btn("data-dialog-cancel").textContent,
      ok: () => click(btn("data-dialog-ok")),
      cancel: () => click(btn("data-dialog-cancel")),
    };
  };
  const doc = {
    hidden: true, baseURI: "https://radica.localhost/", activeElement: null, body, createElement: make,
    getElementById: (id: string) => (id === "toast-status" ? status : id.startsWith("toast-") ? make() : null),
  };
  return { doc, dialog, toasts };
}


test("calls 113 glue: startCall warns before calling someone who never wrote; Cancel starts and enables nothing", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const [me, peer] = [await person(), await person()];
  const toHost: any[] = [];
  setBridge(["webview"], { call: (json: string) => toHost.push(JSON.parse(json)) });
  callsOn(false);

  const listener: { f: (e: unknown) => void } = { f: () => {} };
  const shell = {};
  (globalThis as any).window = { parent: shell, addEventListener: (_: string, f: (e: unknown) => void) => (listener.f = f) };
  const dom = dialogDom();
  (globalThis as any).document = dom.doc;
  const sent: CallSignal[] = [];
  let heard = false;
  const asked: string[] = [];
  Object.assign(freenet, {
    canRingMe: () => true,
    hasHeardFrom: (p: string) => (asked.push(p), heard),
    isBlocked: () => false,
    sendCallSignal: async (_: unknown, __: string, s: CallSignal) => void sent.push(s),
    onCallSignal: () => () => {},
    refreshLog: async () => {},
  });
  let identity: any = me.identity;
  initCalls({ identity: () => identity, peerName: (p) => (p === peer.pk ? "Carol (testnet)" : "?"), isHidden: () => false, hideAuthor: () => {} });
  toHost.length = 0;
  const opens = () => toHost.filter((m) => m.op === "open");

  // unheard, calls off: the warning first, Cancel -> no enable prompt, no setting, no window
  let p = startCall(peer.pk, "audio");
  await flush();
  const warn = dom.dialog()!;
  assert.deepEqual([warn.message, warn.okLabel, warn.cancelLabel], [unheardCallText("Carol (testnet)"), "Call anyway", "Cancel"]);
  assert.deepEqual(asked, [peer.pk]);
  warn.cancel();
  await p;
  await flush();
  assert.equal(dom.dialog(), null, "no second dialog");
  assert.equal(getCallsEnabled(), false, "Cancel turns nothing on");
  assert.deepEqual([opens(), sent], [[], []], "nothing started");

  // unheard, calls on: Cancel starts nothing
  callsOn(true);
  p = startCall(peer.pk, "video");
  await flush();
  dom.dialog()!.cancel();
  await p;
  assert.deepEqual([opens(), sent], [[], []]);

  // Call anyway with calls off: then the enable prompt; its OK turns calls on and the call opens
  callsOn(false);
  p = startCall(peer.pk, "audio");
  await flush();
  dom.dialog()!.ok();
  await flush();
  const enable = dom.dialog()!;
  assert.notEqual(enable.message, unheardCallText("Carol (testnet)"), "the enable-calls prompt follows");
  enable.ok();
  await p;
  assert.equal(getCallsEnabled(), true);
  assert.equal(opens().length, 1, "the call window opens");
  const call = opens()[0].call;
  assert.equal(opens()[0].peer.key, peer.pk);

  // its ring timeout: the reason as a 10 s toast, the hangup:timeout signal
  listener.f({ data: { type: "radica_call", msg: { v: 1, ev: "offer", call, sdp: "o" } }, source: shell });
  await flush();
  t.mock.timers.tick(RING_TIMEOUT_MS);
  await flush();
  assert.deepEqual(sent.map((s) => `${s.kind}${s.reason ? `:${s.reason}` : ""}`), ["invite", "hangup:timeout"]);
  const toast = dom.toasts.find((x) => x.textContent === unheardCallText("Carol (testnet)"));
  assert.ok(toast, "the reason is toasted");
  t.mock.timers.tick(9_999);
  assert.equal(toast.out, false, "still there at 9.999 s");
  t.mock.timers.tick(1);
  assert.equal(toast.out, true, "gone at 10 s");

  // heard: no warning, the call opens at once
  heard = true;
  toHost.length = 0;
  sent.length = 0;
  await startCall(peer.pk, "audio");
  assert.equal(dom.dialog(), null);
  assert.equal(opens().length, 1);
  listener.f({ data: { type: "radica_call", msg: { v: 1, ev: "hangup", call: opens()[0].call } }, source: shell });

  // signed out: no warning (the enable prompt alone, with calls off)
  heard = false;
  identity = null;
  asked.length = 0;
  callsOn(false);
  p = startCall(peer.pk, "audio");
  await flush();
  const only = dom.dialog()!;
  assert.notEqual(only.message, unheardCallText("Carol (testnet)"));
  assert.deepEqual(asked, [], "not asked without me");
  only.cancel();
  await p;
  assert.equal(getCallsEnabled(), false);
  callsOn(true);
});
