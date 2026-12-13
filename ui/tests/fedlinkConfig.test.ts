// TASK-098 test-1: the fedlink bridge setting (`src/fedlinkConfig.ts`): default, validation, storage, cache keys; and the
// testnet build's optional local bridge (`scripts/testnet-define.mjs`, `scripts/check-no-testnet.mjs`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_FEDLINK_BRIDGE,
  FEDLINK_BRIDGE_KEY,
  FEDLINK_MEDIA_KEY,
  defaultFedlinkBridge,
  dropFedlinkCache,
  fedlinkCacheKey,
  fedlinkDomainMismatch,
  fedlinkKeyHex,
  fedlinkMediaAuto,
  isDefaultFedlinkBridge,
  isFedlinkCacheKey,
  loadFedlinkBridge,
  parseStoredBridge,
  resetFedlinkBridge,
  sameFedlinkBridge,
  saveFedlinkBridge,
  setFedlinkMediaAuto,
  validFedlinkDomain,
  validFedlinkKey,
  validateFedlinkBridge,
} from "../src/fedlinkConfig.ts";
import { safeStorage } from "../src/storage.ts";
import { STORAGE_KEY_RULES, isSensitiveStorageKey } from "../src/storageKeys.ts";
import { isBase58Key32, validateTestnetConfig } from "../scripts/testnet-define.mjs";
import { findTestnetTraces, forbiddenNeedles } from "../scripts/check-no-testnet.mjs";

const KEY = DEFAULT_FEDLINK_BRIDGE.key;
const LOCAL_KEY = "9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu"; // fixture bridge key [2;32]
const PERSONA = "ca93ac1705187071d67b83c7ff0efe8108e8ec4530575d7726879333dbdabe7c";

test("fedlinkConfig: the default bridge is the maintainer's instance; a testnet build's local bridge wins", () => {
  assert.deepEqual({ ...DEFAULT_FEDLINK_BRIDGE }, { domain: "freenet-fedlink.com", key: "DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg" });
  assert.equal(Object.isFrozen(DEFAULT_FEDLINK_BRIDGE), true);
  assert.deepEqual(defaultFedlinkBridge(null), DEFAULT_FEDLINK_BRIDGE);
  assert.deepEqual(defaultFedlinkBridge(), DEFAULT_FEDLINK_BRIDGE); // node --test: no testnet define
  const testnet = { marker: "radica-testnet-build", visoKey: "x", pohIssuers: [], fedlink: { domain: "localhost:7721", bridgeKey: LOCAL_KEY } } as any;
  assert.deepEqual(defaultFedlinkBridge(testnet), { domain: "localhost:7721", key: LOCAL_KEY });
  assert.deepEqual(defaultFedlinkBridge({ ...testnet, fedlink: undefined }), DEFAULT_FEDLINK_BRIDGE);
  assert.equal(fedlinkKeyHex(LOCAL_KEY), "8139770ea87d175f56a35466c34c7ecccb8d8a91b4ee37a25df60f5b8fc9b394");
  assert.throws(() => fedlinkKeyHex("nope"), /not a bridge key/);
});

test("fedlinkConfig: bridge keys are canonical base58 of 32 bytes", () => {
  assert.equal(validFedlinkKey(KEY), KEY);
  assert.equal(validFedlinkKey(`  ${KEY} `), KEY);
  for (const bad of [undefined, null, 7, "", "   ", KEY.slice(0, 30), `${KEY}1`, KEY.replace("D", "0"), `1${KEY}`, "1".repeat(33), "x".repeat(45)]) {
    assert.equal(validFedlinkKey(bad), null, String(bad));
  }
});

test("fedlinkConfig: domains, published vs testnet build", () => {
  const pub = (s: unknown) => validFedlinkDomain(s, false);
  const net = (s: unknown) => validFedlinkDomain(s, true);
  assert.equal(pub("freenet-fedlink.com"), "freenet-fedlink.com");
  assert.equal(pub(" Freenet-Fedlink.COM "), "freenet-fedlink.com");
  assert.equal(pub("https://freenet-fedlink.com/"), "freenet-fedlink.com");
  assert.equal(pub("a.b.c.example"), "a.b.c.example");
  for (const bad of [undefined, 7, "", "localhost", "localhost:7721", "bridge.example:443", "http://bridge.example", "bridge.example/path", "-x.example", "x-.example", "a..b", "a b.example", "bridge.example:", `${"a".repeat(64)}.example`, "user@bridge.example"]) {
    assert.equal(pub(bad), null, String(bad));
  }
  assert.equal(net("localhost:7721"), "localhost:7721");
  assert.equal(net("localhost"), "localhost");
  assert.equal(net("http://localhost:7721/"), "localhost:7721");
  assert.equal(net("127.0.0.1:7721"), "127.0.0.1:7721");
  for (const bad of ["localhost:0", "localhost:65536", "localhost:07721", "localhost:x", "localhost:7721:1"]) assert.equal(net(bad), null, bad);
  assert.equal(validFedlinkDomain("localhost:7721"), null); // default: no testnet define under node --test
});

test("fedlinkConfig: validate, parse stored, compare", () => {
  assert.deepEqual(validateFedlinkBridge({ domain: "Bridge.Example", key: ` ${KEY}` }, false), { ok: true, bridge: { domain: "bridge.example", key: KEY } });
  assert.deepEqual(validateFedlinkBridge({ domain: "x", key: KEY }, false), { ok: false, error: "domain" });
  assert.deepEqual(validateFedlinkBridge({ domain: "bridge.example", key: "x" }, false), { ok: false, error: "key" });
  assert.deepEqual(validateFedlinkBridge({}, false), { ok: false, error: "domain" });
  assert.deepEqual(validateFedlinkBridge(null as any, false), { ok: false, error: "domain" });
  const fallback = { ...DEFAULT_FEDLINK_BRIDGE };
  assert.deepEqual(parseStoredBridge(null, fallback, false), fallback);
  assert.deepEqual(parseStoredBridge("{bad", fallback, false), fallback);
  assert.deepEqual(parseStoredBridge(JSON.stringify({ domain: "localhost:7721", key: LOCAL_KEY }), fallback, false), fallback); // testnet value in a published build
  assert.deepEqual(parseStoredBridge(JSON.stringify({ domain: "localhost:7721", key: LOCAL_KEY }), fallback, true), { domain: "localhost:7721", key: LOCAL_KEY });
  assert.notEqual(parseStoredBridge(null, fallback, false), fallback); // a copy, never the frozen default
  assert.equal(sameFedlinkBridge({ domain: "a.b", key: KEY }, { domain: "a.b", key: KEY }), true);
  assert.equal(sameFedlinkBridge({ domain: "a.b", key: KEY }, { domain: "a.b", key: LOCAL_KEY }), false);
  assert.equal(fedlinkDomainMismatch({ domain: "bridge.example", key: KEY }, "Bridge.Example"), null);
  assert.equal(fedlinkDomainMismatch({ domain: "bridge.example", key: KEY }, "evil.example"), "evil.example");
  assert.equal(fedlinkDomainMismatch({ domain: "localhost:7721", key: KEY }, "localhost:7722"), "localhost:7722");
});

test("fedlinkConfig: storage keys are listed, cache keys per persona and bridge key", () => {
  const listed = STORAGE_KEY_RULES.map((r) => r.prefix);
  for (const k of [FEDLINK_BRIDGE_KEY, FEDLINK_MEDIA_KEY, "radica_fedlink_"]) assert.ok(listed.includes(k), k);
  // public data: not sensitive
  for (const k of [FEDLINK_BRIDGE_KEY, FEDLINK_MEDIA_KEY, fedlinkCacheKey(PERSONA, KEY)]) assert.equal(isSensitiveStorageKey(k), false, k);
  assert.equal(FEDLINK_BRIDGE_KEY, "radica_fedlink_bridge");
  assert.equal(FEDLINK_MEDIA_KEY, "radica_fedlink_media");
  assert.equal(fedlinkCacheKey(PERSONA, KEY), `radica_fedlink_${PERSONA}_${KEY}`);
  assert.equal(isFedlinkCacheKey(fedlinkCacheKey(PERSONA, KEY)), true);
  assert.equal(isFedlinkCacheKey(fedlinkCacheKey(PERSONA, KEY), PERSONA), true);
  assert.equal(isFedlinkCacheKey(fedlinkCacheKey(PERSONA, KEY), "ab".repeat(32)), false);
  for (const k of [FEDLINK_BRIDGE_KEY, FEDLINK_MEDIA_KEY, "radica_session", "fedlink_x"]) assert.equal(isFedlinkCacheKey(k), false, k);
});

test("fedlinkConfig: save/load/reset through safeStorage; another key drops the caches, the settings stay", () => {
  const other = "ab".repeat(32);
  safeStorage.removeItem(FEDLINK_BRIDGE_KEY);
  assert.deepEqual(loadFedlinkBridge(), DEFAULT_FEDLINK_BRIDGE);
  assert.equal(isDefaultFedlinkBridge(loadFedlinkBridge()), true);
  safeStorage.setItem(fedlinkCacheKey(PERSONA, KEY), "{}");
  safeStorage.setItem(fedlinkCacheKey(other, KEY), "{}");
  setFedlinkMediaAuto(true);

  // same key, other domain: saved, caches kept
  const a = saveFedlinkBridge({ domain: "mirror.example", key: KEY });
  assert.deepEqual(a, { ok: true, bridge: { domain: "mirror.example", key: KEY }, changed: true });
  assert.deepEqual(JSON.parse(safeStorage.getItem(FEDLINK_BRIDGE_KEY)!), { domain: "mirror.example", key: KEY });
  assert.ok(safeStorage.getItem(fedlinkCacheKey(PERSONA, KEY)));

  // invalid input changes nothing
  assert.deepEqual(saveFedlinkBridge({ domain: "localhost:1", key: KEY }), { ok: false, error: "domain" });
  assert.deepEqual(loadFedlinkBridge(), { domain: "mirror.example", key: KEY });

  // another key: every fedlink cache goes, the settings stay
  const b = saveFedlinkBridge({ domain: "other.example", key: LOCAL_KEY });
  assert.equal(b.changed, true);
  assert.equal(safeStorage.getItem(fedlinkCacheKey(PERSONA, KEY)), null);
  assert.equal(safeStorage.getItem(fedlinkCacheKey(other, KEY)), null);
  assert.equal(fedlinkMediaAuto(), true);
  assert.equal(saveFedlinkBridge({ domain: "other.example", key: LOCAL_KEY }).changed, false);

  // reset: the default is stored as nothing
  assert.deepEqual(resetFedlinkBridge(), DEFAULT_FEDLINK_BRIDGE);
  assert.equal(safeStorage.getItem(FEDLINK_BRIDGE_KEY), null);
  setFedlinkMediaAuto(false);
  assert.equal(safeStorage.getItem(FEDLINK_MEDIA_KEY), null);
  assert.equal(fedlinkMediaAuto(), false);
});

test("fedlinkConfig: sign-out drops one persona's caches only", () => {
  const other = "ab".repeat(32);
  safeStorage.setItem(fedlinkCacheKey(PERSONA, KEY), "{}");
  safeStorage.setItem(fedlinkCacheKey(PERSONA, LOCAL_KEY), "{}");
  safeStorage.setItem(fedlinkCacheKey(other, KEY), "{}");
  setFedlinkMediaAuto(true);
  assert.equal(dropFedlinkCache(PERSONA), 2);
  assert.equal(safeStorage.getItem(fedlinkCacheKey(PERSONA, KEY)), null);
  assert.ok(safeStorage.getItem(fedlinkCacheKey(other, KEY)));
  assert.equal(fedlinkMediaAuto(), true);
  assert.equal(dropFedlinkCache(), 1);
  setFedlinkMediaAuto(false);
});

// ---------------------------------------------------------------- testnet build config

const good = { marker: "radica-testnet-build", visoKey: "7cYd5CwW8RyY5t9GfMk1Q3pTq9oQh2dE4uJpX1sKz8Np", pohIssuers: [] };

test("testnet-define: optional fedlink {domain, bridgeKey}, validated; absent keeps the old canonical JSON", () => {
  assert.equal(JSON.stringify(validateTestnetConfig(good)), JSON.stringify(good));
  assert.equal(JSON.stringify(validateTestnetConfig({ ...good, fedlink: null })), JSON.stringify(good));
  assert.deepEqual(validateTestnetConfig({ ...good, fedlink: { domain: "localhost:7721", bridgeKey: LOCAL_KEY, extra: 1 } }).fedlink, { domain: "localhost:7721", bridgeKey: LOCAL_KEY });
  assert.deepEqual(validateTestnetConfig({ ...good, fedlink: { domain: "bridge.example", bridgeKey: LOCAL_KEY } }).fedlink, { domain: "bridge.example", bridgeKey: LOCAL_KEY });
  const bad = (fedlink: unknown, re: RegExp) => assert.throws(() => validateTestnetConfig({ ...good, fedlink }), re, JSON.stringify(fedlink));
  bad("x", /fedlink must be an object/);
  bad([], /fedlink must be an object/);
  for (const domain of [undefined, "", "LOCALHOST:7721", "localhost:0", "localhost:65536", "localhost:", "http://localhost:7721", "a b"]) {
    bad({ domain, bridgeKey: LOCAL_KEY }, /fedlink\.domain must be host or host:port/);
  }
  for (const bridgeKey of [undefined, "", "short", `${LOCAL_KEY}1`, LOCAL_KEY.replace("9", "0"), 7]) {
    bad({ domain: "localhost:7721", bridgeKey }, /fedlink\.bridgeKey must be base58 of 32 bytes/);
  }
  assert.equal(isBase58Key32(LOCAL_KEY), true);
  assert.equal(isBase58Key32(KEY), true);
  assert.equal(isBase58Key32("1".repeat(32)), true); // 32 zero bytes
  assert.equal(isBase58Key32("1".repeat(33)), false);
});

test("check-no-testnet: the local bridge key is a forbidden needle; the default key is not", () => {
  const config = JSON.stringify({ ...good, fedlink: { domain: "localhost:7721", bridgeKey: LOCAL_KEY } });
  const needles = forbiddenNeedles(config);
  assert.ok(needles.includes(LOCAL_KEY));
  assert.ok(!needles.includes(KEY));
  assert.ok(!forbiddenNeedles(JSON.stringify(good)).includes(LOCAL_KEY));
  const dir = mkdtempSync(join(tmpdir(), "radica-fedlink-check-"));
  try {
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "ok.js"), `const b={domain:"freenet-fedlink.com",key:"${KEY}"};`);
    assert.deepEqual(findTestnetTraces(dir, needles), []);
    writeFileSync(join(dir, "assets", "bad.js"), `const b={key:"${LOCAL_KEY}"};`);
    assert.deepEqual(findTestnetTraces(dir, needles).map((h: { needle: string }) => h.needle), [LOCAL_KEY]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
