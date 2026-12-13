// Run with: npm test
// TASK-098 test-4: the testnet fediverse (fedlink bridge + GoToSocial) in the testnet runner's helpers
// (scripts/testnet-lib.mjs): `--fedlink` options, the port plan and its refusals, the state paths, the config writers
// (`fedlink.toml`, GoToSocial's `config.yaml`), the build config (never the production bridge key), the clover-extract
// pin check against the committed wasm, and the bridge status/log readers. No processes are started.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import {
  CLOVER_PINS_FILE,
  DEFAULT_PORT,
  FEDLINK_PORT_OFFSET,
  FEDLINK_REFUSED_PORTS,
  FEDLINK_SOURCE,
  GERDA,
  PRODUCTION_FEDLINK_KEY,
  RADICA_LOG_KIND,
  REAL_NODE_PORT,
  USAGE,
  bridgeLogProblem,
  buildConfig,
  clientAppPath,
  cloverPinProblem,
  fedlinkDomain,
  fedlinkNodeUrl,
  fedlinkPorts,
  fedlinkStatus,
  fedlinkToml,
  gtsConfigYaml,
  gtsWebDir,
  mirroredHandles,
  parseCloverPins,
  parseOptions,
  radicaWasmHashes,
  testnetPaths,
} from "../scripts/testnet-lib.mjs";
import { validateTestnetConfig } from "../scripts/testnet-define.mjs";
import { DEFAULT_FEDLINK_BRIDGE } from "../src/fedlinkConfig.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const UI = path.join(ROOT, "ui");
const RADICA_KEY = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
const LOCAL_KEY = "9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu"; // fixture bridge key [2;32]
const PLAN_7530 = { base: 7730, bridge: 7731, admin: 7732, gts: 7733 };

// ---------------------------------------------------------------- options and ports

test("fedlinkPorts: base = testnet port + 200, then +1/+2/+3; RADICA_TESTNET_FEDLINK_PORT overrides", () => {
  assert.equal(FEDLINK_PORT_OFFSET, 200);
  assert.deepEqual(fedlinkPorts(7530), PLAN_7530);
  assert.deepEqual(fedlinkPorts(7530, ""), PLAN_7530);
  assert.deepEqual(fedlinkPorts(7510), { base: 7710, bridge: 7711, admin: 7712, gts: 7713 }, "interactive testnet");
  assert.deepEqual(fedlinkPorts(7520), { base: 7720, bridge: 7721, admin: 7722, gts: 7723 }, "harness default");
  assert.deepEqual(fedlinkPorts(7530, "9000"), { base: 9000, bridge: 9001, admin: 9002, gts: 9003 });
});

test("fedlinkPorts: refuses 7509/7510/7520, the testnet's own port, ports past 65535 and bad bases", () => {
  assert.deepEqual(FEDLINK_REFUSED_PORTS, [REAL_NODE_PORT, 7510, 7520]);
  // each refused port hit as bridge, admin and GoToSocial
  for (const refused of FEDLINK_REFUSED_PORTS) {
    for (const [off, what] of [[1, "bridge"], [2, "bridge admin"], [3, "GoToSocial"]] as const) {
      // the first refused port of the plan is named (a base just below 7510 hits 7509 first)
      assert.throws(() => fedlinkPorts(7530, String(refused - off)), /fedlink (bridge|bridge admin|GoToSocial) port would be (7509|7510|7520), which fedlink never uses/, `${refused} as ${what}`);
    }
  }
  // via the default offset: a testnet on 7309..7320 would put a fedlink port on 7510/7520
  assert.throws(() => fedlinkPorts(7309), /would be 7510/);
  assert.throws(() => fedlinkPorts(7319), /would be 7520/);
  assert.throws(() => fedlinkPorts(7307), /fedlink bridge admin port would be 7509/);
  assert.throws(() => fedlinkPorts(7530, "7518"), /fedlink bridge admin port would be 7520/);
  assert.throws(() => fedlinkPorts(7530, "7528"), /testnet's own port 7530/);
  assert.throws(() => fedlinkPorts(65400), /fedlink GoToSocial port would be 65603|fedlink bridge port would be 65601/);
  assert.throws(() => fedlinkPorts(7530, "65534"), /would be 65536/);
  for (const bad of ["0", "-1", "abc", "7730.5", "077", "123456", " 7730"]) assert.throws(() => fedlinkPorts(7530, bad), /RADICA_TESTNET_FEDLINK_PORT must be a port number/, bad);
});

test("parseOptions: --fedlink / RADICA_TESTNET_FEDLINK=1 (exactly) give the port plan; absent by default", () => {
  const env = { RADICA_TESTNET_PORT: "7530" };
  const off = parseOptions([], env);
  assert.ok(!("fedlink" in off), "default options unchanged");
  assert.deepEqual(parseOptions(["--fedlink"], env).fedlink, PLAN_7530);
  assert.deepEqual(parseOptions([], { ...env, RADICA_TESTNET_FEDLINK: "1" }).fedlink, PLAN_7530);
  for (const v of ["0", "", "true", "yes", "1 "]) assert.ok(!("fedlink" in parseOptions([], { ...env, RADICA_TESTNET_FEDLINK: v })), JSON.stringify(v));
  assert.deepEqual(parseOptions(["--fedlink"], { ...env, RADICA_TESTNET_FEDLINK_PORT: "9100" }).fedlink, { base: 9100, bridge: 9101, admin: 9102, gts: 9103 });
  assert.deepEqual(parseOptions(["--fedlink", "--fresh", "--no-app"], {}).fedlink, fedlinkPorts(DEFAULT_PORT));
  // --attach: the env is ignored (a shell may keep it exported), the flag refused
  assert.ok(!("fedlink" in parseOptions(["--attach"], { ...env, RADICA_TESTNET_FEDLINK: "1" })));
  assert.throws(() => parseOptions(["--attach", "--fedlink"], env), /--attach cannot be combined with --fedlink/);
  // a refused plan fails the options
  assert.throws(() => parseOptions(["--fedlink"], { RADICA_TESTNET_PORT: "7309" }), /fedlink never uses/);
  assert.throws(() => parseOptions(["--fedlink"], { ...env, RADICA_TESTNET_FEDLINK_PORT: "x" }), /RADICA_TESTNET_FEDLINK_PORT/);
  // a bad base is not checked when fedlink is off
  assert.doesNotThrow(() => parseOptions([], { ...env, RADICA_TESTNET_FEDLINK_PORT: "x" }));
  assert.match(USAGE, /--fedlink/);
  assert.match(USAGE, /RADICA_TESTNET_FEDLINK_PORT/);
});

test("testnetPaths: fedlink state under <state>/fedlink, logs next to the node's", () => {
  const p = testnetPaths("/r", "/s");
  assert.equal(p.fedlink, path.join("/s", "fedlink"));
  assert.equal(p.fedlinkStatus, path.join("/s", "fedlink", "status.json"));
  assert.equal(p.fedlinkToml, path.join("/s", "fedlink", "bridge", "fedlink.toml"));
  assert.equal(p.fedlinkDb, path.join("/s", "fedlink", "bridge", "fedlink.sqlite"));
  assert.equal(p.fedlinkPortal, path.join("/s", "fedlink", "bridge", "portal"));
  assert.equal(p.gtsConfig, path.join("/s", "fedlink", "gts", "config.yaml"));
  assert.equal(p.gtsDb, path.join("/s", "fedlink", "gts", "gts.db"));
  assert.equal(p.gtsStorage, path.join("/s", "fedlink", "gts", "storage"));
  assert.equal(p.gtsToken, path.join("/s", "fedlink", "gts", "token.json"));
  assert.equal(path.dirname(p.bridgeOut), p.node);
  assert.equal(path.dirname(p.gtsOut), p.node);
  // every fedlink path lies in the state dir (so --fresh wipes it and nothing lands in .testnet/ of another run)
  for (const k of ["fedlink", "fedlinkStatus", "fedlinkBridge", "fedlinkToml", "fedlinkDb", "fedlinkPortal", "fedlinkGts", "gtsConfig", "gtsDb", "gtsStorage", "gtsToken", "bridgeOut", "gtsOut"] as const) {
    assert.ok(!path.relative("/s", p[k]).startsWith(".."), k);
  }
});

// ---------------------------------------------------------------- config writers

test("fedlinkToml: the confirmed keys (debug, client_apps from the testnet Radica id, portal), loopback only", () => {
  const toml = fedlinkToml({ ports: PLAN_7530, nodePort: 7530, database: "/s/fedlink/bridge/fedlink.sqlite", portal: "/s/fedlink/bridge/portal", radicaKey: RADICA_KEY });
  const kv = Object.fromEntries(toml.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf(" = ")), l.slice(l.indexOf(" = ") + 3)]));
  assert.deepEqual(kv, {
    domain: `"localhost:7731"`,
    bind: `"127.0.0.1:7731"`,
    admin_bind: `"127.0.0.1:7732"`,
    database: `"sqlite:///s/fedlink/bridge/fedlink.sqlite?mode=rwc"`,
    node: `"ws://127.0.0.1:7530/v1/contract/command?encodingProtocol=native"`,
    portal: `"/s/fedlink/bridge/portal"`,
    poll_secs: "10",
    debug: "true",
    client_apps: `["/v1/contract/web/${RADICA_KEY}/"]`,
  });
  assert.ok(toml.endsWith("\n"));
  assert.ok(!/0\.0\.0\.0|freenet-fedlink\.com|7509|7510\b/.test(toml), "no public bind, no production bridge, no real node");
  // strings are escaped (a path with a quote cannot break out of the TOML string)
  const odd = fedlinkToml({ ports: PLAN_7530, nodePort: 7530, database: `/s/a"b\\c`, portal: `/p"\nx = 1`, radicaKey: RADICA_KEY });
  assert.ok(odd.includes(`database = "sqlite:///s/a\\"b\\\\c?mode=rwc"`));
  assert.ok(odd.includes(`portal = "/p\\"\\nx = 1"`));
  assert.equal(odd.split("\n").filter((l) => l.startsWith("x = ")).length, 0);
  // a non-key Radica id is refused
  assert.throws(() => fedlinkToml({ ports: PLAN_7530, nodePort: 7530, database: "d", portal: "p", radicaKey: "../../etc" }), /not a contract key/);
  assert.equal(fedlinkDomain(PLAN_7530), "localhost:7731");
  assert.equal(clientAppPath(RADICA_KEY), `/v1/contract/web/${RADICA_KEY}/`);
  assert.equal(fedlinkNodeUrl(7530), "ws://127.0.0.1:7530/v1/contract/command?encodingProtocol=native");
});

test("gtsConfigYaml: fedlink's local-federation.sh fields: plain HTTP on loopback, sqlite, loopback peers allowed", () => {
  const webDir = path.join("/nix", "store", "x-gotosocial", "share", "gotosocial", "web");
  const yaml = gtsConfigYaml({ port: 7733, db: "/s/fedlink/gts/gts.db", storage: "/s/fedlink/gts/storage", webDir });
  const lines = yaml.split("\n");
  for (const want of [
    `host: "localhost:7733"`,
    `protocol: "http"`,
    `bind-address: "127.0.0.1"`,
    `port: 7733`,
    `db-type: "sqlite"`,
    `db-address: "/s/fedlink/gts/gts.db"`,
    `storage-local-base-path: "/s/fedlink/gts/storage"`,
    `web-template-base-dir: ${JSON.stringify(path.join(webDir, "template") + path.sep)}`,
    `web-asset-base-dir: ${JSON.stringify(path.join(webDir, "assets") + path.sep)}`,
    `letsencrypt-enabled: false`,
    `http-client:`,
    `  allow-ips: ["127.0.0.0/8", "::1/128"]`,
    `  insecure-outgoing: true`,
  ]) {
    assert.ok(lines.includes(want), want);
  }
  assert.ok(!yaml.includes("0.0.0.0"));
  assert.equal(gtsWebDir("/nix/store/x-gotosocial/bin/gotosocial"), path.join("/nix/store/x-gotosocial", "share", "gotosocial", "web"));
  assert.equal(gtsWebDir("/x/bin/gotosocial", { GOTOSOCIAL_WEB_DIR: "/w" }), "/w");
});

test("buildConfig: fedlink only when given, never the production bridge key; passes testnet-define", () => {
  const issuer = { keyId: "google:verified:testnet", provider: "google", tier: "verified", epoch: "testnet", spkiDerHex: "30" };
  const plain = buildConfig(RADICA_KEY, issuer);
  assert.ok(!("fedlink" in plain));
  assert.deepEqual(validateTestnetConfig(plain), plain);
  const withFed = buildConfig(RADICA_KEY, issuer, { domain: "localhost:7731", bridgeKey: LOCAL_KEY, extra: "dropped" } as never);
  assert.deepEqual(withFed.fedlink, { domain: "localhost:7731", bridgeKey: LOCAL_KEY });
  assert.deepEqual(validateTestnetConfig(withFed), withFed);
  // the production key is refused, and it is the app's default bridge key
  assert.equal(PRODUCTION_FEDLINK_KEY, DEFAULT_FEDLINK_BRIDGE.key);
  assert.equal(DEFAULT_FEDLINK_BRIDGE.domain, "freenet-fedlink.com");
  assert.throws(() => buildConfig(RADICA_KEY, issuer, { domain: "localhost:7731", bridgeKey: PRODUCTION_FEDLINK_KEY }), /never points at the production fedlink bridge/);
  assert.deepEqual(buildConfig(RADICA_KEY, issuer, null), plain);
});

// ---------------------------------------------------------------- clover-extract pins

test("parseCloverPins: the committed pins parse; bad ones name the field", () => {
  const raw = readFileSync(path.join(ROOT, CLOVER_PINS_FILE), "utf8");
  const pins = parseCloverPins(raw);
  assert.deepEqual(Object.keys(pins), ["fedlinkRev", "cloverRev", "feed", "log"]);
  assert.equal(parseCloverPins(JSON.parse(raw)).feed, pins.feed);
  const good = { fedlinkRev: "1a39f1b", cloverRev: "e701bc7", feed: "a".repeat(64), log: "b".repeat(64) };
  assert.deepEqual(parseCloverPins(good), good);
  for (const [bad, re] of [
    [null, /not an object/],
    ["5", /not an object/],
    [{ ...good, fedlinkRev: "main" }, /fedlinkRev must be a git rev/],
    [{ ...good, cloverRev: "abc" }, /cloverRev must be a git rev/],
    [{ ...good, feed: "A".repeat(64) }, /feed must be a BLAKE3 hash/],
    [{ ...good, log: "b".repeat(63) }, /log must be a BLAKE3 hash/],
  ] as const) {
    assert.throws(() => parseCloverPins(bad as never), re, JSON.stringify(bad));
  }
  assert.throws(() => parseCloverPins("{nope"), SyntaxError);
});

test("the committed clover-pins.json matches Radica's committed contract.wasm / log.wasm (and the flake's fedlink rev)", async () => {
  const pins = parseCloverPins(readFileSync(path.join(ROOT, CLOVER_PINS_FILE), "utf8"));
  const hashes = await radicaWasmHashes(UI);
  assert.deepEqual(hashes, { feed: pins.feed, log: pins.log });
  assert.equal(cloverPinProblem(hashes, pins), null);
  // the flake's fedlink input is the rev the pins were taken from
  const flake = readFileSync(path.join(ROOT, "flake.nix"), "utf8");
  assert.match(flake, new RegExp(`github:free-network/fedlink/${pins.fedlinkRev}`));
});

test("cloverPinProblem: names the contract(s) off, both revs and the pins file", () => {
  const pins = { fedlinkRev: "1a39f1b", cloverRev: "e701bc7", feed: "a".repeat(64), log: "b".repeat(64) };
  assert.equal(cloverPinProblem({ feed: "A".repeat(64), log: "B".repeat(64) }, pins), null, "hex case does not matter");
  const feed = cloverPinProblem({ feed: "c".repeat(64), log: pins.log }, pins)!;
  assert.equal(feed, "Radica's feed (contract.wasm) contract differs from clover-extract e701bc7 (pinned by fedlink 1a39f1b): bump clover-extract in fedlink, then ui/testnet/fedlink/clover-pins.json");
  assert.match(cloverPinProblem({ feed: pins.feed, log: "c".repeat(64) }, pins)!, /^Radica's log \(log\.wasm\) contract differs/);
  assert.match(cloverPinProblem({ feed: "c".repeat(64), log: "c".repeat(64) }, pins)!, /^Radica's feed \(contract\.wasm\) and log \(log\.wasm\) contract differs/);
  assert.match(cloverPinProblem(null, pins)!, /feed .* and log /);
});

// ---------------------------------------------------------------- status and log readers

test("bridgeLogProblem: the clover-extract refusal (even ANSI-coloured) is named, anything else is null", () => {
  const line = "\x1b[2m2026-12-13T10:00:00Z\x1b[0m \x1b[33m WARN\x1b[0m fedlink_bridge::extract: Radica feed not read: 4ZfX… is not the Radica feed of its stated owner \"ab12\"";
  const why = bridgeLogProblem(`noise\n${line.replace("4ZfX…", "4ZfXabc")}\nmore`);
  assert.match(why!, /^the bridge refuses every testnet feed: clover-extract checks a feed's id under the published Radica app path/);
  assert.equal(bridgeLogProblem("Radica feed read: 4ZfX ok"), null);
  assert.equal(bridgeLogProblem(""), null);
  assert.equal(bridgeLogProblem(undefined), null);
});

test("mirroredHandles: personas of the source, the group account left out", () => {
  const status = {
    sources: [
      { config: { name: FEDLINK_SOURCE, kind: RADICA_LOG_KIND }, accounts: [{ handle: "@radica@radica.localhost:7731", author: null }, { handle: "@alice_testnet@radica.localhost:7731", author: "ab" }, { handle: "@bob_testnet@radica.localhost:7731", author: "cd" }] },
      { config: { name: "other" }, accounts: [{ handle: "@x@other.localhost:7731", author: "ef" }] },
    ],
  };
  assert.deepEqual(mirroredHandles(status), ["@alice_testnet@radica.localhost:7731", "@bob_testnet@radica.localhost:7731"]);
  assert.deepEqual(mirroredHandles(status, "other"), ["@x@other.localhost:7731"]);
  assert.deepEqual(mirroredHandles(null), []);
  assert.deepEqual(mirroredHandles({ sources: [{ config: { name: FEDLINK_SOURCE } }] }), []);
});

test("fedlinkStatus and the GoToSocial test user", () => {
  const ok = fedlinkStatus(true, { bridge: { domain: "localhost:7731" } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.bridge, { domain: "localhost:7731" });
  assert.ok(!Number.isNaN(Date.parse(ok.at)));
  const off = fedlinkStatus(false, "gotosocial not found");
  assert.deepEqual([off.ok, off.reason], [false, "gotosocial not found"]);
  assert.equal(GERDA.username, "gerda");
  assert.match(GERDA.email, /@gts\.test$/, "a reserved test domain");
  assert.ok(Object.isFrozen(GERDA));
});
