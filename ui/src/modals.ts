// Every popup is a `.modal-overlay` that the page shows and hides with its inline `display`. Escape and a click on the
// dimmed area around the card close the top one, through the popup's own close or cancel button, so whatever that
// button resets still runs.

const CLOSE_BUTTON = '[id$="-close-btn"], [id$="-cancel-btn"]';
const PAGES = ".chat-page, .rail-page";

const zIndex = (el: Element): number => Number(getComputedStyle(el).zIndex) || 0; // "auto" counts as 0

/** Sort as drawn, topmost last (page order on a tie). A popup inside a page is drawn at the level of that page. */
function drawnOrder(layers: HTMLElement[]): HTMLElement[] {
  const level = new Map(layers.map((l) => [l, zIndex(l.closest(PAGES) ?? l)]));
  return layers.sort((a, b) => level.get(a)! - level.get(b)!);
}

/** The popups on screen, after the open rail page (Escape closes it too); the last one is drawn on top. */
export function openModals(): HTMLElement[] {
  return drawnOrder(Array.from(document.querySelectorAll<HTMLElement>(`${PAGES}, .modal-overlay`)).filter((m) => m.style.display !== "none" && m.style.display !== ""));
}

/** Whether any modal, rail-page, or overlay popup is currently open. */
export function hasOpenModal(): boolean {
  return openModals().length > 0;
}

/** Close a popup the way its own button does. A popup with no usable close button (the sign-in before there is an identity) stays. */
export function closeModal(modal: HTMLElement): boolean {
  const button = modal.querySelector<HTMLButtonElement>(CLOSE_BUTTON);
  if (!button) return false;
  if (button.offsetParent === null) return false; // hidden: there is nothing to go back to yet
  button.click();
  return true;
}

export function installModalDismiss(): void {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (document.querySelector(".lightbox, .gif-picker-overlay, .rm-menu:not([hidden])")) return; // these close first, on their own
    const top = openModals().pop();
    if (!top) return;
    // a full-screen chat leaves full screen first (its button keeps the page in sync); the next Escape closes it
    if (top.classList.contains("fullscreen")) document.getElementById("chat-fullscreen-btn")?.click();
    else if (!closeModal(top)) {
      if (!top.matches(PAGES)) return; // e.g. the sign-in before there is an identity stays
      top.style.display = "none"; // no visible close button (the messenger chat)
    }
    e.preventDefault();
  });

  // press and release both on the dimmed area: a text selection dragged out of a card must not close it
  let pressedOnBackdrop: EventTarget | null = null;
  document.addEventListener("mousedown", (e) => {
    pressedOnBackdrop = (e.target as HTMLElement).classList?.contains("modal-overlay") ? e.target : null;
  });
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (!target.classList?.contains("modal-overlay") || target !== pressedOnBackdrop) return;
    pressedOnBackdrop = null;
    if (openModals().pop() === target) closeModal(target);
  });
}

// ---- Focus: pages and popups take it when they open and give it back when they close (TASK-092) ----
// The page behind a popup is `inert`, not under a native <dialog>: what is drawn above the popup (toasts, confirmDialog,
// the mention list) must stay alive, and a dialog's top layer would hide and disable it.

/** Where the focus was: the element, and the ids around it (nearest first) to find it again after a redraw. */
interface Spot {
  el: HTMLElement;
  ids: string[];
}

const POPUP_SHELLS = ".modal-overlay, .rm-modal-backdrop, .article-nl-panel";
const POPUPS = ".modal-overlay, .rm-modal-backdrop.open, .article-nl-panel, .app-dialog-backdrop, .lightbox";
const CARDS = ".modal-card, .rm-modal, .article-nl-card";
const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]:not(.focus-spot)";
const CLOSED = '[style*="display: none"]';

/** Focus `el` without scrolling; a container becomes focusable from code only. False when it cannot take the focus. */
function land(el: HTMLElement | null | undefined): boolean {
  if (!el?.getClientRects().length) return false;
  if (!el.matches(FOCUSABLE)) {
    el.tabIndex = -1;
    el.classList.add("focus-spot");
  }
  el.focus({ preventScroll: true });
  return document.activeElement === el;
}

const landInLayer = (layer: HTMLElement): boolean => land((layer.matches(POPUPS) && layer.querySelector<HTMLElement>(CARDS)) || layer);

function landBack({ el, ids }: Spot): boolean {
  return (
    land(el) ||
    land(el.closest("details:not([open])")?.querySelector("summary")) ||
    ids.some((id) => land(document.getElementById(id)) || land(document.querySelector<HTMLElement>(`[aria-controls~="${CSS.escape(id)}"]`)))
  );
}

/** Call once, after the observers that close pages (observers run in creation order) and before any script-built popup. */
export function installFocusGuard(): void {
  const feed = document.querySelector<HTMLElement>("main.main-feed")!;
  const opened = new Map<HTMLElement, Spot>(); // each open page or popup -> where the focus was before it
  const shells = Array.from(document.querySelectorAll<HTMLElement>(`${PAGES}, ${POPUP_SHELLS}`));
  let top: HTMLElement | undefined;
  let inerted: HTMLElement[] = []; // what `top` covers
  let last: Spot = { el: feed, ids: [] };

  const remember = (e: Event) => {
    if (!(e.target instanceof Element)) return;
    const layer = e.target.closest<HTMLElement>(`${PAGES}, ${POPUPS}`);
    if (layer && !opened.has(layer)) return; // the focus of what is opening, not of its opener
    const ids: string[] = [];
    for (let n: Element | null = e.target; n; n = n.parentElement) if (n.id) ids.push(n.id);
    last = { el: (e.target.closest(FOCUSABLE) ?? e.target) as HTMLElement, ids };
  };
  document.addEventListener("focusin", remember, true);
  // Safari does not focus a clicked button; a `.click()` from code is no opener
  document.addEventListener("click", (e) => e.isTrusted && remember(e), true);

  // `inert` restyles the whole feed, so it waits for the popup's first paint, or for a key: a Tab must not get out before it
  const block = () => {
    for (const el of inerted) el.inert = true;
    if (top && document.activeElement?.closest("[inert]")) landInLayer(top); // code moved the focus out in between
  };
  window.addEventListener("keydown", block, true);

  const sync = () => {
    // popups built in script are children of <body>: searching the page for them takes long under a long feed
    const all = [...new Set([...shells, ...(Array.from(document.body.children) as HTMLElement[])])];
    const layers = drawnOrder(all.filter((l) => l.matches(`${PAGES}, ${POPUPS}`) && !l.closest(CLOSED)));

    let back: Spot | undefined;
    const closed = [...opened.keys()].filter((l) => !layers.includes(l)).reverse(); // the first one opened has the real opener
    for (const layer of closed) {
      back = opened.get(layer)!;
      opened.delete(layer);
      if (layer.contains(last.el)) last = back;
    }
    const fresh = layers.filter((l) => !opened.has(l));
    if (!back && !fresh.length) return;
    for (const layer of fresh) opened.set(layer, last);

    top = layers.at(-1);
    const covered: HTMLElement[] = [];
    if (top?.matches(POPUPS)) {
      const level = zIndex(top);
      for (let n: HTMLElement = top; n !== document.body; n = n.parentElement!) {
        for (const el of Array.from(n.parentElement!.children)) {
          if (el === n || !(el instanceof HTMLElement)) continue;
          if (el.matches(POPUP_SHELLS) && !layers.includes(el)) continue; // closed: it must take the focus as it opens
          if (zIndex(el) > level) continue; // drawn above the popup: toasts, dialogs, menus
          covered.push(el);
        }
      }
    }
    for (const el of inerted) if (!covered.includes(el)) el.inert = false; // at once: the focus may go back there
    inerted = covered;
    requestAnimationFrame(() => setTimeout(block));

    const active = document.activeElement;
    if (top && fresh.includes(top)) {
      if (!top.contains(active)) landInLayer(top);
    } else if (back && (!active || active === document.body || active.closest("[inert]") || closed.some((l) => l.contains(active)))) {
      if (!landBack(back) && !(top && landInLayer(top))) land(feed);
    }
  };

  const observer = new MutationObserver(sync);
  for (const el of shells) observer.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
  observer.observe(document.body, { childList: true }); // popups built in script
  sync();
}
