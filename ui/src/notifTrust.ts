import { isRoomMessageHidden } from "./bridge.ts";
import type { ModerationPolicy } from "./moderationPolicy.ts";
import type { ChatMessage, NotificationItem, PrivateRoom } from "./types.ts";

/**
 * Activity notifications come from an inbox anyone can write to, so a stranger (or a script) can fill it. Those from people
 * I trust stay as they are; the rest go under "Others": listed, but they neither light the bell nor the tab title.
 */
export function splitNotifs<T>(list: T[], known: (n: T) => boolean): { main: T[]; others: T[] } {
  const main: T[] = [];
  const others: T[] = [];
  for (const n of list) (known(n) ? main : others).push(n);
  return { main, others };
}

const ROOM_NOTIF_TEXT = "sent a message in an encrypted Private Room";
const CHANNEL_NOTIF_TEXT = "posted an update in a Broadcast Channel";
const ROOM_CHAT_NOTIF_TEXTS = new Set([ROOM_NOTIF_TEXT, CHANNEL_NOTIF_TEXT]);
const LEGACY_ROOM_PAIR_WINDOW_MS = 60_000;
const COMMENT_DEDUPE_WINDOW_MS = 5000;

/** Notification body text for a Private Room or Broadcast Channel message. */
export function roomChatNotifText(isChannel?: boolean): string {
  return isChannel ? CHANNEL_NOTIF_TEXT : ROOM_NOTIF_TEXT;
}

/** True for legacy per-message room chat `notif` entries written to `inbox/<member>` rather than synced from `room/<id>`. */
export function isLegacyRoomMessageNotif(
  item: Pick<NotificationItem, "type" | "text" | "linkRoomId"> & { id?: string },
): boolean {
  return (
    item.type === "chat" &&
    Boolean(item.linkRoomId) &&
    !item.id?.startsWith("prmsg_") &&
    ROOM_CHAT_NOTIF_TEXTS.has(item.text)
  );
}

/** Merge room/conversation read-mark maps using `Math.max` per room key, ignoring non-finite or non-positive values. */
export function mergeReadMarks(
  ...sources: Array<Record<string, number> | null | undefined>
): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const src of sources) {
    if (!src) continue;
    for (const [roomId, ts] of Object.entries(src)) {
      if (!roomId || typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) continue;
      merged[roomId] = Math.max(merged[roomId] ?? 0, ts);
    }
  }
  return merged;
}

function isSamePostOrCommentNotif(a: NotificationItem, b: NotificationItem): boolean {
  if (!a.linkPostId || a.linkPostId !== b.linkPostId || a.from !== b.from) return false;
  if (a.linkCommentId && b.linkCommentId) return a.linkCommentId === b.linkCommentId;
  return Math.abs(a.timestamp - b.timestamp) < COMMENT_DEDUPE_WINDOW_MS;
}

/** Whether `candidate` should be stored given `existing` notifications (drops legacy room chat notifs and duplicates). */
export function shouldStoreNotification(
  existing: readonly NotificationItem[],
  candidate: NotificationItem,
): boolean {
  if (isLegacyRoomMessageNotif(candidate)) return false;
  return !existing.some((n) => n.id === candidate.id || isSamePostOrCommentNotif(n, candidate));
}

/** Collapse duplicate IDs, duplicate comment notifications, and legacy `n_...` + `prmsg_...` pairs (preserving read status). */
export function dedupeNotifications(list: readonly NotificationItem[]): NotificationItem[] {
  const kept: NotificationItem[] = [];
  for (const item of list) {
    const match = kept.find((n) => n.id === item.id || isSamePostOrCommentNotif(n, item));
    if (match) {
      match.read = match.read || item.read;
      if (!match.linkCommentId && item.linkCommentId) match.linkCommentId = item.linkCommentId;
      continue;
    }
    kept.push({ ...item });
  }

  const prmsgs = kept.filter((n) => n.id.startsWith("prmsg_") && Boolean(n.linkRoomId));
  const legacies = kept.filter((n) => isLegacyRoomMessageNotif(n));
  if (prmsgs.length === 0 || legacies.length === 0) return kept;

  const pairs: Array<{ legacy: NotificationItem; prmsg: NotificationItem; diff: number }> = [];
  for (const legacy of legacies) {
    for (const prmsg of prmsgs) {
      if (prmsg.linkRoomId === legacy.linkRoomId && prmsg.from === legacy.from) {
        const diff = Math.abs(prmsg.timestamp - legacy.timestamp);
        if (diff <= LEGACY_ROOM_PAIR_WINDOW_MS) pairs.push({ legacy, prmsg, diff });
      }
    }
  }
  pairs.sort((a, b) => a.diff - b.diff);

  const dropped = new Set<NotificationItem>();
  const pairedPrmsgs = new Set<NotificationItem>();
  for (const { legacy, prmsg } of pairs) {
    if (dropped.has(legacy) || pairedPrmsgs.has(prmsg)) continue;
    prmsg.read = prmsg.read || legacy.read;
    dropped.add(legacy);
    pairedPrmsgs.add(prmsg);
  }
  return dropped.size === 0 ? kept : kept.filter((n) => !dropped.has(n));
}

/** Filter room messages eligible to produce Activity notifications (excludes joins, own/old messages, and Layer-2 hidden items). */
export function filterRoomMessagesForNotifs(
  messages: readonly ChatMessage[],
  opts: {
    me: string;
    lastSeen: number;
    room: Pick<PrivateRoom, "bridges"> | null | undefined;
    policy: Pick<ModerationPolicy, "isAuthorHidden" | "isTargetReported">;
    held?: Set<string>;
  },
): ChatMessage[] {
  return messages.filter(
    (m) =>
      !m.system_event &&
      Boolean(m.sender) &&
      m.sender !== opts.me &&
      m.timestamp > opts.lastSeen &&
      !isRoomMessageHidden(m, opts.room, { policy: opts.policy, held: opts.held, me: opts.me }),
  );
}
