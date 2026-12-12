// Messenger inbox: conversation list, previews, search and filters (moved from messengerChat.ts, TASK-050).
import {
  roomMetaOf,
  shouldDeferBackgroundRender,
  shouldHydratePreview,
  shouldUpdateCachedPreview,
  lastVisibleMessage,
  cachedPreviewUsable,
  type PreviewItem,
  type RoomMeta,
} from "./messengerLogic.ts";
import { formatInboxTime, makeMonogram } from "./messengerFormat.ts";
import { plainMentions } from "./caption.ts";
import { safeStorage } from "./storage.ts";
import { durable } from "./durable.ts";
import { generateDefaultAvatar } from "./avatar.ts";
import { summarizeChatMediaText } from "./chatMedia.ts";
import { freenet } from "./freenet.ts";
import { hasLanMesh } from "./lanMesh.ts";
import { escapeHtml, safeUrl } from "./html.ts";
import { renderIcon } from "./icons.ts";
import { type PrivateRoom } from "./types.ts";
import type { MessengerDeps } from "./messengerChat.ts";

export interface UnifiedConversation {
  key: string; // "dm:<pk>" | "priv:<roomId>" | "secret:<pk>"
  roomId: string;
  type: "dm" | "priv" | "secret";
  isSecret?: boolean;
  name: string;
  dupSuffix?: string;
  origin?: string;
  avatarUrl?: string;
  avatarFallbackSeed?: string;
  monogram?: string;
  pinned: boolean;
  unread: number;
  lastTs: number;
  previewText: string;
  previewMine: boolean;
  previewOptimistic: boolean;
  peerPk?: string;
  privateRoom?: PrivateRoom;
  isChannel?: boolean;
}

export interface InboxCtx {
  deps: MessengerDeps;
  NOTES_NAME: string;
  convListEl: HTMLElement;
  chipUnreadCountEl: HTMLElement;
  nodePillEl: HTMLElement;
  nodeLabelEl: HTMLElement;
  inboxSearchEl: HTMLInputElement;
  inboxSearchClearEl: HTMLButtonElement;
  filterBarEl: HTMLElement;
  isVisible: () => boolean;
  activeConvKey: () => string | null;
  pinnedSet: () => Set<string>;
  isThreadVisible: () => boolean;
  roomNameCache: Map<string, string>;
  relayOf: (m: { sender: string; text: string }, room: PrivateRoom | null | undefined) => { name: string; text: string } | null;
}

export function createInbox(ctx: InboxCtx) {
  const { deps, NOTES_NAME, convListEl, chipUnreadCountEl, nodePillEl, nodeLabelEl, inboxSearchEl, inboxSearchClearEl, filterBarEl, isVisible, activeConvKey, pinnedSet, isThreadVisible, roomNameCache, relayOf } = ctx;

  let activeFilter: "all" | "unread" | "dm" | "priv" | "channel" = "all";
  let inboxQuery = "";

  // Real decrypted last-message cache keyed by roomId (backed by safeStorage)
  const previewCache = new Map<string, PreviewItem>();

  function getCachedPreview(roomId: string): PreviewItem | undefined {
    const hit = previewCache.get(roomId);
    if (hit) return hit;
    try {
      const raw = safeStorage.getItem(`radica_preview_${roomId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.text === "string" && typeof parsed.timestamp === "number") {
          previewCache.set(roomId, parsed);
          return parsed;
        }
      }
    } catch {}
    return undefined;
  }

  function dropCachedPreview(roomId: string) {
    previewCache.delete(roomId);
    try { safeStorage.removeItem(`radica_preview_${roomId}`); } catch {}
  }

  /** Layer 2 for a room's preview: same rule as the thread (`me` stays visible). */
  const hiddenIn = (r: PrivateRoom) => (sender: string, id: string) => deps.isRoomContentHidden?.(r, sender, id) ?? false;

  function setCachedPreview(roomId: string, preview: PreviewItem) {
    previewCache.set(roomId, preview);
    try {
      safeStorage.setItem(`radica_preview_${roomId}`, JSON.stringify(preview));
    } catch {}
  }
  // Tracks which roomId + latestStoredTs we already hydrated so we don't re-decrypt unchanged rooms
  const hydratedStamp = new Map<string, number>();
  let hydrating = false;
  let lastConvs: UnifiedConversation[] = []; // the inbox as last drawn: the long-press menu acts on these
  let inboxRunning = false;
  let inboxQueued = false;
  let lastConvListHtml = "";
  const convRowInner = new WeakMap<HTMLElement, string>();

  let isInboxTouching = false;
  let isInboxMomentum = false;
  let inboxIdleTimer = 0;
  let pendingInboxRefresh = false;
  let pendingInboxSkipHydrate = true;
  const flushPendingInboxRefresh = () => {
    if (pendingInboxRefresh && !isInboxTouching && !isInboxMomentum) {
      const skip = pendingInboxSkipHydrate;
      pendingInboxRefresh = false;
      pendingInboxSkipHydrate = true;
      void refreshInbox(skip, false);
    }
  };
  convListEl.addEventListener(
    "touchstart",
    () => {
      isInboxTouching = true;
    },
    { passive: true }
  );
  const endInboxTouch = () => {
    isInboxTouching = false;
    if (!isInboxMomentum) flushPendingInboxRefresh();
  };
  convListEl.addEventListener("touchend", endInboxTouch, { passive: true });
  convListEl.addEventListener("touchcancel", endInboxTouch, { passive: true });

  const roomMetaCache = new Map<string, { raw: string | null; cleared: string | null; meta: RoomMeta }>();

  /** Inspect stored raw messages of a room synchronously for sorting timestamp & optimistic state. */
  function storedRoomMeta(roomId: string): RoomMeta {
    const raw = safeStorage.getItem(`freenet_chat_${roomId}`);
    // the clear mark is part of the key: clearing a chat leaves the stored messages as they are
    const cleared = safeStorage.getItem(`freenet_chat_cleared_${roomId}`);
    const cached = roomMetaCache.get(roomId);
    if (cached && cached.raw === raw && cached.cleared === cleared) return cached.meta;
    const meta = roomMetaOf(raw, Number(cleared || 0));
    roomMetaCache.set(roomId, { raw, cleared, meta });
    return meta;
  }

  function formatPreviewLine(rawText: string, sender: string, me: string, type: "dm" | "priv", room?: PrivateRoom): string {
    const relay = relayOf({ sender, text: rawText }, room);
    const text = relay ? relay.text : rawText;
    const clean = summarizeChatMediaText(text, (t) => plainMentions(t, deps.getAuthorDisplayName));
    if (!clean) return "Encrypted message";
    if (sender === me) return clean;
    if (type !== "dm" && sender) {
      const who = relay ? relay.name : sender === "system" ? "System" : deps.getAuthorDisplayName(sender);
      return `${who}: ${clean}`;
    }
    return clean;
  }

  async function buildUnifiedConversations(): Promise<UnifiedConversation[]> {
    const identity = deps.getIdentity();
    if (!identity) return [];
    const me = identity.pubkey;
    const st = deps.getActiveState();
    const read = deps.conversation.readMarks();
    const openId = deps.openRoomId();
    const pins = pinnedSet();
    const seenId = isThreadVisible() ? openId : null; // behind the inbox on phones the open room still counts unread

    // Update previewCache directly from currently open conversation if messages are loaded
    if (openId && st.shownMessages.length > 0) {
      const realMsgs = st.shownMessages.filter((m) => !m.system_event);
      const last = realMsgs.length > 0 ? realMsgs[realMsgs.length - 1] : st.shownMessages[st.shownMessages.length - 1];
      setCachedPreview(openId, {
        text: last.text || (last.system_event === "join" ? "joined the room" : ""),
        sender: last.sender,
        timestamp: last.timestamp,
        optimistic: last.id.startsWith("msg_opt_"),
        id: last.id,
      });
      const openStoredTs = storedRoomMeta(openId).lastTs;
      if (openStoredTs) hydratedStamp.set(openId, openStoredTs);
    } else if (openId && st.shownMessages.length === 0) {
      dropCachedPreview(openId);
    }

    const items: UnifiedConversation[] = [];

    // 1. Private Rooms (AES-256-GCM; River rooms are read-only archives)
    const rooms = deps.getAllPrivateRooms();
    await Promise.all(
      rooms.map(async (r) => {
        const name = await freenet
          .getPrivateRoomDecryptedName(identity, r)
          .catch(() => roomNameCache.get(r.id) || `Private Room (${r.id.slice(9, 15)})`);
        roomNameCache.set(r.id, name);

        const unread = seenId === r.id ? 0 : deps.conversation.unread(r.id, read);
        const meta = storedRoomMeta(r.id);
        const hide = hiddenIn(r);
        let cached = getCachedPreview(r.id);
        if (cached && !cachedPreviewUsable(cached, meta, hide)) {
          // stale or now hidden: evict and let the next hydrate re-pick the last visible message
          dropCachedPreview(r.id);
          hydratedStamp.delete(r.id);
          cached = undefined;
        }
        const lastTs = Math.max(cached?.timestamp ?? 0, meta.lastTs, r.created_at || 0);

        let previewText = "No messages · E2EE encrypted room";
        let previewMine = false;
        let previewOptimistic = false;
        if (cached) {
          previewMine = cached.sender === me;
          previewOptimistic = !!cached.optimistic;
          previewText = formatPreviewLine(cached.text, cached.sender, me, "priv", r);
        } else if (meta.lastId && hide(meta.lastSender, meta.lastId)) {
          previewText = "Hidden message";
        } else if (meta.count > 0) {
          previewMine = meta.lastSender === me;
          previewOptimistic = meta.optimistic;
          previewText = meta.rawText && !meta.rawText.startsWith("sym:")
            ? formatPreviewLine(meta.rawText, meta.lastSender, me, "priv", r)
            : "Encrypted message…";
        }

        items.push({
          key: `priv:${r.id}`,
          roomId: r.id,
          type: "priv",
          name,
          origin: r.is_channel ? (r.river ? "Channel · River" : "Channel") : (r.river ? "River" : undefined),
          avatarUrl: r.avatar_url,
          monogram: makeMonogram(name),
          pinned: pins.has(`priv:${r.id}`),
          unread,
          lastTs,
          previewText,
          previewMine,
          previewOptimistic,
          privateRoom: r,
          isChannel: !!r.is_channel,
        });
      })
    );

    // 2. Direct Messages: only people we have a conversation with. Following someone does not open an empty chat
    // (new chats start from the contact search, which still offers the people we follow).
    // the open plain DM is listed even before its first message; an open Secret Chat does not bring the plain DM along
    const openDm = st.peer && !st.isSecret ? st.peer : null;
    const rawPeers = Array.from(new Set([...freenet.getChatPeers(me), ...(openDm ? [openDm] : [])]));
    const secretPeers = freenet.getSecretChatPeers(me).filter((pk) => pk && pk !== me);
    freenet.warmPeers(Array.from(new Set([...rawPeers, ...secretPeers, ...(st.peer ? [st.peer] : [])])));
    const isBlockedPeer = (pk: string) => (deps.isPeerBlocked ? deps.isPeerBlocked(pk) : freenet.blockedBy(me).has(pk));
    // my Notes (a conversation with myself, sealed to my own devices) is always listed
    const knownPeers = [me, ...rawPeers.filter(
      (pk) => pk && pk !== me && !isBlockedPeer(pk) && (pk === openDm || !freenet.isChatPeerRemoved(me, pk))
    )];

    const nameCount = new Map<string, number>();
    for (const pk of knownPeers) {
      const dn = deps.getAuthorDisplayName(pk);
      nameCount.set(dn, (nameCount.get(dn) ?? 0) + 1);
    }

    for (const pk of knownPeers) {
      const roomId = freenet.getRoomId(me, pk);
      const displayName = pk === me ? NOTES_NAME : deps.getAuthorDisplayName(pk);
      const unread = seenId === roomId ? 0 : deps.conversation.unread(roomId, read);
      const meta = storedRoomMeta(roomId);
      const cached = getCachedPreview(roomId);
      const lastTs = Math.max(cached?.timestamp ?? 0, meta.lastTs);

      let previewText = pk === me ? "Only you can read these · Tap to write" : "No messages · Tap to start";
      let previewMine = false;
      let previewOptimistic = false;
      if (cached && cached.timestamp >= meta.lastTs) {
        previewMine = cached.sender === me;
        previewOptimistic = !!cached.optimistic;
        previewText = formatPreviewLine(cached.text, cached.sender, me, "dm");
      } else if (meta.count > 0) {
        previewMine = meta.lastSender === me;
        previewOptimistic = meta.optimistic;
        const isPlain = meta.rawText && !meta.rawText.startsWith("e2e:") && !meta.rawText.startsWith("sym:");
        previewText = isPlain ? formatPreviewLine(meta.rawText, meta.lastSender, me, "dm") : "Encrypted message…";
      }

      items.push({
        key: `dm:${pk}`,
        roomId,
        type: "dm",
        name: displayName,
        dupSuffix: (nameCount.get(displayName) ?? 0) > 1 ? pk.slice(0, 4) : undefined,
        avatarUrl: deps.getAuthorAvatarUrl(pk),
        avatarFallbackSeed: pk,
        pinned: pins.has(`dm:${pk}`),
        unread,
        lastTs,
        previewText,
        previewMine,
        previewOptimistic,
        peerPk: pk,
      });
    }

    // 4. Secret Chats (Single-Device Ephemeral PFS Chats)
    for (const pk of secretPeers) {
      const roomId = freenet.getSecretRoomId(me, pk);
      const displayName = deps.getAuthorDisplayName(pk);
      const unread = seenId === roomId ? 0 : deps.conversation.unread(roomId, read);
      const meta = storedRoomMeta(roomId);
      const cached = getCachedPreview(roomId);
      const lastTs = Math.max(cached?.timestamp ?? 0, meta.lastTs);

      let previewText = "Secret Chat · Tap to start";
      let previewMine = false;
      let previewOptimistic = false;
      const cachedUsable = cached && cached.timestamp >= meta.lastTs && !/^(secret:v|e2e:|sym:)/.test(cached.text);
      if (cachedUsable) {
        previewMine = cached.sender === me;
        previewOptimistic = !!cached.optimistic;
        previewText = formatPreviewLine(cached.text, cached.sender, me, "dm");
      } else if (meta.count > 0) {
        previewMine = meta.lastSender === me;
        previewOptimistic = meta.optimistic;
        const isPlain = meta.rawText && !meta.rawText.startsWith("secret:v") && !meta.rawText.startsWith("e2e:");
        previewText = isPlain ? formatPreviewLine(meta.rawText, meta.lastSender, me, "dm") : "Secret message…";
      }

      items.push({
        key: `secret:${pk}`,
        roomId,
        type: "secret",
        isSecret: true,
        name: displayName,
        avatarUrl: deps.getAuthorAvatarUrl(pk),
        avatarFallbackSeed: pk,
        pinned: pins.has(`secret:${pk}`),
        unread,
        lastTs,
        previewText,
        previewMine,
        previewOptimistic,
        peerPk: pk,
      });
    }

    // Sort: Pinned first, then by real chronological lastTs descending, then alphabetical
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return Number(b.pinned) - Number(a.pinned);
      if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
      return a.name.localeCompare(b.name);
    });

    return items;
  }

  /** Asynchronously decrypts the last message of closed E2EE DMs / Private Rooms so previews show real text. */
  async function hydrateClosedPreviews(convs: UnifiedConversation[]) {
    if (hydrating || !isVisible()) return;
    const identity = deps.getIdentity();
    if (!identity) return;
    hydrating = true;
    let changed = false;
    try {
      for (const c of convs) {
        if (!isVisible()) break;
        const openId = deps.openRoomId();
        const meta = storedRoomMeta(c.roomId);
        const stamp = meta.lastTs || (c.type === "priv" && c.origin === "River" ? 1 : 0);
        if (
          !shouldHydratePreview({
            type: c.type,
            roomId: c.roomId,
            openRoomId: openId,
            stamp,
            lastHydratedStamp: hydratedStamp.get(c.roomId),
          })
        ) {
          continue;
        }
        hydratedStamp.set(c.roomId, stamp);

        // Yield to macrotask queue between rooms so WASM reads never starve UI input or WebSocket frames
        await new Promise((r) => setTimeout(r, 0));
        if (!isVisible()) break;

        try {
          if (c.type === "priv" && c.privateRoom?.river) {
            const hide = hiddenIn(c.privateRoom);
            const msgs = await freenet.getPrivateRoomChatMessages(identity, c.privateRoom);
            const last = lastVisibleMessage(msgs, (m) => (deps.isPeerBlocked?.(m.sender) ?? false) || hide(m.sender, m.id));
            const afterTs = storedRoomMeta(c.roomId).lastTs;
            if (afterTs) hydratedStamp.set(c.roomId, afterTs);
            if (!last) {
              if (getCachedPreview(c.roomId)) { dropCachedPreview(c.roomId); changed = true; }
            } else if (deps.openRoomId() !== c.roomId) {
              const nextPreview: PreviewItem = {
                text: last.text,
                sender: last.sender,
                timestamp: last.timestamp,
                optimistic: last.id.startsWith("msg_opt_"),
                id: last.id,
              };
              const prev = getCachedPreview(c.roomId);
              if (shouldUpdateCachedPreview(prev, nextPreview)) {
                setCachedPreview(c.roomId, nextPreview);
                changed = true;
              }
            }
          } else {
            const visible = freenet.visibleChat(c.roomId);
            if (visible.length === 0) {
              hydratedStamp.set(c.roomId, stamp || 1);
              continue;
            }
            const room = c.type === "priv" ? c.privateRoom : undefined;
            const hide = room ? hiddenIn(room) : null;
            // sender and id are clear before decrypting, so hidden ones are skipped unread
            const rawLast = hide ? lastVisibleMessage(visible, (m) => hide(m.sender, m.id)) : visible[visible.length - 1];
            if (!rawLast) {
              if (getCachedPreview(c.roomId)) { dropCachedPreview(c.roomId); changed = true; }
              continue;
            }
            const last = await freenet.decryptChatMessage(identity, rawLast, c.peerPk, c.roomId);
            const afterTs = last.timestamp || meta.lastTs;
            if (afterTs) hydratedStamp.set(c.roomId, afterTs);

            if (deps.openRoomId() !== c.roomId && !/^(secret:v|e2e:|sym:)/.test(last.text)) {
              const nextPreview: PreviewItem = {
                text: last.text,
                sender: last.sender,
                timestamp: last.timestamp,
                optimistic: last.id.startsWith("msg_opt_"),
                id: last.id,
              };
              const prev = getCachedPreview(c.roomId);
              if (shouldUpdateCachedPreview(prev, nextPreview)) {
                setCachedPreview(c.roomId, nextPreview);
                changed = true;
              }
            }
          }
        } catch {
          // ignore single room read failure
        }
      }
    } finally {
      hydrating = false;
    }
    if (changed && isVisible()) void refreshInbox(true);
  }

  async function refreshInbox(skipHydrate = false, immediate = false) {
    if (!isVisible()) return;
    if (immediate) pendingInboxRefresh = false;
    if (shouldDeferBackgroundRender({ isTouching: isInboxTouching, isMomentum: isInboxMomentum, forceImmediate: immediate })) {
      pendingInboxSkipHydrate = pendingInboxRefresh ? pendingInboxSkipHydrate && skipHydrate : skipHydrate;
      pendingInboxRefresh = true;
      return;
    }
    if (inboxRunning) {
      inboxQueued = true;
      return;
    }
    inboxRunning = true;
    try {
      do {
        inboxQueued = false;
        const identity = deps.getIdentity();
        if (!identity || !isVisible()) return;
        const me = identity.pubkey;
        await durable.ready;

        updateStatusBanner();
        const allConvs = await buildUnifiedConversations();
        lastConvs = allConvs;
        if (!isVisible()) return;
        const totalUnreadConvs = allConvs.filter((c) => c.unread > 0).length;
        chipUnreadCountEl.textContent = String(totalUnreadConvs);

        const q = inboxQuery.trim().toLowerCase();
        const activeKey = activeConvKey();

        const filtered = allConvs.filter((c) => {
          if (activeFilter === "unread" && c.unread === 0) return false;
          if (activeFilter === "dm" && c.type !== "dm" && c.type !== "secret") return false; // Secret Chats are DMs too
          if (activeFilter === "priv" && (c.type !== "priv" || c.isChannel)) return false;
          if (activeFilter === "channel" && (c.type !== "priv" || !c.isChannel)) return false;
          if (q) {
            const hay = `${c.name} ${c.peerPk ?? ""} ${c.previewText}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        if (shouldDeferBackgroundRender({ isTouching: isInboxTouching, isMomentum: isInboxMomentum, forceImmediate: immediate })) {
          pendingInboxSkipHydrate = pendingInboxRefresh ? pendingInboxSkipHydrate && skipHydrate : skipHydrate;
          pendingInboxRefresh = true;
          return;
        }

        if (filtered.length === 0) {
          const emptyHtml = `
            <div style="padding: 28px 14px; text-align: center; color: var(--rm-text-muted); font-size: 0.83rem; line-height: 1.5;">
              ${allConvs.length === 0
                ? `No conversations yet.<br/>Click the compose icon above to start an encrypted chat or create a room.`
                : `No conversations match this filter.`}
            </div>
          `;
          if (emptyHtml !== lastConvListHtml) {
            lastConvListHtml = emptyHtml;
            convListEl.innerHTML = emptyHtml;
          }
        } else {
          const convItems = filtered.map((c) => {
            const isActive = c.key === activeKey;
            let avatarHtml = "";
            if (c.type === "secret") {
              const fallback = generateDefaultAvatar(c.avatarFallbackSeed || "radica");
              avatarHtml = `
                  <div class="rm-conv-avatar-wrap">
                    <img class="rm-conv-avatar" style="border: 2px solid #10b981;" src="${safeUrl(c.avatarUrl) || fallback}" alt="${escapeHtml(c.name)}" onerror="this.onerror=null;this.src='${fallback}'" />
                    <span class="rm-avatar-subbadge" style="background: #10b981; color: #fff;" title="Secret Chat (Single-Device Forward Secrecy)">${renderIcon("lock", { size: 9, className: "icon-xs" })}</span>
                  </div>
                `;
            } else if (c.type === "dm") {
              const fallback = generateDefaultAvatar(c.avatarFallbackSeed || "radica");
              avatarHtml = `
                  <div class="rm-conv-avatar-wrap">
                    <img class="rm-conv-avatar" src="${safeUrl(c.avatarUrl) || fallback}" alt="${escapeHtml(c.name)}" onerror="this.onerror=null;this.src='${fallback}'" />
                    <span class="rm-avatar-subbadge" title="E2EE Direct Messages">
                      <svg viewBox="0 0 24 24" class="svg-icon" style="width:10px;height:10px;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                    </span>
                  </div>
                `;
            } else {
              const isChan = !!c.isChannel;
              const innerAvatar = c.avatarUrl
                ? `<img class="rm-conv-avatar" src="${safeUrl(c.avatarUrl)}" alt="${escapeHtml(c.name)}" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='grid';" /><div class="rm-room-monogram ${isChan ? "chan" : "priv"}" style="display:none;">${isChan ? renderIcon("megaphone", { size: 20 }) : escapeHtml(c.monogram || "RM")}</div>`
                : `<div class="rm-room-monogram ${isChan ? "chan" : "priv"}">${isChan ? renderIcon("megaphone", { size: 20 }) : escapeHtml(c.monogram || "RM")}</div>`;
              avatarHtml = `
                  <div class="rm-conv-avatar-wrap">
                    ${innerAvatar}
                    <span class="rm-avatar-subbadge" title="${isChan ? "Broadcast Channel (Read-Only for Subscribers)" : "E2EE Private Group"}">
                      ${isChan ? renderIcon("megaphone", { size: 10, className: "icon-xs" }) : renderIcon("lock", { size: 10, className: "icon-xs" })}
                    </span>
                  </div>
                `;
            }

            const checkPrefix = c.previewMine
              ? `<span style="color: var(--rm-accent); font-weight:700;">${c.previewOptimistic ? "✓" : "✓✓"} You:</span> `
              : "";

            const cls = `rm-conv-item${isActive ? " active" : ""}${c.unread > 0 ? " unread" : ""}`;
            const inner = `
                  ${avatarHtml}
                  <div class="rm-conv-body">
                    <div class="rm-conv-top">
                      <div class="rm-conv-name-row">
                        <span class="rm-conv-name">${escapeHtml(c.name)}</span>
                        ${c.type === "secret" ? `<span class="rm-origin-pill" style="background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.3);">Secret</span>` : ""}
                        ${c.dupSuffix ? `<span class="rm-origin-pill">${escapeHtml(c.dupSuffix)}</span>` : ""}
                        ${c.origin ? `<span class="rm-origin-pill">${escapeHtml(c.origin)}</span>` : ""}
                      </div>
                      <span class="rm-conv-time">${escapeHtml(c.lastTs ? formatInboxTime(c.lastTs) : "")}</span>
                    </div>
                    <div class="rm-conv-bottom">
                      <span class="rm-conv-preview">${checkPrefix}${escapeHtml(c.previewText)}</span>
                      <div class="rm-conv-meta-right">
                        ${c.pinned ? `<span class="rm-pin-icon" title="Pinned conversation">${renderIcon("pin", { size: 12, className: "icon-xs" })}</span>` : ""}
                        ${c.unread > 0 ? `<span class="rm-unread-pill">${c.unread > 99 ? "99+" : c.unread}</span>` : ""}
                      </div>
                    </div>
                  </div>
                `;
            return { key: c.key, name: c.name, cls, inner };
          });

          const nextSig = convItems.map((i) => `${i.key}\x1f${i.cls}\x1f${i.inner}`).join("\x1e");
          if (nextSig !== lastConvListHtml) {
            lastConvListHtml = nextSig;
            const old = new Map<string, HTMLButtonElement>();
            for (const n of Array.from(convListEl.children) as HTMLElement[]) {
              const k = n.tagName === "BUTTON" ? n.dataset.convKey : undefined;
              if (k) old.set(k, n as HTMLButtonElement);
              else n.remove();
            }
            let cursor: Element | null = convListEl.firstElementChild;
            for (const item of convItems) {
              let btn = old.get(item.key);
              if (!btn) {
                btn = document.createElement("button");
                btn.type = "button";
                btn.dataset.convKey = item.key;
                btn.className = item.cls;
                btn.innerHTML = item.inner;
                convRowInner.set(btn, item.inner);
              } else {
                old.delete(item.key);
                if (btn.className !== item.cls) btn.className = item.cls;
                if (convRowInner.get(btn) !== item.inner) {
                  btn.innerHTML = item.inner;
                  convRowInner.set(btn, item.inner);
                }
              }
              btn.title = item.name; // the avatar rail shows no names
              if (btn === cursor) cursor = cursor.nextElementSibling;
              else convListEl.insertBefore(btn, cursor);
            }
            for (const leftover of old.values()) leftover.remove();
          }
        }

        if (!skipHydrate) {
          void hydrateClosedPreviews(allConvs);
        }
      } while (inboxQueued);
    } finally {
      inboxRunning = false;
    }
  }

  function updateStatusBanner() {
    const st = deps.getActiveState();
    const rootsCount = deps.getFollowingKeys().length;
    nodePillEl.classList.toggle("online", st.online);
    nodeLabelEl.textContent = st.online
      ? `Freenet connected${rootsCount ? ` · ${rootsCount} roots` : ""}`
      : hasLanMesh() ? "Offline · Local network on" : "Local archive · Offline";
  }

  function bindEvents() {
  // Inbox Search & Filter Chips
  let inboxSearchTimer = 0;
  inboxSearchEl.addEventListener("input", () => {
    inboxQuery = inboxSearchEl.value;
    inboxSearchClearEl.classList.toggle("visible", inboxQuery.length > 0);
    clearTimeout(inboxSearchTimer);
    inboxSearchTimer = window.setTimeout(() => void refreshInbox(true, true), 120);
  });

  inboxSearchClearEl.addEventListener("click", () => {
    clearTimeout(inboxSearchTimer);
    inboxSearchEl.value = "";
    inboxQuery = "";
    inboxSearchClearEl.classList.remove("visible");
    void refreshInbox(true, true);
    inboxSearchEl.focus();
  });

  filterBarEl.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>(".rm-filter-chip");
    if (!chip) return;
    activeFilter = (chip.dataset.filter as typeof activeFilter) || "all";
    filterBarEl.querySelectorAll(".rm-filter-chip").forEach((c) => {
      c.classList.toggle("active", c === chip);
      c.setAttribute("aria-pressed", String(c === chip));
    });
    void refreshInbox(false, true);
  });
  }

  return { refreshInbox, flushPendingInboxRefresh, updateStatusBanner, bindEvents, I: { get lastConvs() { return lastConvs; }, get isInboxMomentum() { return isInboxMomentum; }, set isInboxMomentum(v: boolean) { isInboxMomentum = v; }, get inboxIdleTimer() { return inboxIdleTimer; }, set inboxIdleTimer(v: number) { inboxIdleTimer = v; } } };
}
