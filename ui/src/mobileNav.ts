// Back / step-back (popup -> chat drawer/thread -> chat/rail page -> feed) and the phone visual-viewport sync.
// Moved out of main.ts (TASK-042); initMobileNav runs where the block was.
import { closeModal } from "./modals";
import { resolveMomentsBackAction } from "./reels.ts";
import { syncNativeCanStepBack } from "./platformBridge.ts";
import type { createMessengerChat, ChatLayoutMode } from "./messengerChat.ts";

/** main.ts state the block reads and writes: live getters/setters, the variables stay in main.ts. */
export interface MobileNavState {
  readonly activeVideoLightboxClose: (() => void) | null;
  readonly currentMomentsFilter: "all" | "photos" | "videos" | "reels" | "following";
  handleFullscreenBackExit: (() => void) | null;
  readonly currentUiZoom: number;
  lastVvh: number | null;
  lastVvt: number | null;
}

/** What the block needs from main.ts. */
export interface MobileNavDeps {
  state: MobileNavState;
  chatModal: HTMLElement;
  chatBody: HTMLElement | null;
  mailModal: HTMLElement;
  mediaModal: HTMLElement;
  mailBodyContainer: HTMLElement | null;
  mailContactsView: HTMLElement | null;
  mailReadView: HTMLElement | null;
  mailComposeView: HTMLElement | null;
  mailEmptyView: HTMLElement | null;
  isOpen(el: HTMLElement): boolean;
  isBaseLayer(el: HTMLElement): boolean;
  railPages: [HTMLElement, string][];
  isMessengerApp: boolean;
  isPickingFile(): boolean;
  isMobileTextEntry(el: Element | null): el is HTMLElement;
  currentChatLayout(): ChatLayoutMode;
  exitReelsToMoments(rerender?: boolean): void;
  closeRailPages(except?: HTMLElement): void;
  pushBackStep(step: "page" | "thread" | "drawer" | "reels"): void;
  messengerChat: Pick<ReturnType<typeof createMessengerChat>, "isThreadOpenOnMobile" | "stepBackOnMobile" | "onViewportResize">;
}

let S: MobileNavState;
let chatModal: MobileNavDeps["chatModal"];
let chatBody: MobileNavDeps["chatBody"];
let mailModal: MobileNavDeps["mailModal"];
let mediaModal: MobileNavDeps["mediaModal"];
let mailBodyContainer: MobileNavDeps["mailBodyContainer"];
let mailContactsView: MobileNavDeps["mailContactsView"];
let mailReadView: MobileNavDeps["mailReadView"];
let mailComposeView: MobileNavDeps["mailComposeView"];
let mailEmptyView: MobileNavDeps["mailEmptyView"];
let isOpen: MobileNavDeps["isOpen"];
let isBaseLayer: MobileNavDeps["isBaseLayer"];
let railPages: MobileNavDeps["railPages"];
let isMessengerApp: MobileNavDeps["isMessengerApp"];
let isPickingFile: MobileNavDeps["isPickingFile"];
let isMobileTextEntry: MobileNavDeps["isMobileTextEntry"];
let currentChatLayout: MobileNavDeps["currentChatLayout"];
let exitReelsToMoments: MobileNavDeps["exitReelsToMoments"];
let closeRailPages: MobileNavDeps["closeRailPages"];
let pushBackStep: MobileNavDeps["pushBackStep"];
let messengerChat: MobileNavDeps["messengerChat"];

let rmInfoDrawer: HTMLElement | null;

function canStepBackInRadica(): boolean {
  if (S.activeVideoLightboxClose) return true;
  if (Array.from(document.querySelectorAll<HTMLElement>(".modal-overlay")).some(isOpen)) return true;
  if (isOpen(chatModal)) {
    if (currentChatLayout() === "messenger" && (messengerChat.isThreadOpenOnMobile() || rmInfoDrawer?.classList.contains("open"))) return true;
    if (currentChatLayout() === "classic" && chatBody?.classList.contains("show-rooms")) return true;
    if (!isMessengerApp) return true;
  }
  if (isOpen(mailModal)) return true;
  if (isOpen(mediaModal) || document.body.classList.contains("reels-fullscreen-mobile")) return true;
  return railPages.some(([el]) => isOpen(el) && !isBaseLayer(el));
}

export function syncBackBridge(): void {
  syncNativeCanStepBack(canStepBackInRadica());
}

// Back, one step at a time: popup -> chat drawer/thread -> chat/rail page -> feed.
// Also works when Android's Back gesture exits HTML fullscreen (where browsers suppress popstate) or inside sandboxed iframes.
function performStepBack(): boolean {
  if (isPickingFile()) return false;
  if (S.activeVideoLightboxClose) {
    S.activeVideoLightboxClose();
    return true;
  }
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(".modal-overlay")).filter(isOpen);
  const topOverlay = overlays.pop();
  if (topOverlay && closeModal(topOverlay)) return true;
  if (isOpen(chatModal)) {
    if (currentChatLayout() === "messenger" && messengerChat.stepBackOnMobile()) return true;
    if (currentChatLayout() === "classic" && chatBody?.classList.contains("show-rooms")) {
      chatBody.classList.remove("show-rooms");
      return true;
    }
    if (isMessengerApp) return false;
  }
  if (isOpen(mailModal) && mailBodyContainer?.classList.contains("in-detail")) {
    mailBodyContainer.classList.remove("in-detail");
    if (mailContactsView) mailContactsView.style.display = "none";
    if (mailReadView) mailReadView.style.display = "none";
    if (mailComposeView) mailComposeView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
    return true;
  }
  const momentsBack = resolveMomentsBackAction({
    mediaOpen: isOpen(mediaModal),
    filter: S.currentMomentsFilter,
    bodyHasReelsClass: document.body.classList.contains("reels-fullscreen-mobile"),
  });
  if (momentsBack === "exit-reels") {
    exitReelsToMoments(true);
    if (history.state?.radica === "reels") {
      try {
        history.replaceState({ radica: "page" }, "");
      } catch {}
    }
    return true;
  }
  if (momentsBack === "clear-stale-reels") {
    exitReelsToMoments(false);
  }
  if (railPages.some(([el]) => isOpen(el) && !isBaseLayer(el))) {
    closeRailPages();
    return true;
  }
  return false;
}
function stepBackInRadica(): boolean {
  const handled = performStepBack();
  syncBackBridge();
  return handled;
}
let pendingFullscreenBack = false;

// Keep #chat-modal sized to the visible area above the soft keyboard on phones via visualViewport / virtualKeyboard.
const virtualKb = (
  navigator as Navigator & {
    virtualKeyboard?: {
      overlaysContent: boolean;
      boundingRect?: DOMRect;
      addEventListener?: (type: string, listener: () => void) => void;
    };
  }
).virtualKeyboard;
let mobileViewportRaf = 0;

function syncMobileViewport() {
  const chatIsOpen = isOpen(chatModal);
  const mailIsOpen = !!(mailModal && isOpen(mailModal));
  const fsActive = !!document.fullscreenElement;
  const textFocused = isMobileTextEntry(document.activeElement);
  if (!chatIsOpen && !mailIsOpen && !fsActive && !textFocused) {
    if (S.lastVvh !== null) {
      document.documentElement.style.removeProperty("--rm-vvh");
      S.lastVvh = null;
    }
    if (S.lastVvt !== null) {
      document.documentElement.style.removeProperty("--rm-vvt");
      S.lastVvt = null;
    }
    return;
  }
  const vv = window.visualViewport;
  if (!vv || (vv.scale && Math.abs(vv.scale - 1) >= 0.05)) {
    if (S.lastVvh !== null) {
      document.documentElement.style.removeProperty("--rm-vvh");
      S.lastVvh = null;
    }
    if (S.lastVvt !== null) {
      document.documentElement.style.removeProperty("--rm-vvt");
      S.lastVvt = null;
    }
    return;
  }
  const kbH = virtualKb?.boundingRect ? Math.round(virtualKb.boundingRect.height || 0) : 0;
  let rawH = vv ? vv.height : window.innerHeight;
  if (fsActive && textFocused && rawH >= window.innerHeight - 50) {
    const isLandscape = window.innerWidth > window.innerHeight;
    const ratio = isLandscape ? 0.50 : 0.42;
    const est = Math.min(460, Math.max(280, Math.round(window.innerHeight * ratio)));
    rawH = Math.max(180, window.innerHeight - est);
  }
  const h = Math.max(180, Math.round(kbH > 0 ? Math.min(rawH, window.innerHeight - kbH) : rawH));
  const t = Math.max(0, Math.round(vv.offsetTop));
  const zoom = S.currentUiZoom || 1; // Text Size zooms px too (cached in applyTextSize to avoid style recalc during scroll)
  const heightChanged = h !== S.lastVvh;
  if (heightChanged) {
    document.documentElement.style.setProperty("--rm-vvh", `${h / zoom}px`);
    S.lastVvh = h;
  }
  if (t !== S.lastVvt) {
    document.documentElement.style.setProperty("--rm-vvt", `${t / zoom}px`);
    S.lastVvt = t;
  }
  if (chatIsOpen && window.scrollY !== 0) window.scrollTo(0, 0);
  if (chatIsOpen && heightChanged) messengerChat.onViewportResize(h);
}

export function scheduleSyncMobileViewport() {
  if (mobileViewportRaf) return;
  mobileViewportRaf = requestAnimationFrame(() => {
    mobileViewportRaf = 0;
    syncMobileViewport();
  });
}

export function initMobileNav(deps: MobileNavDeps): void {
  ({ state: S, chatModal, chatBody, mailModal, mediaModal, mailBodyContainer, mailContactsView, mailReadView, mailComposeView, mailEmptyView } = deps);
  ({ isOpen, isBaseLayer, railPages, isMessengerApp, isPickingFile, isMobileTextEntry, currentChatLayout, exitReelsToMoments, closeRailPages, pushBackStep, messengerChat } = deps);

  rmInfoDrawer = document.getElementById("rm-info-drawer");

  new MutationObserver(() => {
    if (messengerChat.isThreadOpenOnMobile() && history.state?.radica !== "thread") pushBackStep("thread");
    syncBackBridge();
  }).observe(document.getElementById("rm-workspace")!, { attributes: true, attributeFilter: ["class"] });
  if (rmInfoDrawer) {
    new MutationObserver(() => {
      if (rmInfoDrawer!.classList.contains("open") && history.state?.radica !== "drawer") pushBackStep("drawer"); // module let: TS drops the narrowing inside the callback
      syncBackBridge();
    }).observe(rmInfoDrawer, { attributes: true, attributeFilter: ["class"] });
  }
  if (chatBody) {
    new MutationObserver(() => syncBackBridge()).observe(chatBody, { attributes: true, attributeFilter: ["class"] });
  }
  document.querySelectorAll<HTMLElement>(".modal-overlay").forEach((overlay) => {
    new MutationObserver(() => syncBackBridge()).observe(overlay, {
      attributes: true,
      attributeFilter: ["style", "hidden", "class"],
    });
  });
  syncBackBridge();
  S.handleFullscreenBackExit = () => {
    if (isPickingFile()) return;
    if (history.state?.radica) {
      pendingFullscreenBack = true;
      history.back();
      setTimeout(() => {
        if (pendingFullscreenBack) {
          pendingFullscreenBack = false;
          stepBackInRadica();
        }
      }, 50);
    } else {
      stepBackInRadica();
    }
  };
  window.addEventListener("popstate", () => {
    if (isPickingFile()) return;
    pendingFullscreenBack = false;
    stepBackInRadica();
  });
  window.addEventListener("message", (ev) => {
    if (ev.data?.type === "radica_native_back") {
      if (isPickingFile()) return;
      pendingFullscreenBack = false;
      stepBackInRadica();
    }
  });
  // no overlaysContent: interactive-widget=resizes-content (and the Android app's own IME padding) already shrink the page;
  // overlaying on top of that made the keyboard count twice in the Android app and hid half the composer
  virtualKb?.addEventListener?.("geometrychange", syncMobileViewport);

  window.visualViewport?.addEventListener("resize", scheduleSyncMobileViewport, { passive: true });
  window.visualViewport?.addEventListener("scroll", scheduleSyncMobileViewport, { passive: true });
  window.addEventListener("resize", scheduleSyncMobileViewport, { passive: true });
  document.addEventListener("fullscreenchange", () => {
    syncMobileViewport();
    setTimeout(syncMobileViewport, 80);
    setTimeout(syncMobileViewport, 220);
  });
  new MutationObserver(scheduleSyncMobileViewport).observe(chatModal, { attributes: true, attributeFilter: ["style", "class"] });
  if (mailModal) new MutationObserver(scheduleSyncMobileViewport).observe(mailModal, { attributes: true, attributeFilter: ["style", "class"] });
  document.addEventListener("focusin", (e) => {
    const t = e.target as HTMLElement | null;
    if (!isMobileTextEntry(t)) return;
    requestAnimationFrame(() => {
      syncMobileViewport();
      if (!t.closest("#chat-modal")) {
        t.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
    setTimeout(syncMobileViewport, 80);
    setTimeout(syncMobileViewport, 180);
    setTimeout(syncMobileViewport, 340);
  });
  document.addEventListener("focusout", (e) => {
    const t = e.target as HTMLElement | null;
    if (isMobileTextEntry(t)) {
      setTimeout(syncMobileViewport, 60);
      setTimeout(syncMobileViewport, 140);
    }
  });
  syncMobileViewport();
}
