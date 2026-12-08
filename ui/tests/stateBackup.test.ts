import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { logMsg2 } from "../src/crypto.ts";
import { compactLog, foldMigrationNotice, type LogEntry } from "../src/logfold.ts";
import { RADICA_MAINTAINER } from "../src/types.ts";
import {
  backupFilename,
  dismissedNoticeId,
  dismissNotice,
  exportStateBackup,
  importStateBackup,
  type BackupStorageLike,
} from "../src/stateBackup.ts";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const sk = new Uint8Array(32).fill(7);
const ME = ed.etc.bytesToHex(ed.getPublicKey(sk));
const PEER = "b".repeat(64);
const GONE = "c".repeat(64);
const DM = [ME, PEER].sort().join(":");

function mem(init: Record<string, unknown> = {}): BackupStorageLike & { json(k: string): any } {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    keys: () => [...m.keys()],
    json: (k) => JSON.parse(m.get(k) ?? "null"),
  };
}

const file = (storage: Record<string, unknown>, pubkey = ME) => ({
  version: 1,
  exportedAt: 1,
  pubkey,
  storage: Object.fromEntries(Object.entries(storage).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])),
});

const restore = (store: BackupStorageLike, storage: Record<string, unknown>) =>
  importStateBackup(file(storage), { store, pubkey: ME, now: 1000 });

async function signed(log: string, id: string, ts: number, body: object): Promise<LogEntry> {
  const text = JSON.stringify(body);
  const sig = ed.etc.bytesToHex(await ed.signAsync(new TextEncoder().encode(logMsg2(log, ME, id, ts, text, 0)), sk));
  return { author: ME, id, ts, body: text, sig, v: 2, nonce: 0 } as LogEntry;
}

const SECRETS = [
  "radica_ed25519_seed", "radica_app_key", "radica_session", "radica_read_keys", "radica_signin_pending",
  "radica_viso_x", "spruce_x", "radica_secret_sessions", `radica_secret_sessions_v2_${ME}`,
  `radica_secret_device_${ME}`, // TASK-079: a Secret Chat device key never leaves its device
  "radica_legacy_probed_x", "radica_log_generation",
];

test("backup: export leaves out secrets, ratchet sessions and other personas", () => {
  const store = mem({
    ...Object.fromEntries(SECRETS.map((k) => [k, "secret"])),
    [`radica_secret_plain_${ME}`]: {},
    [`radica_secret_plain_${PEER}`]: {},
    [`freenet_feed_${PEER}`]: {},
    [`freenet_log_inbox/${PEER}`]: {},
    [`freenet_log_dm/${DM}`]: {},
    radica_mask_bad_words: "1",
    radica_chat_read: {},
    freenet_private_rooms: [{ id: "mine", members: [ME] }, { id: "theirs", members: [PEER] }],
  });
  const out = exportStateBackup(store, ME.toUpperCase(), 5);
  assert.equal(out.pubkey, ME);
  assert.deepEqual(Object.keys(out.storage).sort(), [
    "freenet_private_rooms", `freenet_log_dm/${DM}`, "radica_chat_read", "radica_mask_bad_words", `radica_secret_plain_${ME}`,
  ].sort());
  assert.deepEqual(JSON.parse(out.storage.freenet_private_rooms).map((r: any) => r.id), ["mine"]);
  assert.match(backupFilename(ME, 0), /^radica-backup-[0-9a-f]{8}-1970-01-01\.json$/);
});

test("backup: import refuses secrets, foreign files and prototype keys", async () => {
  const store = mem();
  const res = await restore(store, Object.fromEntries(SECRETS.map((k) => [k, "evil"])));
  assert.equal(res.skipped, SECRETS.length);
  assert.deepEqual(store.keys(), []);

  await assert.rejects(importStateBackup(file({}, PEER), { store, pubkey: ME }), /another identity/);
  await assert.rejects(importStateBackup("{nope", { store, pubkey: ME }), /Not a Radica backup/);
  await assert.rejects(importStateBackup({ ...file({}), version: 2 }, { store, pubkey: ME }), /Not a Radica backup/);

  const raw = `{"version":1,"pubkey":"${ME}","storage":{"__proto__":"x","radica_chat_read":"{\\"__proto__\\":5,\\"r\\":1}"}}`;
  await importStateBackup(raw, { store, pubkey: ME });
  assert.deepEqual(store.keys(), ["radica_chat_read"]);
  assert.equal(store.getItem("radica_chat_read"), '{"r":1}');
});

test("backup: only verified log entries are merged and republished", async () => {
  const name = `dm/${DM}`;
  const a = await signed(name, "a", 1, { type: "chat", text: "a" });
  const b = await signed(name, "b", 2, { type: "chat", text: "b" });
  const forged = { ...a, id: "f" };
  const store = mem({ [`freenet_log_${name}`]: { [`${ME}:b`]: b } });
  const res = await restore(store, { [`freenet_log_${name}`]: { [`${ME}:a`]: a, [`${ME}:f`]: forged } });
  assert.deepEqual(Object.keys(store.json(`freenet_log_${name}`)).sort(), [`${ME}:a`, `${ME}:b`]);
  assert.deepEqual(res.logs[name].map((e) => e.id).sort(), ["a", "b"]);
});

test("backup: feed merge keeps newer local data", async () => {
  const profile = (n: string, at: number) => ({ display_name: n, bio: "", avatar_url: "", updated_at: at, sig: "00" });
  const store = mem({ [`radica_profile_${ME}`]: profile("new", 2) });
  await importStateBackup(file({ [`radica_profile_${ME}`]: profile("old", 1) }), { store, pubkey: ME, verify: async () => true });
  assert.equal(store.json(`radica_profile_${ME}`).display_name, "new");

  const feed = (following: string[], at: number) => ({ owner: ME, posts: {}, following, following_updated_at: at, following_sig: "00" });
  store.setItem(`freenet_feed_${ME}`, JSON.stringify(feed([PEER], 2)));
  await importStateBackup(file({ [`freenet_feed_${ME}`]: feed([GONE], 1) }), { store, pubkey: ME, verify: async () => true });
  assert.deepEqual(store.json(`freenet_feed_${ME}`).following, [PEER]);
});

test("backup: chats, plain texts, read marks and settings only add or move forward", async () => {
  const msg = (id: string, timestamp: number) => ({ id, timestamp });
  const store = mem({
    [`freenet_chat_${DM}`]: [msg("2", 2)],
    [`radica_secret_plain_${ME}`]: { x: { text: "local", sentAt: 9 } },
    radica_chat_read: { r: 10 },
    radica_mask_bad_words: "0",
  });
  await restore(store, {
    [`freenet_chat_${DM}`]: [msg("1", 1), msg("2", 2)],
    [`radica_secret_plain_${ME}`]: { x: { text: "stale", sentAt: 1 }, y: { text: "old", sentAt: 2 }, z: { text: "expired", sentAt: 3, burnAt: 500 } },
    radica_chat_read: { r: 3, s: 4 },
    radica_mask_bad_words: "1",
  });
  assert.deepEqual(store.json(`freenet_chat_${DM}`).map((m: any) => m.id), ["1", "2"]);
  const plain = store.json(`radica_secret_plain_${ME}`);
  assert.deepEqual([plain.x.text, plain.y.text, plain.z], ["local", "old", undefined]);
  assert.deepEqual(store.json("radica_chat_read"), { r: 10, s: 4 });
  assert.equal(store.getItem("radica_mask_bad_words"), "0");
});

test("backup: removed chats, burned secrets and deleted mail do not come back", async () => {
  const secretRoom = `secret_${[ME, PEER].sort().join("_")}`;
  const store = mem({
    [`freenet_chat_peers_${ME}`]: [],
    [`freenet_chat_removed_${ME}_${GONE}`]: "50",
    [`radica_secret_removed_${ME}_${GONE}`]: "50",
    [`radica_secret_burned_${ME}`]: ["burnt"],
    [`radica_fmail_deleted_${ME}`]: ["del"],
    [`radica_fmail_store_${ME}`]: { version: 1, messages: [{ id: "local", read: true }] },
  });
  await restore(store, {
    [`freenet_chat_peers_${ME}`]: [PEER, GONE],
    [`radica_secret_peers_${ME}`]: [PEER, GONE],
    [`radica_secret_plain_${ME}`]: { burnt: { text: "no", sentAt: 1 }, kept: { text: "yes", sentAt: 2 } },
    [`freenet_chat_${secretRoom}`]: [{ id: "burnt", timestamp: 1 }, { id: "kept", timestamp: 2 }],
    [`radica_fmail_store_${ME}`]: { version: 1, messages: [{ id: "del" }, { id: "local", read: false }, { id: "m" }] },
  });
  assert.deepEqual(store.json(`freenet_chat_peers_${ME}`), [PEER]);
  assert.deepEqual(store.json(`radica_secret_peers_${ME}`), [PEER]);
  assert.deepEqual(Object.keys(store.json(`radica_secret_plain_${ME}`)), ["kept"]);
  assert.deepEqual(store.json(`freenet_chat_${secretRoom}`).map((m: any) => m.id), ["kept"]);
  assert.deepEqual(store.json(`radica_fmail_store_${ME}`).messages, [{ id: "local", read: true }, { id: "m" }]);
});

test("backup: an existing room keeps its member list; missing rooms and key copies are added", async () => {
  const store = mem({ freenet_private_rooms: [{ id: "r1", members: [ME], encrypted_keys: { [ME]: "rotated" } }] });
  await restore(store, {
    freenet_private_rooms: [
      { id: "r1", members: [ME, GONE], encrypted_keys: { [ME]: "stale", [PEER]: "copy" } },
      { id: "r2", members: [ME], encrypted_keys: {} },
      { id: "r3", members: [PEER] },
    ],
    [`freenet_room_left_${ME}_r1`]: "1",
  });
  const rooms = store.json("freenet_private_rooms");
  assert.deepEqual(rooms.map((r: any) => r.id), ["r1", "r2"]);
  assert.deepEqual(rooms[0].members, [ME]);
  assert.equal(rooms[0].encrypted_keys[ME], "rotated");
  assert.equal(rooms[0].encrypted_keys[PEER], "copy");
  assert.equal(store.getItem(`freenet_room_left_${ME}_r1`), null);
});

const notice = (ts: number, body: object, author = RADICA_MAINTAINER) =>
  ({ author, id: `n${ts}${author.slice(0, 4)}`, ts, sig: `s${ts}`, body: JSON.stringify({ type: "migration_notice", ...body }) }) as LogEntry;

test("migration notice: maintainer only, newest wins, clear and expiry", () => {
  const live = notice(1, { id: "m1", text: " moving ", expiresAt: 100, migrateAt: 90 });
  const fold = (entries: LogEntry[], now = 50) => foldMigrationNotice(entries, RADICA_MAINTAINER, now);
  assert.deepEqual(fold([live]), { id: "m1", text: "moving", migrateAt: 90, expiresAt: 100, ts: 1 });
  assert.equal(fold([notice(1, { text: "fake", expiresAt: 100 }, PEER)]), null);
  assert.equal(fold([live, notice(2, { text: "fake", expiresAt: 100 }, PEER)])?.id, "m1");
  assert.equal(fold([live], 100), null);
  assert.equal(fold([live, notice(2, { active: false, text: "x", expiresAt: 100 })]), null);
  assert.equal(fold([live, notice(2, { text: "  ", expiresAt: 100 })]), null);
  assert.equal(fold([notice(1, { text: "no expiry" })]), null);

  const newer = notice(2, { id: "m2", text: "later", expiresAt: 100 });
  const compacted = compactLog(`notices/${RADICA_MAINTAINER}`, { a: live, b: newer });
  assert.deepEqual(Object.keys(compacted), ["b"]);
});

test("migration notice: dismissal is remembered per id", () => {
  const store = mem();
  assert.equal(dismissedNoticeId(store), "");
  dismissNotice(store, "m1");
  assert.equal(dismissedNoticeId(store), "m1");
});
