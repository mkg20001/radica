// The local Radica testnet (TASK-093): an isolated `freenet local` node on 127.0.0.1:7510 with all its state in
// <checkout>/.testnet/ (or RADICA_TESTNET_DIR), this checkout's Radica and a mock Viso published to it, test data seeded, then the desktop app
// opened on it. Never touches the real node (7509), the real fdev keys or the real Radica profile.
//   node ui/scripts/testnet.mjs [--fresh] [--no-app] [--messenger]      (npm run app:testnet / npm run testnet)
//   node ui/scripts/testnet.mjs --attach [--messenger]                   (npm run app:testnet-b)
// --attach opens a second app (instance B, its own profile .testnet/desktop-b) on the testnet a runner without --attach
// already started on the same port: it starts no node, writes nothing of A's (no node.pid, keys, build, publish, seed)
// and on every way out stops only its own app.
// Cross-platform: path.join everywhere, children spawned without a shell. The node is stopped on every way out (app
// closed, Ctrl-C, SIGTERM/SIGHUP, any failure); only a SIGKILL of this script leaves it running, and the next run says so.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  NODE_ENV_DROP,
  USAGE,
  attachPlan,
  buildConfig,
  childEnv,
  fdevEnv,
  fdevKeyTargets,
  fdevKeyToml,
  isVersionRace,
  newFdevKey,
  newPohIssuer,
  noTestnetMessage,
  parseFdevList,
  parseOptions,
  parsePublishOutput,
  seedIsCurrent,
  tailLines,
  testnetPaths,
  webUrl,
} from "./testnet-lib.mjs";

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
let cleaning = false;

function exited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

async function stopNode() {
  if (exited(node)) return;
  const gone = new Promise((r) => node.once("exit", r));
  node.kill(); // SIGTERM (TerminateProcess on Windows)
  if (await Promise.race([gone.then(() => true), sleep(10_000).then(() => false)])) return;
  say("the node did not stop within 10 s: killing it");
  node.kill("SIGKILL");
  await Promise.race([gone, sleep(5_000)]);
}

async function cleanup(code) {
  if (cleaning) return;
  cleaning = true;
  try {
    if (!exited(app)) app.kill();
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

async function buildAll(keys) {
  const issuer = JSON.parse(fs.readFileSync(P.pohKey, "utf8")).issuer;
  fs.writeFileSync(P.buildConfig, JSON.stringify(buildConfig(keys.mock, issuer), null, 2) + "\n");
  say("building Radica (testnet settings)…");
  await node22(path.join(P.ui, "node_modules", "vite", "bin", "vite.js"), ["build", "--outDir", P.radicaDist, "--emptyOutDir"], {
    cwd: P.ui,
    env: childEnv(process.env, { RADICA_TESTNET_CONFIG: P.buildConfig }),
  });
  await node22(path.join(P.ui, "scripts", "split-freenet-dist.mjs"), ["app", "--testnet", "--dist", P.radicaDist, "--out", P.webRadica]);
  await node22(path.join(P.ui, "testnet", "build.mjs"), [P.T]);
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
  const keys = await ensureKeys();
  await buildAll(keys);
  startNode();
  node.on("exit", (code, signal) => {
    if (!cleaning) {
      console.error(`[testnet] the node stopped on its own (${signal ?? `exit ${code}`}). Last lines of ${P.nodeOut}:\n${nodeLogTail()}`);
      void cleanup(1);
    }
  });
  await waitForNode();
  await publish(fdevView.names.mock, P.webMock, keys.mock);
  await publish(fdevView.names.radica, P.webRadica, keys.radica);
  const radicaUrl = webUrl(port, keys.radica);
  const mockUrl = webUrl(port, keys.mock);
  const res = await probe(radicaUrl, 30_000);
  if (res.status !== 200) throw new Fail(`the node does not serve Radica at ${radicaUrl} (${res.status ?? res.error?.message})`);
  await seed(radicaUrl, keys.radica);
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
