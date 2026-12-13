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
const KEY_RE = "[1-9A-HJ-NP-Za-km-z]{32,64}";

export const USAGE = `Usage: node ui/scripts/testnet.mjs [--fresh] [--no-app] [--messenger]
       node ui/scripts/testnet.mjs --attach [--messenger]
  --fresh      wipe the state dir (.testnet/ or RADICA_TESTNET_DIR) first (also RADICA_TESTNET_FRESH=1)
  --no-app     node + publish + seed, then wait for Ctrl-C (npm run testnet)
  --messenger  open the messenger window (radica-messenger) instead of Radica
  --attach     open a second app (instance B, profile .testnet/desktop-b) on the testnet another runner already started
               on the same port (npm run app:testnet-b); starts no node, never publishes or seeds, leaves the node running
Environment: RADICA_TESTNET_PORT (default ${DEFAULT_PORT}; ${REAL_NODE_PORT} is refused), FREENET_BIN, FDEV_BIN,
             RADICA_TESTNET_DIR (state dir, absolute or relative to the checkout; default .testnet; the headless harness
             uses .testnet-harness/testnet so it never touches an interactive testnet's files)`;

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
 *  bad RADICA_TESTNET_DIR. `o.dir`: the state dir (absolute), or undefined for the default `<root>/.testnet`. */
export function parseOptions(argv, env, root = CHECKOUT_ROOT) {
  const o = { fresh: false, noApp: false, messenger: false, attach: false, help: false, port: DEFAULT_PORT };
  let freshFlag = false;
  for (const a of argv) {
    if (a === "--fresh") freshFlag = true;
    else if (a === "--attach") o.attach = true;
    else if (a === "--no-app") o.noApp = true;
    else if (a === "--messenger") o.messenger = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown option ${a}\n${USAGE}`);
  }
  if (o.attach && freshFlag) throw new Error(`--attach cannot be combined with --fresh: it never touches the testnet's state\n${USAGE}`);
  if (o.attach && o.noApp) throw new Error(`--attach cannot be combined with --no-app: attaching only opens an app\n${USAGE}`);
  // RADICA_TESTNET_FRESH=1 is ignored by --attach (a shell may keep it exported from an earlier run): attach never wipes
  o.fresh = !o.attach && (freshFlag || env.RADICA_TESTNET_FRESH === "1");
  const rawPort = env.RADICA_TESTNET_PORT;
  if (rawPort !== undefined && rawPort !== "") {
    if (!/^[1-9][0-9]{0,4}$/.test(rawPort) || Number(rawPort) > 65535) throw new Error(`RADICA_TESTNET_PORT must be a port number (got ${rawPort})`);
    o.port = Number(rawPort);
  }
  if (o.port === REAL_NODE_PORT) throw new Error(`RADICA_TESTNET_PORT ${REAL_NODE_PORT} is the real Freenet node's port: the testnet never uses it`);
  const dir = testnetDirOption(env.RADICA_TESTNET_DIR, root);
  if (dir !== undefined) o.dir = dir; // absent by default: the default options are unchanged
  return o;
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

/** The build config (`.testnet/build/config.json`, `__RADICA_TESTNET__`) for the mock's key and the issuer. */
export const buildConfig = (visoKey, issuer) => ({ marker: "radica-testnet-build", visoKey, pohIssuers: [issuer] });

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
