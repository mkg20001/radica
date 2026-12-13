// Run with: npm test
// TASK-096 test-2: window video (callWindowVideo.ts). On Linux and macOS a libp2p video call keeps its audio in the
// host's native engine and its video in the call window, on the window's own rtc-node session. The controller detects,
// prepares (no device), posts the per-call video verdict once, and opens the camera only at the caller's answer or after
// the callee's Accept. The media factory and the detection are fakes driven by hand: no window, device or rtc-node.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { VERDICT_TIMEOUT_MS, createWindowVideo, windowVideoLeg, type WindowVideoDeps, type WindowVideoUnavailable } from "../src/callWindowVideo.ts";
import type { CallNodeAccess, CallVideoError } from "../src/callLibp2p.ts";
import type { CallMediaDeps } from "../src/callMedia.ts";
import type { CallDescription, CallMediaKind, WindowOpen } from "../src/calls.ts";

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((done) => setImmediate(done));
};
const CALL = "1".repeat(32);
const PEER = { key: "b".repeat(64), name: "Bob" };
const NODE = "ws://127.0.0.1:41234/v3";
const P2P_B = { peerId: "12D3KooWbob", hint: "hb" };
const ME = { p2p: { peerId: "12D3KooWme", hint: "hm" } };

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};

/** The host's window-video `open`s (`call.rs` fills `hostMedia`, `windowVideo` and the window's node fields). */
const single = (o: Partial<WindowOpen> = {}): WindowOpen => ({
  v: 1, op: "open", call: CALL, role: "caller", media: "video", backend: "libp2p", peer: PEER, hostMedia: true, windowVideo: true, node: NODE, nodeToken: "wt", ...o,
});
const dual = (also: WindowOpen["also"] = { backend: "libp2p", hostMedia: true, windowVideo: true, node: NODE, nodeToken: "wt" }, o: Partial<WindowOpen> = {}): WindowOpen => ({
  v: 1, op: "open", call: CALL, role: "caller", media: "video", backend: "rust", peer: PEER, hostMedia: true, also, ...o,
});
const callee = (o: Partial<WindowOpen> = {}): WindowOpen => single({ role: "callee", p2p: P2P_B, ...o });
const enabling = (o: Partial<WindowOpen> = {}): WindowOpen => callee({ enable: "libp2p", node: undefined, nodeToken: undefined, ...o });

test("window video: windowVideoLeg per open shape", () => {
  assert.deepEqual(windowVideoLeg(single()), { role: "caller", access: { url: NODE, token: "wt" } });
  assert.deepEqual(windowVideoLeg(single({ nodeToken: undefined, nodeLocal: true })), { role: "caller", access: { url: NODE, local: true } }, "a local node");
  assert.deepEqual(windowVideoLeg(single({ node: undefined, nodeToken: undefined })), { role: "caller", access: null }, "the node follows in op: node");
  assert.deepEqual(windowVideoLeg(dual()), { role: "caller", access: { url: NODE, token: "wt" } }, "a dual caller's libp2p leg is `also`");
  assert.deepEqual(windowVideoLeg(dual({ backend: "libp2p", hostMedia: true, windowVideo: true })), { role: "caller", access: null });
  assert.deepEqual(windowVideoLeg(callee()), { role: "callee", access: { url: NODE, token: "wt" } });
  assert.deepEqual(windowVideoLeg(enabling()), { role: "enable", access: null });

  // not window video
  assert.equal(windowVideoLeg(single({ media: "audio" })), null, "a voice call");
  assert.equal(windowVideoLeg(single({ windowVideo: undefined })), null, "Windows: the window carries the whole libp2p call");
  assert.equal(windowVideoLeg(single({ hostMedia: undefined })), null);
  assert.equal(windowVideoLeg(single({ backend: "rust" })), null, "the WebRTC rust engine");
  assert.equal(windowVideoLeg(single({ backend: "webview", hostMedia: undefined })), null);
  assert.equal(windowVideoLeg(dual({ backend: "libp2p", hostMedia: true })), null, "dual: `also` without windowVideo");
  assert.equal(windowVideoLeg(dual({ backend: "libp2p", node: NODE }, { windowVideo: true })), null, "dual: the top-level flag is not the libp2p leg's");
  assert.equal(windowVideoLeg(dual(undefined, { media: "audio" })), null);
});

/** A fake video-only libp2p media: `prepare`/`accept`/`answer` settle when the test says. */
function fakeMedia(access: CallNodeAccess, deps: CallMediaDeps & { onVideoError(r: CallVideoError): void }, log: string[]) {
  const prepared = deferred<CallDescription>();
  const accepted = deferred<void>();
  const answered = deferred<CallDescription>();
  // TASK-103: `close()` returns a promise that settles when the test says (the session's socket closed)
  const closing = deferred<void>();
  closing.promise.catch(() => {}); // a failed close nobody awaits is no unhandled rejection
  const m = {
    access, deps, closed: 0, toggles: [] as boolean[], devices: [] as unknown[], accepts: [] as unknown[], answers: [] as unknown[],
    stream: { id: "camera" } as unknown as MediaStream,
    playing: false,
    prepared, accepted, answered, closing,
    prepare(media: CallMediaKind) {
      log.push(`prepare(${media})`);
      return prepared.promise;
    },
    accept(a: unknown) {
      log.push("accept");
      m.accepts.push(a);
      m.playing = true;
      return accepted.promise;
    },
    answer(media: CallMediaKind, offer: unknown) {
      log.push(`answer(${media})`);
      m.answers.push([media, offer]);
      m.playing = true;
      return answered.promise;
    },
    async offer(): Promise<CallDescription> {
      throw new Error("window video never offers");
    },
    setMuted() {
      throw new Error("window video has no microphone");
    },
    setCameraOff(on: boolean) {
      m.toggles.push(on);
    },
    setDevices(d: unknown) {
      log.push("setDevices");
      m.devices.push(d);
      return Promise.resolve();
    },
    get localStream() {
      return m.playing ? m.stream : null;
    },
    audioOnly: false,
    videoStats: () => ({ sent: 7, decoded: 40, keyRequests: 1 }),
    close() {
      log.push("close");
      m.closed++;
      return closing.promise;
    },
  };
  return m;
}
type Fake = ReturnType<typeof fakeMedia>;

function rig(t: TestContext, open: WindowOpen) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const log: string[] = [];
  const made: Fake[] = [];
  const posted: Record<string, unknown>[] = [];
  const unavailable: WindowVideoUnavailable[] = [];
  const remotes: unknown[] = [];
  const locals: unknown[] = [];
  const fallbacks: string[] = [];
  const detects: ReturnType<typeof deferred<boolean>>[] = [];
  const deps: WindowVideoDeps = {
    media(access, d) {
      const m = fakeMedia(access, d, log);
      made.push(m);
      return m as never;
    },
    detect() {
      log.push("detect");
      const d = deferred<boolean>();
      detects.push(d);
      return d.promise;
    },
    post: (m) => posted.push(m),
    onRemoteStream: (s) => remotes.push(s),
    onLocalStream: (s) => locals.push(s),
    onUnavailable: (r) => unavailable.push(r),
    onDeviceFallback: (k) => fallbacks.push(k),
  };
  const wv = createWindowVideo(open, deps);
  const m = () => made.at(-1)!;
  /** Detection says yes and the session registers: the verdict is yes. */
  const yes = async () => {
    detects.at(-1)!.resolve(true);
    await settle();
    m().prepared.resolve(ME);
    await settle();
  };
  return { wv, log, made, posted, unavailable, remotes, locals, fallbacks, detects, m, yes };
}

test("window video: a single caller detects and prepares at once, posts yes, opens the camera only at the answer", async (t) => {
  const r = rig(t, single());
  assert.deepEqual(r.log, ["detect"], "begins at open");
  assert.equal(r.made.length, 0, "no media before detection says yes");
  r.detects[0].resolve(true);
  await settle();
  assert.deepEqual(r.log, ["detect", "prepare(video)"]);
  assert.deepEqual(r.m().access, { url: NODE, token: "wt" }, "the window's own node access");
  assert.deepEqual([r.posted, r.wv.verdict], [[], null], "no verdict before the session is registered");
  r.m().prepared.resolve(ME);
  await settle();
  assert.deepEqual([r.posted, r.wv.verdict], [[{ ev: "video", ok: true }], true]);
  assert.deepEqual([r.m().accepts, r.m().answers, r.locals], [[], [], []], "no camera while ringing");

  const answer = { p2p: P2P_B };
  r.wv.answer("libp2p", answer);
  r.wv.answer("libp2p", { p2p: { peerId: "other", hint: "" } }); // a second answer is ignored
  assert.deepEqual(r.m().accepts, [answer]);
  r.m().accepted.resolve();
  await settle();
  assert.deepEqual(r.locals, [r.m().stream], "our camera, once it plays");
  assert.deepEqual(r.wv.stats(), { sent: 7, decoded: 40, keyRequests: 1 });
  assert.equal(r.wv.localStream, r.m().stream);
  assert.deepEqual(r.unavailable, []);
  r.wv.close();
  assert.deepEqual([r.m().closed, r.wv.stats(), r.wv.localStream], [1, null, null], "close releases camera and session");
  assert.equal(r.posted.length, 1, "exactly one verdict");
});

test("window video: an answer before the verdict waits for it", async (t) => {
  const r = rig(t, single());
  r.wv.answer("libp2p", { p2p: P2P_B });
  r.detects[0].resolve(true);
  await settle();
  assert.deepEqual(r.m().accepts, [], "verdict first");
  r.m().prepared.resolve(ME);
  await settle();
  assert.deepEqual([r.posted, r.m().accepts], [[{ ev: "video", ok: true }], [{ p2p: P2P_B }]]);
  r.wv.close();
});

test("window video: answered as voice or on WebRTC closes window video; drop libp2p closes, drop webrtc does not", async (t) => {
  for (const [transport, answer] of [["libp2p", { p2p: P2P_B, media: "audio" }], ["webrtc", { sdp: "a" }]] as const) {
    const r = rig(t, dual());
    await r.yes();
    r.wv.answer(transport, answer);
    assert.deepEqual([r.m().closed, r.m().accepts, r.locals], [1, [], []], transport);
    assert.equal(r.wv.stats(), null);
    t.mock.timers.reset();
  }

  let r = rig(t, dual());
  await r.yes();
  r.wv.drop("webrtc");
  assert.equal(r.m().closed, 0, "the other leg's drop");
  r.wv.drop("libp2p");
  assert.equal(r.m().closed, 1);
  r.wv.answer("libp2p", { p2p: P2P_B });
  assert.deepEqual(r.m().accepts, [], "closed: nothing opens later");
  t.mock.timers.reset();

  // dropped before the verdict: the host forgets the hold, so no verdict is ever posted
  r = rig(t, dual());
  r.wv.drop("libp2p");
  r.detects[0].resolve(true);
  await settle();
  t.mock.timers.tick(VERDICT_TIMEOUT_MS);
  assert.deepEqual([r.made.length, r.posted], [0, []]);
  t.mock.timers.reset();

  // a WebRTC answer before the verdict: no verdict after it either
  r = rig(t, dual());
  r.detects[0].resolve(true);
  await settle();
  r.wv.answer("webrtc", { sdp: "a" });
  r.m().prepared.resolve(ME);
  await settle();
  t.mock.timers.tick(VERDICT_TIMEOUT_MS);
  assert.deepEqual([r.posted, r.m().closed, r.m().accepts], [[], 1, []]);
});

test("window video: a caller without node access starts at op node, once", async (t) => {
  const r = rig(t, dual({ backend: "libp2p", hostMedia: true, windowVideo: true }));
  t.mock.timers.tick(VERDICT_TIMEOUT_MS * 2);
  assert.deepEqual([r.log, r.posted], [[], []], "nothing, and no timer, before the node");
  r.wv.node({});
  assert.deepEqual(r.log, [], "a node message without a URL is no access");
  r.wv.node({ node: NODE, nodeLocal: true });
  r.wv.node({ node: "ws://127.0.0.1:1/v3", nodeToken: "other" });
  await r.yes();
  assert.deepEqual([r.log, r.made.length, r.m().access], [["detect", "prepare(video)"], 1, { url: NODE, local: true }]);
  assert.deepEqual(r.posted, [{ ev: "video", ok: true }]);
  r.wv.close();
});

test("window video: a callee does nothing before Accept, then verdict, then the camera at once", async (t) => {
  const r = rig(t, callee());
  t.mock.timers.tick(VERDICT_TIMEOUT_MS * 2);
  r.wv.enable(); // not an enabling callee
  r.wv.answer("libp2p", { p2p: P2P_B }); // never a callee's
  assert.deepEqual([r.log, r.posted], [[], []], "no detection, no session, no camera while ringing");
  r.wv.accept();
  r.wv.accept();
  assert.deepEqual(r.log, ["detect"]);
  await r.yes();
  assert.deepEqual(r.posted, [{ ev: "video", ok: true }]);
  assert.deepEqual(r.m().answers, [["video", { p2p: P2P_B }]], "answers the caller's PeerId from open");
  assert.deepEqual(r.m().accepts, []);
  r.m().answered.resolve(ME);
  await settle();
  assert.deepEqual(r.locals, [r.m().stream]);
  r.wv.close();
});

test("window video: an enabling callee starts after its click and the node, in either order", async (t) => {
  for (const order of [["enable", "node"], ["node", "enable"]] as const) {
    const r = rig(t, enabling());
    r.wv.accept(); // the Accept of a plain callee: not this one
    for (const step of order) {
      assert.deepEqual(r.log, [], `nothing before ${order.join(" + ")}`);
      if (step === "enable") r.wv.enable();
      else r.wv.node({ node: NODE, nodeToken: "wt" });
    }
    assert.deepEqual(r.log, ["detect"], order.join(" then "));
    await r.yes();
    assert.deepEqual([r.posted, r.m().answers], [[{ ev: "video", ok: true }], [["video", { p2p: P2P_B }]]]);
    r.wv.close();
    t.mock.timers.reset();
  }
});

test("window video: the verdict is no at once without codecs, on a failed session, a failed detection, or after 4 s", async (t) => {
  const no = async (setup: (r: ReturnType<typeof rig>) => Promise<void>, name: string, media: number) => {
    const r = rig(t, single());
    await setup(r);
    assert.deepEqual([r.posted, r.wv.verdict, r.unavailable], [[{ ev: "video", ok: false }], false, ["voice"]], name);
    assert.equal(r.made.length, media, `${name}: media made`);
    if (media) assert.equal(r.m().closed, 1, `${name}: its session closed`);
    // nothing more starts: not the camera at the answer, not a second verdict
    r.wv.answer("libp2p", { p2p: P2P_B });
    if (media) {
      r.m().prepared.resolve(ME);
      assert.deepEqual(r.m().accepts, [], name);
    }
    await settle();
    t.mock.timers.tick(VERDICT_TIMEOUT_MS);
    assert.deepEqual([r.posted.length, r.locals, r.unavailable], [1, [], ["voice"]], name);
    r.wv.close();
    t.mock.timers.reset();
  };
  await no(async (r) => {
    r.detects[0].resolve(false);
    await settle();
  }, "no VP8 here", 0);
  await no(async (r) => {
    r.detects[0].reject(new Error("detect threw"));
    await settle();
  }, "detection failed", 0);
  await no(async (r) => {
    r.detects[0].resolve(true);
    await settle();
    r.m().prepared.reject(new Error("protocol_taken"));
    await settle();
  }, "connect or register failed", 1);
  await no(async (r) => {
    r.detects[0].resolve(true);
    await settle();
    t.mock.timers.tick(VERDICT_TIMEOUT_MS - 1);
    assert.deepEqual(r.posted, [], "not yet");
    t.mock.timers.tick(1);
  }, "no session within 4 s (a local node's first approval)", 1);
  await no(async () => {
    t.mock.timers.tick(VERDICT_TIMEOUT_MS); // the timer runs from begin: detection included
  }, "detection that never answers", 0);
});

test("window video: a late detection or registration after the timeout changes nothing", async (t) => {
  const r = rig(t, single());
  t.mock.timers.tick(VERDICT_TIMEOUT_MS);
  r.detects[0].resolve(true);
  await settle();
  assert.deepEqual([r.made.length, r.posted], [0, [{ ev: "video", ok: false }]]);
});

test("window video: the camera toggle is kept until the media exists, then applied", async (t) => {
  const r = rig(t, callee());
  r.wv.setCameraOff(true);
  r.wv.accept();
  await r.yes();
  assert.deepEqual(r.m().toggles, [true], "applied when made");
  r.wv.setCameraOff(false);
  assert.deepEqual(r.m().toggles, [true, false]);
  r.wv.close();
  r.wv.setCameraOff(true);
  assert.deepEqual(r.m().toggles, [true, false], "nothing after close");
});

test("window video: after yes a camera or encoder failure is receive-only, a lost session or failed accept is video gone", async (t) => {
  for (const reason of ["camera", "encoder"] as const) {
    const r = rig(t, single());
    r.detects[0].resolve(true);
    await settle();
    r.m().deps.onVideoError(reason); // before the verdict: the verdict's business
    assert.deepEqual(r.unavailable, []);
    r.m().prepared.resolve(ME);
    await settle();
    r.m().deps.onVideoError(reason);
    assert.deepEqual(r.unavailable, ["camera"], reason);
    assert.notEqual(r.wv.stats(), null, "still receiving");
    r.wv.close();
    t.mock.timers.reset();
  }

  let r = rig(t, single());
  await r.yes();
  r.m().deps.onVideoError("node");
  assert.deepEqual([r.unavailable, r.wv.stats()], [["video"], null]);
  r.wv.close();
  t.mock.timers.reset();

  r = rig(t, single());
  await r.yes();
  r.wv.answer("libp2p", { p2p: P2P_B });
  r.m().accepted.reject(new Error("The call has no answer"));
  await settle();
  assert.deepEqual([r.unavailable, r.m().closed, r.wv.stats(), r.locals], [["video"], 1, null, []]);
  t.mock.timers.reset();

  // a callee whose answer fails
  r = rig(t, callee());
  r.wv.accept();
  await r.yes();
  r.m().answered.reject(new Error("ended"));
  await settle();
  assert.deepEqual([r.unavailable, r.m().closed], [["video"], 1]);
  t.mock.timers.reset();

  // after close, nothing is told
  r = rig(t, single());
  await r.yes();
  r.wv.answer("libp2p", { p2p: P2P_B });
  r.wv.close();
  r.m().accepted.resolve();
  r.m().deps.onVideoError("node");
  r.m().deps.onRemoteStream({} as MediaStream);
  await settle();
  assert.deepEqual([r.unavailable, r.locals, r.remotes], [[], [], []]);
});

test("window video: the other side's stream is passed on until close", async (t) => {
  const r = rig(t, single());
  await r.yes();
  const s = { id: "remote" } as unknown as MediaStream;
  r.m().deps.onRemoteStream(s);
  assert.deepEqual(r.remotes, [s]);
  r.m().deps.onState("failed"); // the host reports the call's connection: ignored here
  assert.deepEqual([r.unavailable, r.posted.length], [[], 1]);
  r.wv.close();
});

test("window video: close before anything posts no verdict, makes no media", async (t) => {
  const r = rig(t, single());
  r.wv.close();
  r.detects[0].resolve(true);
  await settle();
  t.mock.timers.tick(VERDICT_TIMEOUT_MS);
  assert.deepEqual([r.made.length, r.posted, r.unavailable], [0, [], []]);
  r.wv.accept();
  r.wv.node({ node: NODE });
  assert.deepEqual(r.log, ["detect"]);
});

test("window video: an open without window video never starts", async (t) => {
  for (const open of [single({ windowVideo: undefined }), single({ media: "audio" }), dual({ backend: "libp2p", hostMedia: true })]) {
    const r = rig(t, open);
    r.wv.accept();
    r.wv.enable();
    r.wv.node({ node: NODE });
    r.wv.answer("libp2p", { p2p: P2P_B });
    t.mock.timers.tick(VERDICT_TIMEOUT_MS);
    assert.deepEqual([r.log, r.posted, r.wv.verdict, r.wv.stats()], [[], [], null, null]);
    t.mock.timers.reset();
  }
});

// ---- TASK-099: the chosen camera ----

const CAM2 = { label: "Mock video device 2", web: "cam2" };
const CAM1 = { label: "Mock video device 1", web: "cam1" };

test("window video 099: setDevices is kept until the media exists, applied before prepare, live after, nothing after close", async (t) => {
  const r = rig(t, callee());
  await r.wv.setDevices({ videoIn: CAM2 }); // resolves with no media
  await r.wv.setDevices({ videoIn: CAM1, audioIn: { label: "host mic" } }); // the last one wins
  assert.equal(r.made.length, 0);
  r.wv.accept();
  await r.yes();
  assert.deepEqual(r.m().devices, [{ videoIn: CAM1, audioIn: { label: "host mic" } }], "applied once, when made");
  assert.ok(r.log.indexOf("setDevices") < r.log.indexOf("prepare(video)"), "before prepare: the camera opens with it");
  await r.wv.setDevices({ videoIn: CAM2 });
  assert.deepEqual(r.m().devices.at(-1), { videoIn: CAM2 }, "live");
  r.wv.close();
  await r.wv.setDevices({ videoIn: CAM1 });
  assert.equal(r.m().devices.length, 2, "after close: the media is gone");
});

test("window video 099: no choice made in the window: the media gets none (the factory's own applies)", async (t) => {
  const r = rig(t, single());
  await r.yes();
  assert.deepEqual([r.m().devices, r.log.includes("setDevices")], [[], false]);
  r.wv.close();
});

test("window video 099: an unplugged camera: fallback told, then with no camera left the call is receive-only, not voice", async (t) => {
  const r = rig(t, single());
  await r.wv.setDevices({ videoIn: CAM2 });
  await r.yes();
  r.wv.answer("libp2p", { p2p: P2P_B });
  r.m().accepted.resolve();
  await settle();
  // the chosen camera is pulled: the media opened the default and says so
  r.m().deps.onDeviceFallback?.("videoIn");
  assert.deepEqual([r.fallbacks, r.unavailable], [["videoIn"], []]);
  // and that one is pulled too: no camera left, the media goes receive-only
  r.m().deps.onVideoError("camera");
  assert.deepEqual(r.unavailable, ["camera"], "receive-only");
  assert.notEqual(r.wv.stats(), null, "still receiving their video");
  assert.deepEqual([r.m().closed, r.posted], [0, [{ ev: "video", ok: true }]], "the session stays, no second verdict");
  r.wv.close();
  r.m().deps.onDeviceFallback?.("videoIn");
  assert.deepEqual(r.fallbacks, ["videoIn"], "nothing after close");
});

// ---- TASK-103: window release ----

const isPromise = (p: unknown): p is Promise<unknown> => !!p && typeof (p as Promise<unknown>).then === "function";
/** The state of `p`, read after a settle. `p` must be a promise. */
function watch(p: unknown, what: string) {
  assert.ok(isPromise(p), `${what} returns a promise`);
  const s = { v: "pending" as "pending" | "resolved" | "rejected" };
  p.then(() => (s.v = "resolved"), () => (s.v = "rejected"));
  return s;
}

test("window video 103: close() returns the media's close: pending until its session closed, then resolved", async (t) => {
  const r = rig(t, single());
  await r.yes();
  r.wv.answer("libp2p", { p2p: P2P_B });
  r.m().accepted.resolve();
  await settle();
  const s = watch(r.wv.close(), "wv.close()");
  await settle();
  assert.deepEqual([r.m().closed, s.v], [1, "pending"], "the media was asked to close; its socket is still closing");
  r.m().closing.resolve();
  await settle();
  assert.equal(s.v, "resolved");
  const again = watch(r.wv.close(), "wv.close() again");
  await settle();
  assert.deepEqual([again.v, r.m().closed], ["resolved", 1], "a second close: at once, the media not closed twice");
});

test("window video 103: close() during the verdict (session still preparing) waits for the media's close too", async (t) => {
  const r = rig(t, single());
  r.detects[0].resolve(true);
  await settle();
  assert.deepEqual(r.log, ["detect", "prepare(video)"]);
  const s = watch(r.wv.close(), "wv.close()");
  await settle();
  assert.deepEqual([r.m().closed, s.v], [1, "pending"]);
  r.m().closing.resolve();
  await settle();
  assert.deepEqual([s.v, r.posted], ["resolved", []], "resolved, and no verdict after close");
});

test("window video 103: close() never rejects; with no media (before detection, never started) it resolves at once", async (t) => {
  const r = rig(t, single());
  await r.yes();
  const s = watch(r.wv.close(), "wv.close()");
  r.m().closing.reject(new Error("socket error"));
  await settle();
  assert.equal(s.v, "resolved", "a failed media close does not reject");

  t.mock.timers.reset();
  const early = rig(t, single());
  const e = watch(early.wv.close(), "wv.close() before detection");
  await settle();
  assert.deepEqual([e.v, early.made.length], ["resolved", 0]);

  t.mock.timers.reset();
  const none = rig(t, callee());
  const n = watch(none.wv.close(), "wv.close() of a callee that never accepted");
  await settle();
  assert.equal(n.v, "resolved");

  t.mock.timers.reset();
  const off = rig(t, single({ windowVideo: undefined }));
  const o = watch(off.wv.close(), "wv.close() without window video");
  await settle();
  assert.equal(o.v, "resolved");
});
