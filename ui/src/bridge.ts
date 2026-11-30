// Matrix bridge view helpers for room chat (TASK-026). Pure: no DOM, no network.
import { parseRelay, skipOutbound, type RelayLine } from "../../shared/bridge.js";
import type { ModerationPolicy } from "./moderationPolicy.ts";
import type { ChatMessage, PrivateRoom } from "./types.ts";

/** Bridge keys of the room (`room_bridge` members). */
export function roomBridges(room: Pick<PrivateRoom, "bridges"> | null | undefined): string[] {
  return Object.keys(room?.bridges ?? {});
}

/** True when `pk` is a bridge of the room. */
export function isBridgeSender(room: Pick<PrivateRoom, "bridges"> | null | undefined, pk: string): boolean {
  return skipOutbound(pk, room?.bridges);
}

/** `{net, name, text}` for a relay line posted by a bridge of the room; null otherwise (a member cannot pose as a Matrix user). */
export function bridgedView(msg: Pick<ChatMessage, "sender" | "text">, room: Pick<PrivateRoom, "bridges"> | null | undefined): RelayLine | null {
  return isBridgeSender(room, msg.sender) ? parseRelay(msg.text) : null;
}

/**
 * Layer 2 room chat filter: hidden/blocked authors (hiding a bridge hides all it relays), curator-reported
 * `<sender>:<msgId>` and AI-held targets. The reader always sees their own messages.
 */
export function isRoomMessageHidden(
  msg: Pick<ChatMessage, "id" | "sender">,
  _room: Pick<PrivateRoom, "bridges"> | null | undefined,
  opts: { policy: Pick<ModerationPolicy, "isAuthorHidden" | "isTargetReported">; held?: Set<string>; me?: string | null },
): boolean {
  if (opts.me && msg.sender === opts.me) return false;
  const target = `${msg.sender}:${msg.id}`;
  return opts.policy.isAuthorHidden(msg.sender) || opts.policy.isTargetReported(target) || Boolean(opts.held?.has(target));
}

/** `bridgedView` as `{name, text}`, run through `mask` (the reader's bad-word masking, layer 1) when given; null for non-bridge senders. */
export function maskedRelay(
  msg: Pick<ChatMessage, "sender" | "text">,
  room: Pick<PrivateRoom, "bridges"> | null | undefined,
  mask?: ((s: string) => string) | null,
): { name: string; text: string } | null {
  const v = bridgedView(msg, room);
  if (!v) return null;
  return mask ? { name: mask(v.name), text: mask(v.text) } : { name: v.name, text: v.text };
}

/** Name shown for a bridge of the room (member list, its own announcement). */
export const BRIDGE_NAME = "Matrix bridge";

/** `BRIDGE_NAME` when `pk` is a bridge of the room (any case), else `fallback`. */
export function bridgeDisplayName(room: Pick<PrivateRoom, "bridges"> | null | undefined, pk: string, fallback: string): string {
  return isBridgeSender(room, pk) ? BRIDGE_NAME : fallback;
}
