// Pure helpers of the headless desktop harness (TASK-094: scripts/harness.mjs, scripts/testnet-headless.mjs). No I/O, no
// spawning: everything the harness decides (arguments, the children's environment, paths, window titles and layout, the
// Xvfb and WebKit inspector protocols' parsing) is here, so `ui/tests/testnetHarness.test.ts` checks it without a display.
// The harness itself is Linux only (Xvfb); these helpers run anywhere.
import path from "node:path";
import { DEFAULT_PORT, REAL_NODE_PORT, childEnv } from "./testnet-lib.mjs";

/** The harness testnet's default WS API port: neither the real node's (7509) nor the interactive testnet's (7510). */
export const HARNESS_DEFAULT_PORT = 7520;
/** Ports the harness never uses: the user's real node and the interactive testnet's default (live sessions run there). */
export const HARNESS_REFUSED_PORTS = [REAL_NODE_PORT, DEFAULT_PORT];
/** Gap between windows laid out on the virtual screen (there is no window manager: overlapping windows hide each other). */
export const WINDOW_GAP = 20;
/** One layout cell: the largest app window (Full mode, 1280x860, `AppMode::window_size`) plus the gap. */
export const LAYOUT_CELL = { width: 1280 + WINDOW_GAP, height: 860 + WINDOW_GAP };
/** The call window's size (`open_call_window`, 480x640). */
export const CALL_WINDOW_SIZE = { width: 480, height: 640 };
/** A and B side by side in the top row, their call windows below them: 2 cells wide, one cell plus a call window high. */
export const DEFAULT_SCREEN = { width: 2 * LAYOUT_CELL.width, height: LAYOUT_CELL.height + CALL_WINDOW_SIZE.height + WINDOW_GAP };
/** Binaries the harness runs itself (cargo, freenet and fdev are the runner's, which checks them). */
export const HARNESS_TOOLS = ["Xvfb", "xdotool", "import", "xwininfo"];
/** The windows the harness knows, in layout order (the index `layout` takes). */
export const WINDOWS = ["A", "B", "A-call", "B-call"];
/** Window names a page client exists for: every window. "A"/"B" drive Radica's frame, "A-call"/"B-call" the call
 *  window's bundled `call.html` (TASK-095 core-10: its own inspector target, picked with `pickTarget(…, { call: true })`). */
export const PAGE_WINDOWS = [...WINDOWS];

/** Whether harness window `name` is a call window ("A-call", "B-call"). */
export const isCallWindow = (name) => /^[AB]-call$/.test(String(name));

export const HARNESS_USAGE = `Usage: node ui/scripts/testnet-headless.mjs [run] [--fresh] [--b] [--messenger] [--no-fedlink] [--port N]
                                           [--screen WxH] [--drop-storage PREFIX]… [--script file.mjs | --hold]
       node ui/scripts/testnet-headless.mjs ctl <op> [args…]
       node ui/scripts/testnet-headless.mjs stop
  (also: npm run app:testnet-headless -- …, nix run .#desktop-testnet-headless -- …)
Runs the testnet desktop app on its own virtual X display (Xvfb), never on yours. Linux only.
  run          start testnet + app A (and B with --b) headless, save ready screenshots, then:
    --script f   import f and await its default export with the harness (exit 0 if it resolves, 1 if it throws)
    --hold       stay up until \`stop\`, a signal or a runner exiting (drive it with \`ctl\`)
    (neither)    stop again after the ready screenshots (smoke test)
    --fresh      wipe the harness testnet (.testnet-harness/testnet) first
    --b          also open instance B (attached to A's testnet)
    --messenger  open the messenger window(s) instead of Radica
    --no-fedlink A's testnet runs no fedlink bridge and no GoToSocial (its build has no fediverse bridge). By default
                 (or --fedlink) it does (TASK-105, TASK-102; ports = harness port + 201..203, best-effort:
                 <state>/fedlink/status.json; needs fedlink-bridge and gotosocial: nix run .#desktop-testnet-headless,
                 nix develop .#testnet or .#e2e-fedlink). A's runner always gets --fedlink or --no-fedlink, never
                 RADICA_TESTNET_FEDLINK
    --port N     the harness testnet's port (default ${HARNESS_DEFAULT_PORT}, also RADICA_HARNESS_PORT; ${HARNESS_REFUSED_PORTS.join(" and ")} refused)
    --screen WxH the virtual screen (default ${DEFAULT_SCREEN.width}x${DEFAULT_SCREEN.height})
    --drop-storage PREFIX   (repeatable) before A starts, remove the keys starting with PREFIX from A's app storage
                 (<state>/desktop/storage-testnet.json, the native storage blob the app reads once at launch), so a
                 reload in that run comes back without them (TASK-112: --drop-storage radica_fedlink_). A missing or
                 damaged file is left as is (logged). Scripts see the list as h.dropStorage
  ctl ops (on the active run):
    windows                       the windows and their X ids
    shot <A|B|A-call|B-call|screen> [name]   screenshot → prints the PNG path
    click <window> <x> <y>        click at window-relative pixels
    type <window> <text…>         type text      key <window> <keysym…>   send keys (e.g. Return ctrl+a)
    eval <window> <js>            evaluate in Radica's frame (A, B) or the call window's page (A-call, B-call) → JSON
    text <window> <selector>      textContent of the first match → JSON
    wait <window> <selector> [ms] wait until the selector matches (default 30000 ms)
    clicksel <window> <selector>  click the middle of the first match (a real pointer click)
  stop         stop the active run (SIGTERM to its harness), wait until it is gone
Media: the apps never reach your camera, microphone or sound card: ALSA's null device only (runs/<run>/alsa.conf via
ALSA_CONFIG_PATH), no PipeWire/Pulse/JACK, GStreamer without its camera and audio plugins (runs/<run>/gst-plugins),
WebKit's mock capture devices (RADICA_HARNESS=1), XDG_DATA_HOME in
.testnet-harness/xdg-data (rtc-node is downloaded there once).
Output: .testnet-harness/runs/<run>/ (session.json, alsa.conf, logs, shots/).`;

const isPortText = (s) => /^[1-9][0-9]{0,4}$/.test(s) && Number(s) <= 65535;

/** A harness port from `raw` (string), throwing on a bad value or a refused port. */
export function harnessPort(raw, what = "--port") {
  if (!isPortText(String(raw))) throw new Error(`${what} must be a port number (got ${raw})`);
  const port = Number(raw);
  if (port === REAL_NODE_PORT) throw new Error(`${what} ${port} is the real Freenet node's port: the harness never uses it`);
  if (HARNESS_REFUSED_PORTS.includes(port))
    throw new Error(`${what} ${port} is the interactive testnet's port (npm run app:testnet): the harness runs its own testnet on another port`);
  return port;
}

/** `WxH` → `{ width, height }`; throws on anything else or a screen below 320x240 or above 8192x8192. */
export function parseScreen(raw) {
  const m = /^([1-9][0-9]{2,3})x([1-9][0-9]{2,3})$/.exec(String(raw));
  const s = m && { width: Number(m[1]), height: Number(m[2]) };
  if (!s || s.width < 320 || s.height < 240 || s.width > 8192 || s.height > 8192) throw new Error(`--screen must be WxH, e.g. 2600x1540 (got ${raw})`);
  return s;
}

/** CLI arguments (after the script) and `env` → `{ cmd, fresh, b, messenger, hold, script, port, screen, ctl, dropStorage }`,
 *  plus `fedlink` (`--fedlink` → true, `--no-fedlink` → false, absent by default: on). `dropStorage`: the
 *  `--drop-storage` prefixes (repeatable, deduplicated, in order; TASK-112). `cmd`: "run" (default), "ctl", "stop",
 *  "help". `ctl`: `ctlCommand`'s result for `ctl`, else null. Throws on unknown flags, a bad screen, a bad or refused port,
 *  `--script` with `--hold`, `--fedlink` with `--no-fedlink`, flags given to `ctl` / `stop`. */
export function parseHarnessArgs(argv, env = {}) {
  const o = { cmd: "run", fresh: false, b: false, messenger: false, hold: false, script: null, port: HARNESS_DEFAULT_PORT, screen: { ...DEFAULT_SCREEN }, ctl: null, dropStorage: [] };
  const args = [...argv];
  if (args[0] === "run" || args[0] === "ctl" || args[0] === "stop" || args[0] === "help") o.cmd = args.shift();
  if (o.cmd === "ctl") {
    if (args[0] === "--help" || args[0] === "-h") return { ...o, cmd: "help" };
    if (!args.length) throw new Error(`ctl needs an op\n${HARNESS_USAGE}`);
    o.ctl = ctlCommand(args[0], args.slice(1));
    return o;
  }
  if (o.cmd === "stop" || o.cmd === "help") {
    if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { ...o, cmd: "help" };
    if (args.length) throw new Error(`${o.cmd} takes no arguments (got ${args.join(" ")})\n${HARNESS_USAGE}`);
    return o;
  }
  const envPort = env.RADICA_HARNESS_PORT;
  if (envPort !== undefined && envPort !== "") o.port = harnessPort(envPort, "RADICA_HARNESS_PORT");
  const value = (flag) => {
    const v = args.shift();
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value\n${HARNESS_USAGE}`);
    return v;
  };
  while (args.length) {
    let a = args.shift();
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    if (eq > 0) {
      args.unshift(a.slice(eq + 1));
      a = a.slice(0, eq);
      if (!["--port", "--screen", "--script", "--drop-storage"].includes(a)) throw new Error(`unknown option ${a}=…\n${HARNESS_USAGE}`);
    }
    if (a === "--fresh") o.fresh = true;
    else if (a === "--b") o.b = true;
    else if (a === "--messenger") o.messenger = true;
    else if (a === "--fedlink" || a === "--no-fedlink") {
      // absent by default (fedlink on); both → refused
      const want = a === "--fedlink";
      if (o.fedlink === !want) throw new Error(`--fedlink and --no-fedlink exclude each other\n${HARNESS_USAGE}`);
      o.fedlink = want;
    }
    else if (a === "--hold") o.hold = true;
    else if (a === "--port") o.port = harnessPort(value(a));
    else if (a === "--screen") o.screen = parseScreen(value(a));
    else if (a === "--script") o.script = value(a);
    else if (a === "--drop-storage") {
      const prefix = value(a);
      if (!isStoragePrefix(prefix)) throw new Error(`--drop-storage needs a storage key prefix (letters, digits, _ - . :; got ${JSON.stringify(prefix)})\n${HARNESS_USAGE}`);
      if (!o.dropStorage.includes(prefix)) o.dropStorage.push(prefix);
    }
    else if (a === "--help" || a === "-h") return { ...o, cmd: "help" };
    else throw new Error(`unknown option ${a}\n${HARNESS_USAGE}`);
  }
  if (o.script !== null && o.hold) throw new Error(`--script and --hold exclude each other: a script run ends when the script does\n${HARNESS_USAGE}`);
  return o;
}

/** A `--drop-storage` prefix: a non-empty storage key start (letters, digits, `_ - . :`), never everything. */
export const isStoragePrefix = (p) => typeof p === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(p);

/**
 * TASK-112: the desktop app's native storage blob (`storage-testnet.json`: one JSON object of string values, written by
 * `__radicaNative.setAll`, read once at app launch) without the keys starting with one of `prefixes`.
 * → `{ ok: true, text, dropped }` (`text`: the new file content, null when nothing matched, so the file is left alone;
 * `dropped`: the removed keys) or `{ ok: false, reason }` for content that is not such an object (then left as is).
 */
export function dropStorageKeys(raw, prefixes) {
  let blob;
  try {
    blob = JSON.parse(raw);
  } catch (e) {
    return { ok: false, reason: `not JSON (${e.message})` };
  }
  if (!blob || typeof blob !== "object" || Array.isArray(blob)) return { ok: false, reason: "not a JSON object" };
  const dropped = Object.keys(blob).filter((k) => prefixes.some((p) => k.startsWith(p)));
  if (!dropped.length) return { ok: true, text: null, dropped };
  const kept = {};
  for (const [k, v] of Object.entries(blob)) if (!dropped.includes(k)) kept[k] = v;
  return { ok: true, text: JSON.stringify(kept), dropped };
}

/** Why the harness cannot run on `platform` (`process.platform`), or null on Linux. */
export function platformError(platform) {
  if (platform === "linux") return null;
  return `The headless harness is Linux only (Xvfb). On macOS/Windows use \`npm run app:testnet\` on your own display.`;
}

/** The names of `HARNESS_TOOLS` that `which(name)` (true when found on PATH) does not find. */
export function missingTools(which, tools = HARNESS_TOOLS) {
  return tools.filter((t) => !which(t));
}

/** The message for missing tools. */
export const missingToolsMessage = (names) =>
  `missing ${names.join(", ")}: run inside \`nix develop\` or \`nix run .#desktop-testnet-headless\``;

/** Removed (any case) from every child's environment: the user's display and session (Wayland, X, D-Bus, runtime dir,
 *  audio servers, a11y, activation tokens), the user's browser, settings the harness sets itself, and runner settings a
 *  shell may keep exported. Deliberately kept: `RADICA_GITHUB_TOKEN` (TASK-097 core-6, CI's read-only token for the
 *  app's rtc-node release lookup; `ci:e2e` redacts it from logs and artifacts). */
export const HARNESS_ENV_DROP = [
  "WAYLAND_DISPLAY",
  "WAYLAND_SOCKET",
  "DISPLAY",
  "XAUTHORITY",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_TYPE",
  "GDK_BACKEND",
  "RADICA_TESTNET_INSTANCE",
  "RADICA_TESTNET_FRESH",
  "RADICA_TESTNET_FEDLINK", // TASK-102: A's runner gets --fedlink or --no-fedlink, B's --attach ignores it
  "WEBKIT_INSPECTOR_SERVER",
  "WEBKIT_INSPECTOR_HTTP_SERVER",
  "BROWSER",
  // audio servers and sound cards (TASK-093 core-17): the apps get ALSA's null device only (`alsaNullConfig`)
  "PULSE_SERVER",
  "PULSE_RUNTIME_PATH",
  "PULSE_COOKIE",
  "PULSE_SINK",
  "PULSE_SOURCE",
  "PIPEWIRE_REMOTE",
  "PIPEWIRE_RUNTIME_DIR",
  "PIPEWIRE_CORE",
  "JACK_DEFAULT_SERVER",
  "JACK_PROMISCUOUS_SERVER",
  "ALSA_CARD",
  "ALSA_PCM_CARD",
  "ALSA_CTL_CARD",
  "ALSA_CONFIG_DIR",
  "ALSA_CONFIG_UCM",
  "ALSA_CONFIG_UCM2",
  "ALSA_PLUGIN_DIR",
  // GStreamer finds plugins only in the run's filtered dir (`gstPluginLinks`): no extra paths, and no nixpkgs profile
  // search (its GStreamer also scans `$NIX_PROFILES/lib/gstreamer-1.0`, e.g. NixOS's PipeWire plugin)
  "GST_PLUGIN_PATH",
  "GST_PLUGIN_PATH_1_0",
  "GST_PLUGIN_FEATURE_RANK",
  "NIX_PROFILES",
  "AT_SPI_BUS_ADDRESS",
  "SESSION_MANAGER",
  "XDG_ACTIVATION_TOKEN",
  "DESKTOP_STARTUP_ID",
];

/** The private runtime dir of a run (`XDG_RUNTIME_DIR`, 0700, removed at teardown). */
export const xdgRuntimeDir = (runDir) => path.join(runDir, "xdg-runtime");

/** A run's ALSA configuration (`ALSA_CONFIG_PATH`, written by the harness before any runner starts). */
export const alsaConfigPath = (runDir) => path.join(runDir, "alsa.conf");

/** A run's GStreamer plugin dir (`GST_PLUGIN_SYSTEM_PATH_1_0`): links to every plugin but `GST_BLOCKED_PLUGINS`. */
export const gstPluginDir = (runDir) => path.join(runDir, "gst-plugins");

/** The apps' `XDG_DATA_HOME`: `.testnet-harness/xdg-data`, shared by every run (rtc-node is downloaded into it once,
 *  never into the user's profile). `runDir` is `.testnet-harness/runs/<run>`. */
export const xdgDataDir = (runDir) => path.join(path.dirname(path.dirname(runDir)), "xdg-data");

/** The whole ALSA configuration of a harness run (`ALSA_CONFIG_PATH` replaces alsa-lib's `alsa.conf`, so neither the
 *  system's cards, `hw:`/`plughw:`, the PipeWire/Pulse plugins nor `~/.asoundrc` exist): `default` is the null PCM
 *  (playback discarded, capture reads silence), the only device there is. There is deliberately no `ctl.!default`:
 *  alsa-lib (1.2.16) has no null control plugin (`empty`/`remap` need a real child), so a mixer open fails ("Invalid CTL
 *  default") instead of reaching a card; cpal and GStreamer's `alsasink` open only the PCM. */
export function alsaNullConfig() {
  return `# Radica headless harness (TASK-093 core-17): no sound card, no audio server. Only ALSA's null device.
pcm.!default {
  type null
}
`;
}

/** GStreamer plugins a harness child never loads: every camera, capture card and sound card or audio server source and
 *  sink, and their device providers. WebKitGTK's capture device managers (`GstDeviceMonitor`) probe `/dev/video*` and
 *  ALSA cards even with mock capture devices on (seen in a harness call window: `open("/dev/video0", O_RDWR)`), and
 *  `GST_PLUGIN_FEATURE_RANK=<provider>:NONE` does not hide a provider from the monitor (GStreamer 1.28), so the plugins
 *  are left out of the search path instead. Audio output then falls back to `autoaudiosink`'s fake sink. */
export const GST_BLOCKED_PLUGINS = [
  "video4linux2",
  "v4l2codecs",
  "uvch264",
  "uvcgadget",
  "libcamera",
  "decklink",
  "aja",
  "dc1394",
  "1394",
  "dvb",
  "alsa",
  "pulseaudio",
  "pipewire",
  "jack",
  "ossaudio",
  "oss4",
  "openal",
];

/** The plugin name of a GStreamer plugin file (`libgstalsa.so` → `alsa`), or null for anything that is not one. */
export function gstPluginName(file) {
  const m = /^libgst([A-Za-z0-9_-]+)\.(?:so|dylib|dll)$/.exec(String(file));
  return m ? m[1] : null;
}

/** Whether GStreamer plugin file `file` is one the harness leaves out (`GST_BLOCKED_PLUGINS`). */
export const isBlockedGstPlugin = (file) => GST_BLOCKED_PLUGINS.includes(gstPluginName(file));

/** The plugin directories GStreamer would search for `env`: `GST_PLUGIN_PATH_1_0` (else `GST_PLUGIN_PATH`), then
 *  `GST_PLUGIN_SYSTEM_PATH_1_0` (else `GST_PLUGIN_SYSTEM_PATH`); null when no system path is set (the compiled-in
 *  default is unknown here, so the harness refuses to start rather than let GStreamer find the real devices). */
export function gstSearchDirs(env) {
  const get = (k) => {
    const key = Object.keys(env).find((x) => x.toUpperCase() === k);
    return key ? env[key] : undefined;
  };
  const split = (v) => String(v ?? "").split(path.delimiter).filter(Boolean);
  const system = split(get("GST_PLUGIN_SYSTEM_PATH_1_0") ?? get("GST_PLUGIN_SYSTEM_PATH"));
  if (!system.length) return null;
  return [...new Set([...split(get("GST_PLUGIN_PATH_1_0") ?? get("GST_PLUGIN_PATH")), ...system])];
}

export const gstMissingMessage =
  "GST_PLUGIN_SYSTEM_PATH_1_0 is not set, so the harness cannot keep GStreamer away from your camera and sound card: run inside `nix develop` or `nix run .#desktop-testnet-headless`";

/** The links of the harness's GStreamer plugin dir: `listing` is `[{ dir, files }]` in search order; every plugin file
 *  not blocked, the first of each name winning → `[{ name, target }]` (`name`: the file name in the harness dir). */
export function gstPluginLinks(listing) {
  const seen = new Set();
  const out = [];
  for (const { dir, files } of listing)
    for (const f of [...files].sort()) {
      const name = gstPluginName(f);
      if (!name || seen.has(name) || isBlockedGstPlugin(f)) continue;
      seen.add(name);
      out.push({ name: f, target: path.join(dir, f) });
    }
  return out;
}

/** The environment of every child of the harness (Xvfb aside: `base` is `process.env`). Our display only, X11 only, no
 *  session bus (a socket path that never exists, so GLib cannot fall back to `$XDG_RUNTIME_DIR/bus`), a private runtime
 *  dir (no PipeWire/Pulse), `xdg-open` replaced by the logging shim, the WebKit inspector on loopback (`inspectorPort`,
 *  omitted when null: a child that opens no webview), the harness testnet's port and state dir. Media isolation: ALSA
 *  sees only `alsaConfig` (default: the run's `alsa.conf`, `alsaNullConfig`), the audio server and card variables are
 *  dropped, GStreamer loads plugins only from `gstPlugins` (default: the run's `gst-plugins`, see `gstPluginLinks`)
 *  with its registry in the run dir, `RADICA_HARNESS=1` (the app turns on WebKit's mock camera and
 *  microphone) and `XDG_DATA_HOME` is `dataHome` (default `.testnet-harness/xdg-data`). */
export function harnessEnv(base, { display, runDir, inspectorPort = null, shimDir, port, stateDir, alsaConfig = alsaConfigPath(runDir), dataHome = xdgDataDir(runDir), gstPlugins = gstPluginDir(runDir) }) {
  if (!Number.isInteger(display) || display < 0) throw new Error(`harnessEnv: display must be a display number (got ${display})`);
  for (const [k, v] of Object.entries({ alsaConfig, dataHome, gstPlugins }))
    if (typeof v !== "string" || !path.isAbsolute(v)) throw new Error(`harnessEnv: ${k} must be an absolute path (got ${v})`);
  const runtime = xdgRuntimeDir(runDir);
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === "PATH");
  const oldPath = pathKey ? base[pathKey] : "";
  return childEnv(
    base,
    {
      DISPLAY: `:${display}`,
      GDK_BACKEND: "x11",
      XDG_SESSION_TYPE: "x11",
      NO_AT_BRIDGE: "1",
      XDG_RUNTIME_DIR: runtime,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(runtime, "no-bus")}`,
      PATH: oldPath ? `${shimDir}${path.delimiter}${oldPath}` : shimDir,
      BROWSER: path.join(shimDir, "xdg-open"),
      WEBKIT_INSPECTOR_HTTP_SERVER: inspectorPort == null ? undefined : `127.0.0.1:${inspectorPort}`,
      RADICA_TESTNET_PORT: String(port),
      RADICA_TESTNET_DIR: stateDir,
      ALSA_CONFIG_PATH: alsaConfig,
      RADICA_HARNESS: "1",
      XDG_DATA_HOME: dataHome,
      GST_PLUGIN_SYSTEM_PATH_1_0: gstPlugins,
      GST_PLUGIN_SYSTEM_PATH: gstPlugins,
      GST_REGISTRY_1_0: path.join(runDir, "gst-registry.bin"),
      GST_REGISTRY: path.join(runDir, "gst-registry.bin"),
    },
    HARNESS_ENV_DROP
  );
}

/** The `xdg-open` shim: appends its arguments (one line, tab-separated, with a UTC timestamp) to `logFile`, exits 0. */
export function xdgOpenShim(logFile) {
  const q = `'${logFile.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\n# Radica headless harness (TASK-094): links the app tries to open are logged, never handed to the user's browser.\nprintf '%s\\t%s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> ${q}\nexit 0\n`;
}

/** Every path of the harness under checkout `root`; `id` is the run (`runId`), null for the run-independent ones. */
export function harnessPaths(root, id = null) {
  const base = path.join(root, ".testnet-harness");
  const runs = path.join(base, "runs");
  const run = id ? path.join(runs, id) : null;
  const inRun = (...p) => (run ? path.join(run, ...p) : null);
  return {
    root,
    base,
    state: path.join(base, "testnet"),
    current: path.join(base, "current.json"),
    runs,
    run,
    shots: inRun("shots"),
    xdgRuntime: run ? xdgRuntimeDir(run) : null,
    xdgData: path.join(base, "xdg-data"),
    alsaConf: run ? alsaConfigPath(run) : null,
    gstPlugins: run ? gstPluginDir(run) : null,
    shim: inRun("bin"),
    session: inRun("session.json"),
    logs: { xvfb: inRun("xvfb.log"), a: inRun("runner-a.log"), b: inRun("runner-b.log"), external: inRun("external-urls.log") },
  };
}

/** A run id from `date`: `YYYYMMDD-HHMMSS`, UTC. */
export function runId(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`;
}

/** A screenshot file name: `NNN-<name>.png`, the name lowercased and reduced to `[a-z0-9-]` (empty → "shot"). */
export function shotName(seq, name) {
  if (!Number.isInteger(seq) || seq < 0) throw new Error(`shotName: bad sequence number ${seq}`);
  const clean = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${String(seq).padStart(3, "0")}-${clean || "shot"}.png`;
}

/** The X title of a testnet window (`WebTarget::title`; the call window appends " call", `open_call_window`). It is
 *  tao's native title, so it stays this after the page navigates. `instance`: "A" or "B". */
export function windowTitle({ instance = "A", messenger = false, call = false } = {}) {
  const i = String(instance).toUpperCase();
  if (i !== "A" && i !== "B") throw new Error(`windowTitle: instance must be A or B (got ${instance})`);
  const base = messenger ? "Radica Messenger" : "Radica";
  return `${base} (testnet${i === "B" ? " B" : ""})${call ? " call" : ""}`;
}

/** The title of harness window `name` (`WINDOWS`). */
export function titleOf(name, messenger = false) {
  if (!WINDOWS.includes(name)) throw new Error(`unknown window ${name} (one of ${WINDOWS.join(", ")})`);
  const [instance, call] = name.split("-");
  return windowTitle({ instance, messenger, call: call === "call" });
}

/** An anchored regex for `xdotool search --name` (POSIX extended), matching `title` exactly: metacharacters escaped. */
export function titlePattern(title) {
  return `^${String(title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}

/** Whether X window name `name` is the window titled `title` (exact: the 10x10 GTK leader window "radica" never matches). */
export const matchesTitle = (name, title) => typeof name === "string" && name === title;

/** Where window `index` (`WINDOWS` order: A, B, A-call, B-call) goes on `screen`: A and B side by side in the top row
 *  (B at one cell, the largest app window's width + the gap, right of A), each call window below its app window.
 *  `size`: the window's `{ width, height }`. Throws when it does not fit on the screen. */
export function layout(index, size, screen = DEFAULT_SCREEN) {
  if (!Number.isInteger(index) || index < 0 || index >= WINDOWS.length) throw new Error(`layout: bad window index ${index}`);
  const x = (index % 2) * LAYOUT_CELL.width;
  const y = index >= 2 ? LAYOUT_CELL.height : 0;
  if (x + size.width > screen.width || y + size.height > screen.height)
    throw new Error(
      `the ${WINDOWS[index]} window (${size.width}x${size.height} at ${x},${y}) does not fit on the ${screen.width}x${screen.height} screen: use --screen ${Math.max(screen.width, x + size.width)}x${Math.max(screen.height, y + size.height)}`
    );
  return { x, y };
}

/** `KEY=value` lines (xdotool's `--shell` output: `getmouselocation`, `getwindowgeometry`) → `{ KEY: number|string }`
 *  (integers as numbers). */
export function parseShellVars(text) {
  const out = {};
  for (const line of String(text ?? "").split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    out[k] = /^-?\d+$/.test(v) ? Number(v) : v;
  }
  return out;
}

/** How to click at window-relative `x`,`y` of a window at `win` (`{ x, y, width, height }`, root coordinates; no window
 *  manager, so X's window position is the screen position) with the pointer at `pointer` (`{ x, y }`, root):
 *  `{ x, y }` the screen pixel, `move` false when the pointer is already there (`xdotool mousemove --sync` waits for a
 *  motion that never comes then, and times out), and `nudge` a neighbouring pixel inside the window to pass through
 *  first in that case, so the page still sees a fresh enter/motion before the press. Throws when the point is outside
 *  the window. Coordinates are rounded. */
export function clickPlan(win, x, y, pointer = null) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (!(rx >= 0 && ry >= 0 && rx < win.width && ry < win.height))
    throw new Error(`click at ${rx},${ry} is outside the ${win.width}x${win.height} window`);
  const at = { x: win.x + rx, y: win.y + ry };
  const here = !!pointer && pointer.x === at.x && pointer.y === at.y;
  const nudge = here ? { x: rx > 0 ? rx - 1 : rx + 1, y: ry } : null;
  return { ...at, rel: { x: rx, y: ry }, move: !here, nudge };
}

/** What Xvfb wrote to its `-displayfd` descriptor → the display number, or null until a full line is there. */
export function parseDisplayFd(text) {
  const m = /^\s*(\d{1,5})\s*\n/.exec(String(text));
  return m ? Number(m[1]) : null;
}

/** The number of an X display name (`:0`, `:1.0`, `localhost:10.0`), or null (unset, empty, unparsable). */
export function displayNumber(display) {
  const m = /^[^:]*:(\d+)(?:\.\d+)?$/.exec(String(display ?? ""));
  return m ? Number(m[1]) : null;
}

const decodeHtml = (s) =>
  s
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();

/** WebKitGTK's inspector index page (`WEBKIT_INSPECTOR_HTTP_SERVER`, "Inspectable targets") → `[{ name, url, socket }]`
 *  (`name`: the document title, `socket`: `/socket/<connection>/<target>/<type>`, the WebSocket path). One table row
 *  per target. */
export function parseInspectorIndex(html) {
  const out = [];
  for (const row of String(html).split(/<tr[\s>]/i).slice(1)) {
    const sock = /\/socket\/(\d+)\/(\d+)\/([A-Za-z]+)/.exec(row);
    if (!sock) continue;
    const name = /<div class=["']targetname["']>([\s\S]*?)<\/div>/i.exec(row);
    const url = /<div class=["']targeturl["']>([\s\S]*?)<\/div>/i.exec(row);
    out.push({ name: name ? decodeHtml(name[1]) : "", url: url ? decodeHtml(url[1]) : "", socket: sock[0] });
  }
  return out;
}

/** `/v1/contract/web/<key>/` of a contract URL, or null. */
const contractPath = (url) => /^https?:\/\/[^/]+(\/v1\/contract\/web\/[1-9A-HJ-NP-Za-km-z]{32,64}\/)/.exec(String(url ?? ""))?.[1] ?? null;

/** Whether `url` is the call window's page (the bundled `call.html`, `radica://…/call.html` or any origin). */
export const isCallUrl = (url) => /\/call\.html(?:[?#]|$)/.test(String(url ?? ""));

/** The inspector target to drive. Default: the one showing the Radica contract (`radicaUrl`; same contract path, any
 *  loopback host spelling), else the first that is not a call window (`call.html`), else null. With `{ call: true }`:
 *  the call window's target (`call.html`), the last listed when there are several (WebKit lists targets in creation
 *  order, so a call window that is still closing loses to the one just opened), else null; `radicaUrl` is ignored. */
export function pickTarget(targets, radicaUrl, { call = false } = {}) {
  const list = Array.isArray(targets) ? targets : [];
  if (call) return list.filter((t) => isCallUrl(t?.url)).at(-1) ?? null;
  const want = contractPath(radicaUrl);
  return (want && list.find((t) => contractPath(t.url) === want)) || list.find((t) => !isCallUrl(t?.url)) || null;
}

/** A command for page target `targetId`: WebKit's inspector wants every page command wrapped in
 *  `Target.sendMessageToTarget` (the outer message carries the same `id`; its own reply is an empty ack). */
export function wrapForTarget(targetId, id, method, params = {}) {
  return { id, method: "Target.sendMessageToTarget", params: { targetId, message: JSON.stringify({ id, method, params }) } };
}

/** The page's message inside a `Target.dispatchMessageFromTarget` event (parsed), or null for any other message. */
export function unwrapFromTarget(msg) {
  if (!msg || msg.method !== "Target.dispatchMessageFromTarget" || typeof msg.params?.message !== "string") return null;
  try {
    return JSON.parse(msg.params.message);
  } catch {
    return null;
  }
}

/** Frames of a `Page.getResourceTree` result (or its `frameTree`), depth first: `[{ id, url, parentId, depth }]`. */
export function flattenFrames(tree) {
  const out = [];
  const walk = (node, depth, parentId) => {
    if (!node?.frame) return;
    out.push({ id: node.frame.id, url: String(node.frame.url ?? ""), parentId: node.frame.parentId ?? parentId ?? null, depth });
    for (const c of node.childFrames ?? []) walk(c, depth + 1, node.frame.id);
  };
  walk(tree?.frameTree ?? tree, 0, null);
  return out;
}

/** The execution context holding Radica's DOM: among page contexts (`type` "normal" or absent; user-script worlds are
 *  skipped), the one of the deepest frame whose URL contains `radicaKey` (the gateway shell puts Radica in a child
 *  frame), else the main frame's, else null. `contexts`: `Runtime.executionContextCreated` contexts. */
export function pickRadicaContext(contexts, frameTree, radicaKey) {
  const page = (Array.isArray(contexts) ? contexts : []).filter((c) => c && (c.type === undefined || c.type === "normal" || c.isPageContext === true));
  const frames = flattenFrames(frameTree);
  const ctxOf = (frameId) => page.find((c) => c.frameId === frameId) ?? null;
  if (radicaKey) {
    const hits = frames.filter((f) => f.url.includes(radicaKey)).sort((a, b) => b.depth - a.depth);
    for (const f of hits) {
      const c = ctxOf(f.id);
      if (c) return c;
    }
  }
  const main = frames.find((f) => f.depth === 0);
  return (main && ctxOf(main.id)) || null;
}

const needWindow = (op, w, pageOnly = false) => {
  if (!(pageOnly ? PAGE_WINDOWS : WINDOWS).includes(w)) throw new Error(`ctl ${op}: window must be A, B, A-call or B-call (got ${w ?? "nothing"})`);
  return w;
};
const needInt = (op, what, v, min = 0) => {
  if (!/^-?\d+$/.test(String(v)) || Number(v) < min) throw new Error(`ctl ${op}: ${what} must be an integer${min > 0 ? ` ≥ ${min}` : " ≥ 0"} (got ${v ?? "nothing"})`);
  return Number(v);
};
const needText = (op, what, v) => {
  if (typeof v !== "string" || v === "") throw new Error(`ctl ${op}: ${what} is missing`);
  return v;
};

/** A `ctl` op and its arguments, checked: `{ op, window?, … }` (see HARNESS_USAGE). Throws with the op's usage. */
export function ctlCommand(op, args = []) {
  const a = [...args];
  const extra = (n) => {
    if (a.length > n) throw new Error(`ctl ${op}: too many arguments (${a.slice(n).join(" ")})`);
  };
  switch (op) {
    case "windows":
      extra(0);
      return { op };
    case "shot": {
      if (a[0] !== "screen") needWindow(op, a[0]);
      extra(2);
      return { op, window: a[0], name: a[1] ?? (a[0] === "screen" ? "screen" : a[0]) };
    }
    case "click": {
      extra(3);
      return { op, window: needWindow(op, a[0]), x: needInt(op, "x", a[1]), y: needInt(op, "y", a[2]) };
    }
    case "type":
      return { op, window: needWindow(op, a[0]), text: needText(op, "text", a.slice(1).join(" ")) };
    case "key": {
      const keys = a.slice(1);
      if (!keys.length) throw new Error(`ctl key: at least one keysym is needed (e.g. Return, ctrl+a)`);
      for (const k of keys) if (!/^[A-Za-z0-9_+]+$/.test(k)) throw new Error(`ctl key: bad keysym ${k}`);
      return { op, window: needWindow(op, a[0]), keys };
    }
    case "eval":
      return { op, window: needWindow(op, a[0], true), js: needText(op, "js", a.slice(1).join(" ")) };
    case "text":
    case "clicksel":
      extra(2);
      return { op, window: needWindow(op, a[0], true), selector: needText(op, "selector", a[1]) };
    case "wait": {
      extra(3);
      return { op, window: needWindow(op, a[0], true), selector: needText(op, "selector", a[1]), ms: a[2] === undefined ? 30_000 : needInt(op, "ms", a[2], 1) };
    }
    default:
      throw new Error(`unknown ctl op ${op ?? ""} (windows, shot, click, type, key, eval, text, wait, clicksel)`);
  }
}
