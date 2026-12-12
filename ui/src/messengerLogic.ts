import { sha256 } from "@noble/hashes/sha2.js";
import type { ChatMessage } from "./types.ts";

export interface PreviewItem {
  text: string;
  sender: string;
  timestamp: number;
  optimistic?: boolean;
  id?: string;
}

const enc = new TextEncoder();

/** Closed-room preview hydration must skip community rooms, secret chats, the currently open room, and unchanged stamps. */
export function shouldHydratePreview(opts: {
  type: "dm" | "priv" | "comm" | "secret";
  roomId: string;
  openRoomId: string | null;
  stamp: number;
  lastHydratedStamp: number | undefined;
}): boolean {
  if (opts.type === "comm" || opts.type === "secret") return false;
  if (opts.openRoomId && opts.roomId === opts.openRoomId) return false;
  if (!opts.stamp || opts.lastHydratedStamp === opts.stamp) return false;
  return true;
}

/** Never overwrite a newer or pending optimistic preview with an older stored message. */
export function shouldUpdateCachedPreview(prev: PreviewItem | undefined, next: PreviewItem): boolean {
  if (!prev) return true;
  if (next.timestamp > prev.timestamp) return true;
  if (next.timestamp < prev.timestamp) return false;
  if (prev.optimistic && !next.optimistic) return true;
  if (!prev.optimistic && next.optimistic) return false;
  return prev.text !== next.text;
}

/** Deterministic SHA-256 Signal-style 60-digit safety number (12 blocks of 5 digits) over sorted Ed25519/room keys. */
export function computeSafetyBlocks(myPubkey: string, targetMaterial: string): string[] {
  const canonical = [myPubkey.toLowerCase(), targetMaterial.toLowerCase()].sort().join(":");
  const d1 = sha256(enc.encode(`radica-e2ee-v1:a:${canonical}`));
  const d2 = sha256(enc.encode(`radica-e2ee-v1:b:${canonical}`));
  const buf = new Uint8Array(64);
  buf.set(d1, 0);
  buf.set(d2, 32);
  const blocks: string[] = [];
  for (let i = 0; i < 12; i++) {
    const off = i * 5;
    const val =
      ((buf[off] * 0x100000000 +
        ((buf[off + 1] << 24) >>> 0) +
        (buf[off + 2] << 16) +
        (buf[off + 3] << 8) +
        buf[off + 4]) >>>
        0) %
      100000;
    blocks.push(String(val).padStart(5, "0"));
  }
  return blocks;
}

/** Whether a user has posting permissions in a room (channels allow owner/mods only). */
export function canPostInRoom(opts: {
  isChannel?: boolean;
  creator?: string;
  moderators?: string[];
  userPubkey: string;
}): boolean {
  if (!opts.isChannel) return true;
  if (!opts.userPubkey) return false;
  if (opts.creator === opts.userPubkey) return true;
  if (opts.moderators?.includes(opts.userPubkey)) return true;
  return false;
}

/** Group room join log entries occurring within 5 minutes into River-style system join events. */
export function computeLogJoins(roomId: string, entries: { author: string; ts: number; body: string }[]): ChatMessage[] {
  const joins: { author: string; ts: number }[] = [];
  for (const e of entries) {
    try {
      const b = JSON.parse(e.body);
      if ((b.type === "community_join" || b.type === "room_join") && (b.community_id === roomId || b.roomId === roomId || `comm_${b.community_id}` === roomId)) {
        joins.push({ author: e.author, ts: e.ts });
      }
    } catch {}
  }
  if (!joins.length) return [];
  joins.sort((a, b) => a.ts - b.ts);
  const grouped: { authors: string[]; ts: number }[] = [];
  for (const j of joins) {
    const last = grouped[grouped.length - 1];
    if (last && j.ts - last.ts <= 5 * 60 * 1000) {
      if (!last.authors.includes(j.author)) last.authors.push(j.author);
    } else {
      grouped.push({ authors: [j.author], ts: j.ts });
    }
  }
  return grouped.map((g) => ({
    id: `join_${g.authors[0]}_${g.ts}`,
    room_id: roomId,
    sender: g.authors[0],
    join_members: g.authors,
    text: "",
    timestamp: g.ts,
    sig: "",
    system_event: "join" as const,
  }));
}

/** Format River-style join announcement: "A joined", "A and B joined", or "N people joined". */
export function formatJoinNotice(members: string[], me: string, getDisplayName: (pk: string) => string): string {
  const names = members.map((pk) => (pk === me ? "You" : getDisplayName(pk)));
  if (names.length === 1) return `${names[0]} joined`;
  if (names.length === 2) return `${names[0]} and ${names[1]} joined`;
  if (names.length <= 4) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} joined`;
  return `${names.length} people joined`;
}


export interface RoomMeta {
  lastTs: number;
  lastSender: string;
  lastId: string;
  rawText: string;
  count: number;
  optimistic: boolean;
}

/** What a room's stored messages (`raw`, the JSON as stored) say about its last one; those up to `cleared` are hidden. */
export function roomMetaOf(raw: string | null, cleared: number): RoomMeta {
  const none = { lastTs: 0, lastSender: "", lastId: "", rawText: "", count: 0, optimistic: false };
  try {
    const visible = (raw ? (JSON.parse(raw) as ChatMessage[]) : []).filter((m) => m.timestamp > cleared);
    const last = visible[visible.length - 1];
    if (!last) return none;
    return {
      lastTs: last.timestamp || 0,
      lastSender: last.sender || "",
      lastId: last.id || "",
      rawText: last.text || "",
      count: visible.length,
      optimistic: last.id.startsWith("msg_opt_"),
    };
  } catch {
    return none;
  }
}

/** Last message the `hidden` predicate lets through, walking back past hidden ones. */
export function lastVisibleMessage<T extends { id: string; sender: string }>(msgs: T[], hidden: (m: T) => boolean): T | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) if (!hidden(msgs[i])) return msgs[i];
  return undefined;
}

/** Whether a cached inbox preview may still be shown: not hidden, and current or the previous visible message before a hidden stored last. */
// shortcut: unhiding a message that sits between the cached preview and a still-hidden last one is not detected until reload or a new message; upgrade with a moderation-state stamp if it matters.
export function cachedPreviewUsable(
  cached: PreviewItem | undefined,
  meta: RoomMeta,
  hidden: (sender: string, id: string) => boolean,
): boolean {
  if (!cached || hidden(cached.sender, cached.id ?? "")) return false;
  if (cached.timestamp >= meta.lastTs) return true;
  return !!meta.lastId && hidden(meta.lastSender, meta.lastId);
}

/** Elements whose touch interactions must not trigger mobile stage back navigation */
export const STAGE_SWIPE_IGNORED_SELECTOR =
  ".rm-msg-row, .rm-composer-outer, .rm-pinned-bar, input, textarea, select, pre, code, .carousel-track, audio, video";

/** Whether a touch swipe qualifies for returning back to inbox on mobile. */
export function isStageBackSwipe(opts: {
  dx: number;
  dy: number;
  dt: number;
  isIgnoredTarget?: boolean;
}): boolean {
  if (opts.isIgnoredTarget) return false;
  return opts.dx > 76 && opts.dy < 48 && opts.dx > opts.dy * 1.8 && opts.dt < 550;
}

export type MessageSwipePhase = "pending" | "horizontal";

/**
 * Classifies a touchmove step for swipe-to-reply on chat messages so vertical
 * or slightly diagonal scrolling cancels immediately without mutating row transforms.
 */
export function resolveMessageSwipeStep(opts: {
  phase: MessageSwipePhase;
  dx: number;
  dy: number;
  maxOffset?: number;
}): { phase: MessageSwipePhase; offset: number } | null {
  const { phase, dx, dy, maxOffset = 80 } = opts;
  const absDy = Math.abs(dy);
  if (absDy > 30 || dx < -6) return null;

  if (phase === "pending") {
    if (absDy > 10) return null;
    const absDx = Math.abs(dx);
    if (absDy >= absDx && Math.hypot(dx, dy) > 8) return null;
    if (dx >= 12 && dx > absDy * 1.6) {
      return { phase: "horizontal", offset: Math.min(dx, maxOffset) };
    }
    return { phase: "pending", offset: 0 };
  }

  return { phase: "horizontal", offset: Math.max(0, Math.min(dx, maxOffset)) };
}

/**
 * Decides whether `renderThread` should adjust `scrollTop` after reconciling rows.
 * Skips redundant writes when rows did not change or while the user is actively
 * touching/scrolling (preserving native mobile momentum).
 */
export function resolveThreadScrollAction(opts: {
  scrollToBottom: boolean;
  switchedConv: boolean;
  rowsChanged: boolean;
  wasNearBottom: boolean;
  isUserScrolling: boolean;
}): "bottom" | "preserve" | "none" {
  if (opts.scrollToBottom || opts.switchedConv) return "bottom";
  if (!opts.rowsChanged || opts.isUserScrolling) return "none";
  return opts.wasNearBottom ? "bottom" : "preserve";
}

/**
 * Defers background DOM re-renders while the user is actively touching or
 * coasting in momentum scroll so native mobile scrolling is not interrupted.
 */
export function shouldDeferBackgroundRender(args: {
  isTouching: boolean;
  isMomentum: boolean;
  forceImmediate: boolean;
}): boolean {
  return !args.forceImmediate && (args.isTouching || args.isMomentum);
}

/** An unterminated "@name" right before the caret, if any: "@" at the string's start or after whitespace, with no
 *  space typed yet after it. Returns the "@"'s index (to replace from) and the partial name typed so far. */
export function detectMentionTrigger(textBeforeCaret: string): { at: number; query: string } | null {
  const m = /(?:^|\s)@([a-zA-Z0-9_]{0,24})$/.exec(textBeforeCaret);
  return m ? { at: textBeforeCaret.length - m[1].length - 1, query: m[1] } : null;
}

/** The mention candidates whose display name or handle contains `query` (case-insensitive), nearest-typed-first order kept, capped. */
export function filterMentionCandidates<T extends { name: string; handle?: string }>(candidates: T[], query: string, limit = 8): T[] {
  const q = query.toLowerCase();
  return candidates.filter((c) => c.name.toLowerCase().includes(q) || (c.handle && c.handle.toLowerCase().includes(q))).slice(0, limit);
}


/** The New Conversation contact list for query `q`: an empty query hides blocked / hidden peers (they show only on an
 *  explicit search); otherwise a case-insensitive substring of name, key, persona, or handle (a leading "@" ignored). */
export function filterContactPeers(
  peers: string[],
  q: string,
  info: (pk: string) => { name: string; handle?: string; persona: string; blocked: boolean },
): string[] {
  const query = q.trim().toLowerCase();
  const cleanQ = query.replace(/^@/, "");
  return peers.filter((pk) => {
    const i = info(pk);
    if (!query) return !i.blocked;
    return i.name.toLowerCase().includes(query) || pk.toLowerCase().includes(query) || i.persona.toLowerCase().includes(query) || (i.handle?.toLowerCase() || "").includes(cleanQ);
  });
}

/** Where the "N unread messages" pill goes: before the first message from someone else newer than `since` (the rule
 *  of `freenet.unreadCount`), with how many such messages follow; room events (join/leave) never count. */
export function unreadSeparatorAt(
  msgs: { sender: string; timestamp: number; system_event?: string }[],
  me: string,
  since: number | undefined,
): { index: number; count: number } | null {
  if (since === undefined) return null;
  let index = -1;
  let count = 0;
  msgs.forEach((m, i) => {
    if (m.sender === me || m.system_event || m.timestamp <= since) return;
    if (index < 0) index = i;
    count++;
  });
  return index < 0 ? null : { index, count };
}

/** Whether this key press belongs to an IME that is composing a word (CJK, accents). Safari ends the composition before
 *  the keydown that confirms it, so there only keyCode 229 tells. */
export function imeComposing(e: { isComposing: boolean; keyCode?: number }): boolean {
  return e.isComposing || e.keyCode === 229;
}

/** Whether Enter in the composer sends. Shift+Enter is always a new line; Enter while an IME is composing only
 *  confirms the word. On a coarse primary pointer (phone, tablet)
 *  Enter is a new line and only the send button sends, like WhatsApp/Telegram: soft keyboards have no Shift+Enter.
 *  Touch laptops with a trackpad keep Enter = send. */
export function enterSends(
  e: { key: string; shiftKey: boolean; isComposing: boolean; keyCode?: number },
  coarsePointer: boolean
): boolean {
  return e.key === "Enter" && !e.shiftKey && !imeComposing(e) && !coarsePointer;
}
