// The headless desktop harness (TASK-094): runs the testnet desktop app on its own virtual X display (Xvfb), never on the
// user's, and drives it (windows, screenshots, clicks, keys, the page's DOM through WebKit's inspector). Linux only.
//   const h = await startHarness({ port: 7520 });  await h.startA();  await h.screenshot("A", "ready");  await h.stop(0);
// Apps come from the existing testnet runner (scripts/testnet.mjs; `--attach` for B), started with the harness
// environment (harness-lib.mjs `harnessEnv`): our DISPLAY only, no Wayland, no session bus, a private runtime dir, an
// `xdg-open` shim, the inspector on loopback, the harness testnet's own state dir and port, and no real camera or
// microphone (the run's `alsa.conf` with only ALSA's null device, no audio server, GStreamer without its camera and
// audio plugins, WebKit's mock capture devices through
// `RADICA_HARNESS=1`, `XDG_DATA_HOME` in .testnet-harness/xdg-data). Teardown (`stop`) runs once,
// from every way out, in the order of the spec's Plan, and ends with a sweep of any process still carrying this run's
// private runtime dir (only our children can have it).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_SCREEN,
  HARNESS_DEFAULT_PORT,
  HARNESS_ENV_DROP,
  WINDOWS,
  alsaNullConfig,
  clickPlan,
  displayNumber,
  dropStorageKeys,
  gstMissingMessage,
  gstPluginLinks,
  gstSearchDirs,
  harnessEnv,
  harnessPaths,
  harnessPort,
  isCallWindow,
  isStoragePrefix,
  layout,
  matchesTitle,
  missingTools,
  missingToolsMessage,
  parseDisplayFd,
  parseShellVars,
  platformError,
  runId as makeRunId,
  shotName,
  titleOf,
  titlePattern,
  xdgOpenShim,
} from "./harness-lib.mjs";
import { connectInspector } from "./inspector.mjs";
import { CHECKOUT_ROOT, KEY_NAMES, attachPlan, childEnv, fedlinkPorts, tailLines, testnetPaths } from "./testnet-lib.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A harness failure; `exitCode` 2 for refusals (nothing started, or all stopped again), 1 otherwise. */
export class HarnessError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}
const refuse = (msg) => new HarnessError(msg, 2);

/** Whether `name` is an executable on `PATH` (of `env`). */
export function onPath(name, env = process.env) {
  for (const dir of String(env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

/** Whether pid is alive (a process of another user counts). */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** The active run of checkout `root` (`current.json` naming a live pid), or null (a stale file is removed). */
export function activeRun(root = CHECKOUT_ROOT) {
  const P = harnessPaths(root);
  const cur = readJson(P.current);
  if (!cur) return null;
  if (pidAlive(cur.pid)) return { ...cur, session: readJson(path.join(cur.run, "session.json")) };
  fs.rmSync(P.current, { force: true });
  return null;
}

/** A free TCP port on 127.0.0.1, never one of `avoid`. */
function freePort(avoid = []) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => (avoid.includes(port) ? freePort(avoid).then(resolve, reject) : resolve(port)));
    });
  });
}

/** Pids of this user's processes whose environment has `KEY=value` (Linux /proc), without `exclude`. */
function pidsWithEnv(key, value, exclude = []) {
  const entry = Buffer.from(`${key}=${value}\0`);
  const inner = Buffer.from(`\0${key}=${value}\0`);
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    const pid = Number(e);
    if (exclude.includes(pid)) continue;
    try {
      const env = fs.readFileSync(`/proc/${e}/environ`);
      if (env.subarray(0, entry.length).equals(entry) || env.includes(inner)) out.push(pid);
    } catch {}
  }
  return out;
}

const tryKill = (pid, sig) => {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
};

async function waitGone(pids, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pids.some(pidAlive)) return true;
    await sleep(100);
  }
  return !pids.some(pidAlive);
}

const exited = (child) => !child || child.exitCode !== null || child.signalCode !== null;

/** Wait until `child` exits, at most `ms`; true when it did. */
function waitExit(child, ms) {
  if (exited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    child.once("exit", () => (clearTimeout(t), resolve(true)));
  });
}

/**
 * Start a harness run: refusals first (platform, port, tools, another active run), then the run dir, Xvfb on a display
 * of its own, `current.json` and `session.json`. Apps start with `startA` / `startB`.
 * Options: `root` (checkout), `port` (harness testnet, default 7520), `screen` ({ width, height }), `fresh` (A's runner
 * gets `--fresh`), `messenger` (both runners get `--messenger`), `fedlink` (default true, TASK-102: A's runner gets `--fedlink`, a fedlink
 * bridge and GoToSocial on harness port + 201..203, best-effort, `h.fedlinkStatus()` reads their status.json; false: A's
 * runner gets `--no-fedlink`; always one of the two, so an exported RADICA_TESTNET_FEDLINK never decides), `dropStorage`
 * (TASK-112: storage key prefixes `startA` removes from A's `<state>/desktop/storage-testnet.json` before its runner
 * starts; `h.dropStorage`), `env` (base environment, default process.env), `log`
 * (progress lines), `handleSignals` (default true: SIGINT/SIGTERM/SIGHUP stop the run and exit 130/143/129).
 */
export async function startHarness({
  root = CHECKOUT_ROOT,
  port = HARNESS_DEFAULT_PORT,
  screen = DEFAULT_SCREEN,
  fresh = false,
  messenger = false,
  fedlink = true,
  dropStorage = [],
  env = process.env,
  log = (m) => console.log(`[harness] ${m}`),
  handleSignals = true,
} = {}) {
  const platform = platformError(process.platform);
  if (platform) throw refuse(platform);
  try {
    port = harnessPort(port);
  } catch (e) {
    throw refuse(e.message);
  }
  let fedlinkPlan = null;
  if (fedlink)
    try {
      fedlinkPlan = fedlinkPorts(port, env.RADICA_TESTNET_FEDLINK_PORT);
    } catch (e) {
      throw refuse(`${e.message} (or run with --no-fedlink)`);
    }
  const missing = missingTools((t) => onPath(t, env));
  if (missing.length) throw refuse(missingToolsMessage(missing));
  const gstDirs = gstSearchDirs(env);
  if (!gstDirs) throw refuse(gstMissingMessage);
  const badPrefix = dropStorage.find((p) => !isStoragePrefix(p));
  if (badPrefix !== undefined) throw refuse(`dropStorage: ${JSON.stringify(badPrefix)} is not a storage key prefix`);
  dropStorage = [...new Set(dropStorage)];
  const other = activeRun(root);
  if (other)
    throw refuse(`another harness run is active (pid ${other.pid}, ${other.run}): stop it with \`npm run app:testnet-headless -- stop\` first`);

  // ---- run dir ----
  let id = makeRunId();
  for (let n = 2; fs.existsSync(harnessPaths(root, id).run); n++) id = `${makeRunId()}-${n}`;
  const P = harnessPaths(root, id);
  for (const d of [P.base, P.runs, P.run, P.shots, P.shim, P.xdgData]) fs.mkdirSync(d, { recursive: true });
  // media isolation (TASK-093 core-17): ALSA's null device is the only one the apps can open
  fs.writeFileSync(P.alsaConf, alsaNullConfig());
  fs.mkdirSync(P.gstPlugins, { recursive: true });
  const gstListing = gstDirs.map((dir) => {
    try {
      return { dir, files: fs.readdirSync(dir) };
    } catch {
      return { dir, files: [] };
    }
  });
  for (const { name, target } of gstPluginLinks(gstListing)) fs.symlinkSync(target, path.join(P.gstPlugins, name));
  fs.mkdirSync(P.xdgRuntime, { recursive: true, mode: 0o700 });
  fs.chmodSync(P.xdgRuntime, 0o700);
  fs.writeFileSync(path.join(P.shim, "xdg-open"), xdgOpenShim(P.logs.external), { mode: 0o755 });
  fs.writeFileSync(P.logs.external, "");
  fs.writeFileSync(P.current, JSON.stringify({ runId: id, pid: process.pid, run: P.run }, null, 2) + "\n");
  const T = testnetPaths(root, P.state);

  const session = {
    runId: id,
    pid: process.pid,
    display: null,
    port,
    stateDir: P.state,
    screen,
    messenger,
    ...(fedlinkPlan ? { fedlink: fedlinkPlan } : {}),
    ...(dropStorage.length ? { dropStorage } : {}),
    instances: {},
    startedAt: new Date().toISOString(),
    stoppedAt: null,
    exitCode: null,
  };
  const saveSession = () => fs.writeFileSync(P.session, JSON.stringify(session, null, 2) + "\n");
  saveSession();

  let xvfb = null;
  let display = null;
  const runners = {}; // "A" | "B" → { child, exit: Promise }
  const windows = {}; // window name → X id
  const pages = {}; // window name → { client, wid } (call windows: the X window the client was opened for)
  const exitListeners = [];
  let shotSeq = 0;
  let stopping = null;
  let ctlServer = null;
  const ctlSocket = ctlSocketPath(P.run, id);

  const envFor = (inspectorPort = null) => harnessEnv(env, { display, runDir: P.run, inspectorPort, shimDir: P.shim, port, stateDir: P.state, alsaConfig: P.alsaConf, dataHome: P.xdgData, gstPlugins: P.gstPlugins });

  // ---- teardown ----
  const stop = (code = 0) => {
    if (stopping) return stopping;
    stopping = (async () => {
      if (ctlServer) {
        ctlServer.close();
        ctlServer = null;
        fs.rmSync(ctlSocket, { force: true });
      }
      for (const p of Object.values(pages)) p.client.close();
      const stopRunner = async (name, ms) => {
        const r = runners[name];
        if (!r) return;
        if (!exited(r.child)) {
          log(`stopping ${name}…`);
          tryKill(r.child.pid, "SIGTERM");
          if (!(await waitExit(r.child, ms))) {
            log(`${name}'s runner did not stop within ${ms / 1000} s: killing it`);
            tryKill(-r.child.pid, "SIGKILL"); // its process group: the runner and the app it started
            tryKill(r.child.pid, "SIGKILL");
            await waitExit(r.child, 5000);
          }
        }
        const appPid = session.instances[name]?.appPid;
        if (appPid && pidAlive(appPid)) tryKill(appPid, "SIGKILL");
        if (name === "A") {
          const nodePid = Number(String(fs.existsSync(T.nodePid) ? fs.readFileSync(T.nodePid, "utf8") : "").trim());
          if (nodePid && pidAlive(nodePid)) {
            log(`the testnet node (pid ${nodePid}) is still running: killing it`);
            tryKill(nodePid, "SIGKILL");
            fs.rmSync(T.nodePid, { force: true });
          }
        }
      };
      try {
        await stopRunner("B", 10_000);
        await stopRunner("A", 20_000);
        // anything else of this run (helpers the app started): only our children carry this run's private runtime dir
        const left = pidsWithEnv("XDG_RUNTIME_DIR", P.xdgRuntime, [process.pid, xvfb?.pid].filter(Boolean));
        if (left.length) {
          const comm = (pid) => {
            try {
              return `${pid} ${fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim()}`;
            } catch {
              return String(pid);
            }
          };
          log(`stopping ${left.length} leftover process${left.length === 1 ? "" : "es"} of this run (${left.map(comm).join(", ")})`);
          for (const pid of left) tryKill(pid, "SIGTERM");
          if (!(await waitGone(left, 5000))) for (const pid of left) tryKill(pid, "SIGKILL");
        }
        if (xvfb && !exited(xvfb)) {
          xvfb.kill("SIGTERM");
          if (!(await waitExit(xvfb, 5000))) {
            xvfb.kill("SIGKILL");
            await waitExit(xvfb, 2000);
          }
        }
      } finally {
        fs.rmSync(P.xdgRuntime, { recursive: true, force: true });
        if (readJson(P.current)?.pid === process.pid) fs.rmSync(P.current, { force: true });
        session.stoppedAt = new Date().toISOString();
        session.exitCode = code;
        saveSession();
        for (const [sig, fn] of signalHandlers) process.off(sig, fn);
        log(`stopped; run output in ${P.run}`);
      }
      return code;
    })();
    return stopping;
  };

  const signalHandlers = [];
  if (handleSignals)
    for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
      const fn = () => void stop(code).finally(() => process.exit(code));
      process.on(sig, fn);
      signalHandlers.push([sig, fn]);
    }

  // ---- Xvfb ----
  try {
    const xlog = fs.openSync(P.logs.xvfb, "a");
    xvfb = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", `${screen.width}x${screen.height}x24`, "-nolisten", "tcp", "-noreset"], {
      stdio: ["ignore", xlog, xlog, "pipe"],
      detached: true, // a Ctrl-C in the terminal reaches only the harness, which stops everything in order
      env: childEnv(env, {}, HARNESS_ENV_DROP),
    });
    fs.closeSync(xlog);
    display = await new Promise((resolve, reject) => {
      let text = "";
      const t = setTimeout(() => reject(refuse(`Xvfb reported no display within 10 s (see ${P.logs.xvfb})`)), 10_000);
      xvfb.stdio[3].setEncoding("utf8").on("data", (d) => {
        text += d;
        const n = parseDisplayFd(text);
        if (n !== null) (clearTimeout(t), resolve(n));
      });
      xvfb.on("error", (e) => (clearTimeout(t), reject(refuse(`Xvfb did not start: ${e.message}`))));
      xvfb.on("exit", (c, s) => (clearTimeout(t), reject(refuse(`Xvfb exited (${s ?? `exit ${c}`}) before reporting a display: ${tailLines(fs.readFileSync(P.logs.xvfb, "utf8"), 5)}`))));
    });
    xvfb.removeAllListeners("exit");
    xvfb.stdio[3].destroy();
    const parent = displayNumber(env.DISPLAY);
    if (parent !== null && parent === display) throw refuse(`Xvfb reported display :${display}, the caller's own DISPLAY: refusing to use it`);
    session.display = `:${display}`;
    session.xvfbPid = xvfb.pid;
    saveSession();
    await xtool("xwininfo", ["-root"]); // the display answers
    log(`virtual display :${display} (${screen.width}x${screen.height}), run ${P.run}`);
  } catch (e) {
    await stop(e instanceof HarnessError ? e.exitCode : 1);
    throw e instanceof HarnessError ? e : new HarnessError(`could not start Xvfb: ${e.message}`);
  }

  function xtool(cmd, args, { timeoutMs = 15_000 } = {}) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { env: envFor(), timeout: timeoutMs, encoding: "utf8" }, (err, stdout, stderr) => {
        if (err) reject(Object.assign(new HarnessError(`${cmd} ${args.join(" ")}: ${(stderr || err.message).trim()}`), { stdout, stderr }));
        else resolve(stdout);
      });
    });
  }

  // ---- windows ----
  const indexOf = (name) => {
    const i = WINDOWS.indexOf(name);
    if (i < 0) throw new HarnessError(`unknown window ${name} (one of ${WINDOWS.join(", ")})`);
    return i;
  };
  const instanceOf = (name) => name.split("-")[0];

  const runnerLogTail = (instance) => {
    try {
      return tailLines(fs.readFileSync(instance === "B" ? P.logs.b : P.logs.a, "utf8"), 30);
    } catch {
      return "(no runner output)";
    }
  };

  async function findWindow(name) {
    const title = titleOf(name, messenger);
    let ids = "";
    try {
      ids = await xtool("xdotool", ["search", "--onlyvisible", "--name", titlePattern(title)]);
    } catch (e) {
      if (e.stderr?.trim()) throw e; // a real error; nothing matching is exit 1 without output
      return null;
    }
    for (const wid of ids.split(/\s+/).filter(Boolean)) {
      const wname = (await xtool("xdotool", ["getwindowname", wid]).catch(() => "")).replace(/\n$/, "");
      if (matchesTitle(wname, title)) return wid;
    }
    return null;
  }

  async function geometry(wid) {
    const v = parseShellVars(await xtool("xdotool", ["getwindowgeometry", "--shell", wid]));
    return { x: Number(v.X), y: Number(v.Y), width: Number(v.WIDTH), height: Number(v.HEIGHT) };
  }

  /** The pointer's position on the screen (root coordinates). */
  async function pointer() {
    const v = parseShellVars(await xtool("xdotool", ["getmouselocation", "--shell"]));
    return { x: Number(v.X), y: Number(v.Y) };
  }

  /** Wait until window `name` ("A", "B", "A-call", "B-call") is mapped, lay it out, record its pid; its X id. */
  async function waitForWindow(name, { timeoutMs = 300_000 } = {}) {
    const index = indexOf(name);
    const instance = instanceOf(name);
    const end = Date.now() + timeoutMs;
    for (;;) {
      if (stopping) throw new HarnessError(`the harness is stopping`);
      const r = runners[instance];
      if (r && exited(r.child))
        throw new HarnessError(`${instance}'s runner exited (${r.child.signalCode ?? `exit ${r.child.exitCode}`}) before the ${name} window appeared. Last lines of its log:\n${runnerLogTail(instance)}`);
      const wid = await findWindow(name);
      if (wid) {
        const g = await geometry(wid);
        const at = layout(index, g, screen);
        if (g.x !== at.x || g.y !== at.y) await xtool("xdotool", ["windowmove", "--sync", wid, String(at.x), String(at.y)]);
        windows[name] = wid;
        const pid = Number((await xtool("xdotool", ["getwindowpid", wid]).catch(() => "")).trim()) || null;
        session.instances[instance] = { ...session.instances[instance] };
        if (name.endsWith("-call")) session.instances[instance].callWindowId = wid;
        else Object.assign(session.instances[instance], { windowId: wid, appPid: pid });
        saveSession();
        return wid;
      }
      if (Date.now() >= end) throw new HarnessError(`no "${titleOf(name, messenger)}" window within ${Math.round(timeoutMs / 1000)} s`);
      await sleep(500);
    }
  }

  /** The X id of window `name`, re-found when the cached one is gone (a call window closed and opened again). */
  async function windowId(name) {
    const wid = windows[name];
    if (wid) {
      const wname = (await xtool("xdotool", ["getwindowname", wid]).catch(() => null))?.replace(/\n$/, "");
      if (wname !== null && matchesTitle(wname, titleOf(name, messenger))) return wid;
      delete windows[name];
    }
    return waitForWindow(name, { timeoutMs: 10_000 });
  }

  // ---- runners ----
  async function startRunner(instance, args, inspectorPort) {
    if (stopping) throw new HarnessError("the harness is stopping");
    if (runners[instance] && !exited(runners[instance].child)) throw new HarnessError(`${instance} is already running`);
    const logFile = instance === "B" ? P.logs.b : P.logs.a;
    const out = fs.openSync(logFile, "a");
    fs.writeSync(out, `--- ${new Date().toISOString()} harness starts runner ${instance}: testnet.mjs ${args.join(" ")}\n`);
    const child = spawn(process.execPath, [path.join(root, "ui", "scripts", "testnet.mjs"), ...args], {
      cwd: root,
      stdio: ["ignore", out, out],
      detached: true,
      env: envFor(inspectorPort),
    });
    fs.closeSync(out);
    child.on("error", (e) => fs.appendFileSync(logFile, `[harness] runner ${instance}: ${e.message}\n`));
    child.on("exit", (code, signal) => {
      if (!stopping) {
        log(`${instance}'s runner exited (${signal ?? `exit ${code}`}); see ${logFile}`);
        for (const fn of exitListeners) fn(instance, code, signal);
      }
    });
    runners[instance] = { child };
    session.instances[instance] = { ...session.instances[instance], runnerPid: child.pid, inspectorPort };
    saveSession();
    log(`runner ${instance} started (pid ${child.pid}, log ${path.relative(root, logFile)}, inspector 127.0.0.1:${inspectorPort})`);
    return child;
  }

  const avoid = () => [7509, 7510, port, ...(fedlinkPlan ? [fedlinkPlan.bridge, fedlinkPlan.admin, fedlinkPlan.gts] : []), ...Object.values(session.instances).map((i) => i.inspectorPort).filter(Boolean)];

  /** Runner A (build, node, publish, seed as needed, app A); resolves with A's window id once it is mapped. */
  async function startA({ timeoutMs = 900_000 } = {}) {
    if (dropStorage.length) dropStorageFile(path.join(T.desktop, "storage-testnet.json"), dropStorage, log);
    await startRunner("A", [...(fresh ? ["--fresh"] : []), ...(messenger ? ["--messenger"] : []), fedlink ? "--fedlink" : "--no-fedlink"], await freePort(avoid()));
    return waitForWindow("A", { timeoutMs });
  }

  /** Runner B (`--attach` to A's testnet); after `startA`. Resolves with B's window id. */
  async function startB({ timeoutMs = 600_000 } = {}) {
    if (!runners.A || exited(runners.A.child)) throw new HarnessError("start A first: B attaches to A's testnet");
    await startRunner("B", ["--attach", ...(messenger ? ["--messenger"] : [])], await freePort(avoid()));
    return waitForWindow("B", { timeoutMs });
  }

  // ---- driving ----
  /** Screenshot window `name` or "screen" → the PNG's path (`<run>/shots/NNN-<label>.png`). */
  async function screenshot(name, label = name) {
    const target = name === "screen" ? "root" : await windowId(name);
    const file = path.join(P.shots, shotName(++shotSeq, label));
    await xtool("import", ["-window", target, file], { timeoutMs: 30_000 });
    return file;
  }

  /** Put the keyboard focus on window `name` (no window manager: focus the window, and keep the pointer inside it, since
   *  focus follows the pointer). */
  async function focus(name) {
    const wid = await windowId(name);
    const g = await geometry(wid);
    const { x: px, y: py } = await pointer();
    if (!(px >= g.x && px < g.x + g.width && py >= g.y && py < g.y + g.height))
      await xtool("xdotool", ["mousemove", "--sync", "--window", wid, String(g.width - 2), String(g.height - 2)]);
    await xtool("xdotool", ["windowfocus", "--sync", wid]).catch(() => {});
    return wid;
  }

  /** Click at window-relative pixels (X pixels, not CSS pixels: the webviews run at a devicePixelRatio ≠ 1, e.g.
   *  1.04 on Xvfb; `page(name).clickElement(selector)` converts, a hand-made click must multiply by
   *  `devicePixelRatio`). When the pointer is already on that pixel it first passes through a neighbour (`clickPlan`):
   *  `mousemove --sync` to the pixel it is on would wait out its 15 s timeout. */
  async function click(name, x, y, { button = 1 } = {}) {
    const wid = await windowId(name);
    const plan = clickPlan(await geometry(wid), x, y, await pointer());
    const move = (p) => xtool("xdotool", ["mousemove", "--sync", "--window", wid, String(p.x), String(p.y)]);
    if (plan.nudge) await move(plan.nudge);
    await move(plan.rel);
    await xtool("xdotool", ["click", String(button)]);
  }

  /** Type `text` into window `name` (where its focus is). */
  async function type(name, text) {
    await focus(name);
    await xtool("xdotool", ["type", "--delay", "15", "--", String(text)], { timeoutMs: 15_000 + String(text).length * 50 });
  }

  /** Send keys (`Return`, `ctrl+a`, …) to window `name`. */
  async function key(name, ...keys) {
    await focus(name);
    await xtool("xdotool", ["key", "--delay", "30", "--", ...keys]);
  }

  /** The page client of window `name`, plus `clickElement(selector)` (a real pointer click on the element's middle).
   *  "A" / "B": Radica's frame (connected once). "A-call" / "B-call" (TASK-095 core-10): that app's call window
   *  (`call.html`, the app's inspector target picked with `pickTarget(…, { call: true })`); waits up to 10 s for the
   *  window and connects again when the call window closed or a new one opened since. */
  async function page(name) {
    if (!WINDOWS.includes(name)) throw new HarnessError(`page: one of ${WINDOWS.join(", ")} (got ${name})`);
    const call = isCallWindow(name);
    const wid = call ? await windowId(name) : null;
    const cached = pages[name];
    if (cached && !cached.client.isClosed() && cached.wid === wid) return cached.client;
    if (cached) cached.client.close();
    delete pages[name];
    const instance = instanceOf(name);
    const inspectorPort = session.instances[instance]?.inspectorPort;
    if (!inspectorPort) throw new HarnessError(`${instance} is not running`);
    const p = call
      ? await connectInspector(inspectorPort, { call: true })
      : await connectInspector(inspectorPort, { radicaUrl: urls()?.radica ?? null });
    const clickElement = async (selector, o) => {
      const r = await p.rect(selector, o);
      if (!r) throw new HarnessError(`clickElement: nothing matches ${selector} in ${name}`);
      await click(name, r.x + r.width / 2, r.y + r.height / 2);
      return r;
    };
    const client = { ...p, clickElement, window: name };
    pages[name] = { client, wid };
    return client;
  }

  /** Wait until window "A" or "B" shows Radica (its frame has the testnet contract URL and finished loading), then
   *  `settleMs` more for the first paint. The loading page ("Waiting for the testnet node…") does not count. */
  async function waitForRadica(name, { timeoutMs = 120_000, settleMs = 1500 } = {}) {
    const u = urls();
    if (!u) throw new HarnessError("the harness testnet has not published Radica yet");
    const key = /\/v1\/contract\/web\/([^/]+)\//.exec(u.radica)[1];
    const p = await page(name);
    const end = Date.now() + timeoutMs;
    for (;;) {
      const state = await p.eval(`({ href: location.href, ready: document.readyState })`, { timeoutMs: Math.max(1000, end - Date.now()) }).catch(() => null);
      if (state && state.href.includes(key) && state.ready === "complete") break;
      if (Date.now() >= end) throw new HarnessError(`${name} did not show Radica within ${Math.round(timeoutMs / 1000)} s (last: ${JSON.stringify(state)})`);
      await sleep(500);
    }
    await sleep(settleMs);
  }

  /** `{ radica, mock }` contract URLs of the harness testnet (published.json), or null before A published. */
  function urls() {
    const plan = attachPlan(T, readJson(T.published), port, KEY_NAMES);
    return plan.ok ? { radica: plan.radicaUrl, mock: plan.mockUrl } : null;
  }

  /** The links the apps tried to open (the `xdg-open` shim's log), one line each. */
  const externalUrls = () =>
    fs.existsSync(P.logs.external) ? fs.readFileSync(P.logs.external, "utf8").split("\n").filter(Boolean) : [];

  /** The windows found now: `{ name: { id, title, x, y, width, height } }`. */
  async function listWindows() {
    const out = {};
    for (const name of WINDOWS) {
      const wid = await findWindow(name).catch(() => null);
      if (wid) out[name] = { id: wid, title: titleOf(name, messenger), ...(await geometry(wid)) };
    }
    return out;
  }

  const h = {
    runId: id,
    paths: P,
    get display() {
      return display;
    },
    port,
    session,
    startA,
    startB,
    waitForWindow,
    windows: listWindows,
    screenshot,
    click,
    type,
    key,
    page,
    waitForRadica,
    get urls() {
      return urls();
    },
    externalUrls,
    /** TASK-112: the `--drop-storage` prefixes `startA` removed from A's storage file (empty: none). */
    dropStorage: Object.freeze([...dropStorage]),
    /** Called with (instance, code, signal) when a runner exits on its own (not during stop). */
    onRunnerExit: (fn) => exitListeners.push(fn),
    /** A's `<state>/fedlink/status.json` (TASK-105, fedlink on by default): `{ ok: true, bridge, gts, gerda }`, `{ ok: false,
     *  reason }` (with `bridge` when only GoToSocial is off, TASK-102), or null (not written yet, or `--no-fedlink`). */
    fedlinkStatus() {
      try {
        return JSON.parse(fs.readFileSync(T.fedlinkStatus, "utf8"));
      } catch {
        return null;
      }
    },
    stop,
  };

  // ---- ctl: other shells / agent steps drive this run through a unix socket in the run (session.json `ctlSocket`), so
  // they never need a DISPLAY or the inspector themselves ----
  ctlServer = net.createServer((conn) => {
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("error", () => {});
    conn.on("data", (d) => {
      buf += d;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = "";
      let cmd;
      try {
        cmd = JSON.parse(line);
      } catch {
        return void conn.end(JSON.stringify({ ok: false, error: "bad request" }) + "\n");
      }
      execCtl(h, cmd).then(
        (result) => conn.end(JSON.stringify({ ok: true, result: result === undefined ? null : result }) + "\n"),
        (e) => conn.end(JSON.stringify({ ok: false, error: String(e?.message ?? e) }) + "\n")
      );
    });
  });
  await new Promise((resolve, reject) => {
    ctlServer.once("error", reject);
    fs.rmSync(ctlSocket, { force: true });
    ctlServer.listen(ctlSocket, () => {
      fs.chmodSync(ctlSocket, 0o600);
      resolve();
    });
  }).catch(async (e) => {
    ctlServer = null;
    await stop(1);
    throw new HarnessError(`could not open the ctl socket ${ctlSocket}: ${e.message}`);
  });
  session.ctlSocket = ctlSocket;
  saveSession();
  return h;
}

/**
 * TASK-112 (`--drop-storage`): remove the keys starting with one of `prefixes` from the desktop app's native storage
 * blob `file` (A's `<state>/desktop/storage-testnet.json`), before the app reads it at launch. A missing, unreadable or
 * damaged file is left as is, with a log line. Written through a temp file + rename, mode 0600 like the app's own write
 * (`rtc_host::write_private`). Returns the removed keys (empty when nothing changed).
 */
export function dropStorageFile(file, prefixes, log = () => {}) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    log(`--drop-storage: ${file} not read (${e.code ?? e.message}), nothing to drop`);
    return [];
  }
  const r = dropStorageKeys(raw, prefixes);
  if (!r.ok) {
    log(`--drop-storage: ${file} left as is: ${r.reason}`);
    return [];
  }
  if (r.text === null) {
    log(`--drop-storage: no key of ${file} starts with ${prefixes.join(", ")}`);
    return [];
  }
  const tmp = `${file}.harness-${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, r.text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    log(`--drop-storage: ${file} left as is: write failed (${e.message})`);
    return [];
  }
  log(`--drop-storage: removed ${r.dropped.length} key(s) from ${file} (${prefixes.join(", ")})`);
  return r.dropped;
}

/** Where a run's ctl socket goes: `<run>/ctl.sock`, or the temp dir when that path is too long for a unix socket. */
export function ctlSocketPath(runDir, id) {
  const p = path.join(runDir, "ctl.sock");
  return Buffer.byteLength(p) <= 100 ? p : path.join(os.tmpdir(), `radica-harness-${id}-${process.pid}.sock`);
}

/** Run one checked `ctl` command (harness-lib `ctlCommand`) on harness `h`; its result (JSON-serialisable). */
export async function execCtl(h, cmd) {
  switch (cmd?.op) {
    case "windows":
      return h.windows();
    case "shot":
      return h.screenshot(cmd.window, cmd.name);
    case "click":
      return h.click(cmd.window, cmd.x, cmd.y);
    case "type":
      return h.type(cmd.window, cmd.text);
    case "key":
      return h.key(cmd.window, ...cmd.keys);
    case "eval":
      return (await h.page(cmd.window)).eval(cmd.js);
    case "text":
      return (await h.page(cmd.window)).text(cmd.selector);
    case "wait":
      return (await h.page(cmd.window)).waitFor(cmd.selector, { timeoutMs: cmd.ms });
    case "clicksel":
      return (await h.page(cmd.window)).clickElement(cmd.selector);
    default:
      throw new HarnessError(`unknown ctl op ${cmd?.op}`);
  }
}

/** Send `cmd` to the run whose ctl socket is `socket`; resolves with its result, rejects with its error. */
export function sendCtl(socket, cmd, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socket);
    let buf = "";
    const t = setTimeout(() => (conn.destroy(), reject(new HarnessError(`no answer from the harness within ${timeoutMs / 1000} s`))), timeoutMs);
    conn.setEncoding("utf8");
    conn.on("connect", () => conn.write(JSON.stringify(cmd) + "\n"));
    conn.on("data", (d) => (buf += d));
    conn.on("error", (e) => (clearTimeout(t), reject(new HarnessError(`cannot reach the harness at ${socket}: ${e.message}`))));
    conn.on("end", () => {
      clearTimeout(t);
      let res;
      try {
        res = JSON.parse(buf);
      } catch {
        return reject(new HarnessError(`bad answer from the harness: ${buf.slice(0, 200)}`));
      }
      if (res.ok) resolve(res.result);
      else reject(new HarnessError(res.error));
    });
  });
}
