// State backup (TASK-067): a JSON file with this persona's feed, logs, chats, room keys, mail and settings.
// Never identity secrets, never live Double Ratchet sessions. Import only adds or updates, it never wipes.

import { formatLogEntryMessage, logMsg2, verifyAuthorSignature } from "./crypto.ts";
import { dmPeerOf, READ_MARKS_KEY } from "./conversationState.ts";
import { overlayFeed } from "./feedmerge.ts";
import { sanitizeFeedState, verifyFeedProfile, type FeedVerifyFn } from "./feedVerify.ts";
import { compactLog, dedupeChat, type LogEntry } from "./logfold.ts";
import { FORBIDDEN_PROTO_KEYS, isDurableStorageKey } from "./storageKeys.ts";

export const STATE_BACKUP_VERSION = 1;
export const DISMISSED_NOTICE_KEY = "radica_dismissed_notice";

export interface StateBackupV1 {
  version: 1;
  exportedAt: number;
  pubkey: string;
  storage: Record<string, string>;
}

export interface StateBackupResult {
  /** Storage keys written. */
  keys: number;
  /** Backup keys refused (not allowed, unreadable or unverified). */
  skipped: number;
  /** Verified, merged entries to republish, by log name. */
  logs: Record<string, LogEntry[]>;
  /** Everything reached the network (false when offline). */
  published: boolean;
  /** Logs the network did not accept. */
  unsent: string[];
}

export interface BackupStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  keys(): string[];
}

export const backupFilename = (pubkey: string, now = Date.now()): string =>
  `radica-backup-${pubkey.slice(0, 8)}-${new Date(now).toISOString().slice(0, 10)}.json`;

export const dismissedNoticeId = (store: Pick<BackupStorageLike, "getItem">): string => store.getItem(DISMISSED_NOTICE_KEY) || "";

export const dismissNotice = (store: Pick<BackupStorageLike, "setItem">, id: string): void => store.setItem(DISMISSED_NOTICE_KEY, id);

const BLOCKED = /^(radica_ed25519_seed|radica_app_key|radica_session|radica_read_keys|radica_signin_pending|radica_viso_|spruce_|radica_secret_sessions|radica_secret_device_|radica_legacy_probed|radica_log_generation|radica_dm_history_v2_|radica_feed_v4_)/;
const UI_SETTINGS = new Set(["radica_mask_bad_words", "radica_circle_only", "radica_sound_enabled", "radica_nearby_visible"]);
/** Logs shared by everyone: only my own entries travel. */
const SHARED_LOGS = new Set(["handles", "post-edits", "communities", "supporters", "ghostkeys", "poh", "delegations"]);
const OWN_KEYS = ["freenet_feed_", "radica_profile_extras_", "radica_profile_", "freenet_dm_history_", "freenet_chat_peers_", "radica_post_draft_"];
const OWN_PAIR_KEYS = ["freenet_chat_removed_", "freenet_room_left_", "radica_secret_removed_"]; // <prefix><me>_<other>
const ROOM_KEYS = ["freenet_chat_cleared_", "freenet_chat_", "freenet_pin_", "radica_river_archive_", "radica_secret_active_ttl_"];
const ARRAY_SETS = [
  "freenet_chat_peers_", "radica_secret_peers_", "radica_secret_burned_", "radica_saved_posts_", "radica_pinned_chats_",
  "radica_verified_chats_", "radica_apps_pinned_", "radica_hidden_users", "radica_hidden_spore_stations", "radica_trusted_blocklists",
  "freenet_notifs_dismissed_", "radica_fmail_deleted_", "radica_mail_blocked_",
];
/** Lists of records: prefix -> id field. */
const RECORD_LISTS: [string, string][] = [
  ["radica_fmail_contacts_", "address"], ["radica_boards_", "id"], ["radica_article_drafts_", "id"], ["radica_apps_custom_", "key"],
];
const MAX_MARKS = ["freenet_chat_cleared_", "freenet_chat_removed_", "radica_secret_removed_", "radica_peer_read_"];
const PLAIN_MAX_BYTES = 64 * 1024; // as secretChatTransport.ts

const parse = (raw: string | null): any => {
  try {
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
};
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const record = (v: unknown): Record<string, any> =>
  isObj(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !FORBIDDEN_PROTO_KEYS.has(k))) : {};

const myRoom = (r: any, me: string, riverKey: (id: string) => boolean): boolean =>
  isObj(r) && typeof r.id === "string" && (list(r.members).includes(me) || r.creator === me || riverKey(r.id));

/** Whether `k` belongs in `me`'s backup. The same rule filters export and import. */
function allowed(k: string, me: string, rooms: Set<string>): boolean {
  if (FORBIDDEN_PROTO_KEYS.has(k) || BLOCKED.test(k)) return false;
  const mine = (room: string) => rooms.has(room) || dmPeerOf(room, me) !== null;
  if (k.startsWith("freenet_log_")) {
    const name = k.slice("freenet_log_".length);
    if (SHARED_LOGS.has(name)) return true;
    if (name.startsWith("dm/")) return dmPeerOf(name.slice(3), me) !== null;
    if (name.startsWith("room/")) return rooms.has(name.slice(5));
    return name.split("/").length === 2 && name.endsWith(`/${me}`);
  }
  if (k === "freenet_private_rooms" || k === READ_MARKS_KEY || UI_SETTINGS.has(k)) return true;
  const pair = OWN_PAIR_KEYS.find((p) => k.startsWith(p));
  if (pair) return k.startsWith(`${pair}${me}_`);
  const own = OWN_KEYS.find((p) => k.startsWith(p));
  if (own) return k === own + me;
  const room = ROOM_KEYS.find((p) => k.startsWith(p));
  if (room) return mine(k.slice(room.length));
  if (k.startsWith("radica_peer_read_")) return mine(k.slice("radica_peer_read_".length).replace(/_[0-9a-f]{64}$/, ""));
  if (/^(river_key_|river_join_|freenet_room_key_)/.test(k)) return true;
  if (!isDurableStorageKey(k)) return false;
  const owner = /[0-9a-f]{64}/i.exec(k)?.[0];
  return !owner || owner.toLowerCase() === me;
}

const roomIds = (rooms: unknown, me: string, riverKey: (id: string) => boolean): string[] =>
  list(rooms).filter((r) => myRoom(r, me, riverKey)).map((r) => r.id);

export function exportStateBackup(store: BackupStorageLike, pubkey: string, now = Date.now()): StateBackupV1 {
  const me = pubkey.toLowerCase();
  const riverKey = (id: string) => store.getItem(`river_key_${id}`) !== null;
  const allRooms = list(parse(store.getItem("freenet_private_rooms")));
  const rooms = new Set(roomIds(allRooms, me, riverKey));
  const storage: Record<string, string> = {};
  for (const k of store.keys()) {
    let v = store.getItem(k);
    if (v === null || !allowed(k, me, rooms)) continue;
    if (k === "freenet_private_rooms") v = JSON.stringify(allRooms.filter((r) => rooms.has(r?.id)));
    else if (SHARED_LOGS.has(k.slice("freenet_log_".length)) && k.startsWith("freenet_log_")) {
      const own = Object.entries(record(parse(v))).filter(([, e]) => e?.author === me);
      if (!own.length) continue;
      v = JSON.stringify(Object.fromEntries(own));
    }
    storage[k] = v;
  }
  return { version: STATE_BACKUP_VERSION, exportedAt: now, pubkey: me, storage };
}

const newer = (a: LogEntry, b: LogEntry) => a.ts > b.ts || (a.ts === b.ts && a.sig > b.sig);

async function verifiedEntries(name: string, raw: unknown, verify: FeedVerifyFn): Promise<Record<string, LogEntry>> {
  const out: Record<string, LogEntry> = {};
  for (const [k, e] of Object.entries(record(raw))) {
    if (!isObj(e) || typeof e.author !== "string" || typeof e.id !== "string" || typeof e.ts !== "number" || typeof e.body !== "string" || typeof e.sig !== "string" || k !== `${e.author}:${e.id}`) continue;
    const msg = e.v === 2 ? logMsg2(name, e.author, e.id, e.ts, e.body, e.nonce ?? 0) : formatLogEntryMessage(name, e.author, e.id, e.ts, e.body);
    if (await verify(msg, e.sig, e.author, e.cert)) out[k] = e as LogEntry;
  }
  return out;
}

function unionEntries(local: unknown, incoming: Record<string, LogEntry>): Record<string, LogEntry> {
  const out: Record<string, LogEntry> = record(local);
  for (const [k, e] of Object.entries(incoming)) if (!out[k] || newer(e, out[k])) out[k] = e;
  return out;
}

export async function importStateBackup(
  rawInput: string | unknown,
  opts: { store: BackupStorageLike; pubkey: string; verify?: FeedVerifyFn; now?: number },
): Promise<StateBackupResult> {
  const { store } = opts;
  const verify = opts.verify ?? verifyAuthorSignature;
  const now = opts.now ?? Date.now();
  const me = opts.pubkey.toLowerCase();
  const backup = typeof rawInput === "string" ? parse(rawInput) : rawInput;
  if (!isObj(backup) || backup.version !== STATE_BACKUP_VERSION || !isObj(backup.storage)) throw new Error("Not a Radica backup file");
  if (typeof backup.pubkey !== "string" || backup.pubkey.toLowerCase() !== me) throw new Error("This backup belongs to another identity");
  const src = backup.storage as Record<string, unknown>;
  const get = (k: string): string | null => (typeof src[k] === "string" ? (src[k] as string) : null);

  const riverKey = (id: string) => store.getItem(`river_key_${id}`) !== null || get(`river_key_${id}`) !== null;
  const localRooms = list(parse(store.getItem("freenet_private_rooms")));
  const savedRooms = list(parse(get("freenet_private_rooms")));
  const rooms = new Set([...roomIds(localRooms, me, riverKey), ...roomIds(savedRooms, me, riverKey)]);
  // taken before any write: burned and deleted stay gone whichever side remembers it
  const both = (k: string) => [...list(parse(get(k))), ...list(parse(store.getItem(k)))];
  const burned = new Set(both(`radica_secret_burned_${me}`));
  const deletedMail = new Set(both(`radica_fmail_deleted_${me}`));
  const removedHere = new Set(store.keys().filter((k) => k.startsWith(`freenet_chat_removed_${me}_`) || k.startsWith(`radica_secret_removed_${me}_`)));

  const res: StateBackupResult = { keys: 0, skipped: 0, logs: {}, published: false, unsent: [] };

  /** The merged value for `k`, or null to leave the device as it is. */
  async function merge(k: string, raw: string, cur: string | null): Promise<string | null> {
    const inc = parse(raw);
    const old = parse(cur);
    if (k === `freenet_feed_${me}`) {
      const clean = async (v: unknown) => (await sanitizeFeedState(v, me, verify, { checkCanonical: false })).feed;
      const incoming = await clean(inc);
      return JSON.stringify(cur === null ? incoming : overlayFeed(await clean(old), incoming));
    }
    if (k === `radica_profile_${me}`) {
      if (!(await verifyFeedProfile(me, inc, verify))) throw new Error("unverified profile");
      return old && (old.updated_at ?? 0) >= inc.updated_at ? null : raw;
    }
    if (k === `freenet_dm_history_${me}`) return JSON.stringify(unionEntries(old, await verifiedEntries(`inbox/${me}`, inc, verify)));
    if (k.startsWith("freenet_log_")) {
      const name = k.slice("freenet_log_".length);
      const shared = SHARED_LOGS.has(name);
      let incoming = await verifiedEntries(name, inc, verify);
      if (shared) incoming = Object.fromEntries(Object.entries(incoming).filter(([, e]) => e.author === me));
      if (!Object.keys(incoming).length) throw new Error("no verified entries");
      const merged = compactLog(name, unionEntries(old, incoming));
      // a shared log holds everyone's entries: send back only mine
      res.logs[name] = Object.values(merged).filter((e) => !shared || e.author === me);
      return JSON.stringify(merged);
    }
    if (k === "freenet_private_rooms") {
      // Local rooms win (their member list is current: a stale one could hand a kicked member the next key);
      // the backup adds rooms this device lacks, and key copies for current members.
      const byId = new Map<string, any>(localRooms.map((r) => [r?.id, r]));
      for (const r of savedRooms) {
        if (!myRoom(r, me, riverKey)) continue;
        const have = byId.get(r.id);
        byId.set(r.id, have ? { ...have, encrypted_keys: { ...record(r.encrypted_keys), ...have.encrypted_keys } } : r);
      }
      return JSON.stringify([...byId.values()]);
    }
    if (k.startsWith("freenet_room_left_") && localRooms.some((r) => k === `freenet_room_left_${me}_${r?.id}`)) return null;
    if (k === READ_MARKS_KEY) {
      const out = record(old);
      for (const [room, at] of Object.entries(record(inc))) if (typeof at === "number") out[room] = Math.max(at, Number(out[room]) || 0);
      return JSON.stringify(out);
    }
    if (MAX_MARKS.some((p) => k.startsWith(p))) {
      const n = Number(raw);
      return Number.isFinite(n) && n > (Number(cur) || 0) ? raw : null;
    }
    if (k === `radica_secret_plain_${me}`) {
      const out = record(old);
      for (const [id, p] of Object.entries(record(inc)))
        if (isObj(p) && typeof p.text === "string" && typeof p.sentAt === "number" && (!out[id] || p.sentAt > out[id].sentAt)) out[id] = p;
      const entries = Object.entries(out)
        .filter(([id, p]) => !burned.has(id) && !(p.burnAt && p.burnAt <= now))
        .sort((a, b) => b[1].sentAt - a[1].sentAt);
      let json = JSON.stringify(Object.fromEntries(entries));
      while (json.length > PLAIN_MAX_BYTES && entries.pop()) json = JSON.stringify(Object.fromEntries(entries));
      return json;
    }
    if (k === `radica_fmail_store_${me}`) {
      const byId = new Map<string, any>();
      for (const m of [...list(old?.messages), ...list(inc?.messages)])
        if (typeof m?.id === "string" && !deletedMail.has(m.id) && !byId.has(m.id)) byId.set(m.id, m);
      return JSON.stringify({ ...record(inc), ...record(old), messages: [...byId.values()] });
    }
    const field = RECORD_LISTS.find(([p]) => k.startsWith(p))?.[1];
    if (field) {
      const stamp = (r: any) => r.updatedAt ?? 0;
      const byId = new Map<string, any>();
      for (const r of [...list(old), ...list(inc)]) {
        if (typeof r?.[field] !== "string") continue;
        const have = byId.get(r[field]);
        if (!have || stamp(r) > stamp(have)) byId.set(r[field], r);
      }
      return JSON.stringify([...byId.values()]);
    }
    if (ARRAY_SETS.some((p) => k.startsWith(p))) {
      if (!Array.isArray(inc)) throw new Error("not a list");
      let add = inc;
      // a conversation removed on this device does not come back from an older file
      if (k === `freenet_chat_peers_${me}`) add = inc.filter((p) => !removedHere.has(`freenet_chat_removed_${me}_${p}`));
      if (k === `radica_secret_peers_${me}`) add = inc.filter((p) => !removedHere.has(`radica_secret_removed_${me}_${p}`));
      const seen = new Map([...add, ...list(old)].map((v) => [JSON.stringify(v), v]));
      return JSON.stringify([...seen.values()]);
    }
    if (k.startsWith("freenet_chat_") && !k.startsWith("freenet_chat_cleared_")) {
      const valid = (m: any) => typeof m?.id === "string" && typeof m.timestamp === "number" && !burned.has(m.id);
      return JSON.stringify(dedupeChat([...list(old).filter(valid), ...list(inc).filter(valid)]));
    }
    if (isObj(inc) && isObj(old)) return JSON.stringify({ ...record(inc), ...old });
    return cur === null ? raw : null;
  }

  for (const k of Object.keys(src)) {
    const raw = get(k);
    if (raw === null || !allowed(k, me, rooms)) {
      res.skipped++;
      continue;
    }
    try {
      const cur = store.getItem(k);
      const next = await merge(k, raw, cur);
      if (next !== null && next !== cur) {
        store.setItem(k, next);
        res.keys++;
      }
    } catch (e) {
      console.warn("[Backup] Skipped", k, e);
      res.skipped++;
    }
  }
  return res;
}
