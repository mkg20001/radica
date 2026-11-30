import test from "node:test";
import assert from "node:assert/strict";
import { isRoomMessageHidden } from "../src/bridge.ts";
import {
  dedupeNotifications,
  filterRoomMessagesForNotifs,
  isLegacyRoomMessageNotif,
  mergeReadMarks,
  roomChatNotifText,
  shouldStoreNotification,
  splitNotifs,
} from "../src/notifTrust.ts";
import type { ChatMessage, NotificationItem } from "../src/types.ts";

function makeNotif(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: "n_1",
    type: "chat",
    from: "alice",
    text: "hi",
    timestamp: 100_000,
    read: false,
    ...overrides,
  };
}

function makeRoomMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    room_id: "privroom_1",
    sender: "bob",
    text: "hello",
    timestamp: 2000,
    sig: "sig",
    ...overrides,
  };
}

test("notifications: those from people I trust stay, the rest go under Others, order kept", () => {
  const list = [{ from: "friend", id: 1 }, { from: "stranger", id: 2 }, { from: "friend", id: 3 }, { from: "bot", id: 4 }];
  const { main, others } = splitNotifs(list, (n) => n.from === "friend");
  assert.deepEqual(main.map((n) => n.id), [1, 3]);
  assert.deepEqual(others.map((n) => n.id), [2, 4]);
});

test("roomChatNotifText returns distinct copy for broadcast channels vs private rooms", () => {
  assert.equal(roomChatNotifText(true), "posted an update in a Broadcast Channel");
  assert.equal(roomChatNotifText(false), "sent a message in an encrypted Private Room");
  assert.equal(roomChatNotifText(undefined), "sent a message in an encrypted Private Room");
});

test("isLegacyRoomMessageNotif matches legacy room/channel chat notifs but ignores invites, prmsg_, DMs, and posts", () => {
  assert.equal(
    isLegacyRoomMessageNotif({
      id: "n_bob:1",
      type: "chat",
      text: "sent a message in an encrypted Private Room",
      linkRoomId: "privroom_1",
    }),
    true,
  );
  assert.equal(
    isLegacyRoomMessageNotif({
      id: "n_bob:2",
      type: "chat",
      text: "posted an update in a Broadcast Channel",
      linkRoomId: "privroom_2",
    }),
    true,
  );
  // Invite notifications are preserved
  assert.equal(
    isLegacyRoomMessageNotif({
      id: "n_bob:3",
      type: "chat",
      text: "invited you to an encrypted Private Room",
      linkRoomId: "privroom_1",
    }),
    false,
  );
  // Authoritative prmsg_ notifications from room/<id> are preserved
  assert.equal(
    isLegacyRoomMessageNotif({
      id: "prmsg_m1",
      type: "chat",
      text: "sent a message in an encrypted Private Room",
      linkRoomId: "privroom_1",
    }),
    false,
  );
  // DMs (no linkRoomId) and post notifications are not legacy room chat notifs
  assert.equal(
    isLegacyRoomMessageNotif({
      id: "n_bob:4",
      type: "chat",
      text: "sent a message in an encrypted Private Room",
    }),
    false,
  );
  assert.equal(
    isLegacyRoomMessageNotif({
      id: "n_bob:5",
      type: "comment",
      text: "sent a message in an encrypted Private Room",
      linkRoomId: "privroom_1",
    }),
    false,
  );
});

test("mergeReadMarks takes Math.max per room even when later sources are older and ignores invalid values", () => {
  const merged = mergeReadMarks(
    null,
    { room_a: 5000, room_b: 1000, room_zero: 0, room_neg: -10, room_nan: Number.NaN, room_inf: Number.POSITIVE_INFINITY },
    undefined,
    { room_a: 2000, room_b: 9000, room_c: 3000, "": 9999 },
  );
  assert.deepEqual(merged, { room_a: 5000, room_b: 9000, room_c: 3000 });
});

test("shouldStoreNotification blocks duplicate IDs, legacy room notifs, PoW-delayed same comments, and allows distinct comments within 5s", () => {
  const existing: NotificationItem[] = [
    makeNotif({
      id: "c_1",
      type: "comment",
      from: "bob",
      linkPostId: "post_1",
      linkCommentId: "cm_1",
      timestamp: 100_000,
    }),
    makeNotif({
      id: "c_legacy",
      type: "comment",
      from: "carol",
      linkPostId: "post_2",
      timestamp: 100_000,
    }),
  ];

  // Duplicate ID rejected
  assert.equal(shouldStoreNotification(existing, makeNotif({ id: "c_1", timestamp: 250_000 })), false);

  // Legacy room message notification rejected
  assert.equal(
    shouldStoreNotification(
      existing,
      makeNotif({
        id: "n_bob:1",
        type: "chat",
        linkRoomId: "privroom_1",
        text: "sent a message in an encrypted Private Room",
      }),
    ),
    false,
  );

  // Same linkCommentId rejected even well beyond 5s PoW delay (e.g. +20s)
  assert.equal(
    shouldStoreNotification(
      existing,
      makeNotif({
        id: "n_bob:99",
        type: "comment",
        from: "bob",
        linkPostId: "post_1",
        linkCommentId: "cm_1",
        timestamp: 120_000,
      }),
    ),
    false,
  );

  // Two distinct comments from the same author on the same post within 5s ARE both stored
  assert.equal(
    shouldStoreNotification(
      existing,
      makeNotif({
        id: "n_bob:100",
        type: "comment",
        from: "bob",
        linkPostId: "post_1",
        linkCommentId: "cm_2",
        timestamp: 101_000,
      }),
    ),
    true,
  );

  // When linkCommentId is absent on one side, 5s window still deduplicates rapid duplicates
  assert.equal(
    shouldStoreNotification(
      existing,
      makeNotif({
        id: "n_carol:1",
        type: "comment",
        from: "carol",
        linkPostId: "post_2",
        timestamp: 103_000,
      }),
    ),
    false,
  );
  // Invite notifications are allowed
  assert.equal(
    shouldStoreNotification(
      existing,
      makeNotif({
        id: "n_bob:invite",
        type: "chat",
        linkRoomId: "privroom_1",
        text: "invited you to an encrypted Private Room",
      }),
    ),
    true,
  );
});

test("dedupeNotifications collapses n_ + prmsg_ pairs 1-to-1, preserves read: true, and keeps unpaired entries", () => {
  const list: NotificationItem[] = [
    // Pair 1: legacy was read, prmsg was unread -> merged prmsg stays read: true
    makeNotif({
      id: "n_bob:1",
      type: "chat",
      from: "bob",
      linkRoomId: "privroom_1",
      text: "sent a message in an encrypted Private Room",
      timestamp: 100_000,
      read: true,
    }),
    makeNotif({
      id: "prmsg_m1",
      type: "chat",
      from: "bob",
      linkRoomId: "privroom_1",
      text: "sent a message in an encrypted Private Room",
      timestamp: 100_500,
      read: false,
    }),
    // Second distinct prmsg in the same room/window with no second legacy item -> preserved
    makeNotif({
      id: "prmsg_m2",
      type: "chat",
      from: "bob",
      linkRoomId: "privroom_1",
      text: "sent a message in an encrypted Private Room",
      timestamp: 102_000,
      read: false,
    }),
    // Standalone legacy item with no matching prmsg_ counterpart -> preserved
    makeNotif({
      id: "n_carol:1",
      type: "chat",
      from: "carol",
      linkRoomId: "privroom_2",
      text: "posted an update in a Broadcast Channel",
      timestamp: 110_000,
      read: false,
    }),
    // Duplicate comment IDs -> collapsed with read OR'd
    makeNotif({
      id: "n_dan:1",
      type: "comment",
      from: "dan",
      linkPostId: "post_9",
      timestamp: 120_000,
      read: false,
    }),
    makeNotif({
      id: "n_dan:1",
      type: "comment",
      from: "dan",
      linkPostId: "post_9",
      linkCommentId: "cm_9",
      timestamp: 120_000,
      read: true,
    }),
  ];

  const deduped = dedupeNotifications(list);
  assert.deepEqual(
    deduped.map((n) => n.id),
    ["prmsg_m1", "prmsg_m2", "n_carol:1", "n_dan:1"],
  );
  assert.equal(deduped.find((n) => n.id === "prmsg_m1")?.read, true);
  assert.equal(deduped.find((n) => n.id === "prmsg_m2")?.read, false);
  assert.equal(deduped.find((n) => n.id === "n_dan:1")?.read, true);
  assert.equal(deduped.find((n) => n.id === "n_dan:1")?.linkCommentId, "cm_9");
});

test("filterRoomMessagesForNotifs excludes own/empty sender, <= lastSeen, join events, and Layer-2 hidden/reported/held items", () => {
  const me = "alice";
  const hiddenAuthors = new Set(["blocked_user"]);
  const reportedTargets = new Set(["bob:m_reported"]);
  const held = new Set(["bob:m_held"]);
  const policy = {
    isAuthorHidden: (pk: string) => hiddenAuthors.has(pk),
    isTargetReported: (target: string) => reportedTargets.has(target),
  };

  const messages: ChatMessage[] = [
    makeRoomMsg({ id: "m_own", sender: me, timestamp: 5000 }),
    makeRoomMsg({ id: "m_empty", sender: "", timestamp: 5000 }),
    makeRoomMsg({ id: "m_old", sender: "bob", timestamp: 1000 }),
    makeRoomMsg({ id: "m_eq", sender: "bob", timestamp: 2000 }),
    makeRoomMsg({ id: "join_bob_5000", sender: "bob", text: "", timestamp: 5000, system_event: "join" }),
    makeRoomMsg({ id: "m_hidden", sender: "blocked_user", timestamp: 5000 }),
    makeRoomMsg({ id: "m_reported", sender: "bob", timestamp: 5000 }),
    makeRoomMsg({ id: "m_held", sender: "bob", timestamp: 5000 }),
    makeRoomMsg({ id: "m_ok", sender: "bob", timestamp: 5001 }),
  ];

  const visible = filterRoomMessagesForNotifs(messages, {
    me,
    lastSeen: 2000,
    room: { bridges: {} },
    policy,
    held,
  });

  assert.deepEqual(
    visible.map((m) => m.id),
    ["m_ok"],
  );

  // Author still sees their own message in isRoomMessageHidden even if reported/AI-held
  assert.equal(
    isRoomMessageHidden(makeRoomMsg({ id: "m_self_rep", sender: me }), { bridges: {} }, {
      policy: { isAuthorHidden: () => true, isTargetReported: () => true },
      held: new Set([`${me}:m_self_rep`]),
      me,
    }),
    false,
  );
});
