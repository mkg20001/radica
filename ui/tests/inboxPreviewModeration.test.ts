import test from "node:test";
import assert from "node:assert/strict";
import { cachedPreviewUsable, lastVisibleMessage, roomMetaOf, type PreviewItem, type RoomMeta } from "../src/messengerLogic.ts";
import { isRoomMessageHidden } from "../src/bridge.ts";

const ME = "me_pk";
const hiddenAuthors = new Set(["troll"]);
const reported = new Set(["alice:m_rep"]);
const held = new Set(["bob:m_held"]);
const policy = {
  isAuthorHidden: (pk: string) => hiddenAuthors.has(pk),
  isTargetReported: (t: string) => reported.has(t),
};
// same predicate the inbox gets through deps.isRoomContentHidden
const hide = (sender: string, id: string) => isRoomMessageHidden({ sender, id }, null, { policy, held, me: ME });

const msg = (id: string, sender: string, timestamp: number) => ({ id, room_id: "r", sender, text: `${sender}:${id}`, timestamp });
const meta = (lastTs: number, lastSender: string, lastId: string): RoomMeta =>
  ({ lastTs, lastSender, lastId, rawText: "sym:x", count: 2, optimistic: false });
const preview = (sender: string, timestamp: number, id?: string): PreviewItem => ({ text: "t", sender, timestamp, ...(id ? { id } : {}) });

test("roomMetaOf: carries the last message id", () => {
  const raw = JSON.stringify([msg("m1", "alice", 100), msg("m2", "troll", 200)]);
  assert.equal(roomMetaOf(raw, 0).lastId, "m2");
  assert.equal(roomMetaOf(null, 0).lastId, "");
});

test("lastVisibleMessage: skips hidden author, reported and held targets", () => {
  const msgs = [msg("m1", "alice", 1), msg("m_held", "bob", 2), msg("m_rep", "alice", 3), msg("m4", "troll", 4)];
  assert.equal(lastVisibleMessage(msgs, (m) => hide(m.sender, m.id))?.id, "m1");
  assert.equal(lastVisibleMessage(msgs.slice(1), (m) => hide(m.sender, m.id)), undefined);
  assert.equal(lastVisibleMessage([], () => false), undefined);
});

test("lastVisibleMessage: reader's own message stays visible even if self-hidden/reported", () => {
  hiddenAuthors.add(ME);
  reported.add(`${ME}:m9`);
  try {
    const msgs = [msg("m1", "alice", 1), msg("m9", ME, 2), msg("m4", "troll", 3)];
    assert.equal(lastVisibleMessage(msgs, (m) => hide(m.sender, m.id))?.id, "m9");
  } finally {
    hiddenAuthors.delete(ME);
    reported.delete(`${ME}:m9`);
  }
});

test("cachedPreviewUsable: hidden, reported, held caches are rejected", () => {
  const m = meta(100, "alice", "m1");
  assert.equal(cachedPreviewUsable(undefined, m, hide), false);
  assert.equal(cachedPreviewUsable(preview("troll", 200, "m2"), m, hide), false);
  assert.equal(cachedPreviewUsable(preview("alice", 200, "m_rep"), m, hide), false);
  assert.equal(cachedPreviewUsable(preview("bob", 200, "m_held"), m, hide), false);
  // entry cached before ids existed: checked by author only
  assert.equal(cachedPreviewUsable(preview("troll", 200), m, hide), false);
  assert.equal(cachedPreviewUsable(preview("alice", 200), m, hide), true);
});

test("cachedPreviewUsable: own message and newer clean cache are kept", () => {
  assert.equal(cachedPreviewUsable(preview(ME, 200, "m5"), meta(100, "alice", "m1"), hide), true);
  assert.equal(cachedPreviewUsable(preview("alice", 100, "m1"), meta(100, "alice", "m1"), hide), true);
});

test("cachedPreviewUsable: older cache only while the stored last is hidden", () => {
  const cached = preview("alice", 100, "m1");
  const m = meta(200, "troll", "m2");
  assert.equal(cachedPreviewUsable(cached, m, hide), true);
  hiddenAuthors.delete("troll"); // unhide: the newer stored message is visible again, cache is stale
  try {
    assert.equal(cachedPreviewUsable(cached, m, hide), false);
  } finally {
    hiddenAuthors.add("troll");
  }
  // stored last without an id (legacy meta) cannot vouch for an older cache
  assert.equal(cachedPreviewUsable(cached, meta(200, "troll", ""), hide), false);
});
