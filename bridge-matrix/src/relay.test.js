import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as R from "./relay.js";

const C = "c".repeat(64); // creator
const M = "d".repeat(64); // moderator
const U = "e".repeat(64); // member
const X = "f".repeat(64); // non-member
const ME = "b".repeat(64); // this bridge
const B2 = "a".repeat(64); // another bridge
const RID = "privroom_r";
const NOW = 1_000_000_000;

const room = { id: RID, creator: C, moderators: [M], members: [C, M, U, ME, B2], bridges: { [ME]: C, [B2]: C } };
let n = 0;
const chat = (sender, id, ts, extra = {}) => ({ id: `e${++n}`, author: sender, ts, body: JSON.stringify({ type: "chat", message: { id, room_id: RID, sender, text: "sym:x", timestamp: ts, ...extra } }) });
const del = (author, messageId, ts) => ({ id: `e${++n}`, author, ts, body: JSON.stringify({ type: "chat_delete", roomId: RID, messageId }) });
const rs0 = () => ({ floor: NOW - 100, cursor: NOW - 100, seen: [], mx2rad: {}, announced: true, keyProof: "" });

describe("normalizeState / roomState", () => {
  it("normalizes garbage and keeps valid fields", () => {
    assert.deepEqual(R.normalizeState(null), { since: null, rooms: {}, queue: [] });
    assert.deepEqual(R.normalizeState("x"), { since: null, rooms: {}, queue: [] });
    const s = R.normalizeState({
      since: "s1",
      rooms: { a: { floor: 5, seen: ["x", 3], mx2rad: { $e: "m" }, announced: true, keyProof: "p" }, bad: { floor: "no" }, nul: null },
      queue: [{ room: "a", eventId: "$1", text: "t" }, { room: "a", eventId: "$2", del: "m" }, { room: "a", eventId: "$3" }, null, { room: 1, eventId: "$4", text: "t" }],
    });
    assert.equal(s.since, "s1");
    assert.deepEqual(Object.keys(s.rooms), ["a"]);
    assert.deepEqual(s.rooms.a, { floor: 5, cursor: 5, seen: ["x"], mx2rad: { $e: "m" }, announced: true, keyProof: "p" });
    assert.equal(s.queue.length, 2);
  });
  it("caps seen to SEEN_MAX", () => {
    const seen = Array.from({ length: R.SEEN_MAX + 10 }, (_, i) => `m${i}`);
    assert.equal(R.normalizeState({ rooms: { a: { floor: 1, seen } } }).rooms.a.seen.length, R.SEEN_MAX);
  });
  it("roomState creates floor = cursor = now once", () => {
    const s = R.normalizeState(null);
    const rs = R.roomState(s, RID, NOW);
    assert.equal(rs.floor, NOW);
    assert.equal(rs.cursor, NOW);
    assert.equal(R.roomState(s, RID, NOW + 999), rs);
    assert.equal(rs.floor, NOW);
  });
});

describe("inactiveReason", () => {
  it("requires a native group with bridges[me]", () => {
    assert.match(R.inactiveReason(null, ME), /not found/);
    assert.match(R.inactiveReason({ ...room, river: {} }, ME), /native/);
    assert.match(R.inactiveReason({ ...room, is_channel: true }, ME), /native/);
    assert.match(R.inactiveReason({ ...room, members: [C] }, ME), /not a member/);
    assert.match(R.inactiveReason({ ...room, bridges: {} }, ME), /room_bridge/);
    assert.match(R.inactiveReason({ ...room, bridges: undefined }, ME), /room_bridge/);
    assert.equal(R.inactiveReason(room, ME), "");
  });
});

describe("selectOutbound", () => {
  it("sends member messages after the floor, oldest first; no backfill", () => {
    const entries = [chat(U, "late", NOW - 10), chat(C, "early", NOW - 20), chat(U, "old", NOW - 500)];
    const { send, skip } = R.selectOutbound(entries, room, rs0(), ME, NOW);
    assert.deepEqual(send.map((m) => m.id), ["early", "late"]);
    assert.deepEqual(skip, []);
    assert.equal(send[0].sender, C);
    assert.equal(send[0].text, "sym:x");
  });
  it("loop guard: own skipped; other bridges' messages tagged bridged, also case-insensitive", () => {
    const entries = [chat(ME, "mine", NOW - 10), chat(B2, "other", NOW - 9), chat(B2.toUpperCase(), "upper", NOW - 8), chat(U, "user", NOW - 7)];
    const { send, skip } = R.selectOutbound(entries, room, rs0(), ME, NOW);
    assert.deepEqual(send.map((m) => [m.id, m.bridged]), [["other", true], ["upper", true], ["user", undefined]]);
    assert.deepEqual(skip, ["mine"]);
  });
  it("another bridge keeps the member and delete guards", () => {
    const kicked = { ...room, members: [C, M, U, ME] };
    assert.deepEqual(R.selectOutbound([chat(B2, "k", NOW - 10)], kicked, rs0(), ME, NOW), { send: [], skip: ["k"] });
    assert.deepEqual(R.selectOutbound([chat(B2, "d", NOW - 10), del(B2, "d", NOW - 5)], room, rs0(), ME, NOW), { send: [], skip: ["d"] });
  });
  it("non-members skipped; forged sender (author mismatch) and wrong room ignored", () => {
    const forged = chat(U, "forged", NOW - 10);
    forged.author = X;
    const other = chat(U, "elsewhere", NOW - 10, { room_id: "privroom_other" });
    const { send, skip } = R.selectOutbound([chat(X, "stranger", NOW - 10), forged, other], room, rs0(), ME, NOW);
    assert.deepEqual(send, []);
    assert.deepEqual(skip, ["stranger"]);
  });
  it("deleted by sender or by a moderator skipped; a plain member cannot delete another's", () => {
    const entries = [chat(U, "bySelf", NOW - 10), chat(C, "byMod", NOW - 10), chat(C, "byOther", NOW - 10), del(U, "bySelf", NOW - 5), del(M, "byMod", NOW - 5), del(U, "byOther", NOW - 5)];
    const { send, skip } = R.selectOutbound(entries, room, rs0(), ME, NOW);
    assert.deepEqual(send.map((m) => m.id), ["byOther"]);
    assert.deepEqual(skip.sort(), ["byMod", "bySelf"]);
  });
  it("seen messages are not selected again", () => {
    const rs = rs0();
    rs.seen = ["a"];
    assert.deepEqual(R.selectOutbound([chat(U, "a", NOW - 10)], room, rs, ME, NOW).send, []);
  });
  it("future timestamps are clamped to now so the cursor cannot jump ahead", () => {
    const { send } = R.selectOutbound([chat(U, "future", NOW + 1e9)], room, rs0(), ME, NOW);
    assert.equal(send[0].ts, NOW);
    const rs = rs0();
    R.markSent(rs, send[0]);
    assert.equal(rs.cursor, NOW);
  });
  it("messages older than cursor - LATE_MS are dropped", () => {
    const rs = { ...rs0(), floor: 0, cursor: NOW };
    const { send } = R.selectOutbound([chat(U, "late", NOW - R.LATE_MS), chat(U, "ok", NOW - R.LATE_MS + 1)], room, rs, ME, NOW);
    assert.deepEqual(send.map((m) => m.id), ["ok"]);
  });
  it("markSent moves cursor forward only; markSkipped leaves it", () => {
    const rs = rs0();
    R.markSent(rs, { id: "a", ts: NOW });
    R.markSent(rs, { id: "b", ts: NOW - 50 });
    assert.equal(rs.cursor, NOW);
    R.markSkipped(rs, "c");
    R.markSkipped(rs, "c");
    assert.deepEqual(rs.seen, ["a", "b", "c"]);
    assert.equal(rs.cursor, NOW);
  });
});

describe("crossRelay", () => {
  it("forwards the other network's line with name and network, both directions", () => {
    assert.deepEqual(R.crossRelay("[Telegram] alice: hi\nthere: x", "Matrix"), { name: "alice (Telegram)", text: "hi\nthere: x" });
    assert.deepEqual(R.crossRelay("[Matrix] bob: yo", "Telegram"), { name: "bob (Matrix)", text: "yo" });
  });
  it("null for the same network, announcement, plain text and echo markers", () => {
    assert.equal(R.crossRelay("[Matrix] bob: yo", "Matrix"), null);
    assert.equal(R.crossRelay("[Telegram] bob: yo", "Telegram"), null);
    assert.equal(R.crossRelay(R.ANNOUNCEMENT, "Telegram"), null);
    assert.equal(R.crossRelay("just chatter", "Matrix"), null);
    assert.equal(R.crossRelay("[Telegram] relaybot: alice (Matrix): hi", "Matrix"), null);
    assert.equal(R.crossRelay("[Matrix] relaybot: al (Telegram): hi", "Telegram"), null);
  });
  it("the longest name is cut so cleanName keeps the suffix", () => {
    // parseRelay caps names at 64 UTF-16 units, hence 32 astral characters.
    for (const long of ["n".repeat(64), "\u{1F331}".repeat(32), "n".repeat(52) + " tail"]) {
      const { name } = R.crossRelay(`[Telegram] ${long}: hi`, "Matrix");
      assert.ok(name.endsWith(" (Telegram)"));
      assert.ok(Array.from(name).length <= 64);
    }
  });
});

describe("planInbound / enqueue", () => {
  const BOT = "@bot:hs";
  const ev = (id, content, extra = {}) => ({ type: "m.room.message", event_id: id, sender: "@al:hs", origin_server_ts: NOW, content, ...extra });
  it("plans text events, drops pre-floor, already relayed and guarded ones", () => {
    const rs = { ...rs0(), mx2rad: { $done: "m0" } };
    const view = {
      names: { "@al:hs": "Al" },
      events: [
        ev("$a", { msgtype: "m.text", body: "hi" }),
        ev("$old", { msgtype: "m.text", body: "x" }, { origin_server_ts: NOW - 1000 }),
        ev("$done", { msgtype: "m.text", body: "x" }),
        ev("$own", { msgtype: "m.text", body: "x" }, { sender: BOT }),
        ev("$loop", { msgtype: "m.text", body: "x", "org.radica.bridge": {} }),
        ev("$n", { msgtype: "m.notice", body: "x" }),
        { type: "m.room.message", content: { msgtype: "m.text", body: "no id" } },
        { type: "m.room.redaction", event_id: "$r1", origin_server_ts: NOW, redacts: "$x" },
        { type: "m.room.redaction", event_id: "$r2", origin_server_ts: NOW, content: { redacts: "$y" } },
      ],
    };
    assert.deepEqual(R.planInbound(view, rs, BOT, RID), [
      { room: RID, eventId: "$a", text: "[Matrix] Al: hi" },
      { room: RID, redacts: "$x" },
      { room: RID, redacts: "$y" },
    ]);
    assert.deepEqual(R.planInbound(undefined, rs, BOT, RID), []);
  });
  it("enqueue: dedupe, redaction of queued drops it, of relayed queues del, else ignored", () => {
    const s = R.normalizeState({ rooms: { [RID]: { floor: 1, mx2rad: { $sent: "m1" } } } });
    R.enqueue(s, [{ room: RID, eventId: "$q", text: "a" }, { room: RID, eventId: "$q", text: "a" }]);
    assert.equal(s.queue.length, 1);
    R.enqueue(s, [{ room: RID, redacts: "$q" }]);
    assert.equal(s.queue.length, 0);
    R.enqueue(s, [{ room: RID, redacts: "$sent" }, { room: RID, redacts: "$sent" }, { room: RID, redacts: "$unknown" }]);
    assert.deepEqual(s.queue, [{ room: RID, eventId: "$sent", del: "m1" }]);
  });
  it("enqueue caps the queue at QUEUE_MAX dropping the oldest", () => {
    const s = R.normalizeState(null);
    const items = Array.from({ length: R.QUEUE_MAX + 3 }, (_, i) => ({ room: RID, eventId: `$${i}`, text: "t" }));
    // dedupe is O(n^2); keep the test fast by preloading most of the queue
    s.queue = items.slice(0, R.QUEUE_MAX);
    assert.equal(R.enqueue(s, items.slice(R.QUEUE_MAX)), 3);
    assert.equal(s.queue.length, R.QUEUE_MAX);
    assert.equal(s.queue[0].eventId, "$3");
  });
  it("remember caps mx2rad", () => {
    const rs = rs0();
    for (let i = 0; i < R.MAP_MAX + 5; i++) R.remember(rs, `$${i}`, `m${i}`);
    assert.equal(Object.keys(rs.mx2rad).length, R.MAP_MAX);
    assert.equal(rs.mx2rad.$0, undefined);
    assert.equal(rs.mx2rad[`$${R.MAP_MAX + 4}`], `m${R.MAP_MAX + 4}`);
  });
  it("leftRooms", () => {
    assert.deepEqual(R.leftRooms({ rooms: { leave: { "!a:hs": {} } } }), ["!a:hs"]);
    assert.deepEqual(R.leftRooms({}), []);
  });
});

describe("takeToken", () => {
  it("burst of perMin, then refills over time, per key", () => {
    const b = new Map();
    for (let i = 0; i < 3; i++) assert.equal(R.takeToken(b, "k", 3, NOW), true);
    assert.equal(R.takeToken(b, "k", 3, NOW), false);
    assert.equal(R.takeToken(b, "other", 3, NOW), true);
    assert.equal(R.takeToken(b, "k", 3, NOW + 19_000), false);
    assert.equal(R.takeToken(b, "k", 3, NOW + 20_000), true);
    assert.equal(R.takeToken(b, "k", 3, NOW + 10 * 60_000), true);
    assert.equal(b.get("k").tokens, 2, "refill capped at perMin");
  });
});
