// Run with: npm test
// TASK-100 test-1: the pure helpers of the Matrix bridge e2e (scripts/matrix-e2e-lib.mjs): paths, the throwaway
// homeserver's config and env, the bridge's env (accepted by the bridge's own loadConfig), the expected relay lines,
// bridge-log parsing on the lines main.js really prints, the leak check and the persona driver's JSON-lines protocol;
// plus the driver's build entry and its refusals before any client code loads.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRIDGE_ENV_KEYS,
  DRIVER_OPS,
  E2E_POLL_MS,
  MATRIX_E2E_USAGE,
  MATRIX_REFUSED_PORTS,
  MATRIX_SERVER_NAME,
  MATRIX_USERS,
  REDACTED,
  appPathOf,
  bridgeEnv,
  bridgeLog,
  bridgeRoomsValue,
  continuwuityConfig,
  continuwuityEnv,
  encodeDriverReply,
  encodeDriverRequest,
  expectedInbound,
  expectedOutbound,
  findLeaks,
  freenetWsUrl,
  matrixE2ePaths,
  matrixPort,
  outboundBodies,
  parseDriverReply,
  parseDriverRequest,
  parseMatrixE2eArgs,
  quietWindowMs,
  redact,
  registerBody,
  secretValues,
} from "../scripts/matrix-e2e-lib.mjs";
import { REDACTED as CI_REDACTED, redact as ciRedact } from "../scripts/ci-e2e-lib.mjs";
import { relayText, radicaToMatrix, BRIDGE_CONTENT_KEY } from "../../shared/bridge.js";
import { loadConfig, MATRIX_ROOM_ID_V12 } from "../../bridge-matrix/src/config.js";
import { ANNOUNCEMENT } from "../../bridge-matrix/src/relay.js";
import { log as bridgeLogFn, publicKeyOf } from "../../bridge-matrix/src/main.js";

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(UI, "..");

const G1 = "privroom_abc123";
const G3 = "privroom_def_456";
const G4 = "privroom_XYZ789";
const R1 = `!aaaa:${MATRIX_SERVER_NAME}`;
const R3 = `!bbbb:${MATRIX_SERVER_NAME}`;
const R4 = `!cccc:${MATRIX_SERVER_NAME}`;
const ALICE = "def01c57" + "a".repeat(56);
const WEB = `http://127.0.0.1:7690/v1/contract/web/${"A".repeat(43)}/`;

// ---------- constants, args, paths ----------

test("constants: server name never resolves off-machine, users, poll, refused ports", () => {
  assert.equal(MATRIX_SERVER_NAME, "radica-e2e.localhost");
  assert.ok(MATRIX_SERVER_NAME.endsWith(".localhost"));
  assert.deepEqual(MATRIX_USERS, { tester: "tester", bot: "radicabot", intruder: "intruder" });
  assert.equal(E2E_POLL_MS, 2000);
  assert.deepEqual(MATRIX_REFUSED_PORTS, [7509, 7510]);
  // the lib re-exports the CI redaction, not a copy
  assert.equal(REDACTED, CI_REDACTED);
  assert.equal(redact, ciRedact);
});

test("parseMatrixE2eArgs: defaults, --fresh, help, unknown option carries the usage", () => {
  assert.deepEqual(parseMatrixE2eArgs([]), { fresh: false, help: false });
  assert.deepEqual(parseMatrixE2eArgs(["--fresh"]), { fresh: true, help: false });
  assert.deepEqual(parseMatrixE2eArgs(["--help"]), { fresh: false, help: true });
  assert.deepEqual(parseMatrixE2eArgs(["-h", "--fresh"]), { fresh: true, help: true });
  for (const bad of [["--bogus"], ["fresh"], ["--fresh=1"]]) {
    assert.throws(() => parseMatrixE2eArgs(bad), (e: Error) => e.message.includes(`unknown option ${bad[0]}`) && e.message.includes(MATRIX_E2E_USAGE));
  }
});

test("MATRIX_E2E_USAGE names the command, the shell, the env, the refused ports and the exit codes", () => {
  for (const s of ["npm run e2e:matrix", "nix develop .#e2e", "--fresh", "RADICA_HARNESS_PORT", "RADICA_MATRIX_PORT", "CONDUWUIT_BIN", "7509", "7510", ".testnet/", ".testnet-harness/matrix/runs/", "Exit: 0"]) {
    assert.ok(MATRIX_E2E_USAGE.includes(s), s);
  }
});

test("matrixE2ePaths: state and runs under .testnet-harness/matrix, the testnet is the harness one, never .testnet/", () => {
  const root = "/x/checkout";
  const P = matrixE2ePaths(root);
  assert.equal(P.base, "/x/checkout/.testnet-harness/matrix");
  assert.equal(P.state, `${P.base}/state`);
  assert.equal(P.runs, `${P.base}/runs`);
  assert.equal(P.db, `${P.state}/db`);
  assert.equal(P.config, `${P.state}/continuwuity.toml`);
  assert.equal(P.bridge, `${P.state}/bridge`);
  assert.equal(P.bridgeKey, `${P.state}/bridge/bridge.key`);
  assert.equal(P.bridgeState, `${P.state}/bridge/bridge.json`);
  assert.equal(P.alice, `${P.state}/alice`);
  assert.equal(P.testnet, "/x/checkout/.testnet-harness/testnet");
  assert.equal(P.run, null);
  for (const v of Object.values(P.files)) assert.equal(v, null);
  // nothing points into the interactive testnet
  const all = JSON.stringify(P);
  assert.ok(!all.includes("/x/checkout/.testnet/") && !all.endsWith("/.testnet\""));

  const R = matrixE2ePaths(root, "20261213-120000");
  assert.equal(R.run, `${P.runs}/20261213-120000`);
  assert.deepEqual(Object.keys(R.files).sort(), ["bridgeLog", "continuwuityConfig", "continuwuityLog", "matrixRooms", "personaLog", "radicaGroups", "result", "runnerLog"]);
  for (const f of Object.values(R.files)) assert.equal(path.dirname(f as string), R.run);
  // the artifact never holds the DB, the bridge key or the driver store
  for (const secretPath of [R.db, R.bridgeKey, R.bridgeState, R.alice]) assert.ok(!secretPath.startsWith(R.run + "/"), secretPath);
  assert.equal(path.basename(R.files.continuwuityConfig), "continuwuity.toml");
  assert.equal(path.basename(R.files.result), "result.json");
});

// ---------- ports ----------

test("matrixPort: unset → null, valid ports pass", () => {
  for (const raw of [undefined, null, ""]) assert.equal(matrixPort(raw), null);
  assert.equal(matrixPort("7695"), 7695);
  assert.equal(matrixPort(7695), 7695);
  assert.equal(matrixPort("1"), 1);
  assert.equal(matrixPort("65535"), 65535);
});

test("matrixPort: refuses bad values, 7509, 7510 and the testnet's own port", () => {
  for (const bad of ["0", "65536", "-1", "abc", "07695", "7695 ", " 7695", "76.9", "1e3", "999999"]) {
    assert.throws(() => matrixPort(bad), /must be a port number/, bad);
  }
  assert.throws(() => matrixPort("7509"), /7509 is the real Freenet node's port/);
  assert.throws(() => matrixPort(7509), /real Freenet node/);
  assert.throws(() => matrixPort("7510"), /7510 is the interactive testnet's port/);
  assert.throws(() => matrixPort("7690", [7690]), /taken by the test itself/);
  assert.throws(() => matrixPort("7690", ["7690"]), /taken by the test itself/);
  assert.equal(matrixPort("7695", [7690]), 7695);
  // the variable name shows up in the message
  assert.throws(() => matrixPort("x", [], "SOME_PORT"), /^Error: SOME_PORT must be a port number/);
});

// ---------- homeserver ----------

/** `key = value` lines under `[global]` → map (values as raw TOML text). */
function tomlKeys(toml: string): Record<string, string> {
  const out: Record<string, string> = {};
  let section = "";
  for (const line of toml.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const s = /^\[(.+)\]$/.exec(line);
    if (s) {
      section = s[1];
      continue;
    }
    const m = /^([a-z_]+) = (.*)$/.exec(line);
    assert.ok(m, `unexpected TOML line: ${line}`);
    assert.equal(section, "global", `${m![1]} outside [global]`);
    assert.ok(!(m![1] in out), `${m![1]} twice`);
    out[m![1]] = m![2];
  }
  return out;
}

test("continuwuityConfig: exactly the verified keys, loopback IPv4 only, federation off, no token", () => {
  const toml = continuwuityConfig({ port: 7695, dbDir: "/s/state/db" });
  assert.ok(toml.includes("[global]\n"));
  assert.deepEqual(tomlKeys(toml), {
    server_name: '"radica-e2e.localhost"',
    address: '["127.0.0.1"]',
    port: "7695",
    database_path: '"/s/state/db"',
    allow_federation: "false",
    trusted_servers: "[]",
    allow_announcements_check: "false",
    allow_registration: "true",
    force_disable_first_run_mode: "true",
    new_user_displayname_suffix: '""',
    allow_local_presence: "false",
    log_colors: "false",
  });
  assert.ok(!toml.includes("::1"), "no IPv6 bind");
  assert.ok(!/0\.0\.0\.0/.test(toml), "no wildcard bind");
  assert.ok(!/token/i.test(toml.split("\n").filter((l) => !l.startsWith("#")).join("\n")), "no registration token in the file");
  assert.ok(!/^registration_token/m.test(toml));
});

test("continuwuityConfig: paths with quotes/backslashes stay valid TOML strings; bad input refused", () => {
  const toml = continuwuityConfig({ port: 1, dbDir: 'C:\\a "b"' });
  assert.equal(tomlKeys(toml).database_path, '"C:\\\\a \\"b\\""');
  for (const port of [0, -1, 65536, 7695.5, "7695", NaN, undefined]) {
    assert.throws(() => continuwuityConfig({ port: port as number, dbDir: "/d" }), /bad port/, String(port));
  }
  assert.throws(() => continuwuityConfig({ port: 7695, dbDir: "" }), /dbDir is required/);
  assert.throws(() => continuwuityConfig({ port: 7695, dbDir: undefined as unknown as string }), /dbDir is required/);
});

test("continuwuityEnv: only PATH, HOME and the token; drops CONTINUWUITY_*/CONDUWUIT_*/CONDUIT_*/*_TOKEN", () => {
  const base = {
    PATH: "/nix/bin:/usr/bin",
    HOME: "/home/real",
    CONTINUWUITY_REGISTRATION_TOKEN: "caller-token",
    CONTINUWUITY_PORT: "7509",
    CONDUWUIT_ALLOW_FEDERATION: "true",
    CONDUIT_SERVER_NAME: "matrix.org",
    RADICA_GITHUB_TOKEN: "ghp_x",
    GITHUB_TOKEN: "ghs_y",
    MATRIX_ACCESS_TOKEN: "syt_z",
    DISPLAY: ":0",
    WAYLAND_DISPLAY: "wayland-0",
  };
  const env = continuwuityEnv(base, { token: "tok_ABC-123", home: "/s/state" });
  assert.deepEqual(env, { HOME: "/s/state", CONTINUWUITY_REGISTRATION_TOKEN: "tok_ABC-123", PATH: "/nix/bin:/usr/bin" });
  // Windows-style Path is kept as PATH; no PATH at all is fine
  assert.equal(continuwuityEnv({ Path: "C:\\bin" }, { token: "t", home: "/h" }).PATH, "C:\\bin");
  assert.deepEqual(continuwuityEnv({}, { token: "t", home: "/h" }), { HOME: "/h", CONTINUWUITY_REGISTRATION_TOKEN: "t" });
  assert.deepEqual(continuwuityEnv(undefined, { token: "t", home: "/h" }), { HOME: "/h", CONTINUWUITY_REGISTRATION_TOKEN: "t" });
  // the base is not modified
  assert.equal(base.CONTINUWUITY_REGISTRATION_TOKEN, "caller-token");
});

test("continuwuityEnv: refuses a missing/blank/whitespace token and a missing home", () => {
  for (const token of [undefined, "", "   ", "a b", "a\nb", 42]) {
    assert.throws(() => continuwuityEnv({}, { token: token as string, home: "/h" }), /registration token/, String(token));
  }
  assert.throws(() => continuwuityEnv({}, { token: "t", home: "" }), /home is required/);
});

test("registerBody: first call without auth, second with the UIAA registration-token stage", () => {
  assert.deepEqual(registerBody("tester", "pw"), { username: "tester", password: "pw", inhibit_login: false });
  assert.ok(!("auth" in registerBody("tester", "pw")));
  assert.deepEqual(registerBody("radicabot", "pw2", "tok", "sess1"), {
    username: "radicabot",
    password: "pw2",
    inhibit_login: false,
    auth: { type: "m.login.registration_token", token: "tok", session: "sess1" },
  });
  assert.deepEqual(registerBody("x", "p", "tok").auth, { type: "m.login.registration_token", token: "tok" });
  // never m.login.dummy (continuwuity refuses it with M_INVALID_PARAM)
  assert.ok(!JSON.stringify(registerBody("x", "p", "t", "s")).includes("m.login.dummy"));
});

// ---------- bridge env ----------

test("bridgeRoomsValue: map → BRIDGE_ROOMS string, empty for nothing", () => {
  assert.equal(bridgeRoomsValue({ [G1]: R1, [G3]: R3 }), `${G1}=${R1},${G3}=${R3}`);
  assert.equal(bridgeRoomsValue({}), "");
  assert.equal(bridgeRoomsValue(undefined), "");
});

test("BRIDGE_ENV_KEYS: every env variable bridge-matrix/src/config.js reads", () => {
  const src = fs.readFileSync(path.join(ROOT, "bridge-matrix/src/config.js"), "utf8");
  const read = new Set([...src.matchAll(/env\.([A-Z_]+)/g)].map((m) => m[1]));
  for (const m of src.matchAll(/positiveInt\(env, "([A-Z_]+)"/g)) read.add(m[1]);
  assert.ok(read.size >= 10, `found ${[...read]}`);
  for (const k of read) assert.ok(BRIDGE_ENV_KEYS.includes(k), `${k} missing from BRIDGE_ENV_KEYS`);
  assert.equal(new Set(BRIDGE_ENV_KEYS).size, BRIDGE_ENV_KEYS.length);
});

// secrets made at runtime: no credential-shaped literal in the repo (secret scanners)
const fakeSecret = (prefix: string) => prefix + randomBytes(12).toString("hex");
const [REG, BOT_TOKEN, PW] = [fakeSecret("reg_"), fakeSecret("syt_"), fakeSecret("pw-")];

const bridgeOpts = {
  homeserver: "http://127.0.0.1:7695",
  botToken: fakeSecret("syt_"),
  rooms: { [G1]: R1, [G3]: R3, [G4]: R4 },
  freenetWs: freenetWsUrl(7690),
  appPath: appPathOf(WEB),
  dataDir: "/s/state/bridge",
};

test("bridgeEnv: the test's settings; caller's *_TOKEN, homeserver vars and bridge settings dropped; base untouched", () => {
  const base = {
    PATH: "/nix/bin",
    HOME: "/home/real",
    LANG: "C.UTF-8",
    RADICA_GITHUB_TOKEN: "ghp_secret",
    github_token: "lower",
    MATRIX_ACCESS_TOKEN: "real-account-token",
    MATRIX_HOMESERVER: "https://matrix.org",
    BRIDGE_ROOMS: "privroom_real=!real:matrix.org",
    BRIDGE_KEY_FILE: "/home/real/bridge.key",
    LOG_WASM: "/elsewhere/log.wasm",
    FEED_WASM: "/elsewhere/contract.wasm",
    RADICA_MAX_PER_MIN: "1",
    MATRIX_MAX_PER_MIN: "1",
    CONTINUWUITY_REGISTRATION_TOKEN: "reg",
    CONDUWUIT_X: "1",
    conduit_y: "1",
    UNDEF: undefined,
  };
  const env = bridgeEnv(base, bridgeOpts);
  assert.deepEqual(env, {
    PATH: "/nix/bin",
    HOME: "/home/real",
    LANG: "C.UTF-8",
    MATRIX_HOMESERVER: "http://127.0.0.1:7695",
    MATRIX_ACCESS_TOKEN: bridgeOpts.botToken,
    BRIDGE_ROOMS: `${G1}=${R1},${G3}=${R3},${G4}=${R4}`,
    FREENET_WS: "ws://127.0.0.1:7690/v1/contract/command",
    RADICA_APP: `/v1/contract/web/${"A".repeat(43)}/`,
    DATA_DIR: "/s/state/bridge",
    POLL_MS: "2000",
  });
  assert.ok(!("LOG_WASM" in env) && !("FEED_WASM" in env) && !("BRIDGE_KEY_FILE" in env));
  assert.equal(base.MATRIX_ACCESS_TOKEN, "real-account-token");
  assert.equal(bridgeEnv({}, { ...bridgeOpts, pollMs: 750 }).POLL_MS, "750");
});

test("bridgeEnv output: accepted by the bridge's own loadConfig, no warning, token non-enumerable", () => {
  const env = bridgeEnv({ PATH: "/bin", RADICA_GITHUB_TOKEN: "ghp_secret" }, bridgeOpts);
  const config = loadConfig(env);
  assert.deepEqual(config.warnings, [], "no warning (no 'pair ignored', no plain-http warning on 127.0.0.1)");
  assert.deepEqual(config.rooms, { [G1]: R1, [G3]: R3, [G4]: R4 });
  assert.equal(config.homeserver, "http://127.0.0.1:7695");
  assert.equal(config.freenetWs, "ws://127.0.0.1:7690/v1/contract/command");
  assert.equal(config.app, bridgeOpts.appPath);
  assert.equal(config.dataDir, "/s/state/bridge");
  assert.equal(config.keyFile, "/s/state/bridge/bridge.key");
  assert.equal(config.pollMs, 2000);
  // the defaults: this checkout's wasm, the files the testnet build imports
  assert.equal(config.logWasm, path.join(ROOT, "ui/src/wasm/log.wasm"));
  assert.equal(config.feedWasm, path.join(ROOT, "ui/src/wasm/contract.wasm"));
  // the token is there, but never enumerable: logging or serializing the config cannot print it
  assert.equal(config.accessToken, bridgeOpts.botToken);
  assert.equal(Object.getOwnPropertyDescriptor(config, "accessToken")!.enumerable, false);
  assert.ok(!Object.keys(config).includes("accessToken"));
  assert.ok(!JSON.stringify(config).includes(bridgeOpts.botToken));
  assert.ok(!JSON.stringify(config).includes("ghp_secret"));
});

test("loadConfig accepts v12 room ids (TASK-101): the e2e creates rooms on the homeserver's default version", () => {
  // A real room version 12 id (continuwuity default, MSC4291): `!` + 43 URL-safe base64 characters, no `:server`.
  const V12 = "!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE";
  assert.equal(V12.length, 44);
  assert.match(V12, MATRIX_ROOM_ID_V12);
  const config = loadConfig(bridgeEnv({}, { ...bridgeOpts, rooms: { [G1]: V12, [G3]: R3 } }));
  assert.deepEqual(config.rooms, { [G1]: V12, [G3]: R3 });
  assert.deepEqual(config.warnings, []);
  // not a v12 shape (19 characters, no server): still a startup "pair ignored" warning, never a join
  const bad = loadConfig(bridgeEnv({}, { ...bridgeOpts, rooms: { [G1]: "!s4BrOpaqueRoomIdV12" } }));
  assert.equal(MATRIX_ROOM_ID_V12.test("!s4BrOpaqueRoomIdV12"), false);
  assert.deepEqual(bad.rooms, {});
  assert.ok(bad.warnings.some((w: string) => /pair ignored/.test(w)), bad.warnings.join("; "));
});

test("freenetWsUrl and appPathOf", () => {
  assert.equal(freenetWsUrl(7690), "ws://127.0.0.1:7690/v1/contract/command");
  const key = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
  assert.equal(appPathOf(`http://127.0.0.1:7690/v1/contract/web/${key}/`), `/v1/contract/web/${key}/`);
  assert.equal(appPathOf(`https://localhost/v1/contract/web/${key}/`), `/v1/contract/web/${key}/`);
  for (const bad of [
    `http://127.0.0.1:7690/v1/contract/web/${key}`, // no trailing slash
    `http://127.0.0.1:7690/v1/contract/web/${key}/index.html`,
    `http://127.0.0.1:7690/v1/contract/web/0OIl${"a".repeat(40)}/`, // not base58
    `http://127.0.0.1:7690/v1/contract/web/short/`,
    `/v1/contract/web/${key}/`,
    "",
    undefined,
  ]) {
    assert.throws(() => appPathOf(bad as string), /not a contract web URL/, String(bad));
  }
});

// ---------- expected lines ----------

test("expectedInbound is shared/bridge.js relayText", () => {
  assert.equal(expectedInbound("tester", "m2r n1"), "[Matrix] tester: m2r n1");
  assert.equal(expectedInbound("tester", "m2r n1"), relayText("tester", "m2r n1"));
  assert.equal(expectedInbound("", "x"), relayText("", "x"));
  assert.equal(expectedInbound("a\nb", "  y  "), relayText("a\nb", "  y  "));
});

test("expectedOutbound: radicaToMatrix's body, key prefix without a name, the name when verified", () => {
  assert.equal(expectedOutbound(ALICE, "r2m n1"), "def01c57: r2m n1");
  assert.equal(expectedOutbound(ALICE, "r2m n1", "Alice (testnet)"), "Alice (testnet): r2m n1");
  for (const name of ["", "Alice (testnet)"]) {
    const req = radicaToMatrix({ id: "msg_1", sender: ALICE, text: "r2m n1" }, name, G1)!;
    assert.equal(expectedOutbound(ALICE, "r2m n1", name), req.content.body);
    assert.ok(req.content[BRIDGE_CONTENT_KEY]);
  }
  assert.throws(() => expectedOutbound(ALICE, "   "), /empty text/);
});

test("outboundBodies: the two accepted bodies (named, hex), deduplicated when no name", () => {
  assert.deepEqual(outboundBodies(ALICE, "Alice (testnet)", "r2m n1"), ["Alice (testnet): r2m n1", "def01c57: r2m n1"]);
  assert.deepEqual(outboundBodies(ALICE, "", "r2m n1"), ["def01c57: r2m n1"]);
});

test("quietWindowMs: 3 polls + 6 s, at least 12 s", () => {
  assert.equal(quietWindowMs(), 12_000);
  assert.equal(quietWindowMs(2000), 12_000);
  assert.equal(quietWindowMs(1000), 12_000);
  assert.equal(quietWindowMs(5000), 21_000);
});

// ---------- bridge log ----------

/** The bridge's stdout for these `log(...)` calls, through main.js's own `log` (ISO time + console.log joining). */
function realLog(calls: unknown[][]): string {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    for (const c of calls) bridgeLogFn(...c);
  } finally {
    console.log = orig;
  }
  return lines.join("\n") + "\n";
}

const SEED = new Uint8Array(32).map((_, i) => i + 1);
const KEY = publicKeyOf(SEED);
const APP = `/v1/contract/web/${"B".repeat(44)}/`;
const BOT = `@radicabot:${MATRIX_SERVER_NAME}`;
// copied from bridge-matrix/src/main.js (run, startup, joinRooms, refreshRooms, stop), label = "Matrix"
const label = "Matrix";
const mainCalls = (createdKey: boolean): unknown[][] => [
  ...(createdKey ? [["created a new bridge key in", "/s/state/bridge/bridge.key"]] : []),
  [`[bridge] Radica bridge key (the group owner pastes it in Radica: ${"group -> Add bridge"}):`, KEY],
  [`[bridge] Radica app path: ${APP} (must match the path you open Radica at)`],
  ["connected to", "ws://127.0.0.1:7690/v1/contract/command"],
  [`[bridge] ${label} bot account:`, BOT],
  [`[bridge] joined ${label} room ${R1} for ${G1}`],
  [`[bridge] joined ${label} room ${R3} for ${G3}`],
  [`[bridge] ${G4}: stopped, ${`${label} room ${R4} is end-to-end encrypted (not supported in v1)`} (restart the bridge after fixing it)`],
  [`[bridge] ${G1}: ${"bridging"}`],
  [`[bridge] ${G3}: ${"the bridge is not a member (never added, or removed)"}`],
  [`[bridge] ${G4}: ${"bridging"}`],
  [`[bridge] ${G1}: send to ${label} failed (HTTP 502), retry next tick`],
];

test("bridgeLog: the real main.js lines → key, app, bot, joined rooms, per-group status lines", () => {
  const text = realLog(mainCalls(false));
  assert.match(text, /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z \[bridge\] Radica bridge key/);
  const L = bridgeLog(text);
  assert.equal(L.key, KEY);
  assert.equal(L.app, APP);
  assert.equal(L.bot, BOT);
  assert.equal(L.createdKey, false);
  assert.deepEqual(L.joined, { [G1]: R1, [G3]: R3 });
  assert.deepEqual(L.rooms[G1], ["bridging", `send to ${label} failed (HTTP 502), retry next tick`]);
  assert.deepEqual(L.rooms[G3], ["the bridge is not a member (never added, or removed)"]);
  assert.deepEqual(L.rooms[G4], [
    `stopped, Matrix room ${R4} is end-to-end encrypted (not supported in v1) (restart the bridge after fixing it)`,
    "bridging",
  ]);
  assert.deepEqual(L.warnings, []);
});

test("bridgeLog: created key, config warnings, first key/app/bot wins, uppercase hex lowered, CRLF, junk", () => {
  const warn = realLog([["[config] warning:", `BRIDGE_ROOMS: "!x" for ${G1} is not a Matrix room id, pair ignored`]]);
  const again = realLog([[`[bridge] Radica bridge key (x):`, "f".repeat(64)], [`[bridge] Matrix bot account:`, "@other:hs"]]);
  const upper = realLog([[`[bridge] Radica bridge key (x):`, "AB".repeat(32)]]);
  const L = bridgeLog((warn + realLog(mainCalls(true)) + again).replace(/\n/g, "\r\n") + "garbage\n\n[bridge] not a room line\n");
  assert.equal(L.createdKey, true);
  assert.equal(L.key, KEY);
  assert.equal(L.bot, BOT);
  assert.deepEqual(L.warnings, [`BRIDGE_ROOMS: "!x" for ${G1} is not a Matrix room id, pair ignored`]);
  assert.equal(bridgeLog(upper).key, "ab".repeat(32));
  // nothing → empty result
  for (const t of ["", undefined, null]) {
    assert.deepEqual(bridgeLog(t as string), { key: null, app: null, bot: null, createdKey: false, rooms: {}, joined: {}, warnings: [] });
  }
  // a key that is not 64 hex is not a key
  assert.equal(bridgeLog(realLog([[`[bridge] Radica bridge key (x):`, "abc"]])).key, null);
});

test("ANNOUNCEMENT is the bridge's own text (the test compares against relay.js, not a copy)", () => {
  assert.match(ANNOUNCEMENT, /bridged to Matrix/);
  const src = fs.readFileSync(path.join(ROOT, "ui/scripts/matrix-bridge-e2e.mjs"), "utf8");
  assert.match(src, /ANNOUNCEMENT/);
  assert.ok(!src.includes("This group is bridged to Matrix"), "no copied announcement text in the runner");
});

// ---------- leaks ----------

test("findLeaks: names of files and secrets only, never values; empty secrets ignored", () => {
  const secrets = { registrationToken: REG, botToken: BOT_TOKEN, testerPassword: PW, empty: "", notString: 42 };
  const texts = {
    "bridge.log": `2026 [bridge] Matrix bot account: @radicabot:x\nAuthorization: Bearer ${BOT_TOKEN}\n`,
    "continuwuity.log": `registered tester with ${REG} and ${REG} again`,
    "persona.log": "clean",
    "runner.log": "",
  };
  const hits = findLeaks(texts, secrets);
  assert.deepEqual(hits, [
    { file: "bridge.log", secret: "botToken" },
    { file: "continuwuity.log", secret: "registrationToken" },
  ]);
  const flat = JSON.stringify(hits);
  for (const v of [REG, BOT_TOKEN, PW]) assert.ok(!flat.includes(v), "a value in the result");
  for (const h of hits) assert.deepEqual(Object.keys(h).sort(), ["file", "secret"]);
  assert.deepEqual(findLeaks(texts, {}), []);
  assert.deepEqual(findLeaks({}, secrets), []);
  assert.deepEqual(findLeaks(undefined, undefined), []);
  assert.deepEqual(findLeaks({ a: "x" }, { e: "" }), []);
  // arrays: the index is the name
  assert.deepEqual(findLeaks(["no", "has s3cr3t"], ["s3cr3t"]), [{ file: "1", secret: "0" }]);
  // one file with two secrets → two hits
  assert.equal(findLeaks({ f: `${BOT_TOKEN} ${PW}` }, secrets).length, 2);
});

test("secretValues: non-empty strings, deduplicated, longest first; redact replaces each", () => {
  const vals = secretValues({ a: "abc", b: "abcdef", c: "", d: "abc", e: 7, f: "zz" });
  assert.deepEqual(vals, ["abcdef", "abc", "zz"]);
  assert.deepEqual(secretValues(undefined), []);
  // longest first: a secret that contains another is redacted whole
  assert.equal(redact("x abcdef y abc zz", vals), `x ${REDACTED} y ${REDACTED} ${REDACTED}`);
});

// ---------- persona driver protocol ----------

test("DRIVER_OPS: the planned ops and their required arguments", () => {
  assert.deepEqual(DRIVER_OPS, {
    whoami: [],
    createGroup: ["name"],
    addBridge: ["roomId", "key"],
    send: ["roomId", "text"],
    messages: ["roomId"],
    room: ["roomId"],
    quit: [],
  });
});

test("driver request: encode → one line → parse gives the same id, op and args", () => {
  const line = encodeDriverRequest(3, "send", { roomId: G1, text: "r2m héllo\nline2 \"q\"" });
  assert.ok(line.endsWith("\n"));
  assert.equal(line.indexOf("\n"), line.length - 1, "exactly one line, the newline in the text is escaped");
  assert.deepEqual(parseDriverRequest(line), { id: 3, op: "send", args: { roomId: G1, text: "r2m héllo\nline2 \"q\"" } });
  assert.deepEqual(parseDriverRequest(encodeDriverRequest("a1", "whoami")), { id: "a1", op: "whoami", args: {} });
  assert.deepEqual(parseDriverRequest(encodeDriverRequest(0, "quit")), { id: 0, op: "quit", args: {} });
  // extra arguments pass through
  assert.deepEqual(parseDriverRequest(encodeDriverRequest(1, "room", { roomId: G1, extra: "x" })).args, { roomId: G1, extra: "x" });
});

test("encodeDriverRequest: refuses unknown ops, bad ids, missing args, id/op as arguments", () => {
  assert.throws(() => encodeDriverRequest(1, "deleteEverything"), /unknown op deleteEverything/);
  assert.throws(() => encodeDriverRequest(1, "toString"), /unknown op toString/); // not an inherited key
  assert.throws(() => encodeDriverRequest(1, "__proto__"), /unknown op/);
  for (const id of [-1, 1.5, "", null, undefined, {}, NaN]) assert.throws(() => encodeDriverRequest(id as number, "whoami"), /bad id/, String(id));
  assert.throws(() => encodeDriverRequest(1, "createGroup", {}), /createGroup needs name/);
  assert.throws(() => encodeDriverRequest(1, "createGroup", { name: "" }), /createGroup needs name/);
  assert.throws(() => encodeDriverRequest(1, "addBridge", { roomId: G1 }), /addBridge needs key/);
  assert.throws(() => encodeDriverRequest(1, "send", { roomId: G1, text: 5 as unknown as string }), /send needs text/);
  assert.throws(() => encodeDriverRequest(1, "whoami", { id: 2 } as Record<string, unknown>), /id and op are not arguments/);
  assert.throws(() => encodeDriverRequest(1, "whoami", { op: "quit" }), /id and op are not arguments/);
});

test("parseDriverRequest (driver side): unknown ops and malformed lines refused with the id when there is one", () => {
  const err = (line: string) => {
    try {
      parseDriverRequest(line);
    } catch (e) {
      return { message: (e as Error).message, id: (e as { id: unknown }).id };
    }
    assert.fail(`accepted ${line}`);
  };
  assert.deepEqual(err('{"id":7,"op":"rm -rf"}'), { message: 'unknown op "rm -rf"', id: 7 });
  assert.deepEqual(err('{"id":7,"op":"constructor"}'), { message: 'unknown op "constructor"', id: 7 });
  assert.deepEqual(err('{"id":7}'), { message: "unknown op undefined", id: 7 });
  assert.deepEqual(err('{"id":"x","op":"send","roomId":"' + G1 + '"}'), { message: "send needs text", id: "x" });
  assert.deepEqual(err("not json"), { message: "not JSON", id: null });
  assert.deepEqual(err(""), { message: "not JSON", id: null });
  assert.deepEqual(err("[1,2]"), { message: "not a JSON object", id: null });
  assert.deepEqual(err("null"), { message: "not a JSON object", id: null });
  assert.deepEqual(err('"whoami"'), { message: "not a JSON object", id: null });
  assert.deepEqual(err('{"op":"whoami"}'), { message: "missing or bad id", id: null });
  assert.deepEqual(err('{"id":-1,"op":"whoami"}'), { message: "missing or bad id", id: null });
  assert.deepEqual(err('{"id":1.5,"op":"whoami"}'), { message: "missing or bad id", id: null });
});

test("driver reply: encode (driver) → parse (test) round trip, success and failure", () => {
  const ok = encodeDriverReply(4, true, { roomId: G1 });
  assert.ok(ok.endsWith("\n") && ok.indexOf("\n") === ok.length - 1);
  assert.deepEqual(parseDriverReply(ok), { id: 4, ok: true, result: { roomId: G1 } });
  assert.deepEqual(parseDriverReply(encodeDriverReply(5, true, undefined)), { id: 5, ok: true, result: null });
  assert.deepEqual(parseDriverReply(encodeDriverReply("q", true, null)), { id: "q", ok: true, result: null });
  assert.deepEqual(parseDriverReply(encodeDriverReply(6, false, new Error("group not found"))), { id: 6, ok: false, error: "group not found" });
  assert.deepEqual(parseDriverReply(encodeDriverReply(6, false, "plain")), { id: 6, ok: false, error: "plain" });
  assert.deepEqual(parseDriverReply(encodeDriverReply(6, false, undefined)), { id: 6, ok: false, error: "error" });
  // a refused request without an id is encoded with id null, which the test side does not take as a reply to anything
  const noId = encodeDriverReply(null, false, new Error("not JSON"));
  assert.deepEqual(JSON.parse(noId), { id: null, ok: false, error: "not JSON" });
  assert.equal(parseDriverReply(noId), null);
  // an error reply never carries a stack
  assert.ok(!encodeDriverReply(1, false, new Error("x")).includes("at "));
});

test("parseDriverReply: malformed replies → null", () => {
  for (const line of [
    "",
    "not json",
    "[persona] alice connected", // a log line on the wrong stream
    "null",
    "[]",
    '"ok"',
    "{}",
    '{"ok":true}',
    '{"id":1}',
    '{"id":1,"ok":"true"}',
    '{"id":1,"ok":1}',
    '{"id":-2,"ok":true}',
    '{"id":"","ok":true}',
    '{"id":1,"ok":false}',
    '{"id":1,"ok":false,"error":{"message":"x"}}',
  ]) {
    assert.equal(parseDriverReply(line), null, line);
  }
  assert.deepEqual(parseDriverReply('{"id":1,"ok":true}'), { id: 1, ok: true, result: null });
});

// ---------- persona driver: build entry and refusals ----------

test("build.mjs bundles personaDriver.ts to build/persona.mjs next to seed.mjs", () => {
  const src = fs.readFileSync(path.join(UI, "testnet/build.mjs"), "utf8");
  assert.match(src, /"persona\.mjs":\s*"personaDriver\.ts"/);
  assert.match(src, /"seed\.mjs":\s*"seed\.ts"/);
  assert.ok(fs.existsSync(path.join(UI, "testnet/personaDriver.ts")));
  // the driver speaks the lib's protocol, not a copy of it
  const drv = fs.readFileSync(path.join(UI, "testnet/personaDriver.ts"), "utf8");
  assert.match(drv, /import \{ encodeDriverReply, parseDriverRequest \} from "\.\.\/scripts\/matrix-e2e-lib\.mjs"/);
  assert.ok(!/saveFeed/.test(drv.replace(/\/\/.*$/gm, "")), "the driver never saves the persona's feed");
});

/** Run the driver source with stripped types; it must refuse before loading any client code (no node, no store). */
function runDriver(args: string[], env: Record<string, string>) {
  const clean: Record<string, string> = { PATH: process.env.PATH ?? "", ...env };
  return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", path.join(UI, "testnet/personaDriver.ts"), ...args], {
    env: clean,
    encoding: "utf8",
    timeout: 30_000,
    input: "",
  });
}

test("persona driver: refuses without --persona, with an unknown persona, without RADICA_HOME/RADICA_WEB_URL (exit 2)", () => {
  const both = { RADICA_HOME: "/nonexistent/radica-home", RADICA_WEB_URL: "http://127.0.0.1:1/" };
  const cases: [string[], Record<string, string>, RegExp][] = [
    [[], both, /usage: persona\.mjs --persona <id>/],
    [["--persona"], both, /usage/],
    [["--persona", "alice", "extra"], both, /usage/],
    [["--persona", "mallory"], both, /unknown persona mallory/],
    [["--persona", "alice"], { RADICA_WEB_URL: both.RADICA_WEB_URL }, /RADICA_HOME is not set/],
    [["--persona", "alice"], { RADICA_HOME: both.RADICA_HOME }, /RADICA_WEB_URL is not set/],
  ];
  for (const [args, env, re] of cases) {
    const r = runDriver(args, env);
    assert.equal(r.status, 2, `${args.join(" ")}: exit ${r.status}, ${r.stderr}`);
    assert.match(r.stderr, re);
    assert.equal(r.stdout, "", "nothing on stdout (the reply stream)");
  }
  assert.ok(!fs.existsSync("/nonexistent/radica-home"));
});
