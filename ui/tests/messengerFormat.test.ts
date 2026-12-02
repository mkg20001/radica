import test from "node:test";
import assert from "node:assert/strict";
import { formatDateSeparator, formatInboxTime, isRoomBridged, isRoomGardenerActive, makeMonogram, senderColor } from "../src/messengerFormat.ts";

test("messengerFormat: makeMonogram strips r/ prefix and falls back to RM", () => {
  assert.equal(makeMonogram("r/foo bar"), "FB");
  assert.equal(makeMonogram(""), "RM");
  assert.equal(makeMonogram("alice"), "AL");
});

test("messengerFormat: senderColor is deterministic", () => {
  assert.equal(senderColor("alice"), senderColor("alice"));
  assert.match(senderColor("bob"), /^#[0-9a-f]{6}$/);
});

test("messengerFormat: time labels and room flags handle empty input", () => {
  assert.equal(formatInboxTime(0), "");
  assert.equal(formatDateSeparator(Date.now()), "Today");
  assert.equal(isRoomBridged(null), false);
  assert.equal(isRoomGardenerActive(null), false);
});
