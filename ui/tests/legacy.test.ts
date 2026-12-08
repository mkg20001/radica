import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blake3 } from "@noble/hashes/blake3.js";
import { CURRENT, LEGACY, legacyFor, BEFORE_DM_SPLIT } from "../src/legacy.ts";

const hashOf = (file: string) => Buffer.from(blake3(readFileSync(new URL(file, import.meta.url)))).toString("hex");

test("legacy: CURRENT names the committed contract builds (move the old hash to LEGACY when a wasm changes)", () => {
  assert.equal(hashOf("../src/wasm/contract.wasm"), CURRENT.feed);
  assert.equal(hashOf("../src/wasm/log.wasm"), CURRENT.log);
  assert.equal(hashOf("../src/wasm/media.wasm"), CURRENT.media);
});

test("legacy: no generation is listed twice or as both current and legacy", () => {
  for (const k of ["feed", "log", "media"] as const) {
    const all = [CURRENT[k], ...LEGACY[k]];
    assert.equal(new Set(all).size, all.length, k);
    for (const h of all) assert.match(h, /^[0-9a-f]{64}$/, k);
  }
});

test("legacy: which generations each contract is looked up under", () => {
  const v2 = "1435c72b0274a050c127e452cb84659516d025c29d2a605053ef1297563e956f";
  for (const id of ["log:dm/a:b", "log:devices/a", "log:poh", "log:inbox/a"]) assert.deepEqual(legacyFor(id), LEGACY.log, id);
  assert.deepEqual(legacyFor("feed:a"), LEGACY.feed);
  // born under v2: v2 and every later generation, nothing older (stated on its own so a missing v2 cannot give [] === [])
  for (const id of ["log:handles", "log:mailbox/x"]) {
    const got = legacyFor(id);
    assert.equal(got.at(-1), v2, id);
    assert.deepEqual(got, LEGACY.log.slice(0, got.length), id);
  }
  assert.ok(BEFORE_DM_SPLIT[0].startsWith("004279a5"));
});

test("legacy: migration notices were born under log v3, so nothing older is probed", () => {
  assert.deepEqual(legacyFor("log:notices/x"), []);
});
