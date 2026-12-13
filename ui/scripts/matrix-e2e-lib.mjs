// Pure helpers of the Matrix bridge e2e (TASK-100: scripts/matrix-bridge-e2e.mjs, `npm run e2e:matrix`, the `e2e-matrix`
// step of `ci:e2e`). No I/O, no spawning, no clock, no randomness: paths, the throwaway homeserver's config and
// environment, the bridge's environment, the lines the test expects, bridge-log parsing, the leak check and the persona
// driver's JSON-lines protocol, so `ui/tests/matrixE2e.test.ts` checks them without a node, continuwuity or a bridge.
import path from "node:path";
import { relayText, radicaToMatrix } from "../../shared/bridge.js";
import { redact, REDACTED } from "./ci-e2e-lib.mjs";
import { REAL_NODE_PORT, DEFAULT_PORT } from "./testnet-lib.mjs";

export { redact, REDACTED };

/** The homeserver's `server_name`: `.localhost` never resolves off this machine, and federation is off anyway. */
export const MATRIX_SERVER_NAME = "radica-e2e.localhost";
/** Matrix localparts the test registers: the test user (creates the rooms, sends from the Matrix side) and the bot. */
export const MATRIX_USERS = { tester: "tester", bot: "radicabot", intruder: "intruder" };
/** The version of the rooms the test creates. Not continuwuity's default 12: v12 room ids have no `:server` part
 *  (`!<hash>`), and the bridge's `BRIDGE_ROOMS` check (bridge-matrix/src/config.js `MATRIX_ROOM`) rejects them today
 *  (TASK-100 finding). */
export const MATRIX_ROOM_VERSION = "11";
/** The bridge's poll interval in the test (`POLL_MS`; the long-poll timeout of its Matrix sync). */
export const E2E_POLL_MS = 2000;
/** Ports a Matrix e2e homeserver never uses: the real node and the interactive testnet. */
export const MATRIX_REFUSED_PORTS = [REAL_NODE_PORT, DEFAULT_PORT];

export const MATRIX_E2E_USAGE = `Usage: node ui/scripts/matrix-bridge-e2e.mjs [--fresh]
  (also: npm run e2e:matrix [-- --fresh]; run inside \`nix develop .#e2e\`, which has continuwuity)
End-to-end test of bridge-matrix/ against a real, throwaway continuwuity on 127.0.0.1 (federation off, registration
only with a random per-run token) and the harness testnet (.testnet-harness/testnet): Matrix -> Radica and
Radica -> Matrix delivery, the loop guard, two-party consent, refusal of an encrypted room and the "Bridged" announcement.
No display. Never touches port ${REAL_NODE_PORT}, ${DEFAULT_PORT} or .testnet/.
  --fresh   wipe the harness testnet first (the testnet runner's --fresh)
Env: RADICA_HARNESS_PORT (testnet port, default 7520), RADICA_MATRIX_PORT (homeserver port, default a free one),
     CONDUWUIT_BIN (default \`conduwuit\` on PATH).
Output: .testnet-harness/matrix/runs/<run>/ (logs, matrix-rooms.json, radica-groups.json, result.json; tokens redacted).
Exit: 0 every check passed, 1 a check failed, 2 refused (preflight, bad arguments), 130/143 interrupted.`;

/** CLI arguments → `{ fresh, help }`; throws on anything else. */
export function parseMatrixE2eArgs(argv) {
  const o = { fresh: false, help: false };
  for (const a of argv) {
    if (a === "--fresh") o.fresh = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown option ${a}\n${MATRIX_E2E_USAGE}`);
  }
  return o;
}

/** Every path of the Matrix e2e under checkout `root`; `id` is the run (`runId` of harness-lib), null for the rest.
 *  `state` is throwaway (wiped at start and end: homeserver DB, bridge key and state, the driver's store); `run` is the
 *  artifact (never a DB, key, token or password). */
export function matrixE2ePaths(root, id = null) {
  const base = path.join(root, ".testnet-harness", "matrix");
  const state = path.join(base, "state");
  const runs = path.join(base, "runs");
  const run = id ? path.join(runs, id) : null;
  const inRun = (f) => (run ? path.join(run, f) : null);
  const bridge = path.join(state, "bridge");
  return {
    root,
    base,
    state,
    db: path.join(state, "db"),
    config: path.join(state, "continuwuity.toml"),
    bridge,
    bridgeKey: path.join(bridge, "bridge.key"),
    bridgeState: path.join(bridge, "bridge.json"),
    alice: path.join(state, "alice"),
    testnet: path.join(root, ".testnet-harness", "testnet"),
    runs,
    run,
    files: {
      continuwuityLog: inRun("continuwuity.log"),
      continuwuityConfig: inRun("continuwuity.toml"),
      bridgeLog: inRun("bridge.log"),
      runnerLog: inRun("testnet-runner.log"),
      personaLog: inRun("persona.log"),
      matrixRooms: inRun("matrix-rooms.json"),
      radicaGroups: inRun("radica-groups.json"),
      result: inRun("result.json"),
    },
  };
}

const isPortText = (s) => /^[1-9][0-9]{0,4}$/.test(s) && Number(s) <= 65535;

/** The homeserver port from `raw` (`RADICA_MATRIX_PORT`), or null when unset/empty (the caller picks a free one and
 *  passes it through here again). Throws on a bad value, 7509, 7510 or any port in `avoid` (the testnet's). */
export function matrixPort(raw, avoid = [], what = "RADICA_MATRIX_PORT") {
  if (raw === undefined || raw === null || raw === "") return null;
  if (!isPortText(String(raw))) throw new Error(`${what} must be a port number (got ${raw})`);
  const port = Number(raw);
  if (port === REAL_NODE_PORT) throw new Error(`${what} ${port} is the real Freenet node's port: the Matrix e2e never uses it`);
  if (port === DEFAULT_PORT) throw new Error(`${what} ${port} is the interactive testnet's port: the Matrix e2e never uses it`);
  if (avoid.map(Number).includes(port)) throw new Error(`${what} ${port} is taken by the test itself (the testnet node)`);
  return port;
}

const tomlString = (s) => JSON.stringify(String(s)); // a TOML basic string accepts JSON's escapes

/** continuwuity's config (TOML) as verified in the TASK-100 reality check: loopback IPv4 only, federation and the
 *  announcements check off, registration on (token only through the env, never in this file), no first-run mode, no
 *  flag emoji in display names, no ANSI colours in the log. */
export function continuwuityConfig({ port, dbDir }) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`continuwuityConfig: bad port ${port}`);
  if (typeof dbDir !== "string" || !dbDir) throw new Error("continuwuityConfig: dbDir is required");
  return [
    "# TASK-100: throwaway homeserver of the Matrix bridge e2e (written per run, holds no secret)",
    "[global]",
    `server_name = ${tomlString(MATRIX_SERVER_NAME)}`,
    `address = ["127.0.0.1"]`,
    `port = ${port}`,
    `database_path = ${tomlString(dbDir)}`,
    "allow_federation = false",
    "trusted_servers = []",
    "allow_announcements_check = false",
    "allow_registration = true",
    "force_disable_first_run_mode = true",
    `new_user_displayname_suffix = ""`,
    "allow_local_presence = false",
    "log_colors = false",
    "",
  ].join("\n");
}

/** continuwuity's environment: `PATH` of `baseEnv`, `HOME` = `home` and the registration token, nothing else (so no
 *  `CONTINUWUITY_*`, `CONDUWUIT_*`, `CONDUIT_*` or `*_TOKEN` of the caller's shell reaches it). */
export function continuwuityEnv(baseEnv, { token, home }) {
  if (typeof token !== "string" || !token.trim() || /\s/.test(token)) throw new Error("continuwuityEnv: a registration token without whitespace is required");
  if (typeof home !== "string" || !home) throw new Error("continuwuityEnv: home is required");
  const env = { HOME: home, CONTINUWUITY_REGISTRATION_TOKEN: token };
  const p = baseEnv?.PATH ?? baseEnv?.Path;
  if (typeof p === "string") env.PATH = p;
  return env;
}

/** The body of `POST /_matrix/client/v3/register`: the first call without `token` (→ 401 with a UIAA `session`), the
 *  second with `token` and that `session` (`m.login.registration_token`). */
export function registerBody(user, password, token = undefined, session = undefined) {
  const body = { username: user, password, inhibit_login: false };
  if (token !== undefined) body.auth = { type: "m.login.registration_token", token, ...(session !== undefined ? { session } : {}) };
  return body;
}

/** `{ privroom_…: "!room:server" }` → the `BRIDGE_ROOMS` value (`a=!x:s,b=!y:s`). */
export function bridgeRoomsValue(rooms) {
  return Object.entries(rooms ?? {}).map(([g, r]) => `${g}=${r}`).join(",");
}

/** Everything the bridge's config reads (bridge-matrix/src/config.js): set by `bridgeEnv` or deliberately left unset. */
export const BRIDGE_ENV_KEYS = [
  "MATRIX_HOMESERVER",
  "MATRIX_ACCESS_TOKEN",
  "BRIDGE_ROOMS",
  "BRIDGE_KEY_FILE",
  "FREENET_WS",
  "RADICA_APP",
  "DATA_DIR",
  "LOG_WASM",
  "FEED_WASM",
  "POLL_MS",
  "RADICA_MAX_PER_MIN",
  "MATRIX_MAX_PER_MIN",
];

/** The bridge's environment: `baseEnv` without any `*_TOKEN`, `CONTINUWUITY_*`/`CONDUWUIT_*`/`CONDUIT_*` or bridge setting
 *  of the caller, plus the test's settings. `LOG_WASM`/`FEED_WASM` stay unset: the defaults are this checkout's contract
 *  wasm, the files the testnet build imports, so the contract keys match. */
export function bridgeEnv(baseEnv, { homeserver, botToken, rooms, freenetWs, appPath, dataDir, pollMs = E2E_POLL_MS }) {
  const drop = new Set(BRIDGE_ENV_KEYS);
  const out = {};
  for (const [k, v] of Object.entries(baseEnv ?? {})) {
    const K = k.toUpperCase();
    if (v === undefined || drop.has(K) || K.endsWith("_TOKEN") || /^(CONTINUWUITY|CONDUWUIT|CONDUIT)_/.test(K)) continue;
    out[k] = v;
  }
  Object.assign(out, {
    MATRIX_HOMESERVER: homeserver,
    MATRIX_ACCESS_TOKEN: botToken,
    BRIDGE_ROOMS: bridgeRoomsValue(rooms),
    FREENET_WS: freenetWs,
    RADICA_APP: appPath,
    DATA_DIR: dataDir,
    POLL_MS: String(pollMs),
  });
  return out;
}

/** The node's WebSocket API URL on `port` (as `ui/src/network.ts` builds it). */
export const freenetWsUrl = (port) => `ws://127.0.0.1:${port}/v1/contract/command`;

/** A contract web URL (`http://127.0.0.1:<port>/v1/contract/web/<key>/`) → the app path `RADICA_APP` takes. */
export function appPathOf(webUrl) {
  const m = /^https?:\/\/[^/]+(\/v1\/contract\/web\/[1-9A-HJ-NP-Za-km-z]{32,64}\/)$/.exec(String(webUrl ?? ""));
  if (!m) throw new Error(`not a contract web URL: ${webUrl}`);
  return m[1];
}

/** The Radica line the bridge posts for a Matrix message from `name` (`relayText`, `[Matrix] name: text`). */
export const expectedInbound = (name, text) => relayText(name, text);

/** The Matrix body the bridge sends for a Radica message by `pubkey`: `name: text` when the bridge verified that profile
 *  name, else `<first 8 hex>: text` (pass no name). */
export function expectedOutbound(pubkey, text, name = "") {
  const req = radicaToMatrix({ id: "msg_expected", sender: pubkey, text }, name, "privroom_expected");
  if (!req) throw new Error("expectedOutbound: empty text");
  return req.content.body;
}

/** Both bodies the bridge may correctly send for `text` by `pubkey` whose profile names `name`: `[named, hex]`. Which
 *  one depends on the testnet's history: the bridge names the sender only when it can verify the profile, and it
 *  cannot for a profile whose `enc_pub` is the key itself (a seed-only persona; TASK-100 reality check finding), but
 *  can once the desktop app signed in as that persona and published its own `enc_pub` (the harness steps do). */
export const outboundBodies = (pubkey, name, text) => [...new Set([expectedOutbound(pubkey, text, name), expectedOutbound(pubkey, text)])];

/** How long the test waits after both positives arrived before it checks that nothing else did: the negatives went out
 *  first, so the bridge has passed them after a few of its ticks. */
export const quietWindowMs = (pollMs = E2E_POLL_MS) => Math.max(3 * pollMs + 6000, 12_000);

const ROOM_ID = "privroom_[A-Za-z0-9_]+";

/** The bridge's stdout (bridge-matrix/src/main.js `log` lines: `<ISO time> [bridge] …`) → what the test checks:
 *  `{ key, app, bot, createdKey, rooms: { [privroom]: [status, …] }, joined: { [privroom]: matrixRoom }, warnings }`.
 *  `key`/`app`/`bot` are the first such line's value or null; `rooms` keeps every status line of a group in order
 *  (`bridging`, `the bridge is not a member …`, `stopped, Matrix room … is end-to-end encrypted …`). */
export function bridgeLog(text) {
  const out = { key: null, app: null, bot: null, createdKey: false, rooms: {}, joined: {}, warnings: [] };
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z\s+/, "").trimEnd();
    let m;
    if (/created a new bridge key in /.test(line)) out.createdKey = true;
    if ((m = /^\[config\] warning: (.*)$/.exec(line))) out.warnings.push(m[1]);
    if (!line.startsWith("[bridge] ")) continue;
    const body = line.slice("[bridge] ".length);
    if ((m = /^Radica bridge key \(.*\):\s+([0-9a-fA-F]{64})$/.exec(body))) out.key ??= m[1].toLowerCase();
    else if ((m = /^Radica app path: (\S+) \(/.exec(body))) out.app ??= m[1];
    else if ((m = /^Matrix bot account: (\S+)$/.exec(body))) out.bot ??= m[1];
    else if ((m = new RegExp(`^joined Matrix room (\\S+) for (${ROOM_ID})$`).exec(body))) out.joined[m[2]] = m[1];
    else if ((m = new RegExp(`^(${ROOM_ID}): (.*)$`).exec(body))) (out.rooms[m[1]] ??= []).push(m[2]);
  }
  return out;
}

/** Which secrets appear in which texts: `texts` and `secrets` are `{ name: string }` maps (or arrays: the index is the
 *  name). → `[{ file, secret }]` naming both by key, never by value. Empty secrets are ignored. */
export function findLeaks(texts, secrets) {
  const hits = [];
  for (const [file, text] of Object.entries(texts ?? {})) {
    const t = String(text ?? "");
    for (const [secret, value] of Object.entries(secrets ?? {})) {
      if (typeof value === "string" && value.length && t.includes(value)) hits.push({ file, secret });
    }
  }
  return hits;
}

/** The secret values of a `{ name: value }` map, longest first (for `redact`). */
export const secretValues = (secrets) =>
  [...new Set(Object.values(secrets ?? {}).filter((v) => typeof v === "string" && v.length))].sort((a, b) => b.length - a.length);

// ---- persona driver protocol (ui/testnet/personaDriver.ts) ----
// One JSON object per line. Request on stdin: `{ id, op, ...args }`; reply on stdout: `{ id, ok: true, result }` or
// `{ id, ok: false, error }`. Logs go to stderr, never stdout.

/** The driver's operations and the arguments each requires (strings). */
export const DRIVER_OPS = {
  whoami: [],
  createGroup: ["name"],
  addBridge: ["roomId", "key"],
  send: ["roomId", "text"],
  messages: ["roomId"],
  room: ["roomId"],
  quit: [],
};

const isId = (id) => (Number.isInteger(id) && id >= 0) || (typeof id === "string" && id.length > 0);

/** A request line (with the newline) for op `op` with `args`. Throws on an unknown op, a bad id, a missing argument or an
 *  argument named `id`/`op`. */
export function encodeDriverRequest(id, op, args = {}) {
  if (!isId(id)) throw new Error(`driver request: bad id ${JSON.stringify(id)}`);
  if (!Object.hasOwn(DRIVER_OPS, op)) throw new Error(`driver request: unknown op ${op}`);
  if ("id" in args || "op" in args) throw new Error("driver request: id and op are not arguments");
  for (const a of DRIVER_OPS[op]) if (typeof args[a] !== "string" || !args[a]) throw new Error(`driver request: ${op} needs ${a}`);
  return `${JSON.stringify({ id, op, ...args })}\n`;
}

/** A request line (driver side) → `{ id, op, args }`; throws with a message the driver sends back (`id` null when the
 *  line had none). */
export function parseDriverRequest(line) {
  let msg;
  try {
    msg = JSON.parse(String(line));
  } catch {
    throw Object.assign(new Error("not JSON"), { id: null });
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw Object.assign(new Error("not a JSON object"), { id: null });
  const id = isId(msg.id) ? msg.id : null;
  if (id === null) throw Object.assign(new Error("missing or bad id"), { id: null });
  const { op, ...rest } = msg;
  delete rest.id;
  if (typeof op !== "string" || !Object.hasOwn(DRIVER_OPS, op)) throw Object.assign(new Error(`unknown op ${JSON.stringify(op)}`), { id });
  for (const a of DRIVER_OPS[op]) if (typeof rest[a] !== "string" || !rest[a]) throw Object.assign(new Error(`${op} needs ${a}`), { id });
  return { id, op, args: rest };
}

/** A reply line (driver side): `result` on success, or the error's message. */
export function encodeDriverReply(id, ok, resultOrError) {
  return `${JSON.stringify(ok ? { id, ok: true, result: resultOrError ?? null } : { id, ok: false, error: String(resultOrError?.message ?? resultOrError ?? "error") })}\n`;
}

/** A reply line (test side) → `{ id, ok: true, result }` / `{ id, ok: false, error }`, or null when the line is not a
 *  well-formed reply (not JSON, no id, `ok` not a boolean, a failure without an error string). */
export function parseDriverReply(line) {
  let msg;
  try {
    msg = JSON.parse(String(line));
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || !isId(msg.id) || typeof msg.ok !== "boolean") return null;
  if (msg.ok) return { id: msg.id, ok: true, result: msg.result ?? null };
  if (typeof msg.error !== "string") return null;
  return { id: msg.id, ok: false, error: msg.error };
}
