// Run with: npm test
// TASK-093 test-7: what a failed GET's error says (src/getErrors.ts): missing, which contract it names, and whether it
// was another request's error (freenet-stdlib 0.4.0 rejects every pending request with an unmatched Error reply).
import test from "node:test";
import assert from "node:assert/strict";
import { MISSING_RE, crossRejected, isMissing, namedContract } from "../src/getErrors.ts";

const A = "ADv4uJ1oQWhp7dYdW8wQ8QsYs5f3V9mQAHxSXcXKZrNm"; // 44 base58 chars
const B = "6uDH2G8LkJ7yqRrVtWZ1nE4pYb3HxF9QeTgMcSdKaPLh";

test("isMissing: NotFound and the node's 'missing contract' Error, nothing else", () => {
  for (const e of [new Error("Contract not found"), new Error(`client error: missing contract: ${A}`), "MISSING CONTRACT", { cause: "not found" }])
    assert.equal(isMissing(e), true, String(e));
  for (const e of [new Error("Freenet request timeout"), new Error("Request timeout"), new Error("socket closed"), new Error("Freenet request rejected by another contract's error"), null, undefined])
    assert.equal(isMissing(e), false, String(e));
  assert.ok(MISSING_RE.test("not found") && MISSING_RE.test("missing contract"));
});

test("namedContract: the first standalone base58 key, or null", () => {
  assert.equal(namedContract(new Error(`client error: missing contract: ${A}`)), A);
  assert.equal(namedContract(`${B} then ${A}`), B);
  assert.equal(namedContract(new Error("Contract not found")), null);
  assert.equal(namedContract("short 1234567890abc"), null);
  // part of a longer base58 run is not a key; a non-base58 neighbour ("0", ":", "/") ends the run
  assert.equal(namedContract("x".repeat(10) + A), null);
  assert.equal(namedContract(`${A}0`), A);
  assert.equal(namedContract(`/v1/contract/web/${A}/`), A);
});

test("crossRejected: names a contract, and not this one", () => {
  const e = new Error(`client error: missing contract: ${A}`);
  assert.equal(crossRejected(e, B), true, "another contract's error");
  assert.equal(crossRejected(e, A), false, "its own error");
  assert.equal(crossRejected(new Error(`${A} and ${B}`), B), false, "names this one too");
  assert.equal(crossRejected(new Error("Contract not found"), A), false, "names none: its own answer");
  assert.equal(crossRejected(new Error("Freenet request timeout"), A), false);
});
