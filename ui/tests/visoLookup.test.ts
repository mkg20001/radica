// Run with: npm test
// TASK-093 test-7 (core-11): shared Viso identity lookups (src/visoLookup.ts): one fetch per persona for concurrent
// callers, the answer ("none" and failures included) kept for the session, never a rejection.
import test from "node:test";
import assert from "node:assert/strict";
import { createVisoLookup } from "../src/visoLookup.ts";

const PK = "a".repeat(64);
const later = <T>(v: T, ms = 5) => new Promise<T>((r) => setTimeout(() => r(v), ms));

test("concurrent callers share one fetch", async () => {
  let calls = 0;
  const state = new Uint8Array([1, 2, 3]);
  const l = createVisoLookup(async () => { calls++; return later(state); });
  const got = await Promise.all([l.get(PK), l.get(PK), l.get(PK)]);
  assert.equal(calls, 1);
  for (const g of got) assert.equal(g, state);
  assert.equal(await l.get(PK), state, "kept after the answer");
  assert.equal(calls, 1);
  await l.get("b".repeat(64));
  assert.equal(calls, 2, "another persona is its own lookup");
});

test("'none' is cached for ttlMs from the answer, then asked again", async () => {
  let t = 0;
  let calls = 0;
  const l = createVisoLookup(async () => { calls++; t += 50; return null; }, { ttlMs: 100, now: () => t });
  assert.equal(await l.get(PK), null);
  await new Promise((r) => setTimeout(r, 0));
  t += 99; // still within ttl of the answer (answer at t=50)
  assert.equal(await l.get(PK), null);
  assert.equal(calls, 1, "none is cached");
  t += 2;
  await l.get(PK);
  assert.equal(calls, 2, "expired: asked again");
});

test("errors (rejected or thrown) become null and are cached too", async () => {
  let calls = 0;
  const rejecting = createVisoLookup(async () => { calls++; throw new Error("Freenet request timeout"); });
  assert.equal(await rejecting.get(PK), null);
  assert.equal(await rejecting.get(PK), null);
  assert.equal(calls, 1);
  const throwing = createVisoLookup(() => { throw new Error("sync boom"); });
  assert.equal(await throwing.get(PK), null);
});
