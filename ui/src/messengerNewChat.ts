// New-chat modal for Messenger: contact picker, nearby, DM / Secret start, contact card QR (moved from messengerChat.ts, TASK-050).
import { confirmDialog } from "./dialogs.ts";
import { filterContactPeers, imeComposing } from "./messengerLogic.ts";
import { personaName } from "./crypto.ts";
import { fromBase58 } from "./base58.ts";
import { generateDefaultAvatar } from "./avatar.ts";
import { freenet } from "./freenet.ts";
import { hasLanMesh } from "./lanMesh.ts";
import { canLiveQrScan, contactCardQrSvg, contactCardText, parseContactCard, readQrFromImage, startLiveQrScan } from "./contactCard.ts";
import { escapeHtml, safeUrl, shortenKey } from "./html.ts";
import { renderIcon } from "./icons.ts";
import type { MessengerDeps } from "./messengerChat.ts";

export interface NewChatCtx {
  deps: MessengerDeps;
  inModals: (sel: string) => Element | null | undefined;
  workspaceEl: HTMLElement;
  newChatModalEl: HTMLElement;
  newChatInputEl: HTMLInputElement;
  contactPickerListEl: HTMLElement;
  S: { mobileShowThread: boolean };
}

export function createNewChat(ctx: NewChatCtx): { setNewChatSearch: (on: boolean) => void; openNewChatModal: () => void; bindEvents: () => void } {
  const { deps, inModals, workspaceEl, newChatModalEl, newChatInputEl, contactPickerListEl, S } = ctx;

  function renderContactPickerList() {
    const identity = deps.getIdentity();
    if (!identity) return;
    const me = identity.pubkey;
    const q = newChatInputEl.value.trim().toLowerCase();
    const cleanQ = q.replace(/^@/, "");
    const goRowEl = newChatModalEl.querySelector("#rm-new-chat-go-row") as HTMLElement;

    const isPeerBlocked = (pk: string) => (deps.isPeerBlocked ? deps.isPeerBlocked(pk) : freenet.blockedBy(me).has(pk));
    const allPeers = Array.from(
      new Set([
        ...deps.getFollowingKeys(),
        ...freenet.getChatPeers(me),
        ...freenet.getDiscoveredPeers(me).map((p) => p.pubkey),
        ...freenet.blockedBy(me),
      ])
    ).filter((pk) => pk && pk !== me && pk !== "system");

    // If query matches a registered handle on Freenet, prepend it so it's directly selectable
    const resolvedHandlePk = cleanQ ? freenet.resolveHandle(cleanQ) : null;
    if (resolvedHandlePk && resolvedHandlePk !== me && !allPeers.includes(resolvedHandlePk)) {
      allPeers.unshift(resolvedHandlePk);
    }

    const filtered = filterContactPeers(allPeers, q, (pk) => ({
      name: deps.getAuthorDisplayName(pk),
      handle: freenet.handleOf(pk) || undefined,
      persona: personaName(pk),
      blocked: isPeerBlocked(pk),
    }));

    // Open DM / Secret only for typed text no listed contact matches (a key, @handle or contact card to resolve)
    goRowEl.hidden = !q || filtered.length > 0;
    if (filtered.length === 0) {
      contactPickerListEl.innerHTML = `<p class="rm-contact-pick-empty">${
        q
          ? `Not in your contacts. If it is an @handle, key or contact card, choose <b>Open DM</b> or <b>Secret</b> above.`
          : `No contacts yet. Search an @handle or key, or share your contact card.`
      }</p>`;
      return;
    }

    contactPickerListEl.innerHTML = filtered
      .slice(0, 60)
      .map((pk) => {
        const name = deps.getAuthorDisplayName(pk);
        const avatar = deps.getAuthorAvatarUrl(pk);
        const fallback = generateDefaultAvatar(pk);
        const isFollowed = deps.getFollowingKeys().includes(pk);
        const blocked = isPeerBlocked(pk);
        const h = freenet.handleOf(pk);
        const subDisplay = h ? `@${escapeHtml(h)} · ${escapeHtml(shortenKey(personaName(pk)))}` : `@${escapeHtml(shortenKey(personaName(pk)))}`;
        return `
          <div class="rm-contact-pick-row ${blocked ? "blocked" : ""}" data-pick-peer="${escapeHtml(pk)}">
            <img class="rm-contact-pick-avatar" src="${safeUrl(avatar) || fallback}" alt="" onerror="this.onerror=null;this.src='${fallback}'" />
            <div class="rm-contact-pick-main">
              <div class="rm-contact-pick-name">
                <span>${escapeHtml(name)}</span>
                ${blocked ? `<span class="rm-origin-pill blocked">Blocked</span>` : ""}
                ${isFollowed ? `<span class="rm-origin-pill">Following</span>` : ""}
              </div>
              <div class="rm-contact-pick-sub">${subDisplay}</div>
            </div>
            <div class="rm-contact-pick-actions">
              ${blocked
                ? `<button type="button" class="rm-contact-btn danger" data-action="unblock" data-pk="${escapeHtml(pk)}" aria-label="Unblock ${escapeHtml(name)}">Unblock</button>`
                : `<button type="button" class="rm-contact-btn" data-action="dm" data-pk="${escapeHtml(pk)}" aria-label="Message ${escapeHtml(name)}">DM</button>
                   <button type="button" class="rm-contact-btn secret" data-action="secret" data-pk="${escapeHtml(pk)}" title="Start single-device ephemeral Secret Chat" aria-label="Secret Chat with ${escapeHtml(name)}">${renderIcon("lock", { size: 12, className: "icon-xs" })} Secret</button>`
              }
            </div>
          </div>
        `;
      })
      .join("");
  }

  /** Nearby (lanMesh.ts hellos): Radica users on this Wi-Fi who made themselves visible. Names are theirs to pick, so
   *  each row says "not verified": a QR scanned in person is the check. */
  function renderNearby() {
    const box = newChatModalEl.querySelector("#rm-nearby") as HTMLElement | null;
    if (!box) return;
    box.hidden = !hasLanMesh();
    if (box.hidden) return;
    (box.querySelector("#rm-nearby-visible") as HTMLInputElement).checked = freenet.isNearbyVisible();
    const peers = freenet.nearbyPeers().filter((c) => !(deps.isPeerBlocked?.(c.pubkey) ?? false));
    (box.querySelector("#rm-nearby-list") as HTMLElement).innerHTML = peers.length
      ? peers
          .map(
            (c) => `<button type="button" class="rm-nearby-row" data-nearby-pk="${escapeHtml(c.pubkey)}">
              <b>${escapeHtml(c.name || "No name")}</b> <span>${escapeHtml(shortenKey(c.pubkey))} · nearby, not verified</span>
            </button>`
          )
          .join("")
      : `<p class="rm-nearby-empty">Nobody nearby has made themselves visible yet.</p>`;
  }
  freenet.onSyncUpdate(() => {
    if (newChatModalEl.classList.contains("open")) renderNearby();
  });

  /** Header search: the title gives way to the field (its id keeps all the input wiring), Back clears it first. */
  function setNewChatSearch(on: boolean) {
    newChatModalEl.classList.toggle("searching", on);
    newChatInputEl.hidden = !on;
    if (on) {
      setTimeout(() => newChatInputEl.focus(), 30);
    } else if (newChatInputEl.value) {
      newChatInputEl.value = "";
      renderContactPickerList();
    }
  }

  function openNewChatModal() {
    newChatInputEl.value = "";
    setNewChatSearch(false);
    renderContactPickerList();
    renderNearby();
    newChatModalEl.classList.add("open");
  }

  function bindEvents() {
  // New Chat Modal listeners
  inModals("#rm-new-chat-close")?.addEventListener("click", () => {
    if (newChatModalEl.classList.contains("searching")) setNewChatSearch(false);
    else newChatModalEl.classList.remove("open");
  });
  inModals("#rm-new-chat-search-btn")?.addEventListener("click", () => setNewChatSearch(true));
  newChatModalEl.addEventListener("click", (e) => {
    if (e.target === newChatModalEl) newChatModalEl.classList.remove("open");
  });
  inModals("#rm-modal-create-room")?.addEventListener("click", () => {
    newChatModalEl.classList.remove("open");
    deps.onOpenCreateRoomModal();
  });
  inModals("#rm-modal-join-room")?.addEventListener("click", () => {
    newChatModalEl.classList.remove("open");
    deps.onOpenJoinRoomModal();
  });
  newChatInputEl.addEventListener("input", () => renderContactPickerList());
  const startDmFromInput = async (isSecret = false) => {
    const raw = newChatInputEl.value.trim();
    if (!raw) return;
    const identity = deps.getIdentity();
    if (!identity) return;

    let targetPk: string | null = null;

    // 0. Contact card (radica:c1:…), handed over in person: works with no network
    const card = parseContactCard(raw);
    if (card) {
      freenet.saveContactCard(card);
      targetPk = card.pubkey;
    }

    // 1. Direct 64-hex public key
    if (!targetPk && /^[0-9a-f]{64}$/i.test(raw)) {
      targetPk = raw.toLowerCase();
    }

    // 2. Base58 persona key (Viso / Freenet persona)
    if (!targetPk) {
      try {
        const bytes = fromBase58(raw);
        if (bytes.length === 32) {
          targetPk = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        }
      } catch {}
    }

    // 3. Radica Handle (@handle or handle)
    if (!targetPk) {
      const byHandle = freenet.resolveHandle(raw);
      if (byHandle) {
        targetPk = byHandle;
      }
    }

    // 4. FreeNames lookup fallback
    if (!targetPk) {
      try {
        const fnRes = await freenet.resolveFreename(raw);
        if (fnRes?.owner && /^[0-9a-f]{64}$/i.test(fnRes.owner)) {
          targetPk = fnRes.owner.toLowerCase();
        }
      } catch {}
    }

    if (targetPk) {
      if (targetPk === identity.pubkey) {
        deps.showToast("You cannot start a chat with your own identity.", "warning");
        return;
      }
      const isBlocked = deps.isPeerBlocked ? deps.isPeerBlocked(targetPk) : freenet.blockedBy(identity.pubkey).has(targetPk);
      if (isBlocked) {
        const name = deps.getAuthorDisplayName(targetPk);
        if (await confirmDialog(`@${name} is currently blocked.\n\nWould you like to unblock them and start the chat?`, { okLabel: "Unblock" })) {
          if (deps.onToggleBlockPeer) {
            await deps.onToggleBlockPeer(targetPk);
          }
        } else {
          return;
        }
      }
      newChatModalEl.classList.remove("open");
      S.mobileShowThread = true;
      workspaceEl.classList.add("mobile-thread-open");
      void deps.onSelectPeer(targetPk, isSecret);
      return;
    }

    const firstBtn = contactPickerListEl.querySelector<HTMLElement>("[data-pick-peer]");
    if (firstBtn?.dataset.pickPeer) {
      newChatModalEl.classList.remove("open");
      S.mobileShowThread = true;
      workspaceEl.classList.add("mobile-thread-open");
      void deps.onSelectPeer(firstBtn.dataset.pickPeer, isSecret);
    } else {
      deps.showToast("Enter a valid @handle, Base58 persona, 64-hex key, or pick a contact.", "warning");
    }
  };
  inModals("#rm-modal-copy-card")?.addEventListener("click", async () => {
    const identity = deps.getIdentity();
    if (!identity) return;
    const name = deps.getAuthorDisplayName(identity.pubkey);
    try {
      await navigator.clipboard.writeText(contactCardText({ pubkey: identity.pubkey, encPub: identity.encPub, name }));
      deps.showToast("Contact card copied: send it, or let them paste it in New Conversation.", "info");
    } catch {
      deps.showToast("Could not copy to the clipboard.", "warning");
    }
  });
  let activeQrScanner: { stop: () => void } | null = null;
  const qrScannerEl = inModals("#rm-qr-scanner") as HTMLElement | null;
  const qrVideoEl = inModals("#rm-qr-video") as HTMLVideoElement | null;
  const myQrBoxEl = inModals("#rm-my-qr") as HTMLElement | null;
  const stopQrScanner = () => {
    const cur = activeQrScanner;
    activeQrScanner = null;
    try {
      cur?.stop();
    } catch {}
    if (qrScannerEl) qrScannerEl.hidden = true;
  };
  new MutationObserver(() => {
    if (!newChatModalEl.classList.contains("open")) stopQrScanner();
  }).observe(newChatModalEl, { attributes: true, attributeFilter: ["class"] });

  const applyScannedQrText = (text: string | null, source: "camera" | "photo") => {
    const card = text ? parseContactCard(text) : null;
    if (!card) {
      deps.showToast(
        source === "camera"
          ? "That QR code is not a Radica contact card."
          : "No Radica contact QR found in that photo. Try again closer, with the whole code in view.",
        "warning",
      );
      return;
    }
    setNewChatSearch(true);
    newChatInputEl.value = contactCardText(card);
    renderContactPickerList();
    deps.showToast(`Contact ${card.name || "card"} read: choose Open DM or Secret.`, "info");
  };

  inModals("#rm-modal-show-qr")?.addEventListener("click", async () => {
    stopQrScanner();
    const box = myQrBoxEl;
    const identity = deps.getIdentity();
    if (!box || !identity) return;
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    const name = deps.getAuthorDisplayName(identity.pubkey);
    box.innerHTML = `${await contactCardQrSvg({ pubkey: identity.pubkey, encPub: identity.encPub, name })}<p>Let them scan this with <b>Scan a QR</b>: they can write to you even with no network.</p>`;
    box.hidden = false;
  });
  const scanInput = inModals("#rm-scan-qr-input") as HTMLInputElement | null;
  inModals("#rm-qr-stop")?.addEventListener("click", () => stopQrScanner());
  inModals("#rm-qr-use-photo")?.addEventListener("click", () => {
    stopQrScanner();
    scanInput?.click();
  });
  inModals("#rm-modal-scan-qr")?.addEventListener("click", async () => {
    if (activeQrScanner) {
      stopQrScanner();
      return;
    }
    if (!canLiveQrScan() || !qrScannerEl || !qrVideoEl) {
      scanInput?.click();
      return;
    }
    if (myQrBoxEl) myQrBoxEl.hidden = true;
    qrScannerEl.hidden = false;
    try {
      activeQrScanner = await startLiveQrScan(qrVideoEl, {
        onCode: (text) => {
          stopQrScanner();
          applyScannedQrText(text, "camera");
        },
      });
      // Guard against closing the modal while awaiting getUserMedia permission
      if (!newChatModalEl.classList.contains("open")) stopQrScanner();
    } catch {
      stopQrScanner();
      deps.showToast("Camera unavailable — choose a QR photo instead.", "info");
      scanInput?.click();
    }
  });
  scanInput?.addEventListener("change", async () => {
    const file = scanInput.files?.[0];
    scanInput.value = "";
    if (!file) return;
    const text = await readQrFromImage(file).catch(() => null);
    applyScannedQrText(text, "photo");
  });
  inModals("#rm-nearby-visible")?.addEventListener("change", (e) => {
    freenet.setNearbyVisible((e.target as HTMLInputElement).checked);
  });
  inModals("#rm-nearby-list")?.addEventListener("click", (e) => {
    const pk = (e.target as HTMLElement).closest<HTMLElement>("[data-nearby-pk]")?.dataset.nearbyPk;
    const card = freenet.nearbyPeers().find((c) => c.pubkey === pk);
    if (!card) return;
    freenet.saveContactCard(card);
    newChatModalEl.classList.remove("open");
    S.mobileShowThread = true;
    workspaceEl.classList.add("mobile-thread-open");
    void deps.onSelectPeer(card.pubkey, false);
  });
  inModals("#rm-new-chat-go")?.addEventListener("click", () => void startDmFromInput(false));
  inModals("#rm-new-chat-secret-go")?.addEventListener("click", () => void startDmFromInput(true));
  inModals("#rm-modal-new-secret")?.addEventListener("click", () => {
    setNewChatSearch(true);
    deps.showToast("Select a contact or enter @handle/key to start a Secret Chat", "info");
  });
  newChatInputEl.addEventListener("keydown", (e) => {
    if (imeComposing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void startDmFromInput(false);
    }
  });
  contactPickerListEl.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLElement>("[data-action]");
    const row = target.closest<HTMLElement>("[data-pick-peer]");
    const pk = btn?.dataset.pk || row?.dataset.pickPeer;
    if (!pk) return;
    const identity = deps.getIdentity();
    if (identity) {
      const isBlocked = deps.isPeerBlocked ? deps.isPeerBlocked(pk) : freenet.blockedBy(identity.pubkey).has(pk);
      if (isBlocked) {
        const name = deps.getAuthorDisplayName(pk);
        if (await confirmDialog(`@${name} is currently blocked.\n\nWould you like to unblock them and start the chat?`, { okLabel: "Unblock" })) {
          if (deps.onToggleBlockPeer) {
            await deps.onToggleBlockPeer(pk);
          }
        } else {
          return;
        }
      }
    }
    const isSecret = btn?.dataset.action === "secret";
    newChatModalEl.classList.remove("open");
    S.mobileShowThread = true;
    workspaceEl.classList.add("mobile-thread-open");
    void deps.onSelectPeer(pk, isSecret);
  });
  }

  return { setNewChatSearch, openNewChatModal, bindEvents };
}
