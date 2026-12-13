// Run with: npm test
// TASK-093 test-2: the testnet build settings (scripts/testnet-define.mjs, src/testnetConfig.ts) and that a normal
// build / `node --test` carries none of them; plus the check-no-testnet scanner.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TESTNET_MARKER, testnetDefine, validateTestnetConfig } from "../scripts/testnet-define.mjs";
import { findTestnetTraces, forbiddenNeedles } from "../scripts/check-no-testnet.mjs";
import { TESTNET, testnetInstance, validTestnetInstance } from "../src/testnetConfig.ts";
import { delegateKeyFor, identityParams } from "../src/delegateKey.ts";
import { blake3 } from "@noble/hashes/blake3.js";
import { readFileSync } from "node:fs";
import { VISO_KEY, WHOIAM_KEY } from "../src/whoiam.ts";
import { POH_ISSUERS, VISO_POH_ISSUERS } from "../src/viso.ts";

const MOCK_KEY = "7cYd5CwW8RyY5t9GfMk1Q3pTq9oQh2dE4uJpX1sKz8Np";
const issuer = { keyId: "google:verified:testnet", provider: "google", tier: "verified", epoch: "testnet", spkiDerHex: "30820122300d06" };
const good = { marker: "radica-testnet-build", visoKey: MOCK_KEY, pohIssuers: [issuer] };

/** `testnetDefine` with an in-memory file system holding `files`. */
const define = (env: Record<string, string | undefined>, files: Record<string, string> = {}) =>
  testnetDefine(env, (p: string) => {
    if (!(p in files)) throw new Error(`ENOENT: ${p}`);
    return files[p];
  });

test("testnetDefine: \"null\" without RADICA_TESTNET_CONFIG (normal builds), file never read", () => {
  let reads = 0;
  assert.equal(testnetDefine({}, () => (reads++, "")), "null");
  assert.equal(testnetDefine({ RADICA_TESTNET_CONFIG: "" }, () => (reads++, "")), "null");
  assert.equal(reads, 0);
});

test("testnetDefine: a good file gives its canonical JSON (unknown fields dropped)", () => {
  const out = define({ RADICA_TESTNET_CONFIG: "/c.json" }, { "/c.json": JSON.stringify({ ...good, extra: 1, pohIssuers: [{ ...issuer, junk: "x" }] }) });
  assert.deepEqual(JSON.parse(out), good);
  assert.equal(TESTNET_MARKER, "radica-testnet-build");
  // an empty issuer list is allowed (mock key only)
  assert.deepEqual(JSON.parse(define({ RADICA_TESTNET_CONFIG: "/c" }, { "/c": JSON.stringify({ ...good, pohIssuers: [] }) })).pohIssuers, []);
});

test("testnetDefine: unreadable or non-JSON file fails the build", () => {
  assert.throws(() => define({ RADICA_TESTNET_CONFIG: "/missing.json" }), /RADICA_TESTNET_CONFIG: cannot read \/missing\.json/);
  assert.throws(() => define({ RADICA_TESTNET_CONFIG: "/c" }, { "/c": "{not json" }), /cannot read/);
});

test("validateTestnetConfig: bad marker, key or issuer throws", () => {
  const bad = (c: unknown, re: RegExp) => assert.throws(() => validateTestnetConfig(c), re, JSON.stringify(c));
  bad(null, /not a JSON object/);
  bad([], /not a JSON object/);
  bad("radica-testnet-build", /not a JSON object/);
  bad({ ...good, marker: undefined }, /marker must be/);
  bad({ ...good, marker: "radica-testnet" }, /marker must be/);
  bad({ ...good, marker: "RADICA-TESTNET-BUILD" }, /marker must be/);
  bad({ ...good, visoKey: undefined }, /visoKey/);
  bad({ ...good, visoKey: "" }, /visoKey/);
  bad({ ...good, visoKey: "short" }, /visoKey/);
  bad({ ...good, visoKey: MOCK_KEY.replace("7", "0") }, /visoKey/); // 0 not base58
  bad({ ...good, visoKey: `${MOCK_KEY}"; alert(1); "` }, /visoKey/);
  bad({ ...good, pohIssuers: undefined }, /pohIssuers must be an array/);
  bad({ ...good, pohIssuers: {} }, /pohIssuers must be an array/);
  bad({ ...good, pohIssuers: [null] }, /pohIssuers\[0\] is not an object/);
  for (const f of ["keyId", "provider", "tier", "epoch", "spkiDerHex"]) {
    bad({ ...good, pohIssuers: [{ ...issuer, [f]: undefined }] }, new RegExp(`pohIssuers\\[0\\]\\.${f} must be a non-empty string`));
    bad({ ...good, pohIssuers: [{ ...issuer, [f]: "  " }] }, new RegExp(`pohIssuers\\[0\\]\\.${f}`));
    bad({ ...good, pohIssuers: [{ ...issuer, [f]: 7 }] }, new RegExp(`pohIssuers\\[0\\]\\.${f}`));
  }
  bad({ ...good, pohIssuers: [{ ...issuer, spkiDerHex: "30820G" }] }, /spkiDerHex must be lowercase hex/);
  bad({ ...good, pohIssuers: [{ ...issuer, spkiDerHex: "3082012" }] }, /spkiDerHex/); // odd length
  bad({ ...good, pohIssuers: [{ ...issuer, spkiDerHex: "30820122300D06" }] }, /spkiDerHex/); // upper case
  bad({ ...good, pohIssuers: [issuer, { ...issuer, tier: "" }] }, /pohIssuers\[1\]\.tier/);
  // the same rules apply through testnetDefine
  assert.throws(() => define({ RADICA_TESTNET_CONFIG: "/c" }, { "/c": JSON.stringify({ ...good, marker: "x" }) }), /marker must be/);
});

test("under node --test (no Vite define): TESTNET is null, the real Viso key and issuers are in use", () => {
  assert.equal(TESTNET, null);
  assert.equal(VISO_KEY, "GzHy3jnEtj26EoGqMsBpoawcY378hK9kp91rTcNYiAac");
  assert.equal(WHOIAM_KEY, VISO_KEY);
  assert.deepEqual(POH_ISSUERS, VISO_POH_ISSUERS);
  assert.ok(POH_ISSUERS.every((i) => i.epoch !== "testnet" && !i.keyId.endsWith(":testnet")));
});

test("check-no-testnet: needles are the marker, plus the config's mock key and issuer keys when it exists", () => {
  assert.deepEqual(forbiddenNeedles(""), [TESTNET_MARKER]);
  assert.deepEqual(forbiddenNeedles("{broken"), [TESTNET_MARKER]);
  assert.deepEqual(forbiddenNeedles(JSON.stringify(good)), [TESTNET_MARKER, MOCK_KEY, issuer.spkiDerHex]);
  assert.deepEqual(forbiddenNeedles(JSON.stringify({ visoKey: "", pohIssuers: [{}, null] })), [TESTNET_MARKER]);
});

test("check-no-testnet: finds each needle in nested files, nothing in a clean tree", () => {
  const dir = mkdtempSync(join(tmpdir(), "radica-check-no-testnet-"));
  try {
    mkdirSync(join(dir, "assets", "deep"), { recursive: true });
    writeFileSync(join(dir, "index.html"), "<html>clean</html>");
    writeFileSync(join(dir, "assets", "a.js"), "const x = null;");
    const needles = forbiddenNeedles(JSON.stringify(good));
    assert.deepEqual(findTestnetTraces(dir, needles), []);
    writeFileSync(join(dir, "assets", "deep", "b.js"), `const c={marker:"radica-testnet-build",visoKey:"${MOCK_KEY}"}`);
    writeFileSync(join(dir, "assets", "c.wasm"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(issuer.spkiDerHex), Buffer.from([255])]));
    const hits = findTestnetTraces(dir, needles).map((h: { file: string; needle: string }) => [h.file.slice(dir.length + 1).replaceAll("\\", "/"), h.needle]);
    assert.deepEqual(hits.sort(), [
      ["assets/c.wasm", issuer.spkiDerHex],
      ["assets/deep/b.js", MOCK_KEY],
      ["assets/deep/b.js", TESTNET_MARKER],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// TASK-093 test-8: the second testnet app's own identity delegate (core-13)
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("testnetInstance: null under node --test (no TESTNET), whatever __radicaNative says", () => {
  const g = globalThis as { __radicaNative?: unknown };
  const before = g.__radicaNative;
  try {
    for (const v of [undefined, "b", "B", "toolonginst", "b-1", "", 7]) {
      g.__radicaNative = { testnetInstance: v };
      assert.equal(testnetInstance(), null, String(v));
    }
    delete g.__radicaNative;
    assert.equal(testnetInstance(), null);
  } finally {
    g.__radicaNative = before;
  }
});

test("validTestnetInstance: 1 to 8 of a-z 0-9 (target.rs is_instance_name)", () => {
  for (const ok of ["b", "a1", "12345678", "z"]) assert.equal(validTestnetInstance(ok), ok);
  for (const bad of ["", "B", "123456789", "b-1", "b ", " b", "ü", "b\n", null, undefined, 1, {}]) assert.equal(validTestnetInstance(bad), null, JSON.stringify(bad));
});

test("delegateKeyFor: empty params give today's blake3(hash), other params another key", () => {
  const code = readFileSync(new URL("../src/wasm/identity.wasm", import.meta.url));
  const hash = blake3(code);
  assert.deepEqual(delegateKeyFor(hash, new Uint8Array(0)), blake3(hash));
  // pinned: the key every published Radica's identity delegate has (core-13, checked against Rust b3sum)
  assert.equal(hex(delegateKeyFor(hash, identityParams(null))), "8228aadd1310769797904c11960dca2f89a6dfb776d487465f979dfb8ac0d72b");
  assert.equal(hex(identityParams()), "", "no instance outside a testnet build");
  const b = identityParams("b");
  assert.equal(new TextDecoder().decode(b), "radica-testnet-instance:b");
  assert.equal(hex(delegateKeyFor(hash, b)), "a37622a991ed6cd81bccd029c53c41280cc05ad11f6284538d6767132bfb7469");
  assert.notEqual(hex(delegateKeyFor(hash, identityParams("c"))), hex(delegateKeyFor(hash, b)));
  const joined = new Uint8Array(hash.length + b.length);
  joined.set(hash, 0);
  joined.set(b, hash.length);
  assert.deepEqual(delegateKeyFor(hash, b), blake3(joined), "blake3(hash || params)");
});
