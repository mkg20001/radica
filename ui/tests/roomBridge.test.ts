import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { foldRoom, roomJoinProofs } from "../../shared/roomFold.js";
import { bridgedView } from "../src/bridge.ts";

const C = "c".repeat(64); // creator
const M = "d".repeat(64); // moderator
const U = "e".repeat(64); // plain member
const B = "b".repeat(64); // bridge key
const K = "a".repeat(64); // creator enc pub
const R = "privroom_x";

let ts = 0;
const E = (author: string, body: unknown) => ({ id: String(++ts), ts, author, body: JSON.stringify(body) });
const desc = (extra: Record<string, unknown> = {}, members = [C, M, U]) =>
  E(C, {
    type: "private_room",
    room: {
      id: R,
      creator: C,
      members,
      moderators: [M],
      encrypted_keys: { [C]: "e2e:c", [M]: "e2e:m", [U]: "e2e:u" },
      creator_enc_pub: K,
      ...extra,
    },
  });
const br = (a: string, extra: Record<string, unknown> = {}) =>
  E(a, { type: "room_bridge", roomId: R, on: true, target: B, encrypted_key: "e2e:b", inviter_enc_pub: K, net: "matrix", ...extra });
const kick = (target: string, extra: Record<string, unknown> = {}) =>
  E(M, { type: "room_kick", roomId: R, target, encrypted_keys: { [C]: "n", [M]: "n", [B]: "nb" }, ...extra });

describe("room_bridge fold", () => {
  it("rooms without a bridge fold with no bridges property", () => {
    const r = foldRoom([desc()], R);
    assert.ok(!("bridges" in r!));
    assert.deepEqual(r!.members, [C, M, U]);
  });

  it("creator and moderator can add a bridge: member with key, never moderator", () => {
    for (const by of [C, M]) {
      const r = foldRoom([desc(), br(by)], R)!;
      assert.deepEqual(r.bridges, { [B]: K });
      assert.ok(r.members.includes(B));
      assert.ok(!r.moderators.includes(B));
      assert.equal(r.encrypted_keys[B], "e2e:b");
    }
  });

  it("falls back to author when inviter_enc_pub is missing or invalid", () => {
    assert.deepEqual(foldRoom([desc(), br(M, { inviter_enc_pub: "nope" })], R)!.bridges, { [B]: M });
  });

  it("normalizes uppercase target", () => {
    assert.deepEqual(foldRoom([desc(), br(C, { target: B.toUpperCase() })], R)!.bridges, { [B]: K });
  });

  it("rejects plain member, non-member, non-hex target, creator target, on !== true", () => {
    const bad = [
      br(U),
      br("f".repeat(64)),
      br(M, { target: "zz" }),
      br(C, { target: C }),
      br(C, { on: false }),
      br(C, { on: "true" }),
      br(C, { roomId: "other" }),
    ];
    for (const e of bad) {
      const r = foldRoom([desc(), e], R)!;
      assert.equal(r.bridges, undefined);
      assert.ok(!r.members.includes(B));
    }
  });

  it("kicked bridge: moderator cannot re-add, creator can", () => {
    assert.equal(foldRoom([desc(), br(M), kick(B), br(M)], R)!.bridges, undefined);
    assert.ok(!foldRoom([desc(), br(M), kick(B), br(M)], R)!.members.includes(B));
    assert.deepEqual(foldRoom([desc(), br(M), kick(B), br(C)], R)!.bridges, { [B]: K });
  });

  it("kicking the bridge removes it and the property", () => {
    const r = foldRoom([desc(), br(M), kick(B)], R)!;
    assert.ok(!("bridges" in r));
    assert.ok(!r.members.includes(B));
  });

  it("kicking someone else re-points bridge to keys_enc_pub, then creator_enc_pub", () => {
    let r = foldRoom([desc(), br(M), kick(U, { keys_enc_pub: M })], R)!;
    assert.deepEqual(r.bridges, { [B]: M });
    assert.equal(r.encrypted_keys[B], "nb");
    r = foldRoom([desc(), br(M, { inviter_enc_pub: U }), kick(U)], R)!;
    assert.deepEqual(r.bridges, { [B]: K });
  });

  it("room_leave by the bridge removes it", () => {
    const r = foldRoom([desc(), br(M), E(B, { type: "room_leave", roomId: R })], R)!;
    assert.ok(!("bridges" in r));
    assert.ok(!r.members.includes(B));
  });

  it("a later descriptor without bridges keeps the bridge", () => {
    const r = foldRoom([desc(), br(M), desc()], R)!;
    assert.deepEqual(r.bridges, { [B]: K });
    assert.ok(r.members.includes(B));
    assert.equal(r.encrypted_keys[B], "e2e:b");
  });

  it("a creator descriptor carrying bridges is accepted for hex member keys only", () => {
    const X = "9".repeat(64);
    const r = foldRoom([desc({ bridges: { [B]: K, [X]: K, [U]: "zz", nothex: K } }, [C, M, U, B])], R)!;
    assert.deepEqual(r.bridges, { [B]: K });
  });

  it("a descriptor omitting the bridge from members keeps it (like room_join)", () => {
    // Real flow (addBridgeToPrivateRoom): the creator's descriptor lists the bridge in members and bridges.
    const r = foldRoom([desc({ bridges: { [B]: K } }, [C, M, U, B]), br(C), desc({}, [C, M, U])], R)!;
    assert.ok(r.members.includes(B));
    assert.deepEqual(r.bridges, { [B]: K });
  });
});

describe("room_bridge existing member", () => {
  it("room_bridge targeting an existing member is ignored (no spoofing)", () => {
    for (const by of [C, M]) {
      const r = foldRoom([desc(), br(by, { target: U })], R)!;
      assert.ok(!("bridges" in r));
      assert.equal(r.encrypted_keys[U], "e2e:u");
    }
  });

  it("re-adding an existing bridge stays idempotent", () => {
    const r = foldRoom([desc(), br(C), br(M, { encrypted_key: "e2e:b2" })], R)!;
    assert.deepEqual(r.bridges, { [B]: K });
    assert.equal(r.encrypted_keys[B], "e2e:b2");
  });

  it("room_join member is not promoted by room_bridge in join proofs", () => {
    const log = [desc(), E(B, { type: "room_join", roomId: R, key_proof: "f".repeat(64) }), br(C)];
    assert.ok(!foldRoom(log, R)!.bridges);
    assert.ok(!roomJoinProofs(log, R).creatorListed.has(B));
  });
});

describe("room_bridge join proofs", () => {
  it("valid bridge target is creatorListed; invalid ones are not", () => {
    assert.ok(roomJoinProofs([desc(), br(M)], R).creatorListed.has(B));
    assert.ok(roomJoinProofs([desc(), br(C)], R).creatorListed.has(B));
    assert.ok(!roomJoinProofs([desc(), br(U)], R).creatorListed.has(B));
    assert.ok(!roomJoinProofs([desc(), br(C, { on: false })], R).creatorListed.has(B));
  });
});

describe("bridge log sequence (TASK-033)", () => {
  it("descriptor, room_bridge, bridge join, announcement, republish without bridges, kick: bridge kept, relay parsed", () => {
    const chat = (a: string, id: string) =>
      E(a, { type: "chat", message: { id, room_id: R, sender: a, text: "sym:x", timestamp: ts } });
    const log = [
      desc({ bridges: { [B]: K } }, [C, M, U, B]),
      br(C),
      E(B, { type: "room_join", roomId: R, encrypted_key: "e2e:b", key_proof: "f".repeat(64) }),
      chat(B, "announce"),
      chat(B, "relay1"),
      desc({}, [C, M, U]),
      kick(U),
    ];
    const r = foldRoom(log, R)!;
    assert.deepEqual(Object.keys(r.bridges ?? {}), [B]);
    assert.ok(r.members.includes(B));
    assert.ok(!r.members.includes(U));
    assert.deepEqual(bridgedView({ sender: B, text: "[Matrix] scobru: Hello" }, r), { net: "matrix", name: "scobru", text: "Hello" });
    assert.equal(bridgedView({ sender: M, text: "[Matrix] scobru: Hello" }, r), null);
  });
});
