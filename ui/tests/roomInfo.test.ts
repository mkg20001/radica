import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { foldRoom } from "../../shared/roomFold.js";

const C = "c".repeat(64); // creator
const M = "d".repeat(64); // moderator
const U = "e".repeat(64); // plain member
const X = "f".repeat(64); // non-member
const R = "privroom_x";

let ts = 0;
const E = (author: string, body: unknown) => ({ id: String(++ts), ts, author, body: JSON.stringify(body) });
const desc = (extra: Record<string, unknown> = {}) =>
  E(C, {
    type: "private_room",
    room: { id: R, creator: C, members: [C, M, U], moderators: [M], encrypted_keys: { [C]: "e2e:c", [M]: "e2e:m", [U]: "e2e:u" }, ...extra },
  });
const info = (a: string, enc: unknown, extra: Record<string, unknown> = {}) =>
  E(a, { type: "room_info", roomId: R, id: `rinfo_${ts + 1}`, description_encrypted: enc, ...extra });
const kick = (target: string, extra: Record<string, unknown> = {}) =>
  E(C, { type: "room_kick", roomId: R, target, encrypted_keys: { [C]: "n", [M]: "n" }, ...extra });

describe("room_info fold (group description)", () => {
  it("no room_info: no description property", () => {
    assert.ok(!("description" in foldRoom([desc()], R)!));
  });

  it("creator and moderator can set it; id and author recorded", () => {
    for (const by of [C, M]) {
      const d = desc();
      const e = info(by, "sym:abc");
      assert.deepEqual(foldRoom([d, e], R)!.description, { enc: "sym:abc", by, id: JSON.parse(e.body).id });
    }
  });

  it("falls back to the entry id when body id is missing", () => {
    const d = desc();
    const e = info(C, "sym:abc", { id: undefined });
    assert.equal(foldRoom([d, e], R)!.description!.id, e.id);
  });

  it("plain member, non-member, other room ignored", () => {
    for (const mk of [() => info(U, "sym:u"), () => info(X, "sym:x"), () => info(C, "sym:o", { roomId: "privroom_other" })]) {
      const d = desc();
      assert.ok(!("description" in foldRoom([d, mk()], R)!));
    }
    // and they cannot clear an existing one
    assert.equal(foldRoom([desc(), info(C, "sym:a"), info(U, "")], R)!.description!.enc, "sym:a");
  });

  it("last valid wins, empty string clears", () => {
    assert.equal(foldRoom([desc(), info(C, "sym:a"), info(M, "sym:b")], R)!.description!.enc, "sym:b");
    assert.ok(!("description" in foldRoom([desc(), info(C, "sym:a"), info(M, "")], R)!));
    assert.equal(foldRoom([desc(), info(C, "sym:a"), info(M, ""), info(C, "sym:c")], R)!.description!.enc, "sym:c");
  });

  it("over 4096 chars, non-sym:, non-string ignored (previous kept)", () => {
    const big = "sym:" + "a".repeat(4093);
    assert.equal(big.length, 4097);
    assert.equal(foldRoom([desc(), info(C, "sym:" + "a".repeat(4092))], R)!.description!.enc.length, 4096);
    for (const bad of [big, "plain text", "e2e:x", 42, null, undefined]) {
      assert.equal(foldRoom([desc(), info(C, "sym:a"), info(C, bad)], R)!.description!.enc, "sym:a");
    }
  });

  it("republished descriptor neither sets nor clears it", () => {
    assert.ok(!("description" in foldRoom([desc({ description: { enc: "sym:evil", by: C, id: "z" } })], R)!));
    const r = foldRoom([desc(), info(M, "sym:a"), desc({ description: { enc: "sym:evil", by: C, id: "z" } })], R)!;
    assert.equal(r.description!.enc, "sym:a");
    assert.equal(r.description!.by, M);
  });

  it("valid kick with description_encrypted replaces enc, keeps id, author is kicker", () => {
    const d = desc();
    const set = info(M, "sym:old");
    const id = JSON.parse(set.body).id;
    const r = foldRoom([d, set, kick(U, { description_encrypted: "sym:new", description_id: "ignored" })], R)!;
    assert.deepEqual(r.description, { enc: "sym:new", by: C, id });
    assert.ok(!r.members.includes(U));
  });

  it("kick without description_encrypted (old client) drops it", () => {
    assert.ok(!("description" in foldRoom([desc(), info(C, "sym:a"), kick(U)], R)!));
    assert.ok(!("description" in foldRoom([desc(), info(C, "sym:a"), kick(U, { description_encrypted: "bad" })], R)!));
  });

  it("invalid kick (plain member) does not touch it", () => {
    const k = E(U, { type: "room_kick", roomId: R, target: M, encrypted_keys: {}, description_encrypted: "sym:u" });
    assert.equal(foldRoom([desc(), info(C, "sym:a"), k], R)!.description!.enc, "sym:a");
  });
});
