// Pure relay decisions for the Matrix bridge (tasks/026-matrix-bridge.md): what to forward each way, the persisted
// state shape, the retry queue and rate limits. No IO, no clock: callers pass `now`, entries, sync views and keys.
import { orderedEntries } from "../../shared/roomFold.js";
import { matrixToRadica, parseRelay, skipOutbound } from "../../shared/bridge.js";
import { redactedId } from "./matrix.js";

// shortcut: a Radica message that reaches the node more than LATE_MS after the last one sent is not relayed; raise it if logs lag more.
export const LATE_MS = 10 * 60_000;
export const SEEN_MAX = 2000;
export const MAP_MAX = 2000;
export const QUEUE_MAX = 5000;
export const ANNOUNCEMENT =
  "🌉 This group is bridged to Matrix. The bridge reads messages in clear and posts them to a Matrix room; remove the bridge member to stop it.";

const norm = (s) => (typeof s === "string" ? s.toLowerCase() : "");

/**
 * Persisted state (`DATA_DIR/bridge.json`), normalized from whatever was on disk:
 * `{since, rooms: {[radicaRoomId]: RoomState}, queue: QueueItem[]}`.
 * RoomState: `{floor, cursor, seen: msgId[], mx2rad: {eventId: msgId}, announced, keyProof}`.
 * QueueItem (Matrix -> Radica, not yet appended): `{room, eventId, text}` or `{room, eventId, del: msgId}`.
 */
export function normalizeState(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const rooms = {};
  for (const [id, r] of Object.entries(s.rooms && typeof s.rooms === "object" ? s.rooms : {})) {
    if (!r || typeof r !== "object" || !Number.isFinite(r.floor)) continue;
    rooms[id] = {
      floor: r.floor,
      cursor: Number.isFinite(r.cursor) ? r.cursor : r.floor,
      seen: Array.isArray(r.seen) ? r.seen.filter((x) => typeof x === "string").slice(-SEEN_MAX) : [],
      mx2rad: r.mx2rad && typeof r.mx2rad === "object" ? { ...r.mx2rad } : {},
      announced: r.announced === true,
      keyProof: typeof r.keyProof === "string" ? r.keyProof : "",
    };
  }
  const queue = (Array.isArray(s.queue) ? s.queue : []).filter(
    (q) => q && typeof q.room === "string" && typeof q.eventId === "string" && (typeof q.text === "string" || typeof q.del === "string"),
  );
  return { since: typeof s.since === "string" ? s.since : null, rooms, queue };
}

/** The room's state, created on first use with `floor = cursor = now`: nothing older is relayed either way (no backfill). */
export function roomState(state, roomId, now) {
  return (state.rooms[roomId] ??= { floor: now, cursor: now, seen: [], mx2rad: {}, announced: false, keyProof: "" });
}

/** Why the bridge must not relay this folded room ("" = bridge it). Owner consent = `room.bridges[me]`. */
export function inactiveReason(room, me) {
  if (!room) return "room not found";
  if (room.river || room.is_channel) return "not a native group";
  if (!(room.members ?? []).includes(me)) return "the bridge is not a member (never added, or removed)";
  if (!room.bridges?.[me]) return "no room_bridge from the group owner or a moderator";
  return "";
}

/**
 * Radica -> Matrix: chat messages of `room/<id>` to send, oldest first (`send: [{id, sender, text, ts}]`, `text` still sealed),
 * and ids to mark seen without sending (`skip`): this bridge's own messages (loop guard), non-members,
 * messages deleted by their sender or a moderator. Messages before `floor`, or older than `cursor - LATE_MS`, are ignored.
 * Another bridge's messages are sent with `bridged: true`: the caller passes them through `crossRelay`.
 */
export function selectOutbound(entries, room, rs, me, now) {
  const mods = new Set([norm(room.creator), ...(room.moderators ?? []).map(norm)]);
  const parsed = [];
  for (const e of orderedEntries(entries)) {
    try { parsed.push({ e, b: JSON.parse(e?.body) }); } catch {}
  }
  const deleted = new Set();
  for (const { e, b } of parsed) {
    if (b?.type !== "chat_delete" || b.roomId !== room.id || typeof b.messageId !== "string") continue;
    const a = norm(e.author);
    deleted.add(`${b.messageId}:${a}`);
    if (mods.has(a)) deleted.add(b.messageId);
  }
  const seen = new Set(rs.seen);
  const send = [];
  const skip = [];
  for (const { e, b } of parsed) {
    const m = b?.message;
    const sender = norm(m?.sender);
    if (b?.type !== "chat" || !m || sender !== norm(e.author) || m.room_id !== room.id || typeof m.id !== "string" || typeof m.text !== "string") continue;
    if (seen.has(m.id)) continue;
    // Sender clocks are not trusted: a future timestamp must not push the cursor past later messages.
    const ts = Math.min(Number(m.timestamp) || Number(e.ts) || 0, now);
    if (ts < rs.floor || ts <= rs.cursor - LATE_MS) continue;
    if (sender === me || !(room.members ?? []).includes(sender) || deleted.has(m.id) || deleted.has(`${m.id}:${sender}`)) {
      skip.push(m.id);
      continue;
    }
    send.push({ id: m.id, sender, text: m.text, ts, ...(skipOutbound(sender, room.bridges) && { bridged: true }) });
  }
  send.sort((x, y) => x.ts - y.ts || (x.id < y.id ? -1 : 1));
  return { send, skip };
}

/**
 * Another bridge's plaintext -> `{name, text}` to forward on network `label`, or null: not a relay line (announcement),
 * from this same network, or already cross-forwarded once (echo through a third relay would loop forever).
 */
export function crossRelay(plain, label) {
  const p = parseRelay(plain);
  if (!p || p.net === label.toLowerCase() || /\((?:Matrix|Telegram)\): /.test(p.text)) return null;
  const suffix = p.net === "telegram" ? " (Telegram)" : " (Matrix)";
  // 53 + suffix stays within the 64 cap of `cleanName`, so the network is never cut off.
  return { name: Array.from(p.name).slice(0, 53).join("") + suffix, text: p.text };
}

const pushSeen = (rs, id) => {
  if (!rs.seen.includes(id)) rs.seen.push(id);
  if (rs.seen.length > SEEN_MAX) rs.seen.splice(0, rs.seen.length - SEEN_MAX);
};
/** After the homeserver accepted the message (200): never send it again, move the cursor. */
export function markSent(rs, msg) {
  pushSeen(rs, msg.id);
  rs.cursor = Math.max(rs.cursor, msg.ts);
}
/** A message that will never be sent (guarded, deleted, unreadable, refused): remember it, cursor unchanged. */
export const markSkipped = (rs, id) => pushSeen(rs, id);

/** Remember which Radica message relayed a Matrix event, so its redaction can delete it. */
export function remember(rs, eventId, msgId) {
  rs.mx2rad[eventId] = msgId;
  const keys = Object.keys(rs.mx2rad);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAP_MAX))) delete rs.mx2rad[k];
}

/**
 * Matrix -> Radica: one bridged room's `roomEvents()` view -> queue items. Events before `floor` are dropped (no backfill),
 * already relayed ones too; guards (own mxid, `org.radica.bridge`, m.notice, edits) are in `matrixToRadica`.
 * Redactions come out as `{room, redacts}` and are resolved by `enqueue`.
 */
export function planInbound(view, rs, botMxid, roomId, toRadica = matrixToRadica) {
  const out = [];
  for (const ev of view?.events ?? []) {
    if (typeof ev?.event_id !== "string" || Number(ev.origin_server_ts ?? 0) < rs.floor) continue;
    if (ev.type === "m.room.redaction") {
      const t = redactedId(ev);
      if (typeof t === "string") out.push({ room: roomId, redacts: t });
      continue;
    }
    if (rs.mx2rad[ev.event_id]) continue;
    const text = toRadica(ev, botMxid, view.names?.[ev.sender]);
    if (text) out.push({ room: roomId, eventId: ev.event_id, text });
  }
  return out;
}

/**
 * Add planned items to `state.queue`. A redaction of a still-queued event drops it; of a relayed one queues
 * `{del: msgId}` (-> `chat_delete`); of anything else is ignored. Duplicates are skipped.
 * Returns how many of the oldest items were dropped to keep the queue under QUEUE_MAX.
 */
export function enqueue(state, items) {
  for (const it of items) {
    if (it.redacts) {
      const i = state.queue.findIndex((q) => q.room === it.room && q.eventId === it.redacts && typeof q.text === "string");
      if (i >= 0) { state.queue.splice(i, 1); continue; }
      const msgId = state.rooms[it.room]?.mx2rad?.[it.redacts];
      if (msgId && !state.queue.some((q) => q.del === msgId)) state.queue.push({ room: it.room, eventId: it.redacts, del: msgId });
    } else if (!state.queue.some((q) => q.eventId === it.eventId && typeof q.text === "string")) {
      state.queue.push(it);
    }
  }
  const over = Math.max(0, state.queue.length - QUEUE_MAX);
  state.queue.splice(0, over);
  return over;
}

/** Matrix room ids the bot left or was removed from in this /sync (they move from `rooms.join` to `rooms.leave`). */
export const leftRooms = (sync) => Object.keys(sync?.rooms?.leave ?? {});

/** Token bucket, `perMin` per minute with a burst of `perMin`. `buckets` is a Map; true = go. */
export function takeToken(buckets, key, perMin, now) {
  let b = buckets.get(key);
  if (!b) buckets.set(key, (b = { tokens: perMin, at: now }));
  b.tokens = Math.min(perMin, b.tokens + ((now - b.at) * perMin) / 60_000);
  b.at = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
