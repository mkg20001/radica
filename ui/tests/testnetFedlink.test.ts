// Run with: npm test
// TASK-105 test-4: the testnet fediverse (fedlink bridge + GoToSocial) in the testnet runner's helpers
// (scripts/testnet-lib.mjs): `--fedlink` options, the port plan and its refusals, the state paths, the config writers
// (`fedlink.toml`, GoToSocial's `config.yaml`), the build config (never the production bridge key), the clover-extract
// pin check against the committed wasm, and the bridge status/log readers. No processes are started.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import { createAccount, gerdaPassword, oauthToken } from "../testnet/fedlink/gts.mjs";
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
  fedlinkEnvMode,
  fedlinkNodeUrl,
  fedlinkPorts,
  fedlinkStatus,
  fedlinkToml,
  fedlinkToolsMissingText,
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

// TASK-102 test-2: fedlink is on by default for the runner that starts the testnet; `--no-fedlink` / `=0` turn it off.
test("parseOptions: fedlink on by default (the port plan), --fedlink / RADICA_TESTNET_FEDLINK=1 the same", () => {
  const env = { RADICA_TESTNET_PORT: "7530" };
  const def = parseOptions([], env);
  assert.deepEqual(def.fedlink, PLAN_7530, "default on");
  assert.ok(!("fedlinkSkip" in def));
  assert.deepEqual(parseOptions([], {}).fedlink, fedlinkPorts(DEFAULT_PORT), "default port 7510 → 7710..7713");
  assert.deepEqual(parseOptions([], {}).fedlink, { base: 7710, bridge: 7711, admin: 7712, gts: 7713 });
  assert.deepEqual(parseOptions(["--fedlink"], env).fedlink, PLAN_7530);
  assert.deepEqual(parseOptions([], { ...env, RADICA_TESTNET_FEDLINK: "1" }).fedlink, PLAN_7530);
  assert.deepEqual(parseOptions([], { ...env, RADICA_TESTNET_FEDLINK: "" }).fedlink, PLAN_7530, "empty = unset = default on");
  assert.deepEqual(parseOptions(["--fedlink"], { ...env, RADICA_TESTNET_FEDLINK_PORT: "9100" }).fedlink, { base: 9100, bridge: 9101, admin: 9102, gts: 9103 });
  assert.deepEqual(parseOptions([], { ...env, RADICA_TESTNET_FEDLINK_PORT: "9100" }).fedlink, { base: 9100, bridge: 9101, admin: 9102, gts: 9103 }, "the base applies by default too");
  assert.deepEqual(parseOptions(["--fedlink", "--fresh", "--no-app"], {}).fedlink, fedlinkPorts(DEFAULT_PORT));
  // other flags keep their meaning next to the default
  const o = parseOptions(["--fresh", "--no-app", "--messenger"], env);
  assert.deepEqual([o.fresh, o.noApp, o.messenger, o.port, o.fedlink], [true, true, true, 7530, PLAN_7530]);
});

test("parseOptions: --no-fedlink / RADICA_TESTNET_FEDLINK=0 turn fedlink off (neither fedlink nor fedlinkSkip)", () => {
  const env = { RADICA_TESTNET_PORT: "7530" };
  for (const [argv, e] of [
    [["--no-fedlink"], env],
    [[], { ...env, RADICA_TESTNET_FEDLINK: "0" }],
    [["--no-fedlink", "--fresh", "--no-app"], env],
    [["--fresh", "--no-fedlink"], { ...env, RADICA_TESTNET_FEDLINK: "" }],
  ] as const) {
    const o = parseOptions([...argv], { ...e });
    assert.ok(!("fedlink" in o), JSON.stringify([argv, e]));
    assert.ok(!("fedlinkSkip" in o), JSON.stringify([argv, e]));
  }
  // off: the fedlink port plan is not even computed, so a bad base or a clashing port does not matter
  assert.doesNotThrow(() => parseOptions(["--no-fedlink"], { ...env, RADICA_TESTNET_FEDLINK_PORT: "x" }));
  assert.ok(!("fedlinkSkip" in parseOptions(["--no-fedlink"], { RADICA_TESTNET_PORT: "7309" })));
  assert.ok(!("fedlinkSkip" in parseOptions([], { RADICA_TESTNET_PORT: "7309", RADICA_TESTNET_FEDLINK: "0" })));
  // the rest of the options is unchanged
  assert.deepEqual(parseOptions(["--no-fedlink"], {}), { fresh: false, noApp: false, messenger: false, attach: false, help: false, port: DEFAULT_PORT });
});

test("parseOptions: a flag beats RADICA_TESTNET_FEDLINK, which is read (and validated) only without a flag", () => {
  const env = { RADICA_TESTNET_PORT: "7530" };
  assert.ok(!("fedlink" in parseOptions(["--no-fedlink"], { ...env, RADICA_TESTNET_FEDLINK: "1" })), "--no-fedlink beats =1");
  assert.deepEqual(parseOptions(["--fedlink"], { ...env, RADICA_TESTNET_FEDLINK: "0" }).fedlink, PLAN_7530, "--fedlink beats =0");
  // an invalid value throws only when it decides
  for (const v of ["true", "yes", "on", "off", "2", "1 ", " 1", "00", "false"]) {
    assert.throws(() => parseOptions([], { ...env, RADICA_TESTNET_FEDLINK: v }), /RADICA_TESTNET_FEDLINK must be 0 or 1/, JSON.stringify(v));
    assert.doesNotThrow(() => parseOptions(["--fedlink"], { ...env, RADICA_TESTNET_FEDLINK: v }), JSON.stringify(v));
    assert.doesNotThrow(() => parseOptions(["--no-fedlink"], { ...env, RADICA_TESTNET_FEDLINK: v }), JSON.stringify(v));
  }
  assert.throws(() => parseOptions([], { RADICA_TESTNET_FEDLINK: "yes" }), /\(got yes\)/, "the message names the value");
});

test("fedlinkEnvMode: 1 → on, 0 → off, unset/empty → default, anything else throws", () => {
  assert.equal(fedlinkEnvMode(undefined), "default");
  assert.equal(fedlinkEnvMode(""), "default");
  assert.equal(fedlinkEnvMode("1"), "on");
  assert.equal(fedlinkEnvMode("0"), "off");
  for (const v of ["true", "TRUE", "no", " ", "1\n", "01", "-1"]) assert.throws(() => fedlinkEnvMode(v), /must be 0 or 1/, JSON.stringify(v));
});

test("parseOptions: --fedlink with --no-fedlink, and --attach with either, are refused; --attach ignores the env", () => {
  const env = { RADICA_TESTNET_PORT: "7530" };
  assert.throws(() => parseOptions(["--fedlink", "--no-fedlink"], env), /--fedlink cannot be combined with --no-fedlink[\s\S]*Usage:/);
  assert.throws(() => parseOptions(["--no-fedlink", "--fedlink"], env), /--fedlink cannot be combined with --no-fedlink/);
  assert.throws(() => parseOptions(["--attach", "--fedlink"], env), /--attach cannot be combined with --fedlink[\s\S]*Usage:/);
  assert.throws(() => parseOptions(["--attach", "--no-fedlink"], env), /--attach cannot be combined with --no-fedlink/);
  assert.throws(() => parseOptions(["--no-fedlink", "--attach"], env), /--attach cannot be combined with --no-fedlink/);
  // attach starts no fedlink: no plan, no skip, whatever the env says (even an invalid value or a clashing port)
  for (const e of [env, { ...env, RADICA_TESTNET_FEDLINK: "1" }, { ...env, RADICA_TESTNET_FEDLINK: "0" }, { ...env, RADICA_TESTNET_FEDLINK: "bogus" }, { RADICA_TESTNET_PORT: "7309" }, { ...env, RADICA_TESTNET_FEDLINK_PORT: "x" }]) {
    const o = parseOptions(["--attach"], e);
    assert.equal(o.attach, true);
    assert.ok(!("fedlink" in o) && !("fedlinkSkip" in o), JSON.stringify(e));
  }
});

test("parseOptions: a bad port plan skips fedlink by default (fedlinkSkip, no throw), throws when fedlink is explicit", () => {
  // testnet 7309 → bridge 7509+…: the default turns fedlink off with the reason, the testnet still runs
  const clash = parseOptions([], { RADICA_TESTNET_PORT: "7309" });
  assert.ok(!("fedlink" in clash));
  assert.match(clash.fedlinkSkip!, /would be 7510, which fedlink never uses/);
  assert.equal(clash.port, 7309);
  const badBase = parseOptions([], { RADICA_TESTNET_PORT: "7530", RADICA_TESTNET_FEDLINK_PORT: "x" });
  assert.ok(!("fedlink" in badBase));
  assert.equal(badBase.fedlinkSkip, "RADICA_TESTNET_FEDLINK_PORT must be a port number (got x)");
  assert.match(parseOptions([], { RADICA_TESTNET_PORT: "65400" }).fedlinkSkip!, /past|would be 656/);
  assert.match(parseOptions([], { RADICA_TESTNET_PORT: "7530", RADICA_TESTNET_FEDLINK_PORT: "7528" }).fedlinkSkip!, /testnet's own port 7530/);
  assert.match(parseOptions([], { RADICA_TESTNET_PORT: "7530", RADICA_TESTNET_FEDLINK: "" , RADICA_TESTNET_FEDLINK_PORT: "7518" }).fedlinkSkip!, /7520/);
  // explicit on: the same problems fail the options
  assert.throws(() => parseOptions(["--fedlink"], { RADICA_TESTNET_PORT: "7309" }), /fedlink never uses/);
  assert.throws(() => parseOptions([], { RADICA_TESTNET_PORT: "7309", RADICA_TESTNET_FEDLINK: "1" }), /fedlink never uses/);
  assert.throws(() => parseOptions(["--fedlink"], { RADICA_TESTNET_PORT: "7530", RADICA_TESTNET_FEDLINK_PORT: "x" }), /RADICA_TESTNET_FEDLINK_PORT/);
  // the testnet's own refusals still throw in default mode (only the fedlink plan is best-effort)
  assert.throws(() => parseOptions([], { RADICA_TESTNET_PORT: "7509" }), /real Freenet node's port/);
  assert.throws(() => parseOptions([], { RADICA_TESTNET_PORT: "x" }), /RADICA_TESTNET_PORT must be a port number/);
});

test("USAGE: documents the default, --fedlink, --no-fedlink, RADICA_TESTNET_FEDLINK=0|1 and attach refusing both", () => {
  assert.match(USAGE, /\[--fedlink \| --no-fedlink\]/);
  assert.match(USAGE, /--no-fedlink {2}no fedlink bridge/);
  assert.match(USAGE, /RADICA_TESTNET_FEDLINK \(0 or 1/);
  assert.match(USAGE, /RADICA_TESTNET_FEDLINK_PORT/);
  assert.match(USAGE, /nix develop \.#testnet/);
  assert.match(USAGE, /takes neither --fedlink nor --no-fedlink/);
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
  assert.equal(p.gtsPassword, path.join("/s", "fedlink", "gts", "password.json"));
  assert.equal(path.dirname(p.bridgeOut), p.node);
  assert.equal(path.dirname(p.gtsOut), p.node);
  // every fedlink path lies in the state dir (so --fresh wipes it and nothing lands in .testnet/ of another run)
  for (const k of ["fedlink", "fedlinkStatus", "fedlinkBridge", "fedlinkToml", "fedlinkDb", "fedlinkPortal", "fedlinkGts", "gtsConfig", "gtsDb", "gtsStorage", "gtsToken", "gtsPassword", "bridgeOut", "gtsOut"] as const) {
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
  assert.deepEqual(Object.keys(off), ["ok", "at", "reason"], "a plain off verdict has no bridge");
  assert.equal(GERDA.username, "gerda");
  assert.match(GERDA.email, /@gts\.test$/, "a reserved test domain");
  assert.ok(Object.isFrozen(GERDA));
  assert.equal("password" in GERDA, false, "no committed password");
});

test("gerdaPassword: made at runtime, saved 0600, reused, remade when unreadable; helpers refuse a passwordless user", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gerda-pw-"));
  try {
    const file = path.join(dir, "gts", "password.json");
    const a = gerdaPassword(file);
    assert.ok(a.length >= 16);
    assert.equal(gerdaPassword(file), a, "reused");
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    const other = path.join(dir, "other.json");
    assert.notEqual(gerdaPassword(other), a, "random per testnet");
    rmSync(file);
    assert.notEqual(gerdaPassword(file), a, "remade after a wipe");
    assert.throws(() => createAccount("gotosocial", "c.yaml", GERDA), /password is required/);
    await assert.rejects(oauthToken("http://127.0.0.1:1", GERDA), /password is required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// TASK-102 test-2: partly off (the bridge keeps running after the build), and the missing-tools line
test("fedlinkStatus: an off verdict may carry the bridge that keeps running; an ok verdict ignores extra", () => {
  const bridge = { domain: "localhost:7731", key: LOCAL_KEY, url: "http://127.0.0.1:7731", admin: "http://127.0.0.1:7732" };
  const partly = fedlinkStatus(false, "GoToSocial did not start", { bridge });
  assert.deepEqual({ ...partly, at: "x" }, { ok: false, at: "x", reason: "GoToSocial did not start", bridge });
  assert.ok(!Number.isNaN(Date.parse(partly.at)));
  // readers checking `ok` still skip it
  assert.equal(partly.ok, false);
  // a non-object extra is ignored; extra never overrides on an ok verdict
  assert.deepEqual(Object.keys(fedlinkStatus(false, "x", "junk" as never)), ["ok", "at", "reason"]);
  assert.deepEqual(Object.keys(fedlinkStatus(false, "x", null as never)), ["ok", "at", "reason"]);
  const ok = fedlinkStatus(true, { bridge }, { reason: "nope", ok: false } as never);
  assert.equal(ok.ok, true);
  assert.ok(!("reason" in ok));
  // the reason is a string even for an Error
  assert.equal(fedlinkStatus(false, new Error("boom") as never).reason, "Error: boom");
});

test("fedlinkToolsMissingText: one line naming the missing tools, what happens and where they come from", () => {
  const one = fedlinkToolsMissingText(["gotosocial (GOTOSOCIAL_BIN)"]);
  assert.equal(
    one,
    "fedlink off: gotosocial (GOTOSOCIAL_BIN) not found: this testnet runs without a fediverse bridge (Identity → Fediverse says so). " +
      "They come with `nix run .#desktop-testnet` or `nix develop .#testnet`; --no-fedlink skips fedlink.",
  );
  const both = fedlinkToolsMissingText(["fedlink-bridge (FEDLINK_BRIDGE_BIN)", "gotosocial (GOTOSOCIAL_BIN)"]);
  assert.ok(both.startsWith("fedlink off: fedlink-bridge (FEDLINK_BRIDGE_BIN), gotosocial (GOTOSOCIAL_BIN) not found: "));
  assert.ok(!both.includes("\n"), "one line");
  assert.ok(!/e2e-fedlink|freenet-fedlink\.com/.test(both), "no CI shell hint, no production bridge");
  assert.match(both, /--no-fedlink/);
});

// TASK-102 core-5: the shells and apps that make fedlink the default (static check, nothing evaluated)
test("flake.nix: devShells.testnet = devPackages ++ fedlinkTools; desktop-testnet(-headless) on RADICA_TESTNET_SHELL:-testnet, -b not", () => {
  const flake = readFileSync(path.join(ROOT, "flake.nix"), "utf8");
  // fedlinkTools: the bridge and GoToSocial, both or nothing
  const tools = /fedlinkTools = lib\.optionals\s*\(([^)]*)\)\s*\[([^\]]*)\];/.exec(flake);
  assert.ok(tools, "fedlinkTools defined");
  assert.match(tools![1], /fedlinkBridge != null/);
  assert.match(tools![1], /lib\.meta\.availableOn stdenv\.hostPlatform pkgs\.gotosocial/);
  assert.deepEqual(tools![2].trim().split(/\s+/), ["fedlinkBridge", "pkgs.gotosocial"]);
  assert.match(flake, /fedlinkBridge = fedlink\.packages\.\$\{system\}\.fedlink-bridge or null;/);
  // the testnet shell: the default packages plus the tools, the plain dev hook (no pinned tools, no software GL)
  const shell = /\n {10}testnet = pkgs\.mkShell \{([\s\S]*?)\n {10}\};/.exec(flake);
  assert.ok(shell, "devShells.testnet defined");
  assert.match(shell![1], /packages = devPackages \+\+ fedlinkTools;/);
  assert.match(shell![1], /shellHook = devShellHook;/);
  assert.ok(!/freenetBin|fdevBin|e2eGlHook/.test(shell![1]), "no pinned freenet/fdev, no software GL");
  // e2e-fedlink reuses fedlinkTools
  assert.match(/e2e-fedlink = pkgs\.mkShell \{([\s\S]*?)\n {10}\};/.exec(flake)![1], /\+\+ fedlinkTools/);
  // the default shell has no fedlink
  assert.ok(!/fedlinkTools/.test(/\n {10}default = pkgs\.mkShell \{([\s\S]*?)\n {10}\};/.exec(flake)![1]));
  const app = (name: string) => {
    const m = new RegExp(`apps\\.${name} = \\{([\\s\\S]*?)\\n {8}\\};`).exec(flake);
    assert.ok(m, `apps.${name}`);
    return m![1];
  };
  const SHELL = `nix develop "''\${RADICA_FLAKE:-.}#''\${RADICA_TESTNET_SHELL:-testnet}"`;
  for (const name of ["desktop-testnet", "desktop-testnet-headless"]) assert.ok(app(name).includes(SHELL), name);
  const b = app("desktop-testnet-b");
  assert.ok(!b.includes("RADICA_TESTNET_SHELL") && !b.includes("#testnet"), "B attaches in the default shell");
  assert.ok(b.includes(`nix develop "''\${RADICA_FLAKE:-.}" --command`));
  assert.ok(!app("desktop").includes("RADICA_TESTNET_SHELL"), "nix run .#desktop never builds fedlink");
});
