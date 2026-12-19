// Fediverse inbox → feed cards and Activity (TASK-105, Plan §3). Pure and DOM-free: everything here works on the
// parsed inbox (`fedlinkWire.parseInbox`), the claimed account (`OwnedAccount`) and my outboxes (`fedlink.ts`
// `DeviceOutbox`), so tests run it without a node or a browser.
//
// - A `note` without `reply_to` from an account I follow becomes a `FediItem` (a fediverse card in the home feed).
//   Without `reply_to` from an account I do not follow it is a mention (Activity), never a card.
// - `note` with `reply_to`, `like`, `boost`, `followed` become Activity items (`NotificationItem`).
// - The bridge rewrites entries in place (remote edits and deletes), so callers rebuild from the whole log every time
//   the inbox version changes; nothing here merges into old results.
// - Remote HTML is never inserted as HTML: `fediHtmlToText` turns it into plain text (the UI escapes and linkifies).
// - Moderation layer 2 is keyed by `fediKeys.ts` (`fediAuthorKey`, `fediTarget`), layer 1 masking by an injected
//   `mask` (the reader's `maskProfanity` when `MASK_BAD_WORDS_KEY` is on), pictures by `fediMediaVerdict` after the
//   UI ran `analyzeImageFile` on what `fetchFediMedia` returned.
import type { Actor, InboxEntry, OutboxItem, OwnedAccount } from "./fedlinkWire.ts";
import type { DeviceOutbox } from "./fedlink.ts";
import type { NotificationItem } from "./types.ts";
import type { ModerationPolicy } from "./moderationPolicy.ts";
import { fediAuthorKey, fediTarget } from "./fediKeys.ts";
import { NSFW_BLOCK, NSFW_SENSITIVE } from "./moderation.ts";

// ---------------------------------------------------------------- limits

/** Newest fediverse cards kept for the feed. */
export const FEDI_FEED_MAX = 200;
/** Longest card text (characters); longer text is cut with an ellipsis. */
export const MAX_FEDI_TEXT = 10_000;
/** Longest content warning. */
export const MAX_FEDI_SUMMARY = 500;
/** Longest alt text of an attachment. */
export const MAX_FEDI_ALT = 1_500;
/** Longest display name. */
export const MAX_FEDI_NAME = 200;
/** Largest remote picture fetched (bytes). */
export const FEDI_MEDIA_MAX_BYTES = 8 * 1024 * 1024;
/** How far a note's `published` may lie after the bridge's entry time before the entry time is used instead (s). */
export const FEDI_FUTURE_SKEW_SEC = 600;
/** Activity snippet length. */
const SNIPPET = 80;
/** Longest input the HTML reader looks at (characters). */
const MAX_HTML_IN = 200_000;

// ---------------------------------------------------------------- text

// C0/C1 controls except tab and newline, and bidi overrides/isolates (text spoofing); zero-width chars are left alone.
const STRIP_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shy: "", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", sbquo: "‚", bdquo: "„", bull: "•",
  middot: "·", copy: "©", reg: "®", trade: "™", deg: "°", times: "×", divide: "÷", euro: "€", pound: "£",
  yen: "¥", cent: "¢", sect: "§", para: "¶", zwj: "‍", zwnj: "‌", ensp: " ", emsp: " ", thinsp: " ",
};
// Named references the HTML spec also reads without the trailing `;` (the ones that matter for text).
const LEGACY = new Set(["amp", "lt", "gt", "quot", "nbsp", "copy", "reg"]);

/** Decode HTML character references (`&amp;`, `&#39;`, `&#x1F600;`, the common named ones). Unknown names stay as
 *  they are; code points that are not characters become U+FFFD. The result is plain text: escape it before showing. */
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#[0-9]{1,8}|#[xX][0-9a-fA-F]{1,7}|[A-Za-z][A-Za-z0-9]{1,31})(;?)/g, (whole, ref: string, semi: string) => {
    if (ref[0] === "#") {
      const cp = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "�";
      return String.fromCodePoint(cp);
    }
    const name = ref;
    if (Object.prototype.hasOwnProperty.call(NAMED, name) && (semi || LEGACY.has(name))) return NAMED[name];
    return whole;
  });
}

/** Clean plain text: controls (but tab and newline) and bidi overrides dropped, cut to `max` characters. */
export function cleanText(s: string, max: number): string {
  const t = s.replace(STRIP_RE, "");
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

/** One-line plain text of a tag-free but HTML-escaped string (the bridge's `summary`): references decoded, whitespace
 *  collapsed, cleaned, cut to `max`. Any tag-like text stays literal text. */
export function fediPlainText(s: string, max = MAX_FEDI_SUMMARY): string {
  return cleanText(decodeEntities(String(s ?? "")).replace(/\s+/g, " ").trim(), max);
}

const BLOCKS = new Set([
  "p", "div", "blockquote", "pre", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article",
  "header", "footer", "aside", "figure", "figcaption", "table", "tr", "dl", "dt", "dd", "hr", "address", "details", "summary",
]);
const PARAGRAPHS = new Set(["p", "blockquote", "pre", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "table", "figure"]);
// Elements whose content is never text for a reader (scripts, styles, embedded objects): skipped up to their end tag.
const SKIP_CONTENT = new Set(["script", "style", "template", "noscript", "iframe", "object", "embed", "svg", "math", "head", "title", "textarea", "select", "button", "audio", "video", "canvas"]);

/** An http(s) URL that is safe to show as a link and open externally (no credentials, no spaces or controls,
 *  ≤ 2048 chars), normalised; null otherwise (`javascript:`, `data:`, relative, …). */
export function safeHttpUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!s || s.length > 2048 || /[\s\u0000-\u001f\u007f-\u009f]/.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return null;
  return u.href;
}

interface Tag {
  name: string;
  end: boolean;
  attrs: Map<string, string>;
  /** Index just after the tag's `>`. */
  next: number;
}

/** Read the tag starting at `html[i] === "<"`, or null when it is not a tag (then `<` is text). */
function readTag(html: string, i: number): Tag | null {
  let j = i + 1;
  const end = html[j] === "/";
  if (end) j++;
  const m = /^[A-Za-z][A-Za-z0-9-]*/.exec(html.slice(j, j + 40));
  if (!m) return null;
  const name = m[0].toLowerCase();
  j += m[0].length;
  const attrs = new Map<string, string>();
  // attributes up to the first `>` outside quotes
  while (j < html.length) {
    const c = html[j];
    if (c === ">") return { name, end, attrs, next: j + 1 };
    if (/[\s/]/.test(c)) {
      j++;
      continue;
    }
    const an = /^[^\s"'>/=]+/.exec(html.slice(j, j + 200));
    if (!an) {
      j++;
      continue;
    }
    const key = an[0].toLowerCase();
    j += an[0].length;
    while (/\s/.test(html[j] ?? "")) j++;
    let value = "";
    if (html[j] === "=") {
      j++;
      while (/\s/.test(html[j] ?? "")) j++;
      const q = html[j];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, j + 1);
        if (close < 0) return { name, end, attrs, next: html.length };
        value = html.slice(j + 1, close);
        j = close + 1;
      } else {
        const uv = /^[^\s>]*/.exec(html.slice(j))![0];
        value = uv;
        j += uv.length;
      }
    }
    if (!attrs.has(key)) attrs.set(key, decodeEntities(value));
  }
  return { name, end, attrs, next: html.length };
}

/** Text of a link: its href when the visible text is that URL (Mastodon shows links shortened by hidden spans, which
 *  are text here too), mentions and hashtags as their text, any other label as `label (url)`. */
function linkText(label: string, href: string | null): string {
  const t = label.replace(/\s+/g, " ").trim();
  if (!href) return label;
  if (!t) return href;
  if (t[0] === "@" || t[0] === "#") return label;
  const bare = (s: string) => s.replace(/^https?:\/\//i, "").replace(/\/$/, "").replace(/…$/, "").toLowerCase();
  const tb = bare(t), hb = bare(href);
  if (tb === hb || (tb.length >= 8 && hb.startsWith(tb))) return href;
  return `${t} (${href})`;
}

/**
 * Plain text of the bridge's (sanitized, but untrusted) note HTML. Never insert the result as HTML: escape and
 * linkify it like a caption.
 * - tags dropped; `<br>` → newline, paragraphs and blocks → blank line / newline, list items → "• ";
 * - scripts, styles and embedded objects dropped with their content, comments dropped;
 * - `<a href>`: an http(s) target kept as a text URL (see `linkText`), any other scheme dropped (the label stays);
 * - character references decoded after the markup is read, so `&lt;b&gt;` is the literal text `<b>`;
 * - whitespace collapsed as a browser would (`<pre>` keeps its line breaks), controls and bidi overrides removed, at most
 *   `MAX_FEDI_TEXT` characters.
 */
export function fediHtmlToText(html: unknown, max = MAX_FEDI_TEXT): string {
  if (typeof html !== "string" || !html) return "";
  const src = html.length > MAX_HTML_IN ? html.slice(0, MAX_HTML_IN) : html;
  let out = "";
  let pre = 0;
  // open links: where their text starts in `out` and the safe href
  const links: { start: number; href: string | null }[] = [];
  const text = (raw: string) => {
    const d = decodeEntities(pre > 0 ? raw : raw.replace(/[\t\n\f\r ]+/g, " "));
    out += d;
  };
  const closeLink = () => {
    const l = links.pop()!;
    out = out.slice(0, l.start) + linkText(out.slice(l.start), l.href);
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      text(src.slice(i));
      break;
    }
    if (lt > i) text(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt + 4);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src[lt + 1] === "!" || src[lt + 1] === "?") {
      const e = src.indexOf(">", lt + 2);
      i = e < 0 ? src.length : e + 1;
      continue;
    }
    const tag = readTag(src, lt);
    if (!tag) {
      text("<");
      i = lt + 1;
      continue;
    }
    i = tag.next;
    const n = tag.name;
    if (!tag.end && SKIP_CONTENT.has(n)) {
      const close = src.toLowerCase().indexOf(`</${n}`, i);
      if (close < 0) {
        i = src.length;
      } else {
        const gt = src.indexOf(">", close);
        i = gt < 0 ? src.length : gt + 1;
      }
      continue;
    }
    if (n === "br") {
      out += "\n";
    } else if (n === "a") {
      if (tag.end) {
        if (links.length) closeLink();
      } else if (!links.length) {
        links.push({ start: out.length, href: safeHttpUrl(tag.attrs.get("href")) });
      }
    } else if (n === "li") {
      if (!tag.end) out += "\n• ";
    } else if (BLOCKS.has(n)) {
      out += PARAGRAPHS.has(n) ? "\n\n" : "\n";
      if (n === "pre") pre = Math.max(0, pre + (tag.end ? -1 : 1));
    } else if (n === "img" && !tag.end) {
      // inline images (custom emoji): their alt text (`:blobcat:`), never the picture
      const alt = tag.attrs.get("alt");
      if (alt) out += alt;
    }
  }
  while (links.length) closeLink();
  const joined = out
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return cleanText(joined, max);
}

// ---------------------------------------------------------------- items

export type FediAttachmentKind = "image" | "video" | "audio" | "other";

export interface FediAttachment {
  /** The media URL (http(s), normalised). Fetch only through `fetchFediMedia`. */
  url: string;
  kind: FediAttachmentKind;
  mediaType: string | null;
  /** Alt text, plain (escape before showing); "" when none. */
  description: string;
}

export interface FediActor {
  /** ActivityPub actor id as the bridge gave it. */
  id: string;
  /** Remote author key (`fedi:` + actor id, lowercase): Hide Author, blocklists, Activity `from`. */
  key: string;
  /** `@user@host` (the bridge's handle, `@` added when missing). */
  handle: string;
  /** Display name, plain text ("" when none: show the handle). */
  name: string;
  /** Profile page to open externally (http(s)), else the actor id when it is one, else null. */
  url: string | null;
  /** Avatar URL (http(s)), loaded only through the picture gate; null: show `fediMonogram`. */
  avatar: string | null;
}

/** A fediverse post card: a note from an account I follow, as the bridge last wrote it. */
export interface FediItem {
  kind: "fedi";
  /** Inbox entry id (stable across remote edits). */
  entryId: string;
  /** The note's ActivityPub id (raw): like/reply target and report target. */
  object: string;
  /** "Open original": the note's web page, else its id, when http(s); null when neither is. */
  url: string | null;
  actor: FediActor;
  /** `fediAuthorKey(actor.id)`. */
  authorKey: string;
  /** `fediTarget(actor.id, object)`: what reports, Remove and AI holds name. */
  target: string;
  /** Plain text of the note (`fediHtmlToText`, masked when the builder got a `mask`). */
  text: string;
  /** Content warning, plain (""): when set, the text and media stay collapsed behind it. */
  summary: string;
  /** Mastodon's sensitive flag: pictures blurred even when the scanner passes them. */
  sensitive: boolean;
  attachments: FediAttachment[];
  /** The note it answers (someone else's), http(s) link, or null. */
  inReplyTo: string | null;
  /** Milliseconds: `published` (when not after the entry time + skew), else the entry time. */
  ts: number;
}

/** `@user@host` from the bridge's handle (it may come without the leading `@`). */
export function fediHandle(handle: string): string {
  const h = cleanText(String(handle ?? "").trim(), 300);
  return h.startsWith("@") ? h : `@${h}`;
}

/** Comparable form of a handle or follow target: `user@host`, lowercase, no leading `@`. */
export function normalizeHandle(handle: string): string {
  return String(handle ?? "").trim().replace(/^@/, "").toLowerCase();
}

export function fediActor(a: Actor): FediActor {
  return {
    id: a.id,
    key: fediAuthorKey(a.id),
    handle: fediHandle(a.handle),
    name: a.name ? fediPlainText(a.name, MAX_FEDI_NAME) : "",
    url: safeHttpUrl(a.url) ?? safeHttpUrl(a.id),
    avatar: safeHttpUrl(a.avatar),
  };
}

/** One letter for an avatar placeholder: the display name's first letter or digit, else the handle's, else "?". */
export function fediMonogram(actor: Pick<FediActor, "name" | "handle">): string {
  for (const s of [actor.name, actor.handle.replace(/^@/, "")]) {
    const m = /[\p{L}\p{N}]/u.exec(s ?? "");
    if (m) return m[0].toUpperCase();
  }
  return "?";
}

const EXT_KIND: [RegExp, FediAttachmentKind][] = [
  [/\.(png|jpe?g|gif|webp|avif|heic|bmp)$/i, "image"],
  [/\.(mp4|webm|mov|m4v|ogv)$/i, "video"],
  [/\.(mp3|ogg|oga|opus|m4a|wav|flac)$/i, "audio"],
];

export function attachmentKind(mediaType: string | null | undefined, url: string): FediAttachmentKind {
  const mt = (mediaType ?? "").toLowerCase();
  if (mt.startsWith("image/")) return "image";
  if (mt.startsWith("video/")) return "video";
  if (mt.startsWith("audio/")) return "audio";
  if (mt) return "other";
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* keep */
  }
  for (const [re, k] of EXT_KIND) if (re.test(path)) return k;
  return "other";
}

/** Entry time vs `published`: a note never claims a time after the bridge saw it (+ skew). Milliseconds. */
export function noteTime(at: number, published?: number): number {
  const t = published !== undefined && published <= at + FEDI_FUTURE_SKEW_SEC ? published : at;
  return t * 1000;
}

export type FediNote = Extract<InboxEntry["item"], { type: "note" }>;

/** The card for a note entry (no follow check here; see `buildFediFeed`). `mask` applies to text and summary. */
export function fediItemOf(entry: InboxEntry & { item: FediNote }, mask?: (s: string) => string): FediItem {
  const n = entry.item;
  const m = mask ?? ((s: string) => s);
  const attachments: FediAttachment[] = [];
  for (const a of n.attachments) {
    const url = safeHttpUrl(a.url);
    if (!url) continue;
    attachments.push({
      url,
      kind: attachmentKind(a.media_type, url),
      mediaType: a.media_type ? cleanText(a.media_type, 100) : null,
      // plain text on the wire: cleaned, not decoded (escape when showing)
      description: a.description ? cleanText(a.description.trim(), MAX_FEDI_ALT) : "",
    });
  }
  const summary = n.summary ? fediPlainText(n.summary) : "";
  return {
    kind: "fedi",
    entryId: entry.id,
    object: n.object,
    url: safeHttpUrl(n.url) ?? safeHttpUrl(n.object),
    actor: fediActor(n.actor),
    authorKey: fediAuthorKey(n.actor.id),
    target: fediTarget(n.actor.id, n.object),
    text: m(fediHtmlToText(n.content)),
    summary: summary ? m(summary) : "",
    sensitive: n.sensitive,
    attachments,
    inReplyTo: safeHttpUrl(n.in_reply_to),
    ts: noteTime(entry.at, n.published),
  };
}

// ---------------------------------------------------------------- follow state

/** One account in the Following list: the bridge's `following` first, my outbox follows it has not shown yet as
 *  pending. */
export interface FediFollow {
  /** What to unfollow with: the actor id, or my outbox target (`user@host` / URL) while pending. */
  target: string;
  actor: string | null;
  /** `@user@host` when known. */
  handle: string | null;
  /** The remote server accepted the follow. */
  accepted: boolean;
  /** In my outbox, not (yet) in the bridge's list: not sent, waiting, or refused (the account `error` says why). */
  pending: boolean;
  /** My newest outbox command for it is an unfollow the bridge has not carried out yet. */
  unfollowing: boolean;
}

interface Intent {
  follow: boolean;
  target: string;
  at: number;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s.trim());
/** Comparable key of a follow target or actor: `a:<url lowercase>` or `h:<user@host>`. */
const targetKey = (s: string): string => (isUrl(s) ? `a:${s.trim().toLowerCase()}` : `h:${normalizeHandle(s)}`);

/** Every readable command of all outboxes, oldest first (stable: outbox order breaks ties). */
function commands(outboxes: readonly DeviceOutbox[]): { item: OutboxItem; appKey: string; mine: boolean }[] {
  const all: { item: OutboxItem; appKey: string; mine: boolean; n: number }[] = [];
  let n = 0;
  for (const o of outboxes) for (const item of o.items) if (item.command && item.at !== null) all.push({ item, appKey: o.appKey, mine: o.mine, n: n++ });
  return all.sort((a, b) => a.item.at! - b.item.at! || a.n - b.n);
}

/** My newest follow/unfollow per target over all my outboxes, and every target I ever followed. */
export function followIntents(outboxes: readonly DeviceOutbox[]): { latest: Map<string, Intent>; ever: Set<string> } {
  const latest = new Map<string, Intent>();
  const ever = new Set<string>();
  for (const { item } of commands(outboxes)) {
    const c = item.command!;
    if (c.type !== "follow" && c.type !== "unfollow") continue;
    const k = targetKey(c.actor);
    latest.set(k, { follow: c.type === "follow", target: c.actor.trim(), at: item.at! });
    if (c.type === "follow") ever.add(k);
  }
  return { latest, ever };
}

/** Whether an actor id (`https://host/users/gerda`, `https://host/@gerda`) looks like the account `user@host`: used
 *  only while the bridge has not fetched the actor's handle yet. */
export function actorMatchesHandle(actorId: string, handle: string): boolean {
  const h = normalizeHandle(handle);
  const at = h.lastIndexOf("@");
  if (at <= 0) return false;
  const user = h.slice(0, at), host = h.slice(at + 1);
  let u: URL;
  try {
    u = new URL(actorId);
  } catch {
    return false;
  }
  if (u.host.toLowerCase() !== host) return false;
  const last = u.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  return decodeURIComponent(last).replace(/^@/, "").toLowerCase() === user;
}

/** The Following list (pure): the bridge's `following` (accepted or not; `unfollowing` when my newest command for it
 *  is an unfollow), then follows from my outboxes it does not list yet (`pending`; on an old bridge, which reports no
 *  `following`, every follow is listed that way). */
export function fediFollows(account: Pick<OwnedAccount, "following"> | null, outboxes: readonly DeviceOutbox[]): FediFollow[] {
  const { latest } = followIntents(outboxes);
  const matched = new Set<string>();
  const out: FediFollow[] = [];
  for (const f of account?.following ?? []) {
    const keys = [targetKey(f.actor), ...(f.handle ? [targetKey(f.handle)] : [])];
    let intentKey = keys.find((k) => latest.has(k));
    if (!intentKey && !f.handle) {
      for (const [k, i] of latest) if (k.startsWith("h:") && actorMatchesHandle(f.actor, i.target)) intentKey = k;
    }
    const intent = intentKey ? latest.get(intentKey) : undefined;
    if (intentKey) matched.add(intentKey);
    out.push({ target: f.actor, actor: f.actor, handle: f.handle ? fediHandle(f.handle) : null, accepted: f.accepted, pending: false, unfollowing: !!intent && !intent.follow });
  }
  for (const [k, i] of latest) {
    if (matched.has(k) || !i.follow) continue;
    out.push({ target: i.target, actor: isUrl(i.target) ? i.target : null, handle: isUrl(i.target) ? null : fediHandle(i.target), accepted: false, pending: true, unfollowing: false });
  }
  return out;
}

/** Who I follow now and who I ever followed, for sorting notes into cards and mentions. */
export interface FollowIndex {
  /** I follow this actor now (bridge list without pending unfollows, plus my pending follows). */
  follows(actor: Pick<Actor, "id" | "handle">): boolean;
  /** I followed this actor at some point (bridge list or any follow in my outboxes). */
  followed(actor: Pick<Actor, "id" | "handle">): boolean;
}

export function followIndex(account: Pick<OwnedAccount, "following"> | null, outboxes: readonly DeviceOutbox[]): FollowIndex {
  const now = new Set<string>();
  const ever = new Set<string>(followIntents(outboxes).ever);
  for (const f of fediFollows(account, outboxes)) {
    const keys = [f.actor ? targetKey(f.actor) : null, f.handle ? targetKey(f.handle) : null, targetKey(f.target)].filter(Boolean) as string[];
    for (const k of keys) {
      ever.add(k);
      if (!f.unfollowing) now.add(k);
    }
  }
  // actors the bridge lists without a handle yet: matched by the actor URL alone
  const has = (set: Set<string>, a: Pick<Actor, "id" | "handle">) => set.has(targetKey(a.id)) || (!!a.handle && set.has(targetKey(a.handle)));
  return { follows: (a) => has(now, a), followed: (a) => has(ever, a) };
}

// ---------------------------------------------------------------- my likes and replies

/** A reply I sent from Radica (any of my devices), from my outboxes. */
export interface FediMyReply {
  /** Outbox entry id (the bridge publishes it as `fedlink-outbox:<app key 8>:<entry id>`). */
  entryId: string;
  /** The note it answers. */
  inReplyTo: string;
  /** Plain text of what I sent. */
  text: string;
  /** Seconds. */
  at: number;
  appKey: string;
  mine: boolean;
}

export interface FediOutboxState {
  /** Notes my newest like/unlike over all outboxes says I like. */
  liked: Set<string>;
  /** My replies per note id, oldest first (deleted ones left out). */
  replies: Map<string, FediMyReply[]>;
}

/** Fold my outboxes (pure): likes (newest `like`/`unlike` per object wins) and replies (`post` with `in_reply_to`,
 *  minus those a `delete {post}` retracted). */
export function fediOutboxState(outboxes: readonly DeviceOutbox[]): FediOutboxState {
  const likes = new Map<string, boolean>();
  const replies: FediMyReply[] = [];
  const deleted = new Set<string>();
  for (const { item, appKey, mine } of commands(outboxes)) {
    const c = item.command!;
    if (c.type === "like" || c.type === "unlike") likes.set(c.object, c.type === "like");
    else if (c.type === "delete") deleted.add(c.post);
    else if (c.type === "post" && c.in_reply_to && item.id) {
      replies.push({ entryId: item.id, inReplyTo: c.in_reply_to, text: fediHtmlToText(c.content), at: item.at!, appKey, mine });
    }
  }
  const byNote = new Map<string, FediMyReply[]>();
  for (const r of replies) {
    if (deleted.has(r.entryId)) continue;
    const list = byNote.get(r.inReplyTo) ?? [];
    list.push(r);
    byNote.set(r.inReplyTo, list);
  }
  return { liked: new Set([...likes].filter(([, v]) => v).map(([k]) => k)), replies: byNote };
}

// ---------------------------------------------------------------- visibility (moderation layer 2)

export type FediPolicy = Pick<ModerationPolicy, "isAuthorHidden" | "isTargetReported">;

/** Whether a card is hidden: its author hidden locally or blocked by a trusted curator, or the note reported (by me, a
 *  trusted curator, a global moderator's Remove) or held by the AI helper. Remote authors are never "me". */
export function isFediItemHidden(item: Pick<FediItem, "authorKey" | "target">, policy: FediPolicy): boolean {
  return policy.isAuthorHidden(item.authorKey) || policy.isTargetReported(item.target);
}

/** The cards a reader may see (pure, order kept). */
export function visibleFediItems<T extends Pick<FediItem, "authorKey" | "target">>(items: readonly T[], policy: FediPolicy): T[] {
  return items.filter((i) => !isFediItemHidden(i, policy));
}

// ---------------------------------------------------------------- bridge post ids and Activity

/** What a bridge post id (`reply_to`, `like.post`, `boost.post`) names. */
export type BridgePost =
  | { kind: "post"; postId: string }
  | { kind: "comment"; postId: string; commentKey: string }
  | { kind: "reply"; appKey8: string; entryId: string };

/** Parse `post/<Radica post id>`, `comment/<Radica post id>/<comment key>` or `fedlink-outbox:<app key 8>:<entry id>`;
 *  null for anything else. */
export function parseBridgePostId(id: unknown): BridgePost | null {
  if (typeof id !== "string" || id.length > 1024 || /[\s\u0000-\u001f]/.test(id)) return null;
  let m = /^post\/([^/]+)$/.exec(id);
  if (m) return { kind: "post", postId: m[1] };
  m = /^comment\/([^/]+)\/(.+)$/.exec(id);
  if (m) return { kind: "comment", postId: m[1], commentKey: m[2] };
  m = /^fedlink-outbox:([^:]+):(.+)$/.exec(id);
  if (m) return { kind: "reply", appKey8: m[1], entryId: m[2] };
  return null;
}

/** Whether `text` mentions my account (`@name` or `@name@host` of my handle, not as part of a longer name). */
export function mentionsHandle(text: string, myHandle: string | null | undefined): boolean {
  const h = normalizeHandle(myHandle ?? "");
  const user = h.split("@")[0];
  if (!user) return false;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}_@])@${esc(user)}(?![\\p{L}\\p{N}_]|[.-][\\p{L}\\p{N}])`, "iu").test(text);
}

export type FediActivityKind = "reply" | "mention" | "like" | "boost" | "followed";

export interface FediActivityOptions {
  /** My persona key (`linkPostOwner` of `post/` and `comment/` ids). */
  me: string;
  /** Layer 2: drop hidden/blocked authors and reported/held notes. */
  policy?: FediPolicy;
  /** Layer 1: the reader's `maskProfanity` when `MASK_BAD_WORDS_KEY` is on. */
  mask?: (s: string) => string;
}

const snippet = (s: string): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > SNIPPET ? t.slice(0, SNIPPET - 1).trimEnd() + "…" : t;
};

/** The Activity item of one inbox entry, as stored by `recordLocalNotification` (pure). Types: reply → `comment`,
 *  mention → `mention`, like and boost → `like`, followed → `follow` (the text says which). `linkUrl` (open externally):
 *  the note's page for replies and mentions, the actor's profile for follows, and for likes/boosts only when no Radica
 *  post is linked. `linkPostId` + `linkPostOwner = me` for `post/<id>` / `comment/<id>/<key>`; none for a reply of
 *  mine (`fedlink-outbox:`). */
export function fediActivityItem(entry: InboxEntry, kind: FediActivityKind, opts: FediActivityOptions): NotificationItem {
  const it = entry.item;
  const actor = fediActor(it.actor);
  const mask = opts.mask ?? ((s: string) => s);
  const n: NotificationItem = { id: `fedi_${entry.id}`, type: "mention", from: actor.key, text: "", timestamp: entry.at * 1000, read: false };
  const link = (postId: string | undefined) => {
    const p = parseBridgePostId(postId);
    if (p && p.kind !== "reply") {
      n.linkPostId = p.postId;
      n.linkPostOwner = opts.me;
      if (p.kind === "comment") {
        const cm = /^[0-9a-f]{64}:(.+)$/.exec(p.commentKey);
        n.linkCommentId = cm ? cm[1] : p.commentKey;
      }
    }
  };
  if (it.type === "note") {
    const what = it.summary ? `(content warning: ${mask(fediPlainText(it.summary, SNIPPET))})` : `"${mask(snippet(fediHtmlToText(it.content, 2 * SNIPPET)))}"`;
    n.timestamp = noteTime(entry.at, it.published);
    const url = safeHttpUrl(it.url) ?? safeHttpUrl(it.object) ?? actor.url;
    if (url) n.linkUrl = url;
    if (kind === "reply") {
      n.type = "comment";
      n.text = `replied to your post on the fediverse: ${what}`;
      link(it.reply_to);
    } else {
      n.type = "mention";
      n.text = `mentioned you on the fediverse: ${what}`;
    }
  } else if (it.type === "like" || it.type === "boost") {
    n.type = "like";
    n.text = it.type === "like" ? "liked your post on the fediverse" : "boosted your post on the fediverse";
    link(it.post);
    if (!n.linkPostId && actor.url) n.linkUrl = actor.url;
  } else {
    n.type = "follow";
    n.text = "followed you on the fediverse";
    if (actor.url) n.linkUrl = actor.url;
  }
  return n;
}

// ---------------------------------------------------------------- the whole inbox

export interface FediFeedOptions extends FediActivityOptions {
  /** The claimed account (`following`, `handle`). */
  account: Pick<OwnedAccount, "following" | "handle"> | null;
  /** All my outboxes (`FedlinkClient.outboxes`). */
  outboxes: readonly DeviceOutbox[];
  /** Cards kept (newest first), default `FEDI_FEED_MAX`. */
  maxItems?: number;
}

export interface FediFeed {
  /** Cards, newest first, unfiltered by policy (run `visibleFediItems` at render time, so a new hide applies at once). */
  items: FediItem[];
  /** Activity items, oldest first, already filtered by `policy` when one was given. */
  activity: NotificationItem[];
  /** Each remote author seen in the inbox by author key (newest entry wins): names and avatars for Activity rows and
   *  the Hidden list. */
  actors: Map<string, FediActor>;
}

/** Sort a whole inbox into cards and Activity (pure; rebuild from the whole log on every new inbox version).
 *  - note without `reply_to`, author followed now → card;
 *  - note without `reply_to`, author not followed now → mention, unless I followed them before and the text does not
 *    mention my handle (their old posts after an unfollow are dropped, not turned into mentions);
 *  - note with `reply_to` → reply; like, boost, followed → Activity.
 *  Several entries for one note: the newest entry wins. */
export function buildFediFeed(entries: readonly InboxEntry[], opts: FediFeedOptions): FediFeed {
  const index = followIndex(opts.account, opts.outboxes);
  const myHandle = opts.account?.handle ?? null;
  const policy = opts.policy;
  const byObject = new Map<string, FediItem>();
  const activity: NotificationItem[] = [];
  const actors = new Map<string, FediActor>();
  const ordered = [...entries].sort((a, b) => a.at - b.at);
  for (const e of ordered) {
    const it = e.item;
    const actor = fediActor(it.actor);
    actors.set(actor.key, actor);
    const authorHidden = !!policy?.isAuthorHidden(actor.key);
    if (it.type === "note") {
      const targetHidden = authorHidden || !!policy?.isTargetReported(fediTarget(it.actor.id, it.object));
      if (it.reply_to) {
        if (!targetHidden) activity.push(fediActivityItem(e, "reply", opts));
        continue;
      }
      if (index.follows(it.actor)) {
        byObject.set(it.object, fediItemOf(e as InboxEntry & { item: FediNote }, opts.mask));
        continue;
      }
      const mention = !index.followed(it.actor) || mentionsHandle(fediHtmlToText(it.content), myHandle);
      if (mention && !targetHidden) activity.push(fediActivityItem(e, "mention", opts));
      continue;
    }
    if (authorHidden) continue;
    activity.push(fediActivityItem(e, it.type === "followed" ? "followed" : it.type, opts));
  }
  const items = [...byObject.values()].sort((a, b) => b.ts - a.ts).slice(0, opts.maxItems ?? FEDI_FEED_MAX);
  return { items, activity, actors };
}

// ---------------------------------------------------------------- timeline merge

/** The home feed's filters, as `renderTimeline` has them. */
export interface TimelineFilter {
  scope: string;
  /** "all", "poll" or a post category. */
  category: string;
  /** "recent" or a Top period. */
  sort: string;
  /** A community is open. */
  community: boolean;
  search?: string | null;
  /** Tag filter without `#`. */
  tag?: string | null;
}

export type TimelineEntry<P> = { kind: "post"; post: P } | { kind: "fedi"; item: FediItem };

/** Whether fediverse cards belong in this view at all: always in the Fediverse scope (cards only, whatever the
 *  category, sort or community: cards have neither a category nor Radica likes, and the scope button closes any open
 *  community); otherwise Explore and Following, category All or Thought, no community, "Recent" (Top leaves them out:
 *  they carry no Radica likes). */
export function fediInView(f: TimelineFilter): boolean {
  if (f.scope === "fediverse") return true;
  return (f.scope === "explore" || f.scope === "following") && (f.category === "all" || f.category === "thought") && !f.community && f.sort === "recent";
}

/** The cards this view shows (pure): none outside `fediInView`; search matches text, content warning, handle and name;
 *  a tag matches `#tag` in the text (case-insensitive, as for posts). */
export function filterFediItems(items: readonly FediItem[], f: TimelineFilter): FediItem[] {
  if (!fediInView(f)) return [];
  const q = f.search ? f.search.toLowerCase() : null;
  const tag = f.tag ? "#" + f.tag.toLowerCase() : null;
  return items.filter((i) => {
    if (tag && !i.text.toLowerCase().includes(tag)) return false;
    if (q && ![i.text, i.summary, i.actor.handle, i.actor.name].some((s) => s.toLowerCase().includes(q))) return false;
    return true;
  });
}

/** Merge the filtered, ordered Radica posts with the fediverse cards this view shows, newest first, before paging
 *  (pure). The posts keep their order: each card goes in before the first post older than it. Outside `fediInView`
 *  the result is the posts alone; in the Fediverse scope it is the cards alone, newest first (posts are dropped even
 *  if some are passed). Run `visibleFediItems` on `items` first. */
export function mergeTimeline<P extends { timestamp: number }>(posts: readonly P[], items: readonly FediItem[], f: TimelineFilter): TimelineEntry<P>[] {
  const cards = filterFediItems(items, f).sort((a, b) => b.ts - a.ts);
  if (f.scope === "fediverse") return cards.map((item) => ({ kind: "fedi", item }));
  const out: TimelineEntry<P>[] = [];
  let c = 0;
  for (const post of posts) {
    while (c < cards.length && cards[c].ts > post.timestamp) out.push({ kind: "fedi", item: cards[c++] });
    out.push({ kind: "post", post });
  }
  while (c < cards.length) out.push({ kind: "fedi", item: cards[c++] });
  return out;
}

// ---------------------------------------------------------------- picture gate (moderation layer 1)

/** A picture URL that may be fetched: https, or http only in a testnet build (`allowHttp`); null otherwise. */
export function fediMediaUrl(url: unknown, allowHttp = false): string | null {
  const u = safeHttpUrl(url);
  if (!u) return null;
  return u.startsWith("https://") || (allowHttp && u.startsWith("http://")) ? u : null;
}

export type FediMediaVerdict = "shown" | "blurred" | "blocked" | "unverified";

/** How a fetched picture is shown (pure): `score` from `analyzeImageFile` (null: the scanner is unavailable or the
 *  fetch was refused → `unverified`, fail closed: not shown, "Open original" only); ≥ `NSFW_BLOCK` → `blocked`;
 *  ≥ `NSFW_SENSITIVE`, Mastodon's `sensitive` or a content warning → `blurred` (Reveal); else `shown`. */
export function fediMediaVerdict(opts: { score: number | null | undefined; sensitive?: boolean; contentWarning?: boolean }): FediMediaVerdict {
  const s = opts.score;
  if (s === null || s === undefined || !Number.isFinite(s)) return "unverified";
  if (s >= NSFW_BLOCK) return "blocked";
  if (s >= NSFW_SENSITIVE || opts.sensitive || opts.contentWarning) return "blurred";
  return "shown";
}

/** Whether a picture is fetched now: after a tap, or always when the reader turned on "Load fediverse pictures
 *  automatically" (`fedlinkMediaAuto`). */
export const fediMediaShouldLoad = (auto: boolean, tapped: boolean): boolean => auto || tapped;

export type FediMediaFetch =
  | { ok: true; blob: Blob; type: string }
  | { ok: false; reason: "url" | "network" | "status" | "type" | "size" };

/** Fetch a remote picture for the gate: no cookies (`credentials: "omit"`), no referrer, https only (http with
 *  `allowHttp`), redirects re-checked, an `image/*` type, at most `maxBytes` (read as a stream, cut off early). Never
 *  throws; a refusal (CORS, network) is `network`, which the UI treats as unverified (fail closed). `fetchFn` is
 *  injectable for tests. */
export async function fetchFediMedia(
  url: string,
  opts: { allowHttp?: boolean; maxBytes?: number; fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<FediMediaFetch> {
  const max = opts.maxBytes ?? FEDI_MEDIA_MAX_BYTES;
  const target = fediMediaUrl(url, opts.allowHttp);
  if (!target) return { ok: false, reason: "url" };
  const f = opts.fetchFn ?? globalThis.fetch;
  let res: Response;
  try {
    res = await f(target, { credentials: "omit", referrerPolicy: "no-referrer", mode: "cors", redirect: "follow", cache: "force-cache", signal: opts.signal });
  } catch {
    return { ok: false, reason: "network" };
  }
  if (res.url && !fediMediaUrl(res.url, opts.allowHttp)) return { ok: false, reason: "url" };
  if (!res.ok) return { ok: false, reason: "status" };
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/") || type === "image/svg+xml") return { ok: false, reason: "type" };
  const len = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(len) && len > max) return { ok: false, reason: "size" };
  try {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "size" };
        }
        chunks.push(value);
      }
      return { ok: true, blob: new Blob(chunks as BlobPart[], { type }), type };
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > max) return { ok: false, reason: "size" };
    return { ok: true, blob: new Blob([buf], { type }), type };
  } catch {
    return { ok: false, reason: "network" };
  }
}
