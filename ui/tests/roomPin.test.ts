// TASK-033: room_pin is the only source of a group pin; unpin sticks.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { foldRoom } from "../../shared/roomFold.js";
import { PrivateRoomManager } from "../src/privateRooms.ts";
import type { PrivateRoom, UserIdentity } from "../src/types.ts";

const C = "c".repeat(64); // creator
const M = "d".repeat(64); // moderator
const U = "e".repeat(64); // plain member
const X = "f".repeat(64); // non-member
const R = "privroom_p";

let ts = 0;
const E = (author: string, body: unknown) => ({ id: String(++ts), ts, author, body: JSON.stringify(body) });
const desc = (extra: Record<string, unknown> = {}) =>
  E(C, {
    type: "private_room",
    room: { id: R, creator: C, members: [C, M, U], moderators: [M], encrypted_keys: { [C]: "e2e:c", [M]: "e2e:m", [U]: "e2e:u" }, ...extra },
  });
const pin = (a: string, messageId: unknown, extra: Record<string, unknown> = {}) => E(a, { type: "room_pin", roomId: R, messageId, ...extra });

describe("room_pin fold", () => {
  it("creator and moderator pin; empty or blank id clears", () => {
    for (const by of [C, M]) assert.equal(foldRoom([desc(), pin(by, " m1 ")], R)!.pinned_message_id, "m1");
    for (const clear of ["", "   "]) assert.ok(!("pinned_message_id" in foldRoom([desc(), pin(C, "m1"), pin(M, clear)], R)!));
    assert.equal(foldRoom([desc(), pin(C, "m1"), pin(C, ""), pin(M, "m2")], R)!.pinned_message_id, "m2");
  });

  it("a later creator descriptor carrying the old pin does not re-pin", () => {
    assert.ok(!("pinned_message_id" in foldRoom([desc(), pin(C, "m1"), pin(C, ""), desc({ pinned_message_id: "m1" })], R)!));
    // nor replaces a live pin
    assert.equal(foldRoom([desc(), pin(C, "m2"), desc({ pinned_message_id: "m1" })], R)!.pinned_message_id, "m2");
  });

  it("a descriptor alone never pins", () => {
    assert.ok(!("pinned_message_id" in foldRoom([desc({ pinned_message_id: "m1" })], R)!));
  });

  it("plain member, stranger and other-room pins are ignored (and cannot clear)", () => {
    for (const e of [pin(U, "u"), pin(X, "x"), pin(C, "o", { roomId: "privroom_other" })]) {
      assert.ok(!("pinned_message_id" in foldRoom([desc(), e], R)!));
    }
    assert.equal(foldRoom([desc(), pin(C, "m1"), pin(U, ""), pin(X, "")], R)!.pinned_message_id, "m1");
  });

  it("non-string messageId is treated as a clear by a moderator", () => {
    assert.ok(!("pinned_message_id" in foldRoom([desc(), pin(C, "m1"), pin(M, 42)], R)!));
  });
});

function harness(meKey: string) {
  const store = new Map<string, string>();
  const logs: unknown[] = [];
  const broadcasts: unknown[] = [];
  const mgr = new PrivateRoomManager({
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    flushStorage: () => {},
    logEntries: () => [],
    logAppend: async (name, body) => void logs.push({ name, body }),
    refreshLog: async () => {},
    logOfRoom: (id) => `room/${id}`,
    nodeGet: async () => null,
    nodePut: async () => {},
    readKeysReady: async () => {},
    encPubOf: async (pk) => pk,
    isConnected: () => true,
    me: () => meKey,
    visibleChat: () => [],
    computeLogJoins: () => [],
    plain: async (_k, fn) => fn(),
    broadcast: (d) => broadcasts.push(d),
    addNotification: () => {},
    notifyListeners: () => {},
    peerDisplayName: () => "User",
    onPeerName: () => {},
    now: () => 5000,
  });
  return { mgr, store, logs, broadcasts };
}
const id = (pubkey: string) => ({ pubkey }) as UserIdentity;
const room = (extra: Partial<PrivateRoom> = {}): PrivateRoom =>
  ({ id: R, creator: C, name_encrypted: "n", members: [C, M, U], moderators: [M], encrypted_keys: {}, created_at: 1, sig: "", ...extra }) as PrivateRoom;

describe("PrivateRoomManager pin", () => {
  it("pin -> unpin gives null, logs room_pin, no private_room broadcast", async () => {
    const h = harness(C);
    h.mgr.mergeFoldedRoom(R, room());
    await h.mgr.setRoomPinnedMessage(id(C), R, "m1");
    assert.equal(h.mgr.getRoomPinnedMessageId(R), "m1");
    await h.mgr.setRoomPinnedMessage(id(C), R, null);
    assert.equal(h.mgr.getRoomPinnedMessageId(R), null);
    assert.deepEqual(h.logs.at(-1), { name: `room/${R}`, body: { type: "room_pin", roomId: R, messageId: "" } });
    assert.equal(h.broadcasts.length, 0);
  });

  it("plain member cannot pin or unpin", async () => {
    const h = harness(U);
    h.mgr.mergeFoldedRoom(R, room({ pinned_message_id: "m1" }));
    await assert.rejects(h.mgr.setRoomPinnedMessage(id(U), R, null), /creator or administrators/);
    assert.equal(h.mgr.getRoomPinnedMessageId(R), "m1");
  });

  it("mergeFoldedRoom with no pin clears a stale local pin", () => {
    const h = harness(C);
    h.mgr.mergeFoldedRoom(R, room({ pinned_message_id: "m1" }));
    h.mgr.mergeFoldedRoom(R, room());
    assert.equal(h.mgr.getRoomPinnedMessageId(R), null);
  });

  it("mergeRemotePrivateRooms never restores or sets a pin (existing or new room)", async () => {
    const h = harness(C);
    h.mgr.mergeFoldedRoom(R, room({ pinned_message_id: "m1" }));
    await h.mgr.setRoomPinnedMessage(id(C), R, null);
    h.mgr.mergeRemotePrivateRooms([room({ pinned_message_id: "m1" })]);
    assert.equal(h.mgr.getRoomPinnedMessageId(R), null);
    // a live pin is not overwritten by a stale copy either
    await h.mgr.setRoomPinnedMessage(id(C), R, "m2");
    h.mgr.mergeRemotePrivateRooms([room({ pinned_message_id: "m1" })]);
    assert.equal(h.mgr.getRoomPinnedMessageId(R), "m2");
    // a new room enters without a pin
    const other = "privroom_new";
    h.mgr.mergeRemotePrivateRooms([room({ id: other, pinned_message_id: "m9" })]);
    assert.equal(h.mgr.getRoomPinnedMessageId(other), null);
  });

  it("freenet_pin_<privroom> is ignored; non-privroom rooms still use it", async () => {
    const h = harness(C);
    h.mgr.mergeFoldedRoom(R, room());
    h.store.set(`freenet_pin_${R}`, "legacy");
    assert.equal(h.mgr.getRoomPinnedMessageId(R), null);
    h.store.set("freenet_pin_unknown_privroom", "x");
    assert.equal(h.mgr.getRoomPinnedMessageId("privroom_missing"), null);
    await h.mgr.setRoomPinnedMessage(id(C), "public_room", "p1");
    assert.equal(h.mgr.getRoomPinnedMessageId("public_room"), "p1");
  });

  it("full cycle: fold after unpin + stale descriptor stays unpinned in the manager", () => {
    const h = harness(C);
    h.mgr.mergeFoldedRoom(R, room({ pinned_message_id: "m1" }));
    const folded = foldRoom([desc(), pin(C, "m1"), pin(C, ""), desc({ pinned_message_id: "m1" })], R)!;
    h.mgr.mergeFoldedRoom(R, folded as PrivateRoom);
    assert.equal(h.mgr.getRoomPinnedMessageId(R), null);
  });
});
