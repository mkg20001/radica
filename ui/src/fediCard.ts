// Fediverse post cards in the home feed (TASK-105, Plan §3). Two halves:
//
// - `fediCardHtml` (pure string builder): the card's skeleton. It carries NO remote data: no names, handles, text,
//   URLs or ids from the bridge. Only app-made values (a sanitized card key, counts, the "12m ago" label, booleans) and
//   a hash of the content, so `reconcileItems` rebuilds the card when the note changes.
// - `fillFediCard` / `paintFediPicture` / `paintFediAvatar` (DOM): put the remote data in, with `textContent` and DOM
//   properties only (links built as elements, `href` from `safeHttpUrl`). Remote text never goes through `innerHTML`.
//
// Own `fedi-*` classes and `data-fedi-*` attributes only (never `.like-btn` / `.report-post-btn`: the Radica post
// handlers must not see these cards). External links are `<a target="_blank" rel="noopener noreferrer nofollow">`,
// which the app's document click handler opens through `openExternalUrl` (native shell) or a new tab.
import type { FediActor, FediAttachment, FediItem, FediMyReply } from "./fediFeed.ts";
import { fediMonogram, safeHttpUrl } from "./fediFeed.ts";
import { renderIcon } from "./icons.ts";
import { escapeHtml } from "./html.ts";

/** App state of one card (nothing remote in here but the replies' text, which only reaches the DOM by `textContent`). */
export interface FediCardView {
  /** My newest like/unlike says I like it (or a like is on its way). */
  liked: boolean;
  /** A like/unlike is being written. */
  likeBusy: boolean;
  /** "12m ago" (app-made from the note time). */
  timeAgo: string;
  /** The reader is one of Radica's moderators: a Remove button. */
  globalMod: boolean;
  /** The reader opened the content warning. */
  cwOpen: boolean;
  /** The reply composer is open under the card. */
  replying: boolean;
  /** Replies I sent from Radica to this note (any of my devices). */
  replies: readonly FediMyReply[];
}

/** One picture's state in the gate. */
export type FediPictureView =
  | { state: "idle" }
  | { state: "loading" }
  /** Passed the on-device check. */
  | { state: "shown"; src: string }
  /** Sensitive (scanner, Mastodon's flag or a content warning): blurred until Reveal. */
  | { state: "blurred"; src: string }
  /** Blurred, and the reader pressed Reveal. */
  | { state: "revealed"; src: string }
  /** The scanner flagged it: not shown. */
  | { state: "blocked" }
  /** Could not be checked (scanner off, fetch refused, not a picture): not shown (fail closed). */
  | { state: "unverified" };

const LINK_REL = "noopener noreferrer nofollow";

/** The DOM key of a card: the inbox entry id when it is a plain token, else a hash of it (never raw remote text in
 *  an id or attribute). */
export function fediCardKey(entryId: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(entryId) ? entryId : `h${fediHash(entryId)}`;
}

/** The card element's id (`reconcileItems` keys feed items by element id). */
export const fediCardDomId = (entryId: string): string => `fedi-card-${fediCardKey(entryId)}`;

/** Short non-cryptographic hash (two FNV-1a variants, base 36): change detection only. */
export function fediHash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822507);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

/** What the card shows, hashed: a remote edit, a new reply of mine, a like or a new "time ago" changes the skeleton. */
export function fediCardSig(item: FediItem, view: FediCardView): string {
  return fediHash(
    JSON.stringify([
      item.entryId, item.object, item.url, item.actor, item.text, item.summary, item.sensitive, item.attachments, item.inReplyTo, item.ts,
      view.liked, view.likeBusy, view.timeAgo, view.globalMod, view.cwOpen, view.replying,
      view.replies.map((r) => [r.entryId, r.text, r.at]),
    ]),
  );
}

const KIND_LABEL: Record<FediAttachment["kind"], string> = { image: "Picture", video: "Video", audio: "Audio", other: "Attachment" };

/**
 * The card skeleton (pure). Remote values are filled in afterwards by `fillFediCard`; nothing here comes from the
 * bridge except counts and flags. `article.gram-card` keeps the feed's card look and scroll anchoring.
 */
export function fediCardHtml(item: FediItem, view: FediCardView): string {
  const key = fediCardKey(item.entryId);
  const id = `fedi-card-${key}`;
  const bodyId = `fedi-body-${key}`;
  const cw = !!item.summary;
  const bodyHidden = cw && !view.cwOpen;
  const media = item.attachments
    .map((a, i) => `<div class="fedi-media-item" data-fedi-media="${i}" data-fedi-kind="${a.kind}" role="group" aria-label="${KIND_LABEL[a.kind]} ${i + 1} of ${item.attachments.length}"></div>`)
    .join("");
  const replies = view.replies.length
    ? `<ul class="fedi-replies" role="list" aria-label="Your replies">${view.replies.map((_, i) => `<li class="fedi-reply"><span class="fedi-reply-meta">You replied</span> <span data-fedi-slot="reply-${i}"></span></li>`).join("")}</ul>`
    : "";
  const likeLabel = view.liked ? "Liked" : "Like";
  return `<article class="gram-card fedi-card" id="${id}" data-fedi-key="${key}" data-fedi-sig="${fediCardSig(item, view)}">
  <div class="fedi-card-head">
    <button type="button" class="fedi-avatar" data-fedi-act="avatar" aria-label="Load profile picture" title="Profile pictures from the fediverse load when you tap them"><span class="fedi-monogram" data-fedi-slot="monogram" aria-hidden="true"></span></button>
    <div class="fedi-author">
      <span class="fedi-author-row"><a class="fedi-author-name" data-fedi-slot="name" target="_blank" rel="${LINK_REL}"></a><span class="fedi-badge" title="From the fediverse (Mastodon and others), through your fedlink bridge">${renderIcon("globe", { className: "icon-xs" })}<span>Fediverse</span></span></span>
      <span class="fedi-handle" data-fedi-slot="handle"></span>
    </div>
    <a class="fedi-time" data-fedi-slot="time" target="_blank" rel="${LINK_REL}">${escapeHtml(view.timeAgo)}</a>
  </div>
  ${item.inReplyTo ? `<p class="fedi-in-reply">${renderIcon("reply", { className: "icon-xs" })} <a class="fedi-link" data-fedi-slot="in-reply" target="_blank" rel="${LINK_REL}">In reply to another post</a></p>` : ""}
  ${cw ? `<div class="fedi-cw"><span><b>Content warning:</b> <span data-fedi-slot="summary"></span></span><button type="button" class="btn-secondary btn-sm" data-fedi-act="cw" aria-expanded="${!bodyHidden}" aria-controls="${bodyId}">${bodyHidden ? "Show" : "Hide"}</button></div>` : ""}
  <div class="fedi-body" id="${bodyId}"${bodyHidden ? " hidden" : ""}>
    <div class="fedi-text" data-fedi-slot="text"></div>
    ${media ? `<div class="fedi-media">${media}</div>` : ""}
  </div>
  <div class="fedi-actions" role="group" aria-label="Fediverse post actions">
    <button type="button" class="fedi-action" data-fedi-act="like" aria-pressed="${view.liked}"${view.likeBusy ? " disabled" : ""} title="${view.liked ? "Take your like back (sent through the bridge)" : "Like it on the fediverse (sent through the bridge)"}">${renderIcon(view.liked ? "heartFilled" : "heart", { className: "icon-sm" })}<span>${likeLabel}</span></button>
    <button type="button" class="fedi-action" data-fedi-act="reply" aria-expanded="${view.replying}" title="Reply on the fediverse (sent through the bridge)">${renderIcon("reply", { className: "icon-sm" })}<span>Reply</span></button>
    <a class="fedi-action" data-fedi-slot="original" target="_blank" rel="${LINK_REL}" title="Open the original post on its server">${renderIcon("globe", { className: "icon-sm" })}<span>Open original</span></a>
    <button type="button" class="fedi-action" data-fedi-act="hide" title="Hide everything from this fediverse account on this device">${renderIcon("ban", { className: "icon-sm" })}<span>Hide author</span></button>
    <button type="button" class="fedi-action is-danger" data-fedi-act="report" title="Report this post">${renderIcon("alertTriangle", { className: "icon-sm" })}<span>Report</span></button>
    ${view.globalMod ? `<button type="button" class="fedi-action is-danger" data-fedi-act="remove" title="Radica moderator: remove this post for everyone who follows Radica's moderation">${renderIcon("shield", { className: "icon-sm" })}<span>Remove</span></button>` : ""}
  </div>
  ${replies}
</article>`;
}

// ---------------------------------------------------------------- DOM fill (remote data: textContent and properties)

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const TRAIL_RE = /[.,;:!?'"»”’)\]}]+$/;

/** Put plain text into `el` with its http(s) URLs as external links (built as elements: no HTML parsing). */
export function linkifyInto(el: HTMLElement, text: string): void {
  const doc = el.ownerDocument;
  el.replaceChildren();
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0];
    const start = m.index ?? 0;
    let trail = TRAIL_RE.exec(raw)?.[0] ?? "";
    // "(see https://x.org/a_(b))": keep a closing parenthesis the URL opened
    if (trail.startsWith(")") && raw.includes("(")) trail = trail.slice(1);
    const url = raw.slice(0, raw.length - trail.length);
    const safe = safeHttpUrl(url);
    if (start > last) el.append(text.slice(last, start));
    if (safe) {
      const a = doc.createElement("a");
      a.className = "fedi-link";
      a.href = safe;
      a.target = "_blank";
      a.rel = LINK_REL;
      a.textContent = url;
      el.append(a);
      if (trail) el.append(trail);
    } else {
      el.append(raw);
    }
    last = start + raw.length;
  }
  if (last < text.length) el.append(text.slice(last));
}

/** Point an `<a>` at a URL (http(s) only), or make it inert when there is none. */
export function setFediLink(a: HTMLAnchorElement | null, url: string | null | undefined): void {
  if (!a) return;
  const safe = safeHttpUrl(url);
  if (safe) {
    a.href = safe;
    a.removeAttribute("aria-disabled");
    a.hidden = false;
  } else {
    a.removeAttribute("href");
    a.setAttribute("aria-disabled", "true");
  }
}

const slot = <T extends HTMLElement = HTMLElement>(root: ParentNode, name: string): T | null => root.querySelector<T>(`[data-fedi-slot="${name}"]`);

/** The name a card or row shows: the display name, else the handle. `mask` = the reader's profanity mask. */
export function fediActorLabel(actor: Pick<FediActor, "name" | "handle">, mask: (s: string) => string = (s) => s): string {
  return actor.name ? mask(actor.name) : actor.handle;
}

/**
 * Fill a card built by `fediCardHtml` with the item's remote data (textContent and DOM properties only), then paint
 * its pictures with `picture(url)` and its avatar with `avatar(url)`. `mask` applies to the author's name (the text
 * and content warning were masked when the item was built).
 */
export function fillFediCard(
  el: HTMLElement,
  item: FediItem,
  view: FediCardView,
  opts: {
    picture: (att: FediAttachment, index: number) => FediPictureView;
    avatar: (url: string | null) => FediPictureView;
    mask?: (s: string) => string;
  },
): void {
  const mask = opts.mask ?? ((s: string) => s);
  const label = fediActorLabel(item.actor, mask);
  el.setAttribute("aria-label", `Fediverse post by ${label}`);
  const name = slot<HTMLAnchorElement>(el, "name");
  if (name) {
    name.textContent = label;
    name.title = `${item.actor.handle}: open the profile on its server`;
    setFediLink(name, item.actor.url);
  }
  const handle = slot(el, "handle");
  if (handle) handle.textContent = item.actor.handle;
  const time = slot<HTMLAnchorElement>(el, "time");
  if (time) {
    setFediLink(time, item.url);
    time.title = new Date(item.ts).toLocaleString();
  }
  setFediLink(slot<HTMLAnchorElement>(el, "in-reply"), item.inReplyTo);
  const summary = slot(el, "summary");
  if (summary) summary.textContent = item.summary;
  const text = slot(el, "text");
  if (text) linkifyInto(text, item.text);
  const original = slot<HTMLAnchorElement>(el, "original");
  if (original) {
    setFediLink(original, item.url);
    original.hidden = !item.url;
  }
  view.replies.forEach((r, i) => {
    const s = slot(el, `reply-${i}`);
    if (s) s.textContent = r.text;
  });
  el.querySelectorAll<HTMLElement>("[data-fedi-media]").forEach((s) => {
    const i = Number(s.dataset.fediMedia);
    const att = item.attachments[i];
    if (att) paintFediPicture(s, att, opts.picture(att, i), item.url);
  });
  const av = el.querySelector<HTMLElement>('[data-fedi-act="avatar"]');
  if (av) paintFediAvatar(av, item.actor, opts.avatar(item.actor.avatar));
}

function button(doc: Document, act: string, text: string, cls = "btn-secondary btn-sm"): HTMLButtonElement {
  const b = doc.createElement("button");
  b.type = "button";
  b.className = cls;
  b.dataset.fediAct = act;
  b.textContent = text;
  return b;
}

function note(doc: Document, text: string): HTMLElement {
  const p = doc.createElement("span");
  p.className = "fedi-media-note";
  p.textContent = text;
  return p;
}

function originalLink(doc: Document, url: string | null): HTMLAnchorElement | null {
  const safe = safeHttpUrl(url);
  if (!safe) return null;
  const a = doc.createElement("a");
  a.className = "fedi-link";
  a.href = safe;
  a.target = "_blank";
  a.rel = LINK_REL;
  a.textContent = "Open original";
  return a;
}

/** Paint one attachment slot for its gate state. Pictures are fetched only on a tap (or with "load automatically"),
 *  checked on this device, and fail closed; video, audio and other files are never fetched here (Open original). */
export function paintFediPicture(slotEl: HTMLElement, att: FediAttachment, view: FediPictureView, originalUrl: string | null): void {
  const doc = slotEl.ownerDocument;
  slotEl.classList.remove("is-blurred", "is-blocked", "is-unverified", "is-shown");
  slotEl.removeAttribute("aria-busy");
  const alt = att.description;
  const parts: Node[] = [];
  const stack = doc.createElement("span");
  stack.className = "fedi-media-stack";
  if (att.kind !== "image") {
    stack.append(note(doc, `${KIND_LABEL[att.kind]} from the fediverse`));
    if (alt) stack.append(note(doc, alt));
    const link = originalLink(doc, originalUrl ?? att.url);
    if (link) stack.append(link);
    slotEl.replaceChildren(stack);
    return;
  }
  const img = (src: string) => {
    const i = doc.createElement("img");
    i.src = src;
    i.alt = alt || "Picture from the fediverse";
    i.loading = "lazy";
    i.decoding = "async";
    i.referrerPolicy = "no-referrer";
    return i;
  };
  switch (view.state) {
    case "idle": {
      const b = button(doc, "load-media", "Load picture");
      b.setAttribute("aria-label", alt ? `Load picture: ${alt}` : "Load picture");
      stack.append(b);
      if (alt) stack.append(note(doc, alt));
      else stack.append(note(doc, "Loads from its server and is checked on this device first."));
      parts.push(stack);
      break;
    }
    case "loading":
      slotEl.setAttribute("aria-busy", "true");
      stack.append(note(doc, "Checking the picture on this device…"));
      parts.push(stack);
      break;
    case "shown":
    case "revealed":
      slotEl.classList.add("is-shown");
      parts.push(img(view.src));
      break;
    case "blurred": {
      slotEl.classList.add("is-blurred");
      parts.push(img(view.src));
      const b = button(doc, "reveal-media", "Reveal");
      b.setAttribute("aria-label", "Reveal sensitive picture");
      stack.append(note(doc, "Sensitive picture"), b);
      parts.push(stack);
      break;
    }
    case "blocked": {
      slotEl.classList.add("is-blocked");
      stack.append(note(doc, "Picture hidden: the check on this device flagged it."));
      const link = originalLink(doc, originalUrl);
      if (link) stack.append(link);
      parts.push(stack);
      break;
    }
    case "unverified": {
      slotEl.classList.add("is-unverified");
      stack.append(note(doc, "Picture not shown: it could not be checked on this device."));
      const link = originalLink(doc, originalUrl);
      if (link) stack.append(link);
      parts.push(stack);
      break;
    }
  }
  slotEl.replaceChildren(...parts);
}

/** Paint the avatar button: a monogram until the picture passed the gate (blocked/unverified/blurred keep the
 *  monogram: an avatar is never shown blurred). */
export function paintFediAvatar(btn: HTMLElement, actor: Pick<FediActor, "name" | "handle" | "avatar">, view: FediPictureView): void {
  const doc = btn.ownerDocument;
  const mono = doc.createElement("span");
  mono.className = "fedi-monogram";
  mono.setAttribute("aria-hidden", "true");
  mono.textContent = fediMonogram(actor);
  if (view.state === "shown" || view.state === "revealed") {
    const i = doc.createElement("img");
    i.src = view.src;
    i.alt = "";
    i.referrerPolicy = "no-referrer";
    btn.replaceChildren(i);
    btn.setAttribute("aria-label", "Profile picture");
    (btn as HTMLButtonElement).disabled = true;
    return;
  }
  btn.replaceChildren(mono);
  const canLoad = !!actor.avatar && view.state === "idle";
  (btn as HTMLButtonElement).disabled = !canLoad;
  btn.setAttribute(
    "aria-label",
    !actor.avatar ? "No profile picture" : view.state === "loading" ? "Checking the profile picture" : canLoad ? "Load profile picture" : "Profile picture not shown",
  );
  btn.title = canLoad ? "Profile pictures from the fediverse load when you tap them" : "";
}
