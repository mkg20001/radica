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
import { TESTNET } from "../src/testnetConfig.ts";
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
