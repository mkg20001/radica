// Fediverse glue (TASK-105, Plan §4): Settings → Fediverse bridge, Identity → Fediverse (claim, follow, lists), the
// fediverse cards' actions (like, reply, picture gate, content warning, Report, Hide author, Remove) and Activity items.
// The protocol lives in fedlink.ts, the inbox → cards/Activity folding in fediFeed.ts, the card markup in fediCard.ts;
// main.ts merges the cards into the feed (`fediItems`, `fediFeedEntry`, `fillFediCards`).
//
// Rules kept here:
// - Remote text reaches the DOM only through `textContent` / DOM properties (never `innerHTML`).
// - Nothing talks to the bridge until the user opens the Fediverse tab, or this persona claimed a handle on this bridge:
//   the durable claim marker (`readFedlinkClaim`, kept by the node's delegate, so it survives a reload that lost page
//   storage, TASK-112), or the cached persona.
// - No bridge (a testnet build without one, TASK-102): no client is built; the tab says "No bridge" with
//   `TESTNET_NO_BRIDGE_TEXT` and its controls stay disabled (described by that text).
// - Moderation: text masked with `maskProfanity` when the reader's "mask bad words" is on; my replies go through
//   `analyzeTextContent`; every remote picture through `fetchFediMedia` + `analyzeImageFile` + `fediMediaVerdict`
//   (fail closed); hidden/blocked authors, reported/removed/AI-held notes dropped (`visibleFediItems` in main.ts,
//   policy in `buildFediFeed` for Activity); Report and Hide author on every card.
import { FedlinkClient, FedlinkError, appFedlinkDeps, fedlinkAutostart, outboxCounts, MAX_REPLY_CHARS, type FedlinkSnapshot } from "./fedlink.ts";
import { FOLLOWS_PER_DAY, LIKES_PER_DAY, MAX_FOLLOWING, isFinal, isUnreadableRequest, type InboxEntry } from "./fedlinkWire.ts";
import {
  TESTNET_NO_BRIDGE_TEXT,
  dropFedlinkCache,
  fedlinkMediaAuto,
  isProductionFedlinkBridge,
  loadFedlinkBridge,
  readFedlinkClaim,
  resetFedlinkBridge,
  saveFedlinkBridge,
  setFedlinkMediaAuto,
  type FedlinkBridge,
  type FedlinkBridgeError,
} from "./fedlinkConfig.ts";
import {
  buildFediFeed,
  fediActor,
  fediFollows,
  fediHandle,
  fediMediaShouldLoad,
  fediMediaVerdict,
  fediOutboxState,
  fetchFediMedia,
  safeHttpUrl,
  type FediActor,
  type FediAttachment,
  type FediFeed,
  type FediItem,
  type FediOutboxState,
  type FediPolicy,
} from "./fediFeed.ts";
import { fediCardDomId, fediCardHtml, fillFediCard, fediActorLabel, paintFediAvatar, paintFediPicture, type FediCardView, type FediPictureView } from "./fediCard.ts";
import { isFediKey } from "./fediKeys.ts";
import { analyzeImageFile, analyzeTextContent, maskProfanity } from "./moderation.ts";
import { setHiddenUser, submitContentReport, type ReportExtra } from "./moderationPolicy.ts";
import { MASK_BAD_WORDS_KEY } from "./preferences.ts";
import { safeStorage } from "./storage.ts";
import { freenet } from "./freenet.ts";
import { durable } from "./durable.ts";
import { confirmDialog, promptDialog, showToast } from "./dialogs.ts";
import { withBusy } from "./busy.ts";
import { TESTNET } from "./testnetConfig.ts";
import { openExternalUrl } from "./platformBridge.ts";
import { goTo } from "./whoiam.ts";

/** What the glue needs from main.ts. */
export interface FediGlueDeps {
  /** The signed-in persona key (hex), or null. */
  me(): string | null;
  /** The reader's moderation policy now (layer 2). */
  policy(): FediPolicy;
  amGlobalMod(): boolean;
  formatTimeAgo(ts: number): string;
  /** Redraw the home feed (debounced is fine). */
  renderTimeline(): void;
  /** Recount Activity after new fediverse items were recorded. */
  refreshNotifications(): void;
  /** A hide or report changed: redraw Blocklists / Moderation when open. */
  moderationChanged(): void;
  /** A global moderator removes a note for everyone (main.ts guards against double decisions). */
  globalRemove(author: string, id: string, extra: ReportExtra): Promise<void>;
  /** Ask for an identity first ("Sign in or create a key to …"); false when there is none. */
  requireIdentity(action: string): boolean;
}

let deps: FediGlueDeps;
let client: FedlinkClient | null = null;
let clientFor = "";
let creating: Promise<FedlinkClient | null> | null = null;
let snapshot: FedlinkSnapshot | null = null;
let connecting = false;
let feed: FediFeed = { items: [], activity: [], actors: new Map() };
let feedSig = "";
let builtMasked = true;
let outboxState: FediOutboxState = { liked: new Set(), replies: new Map() };
let itemsByKey = new Map<string, FediItem>();
const likePending = new Map<string, boolean>();
const cwOpen = new Set<string>();
const composers = new Map<string, HTMLElement>();
const revealed = new Set<string>();
interface Picture {
  status: "loading" | "done";
  score: number | null;
  src: string | null;
}
const pictures = new Map<string, Picture>();
const MAX_PICTURES = 300;
/** The user typed in the aliases field: keep their text over the bridge's list until saved. */
let aliasEdited = false;
let focusedComposer: { key: string; start: number; end: number } | null = null;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
const maskOn = (): boolean => safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
const mask = (s: string): string => (maskOn() ? maskProfanity(s) : s);
const cardKeyOf = (item: FediItem): string => fediCardDomId(item.entryId).slice("fedi-card-".length);

// ---------------------------------------------------------------- errors

/** What to tell the reader about a failed bridge action. */
export function fediErrorText(e: unknown): string {
  if (e instanceof FedlinkError) {
    switch (e.code) {
      case "limit":
      case "invalid":
        return e.message;
      case "not-claimed":
        return "Claim your fediverse handle first (Identity → Fediverse).";
      case "not-connected":
        return "The bridge is not connected right now. Try Refresh in Identity → Fediverse.";
      case "signin-needed":
        return "Sign in again to use the fediverse from this device: your sign-in does not cover this device's key.";
      case "signed-out":
        return "Sign in first.";
      case "write-failed":
        return "The bridge command did not stick; try again.";
      default:
        return e.message;
    }
  }
  return String((e as Error)?.message ?? e);
}

// ---------------------------------------------------------------- client lifecycle

function bridgeId(b: FedlinkBridge, me: string): string {
  return `${me}|${b.domain}|${b.key}`;
}

/** The client for the signed-in persona and the configured bridge (made on first use; a bridge change makes a new one).
 *  None without a bridge (a testnet build without one). */
async function ensureClient(): Promise<FedlinkClient | null> {
  const me = deps.me();
  if (!me) return null;
  const bridge = loadFedlinkBridge();
  if (!bridge) {
    stopClient();
    return null;
  }
  const id = bridgeId(bridge, me);
  if (client && clientFor === id) return client;
  if (creating) return creating;
  creating = (async () => {
    try {
      stopClient();
      const c = new FedlinkClient(await appFedlinkDeps(bridge));
      client = c;
      clientFor = id;
      return c;
    } catch (e) {
      console.warn("[fediverse] could not start the bridge client:", e);
      return null;
    } finally {
      creating = null;
    }
  })();
  return creating;
}

function stopClient(): void {
  client?.stopPolling();
  client = null;
  clientFor = "";
}

/** Start talking to the bridge (polling every minute while the page is visible). */
async function start(): Promise<void> {
  const c = await ensureClient();
  if (!c || c.polling) return;
  connecting = !snapshot;
  renderTab();
  c.startPolling(onSnapshot, { visible: () => document.visibilityState === "visible" });
}

/** Forget everything shown from the old bridge or persona. */
function resetState(): void {
  snapshot = null;
  feed = { items: [], activity: [], actors: new Map() };
  feedSig = "";
  outboxState = { liked: new Set(), replies: new Map() };
  itemsByKey = new Map();
  likePending.clear();
  composers.clear();
  aliasEdited = false;
}

/** A new bridge in Settings: stop, forget, start again if it was running (or the tab is open). */
function restartClient(): void {
  const wasRunning = !!client?.polling;
  stopClient();
  resetState();
  deps.renderTimeline();
  renderTab();
  if (wasRunning || tabOpen()) void start();
}

function tabOpen(): boolean {
  const panel = $("identity-panel-fediverse");
  const modal = $("identity-modal");
  return !!panel && !panel.hidden && !!modal && modal.style.display !== "none" && modal.style.display !== "";
}

/** After sign-in (and `durable.ready`): start at once when this persona claimed a handle on this bridge (the durable
 *  marker, or the cached persona), else wait for the tab (`fedlinkAutostart`). */
export async function fediSignedIn(): Promise<void> {
  const me = deps.me();
  const c = await ensureClient();
  if (!c || !me) return;
  const marker = readFedlinkClaim(me, c.deps.bridge.key);
  const cached = await c.cachedPersona().catch(() => null);
  if (fedlinkAutostart({ marker, cached, tabOpen: tabOpen() })) void start();
}

/** Sign-out: stop polling and drop this persona's bridge cache and claim marker (public data, but not this device's
 *  business any more). Waits for the durable save, so the removed marker does not come back from the node at the next
 *  sign-in (errors swallowed). */
export async function stopFediverse(): Promise<void> {
  const me = deps?.me?.();
  stopClient();
  resetState();
  dropFedlinkCache(me ?? undefined);
  try {
    await durable.flush();
  } catch {
    /* the node did not take it: the marker may come back, harmless (the persona is still claimed there) */
  }
}

// ---------------------------------------------------------------- snapshots

function onSnapshot(s: FedlinkSnapshot): void {
  snapshot = s;
  connecting = false;
  const before = JSON.stringify([...outboxState.liked].sort()) + "|" + [...outboxState.replies.values()].flat().length;
  outboxState = fediOutboxState(s.outboxes);
  const after = JSON.stringify([...outboxState.liked].sort()) + "|" + [...outboxState.replies.values()].flat().length;
  const rebuilt = rebuildFeed();
  renderTab();
  if (rebuilt || before !== after) deps.renderTimeline();
}

/** Rebuild the cards and Activity from the whole inbox when it (or what decides cards vs mentions) changed. */
function rebuildFeed(force = false): boolean {
  const me = deps.me();
  const s = snapshot;
  if (!me || !s?.inbox || !s.account) {
    if (feed.items.length) {
      feed = { items: [], activity: [], actors: new Map() };
      itemsByKey = new Map();
      feedSig = "";
      return true;
    }
    return false;
  }
  const sig = JSON.stringify([
    s.inbox.version,
    maskOn(),
    s.account.handle,
    s.account.following,
    s.outboxes.map((o) => `${o.appKey}:${o.version}`),
  ]);
  if (!force && sig === feedSig) return false;
  feedSig = sig;
  builtMasked = maskOn();
  const policy = deps.policy();
  feed = buildFediFeed(s.inbox.entries, { me, account: s.account, outboxes: s.outboxes, policy, mask: maskOn() ? maskProfanity : undefined });
  itemsByKey = new Map(feed.items.map((i) => [cardKeyOf(i), i]));
  for (const n of feed.activity) freenet.recordLocalNotification(me, n);
  if (feed.activity.length) deps.refreshNotifications();
  return true;
}

/** The reader turned "mask bad words" on or off, or a hide/report changed: rebuild what was masked or filtered. */
export function fediModerationChanged(): void {
  if (rebuildFeed(true)) deps.renderTimeline();
}

// ---------------------------------------------------------------- feed integration (main.ts)

/** Every fediverse card (newest first, not filtered: main.ts runs `visibleFediItems` with the reader's policy). */
export function fediItems(): FediItem[] {
  if (feedSig && builtMasked !== maskOn()) rebuildFeed(true); // "mask bad words" flipped since the cards were built
  return feed.items;
}

function cardView(item: FediItem): FediCardView {
  const key = cardKeyOf(item);
  const pending = likePending.get(item.object);
  return {
    liked: pending ?? outboxState.liked.has(item.object),
    likeBusy: pending !== undefined,
    timeAgo: deps.formatTimeAgo(item.ts),
    globalMod: deps.amGlobalMod(),
    cwOpen: cwOpen.has(key),
    replying: composers.has(key),
    replies: outboxState.replies.get(item.object) ?? [],
  };
}

/** The feed item of a card for `reconcileItems` (key = the element id). */
export function fediFeedEntry(item: FediItem): { key: string; html: string } {
  return { key: fediCardDomId(item.entryId), html: fediCardHtml(item, cardView(item)) };
}

/** Before the feed is redrawn: remember a focused reply box (a rebuilt card gets it back with its caret). */
export function fediBeforeRender(): void {
  const a = document.activeElement;
  if (a instanceof HTMLTextAreaElement && a.classList.contains("fedi-reply-input")) {
    const key = a.closest<HTMLElement>(".fedi-card")?.dataset.fediKey;
    focusedComposer = key ? { key, start: a.selectionStart, end: a.selectionEnd } : null;
  } else {
    focusedComposer = null;
  }
}

/** After the feed is redrawn: fill new or rebuilt cards with their remote data, put open reply boxes back, and load
 *  pictures when the reader chose "load automatically". */
export function fillFediCards(container: ParentNode): void {
  const auto = fedlinkMediaAuto();
  container.querySelectorAll<HTMLElement>(".fedi-card[data-fedi-key]").forEach((card) => {
    const key = card.dataset.fediKey!;
    const item = itemsByKey.get(key);
    if (!item) return;
    if (card.dataset.fediFilled !== card.dataset.fediSig) {
      fillCard(card, item);
      card.dataset.fediFilled = card.dataset.fediSig;
    }
    const box = composers.get(key);
    if (box && !card.contains(box)) {
      card.append(box);
    }
    if (box && focusedComposer?.key === key) {
      const input = box.querySelector<HTMLTextAreaElement>("textarea");
      if (input && document.activeElement !== input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(focusedComposer.start, focusedComposer.end);
      }
    }
    if (fediMediaShouldLoad(auto, false)) {
      const showing = !item.summary || cwOpen.has(key);
      if (showing) for (const a of item.attachments) if (a.kind === "image") void loadPicture(a.url);
      if (item.actor.avatar) void loadPicture(item.actor.avatar);
    }
  });
  focusedComposer = null;
}

function fillCard(card: HTMLElement, item: FediItem): void {
  const key = cardKeyOf(item);
  fillFediCard(card, item, cardView(item), {
    picture: (att, i) => pictureView(att.url, { sensitive: item.sensitive, cw: !!item.summary, revealKey: `${key}:${i}` }),
    avatar: (url) => (url ? pictureView(url, { sensitive: false, cw: false, revealKey: "" }) : { state: "idle" }),
    mask,
  });
}

// ---------------------------------------------------------------- names for Activity, Blocklists, Moderation

/** The label of a remote author key (`fedi:<actor>`): the display name or handle seen in the inbox, else a guess from
 *  the actor URL (`@user@host`); null for a Radica key. Plain text: put it in with `textContent`. */
export function fediAuthorLabel(key: string): string | null {
  if (!isFediKey(key)) return null;
  const a = feed.actors.get(key);
  if (a) return fediActorLabel(a, mask);
  const raw = key.slice("fedi:".length);
  try {
    const u = new URL(raw);
    const last = decodeURIComponent(u.pathname.replace(/\/+$/, "").split("/").pop() ?? "").replace(/^@/, "");
    return last ? `@${last}@${u.host}` : u.host;
  } catch {
    return raw;
  }
}

/** A remote author seen in the inbox, if any (for profile links). */
export function fediActorOf(key: string): FediActor | undefined {
  return feed.actors.get(key);
}

const ROW_STYLE = "display: flex; justify-content: space-between; align-items: center; gap: 8px;";

/** A Blocklists "Hidden" row for a remote author: label and an Unhide button the Blocklists handler already knows
 *  (`data-act="unhide-user"`, `data-pk`). Built with DOM properties: no remote text through HTML. */
export function fediHiddenRow(key: string): HTMLElement {
  const row = document.createElement("div");
  row.setAttribute("style", ROW_STYLE);
  const label = document.createElement("span");
  label.setAttribute("style", "overflow: hidden; text-overflow: ellipsis; white-space: nowrap;");
  label.textContent = fediAuthorLabel(key) ?? key;
  label.title = key.slice("fedi:".length);
  const small = document.createElement("small");
  small.setAttribute("style", "color: var(--text-muted);");
  small.textContent = " fediverse";
  label.append(small);
  const btn = document.createElement("button");
  btn.className = "btn-secondary btn-sm";
  btn.dataset.act = "unhide-user";
  btn.dataset.pk = key;
  btn.textContent = "Unhide";
  btn.setAttribute("aria-label", `Unhide ${label.firstChild?.textContent ?? "author"}`);
  row.append(label, btn);
  return row;
}

/** A Blocklists "My reports" row for a fediverse note (`data-act="unreport"` as for Radica posts). */
export function fediReportRow(author: string, id: string, reason: string): HTMLElement {
  const row = document.createElement("div");
  row.setAttribute("style", ROW_STYLE);
  const label = document.createElement("span");
  label.setAttribute("style", "overflow: hidden; text-overflow: ellipsis; white-space: nowrap;");
  const b = document.createElement("b");
  b.textContent = fediAuthorLabel(author) ?? author;
  const small = document.createElement("small");
  small.setAttribute("style", "color: var(--text-muted);");
  small.textContent = reason ? ` : "${reason.slice(0, 40)}"` : "";
  label.append("Fediverse post by ", b, small);
  const btn = document.createElement("button");
  btn.className = "btn-secondary btn-sm";
  btn.dataset.act = "unreport";
  btn.dataset.author = author;
  btn.dataset.postId = id;
  btn.textContent = "Unreport";
  row.append(label, btn);
  return row;
}

// ---------------------------------------------------------------- pictures (moderation layer 1)

function pictureView(url: string, o: { sensitive: boolean; cw: boolean; revealKey: string }): FediPictureView {
  const p = pictures.get(url);
  if (!p) return { state: "idle" };
  if (p.status === "loading") return { state: "loading" };
  const v = fediMediaVerdict({ score: p.score, sensitive: o.sensitive, contentWarning: o.cw });
  if ((v === "shown" || v === "blurred") && !p.src) return { state: "unverified" };
  if (v === "shown") return { state: "shown", src: p.src! };
  if (v === "blurred") return o.revealKey && revealed.has(o.revealKey) ? { state: "revealed", src: p.src! } : { state: "blurred", src: p.src! };
  return { state: v };
}

/** Fetch (no cookies, no referrer, https), scan on this device, keep the verdict. Scanner missing or fetch refused:
 *  unverified (not shown). */
async function loadPicture(url: string): Promise<void> {
  if (pictures.has(url)) return;
  pictures.set(url, { status: "loading", score: null, src: null });
  repaintPicture(url);
  let score: number | null = null;
  let src: string | null = null;
  try {
    const r = await fetchFediMedia(url, { allowHttp: !!TESTNET });
    if (r.ok) {
      const scan = await analyzeImageFile(new File([r.blob], "fediverse-picture", { type: r.type }));
      score = scan.unverified ? null : scan.score;
      if (score !== null && fediMediaVerdict({ score }) !== "blocked") src = URL.createObjectURL(r.blob);
    }
  } catch {
    score = null;
  }
  pictures.set(url, { status: "done", score, src });
  while (pictures.size > MAX_PICTURES) {
    const [oldUrl, old] = pictures.entries().next().value as [string, Picture];
    if (old.src) URL.revokeObjectURL(old.src);
    pictures.delete(oldUrl);
  }
  repaintPicture(url);
}

/** Repaint every slot and avatar showing `url` (cards stay; only the picture part changes). */
function repaintPicture(url: string): void {
  document.querySelectorAll<HTMLElement>(".fedi-card[data-fedi-key]").forEach((card) => {
    const key = card.dataset.fediKey!;
    const item = itemsByKey.get(key);
    if (!item) return;
    item.attachments.forEach((att, i) => {
      if (att.url !== url) return;
      const slot = card.querySelector<HTMLElement>(`[data-fedi-media="${i}"]`);
      if (slot) paintFediPicture(slot, att, pictureView(url, { sensitive: item.sensitive, cw: !!item.summary, revealKey: `${key}:${i}` }), item.url);
    });
    if (item.actor.avatar === url) {
      const av = card.querySelector<HTMLElement>('[data-fedi-act="avatar"]');
      if (av) paintFediAvatar(av, item.actor, pictureView(url, { sensitive: false, cw: false, revealKey: "" }));
    }
  });
}

// ---------------------------------------------------------------- card actions

async function onCardClick(e: Event): Promise<void> {
  const target = e.target as Element | null;
  const btn = target?.closest<HTMLElement>("[data-fedi-act]");
  const card = btn?.closest<HTMLElement>(".fedi-card[data-fedi-key]");
  if (!btn || !card) return;
  const key = card.dataset.fediKey!;
  const item = itemsByKey.get(key);
  if (!item) return;
  e.preventDefault();
  e.stopPropagation();
  switch (btn.dataset.fediAct) {
    case "cw":
      toggleCw(card, key, item);
      return;
    case "avatar":
      if (item.actor.avatar) void loadPicture(item.actor.avatar);
      return;
    case "load-media": {
      const i = Number(btn.closest<HTMLElement>("[data-fedi-media]")?.dataset.fediMedia);
      const att: FediAttachment | undefined = item.attachments[i];
      if (att && att.kind === "image") void loadPicture(att.url);
      return;
    }
    case "reveal-media": {
      const i = Number(btn.closest<HTMLElement>("[data-fedi-media]")?.dataset.fediMedia);
      revealed.add(`${key}:${i}`);
      const att = item.attachments[i];
      if (att) repaintPicture(att.url);
      return;
    }
    case "like":
      return void toggleLike(item);
    case "reply":
      return toggleComposer(card, key, item);
    case "reply-cancel":
      composers.get(key)?.remove();
      composers.delete(key);
      card.querySelector<HTMLElement>('[data-fedi-act="reply"]')?.setAttribute("aria-expanded", "false");
      card.querySelector<HTMLElement>('[data-fedi-act="reply"]')?.focus();
      return;
    case "reply-send":
      return void sendReply(card, key, item, btn);
    case "hide":
      return void hideAuthor(item);
    case "report":
      return void report(item);
    case "remove":
      return void removeForAll(item);
  }
}

function toggleCw(card: HTMLElement, key: string, item: FediItem): void {
  const open = !cwOpen.has(key);
  if (open) cwOpen.add(key);
  else cwOpen.delete(key);
  const body = card.querySelector<HTMLElement>(".fedi-body");
  if (body) body.hidden = !open;
  const b = card.querySelector<HTMLElement>('[data-fedi-act="cw"]');
  if (b) {
    b.textContent = open ? "Hide" : "Show";
    b.setAttribute("aria-expanded", String(open));
  }
  if (open && fedlinkMediaAuto()) for (const a of item.attachments) if (a.kind === "image") void loadPicture(a.url);
}

function needClient(action: string): FedlinkClient | null {
  if (!deps.requireIdentity(action)) return null;
  if (!client || snapshot?.claim.state !== "claimed") {
    showToast("Claim your fediverse handle first: Identity → Fediverse.", "info");
    return null;
  }
  return client;
}

async function toggleLike(item: FediItem): Promise<void> {
  const c = needClient("like fediverse posts");
  if (!c || likePending.has(item.object)) return;
  const want = !outboxState.liked.has(item.object);
  likePending.set(item.object, want);
  deps.renderTimeline();
  try {
    if (want) await c.like(item.object);
    else await c.unlike(item.object);
    outboxState = fediOutboxState(c.outboxes ?? snapshot?.outboxes ?? []);
    if (snapshot && c.outboxes) snapshot = { ...snapshot, outboxes: c.outboxes };
  } catch (e) {
    showToast(`Could not ${want ? "like" : "unlike"} it: ${fediErrorText(e)}`, "error");
  } finally {
    likePending.delete(item.object);
    deps.renderTimeline();
  }
}

function toggleComposer(card: HTMLElement, key: string, item: FediItem): void {
  const replyBtn = card.querySelector<HTMLElement>('[data-fedi-act="reply"]');
  const open = composers.get(key);
  if (open) {
    open.remove();
    composers.delete(key);
    replyBtn?.setAttribute("aria-expanded", "false");
    return;
  }
  if (!needClient("reply on the fediverse")) return;
  const box = document.createElement("div");
  box.className = "fedi-reply-composer";
  const input = document.createElement("textarea");
  input.className = "composer-input fedi-reply-input";
  input.rows = 2;
  input.maxLength = MAX_REPLY_CHARS;
  input.placeholder = "Write a reply…";
  input.setAttribute("aria-label", `Reply to ${item.actor.handle}`);
  const count = document.createElement("span");
  count.className = "fedi-reply-count";
  count.setAttribute("aria-live", "polite");
  const counter = () => void (count.textContent = `${[...input.value].length}/${MAX_REPLY_CHARS} · public on the fediverse; the bridge adds the mention`);
  counter();
  input.addEventListener("input", counter);
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      box.querySelector<HTMLElement>('[data-fedi-act="reply-send"]')?.click();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      box.querySelector<HTMLElement>('[data-fedi-act="reply-cancel"]')?.click();
    }
  });
  const send = document.createElement("button");
  send.type = "button";
  send.className = "btn-primary btn-sm";
  send.dataset.fediAct = "reply-send";
  send.textContent = "Send";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "btn-secondary btn-sm";
  cancel.dataset.fediAct = "reply-cancel";
  cancel.textContent = "Cancel";
  box.append(input, send, cancel, count);
  composers.set(key, box);
  card.append(box);
  replyBtn?.setAttribute("aria-expanded", "true");
  input.focus();
}

async function sendReply(card: HTMLElement, key: string, item: FediItem, btn: HTMLElement): Promise<void> {
  const c = needClient("reply on the fediverse");
  const input = composers.get(key)?.querySelector<HTMLTextAreaElement>("textarea");
  if (!c || !input) return;
  const text = input.value.trim();
  if (!text) return void showToast("Write something first.", "info");
  if ([...text].length > MAX_REPLY_CHARS) return void showToast(`Replies are at most ${MAX_REPLY_CHARS} characters.`, "warning");
  const check = analyzeTextContent(text);
  if (check.containsPII || check.isToxic) {
    const ok = await confirmDialog(`Local moderation warning: ${check.warnings.join(", ") || "flagged content"}. Your reply is public on the fediverse. Send anyway?`, { okLabel: "Send anyway" });
    if (!ok) return;
  }
  try {
    await withBusy(btn, "Sending…", () => c.reply(item.object, text));
  } catch (e) {
    return void showToast(`Could not send the reply: ${fediErrorText(e)}`, "error");
  }
  composers.get(key)?.remove();
  composers.delete(key);
  outboxState = fediOutboxState(c.outboxes ?? snapshot?.outboxes ?? []);
  if (snapshot && c.outboxes) snapshot = { ...snapshot, outboxes: c.outboxes };
  showToast("Reply sent through the bridge: it reaches the fediverse within a minute or two.", "info");
  deps.renderTimeline();
  card.querySelector<HTMLElement>('[data-fedi-act="reply"]')?.focus();
}

async function hideAuthor(item: FediItem): Promise<void> {
  const name = item.actor.handle;
  if (!(await confirmDialog(`Hide everything from ${name} on this device?\n\nTheir fediverse posts and activity disappear here. You can unhide them in Blocklists.`, { danger: true }))) return;
  setHiddenUser(safeStorage, item.authorKey, true);
  showToast(`Hidden ${name} on this device.`, "info");
  deps.renderTimeline();
  deps.moderationChanged();
}

async function report(item: FediItem): Promise<void> {
  const me = deps.me();
  if (!me || !deps.requireIdentity("report content")) return;
  const handle = item.actor.handle;
  const reason = await promptDialog(
    `Report this fediverse post by ${handle}?\n\nWhy (spam, abuse, illegal content…)? It is hidden for you and for whoever trusts your blocklist; Radica's maintainer and moderators are notified.`,
  );
  if (reason === null) return;
  try {
    await submitContentReport({
      author: item.authorKey,
      targetId: item.object,
      reason,
      reporterPubkey: me,
      authorDisplayName: handle,
      logs: freenet,
      sink: freenet,
      extra: { fedi: { url: item.url ?? item.object, handle } },
    });
    showToast("Post reported.");
  } catch (e) {
    showToast(`Could not report: ${(e as Error)?.message || e}`, "error");
  }
  deps.renderTimeline();
  deps.moderationChanged();
}

async function removeForAll(item: FediItem): Promise<void> {
  if (!deps.amGlobalMod()) return;
  if (!(await confirmDialog(`Remove this fediverse post by ${item.actor.handle} for everyone who follows Radica's moderation?`, { danger: true }))) return;
  await deps.globalRemove(item.authorKey, item.object, { fedi: { url: item.url ?? item.object, handle: item.actor.handle } });
  deps.moderationChanged();
}

// ---------------------------------------------------------------- Identity → Fediverse tab

function setText(id: string, text: string, tone?: "error"): void {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

function connectionNote(s: FedlinkSnapshot | null): { text: string; error: boolean } | null {
  const c = s?.connection;
  if (!c) return s?.error ? { text: `Cannot reach the bridge right now (${s.error}). Radica tries again every minute.`, error: true } : null;
  if (c.state === "unsupported") {
    return c.reason === "domain" && c.domain
      ? { text: `The bridge says it is ${c.domain}: check the bridge domain in Settings.`, error: true }
      : { text: "This bridge does not support Radica yet.", error: true };
  }
  if (c.state === "unreachable") return { text: "Cannot reach the bridge right now. Radica tries again every minute.", error: true };
  return null;
}

/** Draw the Fediverse tab from the last snapshot (all remote values through textContent). */
function renderTab(): void {
  if (!deps) return;
  const bridge = loadFedlinkBridge();
  const noBridge = !bridge;
  setText("fedi-bridge-domain", bridge ? bridge.domain : "none");
  if (TESTNET) {
    const manualInput = $<HTMLInputElement>("fedi-manual-handle-input");
    if (manualInput) manualInput.placeholder = exampleHandle();
  }
  const signedIn = !!deps.me();
  const s = snapshot;
  const status = $("fedi-bridge-status");
  if (status) {
    const state = noBridge
      ? "none"
      : !signedIn || (!client && !s)
        ? "idle"
        : connecting || !s
          ? "connecting"
          : (s.connection?.state ?? "unreachable");
    status.dataset.state = state;
    status.textContent =
      { none: "No bridge", idle: "Not connected", connecting: "Connecting…", connected: "Connected", unsupported: "Not supported", unreachable: "Unreachable" }[state] ?? state;
  }
  const refresh = $<HTMLButtonElement>("fedi-refresh-btn");
  if (refresh && refresh.getAttribute("aria-busy") !== "true") refresh.disabled = !signedIn || noBridge;

  const connected = s?.connection?.state === "connected";
  const claim = s?.claim ?? { state: "none" as const };
  const claimed = claim.state === "claimed";
  const handle = claimed ? fediHandle(claim.handle) : "";
  setText("fedi-handle-val", claimed ? handle : claim.state === "pending" ? "Claim pending…" : "Not claimed");
  const copy = $<HTMLButtonElement>("fedi-copy-handle-btn");
  if (copy) copy.hidden = !claimed;
  const claimBtn = $<HTMLButtonElement>("fedi-claim-btn");
  if (claimBtn) {
    claimBtn.hidden = claimed;
    if (claimBtn.getAttribute("aria-busy") !== "true") claimBtn.disabled = noBridge || !connected || claim.state !== "none";
  }
  const manual = $("fedi-manual-claim");
  if (manual) manual.hidden = claim.state !== "needs-handle";
  const manualBtn = $<HTMLButtonElement>("fedi-manual-claim-btn");
  if (manualBtn && manualBtn.getAttribute("aria-busy") !== "true") manualBtn.disabled = !connected || claim.state !== "needs-handle";

  const note = connectionNote(s);
  if (noBridge) setText("fedi-claim-status", TESTNET_NO_BRIDGE_TEXT);
  else if (!signedIn) setText("fedi-claim-status", "");
  else if (note) setText("fedi-claim-status", note.text, note.error ? "error" : undefined);
  else if (s?.errorCode === "signin-needed") setText("fedi-claim-status", fediErrorText(new FedlinkError("signin-needed", "")), "error");
  else if (claim.state === "none" && claim.reason) setText("fedi-claim-status", `The bridge refused the claim: ${claim.reason}`, "error");
  else if (claim.state === "pending") setText("fedi-claim-status", "Claim sent. Waiting for the bridge; this can take a few minutes.");
  else if (claim.state === "needs-handle") setText("fedi-claim-status", "This bridge is older: type the handle it mirrors for you below.", "error");
  else if (claimed) setText("fedi-claim-status", "Claimed: people on the fediverse can follow this handle.");
  else setText("fedi-claim-status", connected ? "" : s ? "" : "Connecting to the bridge…");

  const canFollow = !noBridge && connected && claimed;
  const input = $<HTMLInputElement>("fedi-follow-input");
  if (input) input.disabled = !canFollow;
  const followBtn = $<HTMLButtonElement>("fedi-follow-btn");
  if (followBtn && followBtn.getAttribute("aria-busy") !== "true") followBtn.disabled = !canFollow;
  // without a bridge the disabled controls point screen readers at the reason (the status line above)
  for (const el of [refresh, claimBtn, input, followBtn]) describedByReason(el, noBridge);
  renderLimits();
  renderAliases(canFollow);

  const accountError = s?.account?.error || (s?.error && connected ? s.error : "");
  const errEl = $("fedi-account-error");
  if (errEl) {
    errEl.textContent = accountError ? `The bridge reports: ${accountError}` : "";
    errEl.hidden = !accountError;
  }
  renderFollowing();
  renderFollowers();
}

/** The aliases form: the bridge's list (until the user types), and where the last `set_aliases` stands. */
function renderAliases(enabled: boolean): void {
  const input = $<HTMLInputElement>("fedi-alias-input");
  if (input) {
    input.disabled = !enabled;
    if (!aliasEdited) input.value = (snapshot?.account?.also_known_as ?? []).join(", ");
  }
  const btn = $<HTMLButtonElement>("fedi-alias-btn");
  if (btn && btn.getAttribute("aria-busy") !== "true") btn.disabled = !enabled;
  const last = snapshot?.status?.requests.find((r) => r.request?.op === "set_aliases"); // newest first
  const o = last?.outcome;
  if (!last) setText("fedi-alias-status", "");
  else if (!o || !isFinal(o)) setText("fedi-alias-status", "Saving… the bridge looks the accounts up; this can take a few minutes.");
  else if (isUnreadableRequest(o)) setText("fedi-alias-status", "This bridge cannot do this yet.", "error");
  else if (o.status === "done") setText("fedi-alias-status", (snapshot?.account?.also_known_as.length ?? 0) ? "Saved: your old account can move here now." : "Saved.");
  else setText("fedi-alias-status", `The bridge refused: ${(o as { reason?: string; error?: string }).reason ?? (o as { error?: string }).error}`, "error");
}

async function saveAliases(e: Event): Promise<void> {
  e.preventDefault();
  const input = $<HTMLInputElement>("fedi-alias-input");
  const c = needClient("move followers here");
  if (!input || !c) return;
  const aliases = input.value.split(/[\s,]+/).filter(Boolean);
  try {
    await withBusy($("fedi-alias-btn"), "Saving…", async () => {
      await c.setAliases(aliases);
      aliasEdited = false;
      onSnapshot(await c.refresh());
    });
  } catch (err) {
    setText("fedi-alias-status", fediErrorText(err), "error");
  }
}

/** Add (or remove) `#fedi-claim-status` to a control's `aria-describedby`, keeping its other ids. */
function describedByReason(el: HTMLElement | null, on: boolean): void {
  if (!el) return;
  const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((id) => id && id !== "fedi-claim-status");
  if (on) ids.push("fedi-claim-status");
  if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
}

/** The example handle in the manual claim field and its hint: a testnet names its own bridge, never production's. */
function exampleHandle(): string {
  if (!TESTNET) return "@name@radica.freenet-fedlink.com";
  return `@name@radica.${loadFedlinkBridge()?.domain ?? "localhost:7721"}`;
}

function renderLimits(): void {
  const hint = $("fedi-follow-hint");
  if (!hint) return;
  let span = hint.querySelector<HTMLElement>(".fedi-limits");
  if (!span) {
    span = document.createElement("span");
    span.className = "fedi-limits";
    hint.append(" ", span);
  }
  const s = snapshot;
  if (!s?.account) {
    span.textContent = `Limits: ${FOLLOWS_PER_DAY} follows and unfollows a day, ${LIKES_PER_DAY} likes a day, ${MAX_FOLLOWING} followed accounts.`;
    return;
  }
  const c = outboxCounts(s.outboxes, Math.floor(Date.now() / 1000), s.account.following.length);
  span.textContent = `Today: ${c.follows} of ${FOLLOWS_PER_DAY} follows and unfollows, ${c.likes} of ${LIKES_PER_DAY} likes; following ${c.following} of ${MAX_FOLLOWING}.`;
}

function accountRow(name: string, title: string, state: string, action: HTMLElement | null): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "fedi-account-row";
  const n = document.createElement("span");
  n.className = "fedi-account-name";
  n.textContent = name;
  n.title = title;
  const st = document.createElement("span");
  st.className = "fedi-account-state";
  st.textContent = state;
  li.append(n, st);
  if (action) li.append(action);
  return li;
}

function renderFollowing(): void {
  const list = $("fedi-following-list");
  if (!list) return;
  const s = snapshot;
  const follows = s?.account ? fediFollows(s.account, s.outboxes) : [];
  setText("fedi-following-count", String(follows.filter((f) => !f.unfollowing).length));
  list.replaceChildren(
    ...follows.map((f) => {
      const name = f.handle ?? f.actor ?? f.target;
      const state = f.unfollowing ? "Unfollowing…" : f.pending ? "Pending" : f.accepted ? "Following" : "Waiting for approval";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary btn-sm";
      btn.textContent = "Unfollow";
      btn.setAttribute("aria-label", `Unfollow ${name}`);
      btn.disabled = f.unfollowing;
      btn.addEventListener("click", () => void unfollow(f.target, name, btn));
      return accountRow(name, f.actor ?? f.target, state, btn);
    }),
  );
}

function followersOf(entries: readonly InboxEntry[]): FediActor[] {
  const seen = new Map<string, FediActor>();
  for (const e of entries) if (e.item.type === "followed") {
    const a = fediActor(e.item.actor);
    seen.set(a.key, a);
  }
  return [...seen.values()];
}

function renderFollowers(): void {
  const list = $("fedi-followers-list");
  if (!list) return;
  const followers = snapshot?.inbox ? followersOf(snapshot.inbox.entries) : [];
  setText("fedi-followers-count", String(followers.length));
  list.replaceChildren(
    ...followers.map((a) => {
      let link: HTMLAnchorElement | null = null;
      if (a.url) {
        link = document.createElement("a");
        link.className = "btn-secondary btn-sm";
        link.dataset.fediSlot = "profile";
        link.href = a.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer nofollow";
        link.textContent = "Profile";
        link.setAttribute("aria-label", `Open the profile of ${a.handle}`);
      }
      return accountRow(a.name ? `${mask(a.name)} (${a.handle})` : a.handle, a.handle, "", link);
    }),
  );
}

// ---------------------------------------------------------------- tab actions

function privacyKey(me: string): string {
  return `radica_fedlink_${me}_privacy`; // a fedlink cache key of this persona: dropped on sign-out, asked again after
}

async function privacyOk(me: string): Promise<boolean> {
  if (safeStorage.getItem(privacyKey(me)) === "1") return true;
  const ok = await confirmDialog(
    "Following through a public bridge publishes your fediverse handle, who you follow, your likes and your replies on the fediverse, under a name linked to your Radica persona. The bridge operator sees them too.\n\nFollow anyway?",
    { okLabel: "Follow" },
  );
  if (ok) safeStorage.setItem(privacyKey(me), "1");
  return ok;
}

function showFollowError(text: string): void {
  const el = $("fedi-follow-error");
  const input = $<HTMLInputElement>("fedi-follow-input");
  if (el) {
    el.textContent = text;
    el.hidden = !text;
  }
  if (input) {
    if (text) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
}

async function follow(e: Event): Promise<void> {
  e.preventDefault();
  const me = deps.me();
  const input = $<HTMLInputElement>("fedi-follow-input");
  const btn = $<HTMLButtonElement>("fedi-follow-btn");
  if (!me || !input || !client) return;
  const value = input.value.trim();
  showFollowError("");
  if (!value) return showFollowError("Type a handle like user@mastodon.social or a profile address.");
  if (!(await privacyOk(me))) return;
  try {
    await withBusy(btn, "Following…", () => client!.follow(value));
  } catch (err) {
    return showFollowError(fediErrorText(err));
  }
  input.value = "";
  if (snapshot && client.outboxes) snapshot = { ...snapshot, outboxes: client.outboxes };
  showToast(`Follow sent for ${value}. It shows as accepted once their server answers.`, "info");
  renderTab();
}

async function unfollow(target: string, name: string, btn: HTMLButtonElement): Promise<void> {
  const c = client;
  if (!c) return;
  try {
    await withBusy(btn, "Unfollowing…", () => c.unfollow(target));
  } catch (err) {
    return void showToast(`Could not unfollow ${name}: ${fediErrorText(err)}`, "error");
  }
  if (snapshot && c.outboxes) snapshot = { ...snapshot, outboxes: c.outboxes };
  rebuildFeed();
  renderTab();
  deps.renderTimeline();
}

async function refreshNow(btn: HTMLElement | null): Promise<void> {
  const c = await ensureClient();
  if (!c) return;
  if (!c.polling) return void start();
  connecting = !snapshot;
  renderTab();
  await withBusy(btn, "Refreshing…", async () => onSnapshot(await c.refresh())).catch(() => {});
}

async function claim(btn: HTMLElement | null, handle?: string): Promise<void> {
  const c = await ensureClient();
  if (!c) return;
  try {
    await withBusy(btn, "Claiming…", async () => {
      if (c.connection?.state !== "connected") onSnapshot(await c.refresh());
      if (handle !== undefined) await c.claimWithHandle(handle);
      else await c.claim();
      onSnapshot(await c.refresh());
    });
  } catch (err) {
    setText("fedi-claim-status", `Could not send the claim: ${fediErrorText(err)}`, "error");
    return;
  }
  if (!c.polling) void start();
}

// ---------------------------------------------------------------- Settings → Fediverse bridge

function fillSettings(): void {
  const b = loadFedlinkBridge();
  const domain = $<HTMLInputElement>("fedi-bridge-domain-input");
  const key = $<HTMLInputElement>("fedi-bridge-key-input");
  if (domain) domain.value = b?.domain ?? "";
  if (key) key.value = b?.key ?? "";
  if (!b) setText("fedi-bridge-msg", TESTNET_NO_BRIDGE_TEXT);
  const media = $<HTMLInputElement>("fedi-media-toggle");
  if (media) media.checked = fedlinkMediaAuto();
}

/** The field to mark and focus for a refused bridge: for `production` the one that names the production bridge. */
function bridgeErrorField(error: FedlinkBridgeError | null, key: string): "domain" | "key" | null {
  if (error === "production") return isProductionFedlinkBridge({ key }) ? "key" : "domain";
  return error;
}

function showBridgeError(error: FedlinkBridgeError | null, keyInput = ""): void {
  const el = $("fedi-bridge-error");
  const domain = $<HTMLInputElement>("fedi-bridge-domain-input");
  const key = $<HTMLInputElement>("fedi-bridge-key-input");
  const field = bridgeErrorField(error, keyInput);
  const text =
    error === "production"
      ? "A testnet build never talks to the production bridge (freenet-fedlink.com)."
      : error === "domain"
        ? TESTNET
          ? "Enter the bridge's domain, like localhost:7721."
          : "Enter the bridge's domain, like freenet-fedlink.com."
        : error === "key"
          ? "The bridge key is the bridge's public key in base58 (32 bytes)."
          : "";
  if (el) {
    el.textContent = text;
    el.hidden = !text;
  }
  for (const [input, f] of [[domain, "domain"], [key, "key"]] as const) {
    if (!input) continue;
    if (field === f) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
}

function initSettings(): void {
  if (TESTNET) {
    const domain = $<HTMLInputElement>("fedi-bridge-domain-input");
    if (domain) domain.placeholder = "localhost:7721"; // a testnet never takes the production bridge
  }
  fillSettings();
  $("fedi-bridge-save-btn")?.addEventListener("click", () => {
    const domain = $<HTMLInputElement>("fedi-bridge-domain-input")?.value ?? "";
    const key = $<HTMLInputElement>("fedi-bridge-key-input")?.value ?? "";
    const r = saveFedlinkBridge({ domain, key });
    if (!r.ok) {
      showBridgeError(r.error, key);
      setText("fedi-bridge-msg", "");
      const field = bridgeErrorField(r.error, key);
      ($(field === "domain" ? "fedi-bridge-domain-input" : "fedi-bridge-key-input") as HTMLInputElement | null)?.focus();
      return;
    }
    showBridgeError(null);
    fillSettings();
    setText("fedi-bridge-msg", r.changed ? "Saved. Radica now talks to this bridge." : "No change.");
    if (r.changed) restartClient();
  });
  $("fedi-bridge-reset-btn")?.addEventListener("click", () => {
    const before = loadFedlinkBridge();
    const after = resetFedlinkBridge();
    showBridgeError(null);
    fillSettings();
    const changed = before?.domain !== after?.domain || before?.key !== after?.key;
    setText(
      "fedi-bridge-msg",
      !after ? `This testnet has no default bridge. ${TESTNET_NO_BRIDGE_TEXT}` : changed ? "Back to the default bridge." : "Already the default bridge.",
    );
    if (changed) restartClient();
  });
  $<HTMLInputElement>("fedi-media-toggle")?.addEventListener("change", (e) => {
    setFedlinkMediaAuto((e.target as HTMLInputElement).checked);
    deps.renderTimeline();
  });
}

// ---------------------------------------------------------------- external links

/** Every link to a remote server that the fediverse UI draws. */
const FEDI_LINKS = "a.fedi-link[href], a[data-fedi-slot][href]";

/** Open a fediverse link outside Radica, as post links do: the native shell when there is one, else a new tab
 *  (inside Freenet's sandboxed frame a popup, or the shell page itself when popups are blocked). http(s) only. */
export function openFediLink(e: MouseEvent, a: HTMLAnchorElement): void {
  if (e.defaultPrevented) return; // the native shell took it already (main.ts' document handler)
  const href = safeHttpUrl(a.getAttribute("href"));
  if (!href) return void e.preventDefault();
  if (openExternalUrl(href)) return void e.preventDefault();
  if (window.parent === window) return; // a normal page: the browser opens the new tab (rel=noopener noreferrer)
  e.preventDefault();
  const w = window.open(href, "_blank");
  if (w) w.opener = null;
  else goTo(href);
}

// ---------------------------------------------------------------- init

export function initFediGlue(d: FediGlueDeps): void {
  deps = d;
  initSettings();
  renderTab();
  $("fedi-refresh-btn")?.addEventListener("click", (e) => void refreshNow(e.currentTarget as HTMLElement));
  $("fedi-claim-btn")?.addEventListener("click", (e) => void claim(e.currentTarget as HTMLElement));
  $("fedi-manual-claim-btn")?.addEventListener("click", (e) => {
    const v = $<HTMLInputElement>("fedi-manual-handle-input")?.value.trim() ?? "";
    if (!v) return setText("fedi-claim-status", `Type the handle first, like ${exampleHandle()}.`, "error");
    void claim(e.currentTarget as HTMLElement, v);
  });
  $("fedi-manual-handle-input")?.addEventListener("input", () => {
    const btn = $<HTMLButtonElement>("fedi-manual-claim-btn");
    if (btn && snapshot?.claim.state === "needs-handle") btn.disabled = !($<HTMLInputElement>("fedi-manual-handle-input")?.value.trim());
  });
  $("fedi-copy-handle-btn")?.addEventListener("click", async () => {
    const h = snapshot?.claim.state === "claimed" ? fediHandle(snapshot.claim.handle) : "";
    if (!h) return;
    try {
      await navigator.clipboard.writeText(h);
      showToast("Fediverse handle copied.", "info");
    } catch {
      showToast(h, "info", 8000);
    }
  });
  $("fedi-follow-form")?.addEventListener("submit", (e) => void follow(e));
  $("fedi-follow-input")?.addEventListener("input", () => showFollowError(""));
  $("fedi-alias-form")?.addEventListener("submit", (e) => void saveAliases(e));
  $("fedi-alias-input")?.addEventListener("input", () => void (aliasEdited = true));
  // the tab starts the bridge: opening it is the user's go-ahead (nothing runs before, unless they claimed already)
  const panel = $("identity-panel-fediverse");
  if (panel) {
    new MutationObserver(() => {
      if (panel.hidden || !deps.me()) return;
      fillSettings();
      renderTab();
      void start();
    }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  }
  $("identity-modal") && new MutationObserver(() => {
    if (tabOpen() && deps.me()) {
      renderTab();
      void start();
    }
  }).observe($("identity-modal")!, { attributes: true, attributeFilter: ["style"] });
  // card actions: one listener for every feed that shows fediverse cards; fediverse links (cards, Followers,
  // Moderation rows) open through the app's safe opener
  document.addEventListener("click", (e) => {
    const t = e.target as Element | null;
    if (t?.closest?.(".fedi-card [data-fedi-act]")) return void onCardClick(e);
    const a = t?.closest?.<HTMLAnchorElement>(FEDI_LINKS);
    if (a) openFediLink(e, a);
  });
}
