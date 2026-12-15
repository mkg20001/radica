// Run with: npm test
// TASK-094 test-1: the headless harness's pure helpers (scripts/harness-lib.mjs): the children's environment (never the
// user's display, session bus, runtime dir or browser), CLI arguments and ctl ops, platform and tool checks, window
// titles and layout, Xvfb's -displayfd output, the WebKit inspector index and protocol wrapping, the Radica frame pick,
// run ids and screenshot names; TASK-093 test-9: media isolation (ALSA null device, dropped audio variables, GStreamer
// plugin filtering, RADICA_HARNESS, XDG_DATA_HOME).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  CALL_WINDOW_SIZE,
  DEFAULT_SCREEN,
  GST_BLOCKED_PLUGINS,
  HARNESS_USAGE,
  HARNESS_DEFAULT_PORT,
  HARNESS_ENV_DROP,
  HARNESS_REFUSED_PORTS,
  HARNESS_TOOLS,
  LAYOUT_CELL,
  PAGE_WINDOWS,
  WINDOWS,
  alsaConfigPath,
  alsaNullConfig,
  clickPlan,
  ctlCommand,
  displayNumber,
  dropStorageKeys,
  flattenFrames,
  gstMissingMessage,
  gstPluginDir,
  gstPluginLinks,
  gstPluginName,
  gstSearchDirs,
  harnessEnv,
  harnessPaths,
  harnessPort,
  isBlockedGstPlugin,
  isCallUrl,
  isCallWindow,
  isStoragePrefix,
  layout,
  matchesTitle,
  missingTools,
  missingToolsMessage,
  parseDisplayFd,
  parseHarnessArgs,
  parseInspectorIndex,
  parseScreen,
  parseShellVars,
  pickRadicaContext,
  pickTarget,
  platformError,
  runId,
  shotName,
  titleOf,
  titlePattern,
  unwrapFromTarget,
  windowTitle,
  wrapForTarget,
  xdgDataDir,
  xdgOpenShim,
} from "../scripts/harness-lib.mjs";

const RUN = "/repo/.testnet-harness/runs/20261213-120000";
const SHIM = path.join(RUN, "bin");
const STATE = "/repo/.testnet-harness/testnet";
const OPTS = { display: 42, runDir: RUN, inspectorPort: 45123, shimDir: SHIM, port: 7520, stateDir: STATE };

const KEY = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
const MOCK_KEY = "7cYd5CwW8RyY5t9GfMk1Q3pTq9oQh2dE4uJpX1sKz8Np";
const RADICA_URL = `http://127.0.0.1:7520/v1/contract/web/${KEY}/`;

// Captured from the debug app on Xvfb (WEBKIT_INSPECTOR_HTTP_SERVER index, 2026-12-13), styles trimmed.
const INDEX_REAL =
  `<html><head><title>Remote inspector</title><meta http-equiv="Content-Type" content="text/html; charset=utf-8" /><style>  .targetname { font-weight: bold; }</style></head>` +
  `<body><h1>Inspectable targets</h1><div id='targetlist'><table><tbody><tr><td class="data"><div class="targetname">Radica (testnet)</div>` +
  `<div class="targeturl">about:blank</div></td><td class="input"><input type="button" value="Inspect" onclick="window.open('Main.html?ws=' + window.location.host + '/socket/1/1/WebPage', '_blank', 'location=no,menubar=no,status=no,toolbar=no');"></td></tr></tbody></table></div></body></html>`;

const row = (name: string, url: string, conn: number, target: number) =>
  `<tr><td class="data"><div class="targetname">${name}</div><div class="targeturl">${url}</div></td><td class="input">` +
  `<input type="button" value="Inspect" onclick="window.open('Main.html?ws=' + window.location.host + '/socket/${conn}/${target}/WebPage', '_blank');"></td></tr>`;

test("harnessEnv: the user's display, session, runtime dir and browser never reach a child, in any case", () => {
  const base = {
    HOME: "/home/u",
    PATH: "/usr/bin:/bin",
    CARGO_HOME: "/home/u/.cargo",
    FREENET_BIN: "/opt/freenet",
    FDEV_BIN: "/opt/fdev",
    DISPLAY: ":0",
    wayland_display: "wayland-0",
    WAYLAND_SOCKET: "3",
    Xauthority: "/run/user/1000/xauth",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    xdg_runtime_dir: "/run/user/1000",
    XDG_SESSION_TYPE: "wayland",
    GDK_BACKEND: "wayland",
    Browser: "firefox",
    WEBKIT_INSPECTOR_SERVER: "0.0.0.0:9999",
    webkit_inspector_http_server: "0.0.0.0:9998",
    RADICA_TESTNET_INSTANCE: "b",
    radica_testnet_fresh: "1",
    PULSE_SERVER: "unix:/run/user/1000/pulse/native",
    PIPEWIRE_REMOTE: "pipewire-0",
    AT_SPI_BUS_ADDRESS: "unix:path=/x",
    RADICA_TESTNET_PORT: "7509",
    RADICA_TESTNET_DIR: "/repo/.testnet",
  };
  const env = harnessEnv(base, OPTS);
  const upper = Object.keys(env).map((k) => k.toUpperCase());
  // no duplicate keys that differ only in case (a lowercase leftover would win on some platforms)
  assert.equal(new Set(upper).size, upper.length);
  for (const gone of ["WAYLAND_DISPLAY", "WAYLAND_SOCKET", "XAUTHORITY", "RADICA_TESTNET_INSTANCE", "RADICA_TESTNET_FRESH", "WEBKIT_INSPECTOR_SERVER", "PULSE_SERVER", "PIPEWIRE_REMOTE", "AT_SPI_BUS_ADDRESS"])
    assert.ok(!upper.includes(gone), `${gone} must be dropped`);
  assert.equal(env.DISPLAY, ":42");
  assert.equal(env.GDK_BACKEND, "x11");
  assert.equal(env.XDG_SESSION_TYPE, "x11");
  assert.equal(env.NO_AT_BRIDGE, "1");
  assert.equal(env.XDG_RUNTIME_DIR, path.join(RUN, "xdg-runtime"));
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${path.join(RUN, "xdg-runtime", "no-bus")}`);
  assert.ok(!env.DBUS_SESSION_BUS_ADDRESS.includes("/run/user/"));
  assert.equal(env.BROWSER, path.join(SHIM, "xdg-open"));
  assert.equal(env.PATH, `${SHIM}${path.delimiter}/usr/bin:/bin`, "the xdg-open shim comes first on PATH");
  assert.equal(env.WEBKIT_INSPECTOR_HTTP_SERVER, "127.0.0.1:45123", "inspector on loopback only");
  assert.equal(env.RADICA_TESTNET_PORT, "7520");
  assert.equal(env.RADICA_TESTNET_DIR, STATE);
  // passed through
  assert.equal(env.HOME, "/home/u");
  assert.equal(env.CARGO_HOME, "/home/u/.cargo");
  assert.equal(env.FREENET_BIN, "/opt/freenet");
  assert.equal(env.FDEV_BIN, "/opt/fdev");
  // the base is not mutated
  assert.equal(base.DISPLAY, ":0");
  assert.equal(base.wayland_display, "wayland-0");
});

test("harnessEnv: a lowercase Path key, no PATH, no inspector port, bad display", () => {
  const winish = harnessEnv({ Path: "/bin" }, OPTS);
  assert.equal(Object.keys(winish).filter((k) => k.toUpperCase() === "PATH").length, 1);
  assert.equal(winish.PATH, `${SHIM}${path.delimiter}/bin`);
  assert.equal(harnessEnv({}, OPTS).PATH, SHIM);
  const noInspector = harnessEnv({ WEBKIT_INSPECTOR_HTTP_SERVER: "0.0.0.0:1" }, { ...OPTS, inspectorPort: null });
  assert.ok(!Object.keys(noInspector).some((k) => k.toUpperCase() === "WEBKIT_INSPECTOR_HTTP_SERVER"), "an inherited inspector server is dropped, not kept");
  for (const display of [-1, 1.5, ":1", undefined]) assert.throws(() => harnessEnv({}, { ...OPTS, display }), /display/);
  for (const k of ["WAYLAND_DISPLAY", "DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "BROWSER", "RADICA_TESTNET_INSTANCE"])
    assert.ok(HARNESS_ENV_DROP.includes(k), k);
});

test("harnessEnv: cpal's PipeWire and PulseAudio probes find no socket, so the apps get ALSA (TASK-117)", () => {
  // what cpal 0.18 reads to find a sound server: PIPEWIRE_RUNTIME_DIR / XDG_RUNTIME_DIR (and its parent) for
  // `pipewire-0`, PULSE_SERVER / PULSE_RUNTIME_PATH / XDG_RUNTIME_DIR/pulse/native for PulseAudio
  const base = {
    PIPEWIRE_RUNTIME_DIR: "/run/user/1000",
    pipewire_remote: "pipewire-0",
    PIPEWIRE_CORE: "pipewire-0",
    PULSE_SERVER: "unix:/run/user/1000/pulse/native",
    Pulse_Runtime_Path: "/run/user/1000/pulse",
    PULSE_COOKIE: "/home/u/.config/pulse/cookie",
    XDG_RUNTIME_DIR: "/run/user/1000",
  };
  const env = harnessEnv(base, OPTS);
  const upper = Object.keys(env).map((k) => k.toUpperCase());
  for (const gone of ["PIPEWIRE_RUNTIME_DIR", "PIPEWIRE_REMOTE", "PIPEWIRE_CORE", "PULSE_SERVER", "PULSE_RUNTIME_PATH", "PULSE_COOKIE"])
    assert.ok(!upper.includes(gone), `${gone} must be dropped`);
  assert.equal(upper.filter((k) => k === "XDG_RUNTIME_DIR").length, 1);
  // the private runtime dir and its parent (cpal's PipeWire fallback) are inside the run, never /run/user/<uid>
  const runtime = env.XDG_RUNTIME_DIR;
  assert.equal(runtime, path.join(RUN, "xdg-runtime"));
  assert.equal(path.dirname(runtime), RUN);
  for (const v of Object.values(env)) assert.ok(!String(v).includes("/run/user/"), `no user runtime path leaks: ${v}`);
  assert.equal(env.ALSA_CONFIG_PATH, path.join(RUN, "alsa.conf"), "ALSA sees only the run's null device");
});

test("xdgOpenShim: logs and exits 0, quotes the log path", () => {
  const s = xdgOpenShim("/tmp/it's here/external-urls.log");
  assert.ok(s.startsWith("#!/bin/sh\n"));
  assert.match(s, /exit 0\n$/);
  assert.ok(s.includes(`'/tmp/it'\\''s here/external-urls.log'`));
  assert.ok(!/xdg-open\s+"\$/.test(s), "never hands the URL on");
});

test("parseHarnessArgs: defaults, flags, commands", () => {
  const d = parseHarnessArgs([], {});
  assert.deepEqual(d, { cmd: "run", fresh: false, b: false, messenger: false, hold: false, script: null, port: 7520, screen: DEFAULT_SCREEN, ctl: null, dropStorage: [] });
  assert.equal(HARNESS_DEFAULT_PORT, 7520);
  assert.deepEqual(HARNESS_REFUSED_PORTS, [7509, 7510]);
  const r = parseHarnessArgs(["run", "--fresh", "--b", "--messenger", "--hold", "--port", "7530", "--screen", "1920x1080"], {});
  assert.equal(r.cmd, "run");
  assert.ok(r.fresh && r.b && r.messenger && r.hold);
  assert.equal(r.port, 7530);
  assert.deepEqual(r.screen, { width: 1920, height: 1080 });
  assert.equal(parseHarnessArgs(["--script=x.mjs"], {}).script, "x.mjs");
  assert.equal(parseHarnessArgs(["--port=7531"], {}).port, 7531);
  assert.equal(parseHarnessArgs([], { RADICA_HARNESS_PORT: "7540" }).port, 7540);
  assert.equal(parseHarnessArgs([], { RADICA_HARNESS_PORT: "" }).port, 7520);
  assert.equal(parseHarnessArgs(["--port", "7541"], { RADICA_HARNESS_PORT: "7540" }).port, 7541, "the flag wins");
  assert.equal(parseHarnessArgs(["stop"], {}).cmd, "stop");
  assert.equal(parseHarnessArgs(["--help"], {}).cmd, "help");
  assert.equal(parseHarnessArgs(["ctl", "--help"], {}).cmd, "help");
  assert.equal(parseHarnessArgs(["stop", "-h"], {}).cmd, "help");
  const c = parseHarnessArgs(["ctl", "shot", "B", "after"], {});
  assert.equal(c.cmd, "ctl");
  assert.deepEqual(c.ctl, { op: "shot", window: "B", name: "after" });
  // TASK-105: --fedlink is absent unless asked for (the default deepEqual above holds)
  assert.equal(parseHarnessArgs(["run", "--fedlink"], {}).fedlink, true);
  assert.equal(parseHarnessArgs(["--fedlink", "--script", "x.mjs", "--port", "7530"], {}).script, "x.mjs");
  assert.ok(!("fedlink" in parseHarnessArgs(["run", "--b"], {})));
});

// TASK-102 test-3: fedlink on by default (the key absent), --no-fedlink → false, both refused
test("parseHarnessArgs: --no-fedlink → fedlink false, --fedlink → true, absent by default; both refused", () => {
  assert.ok(!("fedlink" in parseHarnessArgs([], {})), "absent by default (on)");
  assert.ok(!("fedlink" in parseHarnessArgs(["run", "--fresh", "--script", "x.mjs"], {})));
  assert.equal(parseHarnessArgs(["run", "--no-fedlink"], {}).fedlink, false);
  assert.equal(parseHarnessArgs(["--no-fedlink", "--fresh", "--script", "ui/testnet/e2e/fedi-nobridge.mjs"], {}).fedlink, false);
  const o = parseHarnessArgs(["run", "--no-fedlink", "--hold", "--b", "--port", "7530"], {});
  assert.deepEqual([o.fedlink, o.hold, o.b, o.port], [false, true, true, 7530]);
  // repeating the same flag is fine, mixing them is not (either order)
  assert.equal(parseHarnessArgs(["--no-fedlink", "--no-fedlink"], {}).fedlink, false);
  assert.equal(parseHarnessArgs(["--fedlink", "--fedlink"], {}).fedlink, true);
  assert.throws(() => parseHarnessArgs(["run", "--fedlink", "--no-fedlink"], {}), /--fedlink and --no-fedlink exclude each other[\s\S]*Usage:/);
  assert.throws(() => parseHarnessArgs(["run", "--no-fedlink", "--b", "--fedlink"], {}), /exclude each other/);
  assert.throws(() => parseHarnessArgs(["--no-fedlink=1"], {}), /unknown option --no-fedlink=/);
  // ctl / stop take no fedlink flags
  assert.throws(() => parseHarnessArgs(["stop", "--no-fedlink"], {}), /takes no arguments/);
  // an exported RADICA_TESTNET_FEDLINK never decides for the harness (dropped from the children, not read here)
  assert.ok(!("fedlink" in parseHarnessArgs([], { RADICA_TESTNET_FEDLINK: "0" })));
  assert.ok(HARNESS_ENV_DROP.includes("RADICA_TESTNET_FEDLINK"));
  assert.match(HARNESS_USAGE, /\[--no-fedlink\]/);
  assert.match(HARNESS_USAGE, /--no-fedlink A's testnet runs no fedlink bridge/);
  assert.match(HARNESS_USAGE, /never/);
});

test("startHarness / testnet-headless: A's runner always gets --fedlink or --no-fedlink (static check)", async () => {
  const { readFileSync } = await import("node:fs");
  const ROOT = path.resolve(import.meta.dirname, "..", "..");
  const harness = readFileSync(path.join(ROOT, "ui/scripts/harness.mjs"), "utf8");
  assert.match(harness, /\n {2}fedlink = true,\n/, "startHarness defaults fedlink to true");
  assert.match(harness, /await startRunner\("A", \[.*, fedlink \? "--fedlink" : "--no-fedlink"\]/);
  assert.match(harness, /\(or run with --no-fedlink\)/);
  const headless = readFileSync(path.join(ROOT, "ui/scripts/testnet-headless.mjs"), "utf8");
  assert.match(headless, /fedlink: o\.fedlink !== false/);
});

test("parseHarnessArgs: refused ports, bad values, unknown flags", () => {
  for (const p of ["7509", "7510"]) {
    assert.throws(() => parseHarnessArgs(["--port", p], {}), new RegExp(p));
    assert.throws(() => parseHarnessArgs([], { RADICA_HARNESS_PORT: p }), /RADICA_HARNESS_PORT/);
  }
  assert.throws(() => parseHarnessArgs(["--port", "7509"], {}), /real Freenet node/);
  assert.throws(() => parseHarnessArgs(["--port", "7510"], {}), /interactive testnet/);
  for (const p of ["0", "65536", "abc", "07520", "-1", "75.2"]) assert.throws(() => parseHarnessArgs(["--port", p], {}), /port/);
  assert.throws(() => parseHarnessArgs(["--port"], {}), /needs a value/);
  assert.throws(() => parseHarnessArgs(["--port", "--b"], {}), /needs a value/);
  for (const s of ["2600", "2600x", "x900", "100x100", "9000x900", "2600X900", "-1x5"]) assert.throws(() => parseHarnessArgs(["--screen", s], {}), /--screen/);
  assert.throws(() => parseHarnessArgs(["--attach"], {}), /unknown option --attach/);
  assert.throws(() => parseHarnessArgs(["--fresh=1"], {}), /unknown option --fresh=/);
  assert.throws(() => parseHarnessArgs(["--script", "a.mjs", "--hold"], {}), /exclude each other/);
  assert.throws(() => parseHarnessArgs(["stop", "--b"], {}), /takes no arguments/);
  assert.throws(() => parseHarnessArgs(["ctl"], {}), /needs an op/);
  assert.throws(() => parseHarnessArgs(["ctl", "frobnicate"], {}), /unknown ctl op/);
});

test("harnessPort / parseScreen", () => {
  assert.equal(harnessPort("7520"), 7520);
  assert.equal(harnessPort(65535), 65535);
  assert.throws(() => harnessPort("7509", "X"), /^Error: X 7509/);
  assert.deepEqual(parseScreen("2600x1540"), { width: 2600, height: 1540 });
  assert.deepEqual(parseScreen("320x240"), { width: 320, height: 240 });
  assert.throws(() => parseScreen("319x240"));
  assert.throws(() => parseScreen("8193x900"));
});

test("ctlCommand: every op, its window rules and argument checks", () => {
  assert.deepEqual(ctlCommand("windows"), { op: "windows" });
  assert.throws(() => ctlCommand("windows", ["A"]), /too many/);
  assert.deepEqual(ctlCommand("shot", ["screen"]), { op: "shot", window: "screen", name: "screen" });
  assert.deepEqual(ctlCommand("shot", ["A-call"]), { op: "shot", window: "A-call", name: "A-call" });
  assert.throws(() => ctlCommand("shot", ["C"]), /window must be/);
  assert.throws(() => ctlCommand("shot", []), /nothing/);
  assert.deepEqual(ctlCommand("click", ["A", "10", "20"]), { op: "click", window: "A", x: 10, y: 20 });
  assert.throws(() => ctlCommand("click", ["A", "1.5", "2"]), /x must be an integer/);
  assert.throws(() => ctlCommand("click", ["A", "-1", "2"]), /x must be/);
  assert.throws(() => ctlCommand("click", ["A", "1", "2", "3"]), /too many/);
  assert.deepEqual(ctlCommand("type", ["B", "hello", "world"]), { op: "type", window: "B", text: "hello world" });
  assert.throws(() => ctlCommand("type", ["B"]), /text is missing/);
  assert.deepEqual(ctlCommand("key", ["A", "Return", "ctrl+a"]), { op: "key", window: "A", keys: ["Return", "ctrl+a"] });
  assert.throws(() => ctlCommand("key", ["A"]), /at least one keysym/);
  assert.throws(() => ctlCommand("key", ["A", "Return;rm"]), /bad keysym/);
  assert.deepEqual(ctlCommand("eval", ["A", "document", ".title"]), { op: "eval", window: "A", js: "document .title" });
  // TASK-095 core-10: call windows have a page client too (`h.page("A-call")`)
  assert.deepEqual(ctlCommand("eval", ["A-call", "1"]), { op: "eval", window: "A-call", js: "1" });
  assert.deepEqual(ctlCommand("text", ["B-call", "#call-status"]), { op: "text", window: "B-call", selector: "#call-status" });
  assert.deepEqual(ctlCommand("clicksel", ["B-call", "#call-accept"]), { op: "clicksel", window: "B-call", selector: "#call-accept" });
  assert.deepEqual(ctlCommand("wait", ["A-call", "#call-hangup", "100"]), { op: "wait", window: "A-call", selector: "#call-hangup", ms: 100 });
  assert.throws(() => ctlCommand("eval", ["C-call", "1"]), /A, B, A-call or B-call/);
  assert.throws(() => ctlCommand("eval", ["screen", "1"]), /window must be/);
  assert.deepEqual(ctlCommand("text", ["B", "#me"]), { op: "text", window: "B", selector: "#me" });
  assert.throws(() => ctlCommand("text", ["B"]), /selector is missing/);
  assert.throws(() => ctlCommand("text", ["B", "a", "b"]), /too many/);
  assert.deepEqual(ctlCommand("clicksel", ["A", "button"]), { op: "clicksel", window: "A", selector: "button" });
  assert.deepEqual(ctlCommand("wait", ["A", "#x"]), { op: "wait", window: "A", selector: "#x", ms: 30000 });
  assert.deepEqual(ctlCommand("wait", ["A", "#x", "500"]), { op: "wait", window: "A", selector: "#x", ms: 500 });
  assert.throws(() => ctlCommand("wait", ["A", "#x", "0"]), /≥ 1/);
  assert.throws(() => ctlCommand("nope"), /unknown ctl op nope/);
});

test("platformError / missingTools", () => {
  assert.equal(platformError("linux"), null);
  for (const p of ["darwin", "win32", "freebsd"]) {
    const m = platformError(p);
    assert.match(m, /Linux only/);
    assert.match(m, /npm run app:testnet/);
  }
  assert.deepEqual(HARNESS_TOOLS, ["Xvfb", "xdotool", "import", "xwininfo"]);
  assert.deepEqual(missingTools(() => true), []);
  assert.deepEqual(missingTools((t: string) => t !== "xdotool" && t !== "import"), ["xdotool", "import"]);
  assert.deepEqual(missingTools(() => false, ["a"]), ["a"]);
  assert.match(missingToolsMessage(["xdotool"]), /missing xdotool: run inside `nix develop`/);
});

test("windowTitle / titleOf: A vs B vs Messenger vs call (WebTarget::title, open_call_window)", () => {
  assert.equal(windowTitle(), "Radica (testnet)");
  assert.equal(windowTitle({ instance: "A" }), "Radica (testnet)");
  assert.equal(windowTitle({ instance: "b" }), "Radica (testnet B)");
  assert.equal(windowTitle({ messenger: true }), "Radica Messenger (testnet)");
  assert.equal(windowTitle({ instance: "B", messenger: true }), "Radica Messenger (testnet B)");
  assert.equal(windowTitle({ call: true }), "Radica (testnet) call");
  assert.equal(windowTitle({ instance: "B", call: true }), "Radica (testnet B) call");
  assert.throws(() => windowTitle({ instance: "C" }), /A or B/);
  assert.deepEqual(WINDOWS, ["A", "B", "A-call", "B-call"]);
  assert.equal(titleOf("A"), "Radica (testnet)");
  assert.equal(titleOf("B-call"), "Radica (testnet B) call");
  assert.equal(titleOf("B", true), "Radica Messenger (testnet B)");
  assert.throws(() => titleOf("C"), /unknown window/);
});

test("titlePattern / matchesTitle: exact match, the 10x10 'radica' leader never matches, metacharacters escaped", () => {
  const a = titlePattern("Radica (testnet)");
  assert.equal(a, "^Radica \\(testnet\\)$");
  const re = new RegExp(a);
  assert.ok(re.test("Radica (testnet)"));
  for (const other of ["radica", "Radica (testnet B)", "Radica (testnet) call", "Radica Messenger (testnet)", "Radica testnet", "xRadica (testnet)"])
    assert.ok(!re.test(other), other);
  const b = new RegExp(titlePattern("Radica (testnet B)"));
  assert.ok(b.test("Radica (testnet B)") && !b.test("Radica (testnet)"));
  assert.equal(titlePattern("a.b*c+d?e^f$g{h}i|j[k]l\\m"), "^a\\.b\\*c\\+d\\?e\\^f\\$g\\{h\\}i\\|j\\[k\\]l\\\\m$");
  assert.ok(new RegExp(titlePattern("a.b")).test("a.b") && !new RegExp(titlePattern("a.b")).test("axb"));
  assert.ok(matchesTitle("Radica (testnet)", "Radica (testnet)"));
  assert.ok(!matchesTitle("radica", "Radica (testnet)"));
  assert.ok(!matchesTitle("Radica (testnet B)", "Radica (testnet)"));
  assert.ok(!matchesTitle(undefined, "Radica (testnet)"));
});

test("layout: A at 0,0, B right of A, call windows below their app; too-narrow screen throws", () => {
  const full = { width: 1280, height: 860 };
  assert.deepEqual(layout(0, full), { x: 0, y: 0 });
  const b = layout(1, full);
  assert.equal(b.y, 0);
  assert.ok(b.x >= full.width, "B does not overlap A");
  assert.equal(b.x, LAYOUT_CELL.width);
  const ac = layout(2, CALL_WINDOW_SIZE);
  const bc = layout(3, CALL_WINDOW_SIZE);
  assert.deepEqual(ac, { x: 0, y: LAYOUT_CELL.height });
  assert.deepEqual(bc, { x: LAYOUT_CELL.width, y: LAYOUT_CELL.height });
  assert.ok(ac.y >= full.height, "A's call window does not cover A");
  // the default screen holds all four windows
  for (let i = 0; i < 4; i++) layout(i, i < 2 ? full : CALL_WINDOW_SIZE, DEFAULT_SCREEN);
  assert.throws(() => layout(1, full, { width: 1920, height: 1080 }), /does not fit.*--screen 2580x1080/);
  assert.throws(() => layout(2, CALL_WINDOW_SIZE, { width: 2600, height: 900 }), /does not fit/);
  assert.deepEqual(layout(0, full, { width: 1280, height: 860 }), { x: 0, y: 0 });
  assert.throws(() => layout(4, full), /bad window index/);
  assert.throws(() => layout(-1, full), /bad window index/);
});

test("parseDisplayFd / displayNumber", () => {
  assert.equal(parseDisplayFd("99\n"), 99);
  assert.equal(parseDisplayFd("0\n"), 0);
  assert.equal(parseDisplayFd(" 12 \n"), 12);
  assert.equal(parseDisplayFd("99"), null, "no full line yet");
  assert.equal(parseDisplayFd(""), null);
  assert.equal(parseDisplayFd("abc\n"), null);
  assert.equal(displayNumber(":0"), 0);
  assert.equal(displayNumber(":1.0"), 1);
  assert.equal(displayNumber("localhost:10.0"), 10);
  for (const d of [undefined, "", "wayland-0", ":x"]) assert.equal(displayNumber(d), null);
});

test("parseInspectorIndex: the index captured from the debug app, several targets, escaping, rows without a socket", () => {
  assert.deepEqual(parseInspectorIndex(INDEX_REAL), [{ name: "Radica (testnet)", url: "about:blank", socket: "/socket/1/1/WebPage" }]);
  const many =
    `<table><tbody>` +
    row("Radica &amp; friends", RADICA_URL + "?x=1&amp;y=2", 1, 1) +
    row("Call", "http://127.0.0.1:7520/call.html", 1, 2) +
    `<tr><td>no socket here</td></tr>` +
    row("&lt;b&gt;&#39;q&#39;&#x41;", "about:blank", 3, 14) +
    `</tbody></table>`;
  assert.deepEqual(parseInspectorIndex(many), [
    { name: "Radica & friends", url: RADICA_URL + "?x=1&y=2", socket: "/socket/1/1/WebPage" },
    { name: "Call", url: "http://127.0.0.1:7520/call.html", socket: "/socket/1/2/WebPage" },
    { name: "<b>'q'A", url: "about:blank", socket: "/socket/3/14/WebPage" },
  ]);
  assert.deepEqual(parseInspectorIndex("<html><body><h1>Inspectable targets</h1><table></table></body></html>"), []);
  assert.deepEqual(parseInspectorIndex(""), []);
});

test("pickTarget: the Radica contract (any loopback spelling), else the first non-call target, else null", () => {
  const call = { name: "c", url: "http://127.0.0.1:7520/call.html?room=1", socket: "/socket/1/2/WebPage" };
  const mock = { name: "m", url: `http://127.0.0.1:7520/v1/contract/web/${MOCK_KEY}/`, socket: "/socket/1/3/WebPage" };
  const radica = { name: "r", url: `http://localhost:7520/v1/contract/web/${KEY}/?__sandbox=1`, socket: "/socket/1/4/WebPage" };
  assert.equal(pickTarget([call, mock, radica], RADICA_URL), radica);
  assert.equal(pickTarget([call, mock], RADICA_URL), mock);
  assert.equal(pickTarget([call], RADICA_URL), null);
  assert.equal(pickTarget([], RADICA_URL), null);
  assert.equal(pickTarget(null, RADICA_URL), null);
  const blank = { name: "Radica (testnet)", url: "about:blank", socket: "/socket/1/1/WebPage" };
  assert.equal(pickTarget([call, blank], undefined), blank);
});

test("pickTarget { call: true }: the last call.html target, else null; isCallUrl / isCallWindow / PAGE_WINDOWS", () => {
  const call1 = { name: "c1", url: "http://127.0.0.1:7520/call.html", socket: "/socket/1/2/WebPage" };
  const call2 = { name: "c2", url: "http://radica.localhost/call.html#x", socket: "/socket/1/5/WebPage" };
  const radica = { name: "r", url: RADICA_URL, socket: "/socket/1/4/WebPage" };
  assert.equal(pickTarget([call1, radica, call2], RADICA_URL, { call: true }), call2, "the newest call window");
  assert.equal(pickTarget([radica, call1], RADICA_URL, { call: true }), call1);
  assert.equal(pickTarget([radica], RADICA_URL, { call: true }), null, "never the page instead");
  assert.equal(pickTarget(null, RADICA_URL, { call: true }), null);
  assert.equal(pickTarget([call1, radica], RADICA_URL, {}), radica, "default unchanged");
  for (const u of ["http://127.0.0.1:1/call.html", "https://x/call.html?a=1", "app://call.html#f"]) assert.equal(isCallUrl(u), true, u);
  for (const u of ["http://x/call.htmlx", "http://x/recall.html.bak", "http://x/v1/contract/web/K/", "", null, undefined]) assert.equal(isCallUrl(u), false, String(u));
  assert.deepEqual(PAGE_WINDOWS, WINDOWS);
  assert.deepEqual(["A-call", "B-call", "A", "B", "C-call", "a-call", "A-call "].map(isCallWindow), [true, true, false, false, false, false, false]);
});

test("clickPlan: window pixels to the screen, a nudge when the pointer is already there, outside throws", () => {
  const win = { x: 100, y: 50, width: 360, height: 640 };
  assert.deepEqual(clickPlan(win, 10.4, 20.6), { x: 110, y: 71, rel: { x: 10, y: 21 }, move: true, nudge: null });
  assert.deepEqual(clickPlan(win, 10, 21, { x: 0, y: 0 }), { x: 110, y: 71, rel: { x: 10, y: 21 }, move: true, nudge: null });
  assert.deepEqual(clickPlan(win, 10, 21, { x: 110, y: 71 }), { x: 110, y: 71, rel: { x: 10, y: 21 }, move: false, nudge: { x: 9, y: 21 } });
  assert.deepEqual(clickPlan(win, 0, 0, { x: 100, y: 50 }).nudge, { x: 1, y: 0 }, "at the left edge it nudges right");
  assert.deepEqual(clickPlan(win, 359, 639), { x: 459, y: 689, rel: { x: 359, y: 639 }, move: true, nudge: null });
  for (const [x, y] of [[-1, 0], [0, -1], [360, 0], [0, 640], [NaN, 0]]) assert.throws(() => clickPlan(win, x, y), /outside/, `${x},${y}`);
});

test("parseShellVars: KEY=value lines (xdotool --shell), numbers as numbers", () => {
  assert.deepEqual(parseShellVars("WINDOW=4194307\nX=12\nY=-3\nSCREEN=0\n"), { WINDOW: 4194307, X: 12, Y: -3, SCREEN: 0 });
  assert.deepEqual(parseShellVars("NAME=Radica (testnet)\n=bad\nnoequals\n K = 1.5 "), { NAME: "Radica (testnet)", K: "1.5" });
  assert.deepEqual(parseShellVars(""), {});
  assert.deepEqual(parseShellVars(null), {});
});

test("wrapForTarget / unwrapFromTarget round trip", () => {
  const w = wrapForTarget("page-11", 7, "Runtime.evaluate", { expression: "1+1", returnByValue: true });
  assert.equal(w.id, 7);
  assert.equal(w.method, "Target.sendMessageToTarget");
  assert.equal(w.params.targetId, "page-11");
  assert.deepEqual(JSON.parse(w.params.message), { id: 7, method: "Runtime.evaluate", params: { expression: "1+1", returnByValue: true } });
  assert.deepEqual(JSON.parse(wrapForTarget("t", 1, "Runtime.enable").params.message).params, {});
  const reply = { id: 7, result: { result: { type: "number", value: 2 } } };
  assert.deepEqual(unwrapFromTarget({ method: "Target.dispatchMessageFromTarget", params: { targetId: "page-11", message: JSON.stringify(reply) } }), reply);
  assert.equal(unwrapFromTarget({ id: 7, result: {} }), null, "the outer ack is not a page message");
  assert.equal(unwrapFromTarget({ method: "Target.targetCreated", params: { targetInfo: {} } }), null);
  assert.equal(unwrapFromTarget({ method: "Target.dispatchMessageFromTarget", params: { message: "{bad json" } }), null);
  assert.equal(unwrapFromTarget(null), null);
});

test("flattenFrames / pickRadicaContext: the deepest frame with the key wins, fallback to the main frame", () => {
  const tree = {
    frameTree: {
      frame: { id: "main", url: `http://127.0.0.1:7520/v1/contract/web/${KEY}/` },
      childFrames: [
        { frame: { id: "ads", url: "about:blank" } },
        { frame: { id: "sandbox", url: `http://127.0.0.1:7520/v1/contract/web/${KEY}/?__sandbox=1` } },
      ],
    },
  };
  assert.deepEqual(flattenFrames(tree), [
    { id: "main", url: `http://127.0.0.1:7520/v1/contract/web/${KEY}/`, parentId: null, depth: 0 },
    { id: "ads", url: "about:blank", parentId: "main", depth: 1 },
    { id: "sandbox", url: `http://127.0.0.1:7520/v1/contract/web/${KEY}/?__sandbox=1`, parentId: "main", depth: 1 },
  ]);
  assert.deepEqual(flattenFrames(tree.frameTree), flattenFrames(tree), "the bare frameTree works too");
  assert.deepEqual(flattenFrames(null), []);
  const contexts = [
    { id: 1, frameId: "main", type: "normal" },
    { id: 2, frameId: "ads" },
    { id: 3, frameId: "sandbox", type: "user", name: "wry" }, // user-script world: skipped
    { id: 4, frameId: "sandbox", type: "normal" },
  ];
  assert.equal(pickRadicaContext(contexts, tree, KEY).id, 4);
  // the child's page context not created yet → the main frame's
  assert.equal(pickRadicaContext(contexts.slice(0, 3), tree, KEY).id, 1);
  // no key → main frame
  assert.equal(pickRadicaContext(contexts, tree, null).id, 1);
  // the key appears nowhere (e.g. the loading page) → main frame
  assert.equal(pickRadicaContext(contexts, { frameTree: { frame: { id: "main", url: "about:blank" } } }, KEY).id, 1);
  assert.equal(pickRadicaContext([], tree, KEY), null);
  assert.equal(pickRadicaContext(null, null, KEY), null);
  // deeper wins over shallower when both carry the key
  const deep = {
    frame: { id: "m", url: `x/${KEY}/` },
    childFrames: [{ frame: { id: "c", url: `x/${KEY}/?a` }, childFrames: [{ frame: { id: "g", url: `x/${KEY}/?b` } }] }],
  };
  const ctx = [{ id: 10, frameId: "m" }, { id: 11, frameId: "c" }, { id: 12, frameId: "g" }];
  assert.equal(pickRadicaContext(ctx, deep, KEY).id, 12);
});

test("harnessPaths / runId / shotName", () => {
  const p = harnessPaths("/repo", "20261213-120000");
  assert.equal(p.base, "/repo/.testnet-harness");
  assert.equal(p.state, "/repo/.testnet-harness/testnet");
  assert.equal(p.current, "/repo/.testnet-harness/current.json");
  assert.equal(p.run, RUN);
  assert.equal(p.shots, path.join(RUN, "shots"));
  assert.equal(p.xdgRuntime, path.join(RUN, "xdg-runtime"));
  assert.equal(p.shim, SHIM);
  assert.equal(p.session, path.join(RUN, "session.json"));
  assert.deepEqual(p.logs, {
    xvfb: path.join(RUN, "xvfb.log"),
    a: path.join(RUN, "runner-a.log"),
    b: path.join(RUN, "runner-b.log"),
    external: path.join(RUN, "external-urls.log"),
  });
  assert.ok(!Object.values(p).some((v) => typeof v === "string" && v.includes(`${path.sep}.testnet${path.sep}`)), "never the interactive .testnet/");
  const none = harnessPaths("/repo");
  assert.equal(none.run, null);
  assert.equal(none.shots, null);
  assert.equal(none.logs.a, null);
  assert.equal(none.state, "/repo/.testnet-harness/testnet");
  assert.equal(runId(new Date(Date.UTC(2026, 11, 3, 4, 5, 6))), "20261203-040506");
  assert.match(runId(), /^\d{8}-\d{6}$/);
  assert.equal(shotName(1, "ready-A"), "001-ready-a.png");
  assert.equal(shotName(12, "Signed in: Alice!"), "012-signed-in-alice.png");
  assert.equal(shotName(3, "../../etc/passwd"), "003-etc-passwd.png");
  assert.equal(shotName(4, ""), "004-shot.png");
  assert.equal(shotName(5, undefined), "005-shot.png");
  assert.equal(shotName(1000, "x"), "1000-x.png");
  assert.equal(shotName(6, "a".repeat(100)).length, "006-".length + 60 + ".png".length);
  assert.throws(() => shotName(-1, "x"), /sequence/);
  assert.throws(() => shotName(1.5, "x"), /sequence/);
});

// ---- TASK-093 test-9: media isolation (core-17) ----

test("alsaNullConfig: the null PCM as the only default device, no card, no plugin, no include", () => {
  const conf = alsaNullConfig();
  assert.equal(conf, alsaNullConfig(), "pure");
  assert.match(conf, /pcm\.!default\s*\{\s*type null\s*\}/);
  const body = conf.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  for (const bad of [/\bhw\b/, /plughw/, /\bcard\b/, /pulse/i, /pipewire/i, /jack/i, /<.*>/, /@hooks/, /asoundrc/, /ctl\./])
    assert.doesNotMatch(body, bad, `no ${bad}`);
  assert.equal((body.match(/\{/g) ?? []).length, (body.match(/\}/g) ?? []).length, "balanced braces");
});

test("harnessEnv: media isolation (ALSA null config, RADICA_HARNESS, XDG_DATA_HOME, GStreamer dir) and dropped audio variables", () => {
  const base = {
    PATH: "/usr/bin",
    HOME: "/home/u",
    PULSE_SERVER: "unix:/run/user/1000/pulse/native",
    pulse_runtime_path: "/run/user/1000/pulse",
    PULSE_COOKIE: "/home/u/.config/pulse/cookie",
    PULSE_SINK: "s",
    PULSE_SOURCE: "s",
    PIPEWIRE_REMOTE: "pipewire-0",
    PIPEWIRE_RUNTIME_DIR: "/run/user/1000",
    PIPEWIRE_CORE: "c",
    JACK_DEFAULT_SERVER: "default",
    JACK_PROMISCUOUS_SERVER: "1",
    ALSA_CARD: "0",
    ALSA_PCM_CARD: "0",
    Alsa_Ctl_Card: "0",
    ALSA_CONFIG_DIR: "/etc/alsa",
    ALSA_CONFIG_UCM: "/u",
    ALSA_CONFIG_UCM2: "/u2",
    ALSA_PLUGIN_DIR: "/usr/lib/alsa-lib",
    ALSA_CONFIG_PATH: "/home/u/.asoundrc",
    GST_PLUGIN_PATH: "/home/u/gst",
    gst_plugin_path_1_0: "/home/u/gst1",
    GST_PLUGIN_FEATURE_RANK: "v4l2src:NONE",
    GST_PLUGIN_SYSTEM_PATH_1_0: "/nix/store/x-gst-plugins-good/lib/gstreamer-1.0",
    GST_REGISTRY_1_0: "/home/u/.cache/gstreamer-1.0/registry.bin",
    NIX_PROFILES: "/run/current-system/sw /home/u/.nix-profile",
    RADICA_HARNESS: "0",
    XDG_DATA_HOME: "/home/u/.local/share",
  };
  const env = harnessEnv(base, OPTS);
  const upper = Object.keys(env).map((k) => k.toUpperCase());
  assert.equal(new Set(upper).size, upper.length, "no case duplicates");
  for (const gone of [
    "PULSE_SERVER", "PULSE_RUNTIME_PATH", "PULSE_COOKIE", "PULSE_SINK", "PULSE_SOURCE",
    "PIPEWIRE_REMOTE", "PIPEWIRE_RUNTIME_DIR", "PIPEWIRE_CORE",
    "JACK_DEFAULT_SERVER", "JACK_PROMISCUOUS_SERVER",
    "ALSA_CARD", "ALSA_PCM_CARD", "ALSA_CTL_CARD", "ALSA_CONFIG_DIR", "ALSA_CONFIG_UCM", "ALSA_CONFIG_UCM2", "ALSA_PLUGIN_DIR",
    "GST_PLUGIN_PATH", "GST_PLUGIN_PATH_1_0", "GST_PLUGIN_FEATURE_RANK", "NIX_PROFILES",
  ]) {
    assert.ok(!upper.includes(gone), `${gone} must be dropped`);
    assert.ok(HARNESS_ENV_DROP.includes(gone), `${gone} in HARNESS_ENV_DROP`);
  }
  assert.equal(env.ALSA_CONFIG_PATH, path.join(RUN, "alsa.conf"), "the run's own ALSA config replaces the user's");
  assert.equal(env.ALSA_CONFIG_PATH, alsaConfigPath(RUN));
  assert.equal(env.RADICA_HARNESS, "1");
  assert.equal(env.XDG_DATA_HOME, "/repo/.testnet-harness/xdg-data", "shared by every run, never the user's ~/.local/share");
  assert.equal(env.XDG_DATA_HOME, xdgDataDir(RUN));
  assert.equal(env.GST_PLUGIN_SYSTEM_PATH_1_0, path.join(RUN, "gst-plugins"));
  assert.equal(env.GST_PLUGIN_SYSTEM_PATH, gstPluginDir(RUN));
  assert.equal(env.GST_REGISTRY_1_0, path.join(RUN, "gst-registry.bin"));
  assert.equal(env.GST_REGISTRY, path.join(RUN, "gst-registry.bin"));
  assert.ok(!Object.values(env).some((v) => typeof v === "string" && (v.includes("/run/user/") || v.includes("/home/u/.local/share") || v.includes(".asoundrc"))), "nothing of the user's session or profile");

  // overrides must be absolute paths
  const custom = harnessEnv({}, { ...OPTS, alsaConfig: "/x/a.conf", dataHome: "/x/data", gstPlugins: "/x/gst" });
  assert.equal(custom.ALSA_CONFIG_PATH, "/x/a.conf");
  assert.equal(custom.XDG_DATA_HOME, "/x/data");
  assert.equal(custom.GST_PLUGIN_SYSTEM_PATH_1_0, "/x/gst");
  for (const k of ["alsaConfig", "dataHome", "gstPlugins"])
    for (const v of ["relative/path", "", 5])
      assert.throws(() => harnessEnv({}, { ...OPTS, [k]: v }), new RegExp(k), `${k}=${JSON.stringify(v)}`);
  assert.match(HARNESS_USAGE, /ALSA_CONFIG_PATH/);
  assert.match(HARNESS_USAGE, /mock capture/);
});

test("gstPluginName / isBlockedGstPlugin: every camera, capture card and audio plugin is blocked, the rest kept", () => {
  assert.equal(gstPluginName("libgstalsa.so"), "alsa");
  assert.equal(gstPluginName("libgstvideo4linux2.so"), "video4linux2");
  assert.equal(gstPluginName("libgstcoreelements.dylib"), "coreelements");
  assert.equal(gstPluginName("libgstopus.dll"), "opus");
  for (const no of ["libgstalsa.so.1", "gstalsa.so", "libalsa.so", "libgst.so", "README", "", undefined]) assert.equal(gstPluginName(no as string), null, String(no));
  for (const name of GST_BLOCKED_PLUGINS) assert.equal(isBlockedGstPlugin(`libgst${name}.so`), true, name);
  for (const must of ["video4linux2", "v4l2codecs", "libcamera", "alsa", "pulseaudio", "pipewire", "jack", "ossaudio", "oss4", "openal", "decklink", "dvb", "uvch264"])
    assert.ok(GST_BLOCKED_PLUGINS.includes(must), must);
  for (const keep of ["libgstcoreelements.so", "libgstwebrtc.so", "libgstopus.so", "libgstvpx.so", "libgstautodetect.so", "libgstaudiotestsrc.so", "libgstvideotestsrc.so", "libgstplayback.so"])
    assert.equal(isBlockedGstPlugin(keep), false, keep);
  assert.equal(isBlockedGstPlugin("libgstalsasomething.so"), false, "whole names only");
});

test("gstPluginLinks: blocked plugins and non-plugin files left out, the first directory wins per name", () => {
  const links = gstPluginLinks([
    { dir: "/user/gst", files: ["libgstopus.so", "libgstv4l2codecs.so", "notes.txt"] },
    { dir: "/sys/good", files: ["libgstvideo4linux2.so", "libgstopus.so", "libgstvpx.so", "libgstpulseaudio.so", "libgstautodetect.so"] },
    { dir: "/sys/base", files: ["libgstalsa.so", "libgstcoreelements.so", "libgstplayback.so"] },
    { dir: "/sys/bad", files: ["libgstpipewire.so", "libgstlibcamera.so", "libgstjack.so"] },
  ]);
  assert.deepEqual(links, [
    { name: "libgstopus.so", target: "/user/gst/libgstopus.so" },
    { name: "libgstautodetect.so", target: "/sys/good/libgstautodetect.so" },
    { name: "libgstvpx.so", target: "/sys/good/libgstvpx.so" },
    { name: "libgstcoreelements.so", target: "/sys/base/libgstcoreelements.so" },
    { name: "libgstplayback.so", target: "/sys/base/libgstplayback.so" },
  ]);
  assert.deepEqual(gstPluginLinks([]), []);
  assert.deepEqual(gstPluginLinks([{ dir: "/d", files: ["libgstalsa.so"] }]), []);
});

test("gstSearchDirs: null without a system path (the harness then refuses to start), else user paths then system, deduplicated", () => {
  const d = path.delimiter;
  assert.equal(gstSearchDirs({}), null);
  assert.equal(gstSearchDirs({ GST_PLUGIN_PATH_1_0: "/u" }), null, "a user path alone is not enough: the compiled-in default is unknown");
  assert.equal(gstSearchDirs({ GST_PLUGIN_SYSTEM_PATH_1_0: "" }), null);
  assert.equal(gstSearchDirs({ GST_PLUGIN_SYSTEM_PATH_1_0: `${d}${d}` }), null);
  assert.deepEqual(gstSearchDirs({ GST_PLUGIN_SYSTEM_PATH_1_0: `/a${d}/b` }), ["/a", "/b"]);
  assert.deepEqual(gstSearchDirs({ GST_PLUGIN_SYSTEM_PATH: "/old" }), ["/old"], "the unversioned name as a fallback");
  assert.deepEqual(gstSearchDirs({ GST_PLUGIN_SYSTEM_PATH_1_0: "/new", GST_PLUGIN_SYSTEM_PATH: "/old" }), ["/new"], "_1_0 wins");
  assert.deepEqual(gstSearchDirs({ GST_PLUGIN_PATH_1_0: `/u${d}/a`, GST_PLUGIN_PATH: "/x", GST_PLUGIN_SYSTEM_PATH_1_0: `/a${d}/b` }), ["/u", "/a", "/b"]);
  assert.deepEqual(gstSearchDirs({ gst_plugin_path: "/u", Gst_Plugin_System_Path_1_0: "/s" }), ["/u", "/s"], "any case");
  assert.match(gstMissingMessage, /GST_PLUGIN_SYSTEM_PATH_1_0/);
  assert.match(gstMissingMessage, /nix develop/);
});

test("harnessPaths: the run's alsa.conf and gst-plugins, the shared xdg-data", () => {
  const p = harnessPaths("/repo", "20261213-120000");
  assert.equal(p.alsaConf, path.join(RUN, "alsa.conf"));
  assert.equal(p.gstPlugins, path.join(RUN, "gst-plugins"));
  assert.equal(p.xdgData, "/repo/.testnet-harness/xdg-data");
  const none = harnessPaths("/repo");
  assert.equal(none.alsaConf, null);
  assert.equal(none.gstPlugins, null);
  assert.equal(none.xdgData, "/repo/.testnet-harness/xdg-data");
});

// TASK-112 test-2: --drop-storage <prefix> strips keys from A's native storage blob before the app launches
test("parseHarnessArgs: --drop-storage is repeatable, needs a value, refused with ctl / stop", () => {
  assert.deepEqual(parseHarnessArgs([], {}).dropStorage, []);
  assert.deepEqual(parseHarnessArgs(["run", "--drop-storage", "radica_fedlink_", "--script", "x.mjs"], {}).dropStorage, ["radica_fedlink_"]);
  const o = parseHarnessArgs(["--drop-storage", "radica_fedlink_", "--fresh", "--drop-storage=freenet_feed_", "--drop-storage", "radica_fedlink_"], {});
  assert.deepEqual(o.dropStorage, ["radica_fedlink_", "freenet_feed_"], "in order, deduplicated");
  assert.ok(o.fresh);
  assert.equal(o.script, null);
  // a value is required: absent, a flag in its place, empty, or no prefix at all
  assert.throws(() => parseHarnessArgs(["--drop-storage"], {}), /--drop-storage needs a value[\s\S]*Usage:/);
  assert.throws(() => parseHarnessArgs(["--drop-storage", "--hold"], {}), /--drop-storage needs a value/);
  assert.throws(() => parseHarnessArgs(["--drop-storage="], {}), /--drop-storage needs a storage key prefix/);
  assert.throws(() => parseHarnessArgs(["--drop-storage", ""], {}), /needs a storage key prefix/);
  assert.throws(() => parseHarnessArgs(["--drop-storage", "a b"], {}), /needs a storage key prefix/);
  assert.throws(() => parseHarnessArgs(["--drop-storage", "../x"], {}), /needs a storage key prefix/);
  // ctl and stop take no run options
  assert.throws(() => parseHarnessArgs(["stop", "--drop-storage", "radica_fedlink_"], {}), /takes no arguments/);
  assert.throws(() => parseHarnessArgs(["ctl", "--drop-storage", "radica_fedlink_"], {}));
  assert.throws(() => parseHarnessArgs(["ctl", "windows", "--drop-storage", "radica_fedlink_"], {}));
  assert.ok(isStoragePrefix("radica_fedlink_claimed_"));
  for (const bad of ["", " ", "a/b", "x\n", 3, null, "x".repeat(201)]) assert.ok(!isStoragePrefix(bad), JSON.stringify(bad));
  assert.match(HARNESS_USAGE, /\[--drop-storage PREFIX\]/);
  assert.match(HARNESS_USAGE, /storage-testnet\.json/);
  assert.match(HARNESS_USAGE, /h\.dropStorage/);
});

test("dropStorageKeys: removes only the matching keys; damaged blobs are refused, unmatched ones unchanged", () => {
  const blob = { radica_fedlink_ab_K1: "{\"inbox\":[]}", radica_fedlink_claimed_ab_K1: "{\"v\":1,\"handle\":\"@a\"}", radica_fedlink_bridge: "x", freenet_auth: "s", my_radica_fedlink_x: "keep" };
  const r = dropStorageKeys(JSON.stringify(blob), ["radica_fedlink_"]);
  assert.ok(r.ok);
  assert.deepEqual(r.dropped, ["radica_fedlink_ab_K1", "radica_fedlink_claimed_ab_K1", "radica_fedlink_bridge"]);
  assert.deepEqual(JSON.parse(r.text), { freenet_auth: "s", my_radica_fedlink_x: "keep" }, "prefix match, not substring");
  const two = dropStorageKeys(JSON.stringify(blob), ["radica_fedlink_claimed_", "freenet_"]);
  assert.deepEqual(two.dropped, ["radica_fedlink_claimed_ab_K1", "freenet_auth"]);
  const none = dropStorageKeys(JSON.stringify({ a: "1" }), ["radica_fedlink_"]);
  assert.deepEqual(none, { ok: true, text: null, dropped: [] }, "nothing matched: no rewrite");
  assert.deepEqual(dropStorageKeys("{}", ["x"]), { ok: true, text: null, dropped: [] });
  for (const bad of ["", "{", "null", "[]", "\"s\"", "42"]) {
    const d = dropStorageKeys(bad, ["radica_fedlink_"]);
    assert.equal(d.ok, false, JSON.stringify(bad));
    assert.match(d.reason, /not (JSON|a JSON object)/);
  }
});

test("dropStorageFile: rewrites A's storage file 0600 without the keys; missing or damaged files are left with a log line", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { dropStorageFile } = await import("../scripts/harness.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radica-drop-storage-"));
  try {
    const file = path.join(dir, "storage-testnet.json");
    const lines: string[] = [];
    const log = (m: string) => lines.push(m);
    // missing
    assert.deepEqual(dropStorageFile(file, ["radica_fedlink_"], log), []);
    assert.ok(!fs.existsSync(file), "not created");
    assert.match(lines.at(-1)!, /not read \(ENOENT\)/);
    // damaged
    fs.writeFileSync(file, "{not json", { mode: 0o644 });
    assert.deepEqual(dropStorageFile(file, ["radica_fedlink_"], log), []);
    assert.equal(fs.readFileSync(file, "utf8"), "{not json");
    assert.match(lines.at(-1)!, /left as is: not JSON/);
    // nothing to drop: file untouched (mode too)
    fs.writeFileSync(file, JSON.stringify({ freenet_auth: "s" }));
    fs.chmodSync(file, 0o644);
    assert.deepEqual(dropStorageFile(file, ["radica_fedlink_"], log), []);
    assert.equal(fs.statSync(file).mode & 0o777, 0o644);
    assert.match(lines.at(-1)!, /no key .* starts with radica_fedlink_/);
    // the real case
    fs.writeFileSync(file, JSON.stringify({ freenet_auth: "s", radica_fedlink_ab_K: "c", radica_fedlink_claimed_ab_K: "m" }));
    assert.deepEqual(dropStorageFile(file, ["radica_fedlink_"], log), ["radica_fedlink_ab_K", "radica_fedlink_claimed_ab_K"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { freenet_auth: "s" });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "private, like the app's write_private");
    assert.match(lines.at(-1)!, /removed 2 key\(s\)/);
    assert.deepEqual(fs.readdirSync(dir), ["storage-testnet.json"], "no temp file left");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("startHarness / testnet-headless / ci:e2e: --drop-storage reaches startA, h.dropStorage and the e2e-fedlink step (static check)", async () => {
  const { readFileSync } = await import("node:fs");
  const ROOT = path.resolve(import.meta.dirname, "..", "..");
  const harness = readFileSync(path.join(ROOT, "ui/scripts/harness.mjs"), "utf8");
  assert.match(harness, /\n {2}dropStorage = \[\],\n/, "startHarness defaults to no prefixes");
  // stripped in startA, before the runner (which launches the app) starts, only in the harness state's desktop dir
  const startA = harness.slice(harness.indexOf("async function startA("), harness.indexOf("async function startB("));
  const drop = startA.indexOf('dropStorageFile(path.join(T.desktop, "storage-testnet.json"), dropStorage, log)');
  assert.ok(drop > 0 && drop < startA.indexOf('startRunner("A"'), "dropped before runner A starts");
  assert.match(harness, /const T = testnetPaths\(root, P\.state\)/, "T is the harness state, never .testnet/");
  assert.match(harness, /dropStorage: Object\.freeze\(\[\.\.\.dropStorage\]\)/, "h.dropStorage");
  const headless = readFileSync(path.join(ROOT, "ui/scripts/testnet-headless.mjs"), "utf8");
  assert.match(headless, /dropStorage: o\.dropStorage/);
  // the app reads this file name (apps/desktop web.rs profile_paths: storage{suffix}.json, suffix "-testnet")
  const web = readFileSync(path.join(ROOT, "apps/desktop/src/web.rs"), "utf8");
  assert.match(web, /storage: under\(format!\("storage\{suffix\}\.json"\)\)/);
  assert.match(web, /p\.storage, Some\(profile\.join\("storage-testnet\.json"\)\)/);
  const { STEPS } = await import("../scripts/ci-e2e-lib.mjs");
  const fed = STEPS.find((s: { id: string }) => s.id === "e2e-fedlink");
  const parsed = parseHarnessArgs(fed.cmd.slice(2), {});
  assert.deepEqual(parsed.dropStorage, ["radica_fedlink_"]);
  assert.equal(parsed.script, "ui/testnet/e2e/fedlink.mjs");
  for (const s of STEPS.filter((s: { harness?: boolean; id: string }) => s.harness && s.id !== "e2e-fedlink"))
    assert.ok(!s.cmd.includes("--drop-storage"), `${s.id} keeps its storage`);
});
