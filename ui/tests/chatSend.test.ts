import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_COOLDOWN_MS,
  KEYS_FRESH_TTL_MS,
  shouldBlockRapidSend,
  shouldRefreshKeys,
} from "../src/chatSend.ts";

describe("shouldRefreshKeys", () => {
  it("returns true when keys have never been checked", () => {
    assert.equal(shouldRefreshKeys(undefined, 10_000), true);
  });

  it("returns false within the default TTL window", () => {
    const t0 = 100_000;
    assert.equal(shouldRefreshKeys(t0, t0 + 1), false);
    assert.equal(shouldRefreshKeys(t0, t0 + KEYS_FRESH_TTL_MS - 1), false);
  });

  it("returns true at and past the TTL boundary", () => {
    const t0 = 100_000;
    assert.equal(shouldRefreshKeys(t0, t0 + KEYS_FRESH_TTL_MS), true);
    assert.equal(shouldRefreshKeys(t0, t0 + KEYS_FRESH_TTL_MS + 5_000), true);
  });

  it("respects a custom TTL", () => {
    assert.equal(shouldRefreshKeys(1_000, 1_499, 500), false);
    assert.equal(shouldRefreshKeys(1_000, 1_500, 500), true);
  });
});

describe("shouldBlockRapidSend", () => {
  it("never blocks when there is no previous send", () => {
    assert.equal(shouldBlockRapidSend(null, { time: 5_000, text: "hi" }), false);
  });

  it("blocks duplicate identical text inside the cooldown window", () => {
    const prev = { time: 10_000, text: "hello" };
    assert.equal(shouldBlockRapidSend(prev, { time: 10_000 + CHAT_COOLDOWN_MS - 1, text: "hello" }), true);
  });

  it("allows distinct messages back-to-back inside the cooldown window", () => {
    const prev = { time: 10_000, text: "first" };
    assert.equal(shouldBlockRapidSend(prev, { time: 10_010, text: "second" }), false);
  });

  it("allows identical text at or after the cooldown boundary", () => {
    const prev = { time: 10_000, text: "hello" };
    assert.equal(shouldBlockRapidSend(prev, { time: 10_000 + CHAT_COOLDOWN_MS, text: "hello" }), false);
    assert.equal(shouldBlockRapidSend(prev, { time: 10_000 + CHAT_COOLDOWN_MS + 100, text: "hello" }), false);
  });
});
