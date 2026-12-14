// End-to-end test of the Matrix bridge (TASK-100): bridge-matrix/ against a real, throwaway continuwuity and the harness
// testnet, no display. `npm run e2e:matrix [-- --fresh]` inside `nix develop .#e2e`; the `e2e-matrix` step of ci:e2e.
// Order: preflight, testnet runner (.testnet-harness/testnet on RADICA_HARNESS_PORT), continuwuity on 127.0.0.1
// (federation off, registration only with a random token), Matrix users and rooms, a persona driver as Alice (groups,
// bridge key added), the bridge, then the checks of the spec's Plan. Teardown runs on every way out. Artifacts:
// .testnet-harness/matrix/runs/<run>/ (logs, room views, result.json), scrubbed of tokens and passwords; the state
// (homeserver DB, bridge key, driver store) is wiped. The pure parts are in matrix-e2e-lib.mjs.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { HARNESS_DEFAULT_PORT, harnessPort, runId } from "./harness-lib.mjs";
import {
  E2E_POLL_MS,
  MATRIX_E2E_USAGE,
  MATRIX_SERVER_NAME,
  MATRIX_USERS,
  appPathOf,
  bridgeEnv,
  bridgeLog,
  continuwuityConfig,
  continuwuityEnv,
  encodeDriverRequest,
  expectedInbound,
  findLeaks,
  freenetWsUrl,
  matrixE2ePaths,
  matrixPort,
  outboundBodies,
  parseDriverReply,
  parseMatrixE2eArgs,
  quietWindowMs,
  redact,
  registerBody,
  secretValues,
} from "./matrix-e2e-lib.mjs";
import { scrubDir } from "./scrub.mjs";
import { CHECKOUT_ROOT, REAL_NODE_PORT, DEFAULT_PORT, attachPlan, childEnv, fdevKeyTargets, testnetPaths } from "./testnet-lib.mjs";

const root = CHECKOUT_ROOT;
const id = runId();
const M = matrixE2ePaths(root, id);
const T = testnetPaths(root, M.testnet);
const t0 = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

// every secret this run makes; nothing prints them, and the run dir is scrubbed of them at the end
const secrets = {};
const clean = (t) => redact(t, secretValues(secrets));
const say = (m) => console.log(`[matrix-e2e] ${clean(m)}`);
const rel = (p) => path.relative(root, p);

class Refused extends Error {}
class CheckFailed extends Error {}

let opts;
try {
  opts = parseMatrixE2eArgs(process.argv.slice(2));
} catch (e) {
  console.error(`[matrix-e2e] ${e.message}`);
  process.exit(2);
}
if (opts.help) {
  console.log(MATRIX_E2E_USAGE);
  process.exit(0);
}

// ---- state shared with teardown ----
const checks = [];
const ids = { run: id };
const views = { matrix: null, radica: null };
const procs = {}; // runner, homeserver, driver, bridge: { child, exited: Promise }
const streams = []; // log write streams, flushed before the leak check reads the files
let interrupted = null;
let tearingDown = null;
let viewCtx = null; // { G, R, mxTester } once both sides exist, for the views of a failed run

/** Record a check; a failed one ends the run (teardown still runs). */
function check(cid, ok, detail = "") {
  const entry = { id: cid, ok: !!ok, detail: clean(String(detail)) };
  checks.push(entry);
  say(`${ok ? "ok  " : "FAIL"} ${cid}${detail ? `: ${entry.detail}` : ""}`);
  if (!ok) throw new CheckFailed(`${cid}: ${entry.detail}`);
}

/** `fn()` until it returns a truthy value (returned) or `ms` pass (null). */
async function waitFor(fn, ms, every = 2000) {
  const until = Date.now() + ms;
  for (;;) {
    if (interrupted) throw new Error(`interrupted (${interrupted})`);
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) return null;
    await sleep(every);
  }
}

function track(name, child) {
  const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  child.on("error", (e) => say(`${name}: ${e.message}`));
  procs[name] = { child, exited, done: false };
  exited.then(() => (procs[name].done = true));
  return procs[name];
}

/** SIGTERM `name`, SIGKILL after `ms`; resolves when it is gone. */
async function stop(name, ms, signal = "SIGTERM") {
  const p = procs[name];
  if (!p || p.done) return;
  try {
    p.child.kill(signal);
  } catch {}
  const t = setTimeout(() => {
    say(`${name} still running after ${ms / 1000} s: SIGKILL`);
    try {
      p.child.kill("SIGKILL");
    } catch {}
  }, ms);
  await p.exited;
  clearTimeout(t);
}

function freePort(avoid) {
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

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
}

const readText = (f) => {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const writeJson = (f, data) => fs.writeFileSync(f, JSON.stringify(data, null, 2) + "\n");

// ---- persona driver ----
let driverSeq = 0;
const driverWaiting = new Map();

function startDriver(radicaUrl) {
  fs.mkdirSync(M.alice, { recursive: true, mode: 0o700 });
  const bundle = path.join(T.build, "persona.mjs");
  if (!fs.existsSync(bundle)) throw new Error(`${rel(bundle)} is missing (the testnet runner's build makes it)`);
  const log = fs.createWriteStream(M.files.personaLog, { flags: "a" });
  streams.push(log);
  const env = childEnv(process.env, { RADICA_HOME: M.alice, RADICA_WEB_URL: radicaUrl, RADICA_NO_MESH: "1" });
  for (const k of Object.keys(env)) if (k.toUpperCase().endsWith("_TOKEN")) delete env[k];
  const child = spawn(process.execPath, [bundle, "--persona", "alice"], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.pipe(log);
  createInterface({ input: child.stdout }).on("line", (line) => {
    const r = parseDriverReply(line);
    if (!r) return log.write(`[e2e] malformed driver reply: ${line}\n`);
    driverWaiting.get(r.id)?.(r);
  });
  child.stdin.on("error", () => {});
  track("driver", child).exited.then(({ code, signal }) => {
    for (const [, done] of driverWaiting) done({ ok: false, error: `the driver exited (${signal ?? `exit ${code}`})` });
  });
}

/** One driver op; throws on an error reply, a dead driver or after `ms`. */
function driver(op, args = {}, ms = 180_000) {
  const p = procs.driver;
  if (!p || p.done) return Promise.reject(new Error("the persona driver is not running"));
  const rid = ++driverSeq;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      driverWaiting.delete(rid);
      reject(new Error(`driver ${op} took over ${ms / 1000} s`));
    }, ms);
    driverWaiting.set(rid, (r) => {
      clearTimeout(t);
      driverWaiting.delete(rid);
      r.ok ? resolve(r.result) : reject(new Error(`driver ${op}: ${r.error}`));
    });
    p.child.stdin.write(encodeDriverRequest(rid, op, args));
  });
}

// ---- Matrix ----
async function register(hs, user, password, token) {
  const url = `${hs}/_matrix/client/v3/register`;
  const post = async (body) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const first = await post(registerBody(user, password));
  if (first.status !== 401 || typeof first.json.session !== "string") throw new Error(`register ${user}: expected a UIAA 401 with a session, got ${first.status} ${first.json.errcode ?? ""}`);
  const flows = (first.json.flows ?? []).map((f) => (f.stages ?? []).join("+"));
  if (!flows.includes("m.login.registration_token")) throw new Error(`register ${user}: the server offers ${flows.join(", ") || "no flow"}, not m.login.registration_token`);
  return post(registerBody(user, password, token, first.json.session));
}

/** m.room.message events of a room as `user` sees them, oldest first: `{ event_id, sender, msgtype, body, bridge }`. */
async function roomMessages(client, roomId) {
  const res = await client.request("GET", `/rooms/${enc(roomId)}/messages`, { query: { dir: "b", limit: 500 } });
  return (res.chunk ?? [])
    .filter((e) => e.type === "m.room.message")
    .reverse()
    .map((e) => ({ event_id: e.event_id, sender: e.sender, msgtype: e.content?.msgtype ?? null, body: e.content?.body ?? null, bridge: e.content?.["org.radica.bridge"] ?? null }));
}

let txn = 0;
const sendMatrix = (client, roomId, msgtype, body) =>
  client.request("PUT", `/rooms/${enc(roomId)}/send/m.room.message/e2e-${Date.now()}-${++txn}`, { body: { msgtype, body } });

// ---- teardown ----
async function killStrayNode() {
  let pid;
  try {
    pid = Number(fs.readFileSync(T.nodePid, "utf8").trim());
  } catch {
    return;
  }
  if (!Number.isInteger(pid) || pid <= 1) return;
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = Date.now() + 20_000;
  while (alive() && Date.now() < until) await sleep(500);
  if (!alive()) return;
  const cmdline = readText(`/proc/${pid}/cmdline`).replace(/\0/g, " ");
  // only the harness testnet's freenet (a stale pid file must not take down an unrelated process)
  if (!/freenet/.test(cmdline) || !cmdline.includes(M.testnet)) return;
  say(`the testnet node (pid ${pid}) outlived its runner: SIGKILL`);
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
}

function teardown() {
  tearingDown ??= (async () => {
    if (procs.driver && !procs.driver.done) {
      try {
        procs.driver.child.stdin.write(encodeDriverRequest(++driverSeq, "quit"));
        procs.driver.child.stdin.end();
      } catch {}
      const t = setTimeout(() => procs.driver.child.kill("SIGKILL"), 10_000);
      await procs.driver.exited;
      clearTimeout(t);
    }
    await stop("bridge", 10_000);
    await stop("homeserver", 10_000);
    if (procs.runner) {
      await stop("runner", 30_000);
      await killStrayNode();
    }
    // every child is gone: end the log streams (a piped one ends with its child's output) and wait until written
    await Promise.all(
      streams.map((st) =>
        st.writableFinished
          ? null
          : new Promise((r) => {
              st.once("finish", r);
              st.once("error", r);
              setTimeout(() => (st.writableEnded ? r() : st.end()), 2000).unref();
              setTimeout(r, 5000).unref();
            })
      )
    );
    // the driver's client log joins its stderr in persona.log
    const chatLog = path.join(M.alice, "chat.log");
    if (M.files.personaLog && fs.existsSync(chatLog)) {
      try {
        fs.appendFileSync(M.files.personaLog, `\n----- ${rel(chatLog)} -----\n${readText(chatLog)}`);
      } catch {}
    }
    fs.rmSync(M.state, { recursive: true, force: true });
  })();
  return tearingDown;
}

const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
for (const sig of Object.keys(SIGNAL_CODES)) {
  process.on(sig, () => {
    if (interrupted) return;
    interrupted = sig;
    say(`${sig}: tearing down`);
    void finish(SIGNAL_CODES[sig]);
  });
}

// ---- the run ----
async function preflight() {
  fs.mkdirSync(M.run, { recursive: true });
  let port;
  try {
    port = harnessPort(process.env.RADICA_HARNESS_PORT || String(HARNESS_DEFAULT_PORT), "RADICA_HARNESS_PORT");
  } catch (e) {
    throw new Refused(e.message);
  }
  const bin = process.env.CONDUWUIT_BIN || "conduwuit";
  const v = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000, env: { PATH: process.env.PATH ?? "" } });
  if (v.error || v.status !== 0) throw new Refused(`${bin} --version failed (${v.error?.code ?? `exit ${v.status}`}): continuwuity is missing, run inside \`nix develop .#e2e\` (or set CONDUWUIT_BIN)`);
  say(`homeserver: ${v.stdout.trim().split(/\r?\n/)[0]}`);
  for (const dir of ["attester/node_modules", "ui/node_modules"]) {
    if (!fs.existsSync(path.join(root, dir))) throw new Refused(`${dir} is missing: run \`npm ci\` in ${path.dirname(dir)}/`);
  }
  const { activeRun } = await import("./harness.mjs");
  const active = activeRun(root);
  if (active) throw new Refused(`a headless harness run is active (pid ${active.pid}, ${active.run}): it uses the same testnet; stop it first`);
  let mport;
  try {
    mport = matrixPort(process.env.RADICA_MATRIX_PORT, [port]) ?? (await freePort([port, REAL_NODE_PORT, DEFAULT_PORT]));
  } catch (e) {
    throw new Refused(e.message);
  }
  if (!(await portFree(mport))) throw new Refused(`127.0.0.1:${mport} (homeserver) is taken`);
  if (!(await portFree(port))) throw new Refused(`127.0.0.1:${port} (testnet) is taken: is another testnet or e2e running?`);
  return { port, mport, bin };
}

async function startTestnet(port) {
  say(`testnet: ${rel(M.testnet)} on 127.0.0.1:${port}${opts.fresh ? " (fresh)" : ""}`);
  const log = fs.createWriteStream(M.files.runnerLog, { flags: "a" });
  streams.push(log);
  // TASK-102: fedlink is on by default in the runner; this testnet needs none (--no-fedlink, RADICA_TESTNET_FEDLINK dropped)
  const env = childEnv(process.env, { RADICA_TESTNET_DIR: M.testnet, RADICA_TESTNET_PORT: String(port) }, ["RADICA_TESTNET_FRESH", "RADICA_TESTNET_FEDLINK", "RADICA_HOME"]);
  const child = spawn(process.execPath, [path.join(root, "ui", "scripts", "testnet.mjs"), "--no-app", "--no-fedlink", ...(opts.fresh ? ["--fresh"] : [])], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const p = track("runner", child);
  let ready;
  const isReady = new Promise((r) => (ready = r));
  let buf = "";
  const onData = (b) => {
    log.write(b);
    buf = (buf + b.toString("utf8")).slice(-4096);
    if (buf.includes("node running; Ctrl-C stops it")) ready(true);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", () => log.end());
  const res = await Promise.race([isReady, p.exited.then((x) => ({ exited: x })), sleep(10 * 60_000).then(() => "timeout")]);
  if (res === "timeout") throw new Error(`the testnet runner was not ready within 10 min (see ${rel(M.files.runnerLog)})`);
  if (res !== true) throw new Error(`the testnet runner exited (${res.exited.signal ?? `exit ${res.exited.code}`}) before the node was ready (see ${rel(M.files.runnerLog)})`);
  let published = null;
  try {
    published = JSON.parse(fs.readFileSync(T.published, "utf8"));
  } catch {}
  const plan = attachPlan(T, published, port, fdevKeyTargets(process.platform, T.T, process.env, root).names);
  if (!plan.ok) throw new Error(`testnet: ${plan.reason}`);
  return plan;
}

async function startHomeserver(bin, mport) {
  fs.mkdirSync(M.db, { recursive: true, mode: 0o700 });
  const toml = continuwuityConfig({ port: mport, dbDir: M.db });
  fs.writeFileSync(M.config, toml);
  fs.writeFileSync(M.files.continuwuityConfig, toml);
  const fd = fs.openSync(M.files.continuwuityLog, "a");
  const child = spawn(bin, ["-c", M.config], { cwd: M.state, env: continuwuityEnv(process.env, { token: secrets.registrationToken, home: M.state }), stdio: ["ignore", fd, fd] });
  fs.closeSync(fd);
  const p = track("homeserver", child);
  const hs = `http://127.0.0.1:${mport}`;
  const up = await waitFor(async () => {
    if (p.done) return "exited";
    try {
      const r = await fetch(`${hs}/_matrix/client/versions`, { signal: AbortSignal.timeout(2000) });
      return r.status === 200 ? "up" : null;
    } catch {
      return null;
    }
  }, 30_000, 300);
  if (up !== "up") throw new Error(`continuwuity ${up === "exited" ? "exited" : "did not answer within 30 s"} (see ${rel(M.files.continuwuityLog)})`);
  say(`homeserver up on ${hs} (${MATRIX_SERVER_NAME}, federation off)`);
  return hs;
}

async function run() {
  const { port, mport, bin } = await preflight();
  fs.rmSync(M.state, { recursive: true, force: true });
  fs.mkdirSync(M.state, { recursive: true, mode: 0o700 });
  const nonce = randomBytes(4).toString("hex");
  ids.nonce = nonce;
  secrets.registrationToken = randomBytes(24).toString("base64url");
  for (const u of ["tester", "bot", "intruder"]) secrets[`${u}Password`] = randomBytes(18).toString("base64url");

  // 2. testnet
  const plan = await startTestnet(port);
  const appPath = appPathOf(plan.radicaUrl);
  say(`testnet ready: ${plan.radicaUrl}`);

  // 3. homeserver, users, rooms
  const hs = await startHomeserver(bin, mport);
  const tester = await register(hs, MATRIX_USERS.tester, secrets.testerPassword, secrets.registrationToken);
  const bot = await register(hs, MATRIX_USERS.bot, secrets.botPassword, secrets.registrationToken);
  // a wrong token fails the UIAA stage: 401 M_FORBIDDEN "Invalid registration token", no account
  const intruder = await register(hs, MATRIX_USERS.intruder, secrets.intruderPassword, `${secrets.registrationToken}x`);
  if (tester.json.access_token) secrets.testerToken = tester.json.access_token;
  if (bot.json.access_token) secrets.botToken = bot.json.access_token;
  if (intruder.json.access_token) secrets.intruderToken = intruder.json.access_token;
  check(
    "register-token",
    tester.status === 200 && bot.status === 200 && secrets.testerToken && secrets.botToken && intruder.status !== 200 && intruder.json.errcode === "M_FORBIDDEN" && !intruder.json.access_token,
    `tester ${tester.status}, bot ${bot.status}, wrong token ${intruder.status} ${intruder.json.errcode ?? ""}`
  );
  const testerMxid = tester.json.user_id;
  const botMxid = bot.json.user_id;
  Object.assign(ids, { tester: testerMxid, bot: botMxid });
  const { createMatrixClient } = await import("../../bridge-matrix/src/matrix.js");
  const mxTester = createMatrixClient({ homeserver: hs, accessToken: secrets.testerToken, maxRetries: 3 });
  const mxBot = createMatrixClient({ homeserver: hs, accessToken: secrets.botToken, maxRetries: 3 });
  // the homeserver's default room version (12 on continuwuity 26.11: `!<43 chars>` ids, no `:server`, TASK-101)
  const createRoom = async (name, extra = {}) =>
    (await mxTester.request("POST", "/createRoom", { body: { preset: "private_chat", name: `Matrix e2e ${id} ${name}`, invite: [botMxid], ...extra } })).room_id;
  const R = {
    R1: await createRoom("R1"),
    R3: await createRoom("R3"),
    R4: await createRoom("R4 (encrypted)", { initial_state: [{ type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } }] }),
    R5: await createRoom("R5 (not listed)"),
  };
  // proves TASK-101 on real ids: fails (instead of passing on older ids) if the homeserver's default stops being v12+
  const { MATRIX_ROOM_ID_V12 } = await import("../../bridge-matrix/src/config.js");
  const notV12 = Object.entries(R).filter(([, r]) => typeof r !== "string" || !MATRIX_ROOM_ID_V12.test(r));
  check("matrix-room-v12", notV12.length === 0, notV12.length ? `not room version 12 ids: ${notV12.map(([k, r]) => `${k} ${r}`).join(", ")}` : `${Object.keys(R).length} rooms, all !<43 chars>`);
  await mxBot.join(R.R5);
  ids.rooms = R;
  say(`Matrix rooms: R1 ${R.R1}, R3 ${R.R3}, R4 ${R.R4} (encrypted), R5 ${R.R5} (not listed, the bot joined)`);

  // 4. Alice: groups, bridge key
  const { publicKeyOf } = await import("../../bridge-matrix/src/main.js");
  const { ANNOUNCEMENT } = await import("../../bridge-matrix/src/relay.js");
  const seed = randomBytes(32);
  const bridgePk = publicKeyOf(seed);
  fs.mkdirSync(M.bridge, { recursive: true, mode: 0o700 });
  fs.writeFileSync(M.bridgeKey, seed.toString("hex"), { mode: 0o600 });
  ids.bridge = bridgePk;
  startDriver(plan.radicaUrl);
  const me = await driver("whoami");
  ids.alice = me.pubkey;
  const G = {};
  for (const g of ["G1", "G2", "G3", "G4"]) G[g] = (await driver("createGroup", { name: `Matrix e2e ${id} ${g}` })).roomId;
  ids.groups = G;
  viewCtx = { G, R, mxTester };
  for (const g of ["G1", "G2", "G4"]) await driver("addBridge", { roomId: G[g], key: bridgePk });
  const g1 = await driver("room", { roomId: G.G1 });
  check("bridge-added", g1.bridges.includes(bridgePk) && g1.members.includes(bridgePk), `G1 bridges ${g1.bridges.length}, bridge key ${g1.bridges.includes(bridgePk) ? "listed" : "missing"}`);
  say(`groups: G1 ${G.G1} (added, listed), G2 ${G.G2} (added, not listed), G3 ${G.G3} (listed, not added), G4 ${G.G4} (added, listed to encrypted R4)`);

  // 5. bridge
  const fd = fs.openSync(M.files.bridgeLog, "a");
  const benv = bridgeEnv(process.env, {
    homeserver: hs,
    botToken: secrets.botToken,
    rooms: { [G.G1]: R.R1, [G.G3]: R.R3, [G.G4]: R.R4 },
    freenetWs: freenetWsUrl(port),
    appPath,
    dataDir: M.bridge,
    pollMs: E2E_POLL_MS,
  });
  track("bridge", spawn(process.execPath, [path.join(root, "bridge-matrix", "src", "main.js")], { cwd: root, env: benv, stdio: ["ignore", fd, fd] }));
  fs.closeSync(fd);
  const blog = () => bridgeLog(readText(M.files.bridgeLog));
  const started = await waitFor(() => (procs.bridge.done ? "exited" : blog().bot ? "ok" : null), 60_000, 500);
  if (started !== "ok") throw new Error(`the bridge ${started === "exited" ? "exited" : "did not reach Matrix within 60 s"} (see ${rel(M.files.bridgeLog)})`);
  let L = blog();
  check("bridge-key", L.key === bridgePk && !L.createdKey, `log key ${L.key ? `${L.key.slice(0, 8)}…` : "missing"}, expected ${bridgePk.slice(0, 8)}…${L.createdKey ? ", but it created a new key" : ""}`);
  check("bridge-app", L.app === appPath, `log ${L.app}, expected ${appPath}`);
  check("bridge-bot", L.bot === botMxid, `log ${L.bot}, expected ${botMxid}`);
  // every BRIDGE_ROOMS pair was taken (TASK-101: v12 ids used to be "pair ignored" here)
  const ignored = L.warnings.filter((w) => /pair ignored/.test(w));
  check("bridge-config", ignored.length === 0, ignored.length ? ignored.join(" / ") : `${L.warnings.length} config warnings, no pair ignored`);

  // 6. announcement, consent and encryption as the bridge sees them
  const fromBridge = (msgs) => msgs.filter((m) => m.sender === bridgePk);
  const announced = await waitFor(async () => {
    const msgs = await driver("messages", { roomId: G.G1 });
    return fromBridge(msgs).some((m) => !m.join && m.text === ANNOUNCEMENT) ? msgs : null;
  }, 120_000, 3000);
  const g1b = await driver("room", { roomId: G.G1 });
  L = blog();
  check(
    "announcement",
    announced && g1b.members.includes(bridgePk) && g1b.bridges.includes(bridgePk) && (L.rooms[G.G1] ?? []).includes("bridging") && L.joined[G.G1] === R.R1,
    `announcement ${announced ? "in G1" : "missing after 120 s"}, G1 member ${g1b.members.includes(bridgePk)}, bridge ${g1b.bridges.includes(bridgePk)}, log: ${(L.rooms[G.G1] ?? []).join(" / ") || "no status"}, joined ${L.joined[G.G1] ?? "no"}`
  );
  const statusOk = () => {
    const l = blog();
    const g3 = (l.rooms[G.G3] ?? []).includes("the bridge is not a member (never added, or removed)");
    const g4 = (l.rooms[G.G4] ?? []).some((s) => s.startsWith(`stopped, Matrix room ${R.R4} is end-to-end encrypted (not supported in v1)`));
    return g3 && g4 ? l : null;
  };
  L = (await waitFor(statusOk, 30_000, 1000)) ?? blog();
  check("consent-unadded-log", (L.rooms[G.G3] ?? []).includes("the bridge is not a member (never added, or removed)"), `G3: ${(L.rooms[G.G3] ?? []).join(" / ") || "no status line"}`);
  check(
    "encrypted-refused-log",
    (L.rooms[G.G4] ?? []).some((s) => s.startsWith(`stopped, Matrix room ${R.R4} is end-to-end encrypted (not supported in v1)`)),
    `G4: ${(L.rooms[G.G4] ?? []).join(" / ") || "no status line"}`
  );

  // 7. negatives first, 8. then the positives
  const text = {
    negG2: `neg-g2 ${nonce}`,
    negR3: `neg-r3 ${nonce}`,
    negR4: `neg-r4 ${nonce}`,
    negR5: `neg-r5 ${nonce}`,
    negNotice: `neg-notice ${nonce}`,
    negBot: `neg-bot ${nonce}`,
    m2r: `m2r ${nonce}`,
    r2m: `r2m ${nonce}`,
  };
  await driver("send", { roomId: G.G2, text: text.negG2 });
  await sendMatrix(mxTester, R.R3, "m.text", text.negR3);
  await sendMatrix(mxTester, R.R4, "m.text", text.negR4);
  await sendMatrix(mxTester, R.R5, "m.text", text.negR5);
  await sendMatrix(mxTester, R.R1, "m.notice", text.negNotice);
  await sendMatrix(mxBot, R.R1, "m.text", text.negBot);
  say("negatives sent (G2, R3, R4, R5, notice and bot's own message in R1)");
  await sendMatrix(mxTester, R.R1, "m.text", text.m2r);
  const r2m = await driver("send", { roomId: G.G1, text: text.r2m });
  ids.r2mMsgId = r2m.id;
  say("positives sent (tester in R1, Alice in G1)");

  // 9. delivery both ways
  const inbound = expectedInbound("tester", text.m2r);
  // `Alice (testnet): …` when the bridge verified her profile name, `<8 hex>: …` when it cannot (see outboundBodies)
  const outbound = outboundBodies(me.pubkey, me.name, text.r2m);
  const inG1 = await waitFor(async () => {
    const msgs = await driver("messages", { roomId: G.G1 });
    return msgs.find((m) => m.sender === bridgePk && m.text === inbound) ?? null;
  }, 120_000, 3000);
  check(
    "matrix-to-radica",
    inG1 && inG1.relay?.net === "matrix" && inG1.relay?.name === "tester",
    inG1 ? `"${inG1.text}" from the bridge key, relay ${JSON.stringify(inG1.relay)}` : `no "${inbound}" from the bridge key in G1 after 120 s`
  );
  const inR1 = await waitFor(async () => (await roomMessages(mxTester, R.R1)).find((e) => e.sender === botMxid && outbound.includes(e.body)) ?? null, 120_000, 3000);
  check(
    "radica-to-matrix",
    inR1 && inR1.bridge?.msg_id === r2m.id,
    inR1
      ? `"${inR1.body}" from ${botMxid} (${inR1.body === outbound[0] ? "verified profile name" : "unverified profile: key prefix"}), msg_id ${inR1.bridge?.msg_id === r2m.id ? "matches" : `${inR1.bridge?.msg_id} != ${r2m.id}`}`
      : `no ${outbound.map((b) => `"${b}"`).join(" or ")} from the bot in R1 after 120 s`
  );

  // 10. quiet window, then nothing else may have crossed
  const quiet = quietWindowMs(E2E_POLL_MS);
  say(`quiet window ${quiet / 1000} s`);
  await sleep(quiet);
  await collectViews(G, R, mxTester);
  const groupMsgs = views.radica;
  const mxMsgs = views.matrix;
  const allGroupTexts = Object.values(groupMsgs).flatMap((g) => g.messages.map((m) => String(m.text ?? "")));
  const allMxBodies = Object.values(mxMsgs).flatMap((r) => r.events.map((e) => String(e.body ?? "")));
  const inGroups = (s) => allGroupTexts.some((t) => t.includes(s));
  const inMatrix = (s) => allMxBodies.some((b) => b.includes(s));
  const m2rCount = groupMsgs.G1.messages.filter((m) => m.sender === bridgePk && m.text === inbound).length;
  const r2mCount = mxMsgs.R1.events.filter((e) => e.sender === botMxid && outbound.includes(e.body)).length;
  const botEcho = mxMsgs.R1.events.filter((e) => e.sender === botMxid && (String(e.body).includes(ANNOUNCEMENT) || String(e.body).includes("[Matrix]")));
  check(
    "loop-guard",
    m2rCount === 1 && r2mCount === 1 && !inGroups(text.negBot) && !inGroups(text.negNotice) && botEcho.length === 0,
    `m2r relayed ${m2rCount}x, r2m sent ${r2mCount}x, neg-bot ${inGroups(text.negBot) ? "relayed" : "not relayed"}, notice ${inGroups(text.negNotice) ? "relayed" : "not relayed"}, bridge lines echoed to Matrix ${botEcho.length}`
  );
  const g2Bridge = fromBridge(groupMsgs.G2.messages).length;
  check(
    "consent-unlisted",
    !inMatrix(text.negG2) && g2Bridge === 0 && !inGroups(text.negR5),
    `neg-g2 ${inMatrix(text.negG2) ? "reached Matrix" : "stayed in G2"}, bridge messages in G2 ${g2Bridge}, neg-r5 ${inGroups(text.negR5) ? "reached a group" : "stayed in R5"}`
  );
  const g3Bridge = fromBridge(groupMsgs.G3.messages).length;
  check("consent-unadded", g3Bridge === 0 && !inGroups(text.negR3), `bridge messages in G3 ${g3Bridge}, neg-r3 ${inGroups(text.negR3) ? "reached a group" : "stayed in R3"}`);
  const g4Bridge = fromBridge(groupMsgs.G4.messages).length;
  check("encrypted-refused", g4Bridge === 0 && !inGroups(text.negR4), `bridge messages in G4 ${g4Bridge}, neg-r4 ${inGroups(text.negR4) ? "reached a group" : "stayed in R4"}`);
}

/** Alice's decrypted view of the groups and the tester's view of the rooms (the artifact; also what the checks read). */
async function collectViews(G, R, mxTester) {
  const radica = {};
  for (const [k, roomId] of Object.entries(G)) radica[k] = { id: roomId, messages: await driver("messages", { roomId }, 60_000) };
  const matrix = {};
  for (const [k, roomId] of Object.entries(R)) matrix[k] = { id: roomId, events: await roomMessages(mxTester, roomId) };
  views.radica = radica;
  views.matrix = matrix;
}

/** 11. the leak check on the raw logs, artifacts, scrub. */
function leakCheck() {
  const files = { "bridge.log": M.files.bridgeLog, "continuwuity.log": M.files.continuwuityLog, "persona.log": M.files.personaLog, "testnet-runner.log": M.files.runnerLog };
  const texts = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, readText(f)]));
  const leaks = findLeaks(texts, secrets);
  const entry = { id: "no-token-in-logs", ok: leaks.length === 0, detail: leaks.length ? leaks.map((l) => `${l.secret} in ${l.file}`).join(", ") : `${Object.keys(secrets).length} secrets, ${Object.keys(files).length} logs clean` };
  checks.push(entry);
  say(`${entry.ok ? "ok  " : "FAIL"} ${entry.id}: ${entry.detail}`);
  return entry.ok;
}

let finishing = null;
function finish(code) {
  finishing ??= (async () => {
    await teardown().catch((e) => say(`teardown: ${e.message}`));
    let ok = code === 0;
    if (M.run && fs.existsSync(M.run)) {
      // the logs are complete only now (every process stopped); a leak fails even a run that passed
      if (Object.keys(secrets).length && !leakCheck()) ok = false;
      try {
        if (views.matrix) writeJson(M.files.matrixRooms, views.matrix);
        if (views.radica) writeJson(M.files.radicaGroups, views.radica);
        writeJson(M.files.result, { ok: ok && !interrupted, checks, ids, ms: Date.now() - t0, ...(interrupted ? { interrupted } : {}) });
      } catch (e) {
        say(`cannot write the artifacts: ${e.message}`);
        ok = false;
      }
      scrubDir(M.run, secretValues(secrets), say);
    }
    // the last line: what ci:e2e's summary shows for the step, so a failure names its check
    const failed = checks.find((c) => !c.ok);
    const verdict = interrupted ? `interrupted (${interrupted})` : ok ? "passed" : failed ? `failed: ${failed.id}: ${failed.detail}` : "failed";
    say(`${verdict} (${((Date.now() - t0) / 1000).toFixed(1)} s, run dir ${rel(M.run)})`);
    process.exit(interrupted ? SIGNAL_CODES[interrupted] : ok ? 0 : code === 0 ? 1 : code);
  })();
  return finishing;
}

say(`run ${id}: ${rel(M.run)}`);
run().then(
  () => finish(0),
  async (e) => {
    if (interrupted) return; // the signal handler finishes
    if (e instanceof Refused) {
      say(`refused: ${e.message}`);
      return finish(2);
    }
    if (!(e instanceof CheckFailed)) {
      checks.push({ id: "error", ok: false, detail: clean(e?.message ?? String(e)) });
      say(`error: ${e?.stack ?? e}`);
    }
    // the views help to see what crossed and what not
    if (!views.radica && viewCtx && procs.driver && !procs.driver.done) {
      await collectViews(viewCtx.G, viewCtx.R, viewCtx.mxTester).catch((err) => say(`cannot collect the room views: ${err.message}`));
    }
    for (const f of [M.files.bridgeLog]) {
      const tail = readText(f).trimEnd().split(/\r?\n/).slice(-15).join("\n");
      if (tail) console.log(`[matrix-e2e] last lines of ${rel(f)}:\n${clean(tail)}`);
    }
    return finish(1);
  }
);
