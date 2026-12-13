// Run with: npm test
// TASK-093 test-5: the testnet runner's helpers (scripts/testnet-lib.mjs): options, the .testnet layout, fdev's key
// directory per platform, fdev output parsing, the children's environment and the seed marker.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import path from "node:path";
import {
  ATTACH_INSTANCE,
  DEFAULT_PORT,
  KEY_NAMES,
  NODE_ENV_DROP,
  REAL_NODE_PORT,
  attachPlan,
  buildConfig,
  childEnv,
  fdevEnv,
  fdevKeyTargets,
  fdevKeyToml,
  isVersionRace,
  newFdevKey,
  noTestnetMessage,
  parseFdevList,
  parseOptions,
  parsePublishOutput,
  seedIsCurrent,
  tailLines,
  testnetDirOption,
  testnetPaths,
  webUrl,
} from "../scripts/testnet-lib.mjs";
import { validateTestnetConfig } from "../scripts/testnet-define.mjs";
import { parseWebUrl } from "../src/nodeAddress.ts";

const KEY = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
const MOCK_KEY = "7cYd5CwW8RyY5t9GfMk1Q3pTq9oQh2dE4uJpX1sKz8Np";

test("parseOptions: defaults, flags, help", () => {
  // TASK-102: fedlink is on by default, so the default options carry the port plan of the default port (7510 + 200)
  const fedlink = { base: 7710, bridge: 7711, admin: 7712, gts: 7713 };
  assert.deepEqual(parseOptions([], {}), { fresh: false, noApp: false, messenger: false, attach: false, help: false, port: 7510, fedlink });
  assert.equal(DEFAULT_PORT, 7510);
  assert.equal(REAL_NODE_PORT, 7509);
  assert.deepEqual(parseOptions(["--fresh", "--no-app", "--messenger"], {}), { fresh: true, noApp: true, messenger: true, attach: false, help: false, port: 7510, fedlink });
  assert.deepEqual(parseOptions(["--no-fedlink"], {}), { fresh: false, noApp: false, messenger: false, attach: false, help: false, port: 7510 });
  assert.equal(parseOptions(["--help"], {}).help, true);
  assert.equal(parseOptions(["-h"], {}).help, true);
});

test("parseOptions: RADICA_TESTNET_FRESH=1 only", () => {
  assert.equal(parseOptions([], { RADICA_TESTNET_FRESH: "1" }).fresh, true);
  for (const v of ["0", "", "true", "yes"]) assert.equal(parseOptions([], { RADICA_TESTNET_FRESH: v }).fresh, false, v);
});

test("parseOptions: unknown flags throw with the usage", () => {
  assert.throws(() => parseOptions(["--frseh"], {}), /unknown option --frseh[\s\S]*Usage:/);
  assert.throws(() => parseOptions(["--port=7600"], {}), /unknown option/);
  assert.throws(() => parseOptions(["fresh"], {}), /unknown option fresh/);
});

test("parseOptions: RADICA_TESTNET_PORT, and the real node's 7509 refused", () => {
  assert.equal(parseOptions([], { RADICA_TESTNET_PORT: "7600" }).port, 7600);
  assert.equal(parseOptions([], { RADICA_TESTNET_PORT: "1" }).port, 1);
  assert.equal(parseOptions([], { RADICA_TESTNET_PORT: "65535" }).port, 65535);
  assert.equal(parseOptions([], { RADICA_TESTNET_PORT: "" }).port, 7510);
  assert.throws(() => parseOptions([], { RADICA_TESTNET_PORT: "7509" }), /7509 is the real Freenet node's port/);
  for (const bad of ["0", "65536", "07510", "-1", "7510x", " 7510", "abc", "1e4"])
    assert.throws(() => parseOptions([], { RADICA_TESTNET_PORT: bad }), /RADICA_TESTNET_PORT must be a port number/, bad);
});

test("testnetPaths: everything under <root>/.testnet, per the Plan's layout", () => {
  const root = path.join(path.sep, "work", "radica");
  const p = testnetPaths(root);
  const T = path.join(root, ".testnet");
  assert.equal(p.T, T);
  assert.equal(p.ui, path.join(root, "ui"));
  assert.equal(p.nodeData, path.join(T, "node", "data"));
  assert.equal(p.nodeConfig, path.join(T, "node", "config"));
  assert.equal(p.nodeLogs, path.join(T, "node", "logs"));
  assert.equal(p.nodeOut, path.join(T, "node", "freenet.out"));
  assert.equal(p.nodePid, path.join(T, "node.pid"));
  assert.equal(p.radicaKey, path.join(T, "keys", "radica.toml"));
  assert.equal(p.mockKey, path.join(T, "keys", "viso-mock.toml"));
  assert.equal(p.pohKey, path.join(T, "keys", "poh-issuer.json"));
  assert.equal(p.buildConfig, path.join(T, "build", "config.json"));
  assert.equal(p.radicaDist, path.join(T, "build", "radica-dist"));
  assert.equal(p.seedBundle, path.join(T, "build", "seed.mjs"));
  assert.equal(p.webRadica, path.join(T, "web", "radica"));
  assert.equal(p.webMock, path.join(T, "web", "viso-mock"));
  assert.equal(p.published, path.join(T, "published.json"));
  assert.equal(p.seedMarker, path.join(T, "seed", "seeded.json"));
  assert.equal(p.desktop, path.join(T, "desktop"));
  assert.equal(p.desktopB, path.join(T, "desktop-b"));
  assert.notEqual(p.desktopB, p.desktop);
  for (const [k, v] of Object.entries(p)) if (!["root", "ui"].includes(k)) assert.ok((v as string).startsWith(T), `${k} stays in .testnet`);
  // the testnet build is never ui/dist (which the desktop embeds and freenet:publish ships)
  assert.ok(!p.radicaDist.startsWith(path.join(root, "ui")));
});

test("webUrl: the contract URL, which the desktop and Node parsers accept", () => {
  assert.equal(webUrl(7510, KEY), `http://127.0.0.1:7510/v1/contract/web/${KEY}/`);
  assert.deepEqual(parseWebUrl(webUrl(7510, KEY)), { host: "127.0.0.1:7510", appPath: `/v1/contract/web/${KEY}/` });
});

test("fdevKeyToml: fdev's [keys] format; refuses non-hex", () => {
  const s = "0a".repeat(32);
  const p = "1b".repeat(32);
  assert.equal(fdevKeyToml(s, p), `[keys]\nsigning_key = "${s}"\nverifying_key = "${p}"\n`);
  assert.throws(() => fdevKeyToml(s.slice(2), p), /32 bytes of hex/);
  assert.throws(() => fdevKeyToml(s, p.toUpperCase()), /32 bytes of hex/);
  assert.throws(() => fdevKeyToml(`${s}"\nx = "`, p), /32 bytes of hex/);
});

test("newFdevKey: a real ed25519 pair (seed signs, public verifies), hex", () => {
  const { seed, pub } = newFdevKey();
  assert.match(seed, /^[0-9a-f]{64}$/);
  assert.match(pub, /^[0-9a-f]{64}$/);
  const priv = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: Buffer.from(seed, "hex").toString("base64url"), x: Buffer.from(pub, "hex").toString("base64url") }, format: "jwk" });
  const pubKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(pub, "hex").toString("base64url") }, format: "jwk" });
  const sig = sign(null, Buffer.from("m"), priv);
  assert.ok(verify(null, Buffer.from("m"), pubKey, sig));
  assert.notEqual(newFdevKey().seed, seed);
  assert.doesNotThrow(() => fdevKeyToml(seed, pub));
});

test("fdevEnv: Linux/BSD XDG_CONFIG_HOME, macOS HOME, Windows nothing", () => {
  const T = path.join(path.sep, "r", ".testnet");
  assert.deepEqual(fdevEnv("linux", T, {}), { XDG_CONFIG_HOME: path.join(T, "fdev") });
  assert.deepEqual(fdevEnv("freebsd", T, {}), { XDG_CONFIG_HOME: path.join(T, "fdev") });
  assert.deepEqual(fdevEnv("darwin", T, {}), { HOME: path.join(T, "fdev-home") });
  assert.deepEqual(fdevEnv("win32", T, { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }), {});
});

test("fdevKeyTargets: inside .testnet on Linux and macOS, where fdev's dirs::config_dir() points", () => {
  const T = path.join(path.sep, "r", ".testnet");
  const root = path.join(path.sep, "r");
  assert.deepEqual(fdevKeyTargets("linux", T, {}, root), { dir: path.join(T, "fdev", "freenet", "website-keys"), names: KEY_NAMES, outside: false });
  assert.deepEqual(fdevKeyTargets("darwin", T, {}, root), {
    dir: path.join(T, "fdev-home", "Library", "Application Support", "freenet", "website-keys"),
    names: KEY_NAMES,
    outside: false,
  });
  // the dir is consistent with fdevEnv: XDG_CONFIG_HOME/freenet/website-keys, HOME/Library/Application Support/...
  assert.equal(fdevKeyTargets("linux", T, {}, root).dir, path.join(fdevEnv("linux", T).XDG_CONFIG_HOME!, "freenet", "website-keys"));
  assert.ok(fdevKeyTargets("darwin", T, {}, root).dir.startsWith(fdevEnv("darwin", T).HOME!));
  assert.deepEqual(KEY_NAMES, { radica: "radica-testnet", mock: "radica-viso-mock" });
  // the returned names are a copy: a caller cannot change the shared constant
  fdevKeyTargets("linux", T, {}, root).names.radica = "x";
  assert.equal(KEY_NAMES.radica, "radica-testnet");
});

test("fdevKeyTargets: Windows %APPDATA% with names unique to the checkout", () => {
  const T = path.join(path.sep, "r", ".testnet");
  const env = { APPDATA: path.join(path.sep, "AppData", "Roaming") };
  const a = fdevKeyTargets("win32", T, env, path.join(path.sep, "r"));
  const h = createHash("sha256").update(path.resolve(path.join(path.sep, "r"))).digest("hex").slice(0, 8);
  assert.deepEqual(a, { dir: path.join(env.APPDATA, "freenet", "website-keys"), names: { radica: `radica-testnet-${h}`, mock: `radica-viso-mock-${h}` }, outside: true });
  const b = fdevKeyTargets("win32", T, env, path.join(path.sep, "other"));
  assert.notEqual(a.names.radica, b.names.radica, "another checkout gets other names");
  assert.notEqual(a.names.radica, "radica-testnet");
  assert.throws(() => fdevKeyTargets("win32", T, {}, "/r"), /APPDATA is not set/);
});

test("parseFdevList: `<name>  <key>` lines; noise ignored", () => {
  const out = [
    "radica-testnet  " + KEY,
    "radica-viso-mock\t" + MOCK_KEY + "  ",
    "",
    "Website keys:",
    "broken-line",
    "bad  0OIl" + "1".repeat(40),
    "",
  ].join("\r\n");
  assert.deepEqual(parseFdevList(out), { "radica-testnet": KEY, "radica-viso-mock": MOCK_KEY });
  assert.deepEqual(parseFdevList(""), {});
});

test("parsePublishOutput: the key from fdev 0.3.339's first line, never the hard-coded 7509 URL", () => {
  const stdout = [
    `Publishing website as contract ${KEY} (version 1765622400)`,
    `URL: http://127.0.0.1:7509/v1/contract/web/${MOCK_KEY}/`,
  ].join("\n");
  assert.deepEqual(parsePublishOutput(stdout), { key: KEY, version: 1765622400 });
  assert.equal(parsePublishOutput(`URL: http://127.0.0.1:7509/v1/contract/web/${KEY}/`), null);
  assert.equal(parsePublishOutput("Publishing website as contract notakey (version 1)"), null);
  assert.equal(parsePublishOutput(""), null);
  assert.equal(parsePublishOutput(undefined), null);
});

test("isVersionRace: the same-second update refusal only", () => {
  assert.equal(isVersionRace("Error: new version 1765622400 must be higher than current version 1765622400"), true);
  assert.equal(isVersionRace("MUST BE HIGHER THAN CURRENT VERSION"), true);
  assert.equal(isVersionRace("connection refused"), false);
  assert.equal(isVersionRace(""), false);
  assert.equal(isVersionRace(undefined), false);
});

test("childEnv: drops the node's env twins (any case), adds extras, keeps the rest", () => {
  const base = { PATH: "/bin", MODE: "network", WS_API_PORT: "7509", DATA_DIR: "/d", CONFIG_DIR: "/c", LOG_DIR: "/l", FREENET_NODE_URL: "ws://x", ws_api_port: "7509", HOME: "/h", UNDEF: undefined };
  const out = childEnv(base, { FREENET_TELEMETRY_ENABLED: "false" }, NODE_ENV_DROP);
  assert.deepEqual(out, { PATH: "/bin", HOME: "/h", FREENET_TELEMETRY_ENABLED: "false" });
  assert.deepEqual(NODE_ENV_DROP, ["MODE", "WS_API_PORT", "DATA_DIR", "CONFIG_DIR", "LOG_DIR", "FREENET_NODE_URL"]);
  // extras replace an existing name case-insensitively (Windows' Path vs PATH), undefined extra removes it
  assert.deepEqual(childEnv({ Path: "C:\\old", A: "1" }, { PATH: "C:\\new" }), { A: "1", PATH: "C:\\new" });
  assert.deepEqual(childEnv({ HOME: "/h", A: "1" }, { HOME: undefined }), { A: "1" });
  // the base object is not changed
  assert.equal(base.MODE, "network");
  assert.deepEqual(childEnv({}), {});
});

test("seedIsCurrent: same seed version and Radica key only", () => {
  const m = { seedVersion: 1, radicaKey: KEY, at: "2026-12-13T00:00:00Z", counts: {} };
  assert.equal(seedIsCurrent(m, KEY, 1), true);
  assert.equal(seedIsCurrent(m, MOCK_KEY, 1), false, "re-keyed testnet");
  assert.equal(seedIsCurrent(m, KEY, 2), false, "newer seed data");
  assert.equal(seedIsCurrent({ ...m, seedVersion: "1" }, KEY, 1), false);
  assert.equal(seedIsCurrent(null, KEY, 1), false);
  assert.equal(seedIsCurrent(undefined, KEY, 1), false);
  assert.equal(seedIsCurrent("seeded", KEY, 1), false);
});

test("tailLines and buildConfig", () => {
  assert.equal(tailLines("a\nb\nc\n\n", 2), "b\nc");
  assert.equal(tailLines("a\r\nb\r\nc", 5), "a\nb\nc");
  assert.equal(tailLines("", 3), "");
  const issuer = { keyId: "google:verified:testnet", provider: "google", tier: "verified", epoch: "testnet", spkiDerHex: "3082" };
  const c = buildConfig(MOCK_KEY, issuer);
  assert.deepEqual(c, { marker: "radica-testnet-build", visoKey: MOCK_KEY, pohIssuers: [issuer] });
  assert.deepEqual(validateTestnetConfig(c), c, "what the runner writes passes the build's validation");
});

// TASK-093 test-8: --attach (npm run app:testnet-b / nix run .#desktop-testnet-b)
test("parseOptions --attach: allowed alone and with --messenger, refused with --fresh / --no-app, ignores RADICA_TESTNET_FRESH", () => {
  assert.deepEqual(parseOptions(["--attach"], {}), { fresh: false, noApp: false, messenger: false, attach: true, help: false, port: 7510 });
  assert.equal(parseOptions(["--attach", "--messenger"], {}).messenger, true);
  assert.throws(() => parseOptions(["--attach", "--fresh"], {}), /--attach cannot be combined with --fresh[\s\S]*Usage:/);
  assert.throws(() => parseOptions(["--fresh", "--attach"], {}), /--attach cannot be combined with --fresh/);
  assert.throws(() => parseOptions(["--attach", "--no-app"], {}), /--attach cannot be combined with --no-app/);
  assert.equal(parseOptions(["--attach"], { RADICA_TESTNET_FRESH: "1" }).fresh, false, "attach never wipes");
  assert.equal(parseOptions(["--attach"], { RADICA_TESTNET_PORT: "7600" }).port, 7600);
  assert.throws(() => parseOptions(["--attach"], { RADICA_TESTNET_PORT: "7509" }), /7509/);
});

test("attachPlan: URLs from published.json, B's profile and instance", () => {
  const p = testnetPaths(path.join(path.sep, "work", "radica"));
  const published = { [KEY_NAMES.radica]: { key: KEY, version: 1 }, [KEY_NAMES.mock]: { key: MOCK_KEY, version: 1 } };
  assert.deepEqual(attachPlan(p, published, 7510), {
    ok: true,
    radicaUrl: `http://127.0.0.1:7510/v1/contract/web/${KEY}/`,
    mockUrl: `http://127.0.0.1:7510/v1/contract/web/${MOCK_KEY}/`,
    profileDir: p.desktopB,
    instance: "b",
  });
  assert.equal(ATTACH_INSTANCE, "b");
  assert.equal(attachPlan(p, published, 7600).ok && attachPlan(p, published, 7600).radicaUrl, webUrl(7600, KEY));
  // Windows: names with the per-checkout suffix
  const names = { radica: "radica-testnet-abcd1234", mock: "radica-viso-mock-abcd1234" };
  const win = { [names.radica]: { key: KEY }, [names.mock]: { key: MOCK_KEY } };
  assert.equal(attachPlan(p, win, 7510, names).ok, true);
  assert.equal(attachPlan(p, published, 7510, names).ok, false, "the default names are not the suffixed ones");
});

test("attachPlan: refuses without published.json, with a name missing or a bad key", () => {
  const p = testnetPaths(path.join(path.sep, "work", "radica"));
  for (const bad of [null, undefined, [], "x", 3]) {
    const r = attachPlan(p, bad, 7510);
    assert.equal(r.ok, false);
    assert.match(r.reason, /published\.json is missing or unreadable/);
  }
  const onlyRadica = attachPlan(p, { [KEY_NAMES.radica]: { key: KEY } }, 7510);
  assert.equal(onlyRadica.ok, false);
  assert.match(onlyRadica.reason, new RegExp(`has no ${KEY_NAMES.mock} entry`));
  const onlyMock = attachPlan(p, { [KEY_NAMES.mock]: { key: MOCK_KEY } }, 7510);
  assert.match(onlyMock.reason, new RegExp(`has no ${KEY_NAMES.radica} entry`));
  for (const key of ["", "0OIl" + KEY.slice(4), "short", 42, null]) {
    const r = attachPlan(p, { [KEY_NAMES.radica]: { key }, [KEY_NAMES.mock]: { key: MOCK_KEY } }, 7510);
    assert.equal(r.ok, false, String(key));
  }
  assert.equal(attachPlan(p, { [KEY_NAMES.radica]: KEY, [KEY_NAMES.mock]: { key: MOCK_KEY } }, 7510).ok, false, "entry must be an object");
});

test("noTestnetMessage: names the port and says to start desktop-testnet first", () => {
  assert.equal(noTestnetMessage(7510), "No testnet runs on 127.0.0.1:7510: start `nix run .#desktop-testnet` (or `npm run testnet`) first.");
  assert.match(noTestnetMessage(7600), /127\.0\.0\.1:7600/);
});

test("TASK-094: RADICA_TESTNET_DIR (absolute, checkout-relative, empty = default), paths follow it", () => {
  const root = path.join(path.sep, "work", "radica");
  // unset / empty: no `dir` key at all, the default options are unchanged
  assert.equal("dir" in parseOptions([], {}, root), false);
  assert.equal("dir" in parseOptions([], { RADICA_TESTNET_DIR: "" }, root), false);
  assert.equal(testnetDirOption(undefined, root), undefined);
  assert.equal(testnetDirOption("", root), undefined);
  // absolute
  const abs = path.join(path.sep, "scratch", "tn");
  assert.equal(parseOptions([], { RADICA_TESTNET_DIR: abs }, root).dir, abs);
  // relative to the checkout, not to the cwd
  const rel = parseOptions([], { RADICA_TESTNET_DIR: ".testnet-harness/testnet" }, root).dir;
  assert.equal(rel, path.join(root, ".testnet-harness", "testnet"));
  assert.equal(testnetDirOption("x/../y", root), path.join(root, "y"));
  // combined with flags and the port
  const o = parseOptions(["--attach"], { RADICA_TESTNET_DIR: abs, RADICA_TESTNET_PORT: "7520" }, root);
  assert.equal(o.attach, true);
  assert.equal(o.port, 7520);
  assert.equal(o.dir, abs);
  // the checkout itself or anything containing it is refused (--fresh wipes the state dir)
  for (const bad of [".", root, "..", path.sep, "ui/.."])
    assert.throws(() => parseOptions([], { RADICA_TESTNET_DIR: bad }, root), /RADICA_TESTNET_DIR must not be the checkout/, bad);
  // a sibling whose name starts like the checkout is fine
  assert.equal(testnetDirOption(root + "-tn", root), root + "-tn");
  // paths follow the dir; the default stays <root>/.testnet
  const dflt = testnetPaths(root);
  assert.equal(dflt.T, path.join(root, ".testnet"));
  assert.deepEqual(testnetPaths(root, path.join(root, ".testnet")), dflt);
  const p = testnetPaths(root, rel);
  assert.equal(p.T, rel);
  assert.equal(p.root, root);
  assert.equal(p.ui, path.join(root, "ui"), "the ui dir stays in the checkout");
  for (const k of ["nodeData", "nodePid", "radicaKey", "buildConfig", "published", "seedMarker", "desktop", "desktopB"] as const)
    assert.ok((p[k] as string).startsWith(rel + path.sep), k);
  assert.equal(p.nodePid, path.join(rel, "node.pid"));
  assert.equal(p.desktopB, path.join(rel, "desktop-b"));
  // fdev keys live in the chosen dir on Linux/macOS; on Windows a non-default dir gets names of its own
  assert.equal(fdevKeyTargets("linux", p.T, {}, root).dir, path.join(rel, "fdev", "freenet", "website-keys"));
  const env = { APPDATA: "C:\\AppData" };
  const wDefault = fdevKeyTargets("win32", dflt.T, env, root).names;
  const wOther = fdevKeyTargets("win32", p.T, env, root).names;
  assert.notEqual(wDefault.radica, wOther.radica);
  assert.notEqual(wDefault.mock, wOther.mock);
  assert.deepEqual(fdevKeyTargets("win32", testnetPaths(root, rel).T, env, root).names, wOther, "stable per dir");
});
