// TASK-092: Debug mode, the Debug view's data and its line to the host (rtcHost.ts). No DOM, no host: the bridge and
// the window's `message` events are plain fakes.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DEBUG_REFRESH_MS, collectDebugInfo, debugReportText, getDebugMode, graphImageSrc, setDebugMode } from "../src/debugInfo.ts";
import { MAX_GRAPH_SVG, RTC_REQUEST_TIMEOUT_MS, readRtcEvent, requestRtcGraph, requestRtcStatus, rtcHost, type RtcStatus } from "../src/rtcHost.ts";
import { safeStorage } from "../src/storage.ts";

const g = globalThis as any;

const status = (o: Partial<RtcStatus> = {}): RtcStatus => ({
  v: 1, ev: "status", version: "1.4.0", os: "linux", arch: "x86_64", available: true, wanted: true, mode: "builtin",
  media: "native", state: "running", url: "ws://127.0.0.1:41234/v3", download: null, error: null, peerId: "12D3KooWme",
  hint: "hint", addrs: ["/ip4/127.0.0.1/udp/4001/quic-v1"], sessions: 2, channels: 1, nodeStatus: { peers: 3 },
  events: [{ at: 1_700_000_000_000, event: { kind: "dial", peer: "x" } }], grant: "builtin", ...o,
});

// ---- debug mode ----

test("debug: debug mode is off by default, persisted per device, and only '1' is on", () => {
  safeStorage.removeItem("radica_debug_mode");
  assert.equal(getDebugMode(), false);
  setDebugMode(true);
  assert.deepEqual([getDebugMode(), safeStorage.getItem("radica_debug_mode")], [true, "1"]);
  setDebugMode(false);
  assert.deepEqual([getDebugMode(), safeStorage.getItem("radica_debug_mode")], [false, "0"]);
  for (const v of ["true", "on", "yes", ""]) {
    safeStorage.setItem("radica_debug_mode", v);
    assert.equal(getDebugMode(), false, v);
  }
  safeStorage.removeItem("radica_debug_mode");
  assert.equal(DEBUG_REFRESH_MS, 4000);
});

// ---- the graph as an image ----

const decode = (src: string) => new TextDecoder().decode(Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (c) => c.charCodeAt(0)));

test("debug: graphImageSrc is a base64 SVG data URL that round-trips, non-ASCII and large ones too", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Zażółć gęślą jaźń 🛰 日本</text><script>alert(1)</script></svg>';
  const src = graphImageSrc(svg);
  assert.ok(src.startsWith("data:image/svg+xml;base64,"), src.slice(0, 40));
  assert.match(src.slice("data:image/svg+xml;base64,".length), /^[A-Za-z0-9+/]*={0,2}$/, "nothing but base64: no markup survives as text");
  assert.equal(decode(src), svg);
  assert.equal(decode(graphImageSrc("")), "");
  const big = "<svg>" + "ą".repeat(100_000) + "</svg>"; // more than one 32 KiB chunk
  assert.equal(decode(graphImageSrc(big)), big);
});

// ---- events from the host ----

test("debug: readRtcEvent takes only the page or its shell as source, and only well-formed messages", () => {
  const win = { parent: {} };
  const msg = (m: unknown) => ({ type: "radica_rtc", msg: m });
  const ok = readRtcEvent({ data: msg(status()), source: win }, win);
  assert.deepEqual(ok, status());
  assert.deepEqual(readRtcEvent({ data: msg(status()), source: win.parent }, win), status(), "the shell");
  assert.equal(readRtcEvent({ data: msg(status()), source: {} }, win), null, "a foreign frame");
  assert.equal(readRtcEvent({ data: msg(status()), source: null }, win), null);

  const bad: unknown[] = [
    null, "x", { type: "radica_call", msg: status() }, msg(null), msg([]), msg({ ...status(), v: 2 }), msg({ ...status(), ev: "other" }),
    msg({ ...status(), mode: "remote" }), msg({ ...status(), media: "both" }), msg({ ...status(), state: "dancing" }),
    msg({ ...status(), version: 1 }), msg({ ...status(), os: undefined }), msg({ v: 1, ev: "graph", svg: 5 }),
  ];
  for (const data of bad) assert.equal(readRtcEvent({ data, source: win }, win), null, JSON.stringify(data)?.slice(0, 80));

  // copied and cleaned, not passed through
  const odd = readRtcEvent({ data: msg({ ...status(), sessions: -1, channels: 1.5, grant: "secret", addrs: ["/ok", 5, null], events: [{ at: 1, event: {} }, { at: "x", event: {} }, { at: 2 }], extra: "dropped", download: { received: 5, total: "x" } }), source: win }, win) as RtcStatus;
  assert.deepEqual([odd.sessions, odd.channels, odd.grant, odd.addrs, odd.events.length, "extra" in odd, odd.download], [null, null, "none", ["/ok"], 1, false, null]);
  const many = readRtcEvent({ data: msg({ ...status(), events: Array.from({ length: 80 }, (_, i) => ({ at: i, event: {} })) }), source: win }, win) as RtcStatus;
  assert.equal(many.events.length, 50);

  assert.deepEqual(readRtcEvent({ data: msg({ v: 1, ev: "graph", svg: "<svg/>" }), source: win }, win), { v: 1, ev: "graph", svg: "<svg/>" });
  assert.deepEqual(readRtcEvent({ data: msg({ v: 1, ev: "graph", svg: null, error: "no node" }), source: win }, win), { v: 1, ev: "graph", svg: null, error: "no node" });
  const huge = readRtcEvent({ data: msg({ v: 1, ev: "graph", svg: "x".repeat(MAX_GRAPH_SVG + 1) }), source: win }, win);
  assert.deepEqual(huge, { v: 1, ev: "graph", svg: null, error: "The graph is too large" });
});

// ---- requests to the host ----

/** A window that delivers `message` events, and a bridge whose `rtc` may answer through it. */
function host(answer?: (op: string, post: (data: unknown, source?: unknown) => void) => void) {
  const listeners = new Set<(e: any) => void>();
  const win: any = {
    parent: {},
    addEventListener: (_: string, f: (e: any) => void) => listeners.add(f),
    removeEventListener: (_: string, f: (e: any) => void) => listeners.delete(f),
  };
  const post = (data: unknown, source: unknown = win.parent) => [...listeners].forEach((f) => f({ data, source }));
  const sent: any[] = [];
  g.window = win;
  g.__radicaNative = {
    rtc: (json: string) => {
      const m = JSON.parse(json);
      sent.push(m);
      answer?.(m.op, post);
    },
  };
  return { sent, listeners, post };
}

test("debug: requestRtcStatus resolves on the matching event, ignoring others and foreign sources", async () => {
  const h = host((op, post) =>
    queueMicrotask(() => {
      post({ type: "radica_rtc", msg: status({ peerId: "forged" }) }, {}); // another frame
      post({ type: "radica_rtc", msg: { v: 1, ev: "graph", svg: "<svg/>" } }); // the other kind
      post({ type: "radica_rtc", msg: status() });
    }),
  );
  const got = await requestRtcStatus();
  assert.deepEqual(got, status());
  assert.deepEqual(h.sent, [{ v: 1, op: "status" }]);
  assert.equal(h.listeners.size, 0, "the listener is removed");
  assert.deepEqual(await requestRtcGraph(), { v: 1, ev: "graph", svg: "<svg/>" });
  assert.deepEqual(h.sent.at(-1), { v: 1, op: "graph" });
});

test("debug: requests give null on timeout, without a bridge, and outside a window", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(); // the host never answers
  const waiting = requestRtcStatus();
  t.mock.timers.tick(RTC_REQUEST_TIMEOUT_MS - 1);
  let settled = false;
  void waiting.then(() => (settled = true));
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  assert.equal(await waiting, null);
  assert.equal(h.listeners.size, 0);
  const short = requestRtcGraph(10);
  t.mock.timers.tick(10);
  assert.equal(await short, null);

  g.__radicaNative = {}; // Android, or an app from before TASK-092
  assert.equal(await requestRtcStatus(), null);
  assert.equal(rtcHost({ v: 1, op: "connect" }), false);
  g.__radicaNative = { rtc: () => { throw new Error("gone"); } };
  assert.equal(await requestRtcStatus(), null, "a throwing bridge is no answer, at once");
  g.__radicaNative = undefined;
  assert.equal(await requestRtcStatus(), null, "a browser");
  delete g.window;
  g.__radicaNative = { rtc: () => {} };
  assert.equal(await requestRtcStatus(), null, "no window");
  g.__radicaNative = undefined;
});

// ---- what the view shows and copies ----

test("debug: collectDebugInfo in a browser and in the desktop app", () => {
  g.__radicaNative = undefined;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Linux x86_64" } });
  const web = collectDebugInfo(null);
  assert.deepEqual([web.app, web.platform, web.appMode, web.caps, web.rtc], ["Radica", "Linux x86_64", "browser", [], null]);
  assert.match(debugReportText(web), /rtc-node: not available in this app/);

  g.__radicaNative = { getAppVersion: () => "1.4.0", callCapabilities: () => '{"v":1,"backends":["libp2p"]}', call: () => {} };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgentData: { platform: "Windows" }, platform: "Win32" } });
  const app = collectDebugInfo(status({ os: "windows", media: "window" }));
  assert.deepEqual([app.version, app.platform, app.appMode, app.caps], ["1.4.0", "Windows (windows x86_64)", "native", ["libp2p"]]);
  g.__radicaNative = undefined;
});

test("debug: the report text never carries a token, whatever the host passed through", () => {
  const leaky = status({
    mode: "local",
    grant: "token",
    url: "ws://127.0.0.1:7700/v3?token=URLSECRET#frag",
    error: "connect failed: token=ERRSECRET rejected",
    hint: "nodeToken=HINTSECRET",
    nodeStatus: { peers: 3, nodeToken: "STATUSSECRET", nested: { authToken: "NESTEDSECRET", ok: 1 }, list: [{ token: "LISTSECRET" }] },
    events: [{ at: 1_700_000_000_000, event: { kind: "auth", token: "EVENTSECRET", note: 'said "grantToken": "QUOTEDSECRET"' } }],
    addrs: ["/ip4/1.2.3.4/tcp/1?token=ADDRSECRET"],
  });
  const text = debugReportText({ ...collectDebugInfo(leaky), rtc: leaky });
  for (const secret of ["URLSECRET", "ERRSECRET", "HINTSECRET", "STATUSSECRET", "NESTEDSECRET", "LISTSECRET", "EVENTSECRET", "QUOTEDSECRET", "ADDRSECRET"])
    assert.equal(text.includes(secret), false, `${secret} leaked:\n${text}`);
  assert.doesNotMatch(text, /token\s*=/i);
  assert.doesNotMatch(text, /nodeToken/);
  // and what is useful is still there
  for (const kept of ["ws://127.0.0.1:7700/v3", "12D3KooWme", '"peers": 3', '"ok": 1', "Grant: approved (stored grant)", "Sessions: 2, channels: 1"])
    assert.ok(text.includes(kept), `${kept} missing:\n${text}`);
});
