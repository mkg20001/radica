// Messenger glue: opening and closing the chat, the conversation state and the createMessengerChat wiring, selecting a
// DM / room, sending, read marks and the unread badge. Moved out of main.ts (TASK-047); initChatGlue runs where the
// P2P Chat block was.
import { freenet } from "./freenet";
import { safeStorage } from "./storage";
import { MASK_BAD_WORDS_KEY, applyFullWidth, setFullWidth } from "./preferences.ts";
import { renderCommunities } from "./communities.ts";
import { playPopSound } from "./sound.ts";
import { nodeOrigin } from "./caption.ts";
import { shortenKey } from "./html.ts";
import { confirmDialog, showToast } from "./dialogs.ts";
import { initCalls, startCall } from "./callGlue.ts";
import { maskProfanity } from "./moderation.ts";
import { withMentionKeys } from "./mentionPicker.ts";
import { createMessengerChat } from "./messengerChat.ts";
import { createConversationState, dmPeerOf, tickBurnCountdowns, triggerRowBurnAnimation } from "./conversationState.ts";
import { maskChatMediaTokens, setVoiceEndedHandler, syncMiniPlayerSlot } from "./chatMedia.ts";
import { shouldBlockRapidSend } from "./chatSend.ts";
import { isRoomMessageHidden } from "./bridge.ts";
import { createPoll, type PollNet } from "./freepolls.ts";
import type { ModerationPolicy } from "./moderationPolicy.ts";
import type { ChatMessage, Community, NotificationItem, Post, PrivateRoom, UserIdentity } from "./types.ts";

/** main.ts state the block reads and writes: live getters/setters, the variables stay in main.ts. */
export interface ChatGlueState {
  readonly currentIdentity: UserIdentity | null;
  readonly followingKeys: string[];
  readonly allCommunities: Community[];
  activeChatPeer: string | null;
  activeChatPrivateRoom: PrivateRoom | null;
  activeChatSecret: boolean;
  allPrivateRooms: PrivateRoom[];
}

/** What the block needs from main.ts. */
export interface ChatGlueDeps {
  state: ChatGlueState;
  chatModal: HTMLElement;
  openChatBtn: HTMLButtonElement;
  editProfileBtn: HTMLButtonElement;
  chatInviteBtn: HTMLButtonElement | null;
  newPrivateRoomBtn: HTMLButtonElement | null;
  newChannelBtn: HTMLButtonElement | null;
  joinPrivateRoomBtn: HTMLButtonElement | null;
  isMessengerApp: boolean;
  isHiddenAuthor(pubkey: string): boolean;
  isPickingFile(): boolean;
  markPickingFile(ms?: number): void;
  clearPickingFile(delayMs?: number): void;
  pollNet: PollNet;
  requireIdentity(action?: string): boolean;
  getModerationPolicy(knownPosts?: Iterable<Post>): ModerationPolicy;
  refreshTrustedBlocklists(): void;
  getAuthorDisplayName(pubkey: string): string;
  getAuthorAvatarUrl(pubkey: string): string;
  renderFollowingList(): void;
  renderDiscoveredPeers(): void;
  reloadPosts(): Promise<unknown>;
  renderTimeline(): void;
  okToPublish(text: string): Promise<boolean>;
  openPostLink(this: HTMLAnchorElement, e: Event): void;
  hideAuthorWithToast(pubkey: string): void;
  openUserProfile(pubkey: string): unknown;
  markSeen(matches: (n: NotificationItem) => boolean): void;
  openIdentityModal(): void;
  openSettingsModal(): void;
  inviteLinkOf(room: PrivateRoom): Promise<string | null>;
}

let S: ChatGlueState;
let chatModal: HTMLElement;
let openChatBtn: HTMLButtonElement;
let editProfileBtn: HTMLButtonElement;
let chatInviteBtn: HTMLButtonElement | null;
let newPrivateRoomBtn: HTMLButtonElement | null;
let newChannelBtn: HTMLButtonElement | null;
let joinPrivateRoomBtn: HTMLButtonElement | null;
let isMessengerApp: boolean;
let isHiddenAuthor: ChatGlueDeps["isHiddenAuthor"];
let isPickingFile: ChatGlueDeps["isPickingFile"];
let markPickingFile: ChatGlueDeps["markPickingFile"];
let clearPickingFile: ChatGlueDeps["clearPickingFile"];
let pollNet: PollNet;
let requireIdentity: ChatGlueDeps["requireIdentity"];
let getModerationPolicy: ChatGlueDeps["getModerationPolicy"];
let refreshTrustedBlocklists: ChatGlueDeps["refreshTrustedBlocklists"];
let getAuthorDisplayName: ChatGlueDeps["getAuthorDisplayName"];
let getAuthorAvatarUrl: ChatGlueDeps["getAuthorAvatarUrl"];
let renderFollowingList: ChatGlueDeps["renderFollowingList"];
let renderDiscoveredPeers: ChatGlueDeps["renderDiscoveredPeers"];
let reloadPosts: ChatGlueDeps["reloadPosts"];
let renderTimeline: ChatGlueDeps["renderTimeline"];
let okToPublish: ChatGlueDeps["okToPublish"];
let openPostLink: ChatGlueDeps["openPostLink"];
let hideAuthorWithToast: ChatGlueDeps["hideAuthorWithToast"];
let openUserProfile: ChatGlueDeps["openUserProfile"];
let markSeen: ChatGlueDeps["markSeen"];
let openIdentityModal: ChatGlueDeps["openIdentityModal"];
let openSettingsModal: ChatGlueDeps["openSettingsModal"];
let inviteLinkOf: ChatGlueDeps["inviteLinkOf"];

let lastChatSend: { time: number; text: string } | null = null;

let chatOnlineState = false;

export function setChatFullscreen(on: boolean) {
  chatModal.classList.toggle("fullscreen", on);
  const isChatOpen = chatModal.style.display !== "none" && chatModal.style.display !== "";
  document.body.classList.toggle("chat-fullscreen", on && isChatOpen);
  document.getElementById("chat-fullscreen-btn")?.setAttribute("aria-pressed", String(on));
  const rmFs = document.getElementById("rm-btn-fullscreen");
  if (rmFs) {
    rmFs.setAttribute("aria-pressed", String(on));
    rmFs.title = on ? "Exit full screen" : "Full screen";
  }
}

/** Open the chat at once with a loading bar, draw the conversation after the open chat is painted, then drop the bar. */
export async function showChat(load: () => Promise<unknown>) {
  chatModal.dataset.messengerReady = "1";
  // full screen stays what the reader chose (the button); phones get the whole screen from body.chat-open
  chatModal.style.display = "flex";
  syncMiniPlayerSlot();
  applyFullWidth(document.documentElement.getAttribute("data-fullwidth") === "true");
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); // after the next paint
  try {
    await load();
    messengerChat.showInboxOnMobileIfEmpty();
  } finally {
    syncMiniPlayerSlot();
  }
}

export function openChatWithPeer(peerPubkey?: string, focusThread = true, isSecret = false) {
  if (!requireIdentity("use chat")) return;
  if (peerPubkey) {
    S.activeChatPeer = peerPubkey;
    S.activeChatPrivateRoom = null;
    S.activeChatSecret = isSecret;
  }
  void showChat(async () => {
    if (S.activeChatPrivateRoom) await selectPrivateRoom(S.activeChatPrivateRoom);
    else if (S.activeChatPeer) await selectChatPeer(S.activeChatPeer, S.activeChatSecret);
    else if (S.allPrivateRooms.length > 0) await selectPrivateRoom(S.allPrivateRooms[0]);
    else {
      messengerChat.renderThread();
      await renderChatSidebar(); // no select* ran, so nothing else draws the conversation list
    }
    if (focusThread && peerPubkey) {
      messengerChat.openThreadOnMobile();
      const open = openRoomId(); // the select above ran behind the inbox on phones
      if (open) markOpenRead(open);
    }
  });
}

async function clearActiveChat() {
  if (!S.currentIdentity) return;
  if (S.activeChatPrivateRoom) {
    if (!(await confirmDialog("Clear all messages in this private encrypted room?", { danger: true }))) return;
    await freenet.clearChatRoom(S.activeChatPrivateRoom.id);
    await selectPrivateRoom(S.activeChatPrivateRoom);
  } else if (S.activeChatPeer) {
    if (!(await confirmDialog("Clear this conversation history?", { danger: true }))) return;
    const roomId = S.activeChatSecret
      ? freenet.getSecretRoomId(S.currentIdentity.pubkey, S.activeChatPeer)
      : freenet.getRoomId(S.currentIdentity.pubkey, S.activeChatPeer);
    await freenet.clearChatRoom(roomId);
    await selectChatPeer(S.activeChatPeer, S.activeChatSecret);
  }
}

// The message I am answering, and the messages on screen (to find it again by id).
let replyingTo: ChatMessage | null = null;
let shownMessages: ChatMessage[] = [];

function setReply(m: ChatMessage | null) {
  replyingTo = m;
  messengerChat.renderReplyBanner();
}

/** Draw the open conversation again, keeping the reader's place. */
export async function rerenderChat() {
  if (S.activeChatPrivateRoom) await selectPrivateRoom(S.activeChatPrivateRoom);
  else if (S.activeChatPeer) await selectChatPeer(S.activeChatPeer, S.activeChatSecret);
}

export function openRoomId(): string | null {
  if (!S.currentIdentity) return null;
  if (S.activeChatPrivateRoom) return S.activeChatPrivateRoom.id;
  if (S.activeChatPeer) {
    return S.activeChatSecret
      ? freenet.getSecretRoomId(S.currentIdentity.pubkey, S.activeChatPeer)
      : freenet.getRoomId(S.currentIdentity.pubkey, S.activeChatPeer);
  }
  return null;
}

export let conversation: ReturnType<typeof createConversationState>;
export let messengerChat: ReturnType<typeof createMessengerChat>;

function hideChatAuthor(pk: string): void {
  hideAuthorWithToast(pk);
  void rerenderChat();
}

async function reportChatMessage(author: string, msgId: string, reason: string): Promise<void> {
  if (!requireIdentity("report content")) return;
  // private-room content: my blocklist only, not the public moderators' queue
  await freenet.reportPost(author, msgId, reason);
  await rerenderChat();
}

/** Read as of now, unless it sits behind the inbox on phones: the inbox-row tap marks it read when shown. */
function markOpenRead(roomId: string) {
  if (messengerChat.isThreadVisible()) conversation.markRead(roomId);
  updateChatBadge();
}

export async function renderChatSidebar() {
  if (!S.currentIdentity) return;

  // the conversation on screen is read as of now
  const open = openRoomId();
  if (open) markOpenRead(open);

  S.allPrivateRooms = await freenet.getPrivateRooms(S.currentIdentity);
  void messengerChat.refreshInbox();
}

async function resetSecretSession(peer: string) {
  if (!S.currentIdentity || !peer) return;
  const label = getAuthorDisplayName(peer);
  if (
    !(await confirmDialog(
      `Reset the Secret Chat encryption session with ${label} (@${shortenKey(peer)})?\n\nYour next message will start a fresh post-quantum Double Ratchet session. Past unreadable messages cannot be recovered, while late messages from the previous session can still decrypt.`,
      { okLabel: "Reset session" }
    ))
  ) {
    return;
  }
  try {
    await freenet.resetSecretChatSession(peer);
    showToast("Secret Chat session reset — send a message to start a fresh session.", "info");
    if (S.activeChatPeer === peer && S.activeChatSecret) {
      await selectChatPeer(peer, true, true);
    } else {
      messengerChat.renderThread(false);
      messengerChat.refreshDrawer();
      void messengerChat.refreshInbox(true, true);
    }
  } catch (err: any) {
    showToast(`Could not reset Secret session: ${err?.message || err}`, "error");
  }
}

async function removePeerFromRecent(peer: string, secret = false) {
  if (!S.currentIdentity || !(await confirmDialog(`Remove ${secret ? "the Secret Chat with " : ""}@${shortenKey(peer)} from recent chats list?`, { danger: true }))) return;
  if (secret) freenet.removeSecretChatPeer(S.currentIdentity.pubkey, peer);
  else freenet.removeChatPeer(S.currentIdentity.pubkey, peer);
  if (S.activeChatPeer === peer && !!S.activeChatSecret === secret) {
    S.activeChatPeer = null;
    S.activeChatSecret = false;
    shownMessages = [];
    setReply(null);
    messengerChat.renderThread();
    messengerChat.refreshDrawer();
  }
  void renderChatSidebar();
}

export async function toggleBlockAuthor(peer: string): Promise<boolean> {
  if (!requireIdentity("block users") || !S.currentIdentity) return false;
  const me = S.currentIdentity.pubkey;
  const isBlocked = freenet.blockedBy(me).has(peer);
  const willBlock = !isBlocked;
  if (willBlock) {
    const name = getAuthorDisplayName(peer);
    if (!(await confirmDialog(`Block @${name} (${shortenKey(peer)})?\n\nThey will be added to your blocklist: their feed posts and comments will be hidden, and direct messages & notifications will be blocked.`, { danger: true }))) return false;
  }
  await freenet.setBlocked(peer, willBlock);
  if (willBlock) {
    freenet.removeChatPeer(me, peer);
    if (S.activeChatPeer === peer) {
      S.activeChatPeer = null;
      S.activeChatSecret = false;
      shownMessages = [];
      setReply(null);
      messengerChat.renderThread();
      messengerChat.refreshDrawer();
    }
  }
  refreshTrustedBlocklists();
  renderTimeline();
  void renderChatSidebar();
  messengerChat.renderThread();
  messengerChat.refreshDrawer();
  void messengerChat.refreshInbox();
  showToast(willBlock ? `Contact blocked and added to blocklist 🚫` : `Contact removed from blocklist`, "info");
  return willBlock;
}

async function leaveActivePrivateRoom(room: PrivateRoom) {
  if (!S.currentIdentity) return;
  const roomName = await freenet.getPrivateRoomDecryptedName(S.currentIdentity, room);
  const mine = room.creator === S.currentIdentity.pubkey;
  const text = mine
    ? `Remove "${roomName}" from your list?\n\nYou made it, so it cannot be deleted from the network: its members keep it and can still chat, but nobody can invite new people. It disappears from your list on all your devices. An invite link brings it back.`
    : `Leave "${roomName}"?\n\nIt disappears from your list. You can join again with an invite link. Messages you already read stay readable on this device.`;
  if (!(await confirmDialog(text, { danger: true }))) return;
  try {
    await freenet.leavePrivateRoom(S.currentIdentity, room.id);
  } catch (err: any) {
    showToast(`Could not leave the room: ${err.message || err}`, "error");
    return;
  }
  S.activeChatPrivateRoom = null;
  shownMessages = [];
  setReply(null);
  messengerChat.renderThread();
  messengerChat.refreshDrawer();
  void renderChatSidebar();
}

export async function selectPrivateRoom(room: PrivateRoom, preserveScroll = false) {
  if (!S.currentIdentity) return;
  markChatSeen((n) => n.linkRoomId === room.id);
  S.activeChatPrivateRoom = room;
  S.activeChatPeer = null;

  const me = S.currentIdentity.pubkey;
  const roomId = room.id;
  markOpenRead(roomId);

  // River rooms are River's: Radica cannot drop a sender there, but hides what my blocks (and the blocklists I follow) cover
  const messages = (await freenet.getPrivateRoomChatMessages(S.currentIdentity, room)).filter((m) => !isRoomMessageHidden(m, room, { policy: getModerationPolicy([]), held: freenet.aiHeldTargets(), me }));
  shownMessages = messages;

  if (replyingTo && replyingTo.room_id !== roomId) setReply(null); // another conversation
  messengerChat.renderThread(!preserveScroll);
  messengerChat.refreshDrawer();
  void messengerChat.refreshInbox(!preserveScroll);

  freenet.warmPeers([...new Set(messages.map((x) => x.sender))]);
}

export function setChatStatus(online: boolean) {
  chatOnlineState = online;
  messengerChat.updateStatusBanner();
}

let deferredInboxRefreshTimer: number | null = null;
function scheduleChatInboxRefresh(skipHydrate = true) {
  if (deferredInboxRefreshTimer !== null) return;
  deferredInboxRefreshTimer = window.setTimeout(() => {
    deferredInboxRefreshTimer = null;
    void messengerChat.refreshInbox(skipHydrate);
  }, 0);
}

/** Append a single message bubble to the chat view without rebuilding the whole message list. */
function appendChatMessageToView(msg: ChatMessage) {
  shownMessages.push(msg);
  messengerChat.renderThread(true);
  scheduleChatInboxRefresh(true);
}

export async function selectChatPeer(peerPubkey: string, isSecret = false, preserveScroll = false) {
  if (!S.currentIdentity) return;
  markChatSeen((n) => n.from === peerPubkey && !!n.isSecret === isSecret && !(n.linkRoomId && !n.linkRoomId.includes(":"))); // a room id without ":" is a private room, not a DM
  S.activeChatPeer = peerPubkey;
  S.activeChatSecret = isSecret;
  S.activeChatPrivateRoom = null;

  const roomId = isSecret
    ? freenet.getSecretRoomId(S.currentIdentity.pubkey, peerPubkey)
    : freenet.getRoomId(S.currentIdentity.pubkey, peerPubkey);

  markOpenRead(roomId);

  const messages = isSecret
    ? await freenet.getSecretChatMessages(S.currentIdentity, peerPubkey)
    : await freenet.getChatMessages(S.currentIdentity, peerPubkey);
  shownMessages = messages;
  if (isSecret) conversation.sweepBurns();

  if (replyingTo && replyingTo.room_id !== roomId) setReply(null); // another conversation
  messengerChat.renderThread(!preserveScroll);
  messengerChat.refreshDrawer();
  void messengerChat.refreshInbox(!preserveScroll);

  freenet.warmPeers([...new Set(messages.map((x) => x.sender))]);
}

async function sendActiveChatText(rawText: string, sourceBox?: HTMLElement, onAccepted?: () => void): Promise<boolean> {
  if (!S.currentIdentity) return false;
  const text = rawText.trim();
  if (!text) return false;
  if (!S.activeChatPrivateRoom && !S.activeChatPeer) return false;

  if (S.activeChatPeer && isHiddenAuthor(S.activeChatPeer)) {
    showToast("Cannot send message: this contact is blocked.", "warning");
    return false;
  }

  // Attachment tokens and 64-hex persona keys are left out of the check: their digit runs look like phone numbers
  if (!(await okToPublish(maskChatMediaTokens(text).masked.replace(/\b@?[0-9a-f]{64}\b/gi, "")))) return false;

  const now = Date.now();
  if (shouldBlockRapidSend(lastChatSend, { time: now, text })) {
    return false;
  }
  lastChatSend = { time: now, text };

  const finalText = sourceBox ? withMentionKeys(sourceBox, text) : text;
  onAccepted?.();

  const replyTo = replyingTo && replyingTo.room_id === openRoomId() ? replyingTo.id : undefined;
  setReply(null);

  const resolveOptimistic = (optId: string, sentMsg: ChatMessage, roomKey?: string) => {
    // a Secret Chat message keeps the placeholder's id: storage already holds just the real one
    const sameId = optId === sentMsg.id;
    if (roomKey && !sameId) {
      const current: ChatMessage[] = JSON.parse(safeStorage.getItem(roomKey) || "[]");
      safeStorage.setItem(roomKey, JSON.stringify(current.filter((m) => m.id !== optId)));
    }
    // a reload while sending may already show the real message: then drop the placeholder instead of showing it twice
    if (!sameId && shownMessages.some((m) => m.id === sentMsg.id)) {
      shownMessages = shownMessages.filter((m) => m.id !== optId);
    } else {
      shownMessages = shownMessages.map((m) => (m.id === optId ? { ...sentMsg, text: finalText } : m));
    }
    messengerChat.renderThread();
    scheduleChatInboxRefresh(true);
  };

  const rejectOptimistic = (optId: string, roomKey?: string) => {
    if (roomKey) {
      const current = JSON.parse(safeStorage.getItem(roomKey) || "[]").filter((m: ChatMessage) => m.id !== optId);
      safeStorage.setItem(roomKey, JSON.stringify(current));
    }
    shownMessages = shownMessages.filter((m) => m.id !== optId);
    messengerChat.renderThread();
    scheduleChatInboxRefresh(true);
  };

  if (S.activeChatPrivateRoom) {
    const room = S.activeChatPrivateRoom;
    const roomId = room.id;
    const roomKey = `freenet_chat_${roomId}`;
    const optId = `msg_opt_${Date.now()}`;
    const optMsg: ChatMessage = {
      id: optId,
      room_id: roomId,
      private_room_id: roomId,
      sender: S.currentIdentity.pubkey,
      text: finalText,
      timestamp: Date.now(),
      sig: "",
      ...(replyTo ? { reply_to: replyTo } : {}),
    };
    if (!room.river) {
      const raw = safeStorage.getItem(roomKey);
      const list: ChatMessage[] = raw ? JSON.parse(raw) : [];
      list.push(optMsg);
      safeStorage.setItem(roomKey, JSON.stringify(list));
    }
    appendChatMessageToView(optMsg);
    freenet.sendPrivateRoomChatMessage(S.currentIdentity, room, finalText, replyTo).then((sentMsg) => {
      if (room.river) {
        if (S.activeChatPrivateRoom?.id === room.id) void selectPrivateRoom(room);
        else void messengerChat.refreshInbox();
      }
      else resolveOptimistic(optId, sentMsg, roomKey);
    }).catch((err) => {
      console.error("Private room chat error:", err);
      showToast(`Chat error: ${err.message || err}`, "error");
      rejectOptimistic(optId, room.river ? undefined : roomKey);
    });
    return true;
  }

  if (S.activeChatPeer) {
    const peer = S.activeChatPeer;
    const roomId = S.activeChatSecret
      ? freenet.getSecretRoomId(S.currentIdentity.pubkey, peer)
      : freenet.getRoomId(S.currentIdentity.pubkey, peer);
    const roomKey = `freenet_chat_${roomId}`;
    const raw = safeStorage.getItem(roomKey);
    const list: ChatMessage[] = raw ? JSON.parse(raw) : [];
    // a Secret Chat message is stored before it is delivered: with the placeholder's id it replaces it, not doubles it
    const optId = S.activeChatSecret ? `scmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` : `msg_opt_${Date.now()}`;
    const effectiveTtl = S.activeChatSecret ? freenet.getSecretChatTTL(roomId) : undefined;
    const burnAt = effectiveTtl && effectiveTtl > 0 ? (Date.now() + effectiveTtl * 1000) : undefined;
    const optMsg: ChatMessage = {
      id: optId,
      room_id: roomId,
      sender: S.currentIdentity.pubkey,
      recipient: peer,
      text: finalText,
      timestamp: Date.now(),
      sig: "",
      enc_pub: S.currentIdentity.encPub,
      is_secret: S.activeChatSecret,
      ttl_seconds: effectiveTtl,
      burn_at: burnAt,
      ...(replyTo ? { reply_to: replyTo } : {}),
    };
    list.push(optMsg);
    safeStorage.setItem(roomKey, JSON.stringify(list));
    appendChatMessageToView(S.activeChatSecret ? { ...optMsg, pending: true } : optMsg); // a Secret Chat placeholder has its real id: say it is still sealing

    const sendPromise = S.activeChatSecret
      ? freenet.sendSecretChatMessage(S.currentIdentity, peer, finalText, effectiveTtl, replyTo, optId)
      : freenet.sendChatMessage(S.currentIdentity, peer, finalText, replyTo);

    sendPromise.then((sentMsg) => {
      resolveOptimistic(optId, sentMsg, roomKey);
      if (S.activeChatSecret && effectiveTtl && effectiveTtl > 0) {
        conversation.sweepBurns();
      }
    }).catch((err) => {
      console.error(S.activeChatSecret ? "Secret chat error:" : "Direct chat error:", err);
      showToast(`Could not send message: ${err.message || err}`, "error");
      rejectOptimistic(optId, roomKey);
    });
    return true;
  }

  return false;
}

let chatBadge: HTMLElement;
let prevChatUnread = -1;
/** Unread messages on the Chat button: every DM conversation (one never opened counts from its start) and the rooms
 *  already opened once (a room I never read would count its whole history). */
export function updateChatBadge() {
  if (!S.currentIdentity) return;
  const me = S.currentIdentity.pubkey;
  const read = conversation.readMarks();
  let n = 0;
  // count only what the chat list shows, so every badge unit has a pill to clear (blocked/removed peers are hidden there; secret chats are listed)
  for (const peer of freenet.getChatPeers(me)) {
    if (peer !== me && !isHiddenAuthor(peer) && !freenet.isChatPeerRemoved(me, peer)) n += conversation.unread(freenet.getRoomId(me, peer), read);
  }
  for (const peer of freenet.getSecretChatPeers(me)) if (peer && peer !== me) n += conversation.unread(freenet.getSecretRoomId(me, peer), read);
  for (const r of S.allPrivateRooms) n += conversation.unread(r.id, read);
  chatBadge.textContent = n > 99 ? "99+" : String(n);
  chatBadge.style.display = n ? "inline-block" : "none";
  if (prevChatUnread !== -1 && n > prevChatUnread) {
    playPopSound();
  }
  prevChatUnread = n;
}

/** The same for a conversation, only while the chat is on screen: a background sync that reselects a room has not shown it. */
function markChatSeen(matches: (n: NotificationItem) => boolean): void {
  if (chatModal.style.display !== "none" && !document.hidden) markSeen((n) => n.type === "chat" && matches(n));
}
export function initChatGlue(deps: ChatGlueDeps) {
  S = deps.state;
  ({
    chatModal, openChatBtn, editProfileBtn, chatInviteBtn, newPrivateRoomBtn, newChannelBtn, joinPrivateRoomBtn,
    isMessengerApp, isHiddenAuthor, isPickingFile, markPickingFile, clearPickingFile, pollNet, requireIdentity, getModerationPolicy,
    refreshTrustedBlocklists, getAuthorDisplayName, getAuthorAvatarUrl, renderFollowingList, renderDiscoveredPeers, reloadPosts,
    renderTimeline, okToPublish, openPostLink, hideAuthorWithToast, openUserProfile, markSeen, openIdentityModal, openSettingsModal,
    inviteLinkOf,
  } = deps);

  openChatBtn.addEventListener("click", () => {
    if (!requireIdentity("use chat")) return;
    if (S.activeChatPrivateRoom) {
      messengerChat.showInboxOnMobile(); // phones open on the conversations list, not on the last open room
      void showChat(async () => {
        await renderChatSidebar();
        await selectPrivateRoom(S.activeChatPrivateRoom!);
      });
    } else {
      const chatPeers = S.currentIdentity
        ? freenet
            .getChatPeers(S.currentIdentity.pubkey)
            .filter((pk) => pk !== S.currentIdentity?.pubkey && !freenet.isChatPeerRemoved(S.currentIdentity!.pubkey, pk))
        : [];
      const discovered = S.currentIdentity ? freenet.getDiscoveredPeers(S.currentIdentity.pubkey).map((p) => p.pubkey) : [];
      const validDiscovered = discovered.filter(
        (pk) => pk !== S.currentIdentity?.pubkey && !freenet.isChatPeerRemoved(S.currentIdentity!.pubkey, pk)
      );
      const validFollowed = S.followingKeys.filter(
        (pk) => pk !== S.currentIdentity?.pubkey && !freenet.isChatPeerRemoved(S.currentIdentity!.pubkey, pk)
      );
      messengerChat.showInboxOnMobile(); // phones open on the conversations list, not on the last or first chat
      // the last conversation reopens as it was: a Secret Chat stays secret, not the plain DM with the same person
      if (S.activeChatPeer) openChatWithPeer(S.activeChatPeer, false, S.activeChatSecret);
      else openChatWithPeer(chatPeers[0] || validFollowed[0] || validDiscovered[0] || undefined, false);
    }
  });

  // The chat is a page of the main column: open, it takes the place of the feed (and of the right panel on desktop).
  // While it is open the feeds are not fetched or redrawn; closing it catches up in one pass.
  new MutationObserver(() => {
    const open = chatModal.style.display !== "none" && chatModal.style.display !== "";
    document.body.classList.toggle("chat-open", open);
    document.body.classList.toggle("chat-fullscreen", open && chatModal.classList.contains("fullscreen"));
    syncMiniPlayerSlot();
    if (!open) {
      messengerChat.cancelActiveRecording();
    }
    if (open === freenet.feedsPaused) return;
    freenet.feedsPaused = open;
    if (!open && S.currentIdentity) {
      renderFollowingList();
      renderCommunities();
      renderDiscoveredPeers();
      void reloadPosts();
    }
  }).observe(chatModal, { attributes: true, attributeFilter: ["style", "class"] });

  // full screen: the chat covers the rail and the page, and the conversations list opens with the Chats button
  document.getElementById("chat-fullscreen-btn")!.addEventListener("click", () => {
    const on = !chatModal.classList.contains("fullscreen");
    setChatFullscreen(on);
  });

  conversation = createConversationState({
    me: () => S.currentIdentity?.pubkey,
    secretRooms: () => {
      const me = S.currentIdentity?.pubkey;
      if (!me) return [];
      return freenet.storedSecretChatPeers(me).map((peer) => {
        const roomId = freenet.getSecretRoomId(me, peer);
        return { roomId, messages: freenet.visibleChat(roomId) };
      });
    },
    burn: async (roomId, msgId) => {
      shownMessages = shownMessages.filter((m) => m.id !== msgId);
      const row = chatModal.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`) as HTMLElement | null;
      if (row && !row.dataset.burning) {
        triggerRowBurnAnimation(row);
      }
      await freenet.burnSecretMessage(roomId, msgId, dmPeerOf(roomId, S.currentIdentity?.pubkey ?? "") ?? undefined, { localOnly: true });
      void messengerChat.refreshInbox();
    },
    sendTyping: (roomId) => freenet.sendTyping(roomId),
    readStore: safeStorage,
    logReadMarks: () => freenet.readMarks(),
    countSince: (roomId, since) => freenet.unreadCount(roomId, S.currentIdentity?.pubkey ?? "", since),
    publishRead: (roomId, upto) => void freenet.markRoomRead(roomId, upto),
  });

  messengerChat = createMessengerChat({
    conversation,
    rootEl: document.getElementById("rm-messenger-card") as HTMLElement,
    pollNet,
    isVisible: () => chatModal.style.display !== "none",
    getIdentity: () => S.currentIdentity,
    getAllPrivateRooms: () => S.allPrivateRooms,
    getAllCommunities: () => S.allCommunities,
    getFollowingKeys: () => S.followingKeys,
    getActiveState: () => ({
      peer: S.activeChatPeer,
      isSecret: S.activeChatSecret,
      privateRoom: S.activeChatPrivateRoom,
      shownMessages,
      replyingTo,
      online: chatOnlineState,
    }),
    openRoomId,
    getAuthorDisplayName,
    getAuthorAvatarUrl,
    onSelectPeer: selectChatPeer,
    onSelectPrivateRoom: selectPrivateRoom,
    onSendMessage: sendActiveChatText,
    onSetReply: setReply,
    onReactMessage: async (roomId, msgId, emoji, peer) => {
      try {
        await freenet.reactToChatMessage(roomId, msgId, emoji, peer);
      } catch (err: any) {
        showToast(`Could not react: ${err.message || err}`, "error");
      }
      await rerenderChat();
    },
    onDeleteMessage: async (roomId, msgId) => {
      if (!(await confirmDialog("Delete this message?", { danger: true }))) return;
      shownMessages = shownMessages.filter((m) => m.id !== msgId);
      messengerChat.renderThread();
      void messengerChat.refreshInbox();
      const deleteAction = freenet.isSecretRoomId(roomId)
        ? freenet.burnSecretMessage(roomId, msgId, S.activeChatPeer ?? undefined)
        : freenet.deleteChatMessage(roomId, msgId);
      deleteAction.catch((err) => {
        showToast(`Could not delete: ${err.message || err}`, "error");
        void rerenderChat();
      });
    },
    onEditMessage: async (roomId, msgId, newText) => {
      try {
        await freenet.editChatMessage(roomId, msgId, newText);
        await rerenderChat();
        showToast("Message edited", "info");
      } catch (err: any) {
        showToast(`Could not edit message: ${err.message || err}`, "error");
      }
    },
    onPinMessage: async (roomId, msgId) => {
      if (!S.currentIdentity) return;
      try {
        await freenet.setRoomPinnedMessage(S.currentIdentity, roomId, msgId);
        await rerenderChat();
        showToast(msgId ? "Message pinned 📌" : "Message unpinned", "info");
      } catch (err: any) {
        showToast(`Could not pin message: ${err.message || err}`, "error");
      }
    },
    onClearActiveChat: clearActiveChat,
    onResetSecretSession: resetSecretSession,
    onRemovePeer: (peer, secret) => removePeerFromRecent(peer, secret ?? (S.activeChatSecret && S.activeChatPeer === peer)),
    isPeerBlocked: (pk) => isHiddenAuthor(pk),
    onToggleBlockPeer: (pk) => toggleBlockAuthor(pk).then(() => {}),
    onLeavePrivateRoom: leaveActivePrivateRoom,
    onOpenCreateRoomModal: () => newPrivateRoomBtn?.click(),
    onOpenCreateChannelModal: () => newChannelBtn?.click(),
    onOpenJoinRoomModal: () => joinPrivateRoomBtn?.click(),
    onOpenInviteRoomModal: () => chatInviteBtn?.click(),
    onGetInviteLink: inviteLinkOf,
    onOpenUserProfile: (pk) => void openUserProfile(pk),
    onOpenPostLink: (e, anchor) => openPostLink.call(anchor, e),
    onCreatePollLink: (question, options, multi) =>
      createPoll(
        { question: question.slice(0, 300), options: options.map((o) => o.slice(0, 200)), multi },
        pollNet,
        nodeOrigin()
      ),
    onToggleFullWidth: () => {
      const current = document.documentElement.getAttribute("data-fullwidth") === "true";
      setFullWidth(!current);
    },
    onToggleFullscreen: () => document.getElementById("chat-fullscreen-btn")?.click(),
    onCloseChat: () => {
      if (isMessengerApp) return;
      chatModal.style.display = "none";
    },
    onOpenIdentity: openIdentityModal,
    onOpenEditProfile: () => editProfileBtn?.click(),
    onOpenBlocklists: () => document.getElementById("blocklists-open-btn")?.click(),
    onOpenSettings: openSettingsModal,
    isPickingFile: () => isPickingFile(),
    markPickingFile: (ms?: number) => markPickingFile(ms),
    clearPickingFile: (delayMs?: number) => clearPickingFile(delayMs),
    showToast: (msg, type = "info") => showToast(msg, type),
    maskBadWords: () => safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0",
    onHideAuthor: hideChatAuthor,
    onStartCall: (peer, media) => void startCall(peer, media),
    onReportMessage: reportChatMessage,
    isRoomContentHidden: (room, author, id) =>
      isRoomMessageHidden({ id, sender: author }, room, { policy: getModerationPolicy([]), held: freenet.aiHeldTargets(), me: S.currentIdentity?.pubkey }),
  });

  freenet.onTyping((roomId, sender) => conversation.remoteTyping(roomId, sender));

  // the burn countdown; burning the messages themselves is conversation.sweepBurns()'s job
  setInterval(() => {
    if (chatModal && chatModal.style.display !== "none" && !document.hidden) {
      if (!messengerChat.hasBurnCountdowns()) return;
      tickBurnCountdowns(chatModal);
    }
  }, 500);

  setVoiceEndedHandler((endedHash) => messengerChat.onVoiceEnded(endedHash));

  initCalls({
    identity: () => S.currentIdentity,
    peerName: (pk) => {
      const name = getAuthorDisplayName(pk);
      return safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0" ? maskProfanity(name) : name;
    },
    isHidden: (pk) => isHiddenAuthor(pk),
    hideAuthor: hideChatAuthor,
  });

  chatBadge = document.getElementById("chat-badge") as HTMLElement;
}
