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
  canUseRtcNode,
  createCallController,
  getLocalNodeUrl,
  getRtcNodeMode,
  isValidLocalNodeUrl,
  setLocalNodeUrl,
  setRtcNodeMode,
  syncHostConfig,
  getCallBackend,
  getCallsEnabled,
  inboxPollMs,
  localBackend,
  offerTransport,
  parseCallSignal,
  pendingCallEntries,
  readCallEvent,
  setCallBackend,
  setCallsEnabled,
  type CallSignal,
  type HostMessage,
} from "../src/calls.ts";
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
const { initCalls, startCall } = await import("../src/callGlue.ts");

const ME = "a".repeat(64);
const PEER = "b".repeat(64);
const OTHER = "c".repeat(64);
const CALL = "1".repeat(32);

const setBridge = (backends: unknown, extra: object = {}) => {
  (globalThis as any).__radicaNative = { callCapabilities: () => JSON.stringify({ v: 1, backends }), call: () => {}, ...extra };
};

const sig = (o: Partial<CallSignal> = {}): CallSignal => ({
  v: 1, call: CALL, kind: "invite", from: PEER, to: ME, media: "video", transport: "webrtc", sdp: "offer-sdp", ...o,
});

function rig(t: TestContext, o: { canRing?: (p: string) => boolean; send?: () => unknown } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setBridge(["webview"]);
  setCallsEnabled(true);
  setCallBackend("auto");
  const sent: { peer: string; s: CallSignal }[] = [];
  const host: HostMessage[] = [];
  const notes: string[] = [];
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
    notify: (x) => notes.push(x),
    now: () => clock.now,
  });
  const callId = () => (host.find((m) => m.op === "open") as { call: string }).call;
  const ring = (s: Partial<CallSignal> = {}, age = 0) => calls.onSignal(sig(s), s.from ?? PEER, clock.now - age);
  return { calls, sent, host, notes, clock, callId, ring, ops: () => host.map((m) => m.op), kinds: () => sent.map((x) => `${x.s.kind}${x.s.reason ? `:${x.s.reason}` : ""}`) };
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

test("calls: off by default, an unknown stored backend reads as auto", () => {
  assert.equal(getCallsEnabled(), false);
  assert.equal(getCallBackend(), "auto");
  safeStorage.setItem("radica_call_backend", "carrier-pigeon");
  assert.equal(getCallBackend(), "auto");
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
  assert.equal(offerTransport("libp2p"), "libp2p");
  for (const s of ["auto", "webview", "rust"] as const) assert.equal(offerTransport(s), "webrtc");
  const all = ["webview", "rust", "libp2p"] as const;
  assert.equal(localBackend("auto", "webrtc", all), "webview");
  assert.equal(localBackend("auto", "webrtc", ["rust"]), "rust");
  assert.equal(localBackend("rust", "webrtc", all), "rust");
  assert.equal(localBackend("rust", "webrtc", ["webview"]), null);
  assert.equal(localBackend("webview", "webrtc", ["rust"]), null);
  assert.equal(localBackend("libp2p", "webrtc", all), "webview"); // a webrtc invite is answered as `auto` would
  assert.equal(localBackend("libp2p", "libp2p", all), "libp2p");
  assert.equal(localBackend("libp2p", "libp2p", ["webview"]), null);
  assert.equal(localBackend("auto", "libp2p", all), null); // ringing never makes a callee download the sidecar
  assert.equal(localBackend("auto", "webrtc", []), null);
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
  setCallsEnabled(false);
  assert.equal(r.calls.start(PEER, "audio"), false);
  setCallsEnabled(true);
  setCallBackend("rust");
  assert.equal(r.calls.start(PEER, "audio"), false);
  setCallBackend("auto");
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
  setCallsEnabled(false);
  r.ring({ call: "2".repeat(32) });
  setCallsEnabled(true);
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

test("calls: a libp2p invite is unsupported without both the setting and the capability", (t) => {
  const r = rig(t);
  setCallBackend("libp2p"); // chosen, but this app has no libp2p
  r.ring(libp2pInvite);
  setBridge(["webview", "libp2p"]);
  setCallBackend("rust"); // the app has it, not chosen: a ring never downloads rtc-node
  r.ring({ ...libp2pInvite, call: "2".repeat(32) });
  assert.deepEqual(r.kinds(), ["decline:unsupported", "decline:unsupported"]);
  assert.deepEqual(r.host, []);
});

test("calls: the caller hears why a call is unsupported", (t) => {
  const r = rig(t);
  setCallBackend("libp2p");
  assert.equal(r.calls.start(PEER, "video"), false);
  assert.deepEqual(r.notes.splice(0), ["This app cannot make calls with the selected backend"]);
  assert.deepEqual([r.host, r.sent], [[], []]);
  setCallBackend("auto");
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
  setCallBackend("libp2p");
  r.ring(libp2pInvite);
  assert.deepEqual(r.host[0], { v: 1, op: "open", call: CALL, role: "callee", media: "video", backend: "libp2p", peer: { key: PEER, name: "Bob" }, p2p: P2P });
  r.calls.onWindowEvent({ v: 1, ev: "answer", call: CALL, p2p: { peerId: "mine", hint: "" } });
  assert.deepEqual(r.sent.map((x) => [x.s.kind, x.s.transport, x.s.p2p?.peerId]), [["accept", "libp2p", "mine"]]);
});

test("calls: a libp2p caller waits for the download, then rings from the invite", (t) => {
  const r = rig(t);
  setBridge(["libp2p"]);
  setCallBackend("libp2p");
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
  setCallBackend("libp2p");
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
  setCallBackend("libp2p");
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
  setCallsEnabled(false);
  setCallBackend("auto");
  const sent = desktop({ backends: ["webview", "libp2p"], rtcNode: true });
  const config = (calls: boolean, backend: string, node: string, localUrl: string) => ({ v: 1, op: "config", calls, backend, node, localUrl });
  setCallsEnabled(true);
  assert.deepEqual(sent.splice(0), [config(true, "auto", "builtin", DEFAULT_LOCAL_NODE_URL)]);
  setCallBackend("libp2p");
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
    setCallsEnabled(false);
    setCallBackend("auto");
    setRtcNodeMode("builtin");
    setLocalNodeUrl(DEFAULT_LOCAL_NODE_URL);
    syncHostConfig();
  });
  assert.deepEqual(sent, [], "no bridge.rtc: nothing sent anywhere");
  (globalThis as any).__radicaNative = { call: () => {}, callCapabilities: () => "", rtc: () => { throw new Error("host gone"); } };
  assert.doesNotThrow(() => setCallsEnabled(false), "a throwing bridge does not break the setting");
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
  setCallsEnabled(true);
  assert.equal(c.canRingMe(peer.pk), false, "no conversation");
  wrote(me.pk, peer.pk, peer.pk);
  assert.equal(c.canRingMe(peer.pk), false, "writing to me is not enough");
  wrote(me.pk, peer.pk, me.pk);
  assert.equal(c.canRingMe(peer.pk), true);
  assert.equal(c.canRingMe(stranger.pk), false);
  assert.equal(c.canRingMe(me.pk), false);
  assert.equal(c.canRingMe(""), false);
  setCallsEnabled(false);
  assert.equal(c.canRingMe(peer.pk), false);
  setCallsEnabled(true);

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
  setCallsEnabled(true);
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
  setCallsEnabled(true);
  setCallBackend("auto");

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
  setCallsEnabled(true);
  setCallBackend("auto");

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
  setCallsEnabled(false);
  assert.deepEqual(over(60_000), [], "calls off");
  setCallsEnabled(true);
  identity = null;
  assert.deepEqual(over(60_000), [], "no identity");
  identity = me.identity;
  assert.equal(over(10_000).length, 1, "back on");
});
