// The local Radica testnet (TASK-093): an isolated `freenet local` node on 127.0.0.1:7510 with all its state in
// <checkout>/.testnet/ (or RADICA_TESTNET_DIR), this checkout's Radica and a mock Viso published to it, test data seeded, then the desktop app
// opened on it. Never touches the real node (7509), the real fdev keys or the real Radica profile.
//   node ui/scripts/testnet.mjs [--fresh] [--no-app] [--messenger] [--fedlink | --no-fedlink]   (npm run app:testnet / npm run testnet)
//   node ui/scripts/testnet.mjs --attach [--messenger]                   (npm run app:testnet-b)
// --attach opens a second app (instance B, its own profile .testnet/desktop-b) on the testnet a runner without --attach
// already started on the same port: it starts no node, writes nothing of A's (no node.pid, keys, build, publish, seed)
// and on every way out stops only its own app.
// fedlink (TASK-105; on by default since TASK-102, --no-fedlink or RADICA_TESTNET_FEDLINK=0 turns it off): a local fedlink
// bridge (approval mode "allow": requests are carried out at once) and a GoToSocial on loopback, best-effort: whatever
// fails, the testnet runs on and <state>/fedlink/status.json says why. Missing tools (outside `nix run .#desktop-testnet` /
// `nix develop .#testnet`) or a clash of the default fedlink ports give one line and a build without a bridge (Identity →
// Fediverse says so). Order: keys → node → bridge (its key, approval mode) → build (with the bridge) → publish → seed →
// the bridge mirrors the directory log → GoToSocial with gerda. A failure before the build: no bridge in the build, the
// bridge stopped. A failure after it ("partly off"): GoToSocial stopped, the bridge the build points at keeps running
// (status.json `{ ok: false, reason, bridge }`). Stopped at exit: bridge, GTS, node.
// Cross-platform: path.join everywhere, children spawned without a shell. The node is stopped on every way out (app
// closed, Ctrl-C, SIGTERM/SIGHUP, any failure); only a SIGKILL of this script leaves it running, and the next run says so.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  CLOVER_PINS_FILE,
  FEDLINK_SOURCE,
  bridgeLogProblem,
  GERDA,
  NODE_ENV_DROP,
  USAGE,
  attachPlan,
  buildConfig,
  childEnv,
  cloverPinProblem,
  fdevEnv,
  fdevKeyTargets,
  fdevKeyToml,
  fedlinkDomain,
  fedlinkStatus,
  fedlinkToml,
  fedlinkToolsMissingText,
  gtsConfigYaml,
  gtsWebDir,
  isVersionRace,
  newFdevKey,
  newPohIssuer,
  noTestnetMessage,
  parseFdevList,
  parseOptions,
  parseCloverPins,
  parsePublishOutput,
  radicaWasmHashes,
  seedIsCurrent,
  tailLines,
  testnetPaths,
  webUrl,
} from "./testnet-lib.mjs";
import { adminUrl, bridgeUrl, ensureApprovalMode, ensureRadicaSource, syncNow, waitForBridge, waitForMirror } from "../testnet/fedlink/bridge.mjs";
import { GtsSignInError, gtsApi, gtsUrl, resolveAccount, seedGerda, waitForGts } from "../testnet/fedlink/gts.mjs";

const root = path.resolve(import.meta.dirname, "..", "..");
const say = (msg) => console.log(`[testnet] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Fail extends Error {}

let opts;
try {
  opts = parseOptions(process.argv.slice(2), process.env);
} catch (e) {
  console.error(`[testnet] ${e.message}`);
  process.exit(1);
}
if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}
// RADICA_TESTNET_DIR (opts.dir) moves the whole state dir; unset, it is <checkout>/.testnet
const P = testnetPaths(root, opts.dir);

const FREENET = process.env.FREENET_BIN || "freenet";
const FDEV = process.env.FDEV_BIN || "fdev";
const port = opts.port;
const fdevView = { env: fdevEnv(process.platform, P.T, process.env), ...fdevKeyTargets(process.platform, P.T, process.env, root) };
const fdevChildEnv = childEnv(process.env, fdevView.env, NODE_ENV_DROP);

// ---- cleanup: once, from every way out ----
let node = null;
let app = null;
let bridge = null; // fedlink-bridge (fedlink on)
let gts = null; // gotosocial (fedlink on)
let cleaning = false;

function exited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

/** SIGTERM, then SIGKILL after 10 s. */
async function stopChild(child, name) {
  if (exited(child)) return;
  child.expectedStop = true;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill(); // SIGTERM (TerminateProcess on Windows)
  if (await Promise.race([gone.then(() => true), sleep(10_000).then(() => false)])) return;
  say(`${name} did not stop within 10 s: killing it`);
  child.kill("SIGKILL");
  await Promise.race([gone, sleep(5_000)]);
}

const stopNode = () => stopChild(node, "the node");

/** Stop GoToSocial if this runner started it. */
async function stopGts() {
  if (gts && !exited(gts)) {
    await stopChild(gts, "GoToSocial");
    say("GoToSocial stopped");
  }
}

/** Stop the fedlink processes this runner started: the bridge, then GoToSocial. */
async function stopFedlink() {
  if (bridge && !exited(bridge)) {
    await stopChild(bridge, "the fedlink bridge");
    say("fedlink bridge stopped");
  }
  if (gts && !exited(gts)) {
    await stopChild(gts, "GoToSocial");
    say("GoToSocial stopped");
  }
}

async function cleanup(code) {
  if (cleaning) return;
  cleaning = true;
  try {
    if (!exited(app)) app.kill();
    await stopFedlink().catch((e) => say(`stopping fedlink: ${e.message}`));
    if (node) {
      say("stopping the testnet node…");
      await stopNode();
      fs.rmSync(P.nodePid, { force: true });
      say(`node stopped (port ${port} free)`);
    }
  } finally {
    process.exit(code);
  }
}

for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  try {
    process.on(sig, () => {
      if (!cleaning) console.log("");
      void cleanup(code);
    });
  } catch {} // a signal this platform does not have
}
process.on("uncaughtException", (e) => {
  console.error(`[testnet] ${e?.stack ?? e}`);
  void cleanup(1);
});
process.on("unhandledRejection", (e) => {
  console.error(`[testnet] ${e?.stack ?? e}`);
  void cleanup(1);
});

// ---- children ----

/** Run a command to the end; `{ code, stdout, stderr }`. ENOENT → code null with `missing`. */
function runCapture(cmd, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(cmd, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], ...options });
    } catch (e) {
      return resolve({ code: null, stdout, stderr: String(e?.message ?? e), missing: e?.code === "ENOENT" });
    }
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", (e) => resolve({ code: null, stdout, stderr: stderr + String(e?.message ?? e), missing: e?.code === "ENOENT" }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Run a command with its output shown; fails with `what` on a nonzero exit. */
function runShown(what, cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { shell: false, windowsHide: true, stdio: "inherit", ...options });
    child.on("error", (e) => reject(new Fail(`${what}: ${e.message}`)));
    child.on("close", (code, signal) => (code === 0 ? resolve() : reject(new Fail(`${what} failed (${signal ?? `exit ${code}`})`))));
  });
}

const node22 = (script, args, options) => runShown(path.basename(script), process.execPath, [script, ...args], options);

// ---- steps ----

async function checkTools() {
  for (const [bin, hint] of [
    [FREENET, `freenet not found (PATH or FREENET_BIN). Install it: https://freenet.org/quickstart/`],
    [FDEV, `fdev not found (PATH or FDEV_BIN). Install it: cargo install fdev`],
  ]) {
    const r = await runCapture(bin, ["--version"], { env: childEnv(process.env, {}, NODE_ENV_DROP) });
    if (r.code !== 0) throw new Fail(r.missing ? hint : `${hint}\n  (${bin} --version: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`})`);
    say(r.stdout.trim().split(/\r?\n/)[0] || bin);
  }
}

async function probe(url, ms = 2000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return { status: res.status, text: await res.text().catch(() => "") };
  } catch (e) {
    return { error: e };
  }
}

async function checkPortFree() {
  const r = await probe(`http://127.0.0.1:${port}/v1/version`);
  const refused = r.error && (r.error.cause?.code === "ECONNREFUSED" || /ECONNREFUSED/.test(String(r.error.cause ?? r.error)));
  if (refused) return;
  let pid = "";
  try {
    pid = fs.readFileSync(P.nodePid, "utf8").trim();
  } catch {}
  throw new Fail(
    `something already answers on 127.0.0.1:${port}` +
      (pid ? ` (a testnet node left from an earlier run? its pid was ${pid}; stop it, then run again)` : "") +
      `. Set RADICA_TESTNET_PORT to use another port.`
  );
}

function freshStart() {
  if (!opts.fresh) return;
  say(`--fresh: wiping ${P.T}`);
  fs.rmSync(P.T, { recursive: true, force: true });
  if (fdevView.outside)
    for (const name of Object.values(fdevView.names)) fs.rmSync(path.join(fdevView.dir, `${name}.toml`), { force: true });
}

function makeLayout() {
  for (const d of [P.T, P.node, P.nodeData, P.nodeConfig, P.nodeLogs, P.keys, P.build, P.web, P.seed, P.desktop]) fs.mkdirSync(d, { recursive: true });
}

const writeSecret = (file, text) => fs.writeFileSync(file, text, { mode: 0o600 });

async function ensureKeys() {
  for (const file of [P.radicaKey, P.mockKey])
    if (!fs.existsSync(file)) {
      const k = newFdevKey();
      writeSecret(file, fdevKeyToml(k.seed, k.pub));
      say(`new fdev key ${path.relative(root, file)}`);
    }
  if (!fs.existsSync(P.pohKey)) {
    writeSecret(P.pohKey, JSON.stringify(newPohIssuer(), null, 2) + "\n");
    say(`new test PoH issuer ${path.relative(root, P.pohKey)}`);
  }
  // fdev reads keys only from its config dir: give it a copy there (inside .testnet/, except on Windows)
  fs.mkdirSync(fdevView.dir, { recursive: true });
  for (const [which, src] of [["radica", P.radicaKey], ["mock", P.mockKey]]) {
    const dst = path.join(fdevView.dir, `${fdevView.names[which]}.toml`);
    const text = fs.readFileSync(src, "utf8");
    if (fdevView.outside && fs.existsSync(dst)) {
      if (fs.readFileSync(dst, "utf8") !== text) throw new Fail(`${dst} exists with another key: not overwriting it (remove it if it is an old testnet key of this checkout)`);
      continue;
    }
    writeSecret(dst, text);
    if (fdevView.outside) say(`note: fdev on Windows reads keys only from ${fdevView.dir}; wrote the testnet key ${path.basename(dst)} there (the one testnet file outside .testnet/)`);
  }
  const r = await runCapture(FDEV, ["website", "list"], { env: fdevChildEnv });
  if (r.code !== 0) throw new Fail(`fdev website list failed: ${(r.stderr || r.stdout).trim()}`);
  const listed = parseFdevList(r.stdout);
  const keys = { radica: listed[fdevView.names.radica], mock: listed[fdevView.names.mock] };
  if (!keys.radica || !keys.mock) throw new Fail(`fdev does not list the testnet keys (${Object.values(fdevView.names).join(", ")}) in ${fdevView.dir}:\n${r.stdout}`);
  return keys;
}

async function buildAll(keys, fedlink = null) {
  const issuer = JSON.parse(fs.readFileSync(P.pohKey, "utf8")).issuer;
  // with --fedlink (and a bridge that started): the local bridge's domain and key, never the production bridge
  fs.writeFileSync(P.buildConfig, JSON.stringify(buildConfig(keys.mock, issuer, fedlink), null, 2) + "\n");
  say("building Radica (testnet settings)…");
  await node22(path.join(P.ui, "node_modules", "vite", "bin", "vite.js"), ["build", "--outDir", P.radicaDist, "--emptyOutDir"], {
    cwd: P.ui,
    env: childEnv(process.env, { RADICA_TESTNET_CONFIG: P.buildConfig }),
  });
  await node22(path.join(P.ui, "scripts", "split-freenet-dist.mjs"), ["app", "--testnet", "--dist", P.radicaDist, "--out", P.webRadica]);
  await node22(path.join(P.ui, "testnet", "build.mjs"), [P.T]);
}

// ---- fedlink (TASK-105, on by default since TASK-102): best-effort ----

const FEDLINK_BRIDGE = process.env.FEDLINK_BRIDGE_BIN || "fedlink-bridge";
const GOTOSOCIAL = process.env.GOTOSOCIAL_BIN || "gotosocial";
const FL = opts.fedlink; // { base, bridge, admin, gts } or undefined

/** Why fedlink goes off. `line`: the whole line to print in place of `fedlink off: <message>` (missing tools). */
class FedlinkOff extends Error {
  constructor(message, line = undefined) {
    super(message);
    this.line = line;
  }
}

function writeFedlinkStatus(ok, fields, extra = undefined) {
  fs.mkdirSync(P.fedlink, { recursive: true });
  fs.writeFileSync(P.fedlinkStatus, JSON.stringify(fedlinkStatus(ok, fields, extra), null, 2) + "\n");
}

/** Turn fedlink off for this run: status.json says why, its processes stop, the testnet goes on. */
async function fedlinkOff(reason, line = undefined) {
  say(line ?? `fedlink off: ${reason}`);
  writeFedlinkStatus(false, reason);
  await stopFedlink().catch(() => {});
  return null;
}

/** After the build carries the bridge: GoToSocial stops, the bridge keeps running (the build points at it; cleanup stops
 *  it at exit), status.json `{ ok: false, reason, bridge }`. A bridge that is gone already: fedlink off as before. */
async function fedlinkPartlyOff(reason, flConfig) {
  if (!bridge || exited(bridge)) return fedlinkOff(reason);
  // the note first: a reason may end in a log tail
  say(`fedlink partly off, the bridge keeps running (claims work, GoToSocial does not): ${reason}`);
  writeFedlinkStatus(false, reason, { bridge: { domain: flConfig.domain, key: flConfig.bridgeKey, url: bridgeUrl(FL), admin: adminUrl(FL) } });
  await stopGts().catch(() => {});
  return null;
}

/** Resolve `bin` on PATH (or as given) to its real file, or null. */
function resolveBin(bin) {
  const candidates = bin.includes(path.sep) ? [bin] : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, bin));
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return fs.realpathSync(c);
    } catch {}
  }
  return null;
}

async function portBusy(p) {
  const r = await probe(`http://127.0.0.1:${p}/`, 1000);
  return !(r.error && /ECONNREFUSED/.test(String(r.error.cause?.code ?? r.error.cause ?? r.error)));
}

/** Before anything starts: the clover pins, the tools, GoToSocial's web dir, free ports. → `{ gtsBin, webDir }` or throws FedlinkOff. */
async function fedlinkPreflight() {
  let pins;
  try {
    pins = parseCloverPins(fs.readFileSync(path.join(root, CLOVER_PINS_FILE), "utf8"));
  } catch (e) {
    throw new FedlinkOff(`${CLOVER_PINS_FILE}: ${e.message}`);
  }
  const problem = cloverPinProblem(await radicaWasmHashes(P.ui), pins);
  if (problem) throw new FedlinkOff(problem);
  const missing = [];
  for (const [bin, env] of [[FEDLINK_BRIDGE, "FEDLINK_BRIDGE_BIN"], [GOTOSOCIAL, "GOTOSOCIAL_BIN"]]) {
    const r = await runCapture(bin, ["--version"]);
    if (r.code !== 0) missing.push(`${bin} (${env}${r.missing ? "" : `: --version exited ${r.code}`})`);
    else say(r.stdout.trim().split(/\r?\n/)[0] || bin);
  }
  if (missing.length) {
    const line = fedlinkToolsMissingText(missing);
    throw new FedlinkOff(line.replace(/^fedlink off: /, ""), line);
  }
  const gtsBin = resolveBin(GOTOSOCIAL);
  const webDir = gtsWebDir(gtsBin ?? GOTOSOCIAL, process.env);
  if (!fs.existsSync(path.join(webDir, "template"))) throw new FedlinkOff(`GoToSocial's web templates are not in ${webDir} (set GOTOSOCIAL_WEB_DIR)`);
  for (const [what, p] of [["bridge", FL.bridge], ["bridge admin", FL.admin], ["GoToSocial", FL.gts]])
    if (await portBusy(p)) throw new FedlinkOff(`the fedlink ${what} port 127.0.0.1:${p} is in use (set RADICA_TESTNET_FEDLINK_PORT)`);
  return { gtsBin: gtsBin ?? GOTOSOCIAL, webDir };
}

function spawnLogged(cmd, args, outFile, label, env) {
  const out = fs.openSync(outFile, "a");
  fs.writeSync(out, `\n--- ${new Date().toISOString()} testnet runner starts ${label}\n`);
  const child = spawn(cmd, args, {
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32", // as the node: a terminal Ctrl-C reaches only this script
    stdio: ["ignore", out, out],
    env,
  });
  fs.closeSync(out);
  child.on("error", (e) => say(`${label}: ${e.message}`));
  child.on("exit", (code, signal) => {
    if (!cleaning && !child.expectedStop) say(`${label} stopped on its own (${signal ?? `exit ${code}`}); see ${shown(outFile)}`);
  });
  return child;
}

/** A path as shown: relative to the checkout when inside it. */
const shown = (file) => {
  const rel = path.relative(root, file);
  return rel.startsWith("..") || path.isAbsolute(rel) ? file : rel;
};

const logTail = (file) => {
  try {
    return tailLines(fs.readFileSync(file, "utf8"), 15);
  } catch {
    return "(no output)";
  }
};

/** After the node is up: write fedlink.toml, start the bridge, read its key, set its approval mode to "allow" (TASK-102:
 *  nothing waits on an admin). → `{ domain, bridgeKey }` or throws FedlinkOff. */
async function startBridge(keys) {
  for (const d of [P.fedlinkBridge, P.fedlinkPortal]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(P.ui, "testnet", "fedlink", "portal-stub", "index.html"), path.join(P.fedlinkPortal, "index.html"));
  fs.writeFileSync(P.fedlinkToml, fedlinkToml({ ports: FL, nodePort: port, database: P.fedlinkDb, portal: P.fedlinkPortal, radicaKey: keys.radica }));
  say(`starting the fedlink bridge on http://${fedlinkDomain(FL)} (admin 127.0.0.1:${FL.admin})…`);
  bridge = spawnLogged(FEDLINK_BRIDGE, ["-c", P.fedlinkToml], P.bridgeOut, "the fedlink bridge", childEnv(process.env, { RUST_LOG: process.env.RUST_LOG || "info" }, NODE_ENV_DROP));
  let flConfig;
  try {
    const status = await waitForBridge(adminUrl(FL), { alive: () => !exited(bridge) });
    say(`fedlink bridge up: ${status.domain}, key ${status.bridge_key}`);
    flConfig = { domain: fedlinkDomain(FL), bridgeKey: status.bridge_key };
  } catch (e) {
    throw new FedlinkOff(`${e.message}. Last lines of ${shown(P.bridgeOut)}:\n${logTail(P.bridgeOut)}`);
  }
  try {
    const a = await ensureApprovalMode(adminUrl(FL));
    say(`fedlink approval mode: ${a.mode}${a.changed ? " (set)" : " (already)"}${a.approved ? `, ${a.approved} waiting requests approved` : ""}`);
  } catch (e) {
    throw new FedlinkOff(`setting the bridge's approval mode: ${e.message}`);
  }
  return flConfig;
}

async function startGts(pre) {
  for (const d of [P.fedlinkGts, P.gtsStorage]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(P.gtsConfig, gtsConfigYaml({ port: FL.gts, db: P.gtsDb, storage: P.gtsStorage, webDir: pre.webDir }));
  say(`starting GoToSocial on ${gtsUrl(FL)}…`);
  gts = spawnLogged(pre.gtsBin, ["--config-path", P.gtsConfig, "server", "start"], P.gtsOut, "GoToSocial", childEnv(process.env, { GIN_MODE: "release" }));
  try {
    await waitForGts(gtsUrl(FL), { alive: () => !exited(gts) });
  } catch (e) {
    throw new FedlinkOff(`${e.message}. Last lines of ${shown(P.gtsOut)}:\n${logTail(P.gtsOut)}`);
  }
}

/** After seeding: the bridge mirrors the directory log, GoToSocial runs with gerda. → status.json ok, or throws FedlinkOff. */
async function finishFedlink(pre, flConfig, radicaUrl) {
  const t0 = Date.now();
  const d = await runCapture(process.execPath, [P.seedBundle, "--directory-id"], { env: childEnv(process.env, { RADICA_WEB_URL: radicaUrl }) });
  const directory = d.stdout.trim();
  if (d.code !== 0 || !directory) throw new FedlinkOff(`the seed bundle gave no directory log id: ${(d.stderr || d.stdout).trim()}`);
  const admin = adminUrl(FL);
  try {
    const how = await ensureRadicaSource(admin, directory);
    say(`fedlink source ${FEDLINK_SOURCE} (${directory}): ${how}`);
  } catch (e) {
    throw new FedlinkOff(e.message);
  }
  await syncNow(admin);
  await startGts(pre);
  const seedOnce = () => seedGerda({ bin: pre.gtsBin, config: P.gtsConfig, base: gtsUrl(FL), tokenFile: P.gtsToken, passwordFile: P.gtsPassword, log: say });
  let gerda;
  try {
    gerda = await seedOnce();
  } catch (e) {
    if (!(e instanceof GtsSignInError)) throw new FedlinkOff(`seeding GoToSocial: ${e.message}`);
    say(`${e.message}: wiping GoToSocial's state and trying once more`);
    await stopChild(gts, "GoToSocial");
    fs.rmSync(P.fedlinkGts, { recursive: true, force: true });
    await startGts(pre);
    try {
      gerda = await seedOnce();
    } catch (e2) {
      throw new FedlinkOff(`seeding GoToSocial: ${e2.message}`);
    }
  }
  say(`GoToSocial: @${GERDA.username}@localhost:${FL.gts} ready (unlocked)`);
  // the open risk (TASK-105 reality check 2, 12): GTS is Go; can it reach the extractor subdomain radica.localhost:<b>?
  // The source's group account lives there as soon as the bridge has read the directory log.
  const group = `@${FEDLINK_SOURCE}@${FEDLINK_SOURCE}.${flConfig.domain}`;
  const api = gtsApi(gtsUrl(FL), gerda.token);
  let found = null;
  let why = "";
  for (const end = Date.now() + 90_000; !found && Date.now() < end; ) {
    found = await resolveAccount(api, group).catch((e) => ((why = e.message), null));
    if (!found) await sleep(3000);
  }
  if (!found) {
    const dns = /no such host|lookup .*localhost/i.test(`${why}\n${logTail(P.gtsOut)}`);
    throw new FedlinkOff(
      dns
        ? `GoToSocial cannot resolve ${FEDLINK_SOURCE}.localhost (the bridge's extractor subdomain): Go's own resolver does not map *.localhost to loopback. ` +
            `It works where GoToSocial's cgo resolver uses glibc's myhostname (NixOS) or /etc/resolv.conf points at systemd-resolved (127.0.0.53 maps *.localhost)`
        : `GoToSocial could not resolve the bridge's account ${group}${why ? ` (${why})` : ""}. Last lines of ${shown(P.gtsOut)}:\n${logTail(P.gtsOut)}`
    );
  }
  say(`GoToSocial resolves ${group} (WebFinger and actor over http on the extractor subdomain) after ${Math.round((Date.now() - t0) / 1000)} s`);
  const bridgeLog = () => {
    try {
      const text = fs.readFileSync(P.bridgeOut, "utf8");
      return text.slice(text.lastIndexOf("testnet runner starts the fedlink bridge")); // this run's part only
    } catch {
      return "";
    }
  };
  let mirrored;
  try {
    mirrored = await waitForMirror(admin, { alive: () => !exited(bridge), problem: () => bridgeLogProblem(bridgeLog()) });
  } catch (e) {
    throw new FedlinkOff(bridgeLogProblem(bridgeLog()) ?? `${e.message}. Last lines of ${shown(P.bridgeOut)}:\n${logTail(P.bridgeOut)}`);
  }
  say(`fedlink mirrors ${mirrored.length} personas (${mirrored.slice(0, 3).join(", ")}${mirrored.length > 3 ? ", …" : ""}) in ${Math.round((Date.now() - t0) / 1000)} s`);
  writeFedlinkStatus(true, {
    bridge: { domain: flConfig.domain, key: flConfig.bridgeKey, url: bridgeUrl(FL), admin, ports: FL, source: FEDLINK_SOURCE, directory, mirrored },
    gts: { url: gtsUrl(FL), port: FL.gts, config: P.gtsConfig },
    gerda: { handle: `@${GERDA.username}@localhost:${FL.gts}`, acct: gerda.account.acct, url: gerda.account.url, id: gerda.account.id, tokenFile: P.gtsToken },
  });
  console.log(`\n  fedlink bridge:    ${bridgeUrl(FL)} (key ${flConfig.bridgeKey})\n  GoToSocial:        ${gtsUrl(FL)} (@${GERDA.username}@localhost:${FL.gts})\n`);
}

/** Run a fedlink step; a FedlinkOff turns fedlink off (status.json, its processes stopped) and resolves null. With
 *  `keepBridge` (the build's `{ domain, bridgeKey }`: a step after the build) only partly: the bridge keeps running. */
async function fedlinkStep(fn, keepBridge = null) {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof FedlinkOff)) throw e;
    return keepBridge ? fedlinkPartlyOff(e.message, keepBridge) : fedlinkOff(e.message, e.line);
  }
}

function startNode() {
  const out = fs.openSync(P.nodeOut, "a");
  fs.writeSync(out, `\n--- ${new Date().toISOString()} testnet runner starts the node on ${port}\n`);
  node = spawn(
    FREENET,
    ["local", "--ws-api-address", "127.0.0.1", "--ws-api-port", String(port), "--data-dir", P.nodeData, "--config-dir", P.nodeConfig, "--log-dir", P.nodeLogs, "--disable-auto-update"],
    {
      shell: false,
      windowsHide: true,
      // POSIX: its own process group, so a Ctrl-C in the terminal reaches only this script, which stops the node in order
      detached: process.platform !== "win32",
      stdio: ["ignore", out, out],
      env: childEnv(process.env, { FREENET_TELEMETRY_ENABLED: "false" }, NODE_ENV_DROP),
    }
  );
  fs.closeSync(out);
  node.on("error", (e) => say(`node: ${e.message}`));
  fs.writeFileSync(P.nodePid, `${node.pid ?? ""}\n`);
}

const nodeLogTail = () => {
  try {
    return tailLines(fs.readFileSync(P.nodeOut, "utf8"), 20);
  } catch {
    return "(no node output)";
  }
};

async function waitForNode() {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (exited(node)) throw new Fail(`the node exited (${node.signalCode ?? `exit ${node.exitCode}`}) before answering. Last lines of ${P.nodeOut}:\n${nodeLogTail()}`);
    const r = await probe(`http://127.0.0.1:${port}/v1/version`, 1000);
    if (r.status === 200) return say(`node up on 127.0.0.1:${port} (${r.text.trim()})`);
    await sleep(250);
  }
  throw new Fail(`the node did not answer on ${port} within 60 s. Last lines of ${P.nodeOut}:\n${nodeLogTail()}`);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function publish(name, dir, expectKey) {
  const published = readJson(P.published, {});
  const verb = published[name] ? "update" : "publish";
  const args = ["--port", String(port), "website", verb, "--key", name, dir, "--timeout", "120"];
  for (let attempt = 1; ; attempt++) {
    say(`fdev website ${verb} ${name}…`);
    const r = await runCapture(FDEV, args, { env: fdevChildEnv });
    if (r.code === 0) {
      const res = parsePublishOutput(r.stdout + r.stderr);
      if (!res) throw new Fail(`fdev website ${verb} ${name}: no "Publishing website as contract" line in its output:\n${r.stdout}${r.stderr}`);
      if (res.key !== expectKey) throw new Fail(`fdev published ${name} as ${res.key}, but its key is ${expectKey}`);
      fs.writeFileSync(P.published, JSON.stringify({ ...published, [name]: { key: res.key, version: res.version } }, null, 2) + "\n");
      return res;
    }
    if (attempt === 1 && isVersionRace(r.stderr + r.stdout)) {
      await sleep(1100); // fdev's version is unix seconds: the same second as the last publish is refused
      continue;
    }
    throw new Fail(`fdev website ${verb} ${name} failed (exit ${r.code}):\n${(r.stderr || r.stdout).trim()}`);
  }
}

async function seed(radicaUrl, radicaKey) {
  const v = await runCapture(process.execPath, [P.seedBundle, "--seed-version"]);
  const version = Number(v.stdout.trim());
  if (v.code !== 0 || !Number.isInteger(version)) throw new Fail(`the seed bundle does not run: ${(v.stderr || v.stdout).trim()}`);
  const marker = readJson(P.seedMarker, null);
  if (!opts.fresh && seedIsCurrent(marker, radicaKey, version)) {
    const c = marker.counts ?? {};
    say(`already seeded (${marker.at}): ${c.personas} personas, ${c.posts} posts, ${c.comments} comments, ${c.likes} likes, ${c.follows} follows, ${c.communities} community, ${c.poh} PoH`);
    return;
  }
  say("seeding…");
  try {
    await node22(P.seedBundle, ["--out", P.seed], {
      env: childEnv(process.env, { RADICA_WEB_URL: radicaUrl, RADICA_TESTNET_POH_KEY: P.pohKey, RADICA_NO_MESH: "1" }, ["RADICA_HOME"]),
    });
  } catch {
    throw new Fail(`seeding failed: see the chat.log of the step named above (in ${P.seed}); re-run (idempotent) or --fresh`);
  }
}

/** Open the desktop app on the testnet. `profileDir`: A's `.testnet/desktop`, or B's `.testnet/desktop-b` with
 *  `instance` "b" when attached (its own delegate instance and title, read by the desktop as RADICA_TESTNET_INSTANCE). */
function runApp(radicaUrl, mockUrl, profileDir = P.desktop, instance = undefined) {
  const args = ["run", "--manifest-path", path.join(root, "apps", "Cargo.toml"), "-p", "radica-desktop", ...(opts.messenger ? ["--bin", "radica-messenger"] : [])];
  say(`opening the desktop app${instance ? ` (instance ${instance.toUpperCase()}, profile ${path.relative(root, profileDir)})` : ""} on ${radicaUrl}`);
  app = spawn("cargo", args, {
    shell: false,
    windowsHide: false,
    stdio: "inherit",
    cwd: root,
    env: childEnv(process.env, {
      RADICA_WEB_URL: radicaUrl,
      RADICA_TESTNET_VISO_URL: mockUrl,
      RADICA_PROFILE_DIR: profileDir,
      // B sets it; A drops one inherited from the shell (A is always the default instance)
      RADICA_TESTNET_INSTANCE: instance,
    }),
  });
  app.on("error", (e) => {
    console.error(`[testnet] cargo: ${e.message}${e.code === "ENOENT" ? " (install Rust: https://rustup.rs, or use --no-app)" : ""}`);
    void cleanup(1);
  });
  app.on("exit", (code, signal) => {
    say(`app closed (${signal ?? `exit ${code}`})`);
    void cleanup(signal ? 1 : code ?? 1);
  });
}

/** Whether `.testnet/node.pid` names a live process (another user's process counts: EPERM). */
function nodePidAlive() {
  let pid;
  try {
    pid = Number(fs.readFileSync(P.nodePid, "utf8").trim());
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/** --attach: check that A's testnet runs, then open app B. Reads published.json and node.pid, writes only B's profile dir. */
async function attach() {
  say(`checkout ${root}, state ${P.T}, port ${port}, attaching (instance B)`);
  const plan = attachPlan(P, readJson(P.published, null), port, fdevView.names);
  const miss = (why) => new Fail(`${noTestnetMessage(port)}\n  (${why})`);
  if (!plan.ok) throw miss(plan.reason);
  if (!nodePidAlive()) throw miss(`${P.nodePid} does not name a running node`);
  const v = await probe(`http://127.0.0.1:${port}/v1/version`);
  if (v.status !== 200) throw miss(`nothing answers /v1/version on 127.0.0.1:${port}: ${v.status ?? v.error?.cause?.code ?? v.error?.message}`);
  const res = await probe(plan.radicaUrl, 30_000);
  if (res.status !== 200) throw miss(`the node does not serve Radica at ${plan.radicaUrl} (${res.status ?? res.error?.message})`);
  say(`testnet node up on 127.0.0.1:${port} (${v.text.trim()}); it keeps running when this app closes`);
  fs.mkdirSync(plan.profileDir, { recursive: true });
  console.log(`\n  Radica (testnet B):  ${plan.radicaUrl}\n  Mock Viso:           ${plan.mockUrl}\n`);
  runApp(plan.radicaUrl, plan.mockUrl, plan.profileDir, plan.instance);
}

async function main() {
  if (opts.attach) return attach();
  say(`checkout ${root}, state ${P.T}, port ${port}${opts.fresh ? ", fresh" : ""}`);
  await checkTools();
  await checkPortFree();
  freshStart();
  makeLayout();
  fs.rmSync(P.fedlinkStatus, { force: true }); // an old run's verdict never stands for this one
  // default mode with a fedlink port clash (parseOptions): fedlink off, the testnet runs on
  if (opts.fedlinkSkip) await fedlinkOff(opts.fedlinkSkip);
  const keys = await ensureKeys();
  // fedlink on: the node first (the bridge needs it), the bridge's key goes into the build
  let pre = FL ? await fedlinkStep(fedlinkPreflight) : null;
  if (!pre) await buildAll(keys);
  startNode();
  node.on("exit", (code, signal) => {
    if (!cleaning) {
      console.error(`[testnet] the node stopped on its own (${signal ?? `exit ${code}`}). Last lines of ${P.nodeOut}:\n${nodeLogTail()}`);
      void cleanup(1);
    }
  });
  await waitForNode();
  let flConfig = null;
  if (pre) {
    flConfig = await fedlinkStep(() => startBridge(keys));
    if (!flConfig) pre = null;
    await buildAll(keys, flConfig);
  }
  await publish(fdevView.names.mock, P.webMock, keys.mock);
  await publish(fdevView.names.radica, P.webRadica, keys.radica);
  const radicaUrl = webUrl(port, keys.radica);
  const mockUrl = webUrl(port, keys.mock);
  const res = await probe(radicaUrl, 30_000);
  if (res.status !== 200) throw new Fail(`the node does not serve Radica at ${radicaUrl} (${res.status ?? res.error?.message})`);
  await seed(radicaUrl, keys.radica);
  // after the build: a failure stops GoToSocial only, the bridge the build points at keeps running
  if (pre) await fedlinkStep(() => finishFedlink(pre, flConfig, radicaUrl), flConfig);
  console.log(`\n  Radica (testnet):  ${radicaUrl}\n  Mock Viso:         ${mockUrl}\n`);
  if (opts.noApp) {
    say("node running; Ctrl-C stops it");
    return; // the node child keeps this process alive until Ctrl-C (or it stops on its own)
  }
  runApp(radicaUrl, mockUrl);
}

main().catch((e) => {
  console.error(`[testnet] ${e instanceof Fail ? e.message : e?.stack ?? e}`);
  void cleanup(1);
});
