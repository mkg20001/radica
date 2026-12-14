// Helpers of the local testnet runner (scripts/testnet.mjs, TASK-093). Pure except `newFdevKey` / `newPohIssuer`
// (key generation), so `ui/tests/testnetLib.test.ts` can check them without a node. Cross-platform: `path.join` for the
// platform the runner is on, `platform` passed in where the answer differs (fdev's key directory).
import { createHash, generateKeyPairSync } from "node:crypto";
import path from "node:path";

export const DEFAULT_PORT = 7510;
/** The user's real node: never the testnet's. */
export const REAL_NODE_PORT = 7509;
/** fdev key names on Linux/macOS, where `.testnet/` holds fdev's whole key directory. */
export const KEY_NAMES = { radica: "radica-testnet", mock: "radica-viso-mock" };
/** Variables freenet and fdev read in place of their flags: removed from their environment, every value goes as a flag. */
export const NODE_ENV_DROP = ["MODE", "WS_API_PORT", "DATA_DIR", "CONFIG_DIR", "LOG_DIR", "FREENET_NODE_URL"];
export const TESTNET_POH_KEY_ID = "google:verified:testnet";
/** fedlink (TASK-105): the base of the bridge's and GoToSocial's ports is the testnet port plus this. */
export const FEDLINK_PORT_OFFSET = 200;
/** Ports no fedlink process ever takes: the real node, the interactive testnet, the harness testnet. */
export const FEDLINK_REFUSED_PORTS = [REAL_NODE_PORT, 7510, 7520];
const KEY_RE = "[1-9A-HJ-NP-Za-km-z]{32,64}";

export const USAGE = `Usage: node ui/scripts/testnet.mjs [--fresh] [--no-app] [--messenger] [--fedlink | --no-fedlink]
       node ui/scripts/testnet.mjs --attach [--messenger]
  --fresh       wipe the state dir (.testnet/ or RADICA_TESTNET_DIR) first (also RADICA_TESTNET_FRESH=1)
  --no-app      node + publish + seed, then wait for Ctrl-C (npm run testnet)
  --messenger   open the messenger window (radica-messenger) instead of Radica
  (default)     also a local fedlink bridge and a GoToSocial on loopback (TASK-105, TASK-102), best-effort:
                <state>/fedlink/status.json says whether they run and why not; missing tools (fedlink-bridge, gotosocial:
                nix run .#desktop-testnet or nix develop .#testnet has them) or a fedlink port clash only turn fedlink off
  --fedlink     fedlink on (as the default), but a bad fedlink port plan fails the run (also RADICA_TESTNET_FEDLINK=1)
  --no-fedlink  no fedlink bridge, no GoToSocial, no status.json; the build has no fediverse bridge (also
                RADICA_TESTNET_FEDLINK=0). A flag beats the environment
  --attach      open a second app (instance B, profile .testnet/desktop-b) on the testnet another runner already started
                on the same port (npm run app:testnet-b); starts no node, never publishes or seeds, leaves the node running;
                takes neither --fedlink nor --no-fedlink (B sees A's bridge through the build) and ignores RADICA_TESTNET_FEDLINK
Environment: RADICA_TESTNET_PORT (default ${DEFAULT_PORT}; ${REAL_NODE_PORT} is refused), FREENET_BIN, FDEV_BIN,
             RADICA_TESTNET_DIR (state dir, absolute or relative to the checkout; default .testnet; the headless harness
             uses .testnet-harness/testnet so it never touches an interactive testnet's files)
             RADICA_TESTNET_FEDLINK (0 or 1; unset or empty: fedlink on, best-effort)
             with fedlink: RADICA_TESTNET_FEDLINK_PORT (base, default testnet port + ${FEDLINK_PORT_OFFSET}: bridge base+1, its admin
             API base+2, GoToSocial base+3), FEDLINK_BRIDGE_BIN (default fedlink-bridge), GOTOSOCIAL_BIN (default gotosocial),
             GOTOSOCIAL_WEB_DIR (default <gotosocial>/../share/gotosocial/web)`;

/** The checkout this script belongs to (ui/scripts/../..): what a relative RADICA_TESTNET_DIR is resolved against. */
export const CHECKOUT_ROOT = path.resolve(import.meta.dirname, "..", "..");

/** `RADICA_TESTNET_DIR` → an absolute state dir, or undefined (unset or empty: the default `<root>/.testnet`). Relative
 *  values are resolved against the checkout `root`. Refuses the checkout itself and any directory containing it
 *  (`--fresh` wipes the state dir). */
export function testnetDirOption(raw, root = CHECKOUT_ROOT) {
  if (raw === undefined || raw === "") return undefined;
  const dir = path.resolve(root, raw);
  const rel = path.relative(dir, path.resolve(root));
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)))
    throw new Error(`RADICA_TESTNET_DIR must not be the checkout or a directory containing it (got ${raw})`);
  return dir;
}

/** Runner options from `argv` (after the script) and `env`; throws on unknown flags, on a bad or real-node port and on a
 *  bad RADICA_TESTNET_DIR. `o.dir`: the state dir (absolute), or undefined for the default `<root>/.testnet`.
 *  fedlink (TASK-102: on by default for the runner that starts the testnet): `o.fedlink` = the port plan (`fedlinkPorts`)
 *  when on, absent when off; `o.fedlinkSkip` = why the default-mode port plan does not work (fedlink then off, the run goes
 *  on). Precedence: `--fedlink` / `--no-fedlink` > RADICA_TESTNET_FEDLINK (`1` / `0`, read only without a flag; any other
 *  non-empty value throws) > default on. An explicit on (`--fedlink`, `=1`) throws on a bad port plan. `--attach` refuses
 *  both flags and ignores the variable (only A starts fedlink). */
export function parseOptions(argv, env, root = CHECKOUT_ROOT) {
  const o = { fresh: false, noApp: false, messenger: false, attach: false, help: false, port: DEFAULT_PORT };
  let freshFlag = false;
  let fedlinkFlag = false;
  let noFedlinkFlag = false;
  for (const a of argv) {
    if (a === "--fresh") freshFlag = true;
    else if (a === "--fedlink") fedlinkFlag = true;
    else if (a === "--no-fedlink") noFedlinkFlag = true;
    else if (a === "--attach") o.attach = true;
    else if (a === "--no-app") o.noApp = true;
    else if (a === "--messenger") o.messenger = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown option ${a}\n${USAGE}`);
  }
  if (fedlinkFlag && noFedlinkFlag) throw new Error(`--fedlink cannot be combined with --no-fedlink\n${USAGE}`);
  if (o.attach && freshFlag) throw new Error(`--attach cannot be combined with --fresh: it never touches the testnet's state\n${USAGE}`);
  if (o.attach && o.noApp) throw new Error(`--attach cannot be combined with --no-app: attaching only opens an app\n${USAGE}`);
  if (o.attach && (fedlinkFlag || noFedlinkFlag))
    throw new Error(`--attach cannot be combined with ${fedlinkFlag ? "--fedlink" : "--no-fedlink"}: only the runner that started the testnet starts (and stops) fedlink\n${USAGE}`);
  // RADICA_TESTNET_FRESH=1 is ignored by --attach (a shell may keep it exported from an earlier run): attach never wipes
  o.fresh = !o.attach && (freshFlag || env.RADICA_TESTNET_FRESH === "1");
  const rawPort = env.RADICA_TESTNET_PORT;
  if (rawPort !== undefined && rawPort !== "") {
    if (!/^[1-9][0-9]{0,4}$/.test(rawPort) || Number(rawPort) > 65535) throw new Error(`RADICA_TESTNET_PORT must be a port number (got ${rawPort})`);
    o.port = Number(rawPort);
  }
  if (o.port === REAL_NODE_PORT) throw new Error(`RADICA_TESTNET_PORT ${REAL_NODE_PORT} is the real Freenet node's port: the testnet never uses it`);
  const dir = testnetDirOption(env.RADICA_TESTNET_DIR, root);
  if (dir !== undefined) o.dir = dir; // absent by default
  if (o.attach) return o; // fedlink: A only (RADICA_TESTNET_FEDLINK is ignored by --attach, as RADICA_TESTNET_FRESH)
  const mode = fedlinkFlag ? "on" : noFedlinkFlag ? "off" : fedlinkEnvMode(env.RADICA_TESTNET_FEDLINK);
  if (mode === "on") o.fedlink = fedlinkPorts(o.port, env.RADICA_TESTNET_FEDLINK_PORT);
  else if (mode === "default") {
    try {
      o.fedlink = fedlinkPorts(o.port, env.RADICA_TESTNET_FEDLINK_PORT);
    } catch (e) {
      o.fedlinkSkip = e.message; // default mode: a port clash turns fedlink off, the testnet still runs
    }
  }
  return o;
}

/** RADICA_TESTNET_FEDLINK → "on" (`1`), "off" (`0`) or "default" (unset or empty); throws on anything else. */
export function fedlinkEnvMode(raw) {
  if (raw === undefined || raw === "") return "default";
  if (raw === "1") return "on";
  if (raw === "0") return "off";
  throw new Error(`RADICA_TESTNET_FEDLINK must be 0 or 1 (got ${raw}); unset, fedlink is on, best-effort`);
}

/** The fedlink port plan for testnet `port`: `{ base, bridge, admin, gts }` = base + 1, 2, 3, base = `rawBase`
 *  (RADICA_TESTNET_FEDLINK_PORT) or port + FEDLINK_PORT_OFFSET. Throws on a bad base, a port past 65535, one of
 *  FEDLINK_REFUSED_PORTS or the testnet's own port. */
export function fedlinkPorts(port, rawBase) {
  let base = port + FEDLINK_PORT_OFFSET;
  if (rawBase !== undefined && rawBase !== "") {
    if (!/^[1-9][0-9]{0,4}$/.test(rawBase)) throw new Error(`RADICA_TESTNET_FEDLINK_PORT must be a port number (got ${rawBase})`);
    base = Number(rawBase);
  }
  const plan = { base, bridge: base + 1, admin: base + 2, gts: base + 3 };
  for (const [what, p] of [["bridge", plan.bridge], ["bridge admin", plan.admin], ["GoToSocial", plan.gts]]) {
    if (p > 65535) throw new Error(`the fedlink ${what} port would be ${p} (base ${base}): set RADICA_TESTNET_FEDLINK_PORT lower`);
    if (FEDLINK_REFUSED_PORTS.includes(p))
      throw new Error(`the fedlink ${what} port would be ${p}, which fedlink never uses (${FEDLINK_REFUSED_PORTS.join(", ")}: real node and testnets): set RADICA_TESTNET_FEDLINK_PORT`);
    if (p === port) throw new Error(`the fedlink ${what} port would be the testnet's own port ${port}: set RADICA_TESTNET_FEDLINK_PORT`);
  }
  return plan;
}

/** Every path of the testnet layout of checkout `root`, in state dir `dir` (default `<root>/.testnet`; the runner passes
 *  `parseOptions(...).dir`, i.e. RADICA_TESTNET_DIR). */
export function testnetPaths(root, dir = path.join(root, ".testnet")) {
  const T = dir;
  const node = path.join(T, "node");
  const keys = path.join(T, "keys");
  const build = path.join(T, "build");
  const web = path.join(T, "web");
  const seed = path.join(T, "seed");
  const fedlink = path.join(T, "fedlink");
  const fbridge = path.join(fedlink, "bridge");
  const gts = path.join(fedlink, "gts");
  return {
    root,
    ui: path.join(root, "ui"),
    T,
    node,
    nodeData: path.join(node, "data"),
    nodeConfig: path.join(node, "config"),
    nodeLogs: path.join(node, "logs"),
    nodeOut: path.join(node, "freenet.out"),
    nodePid: path.join(T, "node.pid"),
    keys,
    radicaKey: path.join(keys, "radica.toml"),
    mockKey: path.join(keys, "viso-mock.toml"),
    pohKey: path.join(keys, "poh-issuer.json"),
    build,
    buildConfig: path.join(build, "config.json"),
    radicaDist: path.join(build, "radica-dist"),
    seedBundle: path.join(build, "seed.mjs"),
    web,
    webRadica: path.join(web, "radica"),
    webMock: path.join(web, "viso-mock"),
    published: path.join(T, "published.json"),
    seed,
    seedMarker: path.join(seed, "seeded.json"),
    desktop: path.join(T, "desktop"),
    desktopB: path.join(T, "desktop-b"),
    // fedlink (TASK-105, on by default since TASK-102): state wiped by --fresh with the rest; logs next to the node's (copied by ci:e2e)
    fedlink,
    fedlinkStatus: path.join(fedlink, "status.json"),
    fedlinkBridge: fbridge,
    fedlinkToml: path.join(fbridge, "fedlink.toml"),
    fedlinkDb: path.join(fbridge, "fedlink.sqlite"),
    fedlinkPortal: path.join(fbridge, "portal"),
    fedlinkGts: gts,
    gtsConfig: path.join(gts, "config.yaml"),
    gtsDb: path.join(gts, "gts.db"),
    gtsStorage: path.join(gts, "storage"),
    gtsToken: path.join(gts, "token.json"),
    gtsPassword: path.join(gts, "password.json"),
    bridgeOut: path.join(node, "fedlink-bridge.out"),
    gtsOut: path.join(node, "gotosocial.out"),
  };
}

/** The desktop instance id an attached app runs as (`RADICA_TESTNET_INSTANCE`, title "Radica (testnet B)"). */
export const ATTACH_INSTANCE = "b";

/** What `--attach` opens, from `published.json` (`published`, null when missing or unreadable) and the port: `{ ok: true,
 *  radicaUrl, mockUrl, profileDir, instance }`, or `{ ok: false, reason }`. `names`: the fdev key names the runner
 *  published under (`fdevKeyTargets(...).names`; Windows adds a per-checkout suffix). Pure: the live checks (node.pid,
 *  /v1/version, Radica answering) are the runner's. */
export function attachPlan(paths, published, port, names = KEY_NAMES) {
  if (!published || typeof published !== "object" || Array.isArray(published)) return { ok: false, reason: `${paths.published} is missing or unreadable` };
  const keyRe = new RegExp(`^${KEY_RE}$`);
  const keys = {};
  for (const which of ["radica", "mock"]) {
    const entry = published[names[which]];
    const key = entry && typeof entry === "object" ? entry.key : undefined;
    if (typeof key !== "string" || !keyRe.test(key)) return { ok: false, reason: `${paths.published} has no ${names[which]} entry` };
    keys[which] = key;
  }
  return {
    ok: true,
    radicaUrl: webUrl(port, keys.radica),
    mockUrl: webUrl(port, keys.mock),
    profileDir: paths.desktopB,
    instance: ATTACH_INSTANCE,
  };
}

/** The error `--attach` exits with when no testnet runs on `port`. */
export const noTestnetMessage = (port) =>
  `No testnet runs on 127.0.0.1:${port}: start \`nix run .#desktop-testnet\` (or \`npm run testnet\`) first.`;

/** The contract URL a node on `port` serves web container `key` at. */
export const webUrl = (port, key) => `http://127.0.0.1:${port}/v1/contract/web/${key}/`;

/** fdev's website key file (`fdev website init` writes the same): ed25519 seed and public key, hex. */
export function fdevKeyToml(seedHex, pubHex) {
  if (!/^[0-9a-f]{64}$/.test(seedHex) || !/^[0-9a-f]{64}$/.test(pubHex)) throw new Error("fdev key: seed and public key must be 32 bytes of hex");
  return `[keys]\nsigning_key = "${seedHex}"\nverifying_key = "${pubHex}"\n`;
}

/** The environment that makes fdev read its keys from the testnet (`dirs::config_dir()`): Linux/BSD `XDG_CONFIG_HOME`,
 *  macOS `HOME`. Windows has no override (Known Folder API): `{}`, the keys go to %APPDATA% (`fdevKeyTargets`). */
export function fdevEnv(platform, T, _env = {}) {
  if (platform === "win32") return {};
  if (platform === "darwin") return { HOME: path.join(T, "fdev-home") };
  return { XDG_CONFIG_HOME: path.join(T, "fdev") };
}

/** Where fdev looks for the two key files and under which names. `outside`: the directory is not in `.testnet/` (Windows:
 *  the user's own %APPDATA%\freenet\website-keys, names unique to this checkout, so nothing of another checkout or the
 *  user's own sites is ever overwritten; a state dir other than `<root>/.testnet` gets names of its own too). */
export function fdevKeyTargets(platform, T, env, root) {
  if (platform === "win32") {
    if (!env.APPDATA) throw new Error("APPDATA is not set: cannot find fdev's key directory");
    // the default state dir keeps the checkout's hash; another one (RADICA_TESTNET_DIR) gets its own names
    const id = path.resolve(T) === path.resolve(root, ".testnet") ? path.resolve(root) : `${path.resolve(root)}\0${path.resolve(T)}`;
    const h = createHash("sha256").update(id).digest("hex").slice(0, 8);
    return {
      dir: path.join(env.APPDATA, "freenet", "website-keys"),
      names: { radica: `${KEY_NAMES.radica}-${h}`, mock: `${KEY_NAMES.mock}-${h}` },
      outside: true,
    };
  }
  const configDir = platform === "darwin" ? path.join(T, "fdev-home", "Library", "Application Support") : path.join(T, "fdev");
  return { dir: path.join(configDir, "freenet", "website-keys"), names: { ...KEY_NAMES }, outside: false };
}


/** `fdev website list` output (`<name>  <key>` per line) → `{ name: key }`. */
export function parseFdevList(stdout) {
  const out = {};
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = new RegExp(`^\\s*(\\S+)\\s+(${KEY_RE})\\s*$`).exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** `fdev website publish|update` output → `{ key, version }`, or null. Only the "Publishing website as contract" line counts:
 *  the `URL:` line fdev prints after it always says 7509, whatever `--port`. */
export function parsePublishOutput(stdout) {
  const m = new RegExp(`Publishing website as contract (${KEY_RE}) \\(version (\\d+)\\)`).exec(String(stdout));
  return m ? { key: m[1], version: Number(m[2]) } : null;
}

/** A publish refused because a version from the same second exists already (fdev's version is unix seconds). */
export const isVersionRace = (stderr) => /must be higher than current version/i.test(String(stderr));

/** A child's environment: `base` without the `drop` names (any case: Windows' names are case-insensitive), plus `extra`. */
export function childEnv(base, extra = {}, drop = []) {
  const gone = new Set(drop.map((d) => d.toUpperCase()));
  const out = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !gone.has(k.toUpperCase())) out[k] = v;
  for (const [k, v] of Object.entries(extra)) {
    for (const old of Object.keys(out)) if (old.toUpperCase() === k.toUpperCase()) delete out[old];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Whether the seed marker says this testnet was seeded with this seed version for this Radica key. */
export const seedIsCurrent = (marker, key, version) =>
  !!marker && typeof marker === "object" && marker.seedVersion === version && marker.radicaKey === key;

/** The last `n` lines of `text`. */
export const tailLines = (text, n) => String(text).replace(/(\r?\n)+$/, "").split(/\r?\n/).slice(-n).join("\n");

/** The build config (`.testnet/build/config.json`, `__RADICA_TESTNET__`) for the mock's key and the issuer; with
 *  `fedlink` (`{ domain, bridgeKey }`, only when the runner's bridge started) the local bridge (TASK-105), never the
 *  production key. Without it the build has no fediverse bridge (TASK-102). */
export function buildConfig(visoKey, issuer, fedlink = null) {
  const c = { marker: "radica-testnet-build", visoKey, pohIssuers: [issuer] };
  if (!fedlink) return c;
  if (fedlink.bridgeKey === PRODUCTION_FEDLINK_KEY) throw new Error("the testnet build never points at the production fedlink bridge");
  return { ...c, fedlink: { domain: fedlink.domain, bridgeKey: fedlink.bridgeKey } };
}

// ---- fedlink on the testnet (TASK-105 core-10) ----

/** The production bridge's key (`fedlinkConfig.ts` DEFAULT_FEDLINK_BRIDGE): a testnet build must never carry it. */
export const PRODUCTION_FEDLINK_KEY = "DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg";
/** The extractor source the testnet bridge mirrors Radica's directory log as: personas are `@name@radica.localhost:<bridge>`. */
export const FEDLINK_SOURCE = "radica";
/** clover-extract's kind for Radica's directory log. */
export const RADICA_LOG_KIND = "radica-log";
/** The GoToSocial test user. Her password is made per testnet at runtime (`gts/password.json`, `gerdaPassword`). */
export const GERDA = Object.freeze({ username: "gerda", email: "gerda@gts.test", displayName: "Gerda (GoToSocial)" });
/** The clover-extract pins file (checkout-relative). */
export const CLOVER_PINS_FILE = "ui/testnet/fedlink/clover-pins.json";

/** The bridge's domain: `localhost:<bridge port>` (debug mode: a domain with a port, own URLs over http). */
export const fedlinkDomain = (ports) => `localhost:${ports.bridge}`;
/** Radica's app path on the testnet (`client_apps`: the bridge keeps a meta contract for it). */
export const clientAppPath = (radicaKey) => {
  if (!new RegExp(`^${KEY_RE}$`).test(String(radicaKey))) throw new Error(`not a contract key: ${radicaKey}`);
  return `/v1/contract/web/${radicaKey}/`;
};
/** The node's WebSocket API URL the bridge talks to. */
export const fedlinkNodeUrl = (port) => `ws://127.0.0.1:${port}/v1/contract/command?encodingProtocol=native`;

/** A TOML/YAML basic string (JSON's escapes are valid in both). */
const q = (s) => JSON.stringify(String(s));

/** `fedlink.toml` for the testnet bridge (the keys of fedlink's `scripts/local-federation.sh`, b30cb92). */
export function fedlinkToml({ ports, nodePort, database, portal, radicaKey }) {
  return [
    `# written by ui/scripts/testnet.mjs --fedlink (TASK-105); rewritten at every start`,
    `domain = ${q(fedlinkDomain(ports))}`,
    `bind = ${q(`127.0.0.1:${ports.bridge}`)}`,
    `admin_bind = ${q(`127.0.0.1:${ports.admin}`)}`,
    `database = ${q(`sqlite://${database}?mode=rwc`)}`,
    `node = ${q(fedlinkNodeUrl(nodePort))}`,
    `portal = ${q(portal)}`,
    `poll_secs = 10`,
    `debug = true`,
    `client_apps = [${q(clientAppPath(radicaKey))}]`,
    "",
  ].join("\n");
}

/** GoToSocial's `config.yaml` (as fedlink's `scripts/local-federation.sh`): plain HTTP on loopback, sqlite, allowed to
 *  reach loopback peers (the bridge) over HTTP. `webDir`: `<gotosocial>/share/gotosocial/web`. */
export function gtsConfigYaml({ port, db, storage, webDir }) {
  return [
    `# written by ui/scripts/testnet.mjs --fedlink (TASK-105); rewritten at every start`,
    `host: ${q(`localhost:${port}`)}`,
    `protocol: "http"`,
    `bind-address: "127.0.0.1"`,
    `port: ${port}`,
    `db-type: "sqlite"`,
    `db-address: ${q(db)}`,
    `storage-local-base-path: ${q(storage)}`,
    `web-template-base-dir: ${q(path.join(webDir, "template") + path.sep)}`,
    `web-asset-base-dir: ${q(path.join(webDir, "assets") + path.sep)}`,
    `letsencrypt-enabled: false`,
    `http-client:`,
    `  allow-ips: ["127.0.0.0/8", "::1/128"]`,
    `  insecure-outgoing: true`,
    "",
  ].join("\n");
}

/** GoToSocial's web dir: GOTOSOCIAL_WEB_DIR, else `<bin dir>/../share/gotosocial/web` of the resolved binary. */
export const gtsWebDir = (realBin, env = {}) => env.GOTOSOCIAL_WEB_DIR || path.join(path.dirname(path.dirname(realBin)), "share", "gotosocial", "web");

const HEX64 = /^[0-9a-f]{64}$/;

/** `clover-pins.json` → `{ fedlinkRev, cloverRev, feed, log }`, or throws naming the problem. */
export function parseCloverPins(json) {
  const o = typeof json === "string" ? JSON.parse(json) : json;
  if (!o || typeof o !== "object") throw new Error("clover pins: not an object");
  for (const k of ["fedlinkRev", "cloverRev"]) if (typeof o[k] !== "string" || !/^[0-9a-f]{7,40}$/.test(o[k])) throw new Error(`clover pins: ${k} must be a git rev`);
  for (const k of ["feed", "log"]) if (typeof o[k] !== "string" || !HEX64.test(o[k])) throw new Error(`clover pins: ${k} must be a BLAKE3 hash (64 hex)`);
  return { fedlinkRev: o.fedlinkRev, cloverRev: o.cloverRev, feed: o.feed, log: o.log };
}

/** Why the testnet bridge would mirror no testnet persona, or null: the BLAKE3 hashes of Radica's committed
 *  `contract.wasm` / `log.wasm` (`hashes`: `{ feed, log }`, hex) must be what clover-extract pins (`pins`). */
export function cloverPinProblem(hashes, pins) {
  const off = ["feed", "log"].filter((k) => String(hashes?.[k]).toLowerCase() !== pins[k]);
  if (!off.length) return null;
  const which = off.map((k) => (k === "feed" ? "feed (contract.wasm)" : "log (log.wasm)")).join(" and ");
  return `Radica's ${which} contract differs from clover-extract ${pins.cloverRev} (pinned by fedlink ${pins.fedlinkRev}): bump clover-extract in fedlink, then ${CLOVER_PINS_FILE}`;
}

/** BLAKE3 (hex) of Radica's committed feed and log contracts, as the testnet publishes them. */
export async function radicaWasmHashes(uiDir) {
  const { blake3 } = await import("@noble/hashes/blake3.js");
  const { readFileSync } = await import("node:fs");
  const hex = (b) => Buffer.from(b).toString("hex");
  return {
    feed: hex(blake3(readFileSync(path.join(uiDir, "src", "wasm", "contract.wasm")))),
    log: hex(blake3(readFileSync(path.join(uiDir, "src", "wasm", "log.wasm")))),
  };
}

/** What `<state>/fedlink/status.json` says: `{ ok: true, at, bridge, gts, gerda }` (`fields`), or `{ ok: false, at, reason }`
 *  (`fields` = the reason) plus `extra` (TASK-102: `{ bridge: { domain, key, url, admin } }` when fedlink is partly off
 *  and the bridge keeps running). Readers that check `ok` treat both off verdicts alike. */
export const fedlinkStatus = (ok, fields, extra = undefined) =>
  ok
    ? { ok: true, at: new Date().toISOString(), ...fields }
    : { ok: false, at: new Date().toISOString(), reason: String(fields), ...(extra && typeof extra === "object" ? extra : {}) };

/** The one line the runner prints when fedlink's tools are missing (TASK-102): `missing` = `["fedlink-bridge
 *  (FEDLINK_BRIDGE_BIN)", …]`. The testnet goes on without a bridge. */
export const fedlinkToolsMissingText = (missing) =>
  `fedlink off: ${missing.join(", ")} not found: this testnet runs without a fediverse bridge (Identity → Fediverse says so). ` +
  "They come with `nix run .#desktop-testnet` or `nix develop .#testnet`; --no-fedlink skips fedlink.";

/** A known reason in the bridge's log why it mirrors no testnet persona, or null. clover-extract c967bb1 (fedlink b30cb92)
 *  checks a feed against its owner's feed id under the *published* app path (`extract_feed_edited` → `feed_id(&pk)`), so
 *  every feed of a testnet build (another app path) is refused with "… is not the Radica feed of its stated owner …". */
export function bridgeLogProblem(log) {
  const text = String(log ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  if (/Radica feed not read: \S+ is not the Radica feed of its stated owner/.test(text))
    return (
      "the bridge refuses every testnet feed: clover-extract checks a feed's id under the published Radica app path, not the testnet's " +
      "(\"is not the Radica feed of its stated owner\" in the bridge log; clover-extract extract_feed_edited needs the source's app path, " +
      "fedlink then a bump, then flake.nix's fedlink input and clover-pins.json)"
    );
  return null;
}

/** The handles the bridge mirrors from source `source` (`GET /api/status` → `sources[].accounts[].handle`). */
export function mirroredHandles(status, source = FEDLINK_SOURCE) {
  const s = (status?.sources ?? []).find((x) => x?.config?.name === source);
  return (s?.accounts ?? []).filter((a) => a?.author).map((a) => a.handle);
}

/** A new ed25519 key for fdev: `{ seed, pub }`, hex. */
export function newFdevKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const b64 = (s) => Buffer.from(s, "base64url").toString("hex");
  return { seed: b64(privateKey.export({ format: "jwk" }).d), pub: b64(publicKey.export({ format: "jwk" }).x) };
}

/** A new RSA-2048 test PoH issuer: the PKCS#8 PEM private key and the public fields `POH_ISSUERS` takes. */
export function newPohIssuer() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    pkcs8Pem: privateKey.export({ type: "pkcs8", format: "pem" }),
    issuer: {
      keyId: TESTNET_POH_KEY_ID,
      provider: "google",
      tier: "verified",
      epoch: "testnet",
      spkiDerHex: publicKey.export({ type: "spki", format: "der" }).toString("hex"),
    },
  };
}
