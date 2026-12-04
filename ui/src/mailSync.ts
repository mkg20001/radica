// Mail sync log (TASK-053): Sent, Drafts and Contacts follow the identity to every device. Each record is one
// state-slot entry of the owner log `mailbox/<me>`, sealed with a key derived from the Freenet Mail seeds, so only
// devices of this mailbox can open it. The local store stays the UI's cache; the log is the merge point.
// Keys live only in memory (WeakMap on the identity object): never stored, logged, or put on window (TASK-048).

import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { encryptWithSymmetricKey, decryptWithSymmetricKey } from "./crypto.ts";
import type { FreenetMailIdentity } from "./freenetMail.ts";
import type { LogEntry } from "./logfold.ts";
import {
  loadMailStore,
  saveMailStore,
  loadMailContacts,
  saveMailContacts,
  deletedMailIds,
  rememberDeletedMailId,
  type MailMessage,
  type MailContact,
} from "./mailClient.ts";

export type MailSyncKind = "sent" | "drafts" | "contacts" | "inbox";
const KINDS: MailSyncKind[] = ["sent", "drafts", "contacts", "inbox"];

export interface MailSyncRecord {
  v: 1;
  kind: MailSyncKind;
  id: string; // message id, or the lowercased address for contacts
  at: number; // version: draft/sent timestamp, contact addedAt, or deletion time
  item?: MailMessage | MailContact;
  deleted?: true;
  truncated?: true;
}

export interface MailItemBody {
  type: "mail_item";
  slot: string;
  data: string;
}

/** Record plaintext cap: hex ciphertext + JSON stays under the log contract's 64 KiB MAX_BODY. */
export const MAX_RECORD_BYTES = 28_000;
const MAX_FIELD = 2_000;
/** Uploaded on migration/reconcile; every later mutation is published regardless. */
export const SYNC_CAPS = { sent: 200, drafts: 50, contacts: 500 } as const;
/** Records per `appendMailbox` call during a sync. */
export const PUBLISH_BATCH = 50;

const enc = new TextEncoder();
const keyCache = new WeakMap<FreenetMailIdentity, { enc: Uint8Array; mac: Uint8Array }>();

function keysOf(identity: FreenetMailIdentity): { enc: Uint8Array; mac: Uint8Array } {
  let k = keyCache.get(identity);
  if (!k) {
    const { mlDsaSeed, mlKemSeed } = identity.seeds;
    const ikm = new Uint8Array(mlDsaSeed.length + mlKemSeed.length);
    ikm.set(mlDsaSeed);
    ikm.set(mlKemSeed, mlDsaSeed.length);
    const salt = enc.encode("radica-mail-sync");
    k = { enc: hkdf(sha256, ikm, salt, enc.encode("v1 enc"), 32), mac: hkdf(sha256, ikm, salt, enc.encode("v1 slot"), 32) };
    ikm.fill(0);
    keyCache.set(identity, k);
  }
  return k;
}

/** The public slot of a record: keyed HMAC, so the entry says nothing about which mail or contact it is. */
export function mailSlot(identity: FreenetMailIdentity, kind: MailSyncKind, id: string): string {
  return bytesToHex(hmac(sha256, keysOf(identity).mac, enc.encode(`${kind}|${id}`))).slice(0, 24);
}

const str = (v: unknown, max = MAX_FIELD): v is string => typeof v === "string" && v.length <= max;
const optStr = (v: unknown) => v === undefined || str(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function cleanMessage(m: any, kind: MailSyncKind): MailMessage | null {
  if (!m || typeof m !== "object" || m.folder !== kind) return null;
  if (![m.id, m.from, m.fromAddress, m.to, m.subject].every((v) => str(v)) || !str(m.content, MAX_RECORD_BYTES)) return null;
  if (!num(m.timestamp) || typeof m.read !== "boolean" || !optStr(m.replyToId) || !optStr(m.threadId)) return null;
  const { id, from, fromAddress, to, subject, content, timestamp, read, folder, replyToId, threadId } = m;
  return { id, from, fromAddress, to, subject, content, timestamp, read, folder, replyToId, threadId };
}

function cleanContact(c: any): MailContact | null {
  if (!c || typeof c !== "object" || !str(c.name) || !str(c.address) || !c.address.trim() || !num(c.addedAt)) return null;
  if (!optStr(c.handle) || !optStr(c.pubkey)) return null;
  return { name: c.name, address: c.address, handle: c.handle, pubkey: c.pubkey, addedAt: c.addedAt };
}

const contactId = (address: string) => address.trim().toLowerCase();

function cleanRecord(r: any): MailSyncRecord | null {
  if (!r || r.v !== 1 || !KINDS.includes(r.kind) || !str(r.id, 200) || !r.id || !num(r.at)) return null;
  if (r.deleted === true) return { v: 1, kind: r.kind, id: r.id, at: r.at, deleted: true };
  if (r.kind === "inbox") return null; // inbox mail comes from the inbox contract: tombstones only
  const item = r.kind === "contacts" ? cleanContact(r.item) : cleanMessage(r.item, r.kind);
  if (!item) return null;
  if ((r.kind === "contacts" ? contactId((item as MailContact).address) : (item as MailMessage).id) !== r.id) return null;
  return { v: 1, kind: r.kind, id: r.id, at: r.at, item, ...(r.truncated === true ? { truncated: true as const } : {}) };
}

/** A live record for a local Sent/Drafts message or a contact. */
export function mailRecord(kind: "sent" | "drafts" | "contacts", item: MailMessage | MailContact): MailSyncRecord {
  if (kind === "contacts") {
    const c = item as MailContact;
    return { v: 1, kind, id: contactId(c.address), at: c.addedAt, item: c };
  }
  const m = item as MailMessage;
  return { v: 1, kind, id: m.id, at: m.timestamp, item: m };
}

/** A tombstone: the record was deleted at `at`. `id` is a message id, or a contact address. */
export function mailTombstone(kind: MailSyncKind, id: string, at = Date.now()): MailSyncRecord {
  return { v: 1, kind, id: kind === "contacts" ? contactId(id) : id, at, deleted: true };
}

const utf8Len = (s: string) => enc.encode(s).length;

/** Cut `content` so the record's plaintext fits `MAX_RECORD_BYTES`; null if it cannot fit or fails the shape checks. */
export function fitMailRecord(rec: MailSyncRecord): MailSyncRecord | null {
  const cutTo = (r: MailSyncRecord, n: number): MailSyncRecord => {
    const m = r.item as MailMessage;
    let content = m.content.slice(0, Math.max(0, n));
    if (/[\uD800-\uDBFF]$/.test(content)) content = content.slice(0, -1); // never split a surrogate pair
    return { ...r, item: { ...m, content }, truncated: true };
  };
  const m0 = rec.item as MailMessage | undefined;
  const long = rec.kind !== "contacts" && typeof m0?.content === "string" && m0.content.length > MAX_RECORD_BYTES;
  const r = cleanRecord(long ? cutTo(rec, MAX_RECORD_BYTES) : rec);
  if (!r) return null;
  const excess = utf8Len(JSON.stringify(r)) - MAX_RECORD_BYTES;
  if (excess <= 0) return r;
  if (r.kind === "contacts" || !r.item) return null;
  // a char costs 1..6 JSON bytes (escapes, multi-byte UTF-8): binary search the longest prefix that fits
  const fits = (n: number) => utf8Len(JSON.stringify(cutTo(r, n))) <= MAX_RECORD_BYTES;
  let lo = 0;
  let hi = (r.item as MailMessage).content.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return fits(lo) ? cutTo(r, lo) : null;
}

/** Seal a record into a `mail_item` entry body, or null if it fails the shape checks. */
export async function sealMailRecord(identity: FreenetMailIdentity, rec: MailSyncRecord): Promise<MailItemBody | null> {
  const r = fitMailRecord(rec);
  if (!r) return null;
  return { type: "mail_item", slot: mailSlot(identity, r.kind, r.id), data: await encryptWithSymmetricKey(keysOf(identity).enc, JSON.stringify(r)) };
}

/** Open one entry of `mailbox/<me>`: null unless authored by me, decryptable with these seeds, well formed and in its own slot. */
export async function openMailRecord(identity: FreenetMailIdentity, entry: LogEntry, me: string): Promise<MailSyncRecord | null> {
  if (!me || entry.author !== me) return null;
  try {
    const b = JSON.parse(entry.body);
    if (b?.type !== "mail_item" || typeof b.slot !== "string" || typeof b.data !== "string" || !b.data.startsWith("sym:")) return null;
    const r = cleanRecord(JSON.parse(await decryptWithSymmetricKey(keysOf(identity).enc, b.data)));
    return r && mailSlot(identity, r.kind, r.id) === b.slot ? r : null;
  } catch {
    return null;
  }
}

/** Kind of a deleted mail id, from the prefix its creator gives it (`mailClient.ts`); null for local-only ids. */
function kindOfMailId(id: string): MailSyncKind | null {
  if (id.startsWith("fmail_")) return "inbox";
  if (id.startsWith("mail_")) return "sent";
  if (id.startsWith("draft_")) return "drafts";
  return null;
}

export interface MailMergeResult {
  messages: MailMessage[];
  contacts: MailContact[];
  changed: boolean; // messages or contacts changed
  newlyDeleted: string[]; // mail ids to add to the deleted list
  toPublish: MailSyncRecord[]; // local records the log lacks or holds older (caps applied)
}

/**
 * Merge opened remote records into the local store. Per record, newest `at` wins; tombstones remove a local record
 * whose version is <= their `at`; Sent is never overwritten; a deleted mail id is never re-added (and its tombstone is
 * republished). Pure: `now` is the time given to tombstones published for locally deleted ids.
 */
export function mergeMailSync(
  local: { messages: MailMessage[]; contacts: MailContact[]; deleted: Set<string> },
  remote: MailSyncRecord[],
  now = Date.now(),
): MailMergeResult {
  const byKey = new Map<string, MailSyncRecord>();
  for (const r of remote) {
    const k = `${r.kind}|${r.id}`;
    const cur = byKey.get(k);
    if (!cur || r.at > cur.at) byKey.set(k, r);
  }
  const messages = [...local.messages];
  const contacts = [...local.contacts];
  const deleted = new Set(local.deleted);
  const newlyDeleted: string[] = [];
  let changed = false;

  for (const r of byKey.values()) {
    if (r.kind === "contacts") {
      const i = contacts.findIndex((c) => contactId(c.address) === r.id);
      const item = r.item as MailContact | undefined;
      if (r.deleted) {
        if (i >= 0 && contacts[i].addedAt <= r.at) {
          contacts.splice(i, 1);
          changed = true;
        }
      } else if (item && (i < 0 || item.addedAt > contacts[i].addedAt)) {
        if (i < 0) contacts.push(item);
        else contacts[i] = item;
        changed = true;
      }
      continue;
    }
    const i = messages.findIndex((m) => m.id === r.id);
    if (r.deleted) {
      if (i >= 0 && messages[i].timestamp > r.at) continue; // edited after that delete (a draft): keep it
      if (i >= 0) {
        messages.splice(i, 1);
        changed = true;
      }
      if (!deleted.has(r.id)) {
        deleted.add(r.id);
        newlyDeleted.push(r.id);
      }
      continue;
    }
    const item = r.item as MailMessage | undefined;
    if (!item || deleted.has(r.id)) continue;
    if (i < 0) {
      messages.push(item);
      changed = true;
    } else if (r.kind === "drafts" && item.timestamp > messages[i].timestamp) {
      messages[i] = item;
      changed = true;
    }
  }

  const toPublish: MailSyncRecord[] = [];
  for (const id of deleted) {
    const kind = kindOfMailId(id);
    if (kind && !byKey.get(`${kind}|${id}`)?.deleted) toPublish.push(mailTombstone(kind, id, now));
  }
  const newest = (folder: "sent" | "drafts") =>
    messages.filter((m) => m.folder === folder).sort((a, b) => b.timestamp - a.timestamp).slice(0, SYNC_CAPS[folder]);
  for (const kind of ["sent", "drafts"] as const) {
    for (const m of newest(kind)) {
      const r = byKey.get(`${kind}|${m.id}`);
      if (!r || m.timestamp > r.at) toPublish.push(mailRecord(kind, m));
    }
  }
  for (const c of [...contacts].sort((a, b) => b.addedAt - a.addedAt).slice(0, SYNC_CAPS.contacts)) {
    const r = byKey.get(`contacts|${contactId(c.address)}`);
    if (!r || c.addedAt > r.at) toPublish.push(mailRecord("contacts", c));
  }

  return { messages, contacts, changed, newlyDeleted, toPublish };
}

/** Publish one live record (a Sent/Drafts message or a contact). No-op without a Freenet client. */
export async function publishMailItem(
  freenet: any,
  identity: FreenetMailIdentity,
  kind: "sent" | "drafts" | "contacts",
  item: MailMessage | MailContact,
): Promise<void> {
  if (!freenet?.appendMailbox) return;
  const body = await sealMailRecord(identity, mailRecord(kind, item));
  if (body) await freenet.appendMailbox([body]);
}

/** Publish a deletion. `id`: message id, or the contact's address. */
export async function publishMailTombstone(freenet: any, identity: FreenetMailIdentity, kind: MailSyncKind, id: string): Promise<void> {
  if (!freenet?.appendMailbox) return;
  const body = await sealMailRecord(identity, mailTombstone(kind, id));
  if (body) await freenet.appendMailbox([body]);
}

const inflight = new Map<string, Promise<{ changed: boolean }>>();
/** Syncs this session whose fetch of `mailbox/<me>` failed (TASK-058). */
const missedLoads = new Map<string, number>();
/** A log nobody has published yet often times out instead of "not found", so it never counts as loaded and the first
 *  upload would never happen. After this many misses with no entry known, treat the log as empty and upload.
 *  shortcut: a log that exists but times out this often could have a newer remote deletion overwritten; raise if seen. */
export const EMPTY_LOG_AFTER_MISSES = 2;

/**
 * Fetch `mailbox/<pubkey>`, merge it into the local Sent/Drafts/Contacts and publish what the log lacks. Nothing is
 * merged or uploaded until the log has been loaded from the network this session: a not-yet-fetched log would make
 * every local record look missing, and a re-upload could beat a remote tombstone.
 */
export function syncMailFolders(pubkey: string, identity: FreenetMailIdentity, freenet: any): Promise<{ changed: boolean }> {
  if (!pubkey || !freenet?.mailboxEntries || !freenet.appendMailbox || !freenet.refreshLog || !freenet.hasLoadedLog) {
    return Promise.resolve({ changed: false });
  }
  let p = inflight.get(pubkey);
  if (!p) {
    p = runSync(pubkey, identity, freenet).finally(() => inflight.delete(pubkey));
    inflight.set(pubkey, p);
  }
  return p;
}

async function runSync(pubkey: string, identity: FreenetMailIdentity, freenet: any): Promise<{ changed: boolean }> {
  const log = `mailbox/${pubkey}`;
  await freenet.refreshLog(log);
  if (!freenet.hasLoadedLog(log)) {
    const misses = (missedLoads.get(pubkey) ?? 0) + 1;
    missedLoads.set(pubkey, misses);
    if (misses < EMPTY_LOG_AFTER_MISSES || (freenet.mailboxEntries() as LogEntry[]).length > 0) return { changed: false };
  } else missedLoads.delete(pubkey);
  const opened = await Promise.all((freenet.mailboxEntries() as LogEntry[]).map((e) => openMailRecord(identity, e, pubkey)));
  // read the local store only after the awaits, so a write made meanwhile is not overwritten
  const store = loadMailStore(pubkey, identity);
  const res = mergeMailSync(
    { messages: store.messages, contacts: loadMailContacts(pubkey), deleted: deletedMailIds(pubkey) },
    opened.filter((r): r is MailSyncRecord => r !== null),
  );
  if (res.changed) {
    saveMailStore(pubkey, { ...store, messages: res.messages });
    saveMailContacts(pubkey, res.contacts);
  }
  if (res.newlyDeleted.length) rememberDeletedMailId(pubkey, ...res.newlyDeleted);
  const bodies = (await Promise.all(res.toPublish.map((r) => sealMailRecord(identity, r)))).filter((b): b is MailItemBody => b !== null);
  // first sync can hold ~1,250 records: one store write and one network update per batch, yielding between
  for (let i = 0; i < bodies.length; i += PUBLISH_BATCH) {
    await freenet.appendMailbox(bodies.slice(i, i + PUBLISH_BATCH));
    if (i + PUBLISH_BATCH < bodies.length) await new Promise((r) => setTimeout(r, 0));
  }
  return { changed: res.changed };
}
