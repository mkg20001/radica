// Pure Messenger formatting helpers (moved from messengerChat.ts, TASK-050).
import { AI_REPORTERS, type PrivateRoom } from "./types.ts";
import { roomBridges } from "./bridge.ts";
import { triggerRowBurnAnimation } from "./conversationState.ts";

export const PALETTE_KEY = "radica_messenger_palette";

const CLOCK_FMT = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
const SHORT_WEEKDAY_FMT = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short" });
const LONG_DATE_FMT = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long" });
const LONG_DATE_YEAR_FMT = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", year: "numeric" });

const SENDER_COLORS = ["#2d7a47", "#9a5b13", "#2b6cb0", "#805ad5", "#b83280", "#c05621"];
export const GARDENER_PK = AI_REPORTERS[0]?.toLowerCase() ?? "";
export const isRoomGardenerActive = (r: PrivateRoom | null | undefined): boolean =>
  !!r && !r.river && !r.is_channel && !!GARDENER_PK && r.members.some((m) => m.toLowerCase() === GARDENER_PK);
export const isRoomBridged = (r: PrivateRoom | null | undefined): boolean => !!r && !r.river && !r.is_channel && roomBridges(r).length > 0;
export const BRIDGE_NOTICE =
  "A bridge is a member of this group: it reads messages in clear and copies them to a Matrix room (and every network bridged to it) or a Telegram group, where Matrix servers or Telegram can read them.";
export function senderColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return SENDER_COLORS[Math.abs(h) % SENDER_COLORS.length];
}

export function makeMonogram(label: string): string {
  const clean = label.replace(/^#?r\//i, "").trim();
  if (!clean) return "RM";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

export function formatInboxTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return CLOCK_FMT.format(d);
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return "Yesterday";
  }
  const diffDays = Math.floor((now.getTime() - ts) / (24 * 60 * 60 * 1000));
  if (diffDays < 7) {
    return SHORT_WEEKDAY_FMT.format(d);
  }
  return SHORT_DATE_FMT.format(d);
}

export function formatDateSeparator(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.getFullYear() !== now.getFullYear() ? LONG_DATE_YEAR_FMT.format(d) : LONG_DATE_FMT.format(d);
}

export function formatClock(ts: number): string {
  return CLOCK_FMT.format(new Date(ts));
}

/** The html each thread row was built from: a row is rebuilt only when it changes. */
const rowSrc = new WeakMap<Element, string>();

/** Redraw the thread by row key: unchanged rows stay (media, focus, scroll), changed ones are rebuilt, gone ones leave
 *  (a timed message that burned plays its animation first). True when the DOM changed. */
export function reconcileRows(container: HTMLElement, items: { key: string; html: string }[]): boolean {
  const old = new Map<string, Element>();
  let changed = false;
  for (const n of Array.from(container.children) as HTMLElement[]) {
    const k = n.dataset.rowKey;
    if (k) old.set(k, n);
    else {
      n.remove();
      changed = true;
    }
  }
  const keep = new Set<Element>();
  let cursor: Element | null = container.firstElementChild;
  for (const { key, html } of items) {
    let el = old.get(key);
    if (!el || rowSrc.get(el) !== html) {
      const tpl = document.createElement("template");
      tpl.innerHTML = html.trim();
      el = tpl.content.firstElementChild!;
      (el as HTMLElement).dataset.rowKey = key;
      rowSrc.set(el, html);
      changed = true;
    }
    keep.add(el);
    if (el === cursor) cursor = cursor.nextElementSibling;
    else {
      container.insertBefore(el, cursor);
      changed = true;
    }
  }
  const nextKeys = new Set(items.map((i) => i.key));
  for (const [key, n] of old) {
    if (!keep.has(n)) {
      const row = n as HTMLElement;
      // rebuilt (a timed message's countdown changes its html on every draw): the new row stands in, the old one goes.
      // Kept here, it showed the message once more on every redraw.
      if (nextKeys.has(key)) {
        n.remove();
        changed = true;
        continue;
      }
      if (row.dataset?.burning) {
        continue;
      }
      // only a message whose time is up burns; one leaving because another conversation opened just goes
      const burnAt = Number(row.querySelector?.<HTMLElement>("[data-burn-at]")?.dataset.burnAt ?? NaN);
      if (burnAt && burnAt <= Date.now() + 1000) {
        triggerRowBurnAnimation(row);
        continue;
      }
      n.remove();
      changed = true;
    }
  }
  return changed;
}
