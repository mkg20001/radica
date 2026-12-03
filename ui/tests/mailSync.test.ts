import test from "node:test";
import assert from "node:assert/strict";
import {
  sealMailRecord,
  openMailRecord,
  mergeMailSync,
  mailRecord,
  mailTombstone,
  mailSlot,
  SYNC_CAPS,
  MAX_RECORD_BYTES,
  type MailSyncRecord,
} from "../src/mailSync.ts";
import { deriveMailIdentity } from "../src/freenetMail.ts";
import { stateSlotFor, type LogEntry } from "../src/logfold.ts";
import type { MailMessage, MailContact } from "../src/mailClient.ts";

const me = "pk-me";
const seed = new Uint8Array(32).fill(7);
const id = deriveMailIdentity("alice", seed);
const otherDevice = deriveMailIdentity("alice", seed); // same key, another object (another device)
const stranger = deriveMailIdentity("eve", new Uint8Array(32).fill(9));

const msg = (folder: "sent" | "drafts", mid: string, timestamp: number, extra: Partial<MailMessage> = {}): MailMessage => ({
  id: mid,
  from: "alice",
  fromAddress: `alice@${id.inboxAddress}`,
  to: "bob@secret-recipient",
  subject: "Top secret subject",
  content: "hello body",
  timestamp,
  read: true,
  folder,
  ...extra,
});
const contact = (address: string, addedAt: number): MailContact => ({ name: "Bob", address, addedAt });
const entry = (body: unknown, author = me, ts = 1): LogEntry => ({ author, id: "x", ts, body: JSON.stringify(body), sig: "" });
const none = () => ({ messages: [] as MailMessage[], contacts: [] as MailContact[], deleted: new Set<string>() });

test("seal/open round trip: draft, contact and tombstone, opened by another device of the same mailbox", async () => {
  for (const rec of [
    mailRecord("drafts", msg("drafts", "draft_1", 10)),
    mailRecord("contacts", contact("Bob@Example.ID ", 5)),
    mailTombstone("inbox", "fmail_abc", 99),
  ]) {
    const body = await sealMailRecord(id, rec);
    assert.ok(body);
    assert.equal(body.type, "mail_item");
    const opened = await openMailRecord(otherDevice, entry(body), me);
    assert.deepEqual(JSON.parse(JSON.stringify(opened)), JSON.parse(JSON.stringify(rec)));
  }
  assert.equal(mailRecord("contacts", contact("Bob@Example.ID ", 5)).id, "bob@example.id");
});

test("another identity cannot open, and entries not authored by me are ignored", async () => {
  const body = await sealMailRecord(id, mailRecord("sent", msg("sent", "mail_1", 1)));
  assert.equal(await openMailRecord(stranger, entry(body), me), null);
  assert.equal(await openMailRecord(id, entry(body, "pk-other"), me), null); // valid ciphertext, wrong author
  assert.equal(await openMailRecord(id, entry(body), ""), null);
  const foreign = await sealMailRecord(stranger, mailRecord("sent", msg("sent", "mail_2", 1)));
  assert.equal(await openMailRecord(id, entry(foreign), me), null);
  // garbage bodies
  for (const b of [{}, { type: "mail_item", slot: "x", data: "plain" }, { type: "chat", slot: body!.slot, data: body!.data }]) {
    assert.equal(await openMailRecord(id, entry(b), me), null);
  }
  assert.equal(await openMailRecord(id, { ...entry(null), body: "not json" }, me), null);
});

test("a record moved into another slot is rejected", async () => {
  const a = await sealMailRecord(id, mailRecord("drafts", msg("drafts", "draft_a", 1)));
  const b = await sealMailRecord(id, mailRecord("drafts", msg("drafts", "draft_b", 1)));
  assert.equal(await openMailRecord(id, entry({ ...a, slot: b!.slot }), me), null);
});

test("slot, body and entry id leak no message id, address or subject", async () => {
  const m = msg("sent", "mail_leaky_id", 1);
  const c = contact("carol@leaky-address", 2);
  for (const rec of [mailRecord("sent", m), mailRecord("contacts", c), mailTombstone("contacts", c.address)]) {
    const body = (await sealMailRecord(id, rec))!;
    const visible = JSON.stringify(body) + stateSlotFor(body as any);
    for (const secret of ["mail_leaky_id", "leaky-address", "carol", "secret-recipient", "Top secret", "hello body", "contacts", "sent"]) {
      assert.ok(!visible.includes(secret), secret);
    }
    assert.match(body.slot, /^[0-9a-f]{24}$/);
    assert.match(stateSlotFor(body as any)!, /^mail_item:/);
  }
  // deterministic per record, different per kind and per mailbox
  assert.equal(mailSlot(id, "sent", "x"), mailSlot(otherDevice, "sent", "x"));
  assert.notEqual(mailSlot(id, "sent", "x"), mailSlot(id, "drafts", "x"));
  assert.notEqual(mailSlot(id, "sent", "x"), mailSlot(stranger, "sent", "x"));
});

test("shape checks: wrong folder, inbox live record, mismatched id are dropped at seal time", async () => {
  assert.equal(await sealMailRecord(id, mailRecord("drafts", msg("sent", "draft_x", 1))), null);
  assert.equal(await sealMailRecord(id, { v: 1, kind: "inbox", id: "fmail_1", at: 1, item: msg("sent", "fmail_1", 1) as any }), null);
  assert.equal(await sealMailRecord(id, { v: 1, kind: "sent", id: "other", at: 1, item: msg("sent", "mail_1", 1) }), null);
  assert.equal(await sealMailRecord(id, mailRecord("contacts", contact("  ", 1))), null);
});

test("merge LWW: a newer draft wins, an older one is ignored", () => {
  const local = { ...none(), messages: [msg("drafts", "draft_1", 100, { content: "local" })] };
  const newer = mergeMailSync(local, [mailRecord("drafts", msg("drafts", "draft_1", 200, { content: "remote" }))]);
  assert.equal(newer.changed, true);
  assert.equal(newer.messages[0].content, "remote");
  assert.equal(newer.toPublish.length, 0);
  const older = mergeMailSync(local, [mailRecord("drafts", msg("drafts", "draft_1", 50, { content: "old" }))]);
  assert.equal(older.changed, false);
  assert.equal(older.messages[0].content, "local");
  assert.deepEqual(older.toPublish.map((r) => r.id), ["draft_1"]); // the log holds an older version: republish
  // two remote versions of one record: newest wins
  const both = mergeMailSync(none(), [
    mailRecord("drafts", msg("drafts", "draft_2", 300, { content: "new" })),
    mailRecord("drafts", msg("drafts", "draft_2", 200, { content: "old" })),
  ]);
  assert.equal(both.messages[0].content, "new");
});

test("merge: a tombstone removes the record and lands in deleted ids", () => {
  const local = { ...none(), messages: [msg("sent", "mail_1", 100), msg("drafts", "draft_1", 100)], contacts: [contact("bob@x", 100)] };
  const r = mergeMailSync(local, [mailTombstone("sent", "mail_1", 150), mailTombstone("drafts", "draft_1", 150), mailTombstone("contacts", "BOB@x", 150), mailTombstone("inbox", "fmail_9", 150)]);
  assert.equal(r.changed, true);
  assert.deepEqual(r.messages, []);
  assert.deepEqual(r.contacts, []);
  assert.deepEqual(r.newlyDeleted.sort(), ["draft_1", "fmail_9", "mail_1"]);
  assert.equal(r.toPublish.length, 0); // already tombstoned remotely
});

test("merge: a draft edited after a remote delete is kept", () => {
  const r = mergeMailSync({ ...none(), messages: [msg("drafts", "draft_1", 300)] }, [mailTombstone("drafts", "draft_1", 200)]);
  assert.equal(r.messages.length, 1);
});

test("merge: a tombstone older than a re-added contact loses", () => {
  const local = { ...none(), contacts: [contact("bob@x", 500)] };
  const r = mergeMailSync(local, [mailTombstone("contacts", "bob@x", 400)]);
  assert.equal(r.contacts.length, 1);
  assert.equal(r.changed, false);
  assert.deepEqual(r.toPublish.map((x) => [x.kind, x.deleted]), [["contacts", undefined]]); // live record republished, wins later
  // remote re-add newer than the local copy replaces it
  const r2 = mergeMailSync(local, [mailRecord("contacts", { ...contact("bob@x", 600), name: "Bobby" })]);
  assert.equal(r2.contacts[0].name, "Bobby");
});

test("merge: sent is never overwritten", () => {
  const local = { ...none(), messages: [msg("sent", "mail_1", 100, { content: "original" })] };
  const r = mergeMailSync(local, [mailRecord("sent", msg("sent", "mail_1", 999, { content: "forged" }))]);
  assert.equal(r.messages[0].content, "original");
  assert.equal(r.changed, false);
});

test("merge: a deleted id is never re-added, and its tombstone is republished", () => {
  const local = { ...none(), deleted: new Set(["mail_1", "fmail_2", "local-only"]) };
  const r = mergeMailSync(local, [mailRecord("sent", msg("sent", "mail_1", 100))], 777);
  assert.deepEqual(r.messages, []);
  assert.equal(r.changed, false);
  assert.deepEqual(
    r.toPublish.map((x) => [x.kind, x.id, x.at, x.deleted]).sort(),
    [["inbox", "fmail_2", 777, true], ["sent", "mail_1", 777, true]],
  );
});

test("merge: a remote record missing locally is added, local records missing remotely are published", () => {
  const r = mergeMailSync({ ...none(), messages: [msg("drafts", "draft_local", 1)] }, [mailRecord("sent", msg("sent", "mail_remote", 2)), mailRecord("contacts", contact("c@x", 3))]);
  assert.deepEqual(r.messages.map((m) => m.id).sort(), ["draft_local", "mail_remote"]);
  assert.equal(r.contacts.length, 1);
  assert.deepEqual(r.toPublish.map((x) => x.id), ["draft_local"]);
});

test("oversized content is truncated with the flag, and the body stays under 64 KiB", async () => {
  for (const big of ["a".repeat(100_000), "é".repeat(40_000), "😀".repeat(20_000), '"\\\n'.repeat(15_000)]) {
    const m = msg("sent", "mail_big", 1, { content: big });
    const body = await sealMailRecord(id, mailRecord("sent", m));
    assert.ok(body, `sealed ${big.slice(0, 2)}`);
    assert.ok(JSON.stringify(body).length < 64 * 1024);
    const opened = (await openMailRecord(id, entry(body), me))!;
    assert.equal(opened.truncated, true);
    const content = (opened.item as MailMessage).content;
    assert.ok(content.length > 0 && content.length < big.length);
    assert.ok(big.startsWith(content));
    assert.ok(new TextEncoder().encode(JSON.stringify(opened)).length <= MAX_RECORD_BYTES);
    assert.equal(m.content, big); // the local copy keeps the full text
  }
  const small = await openMailRecord(id, entry(await sealMailRecord(id, mailRecord("sent", msg("sent", "mail_s", 1)))), me);
  assert.equal(small!.truncated, undefined);
});

test("caps: reconcile uploads at most the newest 200 Sent, 50 Drafts, 500 Contacts", () => {
  const messages = [
    ...Array.from({ length: 250 }, (_, i) => msg("sent", `mail_${i}`, i)),
    ...Array.from({ length: 80 }, (_, i) => msg("drafts", `draft_${i}`, i)),
  ];
  const contacts = Array.from({ length: 600 }, (_, i) => contact(`c${i}@x`, i));
  const r = mergeMailSync({ messages, contacts, deleted: new Set() }, []);
  const count = (k: string) => r.toPublish.filter((x) => x.kind === k).length;
  assert.deepEqual([count("sent"), count("drafts"), count("contacts")], [SYNC_CAPS.sent, SYNC_CAPS.drafts, SYNC_CAPS.contacts]);
  assert.deepEqual([SYNC_CAPS.sent, SYNC_CAPS.drafts, SYNC_CAPS.contacts], [200, 50, 500]);
  assert.ok(r.toPublish.some((x) => x.id === "mail_249") && !r.toPublish.some((x) => x.id === "mail_49")); // newest kept
  assert.equal(r.messages.length, 330); // nothing local is dropped
});

test("records with an unknown version are dropped", async () => {
  const bad = { v: 2, kind: "sent", id: "mail_1", at: 1, item: msg("sent", "mail_1", 1) } as unknown as MailSyncRecord;
  assert.equal(await sealMailRecord(id, bad), null);
});
