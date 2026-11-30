import "@fontsource-variable/inter";
import "@fontsource-variable/fraunces";
import { UPDATES } from "./updates";
import { extractLinkedRoomIds, parseRoomInviteParams, upsertLinkedRoomInDescription } from "./nativeRooms.ts";
import {
  ECOSYSTEM,
  LAUNCHER_APPS,
  hrefOf,
  appId,
  normalizeSiteKey,
  customRecordToApp,
  filterLauncherApps,
  ecosystemFooter,
  ecosystemCard,
  type AppFilter,
  type CustomAppRecord,
} from "./ecosystem";
import { closeModal, installModalDismiss } from "./modals";
import { anchorElementInViewport } from "./scrollAnchor.ts";
import { initShortcuts, toggleShortcutsModal } from "./shortcuts";
import { findCommunities, slugOf, type CommunitySort } from "./communityFinder";
import {
  computeNetScore,
  sortRedditThreads,
  splitThreadTitleAndBody,
  flairInfoForPost,
  formatThreadComposeCaption,
  type RedditSort,
  type RedditFlairFilter,
  type RedditViewMode,
} from "./communitiesPage.ts";
import { parseArticleCaption, renderArticleFeedCardHtml } from "./articles.ts";
import { createReelsPlayer } from "./reelsPlayer.ts";
import { isVideoReelPost, parseBlobVideoRef, resolveMomentsBackAction } from "./reels.ts";
import {
  addItemToBoard,
  boardPermalink,
  createBoard,
  filterVisibleBoards,
  loadLocalBoards,
  parseBoardHash,
  parseBoardPostCaption,
  removeItemFromBoard,
  renderBoardSummaryCardHtml,
  saveLocalBoards,
  serializeBoardPostCaption,
  type CuratedBoard,
} from "./boards.ts";
import { getIdentity, personaName } from "./crypto";
import { linkify, plainMentions, renderCaption, renderPost, renderComment, mentionsIn, nodeOrigin, renderChatText, setMaskBadWords, trendingTags } from "./caption.ts";
import { deltaPrefixOf, pageHref, deltaCard, fillDelta } from "./delta.ts";
import { ortoCard, fillOrto, ortoPostHref, ORTO_SITE } from "./orto.ts";
import { asocialCard, fillAsocial, asocialPersonOf, asocialProfileCard } from "./asocial.ts";
import { fhCard, fillFh, fhProfileCard } from "./fh.ts";
import { wormholeCard, fillWormhole } from "./wormhole.ts";
import { freetreeCard, freetreeProfileCard, parseFreetreeInput, setFreetreeNames } from "./freetree.ts";
import { sporeRadioCard } from "./sporeRadio.ts";
import { nameHref, freenamesCard, fillFreenames } from "./freenames.ts";
import { cardSig, cardSigMatches } from "./cardSig.ts";
import { attachMentionPicker, insertMention, namesToKeys, withMentionKeys } from "./mentionPicker.ts";
import { rootsSvg } from "./roots.ts";
import {
  deriveMailIdentity,
  downloadIdentityBackup,
  sanitizeMailAlias,
  FREENET_MAIL_CONTAINER_KEY,
  type FreenetMailIdentity,
} from "./freenetMail.ts";
import "./chat.css";
import { withBusy } from "./busy.ts";
import "./messengerChat.css";
import "./mail.css";
import "./dialogs.css";
import { confirmDialog, promptDialog, showToast } from "./dialogs.ts";
import {
  loadMailStore,
  filterMailMessages,
  getUnreadMailCount,
  sendMailMessage,
  saveDraftMessage,
  deleteMailMessage,
  setMailReadStatus,
  formatMailDate,
  normalizeMailAddress,
  buildReplyDraft,
  loadMailContacts,
  saveMailContact,
  deleteMailContact,
  resolveRecipientAddress,
  parseFmailContactInput,
  getRecipientSuggestions,
  resolveMailAlias,
  syncFreenetMailInbox,
  mailSenderKey,
  blockedMailSenders,
  blockMailSender,
  unblockMailSender,
  type MailContact,
  type MailMessage,
  type MailFolder,
} from "./mailClient.ts";
import { createMessengerChat, type ChatLayoutMode } from "./messengerChat.ts";
import { resolveMessageSwipeStep, shouldDeferBackgroundRender, type MessageSwipePhase } from "./messengerLogic.ts";
import { formatTtlLabel } from "./secretChat.ts";
import { escapeHtml, safeUrl, shortenKey } from "./html.ts";
import { burnAtOf, checksHtml, createConversationState, deliveryOf, dmPeerOf, nextTtl, tickBurnCountdowns, triggerRowBurnAnimation } from "./conversationState.ts";
import {
  canCaptureVideoNote,
  canRecordVoice,
  canUseLiveMediaCapture,
  chatMediaCardsHtml,
  fileExtensionIcon,
  fillChatMedia,
  formatMediaDuration,
  maskChatMediaTokens,
  MAX_VNOTE_BYTES,
  normalizeVideoMime,
  parseChatMedia,
  prepareChatAudioFile,
  prepareChatDocFile,
  prepareChatImageFile,
  prepareChatVideoNote,
  sendChatAttachment,
  setVoiceEndedHandler,
  summarizeChatMediaText,
  syncMiniPlayerSlot,
  type PreparedChatMedia,
} from "./chatMedia.ts";
import { createChatVoiceController } from "./chatVoiceController.ts";
import { shouldBlockRapidSend } from "./chatSend.ts";
import {
  finishSignIn,
  startSignIn,
  officialViso,
  createLocalIdentity,
  localIdentityKey,
  signOut,
  goTo,
  certShowsHost,
  restart,
} from "./whoiam";
import { resolveLocalSeedInput } from "./nostrImport";
import { freenet } from "./freenet";
import { CIRCLE_ONLY_KEY } from "./circleMode.ts";
import { hasLanMesh } from "./lanMesh.ts";
import { linfaOf, linfaGreenhouseWeight, stageOf } from "./linfa.ts";
import { linfaPanel } from "./plant.ts";
import { repostBody, repostCaption, repostCard, repostLink, repostRef, repostText, repostCountsOf, hasUserReposted, type RepostRef } from "./repost.ts";
import { durable } from "./durable.ts";
import { normalizeHandle } from "./handles.ts";
import { dayKey, dueReminders, eventReminderId, eventsByDay, eventWindow, formatEventWhen, parseEventLine, rsvpSummary, upcomingEvents, withEventLine, zonedToUtc, type RsvpStatus, type UpcomingEvent } from "./events.ts";
import { CHAT_REACTIONS, canEditCommunity, isPostDeletedInCommunity } from "./logfold";
import { renderAnteBadgeHtml, renderPohProviderBadgesHtml, renderPostSubMetaHtml, renderTrustBadgeHtml } from "./badges.ts";
import { isRoomMessageHidden, maskedRelay } from "./bridge.ts";
import { analyzeImageFile, analyzeTextContent, maskProfanity, personalDataIn, type ImageModerationResult } from "./moderation";
import {
  HIDDEN_USERS_KEY,
  TRUSTED_BLOCKLISTS_KEY,
  buildModerationPolicy,
  isGlobalModerator,
  postMediaHash,
  readHiddenUsers,
  readTrustedCurators,
  resolveModerationCurators,
  setHiddenUser,
  setTrustedCurator,
  submitContentReport,
  type ModerationPolicy,
} from "./moderationPolicy.ts";
import { commentsBy, type CommentEntry } from "./commentHistory.ts";
import { buildCommentTree, flattenCommentTree, parseCommentReply, withCommentReply } from "./commentThread.ts";
import { likesBy, type LikeEntry } from "./likeHistory.ts";
import { renderIcon, type IconName } from "./icons";
import { getNativeAppMode, getNativeAppVersion, hasNativeBridge, openExternalUrl, syncNativeCanStepBack } from "./platformBridge.ts";
import { safeStorage } from "./storage";
import { FEED_BUDGET, FEED_SHOW, FEED_TARGET, feedBytes, formatBytes, oldestToFree } from "./feedsize";
import { generateDefaultAvatar, compressAvatarFile, compressPostImageFile } from "./avatar";

const isMessengerApp = (() => {
  try {
    if (document.documentElement.getAttribute("data-app-mode") === "messenger") return true;
    if ((globalThis as unknown as { __radica_app_mode?: string }).__radica_app_mode === "messenger") return true;
    const nativeMode = getNativeAppMode();
    if (nativeMode === "messenger") return true;
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("app") === "messenger" || sp.get("mode") === "messenger") return true;
    const hp = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (hp.get("app") === "messenger" || hp.get("mode") === "messenger") return true;
    if (nativeMode === "full") return false;
    return false;
  } catch {
    return false;
  }
})();
const isMessengerMode = (): boolean =>
  isMessengerApp || document.documentElement.getAttribute("data-app-mode") === "messenger";

if (isMessengerApp) {
  document.documentElement.setAttribute("data-app-mode", "messenger");
  document.title = "Radica Messenger";
  const bootMsg = document.getElementById("boot-msg");
  if (bootMsg) bootMsg.textContent = "Starting Radica Messenger…";
}

function openExternalViaNative(rawUrl: string): boolean {
  return openExternalUrl(rawUrl);
}

document.addEventListener("click", (e) => {
  if (e.defaultPrevented) return;
  const a = (e.target as Element | null)?.closest<HTMLAnchorElement>('a[target="_blank"][href]');
  if (!a) return;
  if (openExternalViaNative(a.getAttribute("href") || a.href)) {
    e.preventDefault();
  }
});
import type {
  Post,
  Comment,
  PostCategory,
  UserIdentity,
  ProfileInfo,
  ChatMessage,
  NotificationItem,
  Community,
  PrivateRoom,
} from "./types.ts";
import { initSupporterPanel, renderSupporterStatus } from "./supporterPanel.ts";
import { initGreenhouse, openGreenhouse } from "./greenhousePage.ts";
import { parseGreenhouseHash } from "./greenhouse.ts";
import { foldSupporters, getStoredReceipt } from "./supporter.ts";
import { verifiedGhostkeys } from "./ghostkey.ts";
import { anteTierOf, parseStoredPoh, serializeStoredPoh, verifiedPohBadgesByAuthor, verifyVisoDelegation, verifyVisoPoh } from "./viso.ts";
import { hexToBytes } from "./crypto.ts";
import { savedPosts, toggleSaved, isSaved } from "./savedPosts.ts";
import { likers, RADICA_MAINTAINER, AI_REPORTERS, GARDENER_NAME } from "./types.ts";
import { isFuture, sortPosts, type FeedSort } from "./topPosts.ts";
import { splitNotifs } from "./notifTrust.ts";
import { GONE_MESSAGE, whyGone } from "./postGone.ts";
import { WebOfTrust, type TrustBadgeInfo } from "./wot.ts";
import { solvePoW, COMMENT_POW_BITS, POST_POW_BITS, POST_POW_SINCE, postHasPow, type PoWProof } from "./pow.ts";
import { METRIC_LABELS, countsOf, nextUp, reached, type Counts } from "./milestones.ts";
import { growRoots } from "./rootsfx.ts";
import type { TreePeerInput } from "./treeGraph.ts";
import { fillFreetunes, freetunesCard, freetunesProfileCard, fillFreetunesProfile, localFreetunesArtist, localFreetunesReleases, releaseTreePosts, FT_TREE_PREFIX, type FtReleaseItem } from "./freetunes.ts";
import { createPoll, fillFreepolls, freepollsCard, freepollsLink, type PollNet } from "./freepolls.ts";
import { keepMedia, dataUrlBytes, mediaRef, mediaUrl, mediaUris, MEDIA_PREFIX } from "./media.ts";
import { classifyMomentFile, playVideo, prepareVideo, publishVideo, videoPosterUrl, videoRef } from "./video.ts";
import { LANGS, READER_LANG_KEY, availableLangs, readerLang, translatableFrom, translateText } from "./translate.ts";
import { openGifPicker } from "./gifPicker.ts";
import { cleanWallets, validateWalletForSave, WALLET_KINDS, walletUri, type Wallets } from "./wallets.ts";
import { mergeLoadedWalletInputs, PROFILE_EXTRA_LOGS, shouldPersistProfileField } from "./profileExtras.ts";
import { draftTranslateHtml, initDraftTranslate } from "./composeTranslate.ts";
import { yieldToMain } from "./limit.ts";
import { playPopSound, isSoundEnabled, toggleSoundEnabled } from "./sound.ts";
import { startVersionCheck, checkNativeAppUpdate, getAppVersion, GITHUB_RELEASES_PAGE } from "./versionCheck.ts";
import { guestPreferKeys, resolveFeedScope, shouldHideUnjoinedCommunityPost, shouldStartInGuestMode } from "./guestMode.ts";

let currentIdentity: UserIdentity | null = null;

function requireIdentity(action?: string): boolean {
  if (currentIdentity) return true;
  showToast(action ? `Sign in or create a key to ${action}.` : "Sign in or create a key first.", "info");
  openIdentityModal();
  return false;
}
let currentProfile: ProfileInfo | null = null;
let currentCategory: "all" | "poll" | PostCategory = "all"; // "poll" is a format, not a category: a post whose text links a poll
let activeComposerType: PostCategory = "thought";
let timelinePosts: Post[] = [];
let followingKeys: string[] = [];
let activeChatPeer: string | null = null;
let activeChatPrivateRoom: PrivateRoom | null = null;
let activeChatSecret = false;
let allCommunities: Community[] = [];
let allPrivateRooms: PrivateRoom[] = [];
let activeCommunity: Community | null = null;

const POSTS_PER_PAGE = 20;
let visiblePosts = POSTS_PER_PAGE;
let lastPageKey = "";
let activeTagFilter: string | null = null;
let searchQuery: string = "";
let currentFeedSort: FeedSort = "recent";
let currentFeedScope: "explore" | "following" | "myposts" | "saved" | "media" = "explore";
let feedAuthor: string | null = null; // "myposts" showing someone else's posts (opened from their profile)
let currentMediaNsfw = false;
// the scanner misreads pale animals and faces (seal 70%, ferret 71%, a clothed face 53%): 50-80% posts blurred, 80%+ is refused
const NSFW_SENSITIVE = 0.5;
const NSFW_BLOCK = 0.8;
let currentMediaNsfwScore = 0;
/** A moment video, scanned and encoded, waiting for "Plant post". */
let stagedVideo: Uint8Array | null = null;
let stagedVideoPoster: Blob | null = null;

// Theme Elements
const themeToggleBtn = document.getElementById("theme-toggle-btn") as HTMLButtonElement | null;
const themeIcon = document.getElementById("theme-icon") as HTMLElement | null;
const widthToggleBtn = document.getElementById("width-toggle-btn") as HTMLButtonElement | null;
const widthIcon = document.getElementById("width-icon") as HTMLElement | null;

// Identity & Key Management Elements
const guestBanner = document.getElementById("guest-banner") as HTMLElement | null;
const guestSigninBtn = document.getElementById("guest-signin-btn") as HTMLButtonElement | null;
const openIdentityBtn = document.getElementById("open-identity-btn") as HTMLButtonElement | null;
const identityModal = document.getElementById("identity-modal") as HTMLElement;
const identityCloseBtn = document.getElementById("identity-close-btn") as HTMLButtonElement;
const idBrowseReadonlyBtn = document.getElementById("id-browse-readonly-btn") as HTMLButtonElement | null;
const identityTypeBadge = document.getElementById("identity-type-badge") as HTMLElement;
const identityPersonaName = document.getElementById("identity-persona-name") as HTMLElement;
const identityPubkeyVal = document.getElementById("identity-pubkey-val") as HTMLElement;
const identityBackupActions = document.getElementById("identity-backup-actions") as HTMLElement;
const identityVisoActions = document.getElementById("identity-viso-actions") as HTMLElement;
const idShowKeyBtn = document.getElementById("id-show-key-btn") as HTMLButtonElement;
const idDownloadKeyBtn = document.getElementById("id-download-key-btn") as HTMLButtonElement;
const idSecretKeyDisplay = document.getElementById("id-secret-key-display") as HTMLElement;
const idSignoutBtn = document.getElementById("id-signout-btn") as HTMLButtonElement;
const idVisoSignoutBtn = document.getElementById("id-viso-signout-btn") as HTMLButtonElement;
const visoUrlInput = document.getElementById("viso-url-input") as HTMLInputElement;
const visoSigninBtn = document.getElementById("viso-signin-btn") as HTMLButtonElement;
const visoUseOfficialBtn = document.getElementById("viso-use-official-btn") as HTMLButtonElement;
const visoStatusMsg = document.getElementById("viso-status-msg") as HTMLElement;
const createNewKeyBtn = document.getElementById("create-new-key-btn") as HTMLButtonElement;
const localCreateMsg = document.getElementById("local-create-msg") as HTMLElement;
const importKeyInput = document.getElementById("import-key-input") as HTMLInputElement;
const importKeyBtn = document.getElementById("import-key-btn") as HTMLButtonElement;
const localImportMsg = document.getElementById("local-import-msg") as HTMLElement;

// Settings & Preferences Elements
const settingsOpenBtn = document.getElementById("settings-open-btn") as HTMLButtonElement | null;
const settingsModal = document.getElementById("settings-modal") as HTMLElement;
const settingsCloseBtn = document.getElementById("settings-close-btn") as HTMLButtonElement | null;
const settingsSoundToggle = document.getElementById("settings-sound-toggle") as HTMLInputElement | null;
const settingsShortcutsBtn = document.getElementById("settings-shortcuts-btn") as HTMLButtonElement | null;
const idOpenSettingsBtn = document.getElementById("id-open-settings-btn") as HTMLButtonElement | null;
const settingsToIdentityBtn = document.getElementById("settings-to-identity-btn") as HTMLButtonElement | null;

// Freenet Mail Elements
const identityFmailSection = document.getElementById("identity-fmail-section") as HTMLElement | null;
const fmailAliasInput = document.getElementById("fmail-alias-input") as HTMLInputElement | null;
const fmailSaveAliasBtn = document.getElementById("fmail-save-alias-btn") as HTMLButtonElement | null;
const fmailInboxVal = document.getElementById("fmail-inbox-val") as HTMLElement | null;
const fmailContactCardVal = document.getElementById("fmail-contact-card-val") as HTMLElement | null;
const fmailKeyWordsBadge = document.getElementById("fmail-key-words-badge") as HTMLElement | null;
const fmailAddressVal = document.getElementById("fmail-address-val") as HTMLElement | null;
const fmailCopyInboxBtn = document.getElementById("fmail-copy-inbox-btn") as HTMLButtonElement | null;
const fmailCopyCardBtn = document.getElementById("fmail-copy-card-btn") as HTMLButtonElement | null;
const fmailCopyRecoveryBtn = document.getElementById("fmail-copy-recovery-btn") as HTMLButtonElement | null;
const fmailDownloadBackupBtn = document.getElementById("fmail-download-backup-btn") as HTMLButtonElement | null;
const fmailOpenAppLink = document.getElementById("fmail-open-app-link") as HTMLAnchorElement | null;
const fmailStatusMsg = document.getElementById("fmail-status-msg") as HTMLElement | null;
let currentFmailIdentity: FreenetMailIdentity | null = null;

// Radica Mail App Elements
const mailModal = document.getElementById("mail-modal") as HTMLElement;
const openMailBtn = document.getElementById("open-mail-btn") as HTMLButtonElement | null;
const mailBadge = document.getElementById("mail-badge") as HTMLElement | null;
const mailUserAddressChip = document.getElementById("mail-user-address-chip") as HTMLElement | null;
const mailUserAddressDisplay = document.getElementById("mail-user-address-display") as HTMLElement | null;
const mailTokensBtn = document.getElementById("mail-tokens-btn") as HTMLButtonElement | null;
const mailNewBtn = document.getElementById("mail-new-btn") as HTMLButtonElement | null;
const mailRefreshBtn = document.getElementById("mail-refresh-btn") as HTMLButtonElement | null;
const mailCompanionLink = document.getElementById("mail-companion-link") as HTMLAnchorElement | null;
const mailCloseBtn = document.getElementById("mail-close-btn") as HTMLButtonElement | null;

// Freenet Mail Tokens Modal Elements
const mailTokensModal = document.getElementById("mail-tokens-modal") as HTMLElement | null;
const mailTokensModalCloseBtn = document.getElementById("mail-tokens-modal-close-btn") as HTMLButtonElement | null;
const modalFmailInboxInput = document.getElementById("modal-fmail-inbox-input") as HTMLInputElement | null;
const modalCopyInboxBtn = document.getElementById("modal-copy-inbox-btn") as HTMLButtonElement | null;
const modalFmailCardTextarea = document.getElementById("modal-fmail-card-textarea") as HTMLTextAreaElement | null;
const modalCopyCardBtn = document.getElementById("modal-copy-card-btn") as HTMLButtonElement | null;
const modalFmailKeyShort = document.getElementById("modal-fmail-key-short") as HTMLElement | null;
const modalFmailFpFull = document.getElementById("modal-fmail-fp-full") as HTMLElement | null;
const modalCopyFpBtn = document.getElementById("modal-copy-fp-btn") as HTMLButtonElement | null;
const modalFmailCopyRecoveryBtn = document.getElementById("modal-fmail-copy-recovery-btn") as HTMLButtonElement | null;
const modalFmailBackupBtn = document.getElementById("modal-fmail-backup-btn") as HTMLButtonElement | null;
const modalFmailDoneBtn = document.getElementById("modal-fmail-done-btn") as HTMLButtonElement | null;

const mailFolderInboxBtn = document.getElementById("mail-folder-inbox-btn") as HTMLButtonElement | null;
const mailFolderSentBtn = document.getElementById("mail-folder-sent-btn") as HTMLButtonElement | null;
const mailFolderDraftsBtn = document.getElementById("mail-folder-drafts-btn") as HTMLButtonElement | null;
const mailFolderContactsBtn = document.getElementById("mail-folder-contacts-btn") as HTMLButtonElement | null;

const mailInboxBadge = document.getElementById("mail-inbox-badge") as HTMLElement | null;
const mailSentBadge = document.getElementById("mail-sent-badge") as HTMLElement | null;
const mailDraftsBadge = document.getElementById("mail-drafts-badge") as HTMLElement | null;
const mailContactsBadge = document.getElementById("mail-contacts-badge") as HTMLElement | null;

const mailSearchInput = document.getElementById("mail-search-input") as HTMLInputElement | null;
const mailSearchClearBtn = document.getElementById("mail-search-clear-btn") as HTMLButtonElement | null;
const mailList = document.getElementById("mail-list") as HTMLElement | null;
const mailBodyContainer = document.getElementById("mail-body-container") as HTMLElement | null;

const mailReadView = document.getElementById("mail-read-view") as HTMLElement | null;
const mailComposeView = document.getElementById("mail-compose-view") as HTMLElement | null;
const mailEmptyView = document.getElementById("mail-empty-view") as HTMLElement | null;
const mailContactsView = document.getElementById("mail-contacts-view") as HTMLElement | null;
const mailContactsList = document.getElementById("mail-contacts-list") as HTMLElement | null;
const mailContactsAddBtn = document.getElementById("mail-contacts-add-btn") as HTMLButtonElement | null;
const mailContactsMobileBackBtn = document.getElementById("mail-contacts-mobile-back-btn") as HTMLButtonElement | null;

const mailReadSubject = document.getElementById("mail-read-subject") as HTMLElement | null;
const mailReadFrom = document.getElementById("mail-read-from") as HTMLElement | null;
const mailAddContactBtn = document.getElementById("mail-add-contact-btn") as HTMLButtonElement | null;
const mailReadTo = document.getElementById("mail-read-to") as HTMLElement | null;
const mailReadTime = document.getElementById("mail-read-time") as HTMLElement | null;
const mailReadBody = document.getElementById("mail-read-body") as HTMLElement | null;

const mailReplyBtn = document.getElementById("mail-reply-btn") as HTMLButtonElement | null;
const mailToggleReadBtn = document.getElementById("mail-toggle-read-btn") as HTMLButtonElement | null;
const mailToggleReadLabel = document.getElementById("mail-toggle-read-label") as HTMLElement | null;
const mailDeleteBtn = document.getElementById("mail-delete-btn") as HTMLButtonElement | null;
const mailMobileBackBtn = document.getElementById("mail-mobile-back-btn") as HTMLButtonElement | null;
const mailComposeMobileBackBtn = document.getElementById("mail-compose-mobile-back-btn") as HTMLButtonElement | null;

const mailComposeTitle = document.getElementById("mail-compose-title") as HTMLElement | null;
const mailToInput = document.getElementById("mail-to-input") as HTMLInputElement | null;
const mailImportContactBtn = document.getElementById("mail-import-contact-btn") as HTMLButtonElement | null;
const mailContactsToggleBtn = document.getElementById("mail-contacts-toggle-btn") as HTMLButtonElement | null;
const mailToSuggestions = document.getElementById("mail-to-suggestions") as HTMLElement | null;
const mailSubjectInput = document.getElementById("mail-subject-input") as HTMLInputElement | null;
const mailContentInput = document.getElementById("mail-content-input") as HTMLTextAreaElement | null;
const mailSendBtn = document.getElementById("mail-send-btn") as HTMLButtonElement | null;
const mailSaveDraftBtn = document.getElementById("mail-save-draft-btn") as HTMLButtonElement | null;
const mailCancelComposeBtn = document.getElementById("mail-cancel-compose-btn") as HTMLButtonElement | null;
const mailComposeStatus = document.getElementById("mail-compose-status") as HTMLElement | null;
const mailEmptyComposeBtn = document.getElementById("mail-empty-compose-btn") as HTMLButtonElement | null;

// Add / Import Freenet Mail Contact Modal Elements
const mailContactModal = document.getElementById("mail-contact-modal") as HTMLElement | null;
const mailContactModalCloseBtn = document.getElementById("mail-contact-modal-close-btn") as HTMLButtonElement | null;
const mailContactModalCancelBtn = document.getElementById("mail-contact-modal-cancel-btn") as HTMLButtonElement | null;
const mailContactModalSaveBtn = document.getElementById("mail-contact-modal-save-btn") as HTMLButtonElement | null;
const mailContactNameInput = document.getElementById("mail-contact-name-input") as HTMLInputElement | null;
const mailContactAddrInput = document.getElementById("mail-contact-addr-input") as HTMLInputElement | null;

let activeMailFolder: MailFolder = "inbox";
let activeMailId: string | null = null;
let activeReplyToId: string | null = null;
let activeDraftId: string | null = null;

// Navbar Elements
const freenetDot = document.getElementById("freenet-dot") as HTMLElement;
const freenetStatusLabel = document.getElementById("freenet-status-label") as HTMLElement;
const myPubkeyBadge = document.getElementById("my-pubkey-badge") as HTMLElement;
const openChatBtn = document.getElementById("open-chat-btn") as HTMLButtonElement;
const openNotifsBtn = document.getElementById("open-notifs-btn") as HTMLButtonElement;
const notifBadge = document.getElementById("notif-badge") as HTMLElement;
const feedSearchInput = document.getElementById("feed-search-input") as HTMLInputElement;

// Sidebar Elements
const sidebarName = document.getElementById("sidebar-name") as HTMLElement;
const sidebarBio = document.getElementById("sidebar-bio") as HTMLElement;
const sidebarHandle = document.getElementById("sidebar-handle") as HTMLElement | null;
const sidebarAvatar = document.getElementById("sidebar-avatar") as HTMLImageElement;
const sidebarStatMyPosts = document.getElementById("sidebar-stat-myposts") as HTMLButtonElement | null;
const sidebarMyPostsCount = document.getElementById("sidebar-my-posts-count") as HTMLElement | null;
const sidebarMyFollowingCount = document.getElementById("sidebar-my-following-count") as HTMLElement | null;
const postsContainer = document.getElementById("posts-container") as HTMLElement;
const editProfileBtn = document.getElementById("edit-profile-btn") as HTMLButtonElement;
const followingCount = document.getElementById("following-count") as HTMLElement;
const followForm = document.getElementById("follow-form") as HTMLFormElement;
const followPubkeyInput = document.getElementById("follow-pubkey-input") as HTMLInputElement;
const followingList = document.getElementById("following-list") as HTMLElement;
const discoveredPeersList = document.getElementById("discovered-peers-list") as HTMLElement;
const followersList = document.getElementById("followers-list") as HTMLElement;
followersList?.addEventListener("click", (e) => {
  const pk = (e.target as HTMLElement).closest<HTMLElement>(".author-clickable")?.dataset.author;
  if (pk) openUserProfile(pk);
});
const communitiesList = document.getElementById("communities-list") as HTMLElement;
const findCommInput = document.getElementById("find-comm-input") as HTMLInputElement;
const commSortSelect = document.getElementById("comm-sort-select") as HTMLSelectElement;

// Main Feed & Filter Banners
const scopeExploreBtn = document.getElementById("scope-explore-btn") as HTMLButtonElement;
const scopeFollowingBtn = document.getElementById("scope-following-btn") as HTMLButtonElement;
const scopeFollowingCount = document.getElementById("scope-following-count") as HTMLElement;
const scopeMyPostsBtn = document.getElementById("scope-myposts-btn") as HTMLButtonElement;
const scopeMyPostsCount = document.getElementById("scope-myposts-count") as HTMLElement;
const scopeSavedBtn = document.getElementById("scope-saved-btn") as HTMLButtonElement;
const openMediaBtn = document.getElementById("open-media-btn") as HTMLButtonElement;
const communitiesModal = document.getElementById("communities-modal") as HTMLElement;
const openCommunitiesBtn = document.getElementById("open-communities-btn") as HTMLButtonElement | null;
const articlesModal = document.getElementById("articles-modal") as HTMLElement;
const openArticlesBtn = document.getElementById("open-articles-btn") as HTMLButtonElement | null;
const musicModal = document.getElementById("music-modal") as HTMLElement;
const openMusicBtn = document.getElementById("open-music-btn") as HTMLButtonElement | null;
const appsModal = document.getElementById("apps-modal") as HTMLElement;
const openAppsBtn = document.getElementById("open-apps-btn") as HTMLButtonElement | null;
const commRedditViewBtn = document.getElementById("comm-reddit-view-btn") as HTMLButtonElement | null;

const activeFilterBanner = document.getElementById("active-filter-banner") as HTMLElement;
const activeFilterPrefix = document.getElementById("active-filter-prefix") as HTMLElement | null;
const activeFilterTag = document.getElementById("active-filter-tag") as HTMLElement;
const clearFilterBtn = document.getElementById("clear-filter-btn") as HTMLButtonElement;

const communityHeaderBanner = document.getElementById("community-header-banner") as HTMLElement;
const commBannerSlug = document.getElementById("comm-banner-slug") as HTMLElement;
const commBannerDesc = document.getElementById("comm-banner-desc") as HTMLElement;
const commRoleBadge = document.getElementById("comm-role-badge") as HTMLElement;
const commHideBtn = document.getElementById("comm-hide-btn") as HTMLButtonElement;
const commMembersCount = document.getElementById("comm-members-count") as HTMLElement;
const commModsCount = document.getElementById("comm-mods-count") as HTMLElement;
const commJoinBtn = document.getElementById("comm-join-btn") as HTMLButtonElement;
const commModBtn = document.getElementById("comm-mod-btn") as HTMLButtonElement;
const commEditBtn = document.getElementById("comm-edit-btn") as HTMLButtonElement;
const commBannerName = document.getElementById("comm-banner-name") as HTMLElement;
const commExitBtn = document.getElementById("comm-exit-btn") as HTMLButtonElement;

// Composer Elements
const composerCommunitySelect = document.getElementById("composer-community-select") as HTMLSelectElement;
const postCaption = document.getElementById("post-caption") as HTMLTextAreaElement;
const momentFields = document.getElementById("moment-fields") as HTMLElement;
const eventFields = document.getElementById("event-fields") as HTMLElement;
const postFilePicker = document.getElementById("post-file-picker") as HTMLInputElement;
const postMediaUrl = document.getElementById("post-media-url") as HTMLInputElement;
const imagePreviewContainer = document.getElementById("image-preview-container") as HTMLElement;
const imagePreview = document.getElementById("image-preview") as HTMLImageElement;
const clearImageBtn = document.getElementById("clear-image-btn") as HTMLButtonElement;
const imagePreviewExtra = document.getElementById("image-preview-extra") as HTMLElement;
const MAX_CAROUSEL = 10;
/** The carousel's images after the first (which sits in postMediaUrl), as compressed data: URIs. */
let extraMedia: string[] = [];
function setExtraMedia(list: string[]) {
  extraMedia = list;
  imagePreviewExtra.innerHTML = list.map((u) => `<img src="${safeUrl(u)}" alt="" style="max-height: 80px; border-radius: 6px; object-fit: cover; border: 1px solid var(--border);" />`).join("");
}
const moderationStatus = document.getElementById("moderation-status") as HTMLElement;
const moderationBadgeText = document.getElementById("moderation-badge-text") as HTMLElement;
const nsfwManualToggle = document.getElementById("nsfw-manual-toggle") as HTMLInputElement | null;
const postLocation = document.getElementById("post-location") as HTMLInputElement;
const postEventDate = document.getElementById("post-event-date") as HTMLInputElement;
const postEventEnd = document.getElementById("post-event-end") as HTMLInputElement;
const postEventTz = document.getElementById("post-event-tz") as HTMLSelectElement;
const postEventCap = document.getElementById("post-event-cap") as HTMLInputElement;
const postEventRoom = document.getElementById("post-event-room") as HTMLSelectElement;
const readerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
{
  // ES2022 lib has no typing for supportedValuesOf; older runtimes lack it: then only my own zone (and UTC)
  const zones: string[] = (Intl as any).supportedValuesOf?.("timeZone") ?? [];
  const all = [...new Set([readerTz, "UTC", ...zones])].filter(Boolean).sort();
  postEventTz.innerHTML = all.map((z) => `<option value="${escapeHtml(z)}">${escapeHtml(z.replace(/_/g, " "))}</option>`).join("");
  postEventTz.value = readerTz;
}
const publishBtn = document.getElementById("publish-btn") as HTMLButtonElement;

// Category counter badges
const countAll = document.getElementById("count-all") as HTMLElement;
const countThought = document.getElementById("count-thought") as HTMLElement;
const countMoment = document.getElementById("count-moment") as HTMLElement;
const countEvent = document.getElementById("count-event") as HTMLElement;
const countPoll = document.getElementById("count-poll") as HTMLElement;

// Edit Profile Modal
const profileModal = document.getElementById("profile-modal") as HTMLElement;
const modalAvatarPreview = document.getElementById("modal-avatar-preview") as HTMLImageElement;
const modalAvatarFileInput = document.getElementById("modal-avatar-file-input") as HTMLInputElement;
const modalAvatarResetBtn = document.getElementById("modal-avatar-reset-btn") as HTMLButtonElement;
const modalNameInput = document.getElementById("modal-name-input") as HTMLInputElement;
const modalHandleInput = document.getElementById("modal-handle-input") as HTMLInputElement | null;
const modalHandleClaimBtn = document.getElementById("modal-handle-claim-btn") as HTMLButtonElement | null;
const modalHandleStatus = document.getElementById("modal-handle-status") as HTMLElement | null;
const modalBioInput = document.getElementById("modal-bio-input") as HTMLTextAreaElement;
const modalDeltaInput = document.getElementById("modal-delta-input") as HTMLInputElement;
const modalOrtoInput = document.getElementById("modal-orto-input") as HTMLInputElement;
const modalWallets = document.getElementById("modal-wallets") as HTMLElement | null;
if (modalWallets)
  modalWallets.innerHTML = WALLET_KINDS.map(
    (w) => `<input type="text" class="composer-input" data-wallet="${w.kind}" aria-label="${escapeHtml(w.label)}" placeholder="${escapeHtml(`${w.icon} ${w.label}: ${w.placeholder}`)}" style="min-height: auto; font-size: 0.8rem; font-family: monospace;" />`
  ).join("");
const walletInputs = (): HTMLInputElement[] => (modalWallets ? Array.from(modalWallets.querySelectorAll<HTMLInputElement>("input[data-wallet]")) : []);
const fillWalletInputs = (w: Wallets) => walletInputs().forEach((i) => (i.value = w[i.dataset.wallet as keyof Wallets] ?? ""));
const modalAsocialInput = document.getElementById("modal-asocial-input") as HTMLInputElement;
const modalFreetunesInput = document.getElementById("modal-freetunes-input") as HTMLInputElement;
const modalFhInput = document.getElementById("modal-fh-input") as HTMLInputElement;
const modalFreetreeInput = document.getElementById("modal-freetree-input") as HTMLInputElement;
const modalAvatarInput = document.getElementById("modal-avatar-input") as HTMLInputElement;
const modalCancelBtn = document.getElementById("modal-cancel-btn") as HTMLButtonElement;
const modalSaveBtn = document.getElementById("modal-save-btn") as HTMLButtonElement;

// User Profile View Modal
const userProfileModal = document.getElementById("user-profile-modal") as HTMLElement;
const uviewAvatar = document.getElementById("uview-avatar") as HTMLImageElement;
const uviewName = document.getElementById("uview-name") as HTMLElement;
const uviewKey = document.getElementById("uview-key") as HTMLElement;
const uviewBio = document.getElementById("uview-bio") as HTMLElement;
const uviewChannel = document.getElementById("uview-channel") as HTMLElement | null;
const uviewFollowBtn = document.getElementById("uview-follow-btn") as HTMLButtonElement;
const uviewTalkBtn = document.getElementById("uview-talk-btn") as HTMLButtonElement;
const uviewShareWallBtn = document.getElementById("uview-share-wall-btn") as HTMLButtonElement | null;
const uviewOpenWallFeedBtn = document.getElementById("uview-open-wall-feed-btn") as HTMLButtonElement | null;
const uviewHideBtn = document.getElementById("uview-hide-btn") as HTMLButtonElement;

// Authors I hid: only on this device, their posts vanish from every feed here.
const HIDDEN_KEY = HIDDEN_USERS_KEY;
const hiddenUsers = (): string[] => readHiddenUsers(safeStorage);
function setUserHidden(pubkey: string, hide: boolean): void {
  setHiddenUser(safeStorage, pubkey, hide);
}
// shortcut: reads the per-feature entries used before durable.ts (one release only); delete with the next release
const listsFromNode = Promise.all(
  [HIDDEN_KEY, TRUSTED_BLOCKLISTS_KEY].map(async (key) => {
    if (safeStorage.getItem(key)) return;
    const saved = await import("./delegate.ts").then((m) => m.nodeGet(key), () => null);
    if (saved) safeStorage.setItem(key, saved);
  }),
);
const WOT_MODERATION_KEY = "radica_wot_moderation";
function isWotModerationEnabled(): boolean {
  return safeStorage.getItem(WOT_MODERATION_KEY) !== "false";
}
function setWotModerationEnabled(enabled: boolean): void {
  safeStorage.setItem(WOT_MODERATION_KEY, enabled ? "true" : "false");
  renderTimeline();
}

const revealedWotPosts = new Set<string>();

let cachedWot: WebOfTrust | null = null;
let lastWotKey = "";
/** Verified supporters: those on the public supporters wall, plus me when I hold a receipt. */
let supporterKeys: string[] = [];
/** People a checked GhostKey proof vouches for (the ghostkeys log), plus me when I hold one. */
let ghostkeyKeys: string[] = [];
const ghostkeyKey = (pk: string) => `radica_ghostkey_${pk}`;
/** People verified by an anonymous Viso Proof-of-Personhood (the poh log), plus me when I hold one. */
let pohKeys: string[] = [];
/** Subset of `pohKeys` with a verified GitHub PoH attestation (`provider === "github"`). */
let githubPohKeys = new Set<string>();
/** Subset of `pohKeys` with a verified Google PoH attestation (`provider === "google"`). */
let googlePohKeys = new Set<string>();
/** Verified Viso `ante` commitment bit counts keyed by persona pubkey. */
let anteBitsByKey = new Map<string, number>();
const pohKey = (pk: string) => `radica_poh_${pk}`;
const pohProviderBadgesHtml = (pubkey: string): string =>
  renderPohProviderBadgesHtml({
    github: githubPohKeys.has(pubkey),
    google: googlePohKeys.has(pubkey),
    githubIcon: renderIcon("github", { className: "icon-xs" }),
    googleIcon: renderIcon("google", { className: "icon-xs" }),
  });
const anteBadgeHtml = (pubkey: string): string => {
  const bits = anteBitsByKey.get(pubkey);
  const tier = bits !== undefined ? anteTierOf(bits) : null;
  return renderAnteBadgeHtml(bits, tier);
};
function renderMyPohBadges(): void {
  const me = currentIdentity?.pubkey ?? "";
  const trust = me ? getWebOfTrust().trustBadge(me) : null;
  const trustHtml = trust ? renderTrustBadgeHtml(trust, { skipRooted: true }) : "";
  const html = me ? [trustHtml, pohProviderBadgesHtml(me), anteBadgeHtml(me)].filter(Boolean).join("") : "";
  const sb = document.getElementById("sidebar-poh-badge");
  if (sb) sb.innerHTML = html;
  const pp = document.getElementById("pp-poh-badge");
  if (pp) pp.innerHTML = html;
}
function getWebOfTrust(): WebOfTrust {
  const me = currentIdentity?.pubkey ?? "";
  const trusted = trustedCurators();
  const key = `${me}|${followingKeys.join(",")}|${trusted.join(",")}|${supporterKeys.join(",")}|${ghostkeyKeys.join(",")}|${pohKeys.join(",")}`;
  if (cachedWot && lastWotKey === key) return cachedWot;
  lastWotKey = key;
  cachedWot = new WebOfTrust(me, followingKeys, trusted, (pk) => freenet.followingOf(pk), supporterKeys, ghostkeyKeys, pohKeys);
  return cachedWot;
}
/** A newcomer's comment without its anti-bot proof, likely written by a script around Radica: not shown. */
function unprovenComment(c: Comment, wot: WebOfTrust): boolean {
  return c.timestamp >= POST_POW_SINCE && c.author !== currentIdentity?.pubkey && wot.trustTier(c.author) === 0 && !postHasPow(c, COMMENT_POW_BITS, "comment");
}

/** Trusted by every reader (on the public supporters wall, with GhostKey, or with Viso PoH): my posts need no anti-bot proof. */
let vouchedForAll = false;

async function refreshSupporters() {
  const wall = await foldSupporters(freenet.supporterTokens()); // every receipt is checked against the attester's key
  const me = currentIdentity?.pubkey;
  // Auto-adopt a verified Viso PoH proof (direct or via linked delegation) for the signed-in persona
  let myLocalGithub = false;
  let myLocalGoogle = false;
  if (me) {
    const stored = parseStoredPoh(safeStorage.getItem(pohKey(me)));
    if (stored) {
      let targetHex = me;
      if (stored.delegation) {
        const del = await verifyVisoDelegation(stored.delegation, me).catch(() => null);
        targetHex = del ? del.toHex : "";
      }
      const badge = targetHex ? await verifyVisoPoh(hexToBytes(stored.proof), targetHex).catch(() => null) : null;
      if (badge?.provider === "github") myLocalGithub = true;
      if (badge?.provider === "google") myLocalGoogle = true;
    } else {
      const resolved = await freenet.visoPohResolved(me).catch(() => null);
      if (resolved) {
        safeStorage.setItem(pohKey(me), serializeStoredPoh(resolved.proofHex, resolved.delegation));
        if (resolved.badge.provider === "github") myLocalGithub = true;
        if (resolved.badge.provider === "google") myLocalGoogle = true;
      }
    }
    const myBadges = await freenet.visoPoh(me).catch(() => []);
    for (const b of myBadges) {
      if (b.provider === "github") myLocalGithub = true;
      if (b.provider === "google") myLocalGoogle = true;
    }
  }
  const hasMyPoh = !!me && (!!parseStoredPoh(safeStorage.getItem(pohKey(me))) || myLocalGithub || myLocalGoogle);
  vouchedForAll = !!me && ([...wall.oak, ...wall.root, ...wall.sprout].includes(me) || !!safeStorage.getItem(ghostkeyKey(me)) || hasMyPoh);
  const next = [...new Set([...wall.oak, ...wall.root, ...wall.sprout, ...(me && getStoredReceipt(me) ? [me] : [])])].sort();
  // GhostKey proofs: checked in ghostkey.wasm (certificate chain to the Freenet master key), each once per page
  const ghosts = [...new Set([...(await verifiedGhostkeys(freenet.ghostkeyBundles())), ...(me && safeStorage.getItem(ghostkeyKey(me)) ? [me] : [])])].sort();
  const badgeMap = await verifiedPohBadgesByAuthor(freenet.pohProofs());
  const delMap = await freenet.verifiedDelegationMap().catch(() => new Map());
  for (const [fromHex, del] of delMap) {
    if (!badgeMap.has(fromHex) && badgeMap.has(del.toHex)) {
      badgeMap.set(fromHex, badgeMap.get(del.toHex)!);
    }
  }
  const humans = [...new Set([...badgeMap.keys(), ...(hasMyPoh ? [me!] : [])])].sort();
  const nextGithub = new Set<string>();
  const nextGoogle = new Set<string>();
  for (const [pk, list] of badgeMap) {
    for (const b of list) {
      if (b.provider === "github") nextGithub.add(pk);
      if (b.provider === "google") nextGoogle.add(pk);
    }
  }
  if (me && myLocalGithub) nextGithub.add(me);
  if (me && myLocalGoogle) nextGoogle.add(me);
  const nextGithubKey = [...nextGithub].sort().join(",");
  const prevGithubKey = [...githubPohKeys].sort().join(",");
  const nextGoogleKey = [...nextGoogle].sort().join(",");
  const prevGoogleKey = [...googlePohKeys].sort().join(",");
  const unchanged =
    next.join(",") === supporterKeys.join(",") &&
    ghosts.join(",") === ghostkeyKeys.join(",") &&
    humans.join(",") === pohKeys.join(",") &&
    nextGithubKey === prevGithubKey &&
    nextGoogleKey === prevGoogleKey;
  if (me && !anteBitsByKey.has(me)) {
    void freenet.visoAnte(me).then((bits) => {
      if (bits === null || anteBitsByKey.get(me) === bits) return;
      anteBitsByKey.set(me, bits);
      renderMyPohBadges();
      cardCache.clear();
      scheduleRenderTimeline();
    });
  }
  if (unchanged) return;
  supporterKeys = next;
  ghostkeyKeys = ghosts;
  pohKeys = humans;
  githubPohKeys = nextGithub;
  googlePohKeys = nextGoogle;
  renderMyPohBadges();
  cardCache.clear(); // badges are part of each card
  scheduleRenderTimeline();
}

// Curators whose public blocklist I follow: whoever they block, and the posts they report, are hidden for me too.
const TRUSTED_KEY = TRUSTED_BLOCKLISTS_KEY;
/** Radica's maintainer: trusted until the user stops trusting them in Blocklists. */
const DEFAULT_CURATOR = RADICA_MAINTAINER;
/**
 * Whether my newcomer limits (anti-bot PoW, 15 s between posts, trusted-only communities) are lifted: someone I trust
 * follows me, or I hold a supporter receipt, GhostKey, or Viso Human Proof.
 */
function amVouched(): boolean {
  const me = currentIdentity?.pubkey;
  return !!me && (!!getStoredReceipt(me) || !!safeStorage.getItem(ghostkeyKey(me)) || !!safeStorage.getItem(pohKey(me)) || getWebOfTrust().vouches(me, freenet.followersOf(me)));
}

const trustedCurators = (): string[] => readTrustedCurators(safeStorage, DEFAULT_CURATOR);
function setCuratorTrusted(pubkey: string, trust: boolean): void {
  setTrustedCurator(safeStorage, pubkey, trust, DEFAULT_CURATOR);
}
/** Whose reports and blocks apply to me: the curators I trust, and, while I trust the maintainer, the global
 *  moderators the maintainer named (one level: a moderator's own picks do not count). */
const moderationCurators = (): string[] => resolveModerationCurators(safeStorage, freenet, DEFAULT_CURATOR);
/** I may remove posts and comments for everyone who follows Radica's moderation. */
const amGlobalMod = (): boolean => isGlobalModerator(currentIdentity?.pubkey, freenet, DEFAULT_CURATOR);
function getModerationPolicy(knownPosts: Iterable<Post> = timelinePosts): ModerationPolicy {
  return buildModerationPolicy({
    me: currentIdentity?.pubkey ?? "",
    store: safeStorage,
    logs: freenet,
    knownPosts,
    defaultCurator: DEFAULT_CURATOR,
  });
}
/** Communities hidden for me: by my own list and by the lists I follow (Radica's moderators included): id -> reason. */
const hiddenCommunityIds = (): Map<string, string> => getModerationPolicy([]).hiddenCommunities;
/** The communities that are not hidden for me. */
async function loadCommunities(): Promise<Community[]> {
  const hidden = hiddenCommunityIds();
  return (await freenet.getCommunities()).filter((c) => !hidden.has(c.id));
}
let hiddenCommsSig = "";
const isHiddenAuthor = (pubkey: string): boolean => getModerationPolicy([]).isAuthorHidden(pubkey);
let blocklistFlushTimer = 0;
function refreshTrustedBlocklists(seen = new Set<string>()): void {
  const me = currentIdentity?.pubkey;
  // my own list too: a new session starts with no copy of it
  for (const c of new Set([...moderationCurators(), ...(me ? [me] : [])])) {
    if (seen.has(c)) continue;
    seen.add(c);
    void freenet.refreshLog(`blocklist/${c}`).then(() => {
      if (c === DEFAULT_CURATOR) refreshTrustedBlocklists(seen); // it may name new moderators
      if (blocklistFlushTimer) return;
      blocklistFlushTimer = window.setTimeout(() => {
        blocklistFlushTimer = 0;
        paintModButton();
        if (amGlobalMod()) {
          void freenet.refreshLog("reports").then(() => updateBlocklistsBadge());
          if (isOpen(blocklistsModal) && paneModeration?.style.display !== "none") renderModDashboard();
        }
        scheduleRenderTimeline();
        const sig = [...hiddenCommunityIds().keys()].sort().join(",");
        if (sig !== hiddenCommsSig) {
          hiddenCommsSig = sig; // a list I follow hid or showed a community: redraw the lists
          void loadCommunities().then((list) => {
            allCommunities = list;
            renderCommunities();
          });
        }
        if (isOpen(blocklistsModal) && paneBlocklists?.style.display !== "none") renderBlocklists(); // not behind the Moderation tab
      }, 0);
    });
  }
}
function hideButtonHtml(hidden: boolean): string {
  return `<span class="btn-icon-text">${renderIcon(hidden ? "eye" : "ban", { className: "icon-xs" })} <span>${hidden ? "Unhide" : "Hide user"}</span></span>`;
}
const uviewBlockBtn = document.getElementById("uview-block-btn") as HTMLButtonElement;
const uviewTrustBtn = document.getElementById("uview-trust-btn") as HTMLButtonElement;
const uviewModBtn = document.getElementById("uview-mod-btn") as HTMLButtonElement;
const uviewPostsGallery = document.getElementById("uview-posts-gallery") as HTMLElement;
const uviewCloseBtn = document.getElementById("uview-close-btn") as HTMLButtonElement;

// Chat Modal Elements
const chatModal = document.getElementById("chat-modal") as HTMLElement;
const chatBody = document.getElementById("chat-body") as HTMLElement | null;
const chatPeerInfo = document.getElementById("chat-peer-info") as HTMLElement;
const chatSecretList = document.getElementById("chat-secret-list") as HTMLElement | null;
const chatPeersList = document.getElementById("chat-peers-list") as HTMLElement;
const newSecretChatBtn = document.getElementById("new-secret-chat-btn") as HTMLButtonElement | null;
const newDirectChatBtn = document.getElementById("new-direct-chat-btn") as HTMLButtonElement | null;
const chatTtlBtn = document.getElementById("chat-ttl-btn") as HTMLButtonElement | null;
const chatClassicTypingBar = document.getElementById("chat-classic-typing-bar") as HTMLElement | null;
const chatClassicTypingText = document.getElementById("chat-classic-typing-text") as HTMLElement | null;
const chatMessagesList = document.getElementById("chat-messages-list") as HTMLElement;
const chatSendForm = document.getElementById("chat-send-form") as HTMLFormElement;
const chatMessageInput = document.getElementById("chat-message-input") as HTMLTextAreaElement;
// the message box grows with what is written (CSS caps it, then it scrolls); Enter sends, Shift+Enter starts a new line
const fitChatInput = () => {
  chatMessageInput.style.height = "auto";
  chatMessageInput.style.height = `${chatMessageInput.scrollHeight}px`;
  const openId = openRoomId();
  if (openId) conversation.localTyping(openId);
};
chatMessageInput.addEventListener("input", fitChatInput);
chatMessageInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  chatSendForm.requestSubmit();
});
const chatReplyBar = document.getElementById("chat-reply-bar") as HTMLElement;
const chatReplyText = document.getElementById("chat-reply-text") as HTMLElement;
const chatReplyCancel = document.getElementById("chat-reply-cancel") as HTMLButtonElement;
const chatCloseBtn = document.getElementById("chat-close-btn") as HTMLButtonElement;
const chatClearBtn = document.getElementById("chat-clear-btn") as HTMLButtonElement;
const chatInviteBtn = document.getElementById("chat-invite-btn") as HTMLButtonElement | null;
const chatParticipantsToggleBtn = document.getElementById("chat-participants-toggle-btn") as HTMLButtonElement | null;
const chatParticipantsHeaderCount = document.getElementById("chat-participants-header-count") as HTMLElement | null;
const chatParticipantsSidebar = document.getElementById("chat-participants-sidebar") as HTMLElement | null;
const chatParticipantsTitle = document.getElementById("chat-participants-title") as HTMLElement | null;
const chatParticipantsCount = document.getElementById("chat-participants-count") as HTMLElement | null;
const chatParticipantsList = document.getElementById("chat-participants-list") as HTMLElement | null;
const chatPrivateRoomsList = document.getElementById("chat-private-rooms-list") as HTMLElement | null;
const newPrivateRoomBtn = document.getElementById("new-private-room-btn") as HTMLButtonElement | null;
const chatChannelsList = document.getElementById("chat-channels-list") as HTMLElement | null;
const newChannelBtn = document.getElementById("new-channel-btn") as HTMLButtonElement | null;
const chatSearchBtn = document.getElementById("chat-search-btn") as HTMLButtonElement | null;
const chatSafetyBtn = document.getElementById("chat-safety-btn") as HTMLButtonElement | null;
const chatThreadSearchBar = document.getElementById("chat-thread-search-bar") as HTMLElement | null;
const chatThreadSearchInput = document.getElementById("chat-thread-search-input") as HTMLInputElement | null;
const chatThreadSearchClose = document.getElementById("chat-thread-search-close") as HTMLButtonElement | null;
const chatMediaStage = document.getElementById("chat-media-stage") as HTMLElement | null;
const chatMediaStagePreview = document.getElementById("chat-media-stage-preview") as HTMLElement | null;
const chatMediaStageLabel = document.getElementById("chat-media-stage-label") as HTMLElement | null;
const chatMediaStageCancel = document.getElementById("chat-media-stage-cancel") as HTMLButtonElement | null;
const chatFileImage = document.getElementById("chat-file-image") as HTMLInputElement | null;
const chatFileAudio = document.getElementById("chat-file-audio") as HTMLInputElement | null;
const chatFileVideo = document.getElementById("chat-file-video") as HTMLInputElement | null;
const chatFileDoc = document.getElementById("chat-file-doc") as HTMLInputElement | null;
const chatAttachMenu = document.getElementById("chat-attach-menu") as HTMLElement | null;
const chatBtnAttach = document.getElementById("chat-btn-attach") as HTMLButtonElement | null;
const chatAttachRoomLink = document.getElementById("chat-attach-room-link") as HTMLElement | null;
const chatPinBtn = document.getElementById("chat-pin-btn") as HTMLButtonElement | null;
const chatPinIcon = document.getElementById("chat-pin-icon") as HTMLElement | null;
const chatPinLabel = document.getElementById("chat-pin-label") as HTMLElement | null;
const chatWalkieBtn = document.getElementById("chat-btn-walkie") as HTMLButtonElement | null;
const chatWalkieBar = document.getElementById("chat-walkie-bar") as HTMLElement | null;
const chatWalkieText = document.getElementById("chat-walkie-text") as HTMLElement | null;
const chatWalkieResumeBtn = document.getElementById("chat-walkie-resume") as HTMLButtonElement | null;
const chatWalkieOffBtn = document.getElementById("chat-walkie-off") as HTMLButtonElement | null;
const chatPttBar = document.getElementById("chat-ptt-bar") as HTMLElement | null;
const chatPttTimer = document.getElementById("chat-ptt-timer") as HTMLElement | null;
const chatPttMeterBars = Array.from(document.querySelectorAll<HTMLElement>("#chat-ptt-meter span"));
const chatPttHint = document.getElementById("chat-ptt-hint") as HTMLElement | null;
const chatPttCancelBtn = document.getElementById("chat-ptt-cancel") as HTMLButtonElement | null;
const chatPttSendBtn = document.getElementById("chat-ptt-send") as HTMLButtonElement | null;
const chatVnoteBtn = document.getElementById("chat-btn-vnote") as HTMLButtonElement | null;
const chatPttBtn = document.getElementById("chat-btn-ptt") as HTMLButtonElement | null;

let lastClassicRoomId = "";

function getActiveChatConvKey(): string | null {
  if (activeChatPrivateRoom) return `priv:${activeChatPrivateRoom.id}`;
  if (activeChatPeer) return `${activeChatSecret ? "secret" : "dm"}:${activeChatPeer}`;
  return null;
}

function getPinnedSet(): Set<string> {
  const me = currentIdentity?.pubkey;
  if (!me) return new Set();
  try {
    const list = JSON.parse(safeStorage.getItem(`radica_pinned_chats_${me}`) || "[]");
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

function updateChatPinBtnUI() {
  if (!chatPinBtn) return;
  const key = getActiveChatConvKey();
  if (!key) {
    chatPinBtn.style.display = "none";
    return;
  }
  chatPinBtn.style.display = "inline-flex";
  const pinned = getPinnedSet().has(key);
  if (chatPinIcon) chatPinIcon.textContent = pinned ? "📌" : "📍";
  if (chatPinLabel) chatPinLabel.textContent = pinned ? "Pinned" : "Pin";
  chatPinBtn.title = pinned ? "Unpin this conversation" : "Pin this conversation to top";
  chatPinBtn.classList.toggle("btn-active", pinned);
}

chatPinBtn?.addEventListener("click", () => {
  const key = getActiveChatConvKey();
  const me = currentIdentity?.pubkey;
  if (!key || !me) return;
  const pins = getPinnedSet();
  const isPinned = pins.has(key);
  if (isPinned) pins.delete(key);
  else pins.add(key);
  safeStorage.setItem(`radica_pinned_chats_${me}`, JSON.stringify([...pins]));
  safeStorage.flush();
  void durable.flush();
  updateChatPinBtnUI();
  void renderChatSidebar();
  void messengerChat.refreshInbox();
  showToast(isPinned ? "Conversation unpinned" : "Conversation pinned to top 📌", "info");
});

// Share Post & Freenet Info Modal Elements
const sharePostModal = document.getElementById("share-post-modal") as HTMLElement | null;
const sharePostCloseBtn = document.getElementById("share-post-close-btn") as HTMLButtonElement | null;
const sharePostDoneBtn = document.getElementById("share-post-done-btn") as HTMLButtonElement | null;
const sharePostSnippet = document.getElementById("share-post-snippet") as HTMLElement | null;
const sharePostLinkInput = document.getElementById("share-post-link-input") as HTMLInputElement | null;
const sharePostCopyBtn = document.getElementById("share-post-copy-btn") as HTMLButtonElement | null;
const sharePostAuthor = document.getElementById("share-post-author") as HTMLElement | null;
const sharePostCopyAuthor = document.getElementById("share-post-copy-author") as HTMLButtonElement | null;
const sharePostFeedId = document.getElementById("share-post-feed-id") as HTMLElement | null;
const sharePostFreenetUri = document.getElementById("share-post-freenet-uri") as HTMLElement | null;
const sharePostCopyFreenetUri = document.getElementById("share-post-copy-freenet-uri") as HTMLButtonElement | null;
const sharePostMediaRow = document.getElementById("share-post-media-row") as HTMLElement | null;
const sharePostMediaUri = document.getElementById("share-post-media-uri") as HTMLElement | null;
const sharePostCopyMedia = document.getElementById("share-post-copy-media") as HTMLButtonElement | null;
const sharePostNativeBtn = document.getElementById("share-post-native-btn") as HTMLButtonElement | null;

// Create Private Room Modal Elements
const createPrivateRoomModal = document.getElementById("create-private-room-modal") as HTMLElement | null;
const createPrivroomCloseBtn = document.getElementById("create-privroom-close-btn") as HTMLButtonElement | null;
const createPrivroomCancelBtn = document.getElementById("create-privroom-cancel-btn") as HTMLButtonElement | null;
const createPrivroomSubmitBtn = document.getElementById("create-privroom-submit-btn") as HTMLButtonElement | null;
const privroomNameInput = document.getElementById("privroom-name-input") as HTMLInputElement | null;
const privroomNameLabel = document.getElementById("privroom-name-label") as HTMLElement | null;
const privroomTypeGroup = document.getElementById("privroom-type-group") as HTMLInputElement | null;
const privroomTypeChannel = document.getElementById("privroom-type-channel") as HTMLInputElement | null;
const privroomTypeGroupLabel = document.getElementById("privroom-type-group-label") as HTMLElement | null;
const privroomTypeChannelLabel = document.getElementById("privroom-type-channel-label") as HTMLElement | null;
const privroomChannelOptions = document.getElementById("privroom-channel-options") as HTMLElement | null;
const privroomLinkDiscussionCheck = document.getElementById("privroom-link-discussion-check") as HTMLInputElement | null;
const privroomMembersInput = document.getElementById("privroom-members-input") as HTMLTextAreaElement | null;
const privroomQuickPick = document.getElementById("privroom-quick-pick") as HTMLElement | null;
const privroomAvatarPreview = document.getElementById("privroom-avatar-preview") as HTMLElement | null;
const privroomAvatarInput = document.getElementById("privroom-avatar-input") as HTMLInputElement | null;
const privroomAvatarRemoveBtn = document.getElementById("privroom-avatar-remove-btn") as HTMLButtonElement | null;
let privroomAvatarData: string | null = null;

// Invite Private Room Modal Elements
const invitePrivroomModal = document.getElementById("invite-privroom-modal") as HTMLElement | null;
const invitePrivroomCloseBtn = document.getElementById("invite-privroom-close-btn") as HTMLButtonElement | null;
const invitePrivroomCancelBtn = document.getElementById("invite-privroom-cancel-btn") as HTMLButtonElement | null;
const invitePrivroomSubmitBtn = document.getElementById("invite-privroom-submit-btn") as HTMLButtonElement | null;
const invitePrivroomKeyInput = document.getElementById("invite-privroom-key-input") as HTMLInputElement | null;
const invitePrivroomLinkInput = document.getElementById("invite-privroom-link-input") as HTMLInputElement | null;
const copyPrivroomLinkBtn = document.getElementById("copy-privroom-link-btn") as HTMLButtonElement | null;
const sharePrivroomLinkBtn = document.getElementById("share-privroom-link-btn") as HTMLButtonElement | null;
const copyLinkFeedback = document.getElementById("copy-link-feedback") as HTMLElement | null;

// Join Private Room Modal Elements
const joinPrivateRoomBtn = document.getElementById("join-private-room-btn") as HTMLButtonElement | null;
const joinPrivroomModal = document.getElementById("join-privroom-modal") as HTMLElement | null;
const joinPrivroomCloseBtn = document.getElementById("join-privroom-close-btn") as HTMLButtonElement | null;
const joinPrivroomCancelBtn = document.getElementById("join-privroom-cancel-btn") as HTMLButtonElement | null;
const joinPrivroomSubmitBtn = document.getElementById("join-privroom-submit-btn") as HTMLButtonElement | null;
const joinPrivroomInput = document.getElementById("join-privroom-input") as HTMLTextAreaElement | null;

installModalDismiss(); // Escape or a click outside closes the top popup
initShortcuts(); // Keyboard shortcuts across feed, posts, audio, and navigation

// "@" in the post box, comment box, or chat composer lists people I know of: those I follow first
attachMentionPicker("#post-caption, .comment-input, .comment-edit-input, #chat-message-input, #rm-composer-input", (q) => {
  const me = currentIdentity?.pubkey;
  const query = q.toLowerCase();
  return Object.entries(freenet.knownPeers)
    .filter(([pk, p]) => pk !== me && p.display_name && !p.display_name.startsWith("Persona @") && p.display_name.toLowerCase().includes(query))
    .sort(([a], [b]) => Number(followingKeys.includes(b)) - Number(followingKeys.includes(a)))
    .map(([pubkey, p]) => ({ pubkey, name: p.display_name }));
});

// Notifications / Updates Modal Elements
const updatesModal = document.getElementById("updates-modal") as HTMLElement;
const updatesNewsTabBtn = document.getElementById("updates-tab-news-btn") as HTMLButtonElement | null;
const updatesEcoTabBtn = document.getElementById("updates-tab-eco-btn") as HTMLButtonElement | null;
const updatesNewsTabContent = document.getElementById("updates-news-tab-content") as HTMLElement | null;
const updatesEcoTabContent = document.getElementById("updates-eco-tab-content") as HTMLElement | null;
const updatesTeaserOpenEcoBtn = document.getElementById("updates-teaser-open-eco-btn") as HTMLButtonElement | null;
const updatesLoadMoreBtn = document.getElementById("updates-load-more-btn") as HTMLButtonElement | null;

const RECENT_UPDATES_LIMIT = 7;
let showingAllUpdates = false;

function renderUpdatesList(all: boolean) {
  const listEl = document.getElementById("updates-list");
  if (!listEl) return;
  const list = all ? UPDATES : UPDATES.slice(0, RECENT_UPDATES_LIMIT);
  listEl.innerHTML = list.map(
    (u) => `<div><strong>${escapeHtml(u.date)}</strong><div>${escapeHtml(u.text)}</div></div>`
  ).join("");
  if (updatesLoadMoreBtn) {
    if (all || UPDATES.length <= RECENT_UPDATES_LIMIT) {
      updatesLoadMoreBtn.style.display = "none";
    } else {
      updatesLoadMoreBtn.style.display = "";
      updatesLoadMoreBtn.textContent = `Show older updates (${UPDATES.length - RECENT_UPDATES_LIMIT} more)`;
    }
  }
}

function setUpdatesTab(tab: "news" | "eco") {
  if (updatesNewsTabBtn) updatesNewsTabBtn.classList.toggle("active", tab === "news");
  if (updatesEcoTabBtn) updatesEcoTabBtn.classList.toggle("active", tab === "eco");
  if (updatesNewsTabContent) updatesNewsTabContent.style.display = tab === "news" ? "" : "none";
  if (updatesEcoTabContent) updatesEcoTabContent.style.display = tab === "eco" ? "" : "none";
}

updatesNewsTabBtn?.addEventListener("click", () => setUpdatesTab("news"));
updatesEcoTabBtn?.addEventListener("click", () => setUpdatesTab("eco"));
updatesTeaserOpenEcoBtn?.addEventListener("click", () => setUpdatesTab("eco"));
updatesLoadMoreBtn?.addEventListener("click", () => {
  showingAllUpdates = true;
  renderUpdatesList(true);
});

document.getElementById("updates-open-btn")!.addEventListener("click", () => {
  showingAllUpdates = false;
  renderUpdatesList(false);
  setUpdatesTab("news");
  const ecoCard = document.getElementById("updates-ecosystem-card");
  if (ecoCard) {
    ecoCard.innerHTML = ecosystemCard(nodeOrigin());
    document.getElementById("eco-open-identity-support-btn")?.addEventListener("click", () => {
      updatesModal.style.display = "none";
      openIdentityBtn?.click();
      const supSec = document.getElementById("supporter-section");
      supSec?.scrollIntoView({ behavior: "smooth" });
    });
  }
  updatesModal.style.display = "flex";
});
document.getElementById("updates-close-btn")!.addEventListener("click", () => (updatesModal.style.display = "none"));

// Apps Launcher (#apps-modal): launch ecosystem dApps, pin favorites, or save custom Freenet site keys
const appsSearchInput = document.getElementById("apps-search-input") as HTMLInputElement | null;
const appsGridEl = document.getElementById("apps-grid") as HTMLElement | null;
const appsAddToggleBtn = document.getElementById("apps-add-toggle-btn") as HTMLButtonElement | null;
const appsAddForm = document.getElementById("apps-add-form") as HTMLFormElement | null;
const appsAddNameInput = document.getElementById("apps-add-name") as HTMLInputElement | null;
const appsAddKeyInput = document.getElementById("apps-add-key") as HTMLInputElement | null;
const appsAddWhatInput = document.getElementById("apps-add-what") as HTMLInputElement | null;
let appsFilter: AppFilter = "all";

const appsPinnedKey = () => `radica_apps_pinned_${currentIdentity?.pubkey || "anon"}`;
const appsCustomKey = () => `radica_apps_custom_${currentIdentity?.pubkey || "anon"}`;

function loadPinnedApps(): Set<string> {
  try {
    return new Set(JSON.parse(safeStorage.getItem(appsPinnedKey()) || "[]"));
  } catch {
    return new Set();
  }
}

function loadCustomApps(): CustomAppRecord[] {
  try {
    const raw = JSON.parse(safeStorage.getItem(appsCustomKey()) || "[]");
    return Array.isArray(raw) ? raw.filter((r) => r && typeof r.name === "string" && typeof r.key === "string") : [];
  } catch {
    return [];
  }
}

function renderAppsLauncher(): void {
  if (!appsGridEl) return;
  const origin = nodeOrigin();
  const pinned = loadPinnedApps();
  const customApps = loadCustomApps().map(customRecordToApp);
  const allApps = [...LAUNCHER_APPS, ...customApps];
  const visible = filterLauncherApps(allApps, {
    query: appsSearchInput?.value || "",
    filter: appsFilter,
    pinned,
  });

  if (!visible.length) {
    appsGridEl.innerHTML = `<div class="apps-empty">No apps match this filter.</div>`;
    return;
  }

  appsGridEl.innerHTML = visible
    .map((app) => {
      const id = appId(app);
      const isPinned = pinned.has(id);
      const url = hrefOf(app, origin);
      const kindBadge = app.custom
        ? "Custom site"
        : app.builtInBtn
          ? "Built-in"
          : app.key
            ? "On Node"
            : "Desktop / Repo";
      const primaryAction = app.builtInBtn
        ? `<button type="button" class="btn-primary btn-xs" data-app-builtin="${escapeHtml(app.builtInBtn)}">Open</button>`
        : `<a class="btn-primary btn-xs" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${app.key ? "Launch ↗" : "Repo ↗"}</a>`;
      const secondaryExternal = app.builtInBtn && app.key
        ? `<a class="btn-secondary btn-xs" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">External App ↗</a>`
        : "";
      const copyBtn = !app.builtInBtn || app.key
        ? `<button type="button" class="btn-secondary btn-xs" data-app-copy="${escapeHtml(url)}" title="Copy URL">Copy</button>`
        : "";
      const removeBtn = app.custom
        ? `<button type="button" class="btn-secondary btn-xs" data-app-remove="${escapeHtml(id)}" title="Remove custom site">✕</button>`
        : "";
      const iconHtml = renderIcon((app.icon || "globe") as IconName, { className: "icon-md" });
      return `
        <div class="app-tile${isPinned ? " is-pinned" : ""}">
          <div class="app-tile-head">
            <div class="app-tile-brand">
              <span class="app-tile-icon">${iconHtml}</span>
              <div class="app-tile-title-wrap">
                <div class="app-tile-name" title="${escapeHtml(app.name)}">${escapeHtml(app.launcherLabel || app.name)}</div>
                <div class="app-tile-meta">
                  <span class="app-tile-badge">${kindBadge}</span>
                  ${app.launcherLabel ? `<span class="app-tile-badge">${escapeHtml(app.name)}</span>` : ""}
                  ${app.author ? `<span>${escapeHtml(app.author)}</span>` : ""}
                </div>
              </div>
            </div>
            <button type="button" class="app-tile-pin-btn${isPinned ? " active" : ""}" data-app-pin="${escapeHtml(id)}" title="${isPinned ? "Unpin" : "Pin to top"}" aria-label="${isPinned ? "Unpin" : "Pin"}">${isPinned ? "★" : "☆"}</button>
          </div>
          <p class="app-tile-desc">${escapeHtml(app.what)}</p>
          <div class="app-tile-actions">
            ${primaryAction}
            ${secondaryExternal}
            ${copyBtn}
            ${removeBtn}
          </div>
        </div>
      `;
    })
    .join("");
}

openAppsBtn?.addEventListener("click", () => {
  closeRailPages(appsModal);
  renderAppsLauncher();
  appsModal.style.display = "flex";
});
document.getElementById("apps-close-btn")?.addEventListener("click", () => (appsModal.style.display = "none"));
appsSearchInput?.addEventListener("input", renderAppsLauncher);
document.querySelectorAll<HTMLButtonElement>("[data-apps-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    appsFilter = (btn.dataset.appsFilter as AppFilter) || "all";
    document.querySelectorAll<HTMLButtonElement>("[data-apps-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    renderAppsLauncher();
  });
});
appsAddToggleBtn?.addEventListener("click", () => {
  if (!appsAddForm) return;
  const show = appsAddForm.style.display === "none";
  appsAddForm.style.display = show ? "flex" : "none";
  if (show) appsAddNameInput?.focus();
});
document.getElementById("apps-add-cancel-btn")?.addEventListener("click", () => {
  if (appsAddForm) appsAddForm.style.display = "none";
});
appsAddForm?.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = (appsAddNameInput?.value || "").trim();
  const key = normalizeSiteKey(appsAddKeyInput?.value || "");
  const what = (appsAddWhatInput?.value || "").trim();
  if (!name) return showToast("Enter an app name.", "error");
  if (!key) return showToast("Enter a valid Freenet contract key or /v1/contract/web/<key> URL.", "error");
  const existing = loadCustomApps();
  if (existing.some((r) => r.key === key) || ECOSYSTEM.some((a) => a.key === key)) {
    return showToast("This Freenet site is already in the launcher.", "error");
  }
  existing.push({ id: key, name, what, key });
  safeStorage.setItem(appsCustomKey(), JSON.stringify(existing));
  appsAddForm.reset();
  appsAddForm.style.display = "none";
  renderAppsLauncher();
  showToast(`Added ${name} to Apps.`, "info");
});
appsGridEl?.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const builtinBtn = target.closest<HTMLElement>("[data-app-builtin]");
  if (builtinBtn) {
    const id = builtinBtn.dataset.appBuiltin!;
    appsModal.style.display = "none";
    document.getElementById(id)?.click();
    return;
  }
  const pinBtn = target.closest<HTMLElement>("[data-app-pin]");
  if (pinBtn) {
    const id = pinBtn.dataset.appPin!;
    const pinned = loadPinnedApps();
    if (pinned.has(id)) pinned.delete(id);
    else pinned.add(id);
    safeStorage.setItem(appsPinnedKey(), JSON.stringify([...pinned]));
    renderAppsLauncher();
    return;
  }
  const copyBtn = target.closest<HTMLElement>("[data-app-copy]");
  if (copyBtn) {
    const url = copyBtn.dataset.appCopy || "";
    void navigator.clipboard?.writeText(url).then(() => showToast("Copied app URL.", "info"));
    return;
  }
  const removeBtn = target.closest<HTMLElement>("[data-app-remove]");
  if (removeBtn) {
    const id = removeBtn.dataset.appRemove!;
    const next = loadCustomApps().filter((r) => r.key !== id);
    safeStorage.setItem(appsCustomKey(), JSON.stringify(next));
    const pinned = loadPinnedApps();
    if (pinned.delete(id)) safeStorage.setItem(appsPinnedKey(), JSON.stringify([...pinned]));
    renderAppsLauncher();
    showToast("Removed custom site.", "info");
  }
});
// Translate what I write, before publishing: the post composer here, comments and chat in their own markup
initDraftTranslate(showToast);
document.getElementById("poll-toggle-btn")?.insertAdjacentHTML("beforebegin", draftTranslateHtml("post-caption"));

// Phones: the secondary places open from More in the bottom bar; picking one, or tapping elsewhere, closes it
const rail = document.querySelector<HTMLElement>(".rail");
const railMoreBtn = document.getElementById("rail-more-btn");
const setRailMore = (on: boolean) => {
  const wasOpen = rail?.classList.contains("more-open");
  rail?.classList.toggle("more-open", on);
  railMoreBtn?.setAttribute("aria-expanded", String(on));
  if (!on && wasOpen) flushDeferredTimelineRender();
};
railMoreBtn?.addEventListener("click", () => setRailMore(!rail?.classList.contains("more-open")));
document.getElementById("rail-more-group")?.addEventListener("click", (e) => (e.target as HTMLElement).closest(".rail-btn") && setRailMore(false));
document.addEventListener("pointerdown", (e) => !(e.target as HTMLElement).closest(".rail") && setRailMore(false));
document.addEventListener("keydown", (e) => e.key === "Escape" && setRailMore(false));

// Which 3 of the rail's content pages always show (the rest live behind More): user-chosen, not fixed to Chat/Mail/Activity.
const DASHBOARD_SLOT_CANDIDATES = [
  { id: "open-chat-btn", label: "Chat" },
  { id: "open-mail-btn", label: "Mail" },
  { id: "open-notifs-btn", label: "Activity" },
  { id: "open-media-btn", label: "Moments" },
  { id: "open-tree-btn", label: "Tree" },
  { id: "open-communities-btn", label: "Communities" },
  { id: "open-articles-btn", label: "Articles" },
  { id: "open-music-btn", label: "Music" },
  { id: "greenhouse-open-btn", label: "Greenhouse" },
  { id: "open-apps-btn", label: "Apps" },
] as const;
const DASHBOARD_SLOTS_DEFAULT: string[] = ["open-chat-btn", "open-mail-btn", "open-notifs-btn"];
const dashboardSlotsKey = () => `radica_dashboard_slots_${currentIdentity?.pubkey || "anon"}`;

function loadDashboardSlots(): string[] {
  try {
    const raw = JSON.parse(safeStorage.getItem(dashboardSlotsKey()) || "null");
    if (Array.isArray(raw) && raw.length === 3 && raw.every((id) => DASHBOARD_SLOT_CANDIDATES.some((c) => c.id === id))) return raw;
  } catch {}
  return [...DASHBOARD_SLOTS_DEFAULT];
}

/** Moves the existing rail buttons (icons, badges and click handlers are untouched) so only `ids` sit in the
 *  always-visible slots; every other candidate goes back behind More, in its original relative order. */
function applyDashboardSlots(ids: string[]) {
  const primarySep = rail?.querySelector<HTMLElement>(":scope > .rail-sep:not(.rail-sep-desktop)");
  const overflowSep = document.querySelector<HTMLElement>(".rail-sep-desktop");
  const moreGroup = document.getElementById("rail-more-group");
  if (!rail || !primarySep || !overflowSep || !moreGroup) return;
  for (const c of DASHBOARD_SLOT_CANDIDATES) {
    const btn = document.getElementById(c.id);
    if (btn) moreGroup.insertBefore(btn, overflowSep);
  }
  for (const id of ids) {
    const btn = document.getElementById(id);
    if (btn) rail.insertBefore(btn, primarySep);
  }
}

function paintDashboardSlotSelects(ids: string[]) {
  for (let i = 0; i < 3; i++) {
    const sel = document.getElementById(`dashboard-slot-${i}`) as HTMLSelectElement | null;
    if (!sel) continue;
    sel.innerHTML = DASHBOARD_SLOT_CANDIDATES.map((c) => `<option value="${c.id}"${c.id === ids[i] ? " selected" : ""}>${c.label}</option>`).join("");
  }
}

function setDashboardSlots(ids: string[]) {
  safeStorage.setItem(dashboardSlotsKey(), JSON.stringify(ids));
  applyDashboardSlots(ids);
  paintDashboardSlotSelects(ids);
}

for (let i = 0; i < 3; i++) {
  document.getElementById(`dashboard-slot-${i}`)?.addEventListener("change", () => {
    const ids = loadDashboardSlots();
    for (let j = 0; j < 3; j++) ids[j] = (document.getElementById(`dashboard-slot-${j}`) as HTMLSelectElement).value;
    setDashboardSlots(ids);
  });
}
paintDashboardSlotSelects(loadDashboardSlots());
applyDashboardSlots(loadDashboardSlots());

// Full screen on phones (an installed desktop app already has no address bar). Hidden where the gateway's frame forbids it.
const isMobileTextEntry = (el: Element | null): el is HTMLElement =>
  !!el &&
  el.matches(
    'textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="color"])'
  );

let pickingFileUntil = 0;
export const isPickingFile = () => Date.now() < pickingFileUntil;
export const markPickingFile = (ms = 45000) => {
  pickingFileUntil = Date.now() + ms;
};
export const clearPickingFile = (delayMs = 1200) => {
  pickingFileUntil = Date.now() + delayMs;
};

document.addEventListener(
  "click",
  (e) => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    if (
      t.matches('input[type="file"]') ||
      t.closest('input[type="file"], #media-gallery-btn, #media-camera-btn, [data-attach="image"], [data-attach="audio"], [data-attach="file"]') ||
      !!t.closest("label")?.querySelector('input[type="file"]')
    ) {
      markPickingFile(45000);
    }
  },
  true
);
document.addEventListener(
  "change",
  (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.matches('input[type="file"]')) {
      clearPickingFile(1500);
    }
  },
  true
);
document.addEventListener(
  "cancel",
  (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.matches('input[type="file"]')) {
      clearPickingFile(1200);
    }
  },
  true
);
window.addEventListener("focus", () => {
  if (isPickingFile()) {
    setTimeout(() => {
      pickingFileUntil = 0;
    }, 1500);
  }
});

let handleFullscreenBackExit: (() => void) | null = null;
const fullscreenBtn = document.getElementById("fullscreen-btn") as HTMLButtonElement | null;
if (fullscreenBtn && document.fullscreenEnabled && matchMedia("(pointer: coarse) and (max-width: 768px)").matches) {
  fullscreenBtn.style.display = "";
  const label = fullscreenBtn.querySelector("span")!;
  // full screen stays on until I press Exit full: Android's Back gesture only ends it, so that gesture becomes Radica's
  // own Back step, and the next tap brings full screen back (the browser allows it only from a tap)
  let wantFull = false;
  const enter = () => document.documentElement.requestFullscreen({ navigationUI: "hide" });
  document.addEventListener("fullscreenchange", () => {
    label.textContent = document.fullscreenElement ? "Exit full" : "Full screen";
    if (!document.fullscreenElement && wantFull && !document.hidden) {
      if (isPickingFile()) {
        const restoreFs = () => {
          window.removeEventListener("focus", restoreFs);
          if (wantFull && !document.fullscreenElement) {
            enter().catch(() => {});
          }
        };
        window.addEventListener("focus", restoreFs, { once: true });
        return;
      }
      handleFullscreenBackExit?.();
    }
  });
  const tryRestoreFullscreen = (e: Event) => {
    if (!wantFull || document.fullscreenElement || document.hidden) return;
    const t = e.target as HTMLElement | null;
    if (!t || t === fullscreenBtn || fullscreenBtn.contains(t)) return;
    if (isMobileTextEntry(t.closest("input, textarea, [contenteditable]")) || isMobileTextEntry(document.activeElement)) return;
    if (t.closest(".rm-composer-outer, #chat-send-form, .comment-form")) return;
    enter().catch(() => {});
  };
  document.addEventListener("click", tryRestoreFullscreen);
  fullscreenBtn.addEventListener("click", () => {
    wantFull = !document.fullscreenElement;
    (wantFull ? enter() : document.exitFullscreen()).catch((e) => {
      wantFull = false;
      showToast(`Full screen is not available here: ${e.message || e}`, "warning");
    });
  });
}

const greenhouseModal = document.getElementById("greenhouse-modal") as HTMLElement;
document.getElementById("greenhouse-open-btn")!.addEventListener("click", () => {
  greenhouseModal.style.display = "flex";
  void openGreenhouse();
});
document.getElementById("greenhouse-close-btn")!.addEventListener("click", () => (greenhouseModal.style.display = "none"));
document.getElementById("greenhouse-list")?.addEventListener("click", (e) => {
  const pk = (e.target as HTMLElement).closest<HTMLElement>(".author-clickable")?.dataset.author;
  if (pk) openUserProfile(pk);
});
const guideModal = document.getElementById("guide-modal") as HTMLElement;
document.getElementById("guide-open-btn")!.addEventListener("click", () => (guideModal.style.display = "flex"));
document.getElementById("guide-close-btn")!.addEventListener("click", () => (guideModal.style.display = "none"));

const mediaModal = document.getElementById("media-modal") as HTMLElement;
let currentMomentsFilter: "all" | "photos" | "videos" | "reels" | "following" = "all";
function exitReelsToMoments(rerender = false) {
  reelsPlayer.hide();
  currentMomentsFilter = "all";
  document.querySelectorAll<HTMLButtonElement>("#moments-toolbar .moments-filter-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.mfilter === "all")
  );
  if (rerender) renderMediaGrid();
  syncBackBridge();
}
document.getElementById("moments-toolbar")?.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".moments-filter-btn");
  if (!btn) return;
  const f = (btn.dataset.mfilter as typeof currentMomentsFilter) || "all";
  if (f === currentMomentsFilter) return;
  const prev = currentMomentsFilter;
  currentMomentsFilter = f;
  document.querySelectorAll("#moments-toolbar .moments-filter-btn").forEach((b) =>
    b.classList.toggle("active", b === btn)
  );
  if (f === "reels") {
    if (history.state?.radica !== "reels") pushBackStep("reels");
  } else if (prev === "reels" && history.state?.radica === "reels") {
    try {
      history.replaceState({ radica: "page" }, "");
    } catch {}
  }
  renderMediaGrid();
  syncBackBridge();
});
document.getElementById("open-media-btn")!.addEventListener("click", () => {
  mediaModal.style.display = "flex";
  showQuickPost();
  renderMediaGrid();
  syncBackBridge();
});
document.getElementById("media-close-btn")!.addEventListener("click", () => {
  exitReelsToMoments(false);
  mediaModal.style.display = "none";
  syncBackBridge();
});

// --- Moments quick post bar ---
const mediaQuickPost = document.getElementById("media-quick-post") as HTMLElement;
const mediaFileInput = document.getElementById("media-file-input") as HTMLInputElement;
const mediaCameraInput = document.getElementById("media-camera-input") as HTMLInputElement | null;
const mediaCameraBtn = document.getElementById("media-camera-btn") as HTMLButtonElement;
const mediaGalleryBtn = document.getElementById("media-gallery-btn") as HTMLButtonElement;
const mediaCaptionInput = document.getElementById("media-caption-input") as HTMLInputElement;
const mediaCaptionCount = document.getElementById("media-caption-count") as HTMLElement;
const mediaPublishBtn = document.getElementById("media-publish-btn") as HTMLButtonElement;
const mediaPreviewArea = document.getElementById("media-preview-area") as HTMLElement;
const mediaPreviewImg = document.getElementById("media-preview-img") as HTMLImageElement;
const mediaPreviewBadge = document.getElementById("media-preview-badge") as HTMLElement | null;
const mediaRemovePreview = document.getElementById("media-remove-preview") as HTMLButtonElement;
const mediaUploadProgress = document.getElementById("media-upload-progress") as HTMLElement;

let mediaStagedFile: File | null = null;
let mediaStagedBlobUrl: string | null = null;
let mediaStagedCompressedDataUrl: string | null = null;
let mediaStagedVideo: Uint8Array | null = null;
let mediaStagedVideoPoster: Blob | null = null;
let mediaQuickScanning = false;
let mediaQuickUnverified = false;
let mediaQuickStageSeq = 0;

function clearQuickStagedMedia() {
  mediaQuickStageSeq++;
  mediaStagedFile = null;
  mediaStagedCompressedDataUrl = null;
  mediaStagedVideo = null;
  mediaStagedVideoPoster = null;
  mediaQuickScanning = false;
  mediaQuickUnverified = false;
  if (mediaStagedBlobUrl) {
    URL.revokeObjectURL(mediaStagedBlobUrl);
    mediaStagedBlobUrl = null;
  }
  mediaPreviewArea.style.display = "none";
  if (mediaPreviewBadge) mediaPreviewBadge.style.display = "none";
  mediaPreviewImg.src = "";
  mediaUploadProgress.style.display = "none";
  mediaUploadProgress.textContent = "";
  currentMediaNsfw = false;
  currentMediaNsfwScore = 0;
}

function showQuickPost() {
  mediaQuickPost.style.display = "block";
}
function hideQuickPost() {
  mediaQuickPost.style.display = "none";
  clearQuickStagedMedia();
  mediaCaptionInput.value = "";
  mediaCaptionCount.textContent = "";
  mediaPublishBtn.disabled = true;
}

function updatePublishState() {
  const hasCaption = mediaCaptionInput.value.trim().length > 0;
  const hasReadyMedia = mediaStagedCompressedDataUrl !== null || mediaStagedVideo !== null;
  mediaPublishBtn.disabled = !(hasCaption && hasReadyMedia && !mediaQuickScanning && !mediaQuickUnverified && !currentMediaNsfw);
  mediaCaptionCount.textContent = `${mediaCaptionInput.value.length}/400`;
}

function isMobileCameraPreferred(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const uaMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || "");
  return coarse || uaMobile;
}

function triggerNativeCameraCapture(): boolean {
  if (mediaCameraInput) {
    mediaCameraInput.value = "";
    mediaCameraInput.click();
    return true;
  }
  return false;
}

mediaCameraInput?.addEventListener("change", () => {
  const f = mediaCameraInput.files?.[0];
  mediaCameraInput.value = "";
  if (f) void stageMediaFile(f);
});

mediaCameraBtn.addEventListener("click", async () => {
  // On mobile devices or insecure/sandboxed origins (e.g. LAN HTTP or gateway iframe),
  // navigator.mediaDevices.getUserMedia fails with "Invalid security origin"; use native capture input.
  if (isMobileCameraPreferred() || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    if (triggerNativeCameraCapture()) return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    const video = document.createElement("video");
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        video.addEventListener("loadeddata", done, { once: true });
        setTimeout(done, 400);
      });
    }
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(video, 0, 0, width, height);
    stream.getTracks().forEach((t) => t.stop());
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], "camera.jpg", { type: "image/jpeg" });
        void stageMediaFile(file);
      },
      "image/jpeg",
      0.85,
    );
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    const name = (err as { name?: string })?.name || "";
    if (
      name === "SecurityError" ||
      name === "NotAllowedError" ||
      name === "NotFoundError" ||
      msg.includes("Invalid security origin") ||
      msg.includes("secure")
    ) {
      if (triggerNativeCameraCapture()) return;
    }
    showToast("Impossible to access camera: " + msg, "error");
  }
});

mediaGalleryBtn.addEventListener("click", () => {
  mediaFileInput.value = "";
  mediaFileInput.click();
});

mediaFileInput.addEventListener("change", () => {
  const f = mediaFileInput.files?.[0];
  mediaFileInput.value = "";
  if (f) void stageMediaFile(f);
});

async function stageMediaFile(file: File) {
  const kind = classifyMomentFile(file);
  if (!kind) {
    showToast("Please choose a photo or video.", "warning");
    return;
  }

  clearQuickStagedMedia();
  const token = mediaQuickStageSeq;
  mediaStagedFile = file;
  mediaQuickScanning = true;
  updatePublishState();

  try {
    if (kind === "video") {
      mediaUploadProgress.style.display = "block";
      mediaUploadProgress.textContent = "Scanning video frames…";
      const { worst, poster, bytes, audioDropped } = await prepareVideo(file, analyzeImageFile, NSFW_BLOCK, (stage, p) => {
        if (token !== mediaQuickStageSeq) return;
        mediaUploadProgress.style.display = "block";
        mediaUploadProgress.textContent =
          stage === "scan" ? `Scanning video frames… ${Math.round(p * 100)}%` : `Encoding video… ${Math.round(p * 100)}%`;
      });
      if (token !== mediaQuickStageSeq) return;
      if (poster) {
        mediaStagedBlobUrl = URL.createObjectURL(poster);
        mediaPreviewImg.src = mediaStagedBlobUrl;
        mediaPreviewArea.style.display = "block";
      }
      if (mediaPreviewBadge) mediaPreviewBadge.style.display = "inline-flex";
      if (worst.unverified) {
        mediaQuickUnverified = true;
        showToast("The on-device scanner is unavailable, so this video cannot be verified.", "warning");
      } else if (worst.score >= NSFW_BLOCK) {
        currentMediaNsfw = true;
        showToast("Media blocked: explicit content (" + Math.round(worst.score * 100) + "% confidence).", "error");
      } else {
        mediaStagedVideo = bytes ?? null;
        mediaStagedVideoPoster = poster;
        currentMediaNsfwScore = worst.score;
        if (audioDropped) showToast("This browser could not encode the sound: the video will be posted without audio.", "warning");
      }
    } else {
      mediaUploadProgress.style.display = "block";
      mediaUploadProgress.textContent = "Optimizing & scanning photo…";
      const compressed = await compressPostImageFile(file);
      if (token !== mediaQuickStageSeq) return;
      mediaStagedCompressedDataUrl = compressed;
      mediaPreviewImg.src = compressed;
      if (mediaPreviewBadge) mediaPreviewBadge.style.display = "none";
      mediaPreviewArea.style.display = "block";

      const res = await analyzeImageFile(file);
      if (token !== mediaQuickStageSeq) return;
      if (res.unverified) {
        mediaQuickUnverified = true;
        showToast("The on-device scanner is unavailable, so this image cannot be verified.", "warning");
      } else if (res.score >= NSFW_BLOCK) {
        currentMediaNsfw = true;
        showToast("Media blocked: explicit content (" + Math.round(res.score * 100) + "% confidence).", "error");
      } else {
        currentMediaNsfwScore = res.score;
      }
    }
  } catch (err: any) {
    if (token !== mediaQuickStageSeq) return;
    clearQuickStagedMedia();
    showToast(err?.message || String(err), "error");
  } finally {
    if (token === mediaQuickStageSeq) {
      mediaQuickScanning = false;
      mediaUploadProgress.style.display = "none";
      mediaUploadProgress.textContent = "";
      updatePublishState();
    }
  }
}

mediaRemovePreview.addEventListener("click", () => {
  clearQuickStagedMedia();
  updatePublishState();
});

mediaCaptionInput.addEventListener("input", updatePublishState);

mediaPublishBtn.addEventListener("click", async () => {
  if (!currentIdentity || (!mediaStagedCompressedDataUrl && !mediaStagedVideo)) return;
  const ownWords = mediaCaptionInput.value.trim();
  if (!ownWords) return;

  // Moderation: same checks as the main composer (fail closed on unverified or blocked media)
  if (mediaQuickScanning) {
    showToast("Moderation scan in progress…", "info");
    return;
  }
  if (mediaQuickUnverified) {
    showToast("The on-device scanner is unavailable, so this media cannot be verified.", "warning");
    return;
  }
  if (currentMediaNsfw || currentMediaNsfwScore >= NSFW_BLOCK) {
    showToast("Publishing Prohibited: Media contains explicit or adult content.", "error");
    return;
  }
  if (!(await okToPublish(ownWords))) return;

  // Anti-flood cooldown
  const isTrustedAuthor = amVouched();
  const requiredCooldownMs = isTrustedAuthor ? POST_COOLDOWN_MS : 15000;
  const now = Date.now();
  if (lastPostTime > 0 && now - lastPostTime < requiredCooldownMs) {
    const waitSec = Math.ceil((requiredCooldownMs - (now - lastPostTime)) / 1000);
    showToast("Please wait " + waitSec + "s before publishing another post.", "warning");
    return;
  }
  recentPostTimestamps = recentPostTimestamps.filter((t) => now - t < 60000);
  if (recentPostTimestamps.length >= MAX_POSTS_PER_MINUTE) {
    showToast("Rate Limit Exceeded: Maximum 10 posts per minute.", "warning");
    return;
  }
  const normalizedCaption = ownWords.toLowerCase().replace(/\s+/g, " ");
  if (recentPostContents.includes(normalizedCaption)) {
    showToast("Duplicate Post Detected: You recently published this exact message.", "warning");
    return;
  }

  mediaPublishBtn.disabled = true;
  mediaUploadProgress.style.display = "block";
  mediaUploadProgress.textContent = "Publishing on Freenet…";
  try {
    let mediaUri: string;
    if (mediaStagedVideo) {
      mediaUri = await publishVideo(
        mediaStagedVideo,
        (b) => freenet.putMedia(b),
        (done, total) => {
          mediaUploadProgress.textContent = `Uploading video ${done}/${total}…`;
        },
        mediaStagedVideoPoster,
      );
    } else {
      const bytes = dataUrlBytes(mediaStagedCompressedDataUrl!) ?? new Uint8Array(await mediaStagedFile!.arrayBuffer());
      const hash = await freenet.putMedia(bytes);
      keepMedia(hash, bytes);
      mediaUri = MEDIA_PREFIX + hash;
    }

    // Proof-of-Work for newcomers
    let powProof: PoWProof | undefined;
    if (!vouchedForAll) {
      powProof = await solvePoW(currentIdentity.pubkey, now, POST_POW_BITS, "post");
    }

    const finalCaption = withMentionKeys(mediaCaptionInput, ownWords);
    const isNsfw = currentMediaNsfwScore >= NSFW_SENSITIVE;
    const post = await freenet.publishPost(currentIdentity, "moment", finalCaption, mediaUri, undefined, undefined, undefined, isNsfw, currentMediaNsfwScore, powProof);
    timelinePosts.unshift(post); // show it at once, no wait for a reload
    lastPostTime = now;
    recentPostTimestamps.push(now);
    recentPostContents.push(normalizedCaption);
    if (recentPostContents.length > 5) recentPostContents.shift();
    hideQuickPost();
    showQuickPost(); // ponytail: a full hide leaves no way to post again until the modal is reopened
    showToast("Published in Moments", "info");
    renderMediaGrid();
  } catch (err: any) {
    showToast("Errore: " + (err?.message || String(err)), "error");
    updatePublishState();
  }
  mediaUploadProgress.style.display = "none";
  mediaUploadProgress.textContent = "";
});

// showQuickPost() is called from the open-media-btn handler above

/** What I am writing in the composer, kept until I publish it (or empty it). */
const draftKey = (pk: string) => `radica_draft_${pk}`;
let draftTimer = 0;
postCaption.addEventListener("input", () => {
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    if (!currentIdentity) return;
    const text = postCaption.value;
    if (text.trim()) safeStorage.setItem(draftKey(currentIdentity.pubkey), text);
    else safeStorage.removeItem(draftKey(currentIdentity.pubkey));
  }, 400);
});

// ---- First steps: name, people to follow, first post. Shown once, to an identity still called "Persona @…" ----
const welcomeModal = document.getElementById("welcome-modal") as HTMLElement;
const welcomeDoneKey = (pk: string) => `radica_welcomed_${pk}`;
const hasDefaultName = () => !currentProfile?.display_name || currentProfile.display_name.startsWith("Persona @");

async function maybeShowWelcome() {
  await durable.ready; // "seen" may be on the node only: the sandboxed page storage does not outlive a session
  if (!currentIdentity || safeStorage.getItem(welcomeDoneKey(currentIdentity.pubkey)) || !hasDefaultName()) return;
  const nameInput = document.getElementById("welcome-name-input") as HTMLInputElement;
  const handleInput = document.getElementById("welcome-handle-input") as HTMLInputElement | null;
  const titleEl = document.getElementById("welcome-modal-title");
  const descEl = document.getElementById("welcome-step1-desc");
  const stepsOl = welcomeModal.querySelector<HTMLElement>(".welcome-steps");
  const nameBtn = document.getElementById("welcome-name-btn");

  if (isMessengerApp) {
    if (titleEl) titleEl.textContent = "Welcome to Radica Messenger 💬";
    if (descEl) descEl.textContent = "Choose your display name and register an optional unique @handle so friends and contacts can reach you directly in chat without copying 64-hex keys.";
    if (stepsOl) stepsOl.style.display = "none";
    if (nameBtn) nameBtn.textContent = "Start Chatting";
  } else {
    if (titleEl) titleEl.textContent = "Welcome to Radica 🌱";
    if (descEl) descEl.textContent = "Pick the name people see. Your identity is a key, so the name can be anything and you can change it later.";
    if (stepsOl) stepsOl.style.display = "";
    if (nameBtn) nameBtn.textContent = "Next";
  }

  nameInput.value = "";
  if (handleInput) {
    handleInput.value = freenet.handleOf(currentIdentity.pubkey) || "";
  }
  welcomeStep(1);
  welcomeModal.style.display = "flex";
  // signed in with Viso: the name the persona already has there is offered, unless something was typed meanwhile
  const pk = currentIdentity.pubkey;
  void freenet.visoProfile(pk).then((p) => {
    if (p?.name && !nameInput.value && currentIdentity?.pubkey === pk && welcomeModal.style.display !== "none") {
      nameInput.value = p.name;
      nameInput.title = "Your name in Viso";
    }
  });
}

function finishWelcome() {
  if (currentIdentity) safeStorage.setItem(welcomeDoneKey(currentIdentity.pubkey), "1");
  welcomeModal.style.display = "none";
  if (isMessengerApp && !isOpen(chatModal)) {
    setChatFullscreen(true);
    openChatBtn.click();
  }
}

function welcomeStep(n: number) {
  welcomeModal.querySelectorAll<HTMLElement>("section[data-step]").forEach((el) => (el.hidden = el.dataset.step !== String(n)));
  welcomeModal.querySelectorAll<HTMLElement>(".welcome-steps li").forEach((el) => el.classList.toggle("active", el.dataset.step === String(n)));
  if (n === 1) (document.getElementById("welcome-name-input") as HTMLInputElement).focus();
  if (n === 2) renderWelcomeSuggestions();
}

/** Named people this node has seen (Radica's maintainer first) and the biggest communities, each one click to follow or join. */
function renderWelcomeSuggestions() {
  const me = currentIdentity?.pubkey;
  if (!me) return;
  const named = (pk: string) => !!freenet.knownPeers[pk]?.display_name && !freenet.knownPeers[pk].display_name.startsWith("Persona @");
  const people = [RADICA_MAINTAINER, ...freenet.getDiscoveredPeers(me).map((p) => p.pubkey)]
    .filter((pk, i, all) => pk !== me && all.indexOf(pk) === i && (pk === RADICA_MAINTAINER || named(pk)))
    .slice(0, 8);
  const comms = [...allCommunities].sort((a, b) => b.members.length - a.members.length).slice(0, 5);
  const row = (label: string, sub: string, btn: string) => `<div class="welcome-row"><div><b>${label}</b><span>${sub}</span></div>${btn}</div>`;
  const peopleHtml = people
    .map((pk) => {
      const on = followingKeys.includes(pk);
      return row(escapeHtml(named(pk) ? getAuthorDisplayName(pk) : "Radica"), pk === RADICA_MAINTAINER ? "Radica's maintainer" : "", `<button type="button" class="${on ? "btn-secondary" : "btn-primary"} btn-sm" data-welcome-follow="${escapeHtml(pk)}">${on ? "Following" : "Follow"}</button>`);
    })
    .join("");
  const commHtml = comms
    .map((c) => {
      const on = isJoined(c);
      return row(`r/${escapeHtml(c.slug)}`, `${c.members.length} members`, `<button type="button" class="${on ? "btn-secondary" : "btn-primary"} btn-sm" data-welcome-join="${escapeHtml(c.id)}">${on ? "Joined" : "Join"}</button>`);
    })
    .join("");
  document.getElementById("welcome-suggestions")!.innerHTML =
    `<h4>People</h4>${peopleHtml}` +
    (commHtml ? `<h4>Communities</h4>${commHtml}` : "") +
    (people.length < 3 ? `<p class="welcome-note">Your node is still reading the network: more people show up in Discover as it does.</p>` : "");
}

document.getElementById("welcome-skip-btn")!.addEventListener("click", finishWelcome);
document.getElementById("welcome-name-btn")!.addEventListener("click", async (e) => {
  const btn = e.currentTarget as HTMLButtonElement;
  const name = (document.getElementById("welcome-name-input") as HTMLInputElement).value.trim();
  const handleInput = document.getElementById("welcome-handle-input") as HTMLInputElement | null;
  const handleVal = handleInput?.value.trim() || "";
  if (!currentIdentity) return;
  btn.disabled = true;
  try {
    if (handleVal) {
      const res = await freenet.claimHandle(currentIdentity, handleVal);
      if (!res.success) {
        showToast(res.error || "Could not claim handle", "error");
        btn.disabled = false;
        return;
      }
      showToast(`Handle @${normalizeHandle(handleVal)} registered!`, "info");
    }
    if (name) {
      applyProfile(await freenet.updateProfile(currentIdentity, name, currentProfile?.bio ?? "", currentProfile?.avatar_url ?? ""));
    }
    if (isMessengerApp) finishWelcome();
    else if (!name) welcomeStep(2);
    else welcomeStep(2);
  } catch (err) {
    showToast("Could not save your profile: " + ((err as Error)?.message || String(err)), "error");
  } finally {
    btn.disabled = false;
  }
});
document.getElementById("welcome-name-input")!.addEventListener("keydown", (e) => {
  if ((e as KeyboardEvent).key === "Enter") document.getElementById("welcome-name-btn")!.click();
});
document.getElementById("welcome-handle-input")?.addEventListener("keydown", (e) => {
  if ((e as KeyboardEvent).key === "Enter") document.getElementById("welcome-name-btn")!.click();
});
document.getElementById("welcome-suggestions")!.addEventListener("click", async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-welcome-follow], [data-welcome-join]");
  if (!btn || !currentIdentity || btn.disabled) return;
  btn.disabled = true;
  try {
    if (btn.dataset.welcomeFollow) {
      const pk = btn.dataset.welcomeFollow;
      const on = await freenet.toggleFollow(currentIdentity, pk);
      followingKeys = on ? [...new Set([...followingKeys, pk])] : followingKeys.filter((k) => k !== pk);
      renderFollowingList();
    } else {
      await freenet.toggleJoinCommunity(currentIdentity, btn.dataset.welcomeJoin!);
      allCommunities = await loadCommunities();
      renderCommunities();
    }
  } catch (err) {
    showToast("Could not do that: " + ((err as Error)?.message || String(err)), "error");
  }
  renderWelcomeSuggestions();
});
document.getElementById("welcome-people-btn")!.addEventListener("click", () => {
  welcomeStep(3);
  void reloadPosts();
});
document.getElementById("welcome-post-btn")!.addEventListener("click", () => {
  finishWelcome();
  postCaption.placeholder = "Hello Radica! I'm here because…";
  setTimeout(() => postCaption.focus(), 50); // after the page closes and the feed scrolls back
});

// ---- Milestones (easter egg): five quick clicks on the "Radica" title ----
const milestonesModal = document.getElementById("milestones-modal") as HTMLElement;
const MS_SEEN = "radica_milestones_seen";
const networkCounts = (posts: Post[]): Counts =>
  countsOf(posts, allCommunities.length, Object.keys(freenet.knownPeers).length, freenet.knownPostCount(), freenet.hostedFeeds());
function renderMilestones(c: Counts) {
  const done = reached(c);
  const next = nextUp(c);
  document.getElementById("milestones-list")!.innerHTML =
    done.map((m) => `<li class="ms done"><span aria-hidden="true">🌱</span><span>${escapeHtml(m.text)}</span></li>`).join("") +
    next
      .map((m) => {
        const pct = Math.min(100, Math.round((c[m.metric] / m.at) * 100));
        return `<li class="ms next"><span>${c[m.metric].toLocaleString()} / ${m.at.toLocaleString()} ${METRIC_LABELS[m.metric]}</span><span class="ms-bar"><span style="width: ${pct}%"></span></span></li>`;
      })
      .join("") +
    `<li class="ms hidden">??? <span>more roots to grow</span></li>`;
  document.querySelectorAll<HTMLElement>("#milestones-list .ms").forEach((li, i) => li.style.setProperty("--i", String(i)));
}
let titleClicks: number[] = [];
document.querySelector(".feed-title")?.addEventListener("click", async () => {
  const now = Date.now();
  titleClicks = [...titleClicks.filter((t) => now - t < 2000), now];
  if (titleClicks.length < 5 || !currentIdentity) return;
  titleClicks = [];
  renderMilestones(networkCounts(await freenet.getExploreTimeline(currentIdentity)));
  milestonesModal.style.display = "flex";
  growRoots();
});
document.getElementById("milestones-close-btn")!.addEventListener("click", () => (milestonesModal.style.display = "none"));
// the milestones already announced, kept on the node too (page storage does not outlive a session in Freenet)
const msSeenOnNode = import("./delegate.ts").then((m) => m.nodeGet("milestones"), () => null).catch(() => null);
/** A cryptic hint when a milestone is reached; the very first count only takes note. */
async function checkMilestones(posts: Post[]) {
  const ids = reached(networkCounts(posts)).map((m) => m.id);
  let seen: string[] | null = null;
  try {
    seen = JSON.parse(safeStorage.getItem(MS_SEEN) ?? (await msSeenOnNode) ?? "null");
  } catch {}
  const fresh = ids.filter((id) => !seen?.includes(id));
  if (seen && fresh.length) {
    showToast("Something grew in the roots… 🌱", "info", 5000);
    growRoots();
  }
  if (!seen || fresh.length) {
    const all = JSON.stringify([...(seen ?? []), ...fresh]);
    safeStorage.setItem(MS_SEEN, all);
    void import("./delegate.ts").then((m) => m.nodePut("milestones", all), () => {});
  }
}
// Click a post or comment picture to see it at full size.
document.addEventListener("click", (e) => {
  const img = (e.target as HTMLElement).closest(".gram-media img, .uview-post-thumb img, .comment-media img") as HTMLImageElement | null;
  if (!img || img.closest(".nsfw-shielded:not(.revealed)")) return;
  if ((e.target as HTMLElement).closest(".video-load")) return; // a video's play button is not a lightbox link
  const thumbEl = (e.target as HTMLElement).closest(".uview-post-thumb") as HTMLElement | null;
  const postId = thumbEl?.dataset.postId ?? img.dataset.postId;
  const author = thumbEl?.dataset.author ?? img.dataset.author;
  const post = timelinePosts.find((p) => p.id === postId && p.author === author);
  const caption = post?.caption || "";
  const box = document.createElement("div");
  box.className = "lightbox";
  // a post with several photos opens as a carousel here too (Moments shows only its first one), at the photo clicked
  const uris = post?.media_uri && !videoRef(post.media_uri) ? mediaUris(post.media_uri) : [];
  const media = uris.length > 1 && post?.media_uri ? postImagesHtml(post.media_uri) : `<img src="${safeUrl(img.src)}" alt="Post media" />`;
  box.innerHTML = `${media}<div class="lightbox-caption">${escapeHtml(caption)}</div>`;
  const track = box.querySelector<HTMLElement>(".carousel-track");
  const count = box.querySelector(".carousel-count");
  const step = (dir: number) => track?.scrollBy({ left: dir * track.clientWidth, behavior: "smooth" });
  track?.addEventListener("scroll", () => {
    if (count) count.textContent = `${Math.round(track.scrollLeft / track.clientWidth) + 1}/${track.children.length}`;
  });
  const close = () => {
    box.remove();
    document.removeEventListener("keydown", onKey);
  };
  // Moments: past the post's own photos, swipe or arrow keys open the next / previous picture of the grid
  const ring = img.closest("#media-grid-container")
    ? Array.from(document.querySelectorAll<HTMLImageElement>("#media-grid-container img.media-thumb")).filter(
        (i) => i.style.display !== "none" && !i.closest(".nsfw-shielded:not(.revealed)"),
      )
    : [];
  const atEdge = (dir: number) =>
    !track || (dir > 0 ? track.scrollLeft + track.clientWidth >= track.scrollWidth - 2 : track.scrollLeft <= 2);
  const go = (dir: number) => {
    if (track && !atEdge(dir)) return step(dir);
    const next = ring[ring.indexOf(img) + dir];
    if (!next) return;
    close();
    next.click();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") close();
    else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") go(ev.key === "ArrowLeft" ? -1 : 1);
  };
  let touch: { x: number; y: number; edge: [boolean, boolean] } | null = null;
  box.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0];
    touch = ev.touches.length === 1 ? { x: t.clientX, y: t.clientY, edge: [atEdge(-1), atEdge(1)] } : null;
  }, { passive: true });
  box.addEventListener("touchend", (ev) => {
    const t = ev.changedTouches[0];
    if (!touch || !ring.length) return;
    const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
    const dir = dx < 0 ? 1 : -1;
    // inside a multi-photo post the track scrolls by itself: only a swipe that started at its end leaves the post
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) && touch.edge[dir > 0 ? 1 : 0]) {
      ev.preventDefault(); // no click after the swipe: it would close the next lightbox
      const next = ring[ring.indexOf(img) + dir];
      if (next) { close(); next.click(); }
    }
    touch = null;
  });
  box.addEventListener("click", (ev) => {
    const nav = (ev.target as HTMLElement).closest<HTMLElement>(".carousel-nav");
    if (nav) step(nav.classList.contains("prev") ? -1 : 1);
    else if (!(ev.target as HTMLElement).closest(".carousel-track")) close(); // swiping or tapping a photo keeps it open
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(box);
  if (track) {
    showMedia(box);
    const at = uris.findIndex((u) => (mediaRef(u) ?? safeUrl(u)) === (img.dataset.media || img.src));
    if (at > 0) requestAnimationFrame(() => (track.scrollLeft = at * track.clientWidth));
  }
});
const blocklistsModal = document.getElementById("blocklists-modal") as HTMLElement;
function renderBlocklists() {
  const me = currentIdentity!.pubkey;
  const wotToggle = document.getElementById("wot-moderation-toggle") as HTMLInputElement | null;
  if (wotToggle) {
    wotToggle.checked = isWotModerationEnabled();
    wotToggle.onchange = () => setWotModerationEnabled(wotToggle.checked);
  }
  const row = (pk: string, note: string, action: string) =>
    `<div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;"><span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer;" data-act="profile" data-author="${escapeHtml(pk)}">${escapeHtml(getAuthorDisplayName(pk))} <small style="color: var(--text-muted);">${escapeHtml(note)}</small></span><button class="btn-secondary btn-sm" data-act="${action}" data-pk="${escapeHtml(pk)}">${action === "untrust" ? "Stop" : action === "unhide-user" ? "Unhide" : "Remove"}</button></div>`;
  const trusted = trustedCurators();
  setHtmlIfChanged(document.getElementById("blocklists-trusted")!,
    trusted.map((c) => row(c, `blocks ${freenet.blockedBy(c).size}, reports ${freenet.reportedBy(c).size}${c === DEFAULT_CURATOR ? ` (Radica's default${freenet.modsOf(c).size ? `; with its moderators ${[...freenet.modsOf(c)].map(getAuthorDisplayName).join(", ")}` : ""})` : ""}`, "untrust")).join("") || "<small>None yet.</small>");
  setHtmlIfChanged(document.getElementById("blocklists-mine")!,
    [...freenet.blockedBy(me)].map((t) => row(t, "", "unblock")).join("") || "<small>Empty.</small>");

  const hiddenEl = document.getElementById("blocklists-hidden");
  if (hiddenEl) {
    const hidden = hiddenUsers();
    setHtmlIfChanged(hiddenEl, hidden.map((pk) => row(pk, "", "unhide-user")).join("") || "<small>None.</small>");
  }

  const reportsEl = document.getElementById("blocklists-reports");
  if (reportsEl) {
    const myReports = [...freenet.reportedBy(me).entries()];
    setHtmlIfChanged(reportsEl, myReports.map(([target, reason]) => {
      const colon = target.indexOf(":");
      const author = colon > 0 ? target.slice(0, colon) : target;
      const postId = colon > 0 ? target.slice(colon + 1) : "";
      const authorName = getAuthorDisplayName(author);
      const reasonNote = reason ? `: "${reason.slice(0, 40)}"` : "";
      return `<div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${postId.startsWith("comm_") ? "Comment" : "Post"} by <b>${escapeHtml(authorName)}</b> <small style="color: var(--text-muted);">${escapeHtml(reasonNote)}</small></span>
        <button class="btn-secondary btn-sm" data-act="unreport" data-author="${escapeHtml(author)}" data-post-id="${escapeHtml(postId)}">Unreport</button>
      </div>`;
    }).join("") || "<small>None yet.</small>");
  }
}
document.getElementById("blocklists-open-btn")!.addEventListener("click", () => {
  if (!requireIdentity("manage blocklists")) return;
  paintModButton();
  const hasReports = !isMessengerMode() && amGlobalMod() && freenet.reportQueue().length > 0;
  showBlocklistTab(hasReports ? "moderation" : "blocklists");
  blocklistsModal.style.display = "flex";
  blocklistsModal.scrollTop = 0;
  refreshTrustedBlocklists();
});
document.getElementById("blocklists-close-btn")!.addEventListener("click", () => (blocklistsModal.style.display = "none"));
blocklistsModal.addEventListener("click", async (e) => {
  const btn = (e.target as HTMLElement).closest("[data-act]") as HTMLElement | null;
  if (!btn) return;
  e.preventDefault(); // the profile links are href="#": following one reloads the app
  const { act, author = "", postId = "", media = "", target = "" } = btn.dataset;
  if (act === "profile") {
    const pk = author || btn.dataset.pk;
    if (pk) openUserProfile(pk);
    return;
  }
  if (act === "view-post") {
    blocklistsModal.style.display = "none";
    if (postId && author) void showMyPost(postId, author);
    return;
  }
  if (act === "unhide-user") {
    const pk = btn.dataset.pk!;
    setUserHidden(pk, false);
    if (userProfileModal.style.display === "flex" && uviewKey.textContent === pk) {
      uviewHideBtn.innerHTML = hideButtonHtml(false);
    }
    renderBlocklists();
    renderTimeline();
    return;
  }
  if (act === "untrust") {
    setCuratorTrusted(btn.dataset.pk!, false);
    renderBlocklists();
    renderTimeline();
    return;
  }
  if (act === "unreport") {
    await freenet.unreportPost(btn.dataset.author!, btn.dataset.postId!);
    renderBlocklists();
    renderTimeline();
    return;
  }
  if (act === "unblock") {
    await toggleBlockAuthor(btn.dataset.pk!);
    renderBlocklists();
    return;
  }
  if (!amGlobalMod()) return;
  e.preventDefault();
  if (act === "remove") await globalRemove(author, postId, media || null);
  else if (act === "dismiss") {
    await refreshAllGlobalModLogs();
    if (!(await guardDuplicateModeration(target, "dismiss"))) {
      renderModDashboard();
      renderTimeline();
      return;
    }
    await freenet.dismissReport(target);
    showToast("Report dismissed.", "info");
    const colon = target.indexOf(":");
    if (colon > 0) notifyOtherGlobalMods(target.slice(0, colon), target.slice(colon + 1), "dismissed");
  } else if (act === "undo-mod-decision") {
    const decision = btn.dataset.action;
    if (decision === "removed") await freenet.unreportPost(author, postId);
    else if (decision === "dismissed" && target) await freenet.dismissReport(target, false);
    showToast("Moderation decision undone.", "info");
  } else if (act === "ban") {
    if (author === currentIdentity!.pubkey || freenet.globalModerators().includes(author)) {
      showToast("Moderators and owners cannot be banned.", "warning");
      return;
    }
    if (!(await confirmDialog(`Ban ${getAuthorDisplayName(author)}? Everything they post is hidden for everyone who follows Radica's moderation.`, { danger: true }))) return;
    await freenet.setBlocked(author, true);
    showToast("Banned.", "info");
    notifyOtherGlobalMods(author, postId, "banned");
  } else if (act === "unban") await freenet.setBlocked(author, false);
  else if (act === "unhide-comm") {
    await freenet.setCommunityHidden(target, false);
    hiddenCommsSig = [...hiddenCommunityIds().keys()].sort().join(",");
    allCommunities = await loadCommunities();
    renderCommunities();
  }
  renderModDashboard();
  renderTimeline();
});
document.getElementById("blocklists-add-form")!.addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("blocklists-add-input") as HTMLInputElement;
  const pk = input.value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(pk)) return showToast("That is not a persona public key.", "warning");
  setCuratorTrusted(pk, true);
  input.value = "";
  renderBlocklists();
  refreshTrustedBlocklists();
});

// Moderation dashboard: for Radica's moderators only (the maintainer and whoever they named). Reported posts waiting for a
// decision, and who is banned. Everything it does goes on my public blocklist, which Radica's followers read.
const blocklistsTabs = document.getElementById("blocklists-tabs") as HTMLElement | null;
const tabBtnBlocklists = document.getElementById("tab-btn-blocklists") as HTMLElement | null;
const tabBtnModeration = document.getElementById("tab-btn-moderation") as HTMLElement | null;
const paneBlocklists = document.getElementById("pane-blocklists") as HTMLElement | null;
const paneModeration = document.getElementById("pane-moderation") as HTMLElement | null;
const blocklistsModalTitle = document.getElementById("blocklists-modal-title") as HTMLElement | null;
const blocklistsBadge = document.getElementById("blocklists-badge") as HTMLElement | null;
const blocklistsRefreshBtn = document.getElementById("blocklists-refresh-btn") as HTMLButtonElement | null;
let prevReportQueueCount = -1;
const warmedModPeers = new Set<string>();

function updateBlocklistsBadge(): void {
  if (!blocklistsBadge) return;
  if (!amGlobalMod()) {
    blocklistsBadge.style.display = "none";
    if (tabBtnModeration) tabBtnModeration.textContent = "🛡️ Moderation";
    return;
  }
  const queue = freenet.reportQueue();
  const count = queue.length;
  if (count > 0) {
    blocklistsBadge.textContent = count > 99 ? "99+" : String(count);
    blocklistsBadge.style.display = "inline-block";
  } else {
    blocklistsBadge.style.display = "none";
  }
  if (tabBtnModeration) {
    tabBtnModeration.textContent = count > 0 ? `🛡️ Moderation (${count})` : "🛡️ Moderation";
  }
  if (prevReportQueueCount !== -1 && count > prevReportQueueCount) {
    playPopSound();
  }
  prevReportQueueCount = count;
}

const paintModButton = () => {
  const messenger = isMessengerMode();
  const isMod = !messenger && amGlobalMod();
  if (blocklistsTabs) blocklistsTabs.style.display = isMod ? "flex" : "none";
  if (tabBtnModeration) tabBtnModeration.style.display = isMod ? "" : "none";
  if (blocklistsModalTitle) {
    const titleSpan = blocklistsModalTitle.querySelector("span") ?? blocklistsModalTitle;
    titleSpan.textContent = messenger ? "Blocked Contacts" : isMod ? "Blocklists & Moderation" : "Blocklists";
  }
  if (messenger) return;
  updateBlocklistsBadge();
};

async function refreshAllGlobalModLogs(): Promise<void> {
  // bounded: a loaded node must not leave Remove/Dismiss hanging with no feedback (the local logs are used as they are)
  await Promise.race([
    Promise.all([
      freenet.refreshLog("reports", true).catch(() => {}),
      ...freenet.globalModerators().map((m) => freenet.refreshLog(`blocklist/${m}`, true).catch(() => {})),
    ]),
    new Promise((r) => setTimeout(r, 4000)),
  ]);
}

function notifyOtherGlobalMods(author: string, postId: string, action: "removed" | "dismissed" | "banned"): void {
  const me = currentIdentity?.pubkey;
  if (!me || !amGlobalMod()) return;
  const peers = freenet.globalModerators().filter((m) => m !== me);
  if (!peers.length) return;
  const authorLabel = author === me ? "their own" : `@${getAuthorDisplayName(author)}'s`;
  const text =
    action === "removed"
      ? `removed ${authorLabel} post (already moderated)`
      : action === "dismissed"
        ? `dismissed the report on ${authorLabel} post (already moderated)`
        : `banned @${getAuthorDisplayName(author)} (already moderated)`;
  for (const peer of peers) {
    void freenet.addNotification(peer, {
      type: "report",
      from: me,
      text,
      ...(postId ? { linkPostId: postId } : {}),
      ...(author ? { linkPostOwner: author } : {}),
    }).catch(() => {});
  }
}

/** Warn the current moderator if another global moderator already handled `target`; returns false to abort duplicate action. */
async function guardDuplicateModeration(target: string, desired: "remove" | "dismiss"): Promise<boolean> {
  const me = currentIdentity?.pubkey;
  const existing = freenet.modDecisionFor(target);
  if (!existing || existing.moderator === me) return true;
  const who = getAuthorDisplayName(existing.moderator);
  const when = formatTimeAgo(existing.ts);
  const sameAction =
    (existing.action === "removed" && desired === "remove") ||
    (existing.action === "dismissed" && desired === "dismiss");
  if (sameAction) {
    showToast(`Already ${existing.action} by @${who} (${when}).`, "info");
    return false;
  }
  return await confirmDialog(`Already ${existing.action} by @${who} (${when}). Override and ${desired} anyway?`);
}

function showBlocklistTab(tab: "blocklists" | "moderation", refresh = true) {
  if (tab === "moderation") {
    tabBtnModeration?.classList.add("active");
    tabBtnBlocklists?.classList.remove("active");
    if (paneBlocklists) paneBlocklists.style.display = "none";
    if (paneModeration) paneModeration.style.display = "block";
    renderModDashboard();
    if (refresh) {
      void refreshAllGlobalModLogs().then(() => {
        if (isOpen(blocklistsModal) && paneModeration?.style.display !== "none") renderModDashboard();
      });
    }
  } else {
    tabBtnBlocklists?.classList.add("active");
    tabBtnModeration?.classList.remove("active");
    if (paneBlocklists) paneBlocklists.style.display = "block";
    if (paneModeration) paneModeration.style.display = "none";
    renderBlocklists();
  }
}

tabBtnBlocklists?.addEventListener("click", () => showBlocklistTab("blocklists"));
tabBtnModeration?.addEventListener("click", () => showBlocklistTab("moderation"));

async function refreshBlocklistsAndModeration(triggerBtn?: HTMLButtonElement | null) {
  const origText = triggerBtn?.textContent ?? "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "↻ Refreshing…";
  }
  try {
    warmedModPeers.clear();
    refreshTrustedBlocklists();
    if (amGlobalMod()) {
      await refreshAllGlobalModLogs();
      updateBlocklistsBadge();
    }
    if (isOpen(blocklistsModal)) {
      if (paneModeration && paneModeration.style.display !== "none") {
        renderModDashboard();
      } else {
        renderBlocklists();
      }
    }
    showToast("✓ Moderation & blocklists refreshed", "info");
  } catch (e) {
    console.warn("[Blocklists] Refresh error:", e);
    showToast("Could not refresh from network", "warning");
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origText;
    }
  }
}

blocklistsRefreshBtn?.addEventListener("click", () => void refreshBlocklistsAndModeration(blocklistsRefreshBtn));
function renderModDashboard() {
  const me = currentIdentity!.pubkey;
  const btn = (act: string, label: string, attrs: string, cls = "btn-secondary") =>
    `<button class="${cls} btn-sm" data-act="${act}" ${attrs}>${label}</button>`;
  // a report weighs what a dislike from that person would: people I trust (and the moderators) count, fresh keys do not
  const wot = getWebOfTrust();
  const mods = new Set([DEFAULT_CURATOR, ...freenet.modsOf(DEFAULT_CURATOR)]);
  const held = freenet.aiHeldTargets();
  const queue = freenet.reportQueue((pk) => (mods.has(pk) ? 3 : AI_REPORTERS.includes(pk) ? 1 : wot.dislikeWeight(pk)))
    .sort((a, b) => Number(held.has(b.target)) - Number(held.has(a.target)));
  const handled = freenet.handledReports(15);
  const [heard, strangers] = [queue.filter((it) => it.score > 0), queue.filter((it) => it.score === 0)];
  document.getElementById("mod-queue-count")!.textContent = queue.length ? `(${queue.length})` : "";
  updateBlocklistsBadge();

  // Warm peers for all reporters, moderators, and authors so display names and avatars resolve (only warm unseen peers to prevent infinite re-render loops)
  const peersToWarm = [
    ...queue.map((it) => it.target.slice(0, it.target.indexOf(":"))),
    ...queue.flatMap((it) => it.reporterKeys ?? []),
    ...handled.map((h) => h.target.slice(0, h.target.indexOf(":"))),
    ...handled.map((h) => h.moderator),
  ].filter((pk) => pk && !warmedModPeers.has(pk));

  if (peersToWarm.length) {
    for (const pk of peersToWarm) warmedModPeers.add(pk);
    void freenet.warmPeers(peersToWarm).then(() => {
      if (isOpen(blocklistsModal) && paneModeration?.style.display !== "none") renderModDashboard();
    });
  }

  const itemHtml = (items: typeof queue) =>
    items
      .map((it) => {
        const colon = it.target.indexOf(":");
        const author = it.target.slice(0, colon);
        const postId = it.target.slice(colon + 1);
        const post = timelinePosts.find((p) => p.author === author && p.id === postId);
        const media = post ? postMediaHash(post) : null;
        const postCaption = post ? (freenet.postEdit(author, postId)?.caption ?? post.caption) : "";
        const preview = post ? `${post.media_uri ? "🖼 " : ""}${postCaption.slice(0, 200)}` : "(post not loaded here)";
        const attrs = `data-author="${escapeHtml(author)}" data-post-id="${escapeHtml(postId)}" data-media="${escapeHtml(media ?? "")}"`;

        const reportersHtml = (it.reports && it.reports.length)
          ? `<div style="font-size: 0.8rem; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; display: flex; flex-direction: column; gap: 4px;">
              <span style="font-weight: 600; color: var(--text-muted); font-size: 0.75rem;">Reported by:</span>
              ${it.reports.map((r) => {
                const repName = getAuthorDisplayName(r.reporter);
                const isTrusted = wot.isTrusted(r.reporter);
                const timeStr = r.ts ? formatTimeAgo(r.ts) : "";
                return `<div style="display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;">
                  <a href="#" data-act="profile" data-author="${escapeHtml(r.reporter)}" style="font-weight: 600; text-decoration: none; color: var(--primary);">@${escapeHtml(repName)}</a>
                  ${AI_REPORTERS.includes(r.reporter) ? `<span title="Radica's AI moderation helper: check before you act" style="font-size: 0.75rem; color: var(--text-muted);">(AI helper)</span>` : isTrusted ? `<span title="In your trust network" style="font-size: 0.75rem;">🌿</span>` : `<span title="Outside network" style="font-size: 0.75rem; color: var(--text-muted);">(newcomer)</span>`}
                  ${r.reason ? `<span style="color: var(--text-main);">“${escapeHtml(r.reason)}”</span>` : `<span style="color: var(--text-muted);">(no reason given)</span>`}
                  ${timeStr ? `<small style="color: var(--text-muted); margin-left: auto;">${escapeHtml(timeStr)}</small>` : ""}
                </div>`;
              }).join("")}
            </div>`
          : (it.reasons.length ? `<small style="color: var(--text-muted);">${it.reasons.map((r) => `“${escapeHtml(r)}”`).join(" · ")}</small>` : "");

        return `<div style="border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;">
          <div style="font-size: 0.8rem;">${held.has(it.target) ? `<span title="Hidden on its own: Dismiss shows it again, Remove removes it" style="color: var(--primary); font-weight: 600;">⏸ held by the AI helper</span> · ` : ""}<a href="#" data-act="profile" data-author="${escapeHtml(author)}"><b>${escapeHtml(getAuthorDisplayName(author))}</b></a>
            <small style="color: var(--text-muted);">· ${it.reporters} report${it.reporters === 1 ? "" : "s"}${it.trusted ? `, ${it.trusted} from people you trust` : ""}${postId.startsWith("comm_") ? " · comment" : ""}</small></div>
          <div style="font-size: 0.85rem; white-space: pre-wrap; overflow-wrap: anywhere;">${escapeHtml(preview)}</div>
          ${reportersHtml}
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">${btn("remove", "Remove", attrs, "btn-primary")}${btn("ban", "Ban author", attrs)}${btn("dismiss", "Dismiss", `data-target="${escapeHtml(it.target)}"`)}${btn("view-post", "View post", attrs)}</div>
        </div>`;
      })
      .join("");
  // skipped when unchanged: a sync redraws this on every update, which would close the open <details> under the reader
  setHtmlIfChanged(document.getElementById("mod-queue")!,
    (itemHtml(heard) || (strangers.length ? "" : "<small>Nothing reported.</small>")) +
    (strangers.length
      ? `<details style="margin-top: 8px;"><summary style="cursor: pointer; font-size: 0.8rem; color: var(--text-muted);">Reported only by people outside your network (${strangers.length}): anyone can make a key, so these wait here</summary><div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">${itemHtml(strangers)}</div></details>`
      : ""));

  const handledSection = document.getElementById("mod-handled-section") as HTMLElement | null;
  const handledEl = document.getElementById("mod-handled") as HTMLElement | null;
  const handledCountEl = document.getElementById("mod-handled-count") as HTMLElement | null;
  if (handledSection && handledEl) {
    handledSection.style.display = handled.length ? "" : "none";
    if (handledCountEl) handledCountEl.textContent = handled.length ? `(${handled.length})` : "";
    const handledRowHtml = (h: (typeof handled)[number]) => {
      const colon = h.target.indexOf(":");
      const author = h.target.slice(0, colon);
      const postId = h.target.slice(colon + 1);
      const post = timelinePosts.find((p) => p.author === author && p.id === postId);
      const postCaption = post ? (freenet.postEdit(author, postId)?.caption ?? post.caption) : "";
      const preview = post ? `${post.media_uri ? "🖼 " : ""}${postCaption.slice(0, 140)}` : "(post not loaded here)";
      const isRemoved = h.action === "removed";
      const modLabel = h.moderator === me ? "me" : `@${getAuthorDisplayName(h.moderator)}`;
      const attrs = `data-author="${escapeHtml(author)}" data-post-id="${escapeHtml(postId)}" data-target="${escapeHtml(h.target)}"`;
      const reasonLine = [
        h.reason && h.reason !== "Removed by Radica's moderators" ? `Reason: “${escapeHtml(h.reason)}”` : "",
        h.reporters ? `${h.reporters} report${h.reporters === 1 ? "" : "s"}${h.reasons.length ? ` (${h.reasons.map((r) => `“${escapeHtml(r)}”`).join(" · ")})` : ""}` : "",
      ].filter(Boolean).join(" · ");
      return `<div style="border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; opacity: 0.9;">
        <div style="font-size: 0.8rem; display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline;">
          <span style="font-weight: 600; color: ${isRemoved ? "var(--danger, #c62828)" : "var(--primary)"};">${isRemoved ? "Removed" : "Dismissed"}</span>
          <span>by <a href="#" data-act="profile" data-author="${escapeHtml(h.moderator)}" style="font-weight: 600; text-decoration: none;">${escapeHtml(modLabel)}</a></span>
          <small style="color: var(--text-muted);">· ${escapeHtml(formatTimeAgo(h.ts))}</small>
          <span style="margin-left: auto;"><a href="#" data-act="profile" data-author="${escapeHtml(author)}"><b>${escapeHtml(getAuthorDisplayName(author))}</b></a>${postId.startsWith("comm_") ? " <small style='color: var(--text-muted);'>· comment</small>" : ""}</span>
        </div>
        <div style="font-size: 0.82rem; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-muted);">${escapeHtml(preview)}</div>
        ${reasonLine ? `<div style="font-size: 0.76rem; color: var(--text-muted);">${reasonLine}</div>` : ""}
        <div style="display: flex; gap: 6px; flex-wrap: wrap;">${btn("view-post", "View post", attrs)}${h.moderator === me ? btn("undo-mod-decision", "Undo", `${attrs} data-action="${h.action}"`) : ""}</div>
      </div>`;
    };
    const recent = handled.slice(0, 4).map(handledRowHtml).join("");
    const older = handled.slice(4);
    setHtmlIfChanged(handledEl,
      recent +
      (older.length
        ? `<details style="margin-top: 4px;"><summary style="cursor: pointer; font-size: 0.8rem; color: var(--text-muted);">Show ${older.length} older decision${older.length === 1 ? "" : "s"}</summary><div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">${older.map(handledRowHtml).join("")}</div></details>`
        : ""));
  }

  const banned: string[] = [];
  for (const mod of [DEFAULT_CURATOR, ...freenet.modsOf(DEFAULT_CURATOR)]) {
    for (const pk of freenet.blockedBy(mod)) {
      banned.push(
        `<div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;"><span>${escapeHtml(getAuthorDisplayName(pk))} <small style="color: var(--text-muted);">by ${escapeHtml(mod === me ? "me" : getAuthorDisplayName(mod))}</small></span>${mod === me ? btn("unban", "Unban", `data-author="${escapeHtml(pk)}"`) : ""}</div>`
      );
    }
  }
  setHtmlIfChanged(document.getElementById("mod-banned")!, banned.join("") || "<small>Nobody.</small>");

  const hiddenRows: string[] = [];
  for (const mod of [DEFAULT_CURATOR, ...freenet.modsOf(DEFAULT_CURATOR)]) {
    for (const [id, why] of freenet.hiddenCommunitiesBy(mod)) {
      hiddenRows.push(
        `<div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;"><span>r/${escapeHtml(id.slice(2))} <small style="color: var(--text-muted);">by ${escapeHtml(mod === me ? "me" : getAuthorDisplayName(mod))}${why ? ` · “${escapeHtml(why)}”` : ""}</small></span>${mod === me ? btn("unhide-comm", "Show again", `data-target="${escapeHtml(id)}"`) : ""}</div>`
      );
    }
  }
  setHtmlIfChanged(document.getElementById("mod-comm-list")!, hiddenRows.join("") || "<small>None.</small>");
}

/** Hide a community for everyone who follows Radica's moderation (a moderator's act), and redraw what shows it. */
async function hideCommunityForAll(id: string, reason = ""): Promise<void> {
  if (!amGlobalMod()) return;
  if (id === "c_radica") return void showToast("r/radica is Radica's home: it cannot be hidden.", "warning");
  await freenet.setCommunityHidden(id, true, reason);
  hiddenCommsSig = [...hiddenCommunityIds().keys()].sort().join(",");
  allCommunities = await loadCommunities();
  if (activeCommunity?.id === id) commExitBtn.click();
  renderCommunities();
  renderTimeline();
  if (isOpen(blocklistsModal) && paneModeration?.style.display !== "none") renderModDashboard();
}
commHideBtn.addEventListener("click", async () => {
  if (!activeCommunity) return;
  if (!(await confirmDialog(`Hide r/${activeCommunity.slug} for everyone who follows Radica's moderation? It leaves their lists and timelines (it stays on the network). You can undo it in Moderation.`, { danger: true }))) return;
  await hideCommunityForAll(activeCommunity.id, (await promptDialog("Why? (optional)")) ?? "");
  showToast("Community hidden.", "info");
});
document.getElementById("mod-comm-form")!.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("mod-comm-input") as HTMLInputElement;
  const reason = document.getElementById("mod-comm-reason") as HTMLInputElement;
  const slug = input.value.trim().toLowerCase().replace(/^r\//, "");
  if (!/^[a-z0-9_]{1,40}$/.test(slug)) return showToast("That is not a community name.", "warning");
  await hideCommunityForAll(`c_${slug}`, reason.value);
  input.value = reason.value = "";
});
document.getElementById("mod-ban-form")!.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!amGlobalMod()) return;
  const input = document.getElementById("mod-ban-input") as HTMLInputElement;
  const pk = input.value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(pk)) return showToast("That is not a persona public key.", "warning");
  if (pk === currentIdentity!.pubkey || pk === DEFAULT_CURATOR || freenet.modsOf(DEFAULT_CURATOR).has(pk)) return showToast("A moderator cannot be banned from here.", "warning");
  if (!(await confirmDialog(`Ban ${getAuthorDisplayName(pk)} (${shortenKey(pk)})? Everything they post is hidden for everyone who follows Radica's moderation.`, { danger: true }))) return;
  await freenet.setBlocked(pk, true);
  input.value = "";
  showToast("Banned.", "info");
  renderModDashboard();
  renderTimeline();
});
const notifsModal = document.getElementById("notifs-modal") as HTMLElement;
const notifsList = document.getElementById("notifs-list") as HTMLElement;
const notifsCloseBtn = document.getElementById("notifs-close-btn") as HTMLButtonElement;
const notifsMarkReadBtn = document.getElementById("notifs-mark-read-btn") as HTMLButtonElement;
const notifsSoundBtn = document.getElementById("notifs-sound-btn") as HTMLButtonElement | null;

// Create Community Modal Elements
const createCommModal = document.getElementById("create-comm-modal") as HTMLElement;
const commNameInput = document.getElementById("comm-name-input") as HTMLInputElement;
const commDescInput = document.getElementById("comm-desc-input") as HTMLTextAreaElement;
const commLinkRoomBox = document.getElementById("comm-link-room-box") as HTMLElement | null;
const commLinkRoomSelect = document.getElementById("comm-link-room-select") as HTMLSelectElement | null;
const commInsertRoomBtn = document.getElementById("comm-insert-room-btn") as HTMLButtonElement | null;
const commRequireTrustedInput = document.getElementById("comm-require-trusted-input") as HTMLInputElement | null;
const createCommCancelBtn = document.getElementById("create-comm-cancel-btn") as HTMLButtonElement;
const createCommSaveBtn = document.getElementById("create-comm-save-btn") as HTMLButtonElement;

// Community Moderation Modal Elements
const commModModal = document.getElementById("comm-mod-modal") as HTMLElement;
const modModalCommTitle = document.getElementById("mod-modal-comm-title") as HTMLElement;
const commModsList = document.getElementById("comm-mods-list") as HTMLElement;
const addModForm = document.getElementById("add-mod-form") as HTMLFormElement;
const addModPubkeyInput = document.getElementById("add-mod-pubkey-input") as HTMLInputElement;
const modDeletedCount = document.getElementById("mod-deleted-count") as HTMLElement;
const commDeletedPostsList = document.getElementById("comm-deleted-posts-list") as HTMLElement;
const commModCloseBtn = document.getElementById("comm-mod-close-btn") as HTMLButtonElement;

function getAuthorDisplayName(pubkey: string): string {
  if (!pubkey) return "";
  if (pubkey.includes("<") && pubkey.includes(">")) {
    const match = pubkey.match(/^(.*?)\s*<.*?>$/);
    if (match && match[1].trim()) return match[1].trim();
  }
  if (pubkey.includes("@")) {
    return pubkey;
  }
  if (currentIdentity && pubkey === currentIdentity.pubkey && currentProfile?.display_name) {
    return currentProfile.display_name;
  }
  const peer = freenet.knownPeers[pubkey];
  if (peer?.display_name) {
    return peer.display_name;
  }
  if (AI_REPORTERS.includes(pubkey)) return GARDENER_NAME;
  return `@${shortenKey(personaName(pubkey))}`;
}

setFreetreeNames(getAuthorDisplayName); // a Freetree link made of a persona key shows that persona's name

function getAuthorAvatarUrl(pubkey: string): string {
  if (currentIdentity && pubkey === currentIdentity.pubkey && currentProfile?.avatar_url) {
    return currentProfile.avatar_url;
  }
  const peer = freenet.knownPeers[pubkey];
  if (peer?.avatar_url) {
    return peer.avatar_url;
  }
  return generateDefaultAvatar(pubkey);
}

function formatTimeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const rootsGraph = document.getElementById("roots-graph") as HTMLElement;
const rootsGraphBig = document.getElementById("roots-graph-big") as HTMLElement;
const composerAvatar = document.getElementById("composer-avatar") as HTMLImageElement;
composerAvatar.src = sidebarAvatar.src; // the default face until my profile loads
const ROOT_FRESH_MS = 24 * 60 * 60 * 1000;

/** The people I follow around me; those who posted in the last day pulse. */
function renderRoots() {
  if (!rootsGraph) return;
  const now = Date.now();
  // ponytail: single pass over timelinePosts for fresh authors + setHtmlIfChanged to avoid redundant SVG DOM rebuilds
  const freshAuthors = new Set<string>();
  for (const p of timelinePosts) if (now - p.timestamp < ROOT_FRESH_MS) freshAuthors.add(p.author);
  const roots = followingKeys.map((pk) => ({
    pk,
    name: getAuthorDisplayName(pk),
    fresh: freshAuthors.has(pk),
  }));
  roots.sort((a, b) => Number(b.fresh) - Number(a.fresh)); // the lively ones first, at the top
  const more = roots.length > 12 ? `<div class="roots-more">+${roots.length - 12} more</div>` : "";
  const html = roots.length ? rootsSvg(roots) + more : `<div class="roots-empty">Follow someone and your first root grows here.</div>`;
  setHtmlIfChanged(rootsGraph, html);
  if (rootsGraphBig) setHtmlIfChanged(rootsGraphBig, roots.length ? rootsSvg(roots, 24) : html);
  for (const id of ["roots-count", "pp-roots-count"]) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(roots.length);
  }
}

for (const graph of [rootsGraph, rootsGraphBig]) {
  graph?.addEventListener("click", (e) => {
    const node = (e.target as Element).closest<SVGGElement>(".root-node");
    if (node?.dataset.author) openUserProfile(node.dataset.author);
  });
  graph?.addEventListener("keydown", (e) => {
    const node = (e.target as Element).closest<SVGGElement>(".root-node");
    if (node?.dataset.author && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openUserProfile(node.dataset.author);
    }
  });
}

function updateCategoryCounts() {
  renderRoots();
  let thought = 0, moment = 0, event = 0, poll = 0;
  for (const p of timelinePosts) {
    if (p.category === "thought") thought++;
    else if (p.category === "moment") moment++;
    else if (p.category === "event") event++;
    const postCaption = freenet.postEdit(p.author, p.id)?.caption ?? p.caption;
    if (freepollsLink(postCaption)) poll++;
  }
  countAll.textContent = timelinePosts.length.toString();
  countThought.textContent = thought.toString();
  countMoment.textContent = moment.toString();
  countEvent.textContent = event.toString();
  countPoll.textContent = poll.toString();
}

function renderFollowingList() {
  renderFollowers();
  freenet.warmPeers(followingKeys);
  followingCount.textContent = followingKeys.length.toString();
  if (scopeFollowingCount) {
    scopeFollowingCount.textContent = followingKeys.length.toString();
  }
  if (followingKeys.length === 0) {
    setHtmlIfChanged(followingList, `<div style="font-size: 0.8rem; color: var(--text-muted);">Not following anyone yet.</div>`);
    renderRoots();
    return;
  }

  const painted = setHtmlIfChanged(followingList, followingKeys
    .map(
      (pk) => `
    <div class="following-item">
      <div class="following-info author-clickable" data-author="${escapeHtml(pk)}" style="cursor: pointer;" title="View Profile">
        <img src="${safeUrl(getAuthorAvatarUrl(pk))}" loading="lazy" decoding="async" class="following-img" onerror="this.onerror=null; this.src='${generateDefaultAvatar(pk)}'" />
        <span class="following-name">${escapeHtml(getAuthorDisplayName(pk))}</span>
      </div>
      <div style="display: flex; gap: 4px; align-items: center;">
        <button class="action-btn talk-btn" data-author="${escapeHtml(pk)}" title="Direct Message" style="font-size: 0.75rem; padding: 2px 4px;">${renderIcon("chat", { className: "icon-xs" })}</button>
        <button class="unfollow-btn" data-pubkey="${escapeHtml(pk)}" title="Unfollow">${renderIcon("x", { className: "icon-xs" })}</button>
      </div>
    </div>
  `
    )
    .join(""));

  // Following list click handlers
  if (painted) followingList.querySelectorAll(".unfollow-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const pk = (e.currentTarget as HTMLElement).dataset.pubkey!;
      if (!currentIdentity) return;
      await freenet.toggleFollow(currentIdentity, pk);
      followingKeys = followingKeys.filter((k) => k !== pk);
      renderFollowingList();
      renderDiscoveredPeers();
      await reloadPosts();
    });
  });

  if (painted) followingList.querySelectorAll(".author-clickable").forEach((el) => {
    el.addEventListener("click", (e) => {
      const pk = (e.currentTarget as HTMLElement).dataset.author!;
      openUserProfile(pk);
    });
  });

  if (painted) followingList.querySelectorAll(".talk-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const pk = (e.currentTarget as HTMLElement).dataset.author!;
      openChatWithPeer(pk);
    });
  });
  renderRoots();
}

/** People seen following me; shown only to me, without a number (it is never the whole count). */
function renderFollowers() {
  if (!followersList || !currentIdentity) return;
  const keys = freenet.followersOf(currentIdentity.pubkey);
  setHtmlIfChanged(
    followersList,
    keys
      .map((pk) => `<div class="following-item"><div class="following-info author-clickable" data-author="${escapeHtml(pk)}" style="cursor: pointer;" title="View Profile"><img src="${safeUrl(getAuthorAvatarUrl(pk))}" loading="lazy" decoding="async" class="following-img" onerror="this.onerror=null; this.src='${generateDefaultAvatar(pk)}'" /><span class="following-name">${escapeHtml(getAuthorDisplayName(pk))}</span></div></div>`)
      .join("") || `<div style="font-size: 0.8rem; color: var(--text-muted);">Nobody seen yet: only people whose feed your node has read show here.</div>`,
  );
}

function renderDiscoveredPeers() {
  if (!discoveredPeersList) return;
  const myPubkey = currentIdentity?.pubkey ?? "";
  // only people who chose a name: default "Persona @…" accounts are noise
  const discoveredAll = freenet.getDiscoveredPeers(myPubkey);
  freenet.warmPeers(discoveredAll.map((p) => p.pubkey));
  const peers = discoveredAll.filter(
    (p) =>
      freenet.knownPeers[p.pubkey]?.display_name &&
      !freenet.knownPeers[p.pubkey].display_name.startsWith("Persona @")
  );
  if (peers.length === 0) {
    setHtmlIfChanged(discoveredPeersList, `<div style="font-size: 0.8rem; color: var(--text-muted);">No other peers detected yet. Open another tab to connect!</div>`);
    return;
  }

  const painted = setHtmlIfChanged(discoveredPeersList, peers
    .map((p) => {
      const isFollowing = followingKeys.includes(p.pubkey);
      return `
      <div class="discovered-item">
        <div class="discovered-info author-clickable" data-author="${escapeHtml(p.pubkey)}" style="cursor: pointer;" title="View Profile">
          <img src="${safeUrl(getAuthorAvatarUrl(p.pubkey))}" loading="lazy" decoding="async" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover;" onerror="this.onerror=null; this.src='${generateDefaultAvatar(p.pubkey)}'" />
          <span style="font-weight: 600;">${escapeHtml(getAuthorDisplayName(p.pubkey))}</span>
        </div>
        <div style="display: flex; gap: 4px; align-items: center;">
          <button class="talk-btn action-btn" data-author="${escapeHtml(p.pubkey)}" title="Send Message" style="font-size: 0.75rem; padding: 2px 4px;">${renderIcon("chat", { className: "icon-xs" })}</button>
          <button class="action-btn toggle-follow-peer-btn ${isFollowing ? "btn-secondary" : "btn-primary"} btn-icon-text" data-pubkey="${escapeHtml(p.pubkey)}" style="font-size: 0.75rem; padding: 2px 8px;">
            ${isFollowing ? `${renderIcon("userCheck", { className: "icon-xs" })} <span>Following</span>` : `${renderIcon("userPlus", { className: "icon-xs" })} <span>Follow</span>`}
          </button>
        </div>
      </div>
    `;
    })
    .join(""));

  if (painted) discoveredPeersList.querySelectorAll(".toggle-follow-peer-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const targetPk = (e.currentTarget as HTMLElement).dataset.pubkey!;
      if (!requireIdentity("follow people") || !currentIdentity) return;
      const isNowFollowing = await freenet.toggleFollow(currentIdentity, targetPk);
      if (isNowFollowing) {
        if (!followingKeys.includes(targetPk)) followingKeys.push(targetPk);
      } else {
        followingKeys = followingKeys.filter((k) => k !== targetPk);
      }
      renderFollowingList();
      renderDiscoveredPeers();
      await reloadPosts();
    });
  });

  if (painted) discoveredPeersList.querySelectorAll(".author-clickable").forEach((el) => {
    el.addEventListener("click", (e) => {
      const pk = (e.currentTarget as HTMLElement).dataset.author!;
      openUserProfile(pk);
    });
  });

  if (painted) discoveredPeersList.querySelectorAll(".talk-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const pk = (e.currentTarget as HTMLElement).dataset.author!;
      if (!requireIdentity("send a direct message")) return;
      openChatWithPeer(pk);
    });
  });
}

// A big feed slows loading for me and my readers. The panel only appears once it is half the app's soft budget (not a Freenet limit);
// "Free space" (delete the oldest posts) shows once the feed is above its target.
function renderFeedSize(posts: Post[]) {
  const label = document.getElementById("feed-size");
  const btn = document.getElementById("feed-free-btn") as HTMLButtonElement | null;
  const panel = document.getElementById("feed-size-panel");
  if (!label || !btn || !panel) return;
  const used = feedBytes(posts);
  panel.style.display = used >= FEED_SHOW ? "" : "none";
  label.textContent = formatBytes(used);
  label.style.color = used > FEED_BUDGET ? "#ef4444" : used > FEED_BUDGET * 0.8 ? "#f59e0b" : "";
  const bar = document.getElementById("feed-size-bar");
  if (bar) {
    bar.style.width = `${Math.min(100, Math.max(1, (used / FEED_BUDGET) * 100))}%`;
    bar.style.background = label.style.color;
  }
  btn.style.display = used > FEED_TARGET ? "" : "none";
  btn.onclick = async () => {
    if (!currentIdentity) return;
    const ids = oldestToFree(posts, FEED_TARGET);
    if (!ids.length) return;
    if (!(await confirmDialog(`Delete your ${ids.length} oldest post(s) to bring the feed down to about ${formatBytes(FEED_TARGET)}?\n\nThis cannot be undone.`, { danger: true }))) return;
    for (const id of ids) await freenet.deletePost(currentIdentity, id);
    await reloadPosts();
    await updateMyPostsAndScopeCounts();
  };
}

let sizedPosts: object | undefined;
async function updateMyPostsAndScopeCounts() {
  if (!currentIdentity) return;
  try {
    const myFeed = await freenet.getFeed(currentIdentity.pubkey);
    const myCount = Object.keys(myFeed.posts || {}).length;
    if (scopeMyPostsCount) scopeMyPostsCount.textContent = myCount.toString();
    document.getElementById("scope-saved-count")!.textContent = String(savedPosts(currentIdentity.pubkey).length);
    if (sidebarMyPostsCount) sidebarMyPostsCount.textContent = myCount.toString();
    document.getElementById("pp-posts-count")!.textContent = myCount.toString();
    // measuring re-serializes every post (up to 16 MB) and this runs on each sync pass: getFeed hands back the same object while the stored feed is unchanged
    if (myFeed.posts !== sizedPosts) {
      sizedPosts = myFeed.posts;
      renderFeedSize(Object.values(myFeed.posts || {}));
    }
    if (scopeFollowingCount) scopeFollowingCount.textContent = followingKeys.length.toString();
    if (sidebarMyFollowingCount) sidebarMyFollowingCount.textContent = followingKeys.length.toString();
    if (followingCount) followingCount.textContent = followingKeys.length.toString();
  } catch (err) {
    console.warn("Could not update scope counts:", err);
  }
}

function refreshVisibleReactions(): void {
  const authors = Array.from(new Set(timelinePosts.map((p) => p.author))).slice(0, 5);
  for (const a of authors) void freenet.refreshLog(`reactions/${a}`);
}

async function reloadPosts(opts?: { background?: boolean }) {
  const scope = resolveFeedScope(currentFeedScope, Boolean(currentIdentity), Boolean(feedAuthor));
  if (scope !== currentFeedScope) {
    currentFeedScope = scope;
    updateScopeBtnActive(scopeExploreBtn);
  }
  refreshTrustedBlocklists();
  refreshVisibleReactions();
  const prefer = currentIdentity
    ? [...new Set([...getWebOfTrust().tier2, ...supporterKeys, ...ghostkeyKeys])]
    : guestPreferKeys(RADICA_MAINTAINER, supporterKeys, ghostkeyKeys);
  if (scope === "explore") {
    timelinePosts = await freenet.getExploreTimeline(currentIdentity, {
      prefer,
      skip: isHiddenAuthor,
    });
    void checkMilestones(timelinePosts);
  } else if (scope === "following" && currentIdentity) {
    timelinePosts = await freenet.getTimeline(currentIdentity);
    const wot = getWebOfTrust();
    // Include Tier 2 posts from known peerCache in the Radicato feed
    const existingIds = new Set(timelinePosts.map((x) => x.id));
    for (const [id, p] of Object.entries(freenet.peerCache)) {
      if (!freenet.circleOnly && wot.tier2.has(p.author) && !existingIds.has(id)) {
        timelinePosts.push(p);
        existingIds.add(id);
      }
    }
    timelinePosts.sort((a, b) => b.timestamp - a.timestamp);
  } else if (scope === "myposts") {
    const wallAuthor = feedAuthor ?? currentIdentity?.pubkey;
    if (wallAuthor) {
      const myFeed = await freenet.getFeed(wallAuthor);
      timelinePosts = Object.values(myFeed.posts || {}).sort((a, b) => b.timestamp - a.timestamp);
    } else {
      timelinePosts = [];
    }
  } else if (scope === "saved" && currentIdentity) {
    timelinePosts = savedPosts(currentIdentity.pubkey);
  } else if (scope === "media") {
    // Instagram-style explore of only media (images/videos)
    timelinePosts = await freenet.getExploreTimeline(currentIdentity, {
      prefer,
      skip: isHiddenAuthor,
    });
    void checkMilestones(timelinePosts);
  } else {
    timelinePosts = [];
  }
  await yieldToMain(); // gathering the posts and drawing them are separate tasks
  if (opts?.background) scheduleRenderTimeline();
  else renderTimeline();
  renderTrending();
  if (currentIdentity) updateMyPostsAndScopeCounts();
  if (scope === "explore") treeExplorePosts = timelinePosts;
  if (treePageModP) void treePageModP.then((m) => m.refreshTreePageIfOpen());
}

/** Joined communities only: the sidebar, composer and feed show these, the rest are found by name. */
const isJoined = (c: Community) => c.members.includes(currentIdentity?.pubkey ?? "");

interface StagedCommentMedia {
  type: "file" | "url";
  file?: File;
  url?: string;
  previewUrl: string;
  label: string;
}

const stagedCommentMedia = new Map<string, StagedCommentMedia>();

function renderCommentStaging(postId: string) {
  const els = document.querySelectorAll<HTMLElement>(`.comment-staging[data-post-id="${CSS.escape(postId)}"]`);
  if (els.length === 0) return;
  const staged = stagedCommentMedia.get(postId);
  els.forEach((stagingEl) => {
    if (!staged) {
      stagingEl.style.display = "none";
      stagingEl.innerHTML = "";
      return;
    }
    stagingEl.style.display = "flex";
    stagingEl.innerHTML = `
      <div class="comment-staging-thumb-wrap">
        <img src="${safeUrl(staged.previewUrl)}" alt="Preview" class="comment-staging-thumb" />
      </div>
      <div class="comment-staging-info">
        <span class="comment-staging-title">${escapeHtml(staged.label)}</span>
        <span class="comment-staging-sub">${staged.type === "url" ? "GIF Link" : "Image Attachment"}</span>
      </div>
      <button type="button" class="comment-staging-remove" data-post-id="${escapeHtml(postId)}" title="Remove attachment" aria-label="Remove attachment">✕</button>
    `;
  });
}

function removeStagedCommentMedia(postId: string) {
  const old = stagedCommentMedia.get(postId);
  if (old?.previewUrl && old.type === "file") URL.revokeObjectURL(old.previewUrl);
  stagedCommentMedia.delete(postId);
  renderCommentStaging(postId);
}

function stageCommentUrl(postId: string, url: string) {
  const trimmed = url.trim();
  if (!trimmed) return;
  removeStagedCommentMedia(postId);
  stagedCommentMedia.set(postId, {
    type: "url",
    url: trimmed,
    previewUrl: trimmed,
    label: "GIF",
  });
  renderCommentStaging(postId);
}

async function stageCommentFile(postId: string, file: File) {
  if (!file.type.startsWith("image/")) {
    showToast("Only image files are supported.", "error");
    return;
  }
  if (file.type === "image/gif" && file.size > 768 * 1024) {
    showToast("GIF is too large (maximum 750 KB for decentralized storage).", "error");
    return;
  }
  removeStagedCommentMedia(postId);
  const previewUrl = URL.createObjectURL(file);
  stagedCommentMedia.set(postId, {
    type: "file",
    file,
    previewUrl,
    label: file.name || "Photo",
  });
  renderCommentStaging(postId);
}

/** Finds the card currently in view or active in the feed to anchor the user's scroll position. */
function findFeedScrollAnchor(container: HTMLElement): { id: string; top: number } | null {
  if (window.scrollY <= 10) return null; // at the top: keep natural top view for newly published posts

  // 1. If an input or button inside a post is focused
  const activeCard = document.activeElement?.closest<HTMLElement>(".gram-card");
  if (activeCard?.id && container.contains(activeCard)) {
    return { id: activeCard.id, top: activeCard.getBoundingClientRect().top };
  }

  // 2. If a post's menu or edit box is open
  const openCard = container.querySelector<HTMLElement>(".gram-card:has(.post-more[open]), .gram-card.menu-open, .gram-card:has(.edit-post-box)");
  if (openCard?.id) {
    return { id: openCard.id, top: openCard.getBoundingClientRect().top };
  }

  // 3. The post card most visible in the viewport
  const cards = Array.from(container.querySelectorAll<HTMLElement>(".gram-card"));
  const vh = window.innerHeight;
  let bestCard: HTMLElement | null = null;
  let bestScore = -Infinity;

  for (const card of cards) {
    if (!card.id) continue;
    const r = card.getBoundingClientRect();
    const visibleTop = Math.max(0, r.top);
    const visibleBottom = Math.min(vh, r.bottom);
    const visibleHeight = visibleBottom - visibleTop;

    if (visibleHeight > 0) {
      // Prioritize cards taking the most screen height, with slight preference to the upper half
      const score = visibleHeight - visibleTop * 0.4;
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
  }

  if (!bestCard?.id) return null;
  return { id: bestCard.id, top: bestCard.getBoundingClientRect().top };
}

let isFeedTouching = false;
let isFeedScrolling = false;
let feedScrollIdleTimer = 0;
let deferredTimelineRender = false;
const hasOpenInteractiveMenu = () => Boolean(document.querySelector("details.post-more[open], .rail.more-open"));

function flushDeferredTimelineRender() {
  if (deferredTimelineRender && !isFeedTouching && !isFeedScrolling && !hasOpenInteractiveMenu()) {
    deferredTimelineRender = false;
    scheduleRenderTimeline();
  }
}

window.addEventListener("touchstart", () => {
  isFeedTouching = true;
}, { passive: true });
const endFeedTouch = () => {
  isFeedTouching = false;
  if (!isFeedScrolling) flushDeferredTimelineRender();
};
window.addEventListener("touchend", endFeedTouch, { passive: true });
window.addEventListener("touchcancel", endFeedTouch, { passive: true });
window.addEventListener("blur", () => {
  isFeedTouching = false;
});
document.addEventListener("visibilitychange", () => {
  isFeedTouching = false;
  if (!document.hidden && !isFeedScrolling && !hasOpenInteractiveMenu()) {
    flushDeferredTimelineRender();
  }
});
window.addEventListener(
  "scroll",
  () => {
    isFeedScrolling = true;
    clearTimeout(feedScrollIdleTimer);
    feedScrollIdleTimer = window.setTimeout(() => {
      isFeedScrolling = false;
      flushDeferredTimelineRender();
    }, 200);
  },
  { passive: true }
);

/** Restores the scroll offset so the anchored post stays at the exact same viewport position. */
function restoreScrollAnchor(anchor: { id: string; top: number }) {
  const applyDelta = () => {
    if (isFeedTouching || isFeedScrolling) return;
    const el = document.getElementById(anchor.id);
    if (!el) return;
    const currentTop = el.getBoundingClientRect().top;
    const delta = currentTop - anchor.top;
    if (Math.abs(delta) >= 1) {
      window.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
    }
  };
  applyDelta();
  requestAnimationFrame(applyDelta);
}

let timelineRenderRaf = 0;
function scheduleRenderTimeline() {
  if (
    shouldDeferBackgroundRender({ isTouching: isFeedTouching, isMomentum: isFeedScrolling, forceImmediate: false }) ||
    hasOpenInteractiveMenu()
  ) {
    deferredTimelineRender = true;
    return;
  }
  if (timelineRenderRaf) return;
  timelineRenderRaf = requestAnimationFrame(() => {
    timelineRenderRaf = 0;
    renderTimeline();
  });
}

interface ModerationSets {
  policy: ModerationPolicy;
  hidden: Set<string>;
  reported: Set<string>;
  reportedMedia: Set<string>;
  globalMod: boolean;
  commByRef: Map<string, Community>;
}

/** Build moderation & community lookup sets shared by the timeline, Single Post View, and filters. */
function buildModerationSets(me: string): ModerationSets {
  const policy = buildModerationPolicy({
    me,
    store: safeStorage,
    logs: freenet,
    knownPosts: timelinePosts,
    defaultCurator: DEFAULT_CURATOR,
  });
  const commByRef = new Map<string, Community>();
  for (const c of allCommunities) {
    commByRef.set(c.id, c);
    commByRef.set(c.slug, c);
  }
  return {
    policy,
    hidden: policy.hiddenAuthors,
    reported: policy.reportedTargets,
    reportedMedia: policy.reportedMedia,
    globalMod: policy.globalMod,
    commByRef,
  };
}

function collectKnownPosts(): { allKnownPosts: Map<string, Post>; repostCounts: Map<string, number> } {
  const allKnownPosts = new Map<string, Post>();
  for (const p of Object.values(freenet.peerCache)) if (p?.id) allKnownPosts.set(p.id, p);
  for (const p of timelinePosts) if (p?.id) allKnownPosts.set(p.id, p);
  return { allKnownPosts, repostCounts: repostCountsOf(allKnownPosts.values()) };
}

interface BuildPostCardOptions {
  allKnownPosts: Map<string, Post>;
  repostCounts: Map<string, number>;
  mod: ModerationSets;
  me: string;
  topWot: ReturnType<typeof getWebOfTrust>;
  singleView?: boolean;
}

/** Build the HTML for a single `.gram-card`, reused by both the main feed (cached) and Single Post View. */
function buildPostCardHtml(post: Post, opts: BuildPostCardOptions): string {
  const { allKnownPosts, repostCounts, mod, me, topWot, singleView = false } = opts;
  const domPrefix = singleView ? "single-" : "";
  const isLiked = !!post.likes?.[me]?.liked;
  const postLikers = likers(post);
  const dislikersList = freenet.postDislikers(post.author, post.id);
  const isDisliked = !!me && dislikersList.includes(me);
  const dislikeCount = dislikersList.length;
  const repostCount = repostCounts.get(`${post.author}:${post.id}`) ?? 0;
  const isReposted = !!me && hasUserReposted(allKnownPosts.values(), me, post.id, post.author);
  const postComm = post.community_id ? mod.commByRef.get(post.community_id) : undefined;
  const commMods = postComm ? [postComm.creator, ...postComm.moderators] : [];
  const wotEval = topWot.evaluatePost(post, postLikers, dislikersList, commMods);
  // a newcomer's post without its anti-bot proof: written around Radica (a script), so covered like a disliked one
  const noPow = !wotEval.isPenalized && post.timestamp >= POST_POW_SINCE && post.author !== me && topWot.trustTier(post.author) === 0 && !postHasPow(post);
  const isWotShielded = isWotModerationEnabled() && (wotEval.isPenalized || noPow) && !revealedWotPosts.has(post.id);
  const isMyPost = post.author === me;
  const modScopeComm = activeCommunity ?? (singleView ? postComm : undefined);
  const isModOrOwner = !!modScopeComm && (modScopeComm.creator === me || modScopeComm.moderators.includes(me));
  // an empty comment is one its author took back (freenet.deleteComment); hide blocked/reported/AI-held comments for others
  const liveComments = Object.values(post.comments).filter(
    (c) => c.text !== "" && !mod.policy.isCommentHidden(c),
  );
  const unproven = isWotModerationEnabled() && !revealedUnproven.has(post.id) ? liveComments.filter((c) => unprovenComment(c, topWot)) : [];
  const commentsArray = liveComments.filter((c) => !unproven.includes(c)).sort((a, b) => a.timestamp - b.timestamp);
  const threadItems = flattenCommentTree(buildCommentTree(commentsArray), collapsedKeysForPost(post.id));
  const shownItems = singleView || expandedComments.has(post.id) ? threadItems : threadItems.slice(-COMMENTS_SHOWN);
  const authorDisplayName = getAuthorDisplayName(post.author);
  const authorAvatar = getAuthorAvatarUrl(post.author);
  const authorIsMod = !!postComm && (postComm.creator === post.author || postComm.moderators.includes(post.author));
  const authorTrust = topWot.trustBadge(post.author);
  const timeAgo = formatTimeAgo(post.timestamp);
  const edit = freenet.postEdit(post.author, post.id);
  const saved = !!me && isSaved(me, post);
  const caption = edit?.caption ?? post.caption;

  const postSig = `${post.sig ?? ""}\x1f${post.caption}\x1f${post.media_uri ?? ""}\x1f${post.is_nsfw ? 1 : 0}\x1f${post.category}\x1f${post.community_id ?? ""}\x1f${post.event_date ?? ""}\x1f${post.location ?? ""}`;
  const likesSig = postLikers.length ? postLikers.map((k) => `${k}:${getAuthorDisplayName(k)}`).join(",") : "";
  let commSig: string | undefined;
  let mentionSig: string | undefined;
  const getCommSig = () => (commSig ??= commentsArray.map((c) => {
    const ck = `${c.author}:${c.id}`;
    return `${c.id}|${c.text}|${getAuthorDisplayName(c.author)}|${formatTimeAgo(c.timestamp)}|${freenet.commentLikers(post.author, post.id, ck).join(",")}|${postTranslations.get(`${post.author}:${post.id}|${ck}`) ?? ""}`;
  }).join("\n"));
  const getMentionSig = () => {
    if (mentionSig !== undefined) return mentionSig;
    const mentionText = caption + (commentsArray.length ? commentsArray.map((c) => c.text).join(" ") : "");
    return (mentionSig = mentionText.includes("@") ? mentionsIn(mentionText).map(getAuthorDisplayName).join("|") : "");
  };

  let sig: unknown[] | undefined;
  if (!singleView) {
    const cheap = [postSig, likesSig, isLiked, isDisliked, dislikeCount, isWotShielded, isModOrOwner, authorIsMod, authorDisplayName, authorAvatar, timeAgo, authorTrust.tier, authorTrust.label, githubPohKeys.has(post.author), edit?.ts ?? 0, postTranslations.get(`${post.author}:${post.id}`), saved, shownItems.length, mod.globalMod, unproven.length, repostCount, isReposted, anteBitsByKey.get(post.author) ?? 0, googlePohKeys.has(post.author), editingCommentsOf(post.id), commentThreadStateOf(post.id), eventCardSig(post)];
    const costly = [getCommSig, getMentionSig];
    const hit = cardCache.get(post.id);
    if (hit && cardSigMatches(hit.sig, cheap, costly)) {
      cardCache.delete(post.id);
      cardCache.set(post.id, hit);
      return hit.html;
    }
    sig = cardSig(cheap, costly);
  }

  const identityBadgesHtml = [
    renderTrustBadgeHtml(authorTrust, { skipRooted: true }),
    pohProviderBadgesHtml(post.author),
    anteBadgeHtml(post.author),
  ].filter(Boolean).join("");
  const subMetaHtml = renderPostSubMetaHtml({
    communityId: post.community_id,
    communitySlug: postComm?.slug,
    authorIsMod,
    category: post.category,
    categoryIconHtml:
      post.category === "thought"
        ? undefined
        : renderIcon(CATEGORY_ICON[post.category] ?? "messageCircle", { className: "icon-xs", ariaLabel: post.category }),
    isRepost: Boolean(repostRef(caption)),
    repostIconHtml: repostRef(caption) ? renderIcon("repeat", { className: "icon-xs" }) : undefined,
    isNsfw: Boolean(post.is_nsfw),
  });

  const html = `
      <article class="gram-card${isWotShielded ? " wot-shielded" : ""}" id="${domPrefix}card-${post.id}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">
        ${
          isWotShielded
            ? `
          <div class="wot-shield-banner">
            <div class="wot-shield-info">
              <span class="wot-shield-icon">${renderIcon("shield", { className: "icon-sm" })}</span>
              <div>
                <div class="wot-shield-title">${noPow ? "Newcomer post without the anti-bot proof" : escapeHtml(wotEval.penaltyReason ?? "Shielded by Web-of-Trust")}</div>
                <div class="wot-shield-sub">${noPow ? "Radica asks new accounts for a small proof of work; this post was published without it, likely by a script." : `Disliked by ${escapeHtml(wotEval.trustedDislikers.map(getAuthorDisplayName).join(", "))}`}</div>
              </div>
            </div>
            <button type="button" class="btn-reveal-wot btn-secondary btn-sm" data-post-id="${escapeHtml(post.id)}">Show post</button>
          </div>
        `
            : ""
        }
        <div class="gram-card-header">
          <div class="gram-author-info">
            <img src="${safeUrl(authorAvatar)}" loading="lazy" decoding="async" class="gram-author-img author-clickable" data-author="${escapeHtml(post.author)}" onerror="this.onerror=null; this.src='${generateDefaultAvatar(post.author)}'" style="cursor: pointer;" />
            <div class="gram-author-main">
              <div class="gram-author-row">
                <span class="gram-author-name author-clickable" data-author="${escapeHtml(post.author)}" style="cursor: pointer;" title="Persona: ${post.author}">${escapeHtml(authorDisplayName)}</span>
                ${identityBadgesHtml ? `<span class="gram-author-badges">${identityBadgesHtml}</span>` : ""}
              </div>
              ${subMetaHtml ? `<div class="gram-author-sub">${subMetaHtml}</div>` : ""}
            </div>
          </div>
          <div class="gram-header-meta">
            ${
              singleView
                ? `<span class="gram-time">${formatTimeAgo(post.timestamp)}</span>`
                : `<button type="button" class="gram-time open-single-post-trigger" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Open single post view">${formatTimeAgo(post.timestamp)}</button>`
            }
            ${edit ? `<span class="gram-edited" title="Edited ${formatTimeAgo(edit.ts)}">edited</span>` : ""}
            ${
              mod.globalMod && !isMyPost
                ? `${freenet.reportQueue().some((r) => r.target === `${post.author}:${post.id}`) ? `<button type="button" class="btn-sm btn-icon-text mod-report-flag" data-act="open-moderation" title="This post was reported - click to view in Moderation" style="background: rgba(239, 68, 68, 0.12); color: var(--danger); border: 1px solid var(--danger); border-radius: 999px; padding: 2px 8px; font-size: 0.72rem; font-weight: 600; cursor: pointer;">${renderIcon("alertTriangle", { className: "icon-xs" })} <span>Reported</span></button>` : ""}<button type="button" class="global-remove-btn btn-icon-text" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Radica moderator: remove this post for everyone who follows Radica's moderation">${renderIcon("shield", { className: "icon-xs" })} <span>Remove</span></button>`
                : ""
            }
            ${
              isModOrOwner && !isMyPost
                ? `<button class="mod-delete-btn btn-icon-text" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-comm-id="${escapeHtml(modScopeComm!.id)}" title="Moderator: Delete post from community">${renderIcon("shield", { className: "icon-xs" })} <span>Mod Delete</span></button>`
                : ""
            }
            ${
              isMyPost
                ? `<button class="edit-post-btn" data-post-id="${escapeHtml(post.id)}" title="Edit this post">${renderIcon("edit", { className: "icon-sm" })}</button><button class="delete-post-btn" data-post-id="${escapeHtml(post.id)}" title="Delete this post">${renderIcon("trash2", { className: "icon-sm" })}</button>`
                : ""
            }
          </div>
        </div>

        ${
          post.media_uri
            ? `
          <div class="gram-media ${post.is_nsfw ? "nsfw-shielded" : ""}" id="${domPrefix}media-${post.id}">
            ${
              videoRef(post.media_uri)
                ? `${videoRef(post.media_uri)!.posterHash ? `<img class="video-poster" loading="lazy" decoding="async" data-vposter="${escapeHtml(post.media_uri)}" alt="Video preview" />` : ""}<button type="button" class="video-load btn-icon-text" data-video="${escapeHtml(post.media_uri)}">\u25B6 <span>Play video</span></button>`
                : postImagesHtml(post.media_uri)
            }
            ${
              post.is_nsfw
                ? `
              <div class="nsfw-overlay" data-media-id="${domPrefix}media-${post.id}">
                <div class="nsfw-overlay-card">
                  <div style="font-size: 1.2rem; margin-bottom: 6px; color: #ef4444; display: flex; align-items: center; justify-content: center;">${renderIcon("ban", { className: "icon-lg" })}</div>
                  <div style="font-weight: 700; font-size: 0.9rem;">Sensitive / Adult Media</div>
                  <div style="font-size: 0.72rem; color: var(--text-muted); margin-bottom: 10px;">Scanned on-device by Desert Ant</div>
                  <button type="button" class="btn-reveal-nsfw btn-icon-text" data-media-id="${domPrefix}media-${post.id}">${renderIcon("eye", { className: "icon-xs" })} <span>Click to View</span></button>
                </div>
              </div>
            `
                : ""
            }
          </div>
        `
            : ""
        }

        <div class="gram-content">
          ${(() => {
            const articleRef = parseArticleCaption(caption);
            if (articleRef) {
              return renderArticleFeedCardHtml(post, articleRef);
            }
            const boardRef = parseBoardPostCaption(caption);
            if (boardRef) {
              return renderBoardSummaryCardHtml(boardRef, safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0");
            }
            const own = repostRef(caption) ? repostText(caption) : caption;
            const { html, card } = renderPost(own, getAuthorDisplayName);
            const from = html ? translatableFrom(own) : null;
            const translated = postTranslations.get(`${post.author}:${post.id}`);
            const translate = from
              ? `<button type="button" class="translate-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-from="${from}">${translated === "" ? TRANSLATING : translated ? "Hide translation" : `Translate from ${LANGS[from]}`}</button>` +
                (translated ? `<p class="gram-translation">${escapeHtml(translated)}</p>` : "")
              : "";
            return (html ? `<p class="gram-caption">${html}</p>` : "") + translate + card + freetunesCard(caption) + freepollsCard(caption) + freenamesCard(caption) + deltaCard(caption) + ortoCard(caption) + asocialCard(caption) + fhCard(caption, nodeOrigin()) + wormholeCard(caption, nodeOrigin()) + freetreeCard(caption, nodeOrigin()) + sporeRadioCard(caption) + repostCard(caption);
          })()}

          ${eventDetailsHtml(post, caption, "gram-event-details")}
        </div>

        <div class="gram-actions">
          <button class="action-btn like-btn ${isLiked ? "liked" : ""}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="${isLiked ? "Unlike this post" : "Like this post"}">
            <span>${isLiked ? renderIcon("heartFilled", { className: "icon-sm", ariaLabel: "Liked" }) : renderIcon("heart", { className: "icon-sm", ariaLabel: "Like" })}</span>
            <span><span class="action-count">${postLikers.length}</span><span class="action-label"> ${postLikers.length === 1 ? "Like" : "Likes"}</span></span>
          </button>
          <button class="action-btn dislike-btn ${isDisliked ? "disliked" : ""}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="${isDisliked ? "Remove dislike" : "Dislike this post"}">
            <span>${isDisliked ? renderIcon("thumbsDownFilled", { className: "icon-sm", ariaLabel: "Disliked" }) : renderIcon("thumbsDown", { className: "icon-sm", ariaLabel: "Dislike" })}</span>
            <span><span class="action-count">${dislikeCount}</span><span class="action-label"> ${dislikeCount === 1 ? "Dislike" : "Dislikes"}</span></span>
          </button>
          <button type="button" class="action-btn comment-count-btn" data-post-id="${escapeHtml(post.id)}">
            <span>${renderIcon("messageSquare", { className: "icon-sm" })}</span>
            <span><span class="action-count">${commentsArray.length}</span><span class="action-label"> ${commentsArray.length === 1 ? "Comment" : "Comments"}</span></span>
          </button>
          <button class="action-btn repost-btn ${isReposted ? "reposted" : ""}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="${isReposted ? "You reposted this" : "Repost: share this post on your feed"}">
            <span>${renderIcon("repeat", { className: "icon-sm" })}</span>
            <span><span class="action-count">${repostCount}</span><span class="action-label"> ${repostCount === 1 ? "Repost" : "Reposts"}</span></span>
          </button>
          <button class="action-btn share-post-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Share post and view Freenet details">
            <span>${renderIcon("share2", { className: "icon-sm" })}</span>
            <span><span class="action-label"> Share</span></span>
          </button>
          <details class="post-more">
            <summary class="action-btn" title="More actions" aria-label="More actions">${renderIcon("moreHorizontal", { className: "icon-sm" })}</summary>
            <div class="post-more-menu">
          ${
            !singleView
              ? `<button type="button" class="action-btn open-single-post-btn btn-icon-text" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Open this post on its own view">
            ${renderIcon("maximize2", { className: "icon-sm" })}
            <span class="action-text">Open post</span>
          </button>`
              : ""
          }
          ${
            !parseBoardPostCaption(caption)
              ? `<button class="action-btn save-post-btn ${saved ? "liked" : ""}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="${saved ? "Remove from Saved" : "Save this post for later (kept on this device)"}" aria-pressed="${saved}">
            <span>${renderIcon("bookmark", { className: "icon-sm" })}</span>
            <span><span class="action-label"> ${saved ? "Saved" : "Save"}</span></span>
          </button>
          <button class="action-btn save-to-board-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Save to Curated Board">
            <span>${renderIcon("pin", { className: "icon-sm" })}</span>
            <span><span class="action-label"> Board</span></span>
          </button>`
              : ""
          }
          ${
            !isMyPost
              ? `<button class="action-btn talk-btn btn-icon-text" data-author="${escapeHtml(post.author)}" title="Direct Message" aria-label="Talk">
                   ${renderIcon("chat", { className: "icon-sm" })}
                   <span class="action-text">Talk</span>
                 </button>
                 <button class="action-btn hide-user-btn btn-icon-text" data-author="${escapeHtml(post.author)}" title="Hide all posts from this user on this device" aria-label="Hide user">
                   ${renderIcon("ban", { className: "icon-sm" })}
                   <span class="action-text">Hide</span>
                 </button>
                 <button class="action-btn report-post-btn btn-icon-text" data-author="${escapeHtml(post.author)}" data-post-id="${escapeHtml(post.id)}" title="Report this post" aria-label="Report">
                   ${renderIcon("alertTriangle", { className: "icon-sm" })}
                   <span class="action-text">Report</span>
                 </button>`
              : ""
          }
            </div>
          </details>
        </div>
        <div class="liked-by" id="${domPrefix}liked-by-${post.id}" data-post-id="${escapeHtml(post.id)}">${reactionsByHtml(post)}</div>

        <div class="gram-comments">
          <div class="comments-list" id="${domPrefix}comments-${post.id}">
            ${
              threadItems.length > shownItems.length
                ? `<button type="button" class="show-all-comments" data-post-id="${escapeHtml(post.id)}">Show all ${commentsArray.length} comments</button>`
                : ""
            }
            ${
              unproven.length
                ? `<button type="button" class="show-unproven-comments" data-post-id="${escapeHtml(post.id)}">${unproven.length} comment${unproven.length === 1 ? "" : "s"} from newcomers without the anti-bot proof hidden: show</button>`
                : ""
            }
            ${shownItems
              .map((item) => {
                const c = item.node.comment;
                const commKey = item.node.key;
                const cleanBody = item.node.body;
                const cLikers = freenet.commentLikers(post.author, post.id, commKey);
                const isCLiked = me ? cLikers.includes(me) : false;
                const cTooltip = cLikers.length > 0 ? `Liked by ${cLikers.map(getAuthorDisplayName).join(", ")}` : "Like comment";
                const cFrom = translatableFrom(cleanBody);
                const cTranslated = postTranslations.get(`${post.author}:${post.id}|${commKey}`);
                const cTranslate = cFrom
                  ? `<button type="button" class="translate-btn comment-translate-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-comment-key="${escapeHtml(commKey)}" data-from="${cFrom}" title="Translate from ${LANGS[cFrom]} on this device">${cTranslated === "" ? "Translating…" : cTranslated ? "Hide translation" : "Translate"}</button>`
                  : "";
                const replyCls = item.node.depth > 0 ? " is-reply" : "";
                const replyStyle = item.node.depth > 0 ? ` style="--reply-depth:${item.node.depth};"` : "";
                const toggleBtn = item.node.descendantCount > 0
                  ? `<button type="button" class="comment-thread-toggle" data-post-id="${escapeHtml(post.id)}" data-key="${escapeHtml(commKey)}" title="${item.collapsed ? "Expand replies" : "Collapse replies"}">${item.collapsed ? `+ ${item.hiddenReplies} ${item.hiddenReplies === 1 ? "reply" : "replies"}` : "−"}</button>`
                  : "";
                return `
              <div class="comment-item${replyCls}"${replyStyle} id="${domPrefix}comment-${escapeHtml(c.id)}"${!c.sig ? ` data-temp-comment="${escapeHtml(c.id)}"` : ""}>
                <span class="comment-author author-clickable" data-author="${escapeHtml(c.author)}" style="cursor: pointer;" title="Persona: ${c.author}">${escapeHtml(getAuthorDisplayName(c.author))}:</span>
                ${commentEditorHtml(post, commKey) ?? `<span class="comment-text">${renderComment(c.text, getAuthorDisplayName)}</span>`}
                <span class="comment-time" title="${escapeHtml(new Date(c.timestamp).toLocaleString())}">${formatTimeAgo(c.timestamp)}</span>
                <button type="button" class="comment-like-btn${isCLiked ? " liked" : ""}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-comment-key="${escapeHtml(commKey)}" data-comment-author="${escapeHtml(c.author)}" title="${escapeHtml(cTooltip)}" aria-label="Like comment">
                  <span class="comment-heart">${renderIcon(isCLiked ? "heartFilled" : "heart", { className: "icon-xs", ariaLabel: isCLiked ? "Liked" : "Like" })}</span>${cLikers.length > 0 ? `<span class="comment-like-count">${cLikers.length}</span>` : ""}
                </button>
                <button type="button" class="comment-reply-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-reply-to="${escapeHtml(commKey)}" data-reply-author="${escapeHtml(c.author)}" title="Reply to this comment">Reply</button>
                ${toggleBtn}
                ${cTranslate}
                ${mod.globalMod && c.author !== me ? `<button type="button" class="comment-remove-btn" data-comment-author="${escapeHtml(c.author)}" data-comment-id="${escapeHtml(c.id)}" title="Radica moderator: remove this comment for everyone who follows Radica's moderation" aria-label="Remove comment as moderator">${renderIcon("shield", { className: "icon-xs" })}</button>` : ""}
                ${c.author === me && c.sig ? `${commentEditBtnHtml(post, commKey)}<button type="button" class="comment-del-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-key="${escapeHtml(commKey)}" title="Delete my comment" aria-label="Delete my comment">✕</button>` : ""}
                ${cTranslated ? `<div class="comment-translation">${escapeHtml(cTranslated)}</div>` : ""}
              </div>
            `;
              })
              .join("")}
          </div>

          <form class="comment-form" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">
            ${commentReplyBannerHtml(post.id)}
            <div class="comment-form-row">
              <div class="comment-input-wrap">
                <textarea id="${domPrefix}comment-input-${post.id}" class="comment-input" rows="1" enterkeyhint="send" placeholder="Write a comment..."></textarea>
                <div class="comment-actions">
                  <button type="button" class="comment-btn-media comment-btn-file" data-post-id="${escapeHtml(post.id)}" title="Attach photo or GIF" aria-label="Attach photo or GIF">
                    ${renderIcon("image", { className: "icon-xs" })}
                  </button>
                  <button type="button" class="comment-btn-media comment-btn-gif" data-post-id="${escapeHtml(post.id)}" title="Choose a GIF" aria-label="Choose a GIF">
                    <span class="comment-gif-badge">GIF</span>
                  </button>
                  ${draftTranslateHtml(`${domPrefix}comment-input-${post.id}`)}
                </div>
              </div>
              <button type="submit" class="btn-primary comment-submit-btn">Send</button>
            </div>
            <input type="file" id="${domPrefix}comment-file-${post.id}" class="comment-file-input" accept="image/png,image/jpeg,image/webp,image/gif" style="display: none;" />
            <div class="comment-staging" id="${domPrefix}comment-staging-${post.id}" data-post-id="${escapeHtml(post.id)}" style="display: none;"></div>
          </form>
        </div>
      </article>
    `;
  if (!singleView && sig) cacheCard(post.id, { sig, html });
  return html;
}

const singlePostModal = document.getElementById("single-post-modal") as HTMLElement | null;
const singlePostBackBtn = document.getElementById("single-post-back-btn") as HTMLButtonElement | null;
const singlePostCloseBtn = document.getElementById("single-post-close-btn") as HTMLButtonElement | null;
const singlePostContext = document.getElementById("single-post-context") as HTMLElement | null;
const singlePostJumpFeedBtn = document.getElementById("single-post-jump-feed-btn") as HTMLButtonElement | null;
const singlePostBody = document.getElementById("single-post-body") as HTMLElement | null;
let activeSinglePost: { id: string; author: string } | null = null;
let singlePostListenersBound = false;

function closeSinglePostModal(): void {
  activeSinglePost = null;
  if (singlePostModal) singlePostModal.style.display = "none";
  stopActiveVideos({
    keepHost: document.body.classList.contains("page-open") ? null : document.getElementById("feed-view"),
  });
}

function renderSinglePostContent(post: Post): void {
  if (!singlePostBody) return;
  const me = currentIdentity?.pubkey ?? "";
  const mod = buildModerationSets(me);
  const { allKnownPosts, repostCounts } = collectKnownPosts();
  const topWot = getWebOfTrust();
  const isMyPost = post.author === me;
  const hiddenReason = mod.policy.isPostHidden(post);
  const blockedAuthor = hiddenReason === "author";
  const reportedPost = hiddenReason === "reported";
  const comm = post.community_id ? mod.commByRef.get(post.community_id) : undefined;
  const deletedInComm = isPostDeletedInCommunity(comm, post);

  if (singlePostContext) {
    singlePostContext.textContent = comm
      ? `r/${comm.slug}`
      : post.community_id
        ? `r/${post.community_id.replace(/^c_/, "")}`
        : getAuthorDisplayName(post.author);
  }

  if (singlePostJumpFeedBtn) {
    singlePostJumpFeedBtn.onclick = () => {
      closeSinglePostModal();
      if (communitiesModal) communitiesModal.style.display = "none";
      void showMyPost(post.id, post.author);
    };
  }

  if (blockedAuthor || reportedPost || deletedInComm) {
    const reason = blockedAuthor
      ? "Posts from this author are hidden on this device."
      : deletedInComm
        ? "This post was removed by community moderators."
        : "This post is hidden by active moderation or AI safety hold.";
    singlePostBody.innerHTML = `<div class="single-post-empty"><p>${escapeHtml(reason)}</p></div>`;
    return;
  }

  singlePostBody.innerHTML = buildPostCardHtml(post, {
    allKnownPosts,
    repostCounts,
    mod,
    me,
    topWot,
    singleView: true,
  });

  if (!singlePostListenersBound) {
    bindPostCardListeners(singlePostBody);
    singlePostListenersBound = true;
  }

  if (stagedCommentMedia.has(post.id)) renderCommentStaging(post.id);
  showMedia(singlePostBody);
  fillFreetunes(singlePostBody, (id) => freenet.appContract(id), nodeOrigin(), (pk) => freenet.freetunesArtist(pk));
  fillFreepolls(singlePostBody, pollNet);
  fillFreenames(singlePostBody, freenet);
  fillDelta(singlePostBody, freenet);
  fillOrto(singlePostBody);
  fillAsocial(singlePostBody);
  fillFh(singlePostBody, freenet, nodeOrigin());
  fillWormhole(singlePostBody);
  fillReposts(singlePostBody);
}

function renderSinglePostIfOpen(postId?: string): void {
  if (!activeSinglePost || !singlePostModal || !isOpen(singlePostModal) || !singlePostBody) return;
  if (postId && postId !== activeSinglePost.id) return;
  const latest =
    timelinePosts.find((p) => p.id === activeSinglePost!.id && p.author === activeSinglePost!.author) ??
    Object.values(freenet.peerCache).find((p) => p?.id === activeSinglePost!.id && p?.author === activeSinglePost!.author);
  if (!latest) {
    singlePostBody.innerHTML = `<div class="single-post-empty"><p>This post is no longer available.</p></div>`;
    return;
  }
  renderSinglePostContent(latest);
}

/** Open a standalone Single Post View modal from a Communities thread, feed card, or deep link. */
async function openSinglePostModal(postId: string, author: string): Promise<void> {
  if (!singlePostModal || !singlePostBody || !SAFE_ID.test(postId) || !HEX64.test(author)) return;
  activeSinglePost = { id: postId, author };
  if (singlePostContext) singlePostContext.textContent = "Post";
  singlePostModal.style.display = "flex";

  const localPost =
    timelinePosts.find((p) => p.id === postId && p.author === author) ??
    Object.values(freenet.peerCache).find((p) => p?.id === postId && p?.author === author);
  if (localPost) {
    renderSinglePostContent(localPost);
    return;
  }

  singlePostBody.innerHTML = `<div class="single-post-empty"><p>Loading post from Freenet...</p></div>`;
  try {
    const feed = await freenet.getFeed(author);
    if (!activeSinglePost || activeSinglePost.id !== postId || !isOpen(singlePostModal)) return;
    const remotePost = feed?.posts?.[postId];
    if (remotePost) renderSinglePostContent(remotePost);
    else singlePostBody.innerHTML = `<div class="single-post-empty"><p>Post not found on this Freenet node yet.</p></div>`;
  } catch {
    if (!activeSinglePost || activeSinglePost.id !== postId || !isOpen(singlePostModal)) return;
    singlePostBody.innerHTML = `<div class="single-post-empty"><p>Could not load this post right now.</p></div>`;
  }
}

singlePostBackBtn?.addEventListener("click", closeSinglePostModal);
singlePostCloseBtn?.addEventListener("click", closeSinglePostModal);
singlePostModal?.addEventListener("click", (e) => {
  if (e.target === singlePostModal) closeSinglePostModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && singlePostModal && isOpen(singlePostModal)) closeSinglePostModal();
});

// ---- Upcoming events panel (Events category): list grouped by day, or a month grid that filters the list ----

const eventsUpcoming = document.getElementById("events-upcoming") as HTMLElement;
const eventsMonth = document.getElementById("events-month") as HTMLElement;
const eventsMonthGrid = document.getElementById("events-month-grid") as HTMLElement;
const eventsMonthLabel = document.getElementById("events-month-label") as HTMLElement;
const eventsUpcomingList = document.getElementById("events-upcoming-list") as HTMLElement;
const eventsUpcomingEmpty = document.getElementById("events-upcoming-empty") as HTMLElement;
let eventsView: "list" | "month" = "list";
let eventsMonthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let eventsSelectedDay: string | null = null;
let lastEventsPolicy: ReturnType<typeof buildModerationSets>["policy"] | null = null;

/** Upcoming and ongoing events I may see (moderation layer 2: hidden, reported, AI-held posts are out; mine always in). */
function visibleUpcomingEvents(policy: ReturnType<typeof buildModerationSets>["policy"]): UpcomingEvent<Post>[] {
  const now = Date.now();
  const posts = timelinePosts.filter((p) => p.category === "event" && policy.isPostHidden(p) === null);
  return upcomingEvents(posts, (p) => freenet.postEdit(p.author, p.id)?.caption ?? p.caption, now);
}

function renderEventsUpcoming(policy: ReturnType<typeof buildModerationSets>["policy"]): void {
  lastEventsPolicy = policy;
  eventsUpcoming.hidden = currentCategory !== "event" || !!activeCommunity;
  if (eventsUpcoming.hidden) return;
  const list = visibleUpcomingEvents(policy);
  const byDay = eventsByDay(list, readerTz);
  const today = dayKey(new Date(), readerTz);
  const maskOn = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
  const mask = (t: string) => (maskOn ? maskProfanity(t) : t);
  const dayDate = (k: string) => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const plural = (n: number) => `${n} event${n === 1 ? "" : "s"}`;

  eventsMonth.hidden = eventsView !== "month";
  if (eventsView === "month") {
    const y = eventsMonthStart.getFullYear();
    const m = eventsMonthStart.getMonth();
    eventsMonthLabel.textContent = eventsMonthStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const first = new Date(y, m, 1 - ((eventsMonthStart.getDay() + 6) % 7)); // weeks start on Monday
    const cells: string[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
      if (i % 7 === 0 && i > 0 && d.getMonth() !== m) break;
      const k = dayKey(d);
      const n = byDay.get(k)?.length ?? 0;
      const cls = ["events-day", d.getMonth() !== m && "is-other-month", k === today && "is-today", n && "has-events", k === eventsSelectedDay && "is-selected"].filter(Boolean).join(" ");
      const label = `${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}: ${n ? plural(n) : "no events"}`;
      cells.push(`<button type="button" class="${cls}" data-day="${k}" aria-label="${escapeHtml(label)}" aria-pressed="${k === eventsSelectedDay}">${d.getDate()}</button>`);
    }
    eventsMonthGrid.innerHTML = cells.join("");
  }

  const days = [...byDay.entries()].filter(([k]) => eventsView === "list" || !eventsSelectedDay || k === eventsSelectedDay);
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", timeZone: readerTz });
  eventsUpcomingList.innerHTML = days
    .map(([k, evs]) => {
      const head = k === today ? "Today" : dayDate(k).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
      const rows = evs.map(({ post, window: w }) => {
        const caption = freenet.postEdit(post.author, post.id)?.caption ?? post.caption;
        const title = mask(parseEventLine(caption).text.split("\n")[0].trim()) || "Untitled event";
        const going = eventRsvpSummary(post, w.cap).going;
        const meta = [post.location ? mask(post.location) : "", going ? `${going} going` : ""].filter(Boolean).join(" · ");
        const when = w.allDay ? "All day" : w.start.getTime() < Date.now() ? "Now" : time.format(w.start);
        return `<button type="button" class="events-row" role="listitem" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" aria-label="${escapeHtml(`${head} ${when}: ${title}. Open event`)}">
          <span class="events-row-when">${escapeHtml(when)}</span>
          <span class="events-row-title">${escapeHtml(title)}</span>
          ${meta ? `<span class="events-row-meta">${escapeHtml(meta)}</span>` : ""}
        </button>`;
      });
      return `<div class="events-day-label" role="presentation">${escapeHtml(head)}</div>${rows.join("")}`;
    })
    .join("");
  eventsUpcomingEmpty.hidden = days.length > 0;
  eventsUpcomingEmpty.textContent = eventsSelectedDay && eventsView === "month" ? "No events on this day." : "No upcoming events.";
}

const rerenderEvents = () => lastEventsPolicy && renderEventsUpcoming(lastEventsPolicy);
document.getElementById("events-view-tabs")?.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-view]");
  if (!btn) return;
  eventsView = btn.dataset.view === "month" ? "month" : "list";
  if (eventsView === "list") eventsSelectedDay = null;
  btn.parentElement!.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-selected", String(b === btn));
  });
  rerenderEvents();
});
document.getElementById("events-month-prev")?.addEventListener("click", () => {
  eventsMonthStart = new Date(eventsMonthStart.getFullYear(), eventsMonthStart.getMonth() - 1, 1);
  rerenderEvents();
});
document.getElementById("events-month-next")?.addEventListener("click", () => {
  eventsMonthStart = new Date(eventsMonthStart.getFullYear(), eventsMonthStart.getMonth() + 1, 1);
  rerenderEvents();
});
eventsMonthGrid.addEventListener("click", (e) => {
  const day = (e.target as HTMLElement).closest<HTMLElement>("[data-day]")?.dataset.day;
  if (!day) return;
  eventsSelectedDay = eventsSelectedDay === day ? null : day;
  rerenderEvents();
});
// Single Post View: its card has Report and Hide Author (moderation layer 3)
eventsUpcomingList.addEventListener("click", (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>(".events-row");
  if (row?.dataset.postId && row.dataset.author) void openSinglePostModal(row.dataset.postId, row.dataset.author);
});

function renderTimeline() {
  deferredTimelineRender = false;
  if (timelineRenderRaf) {
    cancelAnimationFrame(timelineRenderRaf);
    timelineRenderRaf = 0;
  }
  postsContainer.classList.remove("media-grid");
  if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
  renderSinglePostIfOpen();

  const signedIn = Boolean(currentIdentity);
  const me = currentIdentity?.pubkey ?? "";
  const mod = buildModerationSets(me);
  const { policy, commByRef } = mod;
  const commOf = (p: Post) => (p.community_id ? commByRef.get(p.community_id) : undefined);
  renderEventsUpcoming(policy);

  const tagLower = activeTagFilter ? "#" + activeTagFilter.toLowerCase() : null;
  const qLower = searchQuery ? searchQuery.toLowerCase() : null;

  // Single-pass filter pipeline (avoids allocating multiple intermediate arrays)
  const nowMs = Date.now();
  const topWot = getWebOfTrust();
  const visible = timelinePosts.filter((p) => {
    if (policy.isPostHidden(p, { checkCommunity: true }) !== null) return false;
    if (p.author !== me && isFuture(p, nowMs)) return false;

    if (currentFeedScope === "following") {
      const isTrusted = p.author === me || topWot.isTrusted(p.author);
      if (!isTrusted) return false;
    } else if (currentFeedScope === "media") {
      // Only posts with images or videos
      if (!p.media_uri) return false;
    }

    if (currentFeedScope !== "myposts" && currentFeedScope !== "saved" && currentFeedScope !== "media") {
      const c = commOf(p);
      if (isPostDeletedInCommunity(c, p)) return false;
      if (shouldHideUnjoinedCommunityPost(signedIn, Boolean(activeCommunity), Boolean(c), c ? isJoined(c) : false, p.author === me)) return false;
    }

    if (activeCommunity) {
      if (p.community_id !== activeCommunity.id && p.community_id !== activeCommunity.slug) return false;
      if (isPostDeletedInCommunity(activeCommunity, p)) return false;
    }

    const postCaption = freenet.postEdit(p.author, p.id)?.caption ?? p.caption;
    if (currentCategory !== "all" && (currentCategory === "poll" ? !freepollsLink(postCaption) : p.category !== currentCategory)) return false;

    if (tagLower && !postCaption.toLowerCase().includes(tagLower)) return false;

    if (qLower) {
      const matchCaption = postCaption.toLowerCase().includes(qLower);
      const matchAuthor = p.author.toLowerCase().includes(qLower);
      const matchLoc = p.location && p.location.toLowerCase().includes(qLower);
      if (!matchCaption && !matchAuthor && !matchLoc) return false;
    }

    return true;
  });
  // "Top": best-liked of a period (the likes of the post and its dislikes from the reactions log); otherwise as gathered, newest first
  const filtered = currentFeedSort === "recent" || currentFeedScope === "saved" ? visible : sortPosts(visible, currentFeedSort, likers, (p) => freenet.postDislikers(p.author, p.id), nowMs, { like: (k) => topWot.likeWeight(k), dislike: (k) => topWot.dislikeWeight(k) });

  updateCategoryCounts();

  if (currentFeedScope === "media") {
    // ponytail: Instagram-style grid of post media (images/videos)
    const mediaPosts = visible.filter((p) => p.media_uri);
    if (mediaPosts.length === 0) {
      postsContainer.innerHTML = `<div class="empty-state"><p>No images or videos yet. Share one from the composer or explore more posts.</p></div>`;
      return;
    }
    const items = mediaPosts
      .slice(0, POSTS_PER_PAGE)
      .map((p) => {
        const thumb = mediaUris(p.media_uri)[0];
        const isVideo = !!videoRef(p.media_uri);
        const thumbInner = isVideo
          ? `${videoRef(p.media_uri)!.posterHash ? `<img class="video-poster" loading="lazy" decoding="async" data-vposter="${escapeHtml(p.media_uri)}" alt="Video preview" />` : ""}<button type="button" class="video-load btn-icon-text" data-video="${escapeHtml(p.media_uri)}">▶ <span>Play video</span></button>`
          : `<img ${mediaAttr(thumb)} alt="" loading="lazy" decoding="async" style="width:100%;height:100%;object-fit:cover"/>`;
        return {
          key: `${p.author}:${p.id}`,
          html: `<div class="gram-card media-item" data-post-id="${escapeHtml(p.id)}" data-author="${escapeHtml(p.author)}">
          <div class="uview-post-thumb" style="width:100%; aspect-ratio:4/5; overflow:hidden; cursor:pointer"
               data-media="${escapeHtml(thumb)}"
               data-author="${escapeHtml(p.author)}"
               data-post-id="${escapeHtml(p.id)}"
               tabindex="0" role="button"
               onerror="this.style.display='none'">
            ${thumbInner}
          </div>
          <div class="uview-post-body" style="padding:4px"><div class="uview-post-text" style="font-size:0.75rem;color:var(--text-muted)">${formatTimeAgo(p.timestamp)}</div></div>
        </div>`,
        };
      });
    postsContainer.classList.add("media-grid");
    reconcileItems(postsContainer, items, (el) => el.id || undefined);
    return;
  }

  if (filtered.length === 0) {
    if (currentFeedScope === "saved") {
      postsContainer.innerHTML = `<div class="empty-state"><p>Nothing saved yet. Press Save under a post to keep it here.</p></div>`;
    } else if (currentFeedScope === "myposts" && !feedAuthor) {
      postsContainer.innerHTML = `
        <div class="empty-state">
          <p style="font-size: 1.1rem; font-weight: 700; margin-bottom: 6px;">You haven't published any posts yet.</p>
          <p style="font-size: 0.85rem; color: var(--text-muted);">Share your first thought, moment, or event using the composer above!</p>
        </div>
      `;
    } else {
      postsContainer.innerHTML = `
        <div class="empty-state">
          <p>No posts match the current filter. Be the first to publish on Freenet!</p>
        </div>
      `;
    }
    return;
  }

  // Page the feed: a long feed is drawn 20 posts at a time. Any change of filter starts again from the first page.
  const pageKey = [currentFeedScope, feedAuthor ?? "", currentFeedSort, activeCommunity?.id, currentCategory, activeTagFilter, searchQuery].join("|");
  const isFeedSwitch = pageKey !== lastPageKey;
  if (isFeedSwitch) {
    lastPageKey = pageKey;
    visiblePosts = POSTS_PER_PAGE;
  }
  const moreHtml =
    filtered.length > visiblePosts
      ? `<div class="load-more"><button type="button" class="btn-secondary" id="load-more-btn">Show more (${filtered.length - visiblePosts} left)</button></div>`
      : "";

  const { allKnownPosts, repostCounts } = collectKnownPosts();

  const items = filtered
    .slice(0, visiblePosts)
    .filter((post) => SAFE_ID.test(post.id) && HEX64.test(post.author))
    .map((post) => ({
      key: `card-${post.id}`,
      html: buildPostCardHtml(post, {
        allKnownPosts,
        repostCounts,
        mod,
        me,
        topWot,
        singleView: false,
      }),
    }));
  if (moreHtml) items.push({ key: "load-more", html: moreHtml });
  // a changed card is rebuilt (a new comment, "12m ago" turning "13m ago"): what is being typed in its comment box stays
  const typing = Array.from(postsContainer.querySelectorAll<HTMLTextAreaElement>(".comment-input")).filter((i) => i.value);
  const focused = document.activeElement instanceof HTMLTextAreaElement && document.activeElement.classList.contains("comment-input") ? document.activeElement : null;
  const caret = focused?.selectionStart ?? null;
  // a post being edited keeps its edit box (text, caret and focus) when its card is rebuilt under it
  const editing = Array.from(postsContainer.querySelectorAll<HTMLElement>(".edit-post-box")).map((box) => {
    const input = box.querySelector<HTMLTextAreaElement>("textarea")!;
    return { box, cardId: box.closest(".gram-card")!.id, focused: document.activeElement === input, sel: [input.selectionStart, input.selectionEnd] as const };
  });
  const openMenuCardId = postsContainer.querySelector("details.post-more[open]")?.closest(".gram-card")?.id;
  // Scroll Pinning: if reading down the feed (or focused on a post/input), anchor to the card currently in view
  // so incoming posts above or older posts loaded below do not cause layout shifts.
  const anchor = isFeedSwitch ? null : findFeedScrollAnchor(postsContainer);
  // sync passes redraw the feed every few seconds: only new or changed cards are built and touch the DOM
  reconcileItems(postsContainer, items, (el) => el.id || (el.classList.contains("load-more") ? "load-more" : undefined));
  if (openMenuCardId) {
    const card = document.getElementById(openMenuCardId);
    card?.querySelector("details.post-more")?.setAttribute("open", "");
    card?.classList.add("menu-open");
  }
  for (const { box, cardId, focused: had, sel } of editing) {
    if (box.isConnected) continue;
    const content = document.getElementById(cardId)?.querySelector(".gram-content");
    if (!content) continue;
    const shown = content.querySelector(".gram-caption");
    if (shown) shown.replaceWith(box);
    else content.prepend(box);
    if (had) {
      const input = box.querySelector("textarea")!;
      input.focus();
      input.setSelectionRange(sel[0], sel[1]);
    }
  }
  // the box itself moves into the new card: its text and the @mentions picked in it go along
  for (const old of new Set([...typing, ...(focused ? [focused] : [])])) {
    const now = old.isConnected ? null : document.getElementById(old.id);
    if (now) now.replaceWith(old);
  }
  if (focused && document.activeElement !== focused && focused.isConnected) {
    focused.focus();
    if (caret !== null) focused.setSelectionRange(caret, caret);
  }
  for (const pid of stagedCommentMedia.keys()) {
    renderCommentStaging(pid);
  }
  showMedia(postsContainer);
  fillFreetunes(postsContainer, (id) => freenet.appContract(id), nodeOrigin(), (pk) => freenet.freetunesArtist(pk));
  fillFreepolls(postsContainer, pollNet);
  fillFreenames(postsContainer, freenet);
  fillDelta(postsContainer, freenet);
  fillOrto(postsContainer);
  fillAsocial(postsContainer);
  fillFh(postsContainer, freenet, nodeOrigin());
  fillWormhole(postsContainer);
  fillReposts(postsContainer);

  if (anchor) {
    restoreScrollAnchor(anchor);
  }

  moreObserver?.disconnect();
  const moreBtn = document.getElementById("load-more-btn");
  if (moreBtn) {
    // reaching the button loads the next page by itself
    moreObserver = new IntersectionObserver((entries, obs) => {
      if (entries.some((e) => e.isIntersecting)) {
        obs.disconnect();
        showMorePosts();
      }
    });
    moreObserver.observe(moreBtn);
  }
}

type ActiveInlineVideo = {
  video: HTMLVideoElement;
  cancel: () => void;
  host: HTMLElement | null;
  restore?: () => void;
};
let activeVideoLightboxClose: (() => void) | null = null;
const activeInlineVideos = new Set<ActiveInlineVideo>();

/** Silence and abort any video downloads/players outside `keepHost` (or the open lightbox if `keepLightbox`). */
function stopActiveVideos(opts?: { keepLightbox?: boolean; keepHost?: HTMLElement | null }) {
  if (!opts?.keepLightbox && activeVideoLightboxClose) {
    activeVideoLightboxClose();
  }
  for (const entry of Array.from(activeInlineVideos)) {
    if (opts?.keepHost && entry.host === opts.keepHost) continue;
    entry.cancel();
    entry.restore?.();
    activeInlineVideos.delete(entry);
  }
  const contentRootIds = ["feed-view", "single-post-body", "communities-modal", "media-modal", "user-profile-modal"];
  for (const id of contentRootIds) {
    const root = document.getElementById(id);
    if (!root || (opts?.keepHost && (opts.keepHost === root || opts.keepHost.contains(root)))) continue;
    root.querySelectorAll<HTMLVideoElement>("video").forEach((v) => {
      v.autoplay = false;
      try {
        v.pause();
      } catch {}
    });
  }
}

/**
 * Opens a video in a full-screen lightbox overlay instead of inside a grid tile.
 */
function playVideoFullscreen(uri: string) {
  stopActiveVideos();
  const box = document.createElement("div");
  box.className = "lightbox video-lightbox";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "video-lightbox-close";
  closeBtn.title = "Close video";
  closeBtn.setAttribute("aria-label", "Close video");
  closeBtn.textContent = "✕";
  const loading = document.createElement("div");
  loading.className = "lightbox-caption";
  loading.textContent = "Loading video…";
  box.appendChild(closeBtn);
  box.appendChild(loading);
  let closed = false;
  let cancelVideo: () => void = () => {};
  const close = () => {
    if (closed) return;
    closed = true;
    cancelVideo();
    if (activeVideoLightboxClose === close) activeVideoLightboxClose = null;
    box.querySelectorAll("video").forEach((v) => {
      v.autoplay = false;
      try {
        v.pause();
        v.removeAttribute("src");
        v.load();
      } catch {}
    });
    box.remove();
    document.removeEventListener("keydown", onKey);
    syncBackBridge();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") close();
  };
  const onClick = (e: MouseEvent) => {
    if (e.target === box) close();
  };
  closeBtn.addEventListener("click", close);
  const { done, cancel } = playVideo(
    uri,
    (h) => freenet.getMedia(h),
    (doneN, total) => {
      if (closed || !box.isConnected) return;
      loading.textContent = `Loading video… ${doneN}/${total} pieces`;
    },
    (v) => {
      if (closed || !box.isConnected) {
        cancel();
        return;
      }
      loading.remove();
      v.classList.add("lightbox-video");
      box.appendChild(v);
    }
  );
  cancelVideo = cancel;
  void done.then((ok) => {
    if (closed || !box.isConnected) return;
    if (!ok) {
      loading.textContent = "Video not found on this node yet. Try again.";
    }
  });
  activeVideoLightboxClose = close;
  box.addEventListener("click", onClick);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(box);
  syncBackBridge();
}

/**
 * Render the Moments gallery inside #media-modal with safety filters, category tabs, and rich media cards.
 */
function renderMediaGrid() {
  const gridContainer = document.getElementById("media-grid-container") as HTMLElement;
  if (!gridContainer) return;

  // Clicking a play button in the Moments grid opens the video in a full-screen overlay.
  if (!gridContainer.dataset.videoClickBound) {
    gridContainer.dataset.videoClickBound = "1";
    gridContainer.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".video-load");
      if (!btn) return;
      playVideoFullscreen(btn.dataset.video!);
    });
  }

  // Clear previous content
  gridContainer.innerHTML = "";
  if (currentMomentsFilter === "reels") {
    gridContainer.style.display = "none";
    const emptyEl = document.getElementById("media-empty");
    if (emptyEl) emptyEl.style.display = "none";
    reelsPlayer.show();
    return;
  }
  gridContainer.style.display = "";
  reelsPlayer.hide();

  const me = currentIdentity?.pubkey ?? "";
  const policy = getModerationPolicy();
  const nowMs = Date.now();
  const wot = getWebOfTrust();

  const safeMediaPosts = timelinePosts.filter((p) => {
    if (!p.media_uri) return false;
    if (policy.isPostHidden(p, { checkCommunity: true }) !== null) return false;
    if (p.author !== me && isFuture(p, nowMs)) return false;
    return true;
  });

  const mediaPosts = safeMediaPosts.filter((p) => {
    if (currentMomentsFilter === "photos") return !videoRef(p.media_uri);
    if (currentMomentsFilter === "videos") return !!videoRef(p.media_uri);
    if (currentMomentsFilter === "following") return p.author === me || wot.isTrusted(p.author);
    return true;
  });

  const countPill = document.getElementById("moments-count-pill");
  if (countPill) {
    countPill.textContent = `${mediaPosts.length} ${mediaPosts.length === 1 ? "moment" : "moments"}`;
  }

  if (mediaPosts.length === 0) {
    const emptyMsg = document.createElement("div");
    emptyMsg.className = "media-empty";
    const emptyTitle =
      currentMomentsFilter === "videos"
        ? "No videos shared yet"
        : currentMomentsFilter === "photos"
          ? "No photos shared yet"
          : currentMomentsFilter === "following"
            ? "No moments from people you follow yet"
            : "No moments shared yet";
    emptyMsg.innerHTML = `${renderIcon("image", { size: 32, className: "media-empty-icon" })}
      <div class="media-empty-title">${escapeHtml(emptyTitle)}</div>
      <div class="media-empty-sub">Share a photo above or switch filter to explore more visual stories on Freenet.</div>`;
    gridContainer.appendChild(emptyMsg);
    return;
  }

  // Render media items
  mediaPosts.slice(0, 48).forEach((post: Post) => {
    const uris = mediaUris(post.media_uri);
    const thumb = uris[0];
    const item = document.createElement("div");
    item.className = "media-item";
    item.dataset.postId = post.id;
    item.dataset.author = post.author;

    // Thumbnail: use the media observer to load Freenet media references
    const thumbWrap = document.createElement("div");
    thumbWrap.className = "uview-post-thumb";
    thumbWrap.dataset.postId = post.id;
    thumbWrap.dataset.author = post.author;
    const img = document.createElement("img");
    img.alt = "";
    img.className = "media-thumb";
    img.loading = "lazy";
    img.decoding = "async";
    const h = mediaRef(thumb);
    if (h) {
      img.dataset.media = h;
    } else {
      img.src = safeUrl(thumb);
    }
    img.onerror = () => { img.style.display = "none"; };
    thumbWrap.appendChild(img);

    // Video thumbnail: replace the still with the poster, add a play button.
    const vid = videoRef(post.media_uri);
    if (vid) {
      img.remove();
      if (vid.posterHash) {
        const posterImg = document.createElement("img");
        posterImg.className = "video-poster";
        posterImg.alt = "Video preview";
        posterImg.dataset.vposter = post.media_uri;
        thumbWrap.appendChild(posterImg);
      }
      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "video-load btn-icon-text";
      playBtn.innerHTML = "▶ <span>Play video</span>";
      playBtn.dataset.video = post.media_uri;
      thumbWrap.appendChild(playBtn);
    } else if (uris.length > 1) {
      const multiBadge = document.createElement("span");
      multiBadge.className = "media-multi-badge";
      multiBadge.textContent = `1/${uris.length}`;
      thumbWrap.appendChild(multiBadge);
    }

    // Like button: overlay on the thumbnail (top-right corner)
    const isLiked = !!post.likes?.[currentIdentity?.pubkey ?? ""]?.liked;
    const likeCount = likers(post).length;
    const likeBtn = document.createElement("button");
    likeBtn.className = "media-like-overlay" + (isLiked ? " liked" : "");
    likeBtn.type = "button";
    likeBtn.title = isLiked ? "Unlike this post" : "Like this post";
    likeBtn.innerHTML = `<svg class="icon-md" aria-hidden="true" viewBox="0 0 24 24" fill="${isLiked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
    <span class="like-count">${likeCount}</span>`;
    likeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void toggleLikeInGrid(likeBtn, post);
    });
    thumbWrap.appendChild(likeBtn);
    item.appendChild(thumbWrap);

    // Card footer info
    const info = document.createElement("div");
    info.className = "media-info";

    const authorRow = document.createElement("div");
    authorRow.className = "media-author-row";

    const authorBtn = document.createElement("button");
    authorBtn.type = "button";
    authorBtn.className = "media-author-trigger";
    authorBtn.title = `View ${getAuthorDisplayName(post.author)}'s profile`;
    authorBtn.innerHTML = `<img class="media-author-avatar" src="${escapeHtml(getAuthorAvatarUrl(post.author))}" alt="" loading="lazy" decoding="async" /><span class="media-author-name">${escapeHtml(getAuthorDisplayName(post.author))}</span>`;
    authorBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void openUserProfile(post.author);
    });
    authorRow.appendChild(authorBtn);

    const timeEl = document.createElement("span");
    timeEl.className = "media-time";
    timeEl.textContent = formatTimeAgo(post.timestamp);
    authorRow.appendChild(timeEl);
    info.appendChild(authorRow);

    const rawCaption = freenet.postEdit(post.author, post.id)?.caption ?? post.caption;
    const cleanCaption = plainMentions(rawCaption, getAuthorDisplayName).replace(/\s+/g, " ").trim();
    if (cleanCaption) {
      const captionEl = document.createElement("div");
      captionEl.className = "media-caption-snippet";
      captionEl.textContent = cleanCaption;
      info.appendChild(captionEl);
    }

    const footerBar = document.createElement("div");
    footerBar.className = "media-footer-bar";

    const TAG_RE = /#[a-zA-Z0-9_\u00C0-\u017F]+/;
    const tagMatch = rawCaption.match(TAG_RE);
    const tagText = tagMatch ? tagMatch[0] : "#" + (post.category || "moment");
    const category = document.createElement("span");
    category.className = "media-category";
    category.textContent = tagText;
    footerBar.appendChild(category);

    const commentCount = Object.keys(post.comments ?? {}).length;
    const action = document.createElement("button");
    action.type = "button";
    action.className = "media-actions";
    action.innerHTML = `${commentCount > 0 ? `<span class="media-comment-count">${renderIcon("messageCircle", { size: 12 })} ${commentCount}</span>` : ""}<span>View →</span>`;
    action.addEventListener("click", (e) => {
      e.stopPropagation();
      void showMyPost(post.id, post.author);
    });
    footerBar.appendChild(action);
    info.appendChild(footerBar);

    item.appendChild(info);
    gridContainer.appendChild(item);
  });

  // Start loading the media images
  showMedia(gridContainer);
}

/** Toggle a like from the Moments grid without leaving the grid. */
async function toggleLikeInGrid(btn: HTMLElement, post: Post) {
  if (!requireIdentity("like posts") || !currentIdentity) return;
  const identity = currentIdentity;
  const currentPost = timelinePosts.find((p) => p.id === post.id && p.author === post.author);
  const currentlyLiked = !!currentPost?.likes?.[identity.pubkey]?.liked;
  const newLiked = !currentlyLiked;
  // Optimistic update
  const optimisticPost: Post = { ...post, likes: { ...post.likes, [identity.pubkey]: { liked: newLiked, ts: Date.now(), sig: "" } } };
  const newCount = likers(optimisticPost).length;
  const heartIcon = btn.querySelector(".icon-md") as SVGSVGElement;
  const countSpan = btn.querySelector(".like-count")!;
  heartIcon.setAttribute("fill", newLiked ? "currentColor" : "none");
  countSpan.textContent = String(newCount);
  btn.classList.toggle("liked", newLiked);
  btn.title = newLiked ? "Unlike this post" : "Like this post";
  try {
    await freenet.toggleLike(identity, post.author, post.id);
    // Update the post in timelinePosts so the count stays correct
    const idx = timelinePosts.findIndex((p) => p.id === post.id && p.author === post.author);
    if (idx !== -1) {
      timelinePosts[idx] = { ...timelinePosts[idx], likes: { ...timelinePosts[idx].likes, [identity.pubkey]: { liked: newLiked, ts: Date.now(), sig: "" } } };
      Object.assign(post.likes, timelinePosts[idx].likes);
    }
  } catch (err) {
    // Revert on failure
    heartIcon.setAttribute("fill", currentlyLiked ? "currentColor" : "none");
    countSpan.textContent = String(likers(post).length);
    btn.classList.toggle("liked", currentlyLiked);
    btn.title = currentlyLiked ? "Unlike this post" : "Like this post";
    console.error("Failed to toggle like in grid:", err);
  }
}

let moreObserver: IntersectionObserver | undefined;
const CARD_CACHE_MAX = 250;
const cardCache = new Map<string, { sig: unknown[]; html: string }>();
/** Comments shown under a post until "Show all" is pressed; the posts where it was pressed. */
const COMMENTS_SHOWN = 3;
const expandedComments = new Set<string>();
const revealedUnproven = new Set<string>();
function cacheCard(id: string, entry: { sig: unknown[]; html: string }): void {
  if (cardCache.size >= CARD_CACHE_MAX) {
    const oldestKey = cardCache.keys().next().value;
    if (oldestKey) cardCache.delete(oldestKey);
  }
  cardCache.set(id, entry);
}

// ---- Events (TASK-009): formatted time, capacity and the RSVP bar on feed and Communities cards ----

const RSVP_LABELS: [RsvpStatus, string][] = [["going", "Going"], ["interested", "Interested"], ["not_going", "Not going"]];

function eventRsvpSummary(post: Post, cap?: number) {
  return rsvpSummary(freenet.eventRsvps(post.author, post.id), {
    me: currentIdentity?.pubkey,
    isHidden: isHiddenAuthor,
    isTrusted: (pk) => getWebOfTrust().isTrusted(pk),
    cap,
  });
}

/** What makes an event card's RSVP part look different: in the card cache signature. */
function eventCardSig(post: Post): string {
  if (post.category !== "event") return "";
  const s = eventRsvpSummary(post);
  return `${s.going}|${s.interested}|${s.notGoing}|${s.mine}|${s.avatars.join(",")}`;
}

/** When, where (masked if the reader wants), capacity and RSVP buttons of an event post. `cls` is the card's box class. */
function eventDetailsHtml(post: Post, caption: string, cls: string): string {
  if (post.category !== "event" || (!post.event_date && !post.location)) return "";
  const w = eventWindow(post, caption);
  const s = eventRsvpSummary(post, w?.cap);
  const when = w ? formatEventWhen(w, w.tz, readerTz) : post.event_date ?? "";
  const maskOn = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
  const location = post.location ? (maskOn ? maskProfanity(post.location) : post.location) : "";
  const pid = escapeHtml(post.id);
  const author = escapeHtml(post.author);
  const avatars = s.avatars
    .slice(0, 6)
    .map((pk) => `<img src="${safeUrl(getAuthorAvatarUrl(pk))}" alt="${escapeHtml(getAuthorDisplayName(pk))}" title="${escapeHtml(getAuthorDisplayName(pk))}" class="event-rsvp-avatar author-clickable" data-author="${escapeHtml(pk)}" loading="lazy" decoding="async" onerror="this.onerror=null; this.src='${generateDefaultAvatar(pk)}'" />`)
    .join("");
  const counts = { going: s.going, interested: s.interested, not_going: s.notGoing };
  const ended = !!w && (w.end?.getTime() ?? w.start.getTime()) < Date.now();
  return `
    <div class="${cls} event-details">
      ${when ? `<div class="btn-icon-text">${renderIcon("calendar", { className: "icon-xs" })} <span>${escapeHtml(when)}</span></div>` : ""}
      ${location ? `<div class="btn-icon-text">${renderIcon("mapPin", { className: "icon-xs" })} <span>${escapeHtml(location)}</span></div>` : ""}
      ${w?.cap ? `<div class="event-cap${s.full ? " is-full" : ""}">${s.full ? "Full" : "Capacity"}: ${s.going} / ${w.cap} going</div>` : ""}
      ${
        currentIdentity && !ended
          ? `<div class="event-rsvp" role="group" aria-label="RSVP">${RSVP_LABELS.map(
              ([st, label]) =>
                `<button type="button" class="btn-secondary btn-sm event-rsvp-btn${s.mine === st ? " active" : ""}" data-status="${st}" data-post-id="${pid}" data-author="${author}" aria-pressed="${s.mine === st}">${label} <span class="action-count">${counts[st]}</span></button>`,
            ).join("")}</div>`
          : ""
      }
      ${avatars ? `<div class="event-rsvp-avatars" aria-label="Attendees you trust">${avatars}</div>` : ""}
    </div>`;
}

// one listener for every card (feed, single post view, Communities): the RSVP is a signed entry in the host's reactions log
document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".event-rsvp-btn");
  if (!btn || !currentIdentity) return;
  const { postId, author, status } = btn.dataset;
  if (!postId || !author || !status || btn.classList.contains("active")) return;
  void withBusy(btn, "Saving…", async () => {
    try {
      await freenet.setRsvp(currentIdentity!, author, postId, status as RsvpStatus);
      redrawCard(postId);
      renderCommunitiesPage(); // no-op when Communities is closed
    } catch (err: any) {
      showToast("Could not save your RSVP: " + (err?.message || String(err)), "error");
    }
  });
});

/** Draw one card again from scratch (the feed otherwise reuses an unchanged card's DOM, editor included). */
function redrawCard(postId: string) {
  cardCache.delete(postId);
  document.getElementById(`card-${postId}`)?.remove(); // an identical html would keep the old node, editor and all
  renderTimeline();
  renderSinglePostIfOpen(postId);
}

/** Post translations made on this device this session, by "author:id"; shown under the original. */
const postTranslations = new Map<string, string>();
const TRANSLATING = "Translating on this device… (the first time downloads the language model)";

/** Translate a post's (or one of its comments') text on this device and show it under the original; pressed again, hide it. */
async function translatePostFromCard(btn: HTMLButtonElement) {
  const { postId, author, from, commentKey } = btn.dataset;
  const post = timelinePosts.find((p) => p.id === postId && p.author === author);
  const comment = commentKey ? post?.comments?.[commentKey] : undefined;
  const key = `${post?.author}:${post?.id}` + (commentKey ? `|${commentKey}` : "");
  if (!post || !from || (commentKey && !comment) || postTranslations.get(key) === "") return;
  if (postTranslations.delete(key)) return redrawCard(post.id);
  postTranslations.set(key, ""); // "" = in progress, so a redraw meanwhile keeps saying so
  redrawCard(post.id);
  try {
    const text = comment ? parseCommentReply(comment.text).text : (freenet.postEdit(post.author, post.id)?.caption ?? post.caption);
    postTranslations.set(key, await translateText(text, from, readerLang()));
  } catch (err: any) {
    postTranslations.delete(key);
    showToast("Could not translate: " + (err?.message || String(err)), "error");
  }
  redrawCard(post.id);
}

/** Personal data in what I am about to publish is asked about, not silently removed. False: I go back and edit. */
async function okToPublish(text: string): Promise<boolean> {
  const found = personalDataIn(text);
  return !found.length || await confirmDialog(`This contains: ${found.join(", ")}.\n\nEveryone who can read it will see it. Publish it as written?`);
}

/** Turn my post's caption into an editor: what it says now (the newest edit, or the original). */
function startEditPost(postId: string, cardEl?: HTMLElement | null) {
  const me = currentIdentity?.pubkey;
  const post = timelinePosts.find((p) => p.id === postId && p.author === me);
  if (!me || !post) return;
  const currentCaption = freenet.postEdit(me, postId)?.caption ?? post.caption;
  if (parseArticleCaption(currentCaption)) {
    closeSinglePostModal();
    closeRailPages(articlesModal);
    void loadArticlesPage().then((p) => p.openEdit(postId, me));
    return;
  }
  const content = (cardEl ?? document.getElementById(`card-${postId}`))?.querySelector(".gram-content");
  if (!content || content.querySelector(".edit-post-box")) return;
  const box = document.createElement("div");
  box.className = "edit-post-box";
  box.innerHTML = `<textarea class="composer-input edit-post-input" maxlength="4000" aria-label="Edit post"></textarea>
    <div class="edit-post-actions"><button type="button" class="btn-secondary btn-sm edit-post-cancel" data-post-id="${escapeHtml(postId)}">Cancel</button>
    <button type="button" class="btn-primary btn-sm edit-post-save" data-post-id="${escapeHtml(postId)}">Save</button></div>`;
  const input = box.querySelector("textarea")!;
  input.value = currentCaption;
  const shown = content.querySelector(".gram-caption");
  if (shown) shown.replaceWith(box);
  else content.prepend(box);
  input.focus();
}

async function saveEditPost(postId: string, cardEl?: HTMLElement | null) {
  const input = (cardEl ?? document.getElementById(`card-${postId}`))?.querySelector<HTMLTextAreaElement>(".edit-post-input");
  const text = input?.value.trim();
  if (!input || !text) return showToast("A post cannot be empty: delete it instead.", "warning");
  if (!(await okToPublish(text))) return;
  input.disabled = true;
  try {
    await freenet.editPost(postId, text);
    redrawCard(postId);
  } catch (err: any) {
    input.disabled = false;
    showToast("Could not save the edit: " + (err?.message || String(err)), "error");
  }
}

function showMorePosts() {
  visiblePosts += POSTS_PER_PAGE;
  renderTimeline();
}


const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[\w-]{1,100}$/;

/** The image attribute of a post's media: an image in its own contract is loaded when it nears the screen (showMedia). */
/** A post's image, or a swipeable carousel of its images. */
function postImagesHtml(uri: string): string {
  const list = mediaUris(uri);
  const imgs = list.map((u) => `<img ${mediaAttr(u)} alt="Post media" loading="lazy" decoding="async" onerror="this.style.display='none'" />`).join("");
  if (list.length < 2) return imgs;
  return `<div class="carousel"><div class="carousel-track">${imgs}</div><button type="button" class="carousel-nav prev" aria-label="Previous photo">\u2039</button><button type="button" class="carousel-nav next" aria-label="Next photo">\u203A</button><span class="carousel-count">1/${list.length}</span></div>`;
}

function mediaAttr(uri: string | undefined): string {
  const h = mediaRef(uri);
  return h ? `data-media="${h}"` : `src="${safeUrl(uri)}"`;
}

const mediaObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const img = e.target as HTMLImageElement;
      mediaObserver.unobserve(img);
      // not on the network yet: left empty, tried again on the next draw
      const get = (h: string) => freenet.getMedia(h);
      void (img.dataset.vposter ? videoPosterUrl(img.dataset.vposter, get) : mediaUrl(img.dataset.media!, get)).then((u) => u && (img.src = u));
    }
  },
  { rootMargin: "600px" }
);
/** Start loading the not yet shown images under `root`. */
function showMedia(root: ParentNode) {
  root.querySelectorAll<HTMLImageElement>("img[data-media]:not([src]), img[data-vposter]:not([src])").forEach((img) => mediaObserver.observe(img));
}

// ---- Linfa (linfa.ts): the plant on a profile, counted from the posts this node holds ----

/** Draw `pubkey`'s plant in `box`: their own posts and everything else this node sees, weighed by my web of trust. */
async function showLinfa(box: HTMLElement | null, pubkey: string) {
  if (!box) return;
  const [seen, feed] = await Promise.all([freenet.getExploreTimeline(currentIdentity), freenet.getFeed(pubkey)]);
  const posts = new Map<string, Post>();
  for (const p of [...seen, ...Object.values(feed.posts)]) posts.set(`${p.author}:${p.id}`, p);
  const wot = getWebOfTrust();
  const html = linfaPanel(pubkey, linfaOf([...posts.values()], pubkey, (k) => wot.trustTier(k)), pubkey === currentIdentity?.pubkey);
  if (box.dataset.linfa === html) return; // the same plant: it does not grow in again
  box.dataset.linfa = html;
  box.innerHTML = html;
}

// ---- Reposts (repost.ts): a post whose caption carries the permalink of the post it shares ----

/** What a repost card shows for the post it shares: the post, or why it is not shown. */
async function sharedPost(ref: RepostRef): Promise<Parameters<typeof repostBody>[0]> {
  const me = currentIdentity?.pubkey;
  const policy = getModerationPolicy();
  // what the reader hid stays hidden: a repost is no way around a blocklist or a report
  if (ref.author !== me && policy.isAuthorHidden(ref.author)) return "A post by someone hidden on this device.";
  if (ref.author !== me && policy.isTargetReported(`${ref.author}:${ref.id}`)) return "This post was reported and is hidden.";
  let post = timelinePosts.find((p) => p.id === ref.id && p.author === ref.author);
  if (!post) {
    post = (await freenet.getFeed(ref.author).catch(() => null))?.posts?.[ref.id];
    if (!post) {
      await freenet.refresh(ref.author, true).catch(() => {}); // a feed this node does not hold yet
      post = (await freenet.getFeed(ref.author).catch(() => null))?.posts?.[ref.id];
    }
  }
  if (!post) {
    const stored = localStorage.getItem(`freenet_feed_${ref.author}`) !== null;
    return GONE_MESSAGE[whyGone(stored ? await freenet.getFeed(ref.author) : null, ref.id)];
  }
  const hiddenReason = policy.isPostHidden(post);
  if (hiddenReason === "author") return "A post by someone hidden on this device.";
  if (hiddenReason === "reported") return "This post was reported and is hidden.";
  const caption = freenet.postEdit(ref.author, ref.id)?.caption ?? post.caption;
  const picture = post.media_uri && !videoRef(post.media_uri) ? mediaUris(post.media_uri)[0] : undefined;
  const inner = repostRef(caption);
  return {
    name: getAuthorDisplayName(ref.author),
    avatar: safeUrl(getAuthorAvatarUrl(ref.author)),
    time: formatTimeAgo(post.timestamp),
    // a repost of a repost names the inner one and goes no deeper
    textHtml: renderCaption(inner ? repostText(caption) : caption, getAuthorDisplayName) + (inner ? `<span class="repost-note repost-inner">\u21AA shares a post by ${escapeHtml(getAuthorDisplayName(inner.author))}</span>` : ""),
    mediaHtml: !post.media_uri
      ? ""
      : post.is_nsfw
        ? `<span class="repost-note">Sensitive media: open the post to see it.</span>`
        : picture
          ? `<img ${mediaAttr(picture)} alt="Post media" loading="lazy" decoding="async" onerror="this.style.display='none'" />`
          : `<span class="repost-note">\u25B6 Video: open the post to play it.</span>`,
  };
}

/** What each repost card last showed, so a card drawn again (a new like, "2m ago") does not blink back to "Loading". */
const repostSeen = new Map<string, string>();
/** Draw the shared post in each repost card under `root`. */
function fillReposts(root: ParentNode) {
  root.querySelectorAll<HTMLElement>(".repost-card:not([data-state])").forEach((card) => {
    card.dataset.state = "loading";
    const ref = { id: card.dataset.repostId!, author: card.dataset.repostAuthor! };
    const key = `${ref.author}:${ref.id}`;
    let shown = repostSeen.get(key);
    if (shown) {
      card.innerHTML = shown;
      showMedia(card);
    }
    void sharedPost(ref).then((v) => {
      const html = repostBody(v);
      repostSeen.set(key, html);
      card.dataset.state = typeof v === "string" ? "gone" : "ready";
      if (html === shown) return;
      card.innerHTML = shown = html;
      showMedia(card);
    });
  });
}

/** Open the post a repost card shares, as its permalink would. */
const openRepost = (card: HTMLElement) => void checkUrlPostHash(`#post=${card.dataset.repostId}&author=${card.dataset.repostAuthor}`);

/** The post waiting in the composer to be reposted with the next publish. */
let stagedRepost: RepostRef | null = null;
const composerRepost = document.getElementById("composer-repost") as HTMLElement;
function stageRepost(ref: RepostRef | null) {
  if (ref && !requireIdentity("repost")) return;
  // reposting a plain repost shares the post itself, not the repost of it
  const inner = ref && timelinePosts.find((p) => p.id === ref.id && p.author === ref.author);
  const innerCaption = inner ? (freenet.postEdit(inner.author, inner.id)?.caption ?? inner.caption) : "";
  stagedRepost = ref && innerCaption && !repostText(innerCaption) ? (repostRef(innerCaption) ?? ref) : ref;
  composerRepost.hidden = !stagedRepost;
  composerRepost.innerHTML = stagedRepost
    ? `<div class="composer-repost-head"><span>${renderIcon("repeat", { className: "icon-xs" })} Reposting: add your words above, or plant it as it is</span><button type="button" class="btn-secondary btn-sm" id="composer-repost-remove" aria-label="Do not repost">\u2715</button></div>${repostCard(repostLink("", stagedRepost))}`
    : "";
  if (!stagedRepost) return;
  fillReposts(composerRepost);
  postCaption.focus();
  postCaption.scrollIntoView({ behavior: "smooth", block: "center" });
}
composerRepost.addEventListener("click", (e) => {
  if ((e.target as Element).closest("#composer-repost-remove")) stageRepost(null);
});

async function handleFreenameLink(a: HTMLAnchorElement, e: Event): Promise<boolean> {
  const fnName = a.dataset.freenames || a.closest<HTMLElement>(".fn-card")?.dataset.freenames;
  if (!fnName) return false;
  if (a.dataset.resolved === "true" || a.closest<HTMLElement>(".fn-card")?.dataset.resolved === "true") return false;
  e.preventDefault();
  e.stopPropagation();
  try {
    const res = await freenet.resolveFreename(fnName);
    if (res?.target) {
      a.dataset.resolved = "true";
      const card = a.closest<HTMLElement>(".fn-card");
      if (card) {
        card.dataset.resolved = "true";
        const titleEl = card.querySelector<HTMLElement>(".fn-card-title");
        if (titleEl) titleEl.textContent = `Open site (${res.target.slice(0, 6)}\u2026${res.target.slice(-4)})`;
      }
      const origin = nodeOrigin();
      const subpath = (a.dataset.subpath || card?.dataset.subpath || "").replace(/^\//, "");
      const fullUrl = `${origin}/v1/contract/web/${res.target}/${subpath}`;
      a.href = fullUrl;
      a.title = `FreeNames: ${fnName} \u2192 ${res.target}`;
      const w = window.open(fullUrl, "_blank");
      if (w) w.opener = null;
      else goTo(fullUrl);
      return true;
    }
  } catch (err) {
    console.warn("FreeNames resolution failed:", err);
  }
  const fallback = a.href;
  const w = window.open(fallback, "_blank");
  if (w) w.opener = null;
  else goTo(fallback);
  return true;
}

function openPostLink(this: HTMLAnchorElement, e: Event) {
  e.stopPropagation();
  const fnName = this.dataset.freenames || this.closest<HTMLElement>(".fn-card")?.dataset.freenames;
  if (fnName && this.dataset.resolved !== "true" && this.closest<HTMLElement>(".fn-card")?.dataset.resolved !== "true") {
    void handleFreenameLink(this, e);
    return;
  }
  const href = this.getAttribute("href") || this.href;
  if (/(?:[?#&]invitation=|[#&]river_invite=|[#&]join_room=)/.test(href)) {
    e.preventDefault();
    if (userProfileModal && userProfileModal.style.display !== "none") {
      userProfileModal.style.display = "none";
    }
    if (communitiesModal && isOpen(communitiesModal)) {
      communitiesModal.style.display = "none";
    }
    void handleJoinFromInviteUrl(href);
    return;
  }
  if (/#(?:greenhouse|seed=)/i.test(href)) {
    try {
      const u = new URL(href, window.location.href);
      const ghHash = parseGreenhouseHash(u.hash);
      if (ghHash.isGreenhouse) {
        e.preventDefault();
        closeRailPages(greenhouseModal);
        greenhouseModal.style.display = "flex";
        document.body.classList.add("page-open");
        void openGreenhouse(ghHash.seedId);
        return;
      }
    } catch {}
  }
  if (/#board=[^&]+/.test(href)) {
    const u = new URL(href, window.location.href);
    const boardHash = parseBoardHash(u.hash);
    if (boardHash?.owner) {
      e.preventDefault();
      void openUserProfile(boardHash.owner, "boards");
      return;
    }
  }
  if (/#post=[^&]+/.test(href)) {
    e.preventDefault();
    try {
      const u = new URL(href, window.location.href);
      const hash = u.hash ? u.hash.substring(1) : "";
      const params = new URLSearchParams(hash);
      const postId = params.get("post");
      const author = params.get("author") || undefined;
      if (postId) {
        void showMyPost(postId, author);
        return;
      }
    } catch {}
  }
  const userMatch = /#(?:user|wall)=([0-9a-f]{64})/i.exec(href);
  if (userMatch) {
    e.preventDefault();
    void openUserProfile(userMatch[1].toLowerCase());
    return;
  }
  if (openExternalViaNative(this.href)) {
    e.preventDefault();
    return;
  }
  if (window.parent === window) return; // normal page: the browser follows the link
  e.preventDefault();
  const w = window.open(this.href, "_blank"); // not "noopener": that always returns null, and null is how we notice a blocked popup
  if (w) w.opener = null;
  else goTo(this.href);
}

// an open post menu closes on a click elsewhere or on Escape
const closePostMenus = (keep?: Element | null) =>
  document.querySelectorAll<HTMLDetailsElement>("details.post-more[open]").forEach((d) => {
    if (d !== keep) {
      d.open = false;
      d.closest(".gram-card")?.classList.remove("menu-open");
    }
  });
document.addEventListener("click", (e) => closePostMenus((e.target as Element).closest("details.post-more")));
document.addEventListener("keydown", (e) => e.key === "Escape" && closePostMenus());
// toggle does not bubble: capture intercepts whenever a menu opens or closes (by click, keyboard or script)
document.addEventListener(
  "toggle",
  (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.matches?.("details.post-more")) {
      const d = target as HTMLDetailsElement;
      d.closest(".gram-card")?.classList.toggle("menu-open", d.open);
      if (!d.open) flushDeferredTimelineRender();
    }
  },
  true
);

/** The icon that stands for a post's kind next to the author's name. */
const CATEGORY_ICON: Record<string, IconName> = { thought: "messageCircle", moment: "camera", event: "calendar" };

/** One step for Back to undo. A browser that refuses history entries in the sandboxed page must not break what opened. */
function pushBackStep(step: "page" | "thread" | "drawer" | "reels") {
  try {
    history.pushState({ radica: step }, "");
  } catch {}
}

// One set of delegated listeners per post-card container (used for both the main feed and Single Post View).
function bindPostCardListeners(container: HTMLElement) {
  // scroll does not bubble: caught on the way down
  container.addEventListener(
    "scroll",
    (e) => {
      const track = e.target as HTMLElement;
      if (!track.classList?.contains("carousel-track")) return;
      const count = track.parentElement!.querySelector(".carousel-count")!;
      count.textContent = `${Math.round(track.scrollLeft / track.clientWidth) + 1}/${track.children.length}`;
    },
    true
  );
  container.addEventListener("click", async (e) => {
    const t = e.target as Element;
    const hit = <T extends HTMLElement = HTMLElement>(sel: string) => t.closest<T>(sel);
    let el: HTMLElement | null;
    if (t.closest(".post-more-menu button")) {
      const d = t.closest<HTMLDetailsElement>("details.post-more");
      if (d) {
        d.open = false;
        d.closest(".gram-card")?.classList.remove("menu-open");
      }
    }
    if ((el = hit(".open-single-post-trigger, .open-single-post-btn"))) {
      e.stopPropagation();
      const pid = el.dataset.postId;
      const auth = el.dataset.author;
      if (pid && auth) void openSinglePostModal(pid, auth);
    } else if ((el = hit(".btn-reveal-nsfw, .nsfw-overlay"))) {
      e.stopPropagation();
      el.closest(".gram-media")?.classList.toggle("revealed"); // NSFW reveal toggle (scoped so feed & single view do not collide)
    } else if ((el = hit(".carousel-nav"))) {
      const track = el.parentElement!.querySelector(".carousel-track")!;
      track.scrollBy({ left: (el.classList.contains("prev") ? -1 : 1) * track.clientWidth, behavior: "smooth" });
    } else if ((el = hit(".video-load"))) {
      // In the Moments grid the tile is small and crops; play full-screen there instead.
      if (el.closest(".media-grid")) {
        playVideoFullscreen((el as HTMLButtonElement).dataset.video!);
        return;
      }
      // Fetched only on click: a video is many MB, and nothing is downloaded the reader did not ask for.
      const btn = el as HTMLButtonElement;
      const host = btn.closest<HTMLElement>("#feed-view, #single-post-body, #communities-modal, #user-profile-modal");
      btn.disabled = true;
      btn.textContent = "Loading video…";
      let got = { done: 0, total: 0, missing: 0 };
      let entryCancelled = false;
      const onProgress = (done: number, total: number, missing: number) => {
        if (entryCancelled || !btn.isConnected) return;
        got = { done, total, missing };
        btn.textContent = `Loading video… ${done}/${total} pieces`;
      };
      const missingText = () =>
        // total 0: not even the list of pieces (the manifest) arrived
        got.total ? `${got.missing} of ${got.total} pieces not found on this node yet. Try again` : "Video not found on this node yet. Try again";
      const poster = btn.parentElement?.querySelector<HTMLImageElement>(".video-poster");
      let entryRef: ActiveInlineVideo | null = null;
      const { video, done, cancel } = playVideo(btn.dataset.video!, (h) => freenet.getMedia(h), onProgress, (v) => {
        if (entryCancelled || !btn.isConnected || (host && host.offsetParent === null)) {
          entryRef?.cancel();
          if (entryRef) activeInlineVideos.delete(entryRef);
          return;
        }
        // shown as soon as it can play: with the first pieces when it streams, else once whole
        v.poster = poster?.src ?? "";
        poster?.remove();
        btn.replaceWith(v);
      });
      entryRef = {
        video,
        host,
        cancel: () => {
          entryCancelled = true;
          cancel();
        },
        restore: () => {
          if (btn.isConnected) {
            btn.disabled = false;
            btn.innerHTML = "\u25B6 <span>Play video</span>";
          }
        },
      };
      activeInlineVideos.add(entryRef);
      void done.then((ok) => {
        if (entryRef) activeInlineVideos.delete(entryRef);
        if (entryCancelled) return;
        if (ok) return;
        // shown early but nothing playable came (not streamable, and pieces missing): a greyed player at 0:00 helps
        // nobody, so the Play button comes back with what is missing
        if (!btn.isConnected && video.readyState === 0) {
          video.replaceWith(btn);
          if (poster) btn.before(poster);
        }
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = missingText();
        } else showToast(`The video stopped: ${missingText()}`, "warning"); // it streamed, then pieces were missing
      });
    } else if ((el = hit(".gram-author-badges .gram-trust-badge[title], .gram-author-sub .gram-trust-badge[title]"))) {
      e.stopPropagation();
      const tip = el.getAttribute("title");
      if (tip) showToast(tip, "info");
    } else if ((el = hit(".clickable-hashtag"))) {
      e.stopPropagation();
      closeSinglePostModal();
      setTagFilter(el.dataset.tag!);
    } else if ((el = hit(".community-link"))) {
      e.stopPropagation();
      const cId = el.dataset.community!;
      const found = allCommunities.find((c) => c.id === cId || c.slug === cId);
      if (found) {
        closeSinglePostModal();
        selectCommunity(found);
      }
    } else if ((el = hit<HTMLAnchorElement>(".post-link, .fn-card-inner"))) {
      // links in posts: open in a new tab; the sandboxed page may not be allowed to, so fall back to the shell
      openPostLink.call(el as HTMLAnchorElement, e);
    } else if ((el = hit(".talk-btn"))) {
      if (!requireIdentity("send a direct message")) return;
      closeSinglePostModal();
      openChatWithPeer(el.dataset.author!);
    } else if ((el = hit(".hide-user-btn"))) {
      const author = el.dataset.author!;
      if (!(await confirmDialog(`Hide all posts from ${getAuthorDisplayName(author)} on this device?\n\nYou can unhide them from Blocklists or from their profile.`, { danger: true }))) return;
      setUserHidden(author, true);
      renderTimeline();
      if (blocklistsModal.style.display === "flex") renderBlocklists();
    } else if ((el = hit(".mod-report-flag"))) {
      closeSinglePostModal();
      paintModButton();
      showBlocklistTab("moderation");
      blocklistsModal.style.display = "flex";
      renderModDashboard();
    } else if ((el = hit(".report-post-btn"))) {
      void reportPostFromCard(el);
    } else if ((el = hit(".share-post-btn"))) {
      void openSharePostModal(el.dataset.postId!, el.dataset.author!);
    } else if ((el = hit(".repost-btn"))) {
      closeSinglePostModal();
      stageRepost({ id: el.dataset.postId!, author: el.dataset.author! });
    } else if ((el = hit(".comment-del-btn"))) {
      void deleteCommentFromCard(el);
    } else if ((el = hit(".comment-like-btn"))) {
      void toggleCommentLikeFromButton(el);
    } else if ((el = hit(".mod-delete-btn"))) {
      void modDeleteFromCard(el);
    } else if ((el = hit(".global-remove-btn"))) {
      const post = timelinePosts.find((p) => p.id === el!.dataset.postId && p.author === el!.dataset.author);
      if (post && (await confirmDialog("Remove this post for everyone who follows Radica's moderation? Its picture or video is hidden wherever it is posted again. You can undo it in Blocklists.", { danger: true })))
        void globalRemove(post.author, post.id, postMediaHash(post));
    } else if ((el = hit(".comment-remove-btn"))) {
      if (await confirmDialog("Remove this comment for everyone who follows Radica's moderation? You can undo it in Blocklists.", { danger: true }))
        void globalRemove(el.dataset.commentAuthor!, el.dataset.commentId!);
    } else if ((el = hit(".btn-reveal-wot"))) {
      const pid = el.dataset.postId;
      if (pid) {
        revealedWotPosts.add(pid);
        scheduleRenderTimeline();
      }
    } else if ((el = hit(".delete-post-btn"))) {
      void deletePostFromCard(el);
    } else if ((el = hit(".board-item-chip"))) {
      const pid = el.dataset.postId;
      const auth = el.dataset.author;
      if (pid) {
        closeSinglePostModal();
        void showMyPost(pid, auth);
      }
    } else if ((el = hit(".board-copy-link-btn"))) {
      const bid = el.dataset.boardId;
      const own = el.dataset.owner;
      if (bid && own) {
        const url = `${window.location.origin}${window.location.pathname}${boardPermalink(own, bid)}`;
        void navigator.clipboard.writeText(url).then(
          () => showToast("Board link copied!", "info"),
          () => showToast("Copy failed", "error"),
        );
      }
    } else if ((el = hit(".save-post-btn"))) {
      if (!requireIdentity("save posts")) return;
      const post = timelinePosts.find((p) => p.id === el!.dataset.postId && p.author === el!.dataset.author);
      if (post && currentIdentity) {
        showToast(toggleSaved(currentIdentity.pubkey, post) ? "Saved: find it under Saved." : "Removed from Saved.", "info");
        if (currentFeedScope === "saved") void reloadPosts();
        else redrawCard(post.id);
        void updateMyPostsAndScopeCounts();
      }
    } else if ((el = hit(".show-unproven-comments"))) {
      revealedUnproven.add(el.dataset.postId!);
      redrawCard(el.dataset.postId!);
    } else if ((el = hit(".show-all-comments"))) {
      expandedComments.add(el.dataset.postId!);
      redrawCard(el.dataset.postId!);
    } else if ((el = hit(".translate-btn"))) {
      void translatePostFromCard(el as HTMLButtonElement);
    } else if ((el = hit(".edit-post-btn"))) {
      startEditPost(el.dataset.postId!, el.closest<HTMLElement>(".gram-card"));
    } else if ((el = hit(".edit-post-save"))) {
      void saveEditPost(el.dataset.postId!, el.closest<HTMLElement>(".gram-card"));
    } else if ((el = hit(".edit-post-cancel"))) {
      redrawCard(el.dataset.postId!);
    } else if ((el = hit(".comment-count-btn"))) {
      el.closest(".gram-card")?.querySelector<HTMLTextAreaElement>("textarea.comment-input")?.focus();
    } else if ((el = hit(".dislike-btn"))) {
      void toggleDislikeFromCard(el);
    } else if ((el = hit(".like-btn"))) {
      void toggleLikeFromCard(el);
    } else if ((el = hit(".load-more .btn-secondary, #load-more-btn"))) {
      showMorePosts();
    } else if ((el = hit(".author-clickable"))) {
      openUserProfile(el.dataset.author!);
    } else if ((el = hit(".comment-btn-file"))) {
      if (!requireIdentity("comment on posts")) return;
      const fileInput = el.closest(".comment-form")?.querySelector<HTMLInputElement>(".comment-file-input");
      fileInput?.click();
    } else if ((el = hit(".comment-btn-gif"))) {
      if (!requireIdentity("comment on posts")) return;
      const pid = el.dataset.postId;
      if (pid) {
        openGifPicker({
          onSelect: (url) => {
            stageCommentUrl(pid, url);
          },
        });
      }
    } else if ((el = hit(".comment-staging-remove"))) {
      const pid = el.dataset.postId;
      if (pid) {
        removeStagedCommentMedia(pid);
      }
    } else if ((el = hit(".repost-card")) && !t.closest("a")) {
      closeSinglePostModal();
      openRepost(el); // the shared post opens; a link inside it keeps its own click
    }
  });
  container.addEventListener("keydown", (e) => {
    const card = e.target as HTMLElement;
    if (e.key === "Enter" && card.classList?.contains("repost-card")) {
      closeSinglePostModal();
      openRepost(card);
    }
  });

  container.addEventListener("change", (e) => {
    const input = (e.target as Element).closest<HTMLInputElement>(".comment-file-input");
    if (!input || !input.files?.[0]) return;
    if (!requireIdentity("comment on posts")) {
      input.value = "";
      return;
    }
    const form = input.closest<HTMLFormElement>(".comment-form");
    const postId = form?.dataset.postId;
    if (postId) {
      void stageCommentFile(postId, input.files[0]);
      input.value = "";
    }
  });

  container.addEventListener("paste", (e) => {
    const input = (e.target as Element).closest<HTMLTextAreaElement>(".comment-input");
    if (!input) return;
    const form = input.closest<HTMLFormElement>(".comment-form");
    const postId = form?.dataset.postId;
    if (!postId) return;

    const files = e.clipboardData?.files;
    if (files && files.length > 0 && files[0].type.startsWith("image/")) {
      e.preventDefault();
      if (!requireIdentity("comment on posts")) return;
      void stageCommentFile(postId, files[0]);
      return;
    }
    const text = e.clipboardData?.getData("text/plain")?.trim();
    if (
      text &&
      (/^https?:\/\/.+\.(?:gif|png|jpe?g|webp)(?:\?.*)?$/i.test(text) ||
        /^https?:\/\/(?:media\d*\.giphy\.com|media\.tenor\.com)\/.+/i.test(text))
    ) {
      e.preventDefault();
      if (!requireIdentity("comment on posts")) return;
      stageCommentUrl(postId, text);
    }
  });

  // a comment box: Enter sends, Shift+Enter starts a new line; the box grows with its lines
  container.addEventListener("keydown", (e) => {
    const box = (e.target as Element).closest<HTMLTextAreaElement>("textarea.comment-input");
    if (!box || e.key !== "Enter" || e.shiftKey || e.isComposing || e.defaultPrevented) return;
    e.preventDefault();
    box.form?.requestSubmit();
  });
  container.addEventListener("input", (e) => {
    const box = (e.target as Element).closest<HTMLTextAreaElement>("textarea.comment-input");
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  });

  container.addEventListener("dragover", (e) => {
    const form = (e.target as Element).closest<HTMLFormElement>(".comment-form");
    if (!form) return;
    e.preventDefault();
  });

  container.addEventListener("drop", (e) => {
    const form = (e.target as Element).closest<HTMLFormElement>(".comment-form");
    if (!form) return;
    const postId = form.dataset.postId;
    if (!postId) return;
    const files = e.dataTransfer?.files;
    if (files && files.length > 0 && files[0].type.startsWith("image/")) {
      e.preventDefault();
      if (!requireIdentity("comment on posts")) return;
      void stageCommentFile(postId, files[0]);
    }
  });

  container.addEventListener("submit", (e) => {
    const form = (e.target as Element).closest<HTMLFormElement>(".comment-form");
    if (!form) return;
    e.preventDefault();
    void submitCommentFromCard(form);
  });
}

function paintCommentLikeButton(btn: HTMLElement, likers: string[], isLiked: boolean) {
  btn.classList.toggle("liked", isLiked);
  const heart = renderIcon(isLiked ? "heartFilled" : "heart", { className: "icon-xs", ariaLabel: isLiked ? "Liked" : "Like" });
  const countHtml = likers.length > 0 ? `<span class="comment-like-count">${likers.length}</span>` : "";
  btn.innerHTML = `<span class="comment-heart">${heart}</span>${countHtml}`;
  const names = likers.map(getAuthorDisplayName).join(", ");
  btn.title = likers.length > 0 ? `Liked by ${names}` : "Like comment";
}

async function toggleCommentLikeFromButton(btn: HTMLElement) {
  if (!requireIdentity("like comments") || !currentIdentity) return;
  const identity = currentIdentity;
  const { postId, author, commentKey, commentAuthor } = btn.dataset as {
    postId: string;
    author: string;
    commentKey: string;
    commentAuthor: string;
  };
  if (!postId || !author || !commentKey) return;

  const idx = timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? timelinePosts[idx] : undefined;
  const comment = post?.comments[commentKey];
  const commentText = comment?.text || "";

  const currentLikers = freenet.commentLikers(author, postId, commentKey);
  const wasLiked = currentLikers.includes(identity.pubkey);
  const nextLiked = !wasLiked;

  const optimisticLikers = nextLiked
    ? [...currentLikers.filter((k) => k !== identity.pubkey), identity.pubkey]
    : currentLikers.filter((k) => k !== identity.pubkey);

  paintCommentLikeButton(btn, optimisticLikers, nextLiked);

  try {
    await freenet.toggleCommentLike(
      identity,
      author,
      postId,
      commentKey,
      commentAuthor,
      commentText
    );
  } catch (err) {
    console.error("Failed to toggle comment like:", err);
    showToast("Could not like comment.", "error");
    paintCommentLikeButton(btn, currentLikers, wasLiked);
  }
}

// ---- Editing one of my comments, in place: the draft lives here (not in the DOM), so a redraw of the feed keeps it ----
const editingComments = new Map<string, { draft: string; picks: Map<string, string>; replyTo: string | null }>(); // `${postId}|${commKey}`
const activeCommentReply = new Map<string, { key: string; author: string; snippet: string }>(); // postId -> parent comment
const collapsedCommentThreads = new Set<string>(); // `${postId}|${commKey}`
const editKeyOf = (postId: string, commKey: string) => `${postId}|${commKey}`;
const editingCommentsOf = (postId: string) => [...editingComments.keys()].filter((k) => k.startsWith(`${postId}|`)).join(",");

function collapsedKeysForPost(postId: string): Set<string> {
  const prefix = `${postId}|`;
  const out = new Set<string>();
  for (const k of collapsedCommentThreads) {
    if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
  }
  return out;
}

function commentThreadStateOf(postId: string): string {
  const r = activeCommentReply.get(postId)?.key ?? "";
  const collapsed = [...collapsedKeysForPost(postId)].sort().join(",");
  return `${r}|${collapsed}`;
}

function commentReplyBannerHtml(postId: string): string {
  const r = activeCommentReply.get(postId);
  if (!r) return "";
  const who = escapeHtml(getAuthorDisplayName(r.author));
  const snip = r.snippet ? `: "${escapeHtml(r.snippet)}"` : "";
  return `<div class="comment-reply-banner" data-post-id="${escapeHtml(postId)}"><span class="comment-reply-banner-text">Replying to <strong>${who}</strong>${snip}</span><button type="button" class="comment-reply-cancel" data-post-id="${escapeHtml(postId)}" title="Cancel reply" aria-label="Cancel reply">✕</button></div>`;
}

function commentEditBtnHtml(post: Pick<Post, "id" | "author">, commKey: string): string {
  return `<button type="button" class="comment-edit-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-key="${escapeHtml(commKey)}" title="Edit my comment" aria-label="Edit my comment">${renderIcon("edit", { className: "icon-xs" })}</button>`;
}

/** The editor in place of a comment's text, while I edit it; undefined otherwise. */
function commentEditorHtml(post: Post, commKey: string): string | undefined {
  const e = editingComments.get(editKeyOf(post.id, commKey));
  if (!e) return undefined;
  const attrs = `data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-key="${escapeHtml(commKey)}"`;
  return `<span class="comment-editing"><textarea class="comment-edit-input" rows="2" ${attrs} aria-label="Edit your comment">${escapeHtml(e.draft)}</textarea><span class="comment-edit-actions"><button type="button" class="btn-primary btn-sm comment-edit-save" ${attrs}>Save</button><button type="button" class="btn-secondary btn-sm comment-edit-cancel" ${attrs}>Cancel</button></span></span>`;
}

function redrawAfterCommentEdit(postId: string): void {
  redrawCard(postId);
  renderSinglePostIfOpen(postId);
  if (isOpen(communitiesModal)) renderCommunitiesPage();
}

document.addEventListener("input", (e) => {
  const box = (e.target as Element).closest<HTMLTextAreaElement>("textarea.comment-edit-input");
  const ed = box && editingComments.get(editKeyOf(box.dataset.postId!, box.dataset.key!));
  if (ed) ed.draft = box!.value;
});

document.addEventListener("click", (e) => {
  const replyBtn = (e.target as Element).closest<HTMLElement>(".comment-reply-btn");
  if (replyBtn) {
    if (!requireIdentity("reply to comments")) return;
    const postId = replyBtn.dataset.postId;
    const author = replyBtn.dataset.author;
    const replyTo = replyBtn.dataset.replyTo;
    const replyAuthor = replyBtn.dataset.replyAuthor;
    if (!postId || !replyTo || !replyAuthor) return;
    const scope = replyBtn.closest(".gram-card, .reddit-post-card");
    const postObj = timelinePosts.find((p) => p.id === postId && (!author || p.author === author));
    const raw = postObj?.comments[replyTo]?.text ?? "";
    const parsed = parseCommentReply(raw).text.replace(/\s+/g, " ").trim();
    const snippet = parsed.length > 72 ? `${parsed.slice(0, 72)}…` : parsed;
    activeCommentReply.set(postId, { key: replyTo, author: replyAuthor, snippet });
    redrawAfterCommentEdit(postId);
    const updatedScope = (scope && document.contains(scope) ? scope : null)
      ?? document.querySelector(`.gram-card[data-post-id="${CSS.escape(postId)}"]`)
      ?? document.querySelector(`.comment-form[data-post-id="${CSS.escape(postId)}"]`);
    updatedScope?.querySelector<HTMLTextAreaElement>(".comment-input")?.focus();
    return;
  }
  const cancelReply = (e.target as Element).closest<HTMLElement>(".comment-reply-cancel");
  if (cancelReply) {
    const postId = cancelReply.dataset.postId;
    if (postId && activeCommentReply.delete(postId)) redrawAfterCommentEdit(postId);
    return;
  }
  const toggleThread = (e.target as Element).closest<HTMLElement>(".comment-thread-toggle");
  if (toggleThread) {
    const postId = toggleThread.dataset.postId;
    const key = toggleThread.dataset.key;
    if (!postId || !key) return;
    const tk = editKeyOf(postId, key);
    if (collapsedCommentThreads.has(tk)) collapsedCommentThreads.delete(tk);
    else collapsedCommentThreads.add(tk);
    redrawAfterCommentEdit(postId);
  }
});

document.addEventListener("click", async (e) => {
  const btn = (e.target as Element).closest<HTMLElement>(".comment-edit-btn, .comment-edit-save, .comment-edit-cancel");
  if (!btn || !currentIdentity) return;
  const { postId, author, key } = btn.dataset as { postId: string; author: string; key: string };
  const ek = editKeyOf(postId, key);
  if (btn.classList.contains("comment-edit-btn")) {
    const c = timelinePosts.find((p) => p.id === postId && p.author === author)?.comments[key] ?? (await freenet.getFeed(author)).posts[postId]?.comments[key];
    if (!c) return;
    // mentions are stored as keys: edit them as names, and turn them back into the same keys on save; strip reply metadata so edits stay in-thread
    const picks = new Map<string, string>();
    const parsed = parseCommentReply(c.text);
    const draft = parsed.text.replace(/@([0-9a-f]{64})\b/g, (_, pk: string) => {
      const name = getAuthorDisplayName(pk);
      picks.set(name, pk);
      return `@${name}`;
    });
    editingComments.set(ek, { draft, picks, replyTo: parsed.replyTo });
    redrawAfterCommentEdit(postId);
    document.querySelector<HTMLTextAreaElement>(`textarea.comment-edit-input[data-post-id="${CSS.escape(postId)}"][data-key="${CSS.escape(key)}"]`)?.focus();
    return;
  }
  if (btn.classList.contains("comment-edit-cancel")) {
    editingComments.delete(ek);
    redrawAfterCommentEdit(postId);
    return;
  }
  const ed = editingComments.get(ek);
  const box = btn.closest(".comment-editing")?.querySelector<HTMLTextAreaElement>("textarea.comment-edit-input");
  if (!ed || !box) return;
  const text = box.value.trim();
  if (!text) return void showToast("A comment cannot be empty: use ✕ to delete it.", "warning");
  if (!(await okToPublish(text))) return;
  const editedBody = namesToKeys(withMentionKeys(box, text), ed.picks);
  const finalText = withCommentReply(editedBody, ed.replyTo);
  try {
    const ok = await withBusy(btn, "Saving…", () => freenet.editComment(currentIdentity!, author, postId, key, finalText));
    if (!ok) return void showToast("Could not edit the comment.", "error");
    editingComments.delete(ek);
    const post = timelinePosts.find((p) => p.id === postId && p.author === author);
    if (post?.comments[key]) post.comments = { ...post.comments, [key]: { ...post.comments[key], text: finalText } };
    redrawAfterCommentEdit(postId);
  } catch (err: any) {
    showToast(`Could not edit the comment: ${err.message || err}`, "error");
  }
});

async function deleteCommentFromCard(btn: HTMLElement) {
  if (!currentIdentity || !(await confirmDialog("Delete this comment?", { danger: true }))) return;
  const { postId, author, key } = btn.dataset as { postId: string; author: string; key: string };
  const idx = timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? timelinePosts[idx] : undefined;
  const old = post?.comments[key];
  if (post && old) {
    // ponytail: clone post in timelinePosts so freenet.feedCache is not mutated before freenet.deleteComment reads old.text
    timelinePosts[idx] = { ...post, comments: { ...post.comments, [key]: { ...old, text: "" } } };
    renderTimeline();
    renderSinglePostIfOpen(postId);
  }
  const ok = await freenet.deleteComment(currentIdentity, author, postId, key).catch(() => false);
  if (!ok) {
    showToast("Could not delete the comment.", "error");
    if (post && old && idx !== -1) {
      timelinePosts[idx] = post;
      renderTimeline();
      renderSinglePostIfOpen(postId);
    }
  }
}

/** Emergency moderation of the public timeline: a report on my blocklist, which everyone following the maintainer's follows. */
async function globalRemove(author: string, id: string, media?: string | null) {
  try {
    await refreshAllGlobalModLogs();
    if (!(await guardDuplicateModeration(`${author}:${id}`, "remove"))) {
      if (isOpen(blocklistsModal) && paneModeration?.style.display !== "none") renderModDashboard();
      renderTimeline();
      return;
    }
    await freenet.reportPost(author, id, "Removed by Radica's moderators", media);
    notifyOtherGlobalMods(author, id, "removed");
    showToast("Removed for everyone who follows Radica's moderation.", "info");
  } catch (e) {
    showToast(`Could not remove it: ${(e as Error).message}`, "error");
  }
  renderTimeline();
  renderSinglePostIfOpen(id);
}

async function modDeleteFromCard(btn: HTMLElement) {
  const commId = btn.dataset.commId || activeCommunity?.id;
  const targetComm = allCommunities.find((c) => c.id === commId) || activeCommunity;
  if (!currentIdentity || !targetComm) return;
  const postId = btn.dataset.postId!;
  const author = btn.dataset.author!;
  if (!(await confirmDialog(`Moderator Action: Remove this post from r/${targetComm.slug}?`, { danger: true }))) return;

  const res = await freenet.modDeletePost(currentIdentity, targetComm.id, postId, author);
  showToast(res.msg, res.success ? "info" : "error");
  if (res.success) {
    if (!targetComm.deleted_post_ids.includes(postId)) {
      targetComm.deleted_post_ids.push(postId);
    }
    renderTimeline();
    renderSinglePostIfOpen(postId);
  }
}

async function deletePostFromCard(btn: HTMLElement) {
  const postId = btn.dataset.postId!;
  if (!(await confirmDialog("Are you sure you want to delete this post from Freenet?", { danger: true }))) return;
  if (!currentIdentity) return;

  const prev = [...timelinePosts];
  timelinePosts = timelinePosts.filter((p) => p.id !== postId);
  if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
  renderSinglePostIfOpen(postId);
  const card = document.getElementById(`card-${postId}`);
  if (card) {
    card.style.transition = "opacity 0.2s, transform 0.2s";
    card.style.opacity = "0";
    card.style.transform = "scale(0.98)";
    setTimeout(() => card.remove(), 200);
  } else {
    renderTimeline();
  }

  freenet.deletePost(currentIdentity, postId).catch((err) => {
    console.error("Failed to delete post:", err);
    showToast("Could not delete post from Freenet.", "error");
    timelinePosts = prev;
    renderTimeline();
    renderSinglePostIfOpen(postId);
  });
}

function paintCardLikeButtons(postId: string, count: number, isLiked: boolean): void {
  const icon = isLiked ? renderIcon("heartFilled", { className: "icon-sm", ariaLabel: "Liked" }) : renderIcon("heart", { className: "icon-sm", ariaLabel: "Like" });
  const html = `<span>${icon}</span> <span><span class="action-count">${count}</span><span class="action-label"> ${count === 1 ? "Like" : "Likes"}</span></span>`;
  document.querySelectorAll<HTMLButtonElement>(`.like-btn[data-post-id="${CSS.escape(postId)}"]`).forEach((b) => {
    b.classList.toggle("liked", isLiked);
    b.innerHTML = html;
  });
}

function paintCardDislikeButtons(postId: string, count: number, isDisliked: boolean): void {
  const icon = isDisliked ? renderIcon("thumbsDownFilled", { className: "icon-sm", ariaLabel: "Disliked" }) : renderIcon("thumbsDown", { className: "icon-sm", ariaLabel: "Dislike" });
  const html = `<span>${icon}</span> <span><span class="action-count">${count}</span><span class="action-label"> ${count === 1 ? "Dislike" : "Dislikes"}</span></span>`;
  document.querySelectorAll<HTMLButtonElement>(`.dislike-btn[data-post-id="${CSS.escape(postId)}"]`).forEach((b) => {
    b.classList.toggle("disliked", isDisliked);
    b.innerHTML = html;
  });
}

async function toggleLikeFromCard(target: HTMLElement) {
  if (!requireIdentity("like posts") || !currentIdentity) return;
  const postId = target.dataset.postId!;
  const author = target.dataset.author!;
  const identity = currentIdentity;

  const idx = timelinePosts.findIndex((p) => p.id === postId);
  if (idx === -1) return;
  const post = timelinePosts[idx];

  const currentlyLiked = !!post.likes?.[identity.pubkey]?.liked;
  const newLiked = !currentlyLiked;
  // ponytail: clone post in timelinePosts so freenet.feedCache is not mutated before freenet.toggleLike reads current liked state
  const optimisticPost: Post = { ...post, likes: { ...post.likes, [identity.pubkey]: { liked: newLiked, ts: Date.now(), sig: "" } } };
  timelinePosts[idx] = optimisticPost;

  paintCardLikeButtons(postId, likers(optimisticPost).length, newLiked);

  // Mutual exclusivity: if liking, remove any existing dislike
  const curDislikers = freenet.postDislikers(author, postId);
  if (newLiked && curDislikers.includes(identity.pubkey)) {
    const nextDislikers = curDislikers.filter((k) => k !== identity.pubkey);
    paintCardDislikeButtons(postId, nextDislikers.length, false);
    void freenet.toggleDislike(identity, author, postId).catch((err) => console.error("Failed to undislike on like:", err));
  }

  paintReactionsBy(optimisticPost);
  updateNotificationsBadge();
  if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();

  freenet.toggleLike(identity, author, postId).catch((err) => {
    console.error("Failed to toggle like:", err);
    const curIdx = timelinePosts.findIndex((p) => p.id === postId);
    if (curIdx !== -1) timelinePosts[curIdx] = post;
    paintCardLikeButtons(postId, likers(post).length, currentlyLiked);
    paintReactionsBy(post);
    updateNotificationsBadge();
    if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
  });
}

async function toggleDislikeFromCard(btn: HTMLElement) {
  if (!requireIdentity("dislike posts") || !currentIdentity) return;
  const postId = btn.dataset.postId!;
  const author = btn.dataset.author!;
  const identity = currentIdentity;

  const curDislikers = freenet.postDislikers(author, postId);
  const currentlyDisliked = curDislikers.includes(identity.pubkey);
  const newDisliked = !currentlyDisliked;

  const idx = timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? timelinePosts[idx] : undefined;

  // Mutual exclusivity: if disliking, remove any existing like
  const currentlyLiked = !!post?.likes?.[identity.pubkey]?.liked;
  let optimisticPost = post;
  if (newDisliked && currentlyLiked && post) {
    optimisticPost = { ...post, likes: { ...post.likes, [identity.pubkey]: { liked: false, ts: Date.now(), sig: "" } } };
    timelinePosts[idx] = optimisticPost;
    paintCardLikeButtons(postId, likers(optimisticPost).length, false);
    void freenet.toggleLike(identity, author, postId).catch((err) => console.error("Failed to unlike on dislike:", err));
  }

  const nextDislikers = newDisliked
    ? [...curDislikers.filter((k) => k !== identity.pubkey), identity.pubkey]
    : curDislikers.filter((k) => k !== identity.pubkey);

  paintCardDislikeButtons(postId, nextDislikers.length, newDisliked);
  if (optimisticPost) paintReactionsBy(optimisticPost);
  if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();

  freenet.toggleDislike(identity, author, postId).catch((err) => {
    console.error("Failed to toggle dislike:", err);
    renderTimeline();
  });
}

/** Report a post: it goes on my public blocklist (hidden for me and whoever trusts my list) and, in a community, its
 *  owner and moderators get a notification that opens it. */
function hideAuthorWithToast(pubkey: string): void {
  if (!pubkey || pubkey === currentIdentity?.pubkey) return;
  setUserHidden(pubkey, true);
  scheduleRenderTimeline();
  showToast(`Hidden ${getAuthorDisplayName(pubkey)} on this device.`, "info");
}

async function reportContentTarget(author: string, postId: string, opts?: { label?: string }): Promise<void> {
  if (!requireIdentity("report content")) return;
  const post = timelinePosts.find((p) => p.id === postId && p.author === author);
  const comm = post?.community_id ? allCommunities.find((c) => c.id === post.community_id || c.slug === post.community_id) : undefined;
  const targetDesc = opts?.label ? `"${opts.label}" by ${getAuthorDisplayName(author)}` : `this post by ${getAuthorDisplayName(author)}`;
  const reason = (await promptDialog(
    `Report ${targetDesc}?\n\nWhy (spam, abuse, illegal content…)? It is hidden for you and for whoever trusts your blocklist; ${comm ? `moderators of r/${comm.slug}` : "Radica's maintainer and moderators"} are notified.`
  ));
  if (reason === null) return;
  try {
    await submitContentReport({
      author,
      targetId: postId,
      reason,
      mediaHash: post ? postMediaHash(post) : null,
      community: comm,
      reporterPubkey: currentIdentity?.pubkey || "",
      authorDisplayName: getAuthorDisplayName(author),
      logs: freenet,
      sink: freenet,
      defaultCurator: DEFAULT_CURATOR,
    });
    updateBlocklistsBadge();
    showToast(opts?.label ? "Content reported." : "Post reported.");
  } catch (err: any) {
    showToast(`Could not report: ${err?.message || err}`, "error");
  }
  renderTimeline();
  renderSinglePostIfOpen(postId);
}

async function reportPostFromCard(el: HTMLElement) {
  await reportContentTarget(el.dataset.author!, el.dataset.postId!);
}

/** "Liked by A, B · Disliked by X": the names open the reactor's profile. */
function reactionsByHtml(post: Post): string {
  const likeKeys = likers(post);
  const dislikeKeys = freenet.postDislikers(post.author, post.id);
  const parts: string[] = [];
  const wot = getWebOfTrust();

  if (likeKeys.length) {
    const names = likeKeys
      .slice(0, 3)
      .map((k) => `<span class="author-clickable" data-author="${escapeHtml(k)}">${escapeHtml(getAuthorDisplayName(k))}</span>`)
      .join(", ");
    parts.push(`Liked by ${names}${likeKeys.length > 3 ? ` and ${likeKeys.length - 3} more` : ""}`);
  }

  if (dislikeKeys.length) {
    const names = dislikeKeys
      .slice(0, 3)
      .map((k) => {
        const isTrusted = wot.isTrusted(k);
        const name = escapeHtml(getAuthorDisplayName(k));
        return `<span class="author-clickable${isTrusted ? " wot-trusted" : ""}" data-author="${escapeHtml(k)}" title="${isTrusted ? "In your Web-of-Trust" : ""}">${name}${isTrusted ? ` ${renderIcon("shield", { className: "icon-xs" })}` : ""}</span>`;
      })
      .join(", ");
    parts.push(`Disliked by ${names}${dislikeKeys.length > 3 ? ` and ${dislikeKeys.length - 3} more` : ""}`);
  }

  return parts.join(" · ");
}
function paintReactionsBy(post: Post): void {
  const html = reactionsByHtml(post);
  document.querySelectorAll<HTMLElement>(`.liked-by[data-post-id="${CSS.escape(post.id)}"]`).forEach((el) => {
    el.innerHTML = html;
  });
}

async function submitCommentFromCard(target: HTMLFormElement) {
  if (!requireIdentity("comment on posts") || !currentIdentity) return;
  const postId = target.dataset.postId!;
  const author = target.dataset.author!;
  const input = target.querySelector(".comment-input") as HTMLTextAreaElement;
  const text = input.value.trim();
  const identity = currentIdentity;
  const staged = stagedCommentMedia.get(postId);
  if (!text && !staged) return;
  if (text && !(await okToPublish(text))) return;

  const now = Date.now();
  if (now - lastCommentTime < COMMENT_COOLDOWN_MS) {
    return;
  }

  const submitBtn = target.querySelector<HTMLButtonElement>(".comment-submit-btn");
  const originalBtnHtml = submitBtn?.innerHTML ?? "Send";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Sending…";
  }

  let mediaMarkdown = "";
  try {
    if (staged) {
      if (staged.type === "file" && staged.file) {
        if (staged.file.type === "image/gif") {
          const arrayBuf = await staged.file.arrayBuffer();
          const bytes = new Uint8Array(arrayBuf);
          const hash = await freenet.putMedia(bytes);
          keepMedia(hash, bytes);
          mediaMarkdown = `![image](radica-media:${hash})`;
        } else {
          const compressedDataUri = await compressPostImageFile(staged.file, 1024, 0.8);
          const decoded = dataUrlBytes(compressedDataUri);
          if (decoded) {
            const hash = await freenet.putMedia(decoded);
            keepMedia(hash, decoded);
            mediaMarkdown = `![image](radica-media:${hash})`;
          } else {
            mediaMarkdown = `![image](${compressedDataUri})`;
          }
        }
      } else if (staged.type === "url" && staged.url) {
        mediaMarkdown = `![gif](${staged.url})`;
      }
    }
  } catch (err: any) {
    console.error("Failed to process comment media:", err);
    showToast("Failed to upload media: " + (err.message || String(err)), "error");
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHtml;
    }
    return;
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHtml;
    }
  }

  input.value = "";
  input.style.height = ""; // back to one line
  removeStagedCommentMedia(postId);
  lastCommentTime = now;
  const textWithKeys = withMentionKeys(input, text);
  const finalText = textWithKeys
    ? (mediaMarkdown ? `${textWithKeys} ${mediaMarkdown}` : textWithKeys)
    : mediaMarkdown;
  const replyTarget = activeCommentReply.get(postId);
  const storedText = withCommentReply(finalText, replyTarget?.key);
  if (replyTarget) {
    activeCommentReply.delete(postId);
    collapsedCommentThreads.delete(editKeyOf(postId, replyTarget.key));
  }

  const idx = timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? timelinePosts[idx] : undefined;
  const tempCommentId = `c_temp_${ now }`;
  const tempKey = `${identity.pubkey}:${tempCommentId}`;
  const visibleCommentCount = (p: Post) => Object.values(p.comments).filter((c) => c.text !== "").length;
  let optimisticPost = post;
  if (post && idx !== -1) {
    const optimisticComment: Comment = {
      id: tempCommentId,
      post_id: postId,
      author: identity.pubkey,
      text: storedText,
      timestamp: now,
      sig: "",
    };
    // ponytail: use "${author}:${id}" key matching contract & clone post so feedCache is not polluted with unsigned temp comment
    optimisticPost = { ...post, comments: { ...(post.comments || {}), [tempKey]: optimisticComment } };
    timelinePosts[idx] = optimisticPost;

    if (replyTarget) {
      redrawAfterCommentEdit(postId);
    } else {
      const cards = Array.from(document.querySelectorAll<HTMLElement>(`.gram-card[data-post-id="${CSS.escape(postId)}"]`));
      if (cards.length > 0) {
        const countHtml = `<span>${renderIcon("messageSquare", { className: "icon-sm" })}</span> <span><span class="action-count">${visibleCommentCount(optimisticPost)}</span><span class="action-label"> ${visibleCommentCount(optimisticPost) === 1 ? "Comment" : "Comments"}</span></span>`;
        const commentHtml = `<div class="comment-item" data-temp-comment="${escapeHtml(tempCommentId)}">
          <span class="comment-author author-clickable" data-author="${escapeHtml(identity.pubkey)}" style="cursor: pointer;" title="Persona: ${identity.pubkey}">${escapeHtml(getAuthorDisplayName(identity.pubkey))}:</span>
          <span class="comment-text">${renderComment(storedText, getAuthorDisplayName)}</span>
          <span class="comment-time" title="${escapeHtml(new Date(now).toLocaleString())}">${formatTimeAgo(now)}</span>
        </div>`;
        for (const card of cards) {
          const list = card.querySelector<HTMLElement>(".comments-list");
          if (list) {
            list.insertAdjacentHTML("beforeend", commentHtml);
            showMedia(list);
          }
          const countBtn = card.querySelector(".comment-count-btn");
          if (countBtn) countBtn.innerHTML = countHtml;
        }
      } else {
        renderTimeline();
      }
      if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
    }
    updateNotificationsBadge();
  }

  freenet.addComment(identity, author, postId, storedText, !vouchedForAll).then((realComment) => {
    if (optimisticPost) {
      const realKey = `${realComment.author}:${realComment.id}`;
      delete optimisticPost.comments[tempKey];
      optimisticPost.comments[realKey] = realComment;
      if (replyTarget) {
        redrawAfterCommentEdit(postId);
      } else {
        document.querySelectorAll<HTMLElement>(`.comment-item[data-temp-comment="${CSS.escape(tempCommentId)}"]`).forEach((el) => {
          el.removeAttribute("data-temp-comment");
          el.insertAdjacentHTML(
            "beforeend",
            `<button type="button" class="comment-reply-btn" data-post-id="${escapeHtml(postId)}" data-author="${escapeHtml(author)}" data-reply-to="${escapeHtml(realKey)}" data-reply-author="${escapeHtml(realComment.author)}" title="Reply to this comment">Reply</button>${commentEditBtnHtml({ id: postId, author }, realKey)}<button type="button" class="comment-del-btn" data-post-id="${escapeHtml(postId)}" data-author="${escapeHtml(author)}" data-key="${escapeHtml(realKey)}" title="Delete my comment" aria-label="Delete my comment">✕</button>`
          );
        });
        if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
      }
    }
  }).catch((err) => {
    console.error("Failed to add comment:", err);
    showToast("Could not post comment to Freenet.", "error");
    if (optimisticPost) {
      delete optimisticPost.comments[tempKey];
      if (replyTarget) {
        redrawAfterCommentEdit(postId);
      } else {
        document.querySelectorAll(`.comment-item[data-temp-comment="${CSS.escape(tempCommentId)}"]`).forEach((el) => el.remove());
        const countHtml = `<span>${renderIcon("messageSquare", { className: "icon-sm" })}</span> <span><span class="action-count">${visibleCommentCount(optimisticPost)}</span><span class="action-label"> ${visibleCommentCount(optimisticPost) === 1 ? "Comment" : "Comments"}</span></span>`;
        document.querySelectorAll<HTMLElement>(`.gram-card[data-post-id="${CSS.escape(postId)}"] .comment-count-btn`).forEach((countBtn) => {
          countBtn.innerHTML = countHtml;
        });
        if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
      }
    }
  });
}

bindPostCardListeners(postsContainer);

// Anti-Flood & Rate Limiting Controls
let lastPostTime = 0;
let recentPostTimestamps: number[] = [];
let recentPostContents: string[] = [];
const POST_COOLDOWN_MS = 2000; // 2s cooldown between consecutive posts
const MAX_POSTS_PER_MINUTE = 10; // Maximum 10 posts in 60s sliding window

let lastCommentTime = 0;
const COMMENT_COOLDOWN_MS = 1000; // 1s cooldown between comments

let lastChatSend: { time: number; text: string } | null = null;

let cooldownTimer: any = null;
let activeCooldownDurationMs = POST_COOLDOWN_MS;

function isPostInCooldown(): boolean {
  return cooldownTimer !== null || (Date.now() - lastPostTime < activeCooldownDurationMs && lastPostTime > 0);
}

function startPostCooldown(durationSeconds: number = 2) {
  activeCooldownDurationMs = durationSeconds * 1000;
  let remaining = durationSeconds;
  publishBtn.disabled = true;
  publishBtn.style.opacity = "0.7";
  publishBtn.style.cursor = "not-allowed";
  publishBtn.style.backgroundColor = "";
  publishBtn.style.borderColor = "";
  publishBtn.title = "Please wait a moment.";
  publishBtn.textContent = `⏳ (${remaining}s)`;

  if (cooldownTimer) clearInterval(cooldownTimer);

  cooldownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining > 0) {
      publishBtn.textContent = `⏳ (${remaining}s)`;
    } else {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
      if (!currentMediaNsfw) {
        resetPublishBtnState();
      }
    }
  }, 1000);
}

function resetPublishBtnState() {
  if (isPostInCooldown()) return;
  publishBtn.disabled = false;
  publishBtn.style.opacity = "";
  publishBtn.style.cursor = "";
  publishBtn.style.backgroundColor = "";
  publishBtn.style.borderColor = "";
  publishBtn.title = "";
  publishBtn.textContent = "Plant post";
}

function blockPublishBtnForNsfw(label: string, score: number) {
  currentMediaNsfw = true;
  publishBtn.disabled = true;
  publishBtn.style.opacity = "0.6";
  publishBtn.style.cursor = "not-allowed";
  publishBtn.style.backgroundColor = "#dc2626";
  publishBtn.style.borderColor = "#b91c1c";
  publishBtn.title = "Publishing blocked: Adult / explicit content detected.";
  publishBtn.textContent = "Publishing Prohibited";

  if (moderationStatus && moderationBadgeText) {
    moderationStatus.style.display = "flex";
    moderationStatus.style.background = "#fef2f2";
    moderationStatus.style.border = "1px solid #f87171";
    moderationBadgeText.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 4px; width: 100%;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <span style="color: #b91c1c; font-weight: 700; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px;">
            ${renderIcon("ban", { className: "icon-sm" })}
            <span>Adult Content Detected (${escapeHtml(label)}, confidence: ${(score * 100).toFixed(0)}%)</span>
          </span>
          <span style="background: #ef4444; color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 0.7rem; font-weight: 700;">BLOCKED</span>
        </div>
        <span style="color: #7f1d1d; font-size: 0.75rem; font-weight: normal;">Publishing adult or explicit content is strictly prohibited. Please remove the image to proceed.</span>
      </div>
    `;
  }
}

function setPublishBtnScanning() {
  publishBtn.disabled = true;
  publishBtn.style.opacity = "0.7";
  publishBtn.style.cursor = "not-allowed";
  publishBtn.textContent = "Moderation scan in progress...";

  if (moderationStatus && moderationBadgeText) {
    moderationStatus.style.display = "flex";
    moderationStatus.style.background = "var(--primary-soft)";
    moderationStatus.style.border = "1px solid var(--border)";
    moderationBadgeText.innerHTML = `<span style="color: var(--primary); font-weight: 600;">Scanning on-device with Desert Ant Moderator...</span>`;
  }
}

// Fail closed: if the on-device scan could not run, do not let the image through unchecked.
function blockPublishBtnForUnverified() {
  currentMediaNsfw = true;
  publishBtn.disabled = true;
  publishBtn.style.opacity = "0.6";
  publishBtn.style.cursor = "not-allowed";
  publishBtn.title = "Publishing blocked: the image could not be scanned.";

  if (moderationStatus && moderationBadgeText) {
    moderationStatus.style.display = "flex";
    moderationStatus.style.background = "#fffbeb";
    moderationStatus.style.border = "1px solid #fbbf24";
    moderationBadgeText.innerHTML = `<span style="color: #92400e; font-weight: 600; font-size: 0.8rem;">The on-device scanner is unavailable, so this image cannot be verified. Remove it or reload the app and try again.</span>`;
  }
}

function setMediaVerifiedSafe(score: number) {
  currentMediaNsfw = false;
  resetPublishBtnState();

  if (moderationStatus && moderationBadgeText) {
    moderationStatus.style.display = "flex";
    moderationStatus.style.background = "#f0fdf4";
    moderationStatus.style.border = "1px solid #86efac";
    moderationBadgeText.innerHTML = `<span style="color: #15803d; font-weight: 600; display: inline-flex; align-items: center; gap: 4px;">${renderIcon("shield", { className: "icon-xs" })} <span>Desert Ant Verified Safe (score: ${score})</span></span>`;
  }
}

function showScanResult(modRes: ImageModerationResult) {
  currentMediaNsfwScore = modRes.score;
  if (modRes.unverified) blockPublishBtnForUnverified();
  else if (modRes.score >= NSFW_BLOCK) blockPublishBtnForNsfw(modRes.label, modRes.score);
  else if (modRes.score >= NSFW_SENSITIVE) setMediaSensitive(modRes.score);
  else setMediaVerifiedSafe(modRes.score);
}

/** Possibly sensitive: posted marked NSFW (blurred until clicked) unless the author unticks the box: the scanner also
 *  flags pale furry animals. */
function setMediaSensitive(score: number) {
  currentMediaNsfw = false;
  resetPublishBtnState();
  if (moderationStatus && moderationBadgeText) {
    moderationStatus.style.display = "flex";
    moderationStatus.style.background = "#fffbeb";
    moderationStatus.style.border = "1px solid #fbbf24";
    moderationBadgeText.innerHTML = `<label style="color: #92400e; font-weight: 600; font-size: 0.8rem; display: inline-flex; align-items: center; gap: 6px; cursor: pointer;"><input type="checkbox" id="nsfw-mark" checked /> <span>Mark as sensitive: the image is blurred until clicked. The scanner rated it ${(score * 100).toFixed(0)}%; untick if it is not.</span></label>`;
  }
}

// File Picker for Moments with Desert Ant On-Device Scan
postFilePicker.addEventListener("change", async (e) => {
  const files = Array.from((e.target as HTMLInputElement).files ?? []);
  if (!files.length) return;

  setPublishBtnScanning();
  setExtraMedia([]);
  const video = files.find((f) => classifyMomentFile(f) === "video");
  if (video) return void stageVideo(video);
  const images = files.filter((f) => classifyMomentFile(f) === "image");
  if (!images.length) {
    showToast("Please choose a photo or video.", "warning");
    postFilePicker.value = "";
    resetPublishBtnState();
    return;
  }
  if (images.length > MAX_CAROUSEL) showToast(`Up to ${MAX_CAROUSEL} photos per post: the first ${MAX_CAROUSEL} are kept.`, "warning");
  const picked = images.slice(0, MAX_CAROUSEL);

  try {
    // Compress and downscale Moment images to lightweight web format (~2-4 KB)
    const compressed = await Promise.all(picked.map((f) => compressPostImageFile(f)));
    postMediaUrl.value = compressed[0];
    imagePreview.src = compressed[0];
    setExtraMedia(compressed.slice(1));
    imagePreviewContainer.style.display = "flex";

    // one at a time: the scanner model is heavy; the worst result stands for the whole post
    const scans: ImageModerationResult[] = [];
    for (const f of picked) scans.push(await analyzeImageFile(f));
    showScanResult(scans.find((s) => s.unverified) ?? scans.reduce((a, b) => (b.score > a.score ? b : a)));
  } catch (err) {
    console.error("Failed to process image for Moment:", err);
    showToast("Failed to process image: " + ((err as Error)?.message || String(err)), "error");
    postFilePicker.value = "";
    resetPublishBtnState();
  }
});

let stagedPosterObjUrl = "";
function revokePosterUrl() {
  if (stagedPosterObjUrl) {
    URL.revokeObjectURL(stagedPosterObjUrl);
    stagedPosterObjUrl = "";
  }
}

/** Scan a video frame by frame (blocked: never encoded), then encode it for the post. */
async function stageVideo(file: File) {
  stagedVideo = null;
  stagedVideoPoster = null;
  revokePosterUrl();
  postMediaUrl.value = "";
  try {
    const { worst, poster, bytes, audioDropped } = await prepareVideo(file, analyzeImageFile, NSFW_BLOCK, (stage, p) => {
      if (moderationBadgeText) moderationBadgeText.textContent = stage === "scan" ? `Scanning video frames… ${Math.round(p * 100)}%` : `Encoding video… ${Math.round(p * 100)}%`;
    });
    if (poster) {
      stagedPosterObjUrl = URL.createObjectURL(poster);
      imagePreview.src = stagedPosterObjUrl;
      imagePreviewContainer.style.display = "flex";
    }
    stagedVideo = bytes ?? null;
    stagedVideoPoster = poster;
    showScanResult(worst);
    if (audioDropped) showToast("This browser could not encode the sound: the video will be posted without audio.", "warning");
  } catch (err: any) {
    console.error("Failed to process video for Moment:", err);
    showToast(err?.message || String(err), "error");
    clearImageBtn.click();
  }
}

// URL or Base64 pasted directly into Moment media field
postMediaUrl.addEventListener("change", async () => {
  const val = postMediaUrl.value.trim();
  if (!val) {
    clearImageBtn.click();
    return;
  }
  setPublishBtnScanning();
  setExtraMedia([]);

  try {
    const compressed = await compressPostImageFile(val);
    postMediaUrl.value = compressed;
    imagePreview.src = compressed;
    imagePreviewContainer.style.display = "flex";

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = async () => {
      showScanResult(await analyzeImageFile(img));
    };
    img.onerror = () => {
      resetPublishBtnState();
    };
    img.src = compressed;
  } catch {
    resetPublishBtnState();
  }
});

clearImageBtn.addEventListener("click", () => {
  postFilePicker.value = "";
  postMediaUrl.value = "";
  setExtraMedia([]);
  stagedVideo = null;
  stagedVideoPoster = null;
  revokePosterUrl();
  imagePreview.src = "";
  imagePreviewContainer.style.display = "none";
  if (moderationStatus) moderationStatus.style.display = "none";
  currentMediaNsfw = false;
  currentMediaNsfwScore = 0;
  if (nsfwManualToggle) nsfwManualToggle.checked = false;
  resetPublishBtnState();
});

const pollNet: PollNet = {
  get: (id) => freenet.appContract(id),
  put: (k, code, params, state) => freenet.putAppContract(k, code, params, state),
  update: (k, delta) => freenet.updateAppContract(k, delta),
};
const pollFields = document.getElementById("poll-fields") as HTMLElement;
const pollOptions = document.getElementById("poll-options") as HTMLTextAreaElement;
const pollMulti = document.getElementById("poll-multi") as HTMLInputElement;
document.getElementById("poll-toggle-btn")!.addEventListener("click", (e) => {
  const on = pollFields.hidden;
  pollFields.hidden = !on;
  (e.currentTarget as HTMLElement).classList.toggle("active", on);
  if (on) pollOptions.focus();
});
document.getElementById("poll-remove-btn")!.addEventListener("click", () => {
  pollOptions.value = "";
  pollMulti.checked = false;
  pollFields.hidden = true;
  document.getElementById("poll-toggle-btn")!.classList.remove("active");
});

// Composer Tab switching
document.querySelectorAll(".composer-tab").forEach((tab) => {
  tab.addEventListener("click", (e) => {
    document.querySelectorAll(".composer-tab").forEach((t) => t.classList.remove("active"));
    const btn = e.currentTarget as HTMLElement;
    btn.classList.add("active");
    activeComposerType = btn.dataset.type as PostCategory;

    const isEvent = activeComposerType === "event";
    // the Event tab reuses the Moment picker for one cover image (no video, no carousel)
    momentFields.style.display = activeComposerType === "moment" || isEvent ? "flex" : "none";
    eventFields.style.display = isEvent ? "flex" : "none";
    postFilePicker.accept = isEvent ? "image/*" : "image/*,video/*";
    postFilePicker.multiple = !isEvent;
    if (isEvent && (stagedVideo || extraMedia.length)) clearImageBtn.click();
    if (isEvent) void populateEventRoomPicker();
  });
});

// Category filtering in Sidebar
function setCategory(cat: "all" | "poll" | PostCategory) {
  currentCategory = cat;
  document.querySelectorAll(".cat-btn").forEach((b) => {
    const btn = b as HTMLElement;
    if (btn.dataset.cat === cat) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });

  // Feeds & Categories are top-level views: clear community mode so posts are shown
  if (activeCommunity) {
    activeCommunity = null;
    communityHeaderBanner.style.display = "none";
    composerCommunitySelect.value = "";
    document.querySelectorAll(".comm-item").forEach((el) => el.classList.remove("active"));
  }

  // If clicking "All Posts", also clear any active hashtag filter and search query
  if (cat === "all") {
    if (activeTagFilter) {
      activeTagFilter = null;
      activeFilterBanner.style.display = "none";
    }
    if (searchQuery) {
      searchQuery = "";
      feedSearchInput.value = "";
    }
  }

  renderTimeline();
}

document.querySelectorAll(".cat-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    const target = e.currentTarget as HTMLElement;
    const cat = target.dataset.cat as "all" | "poll" | PostCategory;
    setCategory(cat);
  });
});

// Clicking brand logo resets all filters to default All Posts timeline
const brandLogo = document.querySelector(".brand") as HTMLElement | null;
if (brandLogo) {
  brandLogo.style.cursor = "pointer";
  brandLogo.addEventListener("click", () => {
    setCategory("all");
  });
}

// Phones: swipe a post to the left to mention its author in its comment box (as a chat message swipes right). Not on
// its photos (a carousel swipes there) nor from the screen's right edge (the system's Back gesture on some phones).
{
  let postSwipe: { card: HTMLElement; x: number; y: number; dx: number; phase: MessageSwipePhase } | null = null;
  const reset = (s: typeof postSwipe) => {
    if (s?.phase === "horizontal") {
      s.card.style.transform = "";
      s.card.style.willChange = "";
    }
  };
  document.addEventListener("touchstart", (e) => {
    const target = e.target as HTMLElement;
    const card = target.closest<HTMLElement>(".gram-card[data-author]");
    const t = e.touches[0];
    const blocked = target.closest(".carousel-track, .gram-media, video, audio, input, textarea, select, [contenteditable]");
    postSwipe = card && !blocked && e.touches.length === 1 && t.clientX < window.innerWidth - 24 ? { card, x: t.clientX, y: t.clientY, dx: 0, phase: "pending" } : null;
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!postSwipe) return;
    const step = resolveMessageSwipeStep({ phase: postSwipe.phase, dx: e.touches[0].clientX - postSwipe.x, dy: e.touches[0].clientY - postSwipe.y, dir: -1 });
    if (!step) {
      reset(postSwipe);
      postSwipe = null;
      return;
    }
    postSwipe.phase = step.phase;
    postSwipe.dx = step.offset;
    if (step.phase === "horizontal") {
      postSwipe.card.style.willChange = "transform";
      postSwipe.card.style.transform = `translateX(${-postSwipe.dx}px)`;
    }
  }, { passive: true });
  document.addEventListener("touchend", () => {
    const done = postSwipe;
    postSwipe = null;
    reset(done);
    if (!done || done.phase !== "horizontal" || done.dx < 60) return;
    const box = done.card.querySelector<HTMLTextAreaElement>("textarea.comment-input");
    if (!box || box.disabled) return;
    const author = done.card.dataset.author!;
    insertMention(box, { pubkey: author, name: getAuthorDisplayName(author) });
    box.dispatchEvent(new Event("input", { bubbles: true })); // grows the box and keeps the draft
    box.focus();
  }, { passive: true });
  document.addEventListener("touchcancel", () => {
    reset(postSwipe);
    postSwipe = null;
  }, { passive: true });
}

// Publish Post (optimistic)
publishBtn.addEventListener("click", async () => {
  if (!currentIdentity) return;

  // A poll: the caption is its question; publish the poll first, then the post carries its link
  if (!pollFields.hidden) {
    const question = postCaption.value.trim();
    const options = [...new Set(pollOptions.value.split("\n").map((o) => o.trim()).filter(Boolean))].slice(0, 20);
    if (!question || options.length < 2) return void showToast("A poll needs a question (the post text) and at least two options, one per line.", "warning");
    publishBtn.disabled = true;
    try {
      const link = await createPoll({ question: question.slice(0, 300), options: options.map((o) => o.slice(0, 200)), multi: pollMulti.checked }, pollNet, nodeOrigin());
      postCaption.value = `${question}\n\n${link}`;
      pollOptions.value = "";
      pollMulti.checked = false;
      pollFields.hidden = true;
      document.getElementById("poll-toggle-btn")!.classList.remove("active");
    } catch (e) {
      return void showToast(`Could not create the poll: ${e instanceof Error ? e.message : String(e)}`, "error");
    } finally {
      publishBtn.disabled = false;
    }
  }

  // 1. Strict zero-tolerance guard: do not allow publishing NSFW content
  if (currentMediaNsfw || currentMediaNsfwScore >= NSFW_BLOCK) {
    showToast("Publishing Prohibited: Media contains explicit or adult content.", "error");
    return;
  }

  // 1b. Check Community Trust rules if posting in a community
  const commId = composerCommunitySelect.value || (activeCommunity ? activeCommunity.id : undefined);
  if (commId) {
    const targetComm = allCommunities.find((c) => c.id === commId || c.slug === commId) || activeCommunity;
    if (targetComm && targetComm.require_trusted_to_post) {
      const isOwnerOrMod = targetComm.creator === currentIdentity.pubkey || targetComm.moderators.includes(currentIdentity.pubkey);
      const isTrusted = isOwnerOrMod || amVouched();
      if (!isTrusted) {
        showToast("This community lets only vouched members start threads: someone you trust must follow you, or support Radica. You can still comment!", "warning");
        return;
      }
    }
  }

  // 2. Anti-flood cooldown check (proportional: 2s for Trusted, 15s for Newcomer)
  const isTrustedAuthor = amVouched();
  const requiredCooldownMs = isTrustedAuthor ? POST_COOLDOWN_MS : 15000;
  const now = Date.now();
  const timeSinceLast = now - lastPostTime;
  if (lastPostTime > 0 && timeSinceLast < requiredCooldownMs) {
    const waitSec = Math.ceil((requiredCooldownMs - timeSinceLast) / 1000);
    showToast(`Please wait ${waitSec}s before publishing another post. (Anti-spam protection 🌱)`, "warning");
    return;
  }

  // 3. Sliding window rate limit check (max 10 posts per 60 seconds)
  recentPostTimestamps = recentPostTimestamps.filter((t) => now - t < 60000);
  if (recentPostTimestamps.length >= MAX_POSTS_PER_MINUTE) {
    showToast("Rate Limit Exceeded: Maximum 10 posts per minute to protect the network.", "warning");
    return;
  }

  const ownWords = postCaption.value.trim();
  if (!ownWords && !stagedRepost) {
    showToast("Please write something before publishing.", "warning");
    return;
  }
  // a repost carries the permalink of the post it shares after my own words (repost.ts)
  const caption = stagedRepost ? repostCaption(ownWords, repostLink(window.location.pathname, stagedRepost)) : ownWords;

  // 4. Duplicate content check (prevent spamming identical text)
  const normalizedCaption = caption.toLowerCase().replace(/\s+/g, " ");
  if (recentPostContents.includes(normalizedCaption)) {
    showToast("Duplicate Post Detected: You recently published this exact message.", "warning");
    return;
  }

  // 5. Personal data (email, phone…) is asked about; bad words are masked by each reader, if they choose
  // the event location is public too
  const location = activeComposerType === "event" ? postLocation.value.trim() : undefined; // read before the dialog: what is checked is what is published
  if (!(await okToPublish(location !== undefined ? `${ownWords}\n${location}` : ownWords))) return; // not the repost link: its keys look like phone numbers to the check
  const finalCaption = withMentionKeys(postCaption, caption); // after the check: a key looks like a phone number to it

  // Event: start in the chosen zone becomes a UTC instant (passes isCanonicalPost); end/tz/cap ride in the event line
  let eventDate: string | undefined;
  let eventCaption = finalCaption;
  if (activeComposerType === "event") {
    const tz = postEventTz.value || readerTz;
    const start = zonedToUtc(postEventDate.value, tz);
    if (isNaN(start.getTime())) {
      showToast("Please set when the event starts.", "warning");
      return;
    }
    let end: Date | undefined;
    if (postEventEnd.value) {
      end = zonedToUtc(postEventEnd.value, tz);
      if (isNaN(end.getTime()) || end <= start) {
        showToast("The event must end after it starts.", "warning");
        return;
      }
      if (end.getTime() - start.getTime() > 31 * 86_400_000) {
        showToast("An event can last at most 31 days.", "warning");
        return;
      }
    }
    const capRaw = postEventCap.value.trim();
    const cap = capRaw ? Number(capRaw) : undefined;
    if (cap !== undefined && !(Number.isInteger(cap) && cap >= 1 && cap <= 100_000)) {
      showToast("Capacity must be a whole number from 1 to 100000.", "warning");
      return;
    }
    const room = allPrivateRooms.find((r) => r.id === postEventRoom.value);
    const invite = room && !extractLinkedRoomIds(eventCaption).includes(room.id) ? await inviteLinkOf(room) : null;
    if (invite) eventCaption = `${eventCaption}\n${invite}`;
    eventCaption = withEventLine(eventCaption, { end: end?.toISOString(), tz, cap });
    eventDate = start.toISOString();
  }

  let mediaUri =
    activeComposerType === "moment"
      ? [postMediaUrl.value.trim(), ...extraMedia].filter(Boolean).join(" ")
      : activeComposerType === "event"
        ? postMediaUrl.value.trim() // cover: one image, scanned by the same picker (NSFW guard above)
        : undefined;
  if (activeComposerType === "moment" && stagedVideo) {
    // Published before the post: the post must name a video the network already has.
    const label = publishBtn.textContent;
    publishBtn.disabled = true;
    try {
      mediaUri = await publishVideo(stagedVideo, (b) => freenet.putMedia(b), (done, total) => (publishBtn.textContent = `Uploading video ${done}/${total}…`), stagedVideoPoster);
    } catch (err: any) {
      showToast("Failed to upload video: " + (err?.message || String(err)), "error");
      return;
    } finally {
      publishBtn.disabled = false;
      publishBtn.textContent = label;
    }
  }
  // Proof-of-Work computation for Tier 0 (newcomer) personas to protect against Sybil flood
  let powProof: PoWProof | undefined;
  // readers cover newcomers' posts without it, and only the wall and GhostKey make me no newcomer to every reader
  if (!vouchedForAll) {
    const origText = publishBtn.textContent;
    publishBtn.disabled = true;
    publishBtn.textContent = "⏳ Anti-bot PoW...";
    try {
      powProof = await solvePoW(currentIdentity.pubkey, now, POST_POW_BITS, "post", (attempts) => {
        if (attempts % 16384 === 0) {
          publishBtn.textContent = `⏳ PoW (${Math.round(attempts / 1000)}k)...`;
        }
      });
    } catch (e) {
      console.warn("PoW computation error:", e);
    } finally {
      publishBtn.textContent = origText;
    }
  }

  const markSensitive = currentMediaNsfwScore >= NSFW_SENSITIVE && (document.getElementById("nsfw-mark") as HTMLInputElement | null)?.checked !== false;
  // Optimistic post insertion
  const tempId = `post_${now}_${Math.random().toString(36).substring(2, 8)}`;
  const optimisticPost: Post = {
    id: tempId,
    author: currentIdentity.pubkey,
    category: activeComposerType,
    caption: eventCaption,
    community_id: commId,
    media_uri: mediaUri || undefined,
    location: location || undefined,
    event_date: eventDate || undefined,
    is_nsfw: markSensitive,
    timestamp: now,
    sig: "",
    likes: {},
    comments: {},
    nsfw_score: currentMediaNsfwScore,
    cert: currentIdentity.cert,
    pow: powProof,
  };

  // Record anti-flood timestamps & content
  lastPostTime = now;
  recentPostTimestamps.push(lastPostTime);
  recentPostContents.push(normalizedCaption);
  if (recentPostContents.length > 5) recentPostContents.shift();

  const mediaNsfwScore = currentMediaNsfwScore;
  timelinePosts.unshift(optimisticPost);
  postCaption.value = "";
  stageRepost(null);
  safeStorage.removeItem(draftKey(currentIdentity.pubkey));
  postMediaUrl.value = "";
  setExtraMedia([]);
  stagedVideo = null;
  stagedVideoPoster = null;
  revokePosterUrl();
  postLocation.value = "";
  postEventDate.value = postEventEnd.value = postEventCap.value = postEventRoom.value = "";
  imagePreview.src = "";
  imagePreviewContainer.style.display = "none";
  if (moderationStatus) moderationStatus.style.display = "none";
  currentMediaNsfw = false;
  currentMediaNsfwScore = 0;
  if (nsfwManualToggle) nsfwManualToggle.checked = false;
  renderTimeline();

  // Differentiated cooldown: 2s for Trusted personas, 15s for Tier 0
  startPostCooldown(isTrustedAuthor ? 2 : 15);

  // Background publish to Freenet network
  freenet.publishPost(
    currentIdentity,
    activeComposerType,
    eventCaption,
    mediaUri || undefined,
    location || undefined,
    eventDate || undefined,
    commId || undefined,
    markSensitive,
    mediaNsfwScore,
    powProof
  ).then((realPost) => {
    const idx = timelinePosts.findIndex((p) => p.id === tempId);
    if (idx !== -1) {
      timelinePosts[idx] = realPost;
      scheduleRenderTimeline(); // the card carries the real id: like and comment on it find their post
    }
  }).catch((err) => {
    console.error("Error publishing post in background:", err);
    showToast("Could not publish post to Freenet.", "error");
    timelinePosts = timelinePosts.filter((p) => p.id !== tempId);
    scheduleRenderTimeline();
    if (!currentMediaNsfw) {
      resetPublishBtnState();
    }
  });
});

// Profile Modal Interactions
const modalDirtyFields = new Set<string>();
let modalOpenGen = 0;
let freetunesAutoSuggested = false;

modalDeltaInput?.addEventListener("input", () => { modalDirtyFields.add("delta"); });
modalOrtoInput?.addEventListener("input", () => { modalDirtyFields.add("orto"); });
modalAsocialInput?.addEventListener("input", () => { modalDirtyFields.add("asocial"); });
modalFreetunesInput?.addEventListener("input", () => {
  modalDirtyFields.add("freetunes");
  freetunesAutoSuggested = false;
});
modalFhInput?.addEventListener("input", () => { modalDirtyFields.add("fh"); });
modalFreetreeInput?.addEventListener("input", () => { modalDirtyFields.add("freetree"); });
modalWallets?.addEventListener("input", (e) => {
  const kind = (e.target as HTMLElement).closest<HTMLInputElement>("input[data-wallet]")?.dataset.wallet;
  if (kind) modalDirtyFields.add(`wallet:${kind}`);
});

editProfileBtn.addEventListener("click", () => {
  if (!requireIdentity("edit your profile")) return;
  modalDirtyFields.clear();
  const gen = ++modalOpenGen;
  freetunesAutoSuggested = false;

  modalNameInput.value = currentProfile?.display_name || "";
  modalBioInput.value = currentProfile?.bio || "";
  if (modalBioInput) {
    modalBioInput.style.height = "auto";
    modalBioInput.style.height = `${Math.max(110, Math.min(320, modalBioInput.scrollHeight + 6))}px`;
  }
  const me = currentIdentity?.pubkey;
  if (modalHandleInput) modalHandleInput.value = (me && freenet.handleOf(me)) || "";
  if (modalHandleStatus) {
    const curH = me && freenet.handleOf(me);
    modalHandleStatus.textContent = curH ? `Registered active handle: @${curH}` : "No handle registered yet.";
  }
  if (!isMessengerMode()) {
    modalDeltaInput.value = (me && freenet.deltaSiteOf(me)) || "";
    fillWalletInputs(me ? freenet.walletsOf(me) : {});
    if (modalOrtoInput) modalOrtoInput.value = (me && freenet.ortoBlogOf(me)) || "";
    if (modalAsocialInput) modalAsocialInput.value = (me && freenet.asocialKeyOf(me)) || "";
    if (modalFreetunesInput) {
      const existing = (me && freenet.freetunesOf(me)) || "";
      if (existing) {
        modalFreetunesInput.value = existing;
      } else {
        modalFreetunesInput.value = "";
        const local = localFreetunesArtist();
        const localRels = localFreetunesReleases();
        if (localRels.length > 0) {
          modalFreetunesInput.value = localRels.map((r) => `#/r/${r.id}.${r.params}`).join(" ");
          freetunesAutoSuggested = true;
        } else if (local.artistHex) {
          modalFreetunesInput.value = `#/a/${local.artistHex}`;
          freetunesAutoSuggested = true;
        }
      }
    }
    if (modalFhInput) modalFhInput.value = (me && freenet.fhOf(me)) || "";
    if (modalFreetreeInput) modalFreetreeInput.value = (me && freenet.freetreeOf(me)) || "";

    if (me) {
      void freenet.refreshProfileExtras(me, { urgent: true }).then(() => {
        if (gen !== modalOpenGen || profileModal.style.display === "none") return;
        const touchedWallets = new Set(WALLET_KINDS.map((w) => w.kind).filter((k) => modalDirtyFields.has(`wallet:${k}`)));
        const curWallets = Object.fromEntries(walletInputs().map((i) => [i.dataset.wallet!, i.value]));
        const mergedWallets = mergeLoadedWalletInputs(curWallets, touchedWallets, freenet.walletsOf(me));
        walletInputs().forEach((i) => {
          const k = i.dataset.wallet as keyof Wallets;
          if (k && !touchedWallets.has(k)) i.value = mergedWallets[k] ?? "";
        });
        if (!modalDirtyFields.has("delta")) modalDeltaInput.value = freenet.deltaSiteOf(me) ?? "";
        if (modalOrtoInput && !modalDirtyFields.has("orto")) modalOrtoInput.value = freenet.ortoBlogOf(me) ?? "";
        if (modalAsocialInput && !modalDirtyFields.has("asocial")) modalAsocialInput.value = freenet.asocialKeyOf(me) ?? "";
        if (modalFhInput && !modalDirtyFields.has("fh")) modalFhInput.value = freenet.fhOf(me) ?? "";
        if (modalFreetreeInput && !modalDirtyFields.has("freetree")) modalFreetreeInput.value = freenet.freetreeOf(me) ?? "";
        if (modalFreetunesInput && !modalDirtyFields.has("freetunes")) {
          const loadedFt = freenet.freetunesOf(me);
          if (loadedFt || !freetunesAutoSuggested) {
            modalFreetunesInput.value = loadedFt ?? "";
            if (loadedFt) freetunesAutoSuggested = false;
          }
        }
        refreshOpenProfileExtrasUI();
      });
    }
  }

  modalAvatarInput.value = currentProfile?.avatar_url || "";
  const currentAvatar = currentProfile?.avatar_url || generateDefaultAvatar(currentIdentity?.pubkey || "radica");
  modalAvatarPreview.src = currentAvatar;
  profileModal.style.display = "flex";
});

modalAvatarFileInput.addEventListener("change", async () => {
  const file = modalAvatarFileInput.files?.[0];
  if (!file) return;
  try {
    const compressed = await compressAvatarFile(file);
    modalAvatarInput.value = compressed;
    modalAvatarPreview.src = compressed;
  } catch (err) {
    console.error("Failed to compress avatar file:", err);
    showToast("Could not process avatar image.", "error");
  }
});

modalAvatarResetBtn.addEventListener("click", () => {
  modalAvatarInput.value = "";
  modalAvatarFileInput.value = "";
  modalAvatarPreview.src = generateDefaultAvatar(currentIdentity?.pubkey || "radica");
});

modalAvatarInput.addEventListener("input", () => {
  const val = modalAvatarInput.value.trim();
  modalAvatarPreview.src = val || generateDefaultAvatar(currentIdentity?.pubkey || "radica");
});

modalBioInput.addEventListener("input", () => {
  modalBioInput.style.height = "auto";
  modalBioInput.style.height = `${Math.max(110, Math.min(320, modalBioInput.scrollHeight + 6))}px`;
});

modalAvatarPreview.onerror = () => {
  modalAvatarPreview.src = generateDefaultAvatar(currentIdentity?.pubkey || "radica");
};

modalCancelBtn.addEventListener("click", () => {
  profileModal.style.display = "none";
});
// phone page Back (index.html #profile-modal head) does what Cancel does
document.getElementById("profile-modal-back-btn")?.addEventListener("click", () => modalCancelBtn.click());

/** Show my newly saved profile everywhere, and tell the network. */
/** Render a user's profile bio with full Markdown formatting, preserved newlines/spaces, and clickable links. */
function setProfileBio(el: HTMLElement | null, rawBio: string | undefined, emptyText: string): void {
  if (!el) return;
  const normalized = rawBio?.replace(/\r\n?/g, "\n");
  if (!normalized || !normalized.trim()) {
    el.textContent = emptyText;
    el.classList.add("is-empty");
    return;
  }
  el.classList.remove("is-empty");
  el.innerHTML = renderCaption(normalized, getAuthorDisplayName);
}

function wireBioLinks(el: HTMLElement | null): void {
  el?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const link = target.closest<HTMLAnchorElement>("a.post-link");
    if (link) {
      openPostLink.call(link, e);
      return;
    }
    const mention = target.closest<HTMLElement>(".author-clickable");
    if (mention?.dataset.author) {
      e.preventDefault();
      openUserProfile(mention.dataset.author);
      return;
    }
    const tagEl = target.closest<HTMLElement>(".clickable-hashtag");
    if (tagEl?.dataset.tag) {
      e.preventDefault();
      showProfilePage(false);
      userProfileModal.style.display = "none";
      setTagFilter(tagEl.dataset.tag);
    }
  });
}

wireBioLinks(sidebarBio);
wireBioLinks(uviewBio);

function applyProfile(updated: ProfileInfo) {
  if (!currentIdentity) return;
  currentProfile = updated;
  sidebarName.textContent = updated.display_name;
  setProfileBio(sidebarBio, updated.bio, "No bio yet.");
  if (profilePage && !profilePage.hidden) {
    document.getElementById("pp-name")!.textContent = updated.display_name;
    setProfileBio(document.getElementById("pp-bio"), updated.bio, "No bio yet.");
    renderMyProfilePageWallets();
  }
  renderMyPohBadges();
  sidebarAvatar.src = composerAvatar.src = updated.avatar_url || generateDefaultAvatar(currentIdentity.pubkey);
  safeStorage.setItem(`radica_profile_${currentIdentity.pubkey}`, JSON.stringify(updated));
  freenet.knownPeers[currentIdentity.pubkey] = {
    display_name: updated.display_name,
    avatar_url: updated.avatar_url,
  };
  if (sidebarHandle && currentIdentity) {
    const myH = freenet.handleOf(currentIdentity.pubkey);
    sidebarHandle.textContent = myH ? `@${myH}` : `@${shortenKey(personaName(currentIdentity.pubkey))}`;
  }
  freenet.announceIdentity(currentIdentity, updated);
  renderTimeline();
  renderDiscoveredPeers();
}

modalHandleClaimBtn?.addEventListener("click", async () => {
  if (!currentIdentity) return;
  const val = modalHandleInput?.value.trim() || "";
  if (!val) {
    modalHandleClaimBtn.disabled = true;
    try {
      await freenet.releaseHandle(currentIdentity);
      if (modalHandleStatus) modalHandleStatus.textContent = "Handle released.";
      if (sidebarHandle) sidebarHandle.textContent = `@${shortenKey(personaName(currentIdentity.pubkey))}`;
      showToast("Handle released.", "info");
    } finally {
      modalHandleClaimBtn.disabled = false;
    }
    return;
  }
  modalHandleClaimBtn.disabled = true;
  try {
    const res = await freenet.claimHandle(currentIdentity, val);
    if (res.success) {
      const norm = normalizeHandle(val);
      if (modalHandleStatus) modalHandleStatus.textContent = `Registered active handle: @${norm}`;
      if (sidebarHandle) sidebarHandle.textContent = `@${norm}`;
      showToast(`Handle @${norm} registered!`, "info");
    } else {
      if (modalHandleStatus) modalHandleStatus.textContent = res.error || "Could not claim handle.";
      showToast(res.error || "Could not claim handle", "error");
    }
  } finally {
    modalHandleClaimBtn.disabled = false;
  }
});

modalSaveBtn.addEventListener("click", async () => {
  if (!currentIdentity) return;
  const messengerOnly = isMessengerMode();
  const me = currentIdentity.pubkey;
  const name = modalNameInput.value.trim() || `Persona @${shortenKey(personaName(me))}`;
  const bio = modalBioInput.value.trim();
  const avatar = modalAvatarInput.value.trim();
  let delta: string | null = null;
  let asocialKey: string | null = null;
  let walletFields: { kind: keyof Wallets; raw: string }[] = [];
  if (!messengerOnly) {
    const deltaRaw = modalDeltaInput.value.trim();
    delta = deltaRaw ? deltaPrefixOf(deltaRaw) : null;
    if (deltaRaw && !delta) return showToast("That is not a Delta site address: paste the address of your site in Delta.", "warning");
    const asocialRaw = modalAsocialInput?.value.trim() || "";
    asocialKey = asocialRaw ? asocialPersonOf(asocialRaw) : null;
    if (asocialRaw && !asocialKey) return showToast("That is not a valid Asocial key or profile link.", "warning");
    const existingSavedWallets = freenet.walletsOf(me);
    walletFields = walletInputs().map((i) => ({ kind: i.dataset.wallet as keyof Wallets, raw: i.value.trim() }));
    for (const f of walletFields) {
      if (!f.raw) continue;
      // Allow keeping an untouched legacy Monero 4… address while rejecting any new or edited primary address on save
      if (f.kind === "xmr" && !modalDirtyFields.has("wallet:xmr") && f.raw === (existingSavedWallets.xmr ?? "")) continue;
      const err = validateWalletForSave(f.kind, f.raw);
      if (err) return showToast(err, "warning");
    }
  }

  modalSaveBtn.disabled = true;
  modalSaveBtn.textContent = "Signing & Saving...";

  try {
    const updated = await freenet.updateProfile(currentIdentity, name, bio, avatar);

    const desiredHandle = modalHandleInput?.value.trim() || "";
    const currentHandle = freenet.handleOf(me) || "";
    if (desiredHandle !== currentHandle) {
      if (desiredHandle) {
        const hRes = await freenet.claimHandle(currentIdentity, desiredHandle);
        if (!hRes.success) {
          showToast(hRes.error || "Could not claim handle", "warning");
        } else {
          showToast(`Handle @${normalizeHandle(desiredHandle)} registered!`, "info");
        }
      } else {
        await freenet.releaseHandle(currentIdentity);
      }
    }
    if (!messengerOnly) {
      if (
        shouldPersistProfileField({
          dirty: modalDirtyFields.has("delta"),
          loaded: freenet.hasLoadedLog(`delta/${me}`),
          nextValue: delta ?? "",
          currentValue: freenet.deltaSiteOf(me) ?? "",
        })
      ) {
        await freenet.setDeltaSite(delta);
      }

      const existingWallets = freenet.walletsOf(me);
      const walletsLoaded = freenet.hasLoadedLog(`wallets/${me}`);
      const mergedWalletsRaw = Object.fromEntries(
        walletFields.map((f) => [
          f.kind,
          modalDirtyFields.has(`wallet:${f.kind}`) || walletsLoaded ? f.raw : (existingWallets[f.kind] ?? ""),
        ])
      );
      const wallets = cleanWallets(mergedWalletsRaw);
      if (
        JSON.stringify(wallets) !== JSON.stringify(existingWallets) &&
        (walletsLoaded || walletFields.some((f) => modalDirtyFields.has(`wallet:${f.kind}`)))
      ) {
        await freenet.setWallets(wallets);
      }

      const ortoRaw = modalOrtoInput?.value.trim() || "";
      if (
        shouldPersistProfileField({
          dirty: modalDirtyFields.has("orto"),
          loaded: freenet.hasLoadedLog(`orto/${me}`),
          nextValue: ortoRaw,
          currentValue: freenet.ortoBlogOf(me) || "",
        })
      ) {
        await freenet.setOrtoBlog(ortoRaw || null);
      }

      if (
        shouldPersistProfileField({
          dirty: modalDirtyFields.has("asocial"),
          loaded: freenet.hasLoadedLog(`asocial/${me}`),
          nextValue: asocialKey ?? "",
          currentValue: freenet.asocialKeyOf(me) || "",
        })
      ) {
        await freenet.setAsocialKey(asocialKey);
      }

      const ftRaw = modalFreetunesInput?.value.trim() || "";
      if (
        shouldPersistProfileField({
          dirty: modalDirtyFields.has("freetunes") || freetunesAutoSuggested,
          loaded: freenet.hasLoadedLog(`freetunes/${me}`),
          nextValue: ftRaw,
          currentValue: freenet.freetunesOf(me) || "",
        })
      ) {
        await freenet.setFreetunes(ftRaw || null);
        if (userProfileModal.style.display !== "none" && uviewKey.textContent === me) {
          void renderFreetunes(me);
        }
      }

      const fhRaw = modalFhInput?.value.trim() || "";
      if (
        shouldPersistProfileField({
          dirty: modalDirtyFields.has("fh"),
          loaded: freenet.hasLoadedLog(`fh/${me}`),
          nextValue: fhRaw,
          currentValue: freenet.fhOf(me) || "",
        })
      ) {
        await freenet.setFh(fhRaw || null);
      }

      const freetreeRaw = modalFreetreeInput?.value.trim() || "";
      if (
        shouldPersistProfileField({
          dirty: modalDirtyFields.has("freetree"),
          loaded: freenet.hasLoadedLog(`freetree/${me}`),
          nextValue: freetreeRaw,
          currentValue: freenet.freetreeOf(me) || "",
        })
      ) {
        await freenet.setFreetree(freetreeRaw || null);
        if (userProfileModal.style.display !== "none" && uviewKey.textContent === me) {
          void renderFreetree(me);
        }
      }
    }

    applyProfile(updated);
    if (!messengerOnly) refreshOpenProfileExtrasUI();
    profileModal.style.display = "none";
    const hasQueued = !messengerOnly && PROFILE_EXTRA_LOGS.some((k) => freenet.hasUnsentLog(`${k}/${me}`));
    showToast(
      hasQueued
        ? "Profile saved locally — node offline or busy, will sync automatically."
        : messengerOnly
          ? "Profile saved and synced to node."
          : "Profile & details saved and synced to node.",
      hasQueued ? "warning" : "info"
    );
  } catch (err) {
    console.error("Error updating profile:", err);
    showToast("Could not save profile.", "error");
  } finally {
    modalSaveBtn.disabled = false;
    modalSaveBtn.textContent = "Save Profile";
  }
});

// Follow Persona Form
followForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentIdentity) return;
  const targetKey = followPubkeyInput.value.trim();
  if (!targetKey) return;

  if (targetKey === currentIdentity.pubkey) {
    showToast("You cannot follow yourself.", "warning");
    return;
  }

  if (followingKeys.includes(targetKey)) {
    showToast("You are already following this persona.", "warning");
    return;
  }

  await freenet.toggleFollow(currentIdentity, targetKey);
  followingKeys.push(targetKey);
  followPubkeyInput.value = "";
  renderFollowingList();

  timelinePosts = await freenet.getTimeline(currentIdentity);
  renderTimeline();
});

// ---- Dedicated User Profile View ----

const uviewBlog = document.getElementById("uview-blog") as HTMLElement;
const uviewOrtoBlog = document.getElementById("uview-orto-blog") as HTMLElement;
const uviewAsocial = document.getElementById("uview-asocial") as HTMLElement;
const uviewFreetunes = document.getElementById("uview-freetunes") as HTMLElement;
const uviewFh = document.getElementById("uview-fh") as HTMLElement;
const uviewFreetree = document.getElementById("uview-freetree") as HTMLElement;
const uviewNames = document.getElementById("uview-names") as HTMLElement;
const uviewSites = document.getElementById("uview-sites") as HTMLElement;

/** The FreeNames names a persona owns, as links to FreeNames' lookup. */
async function renderNames(pubkey: string) {
  uviewNames.innerHTML = uviewSites.innerHTML = "";
  const [names, sites] = await Promise.all([freenet.freenamesOf(pubkey), freenet.freenameSites(pubkey)]);
  if (uviewKey.textContent !== pubkey) return;
  const origin = nodeOrigin();
  // shown as name/sub when the persona has a registry name, else as the sub-name alone
  const label = (n: string) => (names[0] ? (n === "@" ? names[0] : `${names[0]}/${n}`) : n === "@" ? "home" : n);
  const wasCollapsed = uviewSites.querySelector(".blog-card")?.classList.contains("collapsed");
  uviewSites.innerHTML = sites.length
    ? `<div class="blog-card fn-sites-card${wasCollapsed ? " collapsed" : ""}">` +
        `<div class="blog-card-head">` +
          `<span class="link-card-icon" aria-hidden="true">🌐</span>` +
          `<span class="link-card-text">` +
            `<span class="link-card-host">Sites on Freenet</span>` +
            `<span class="link-card-title">FreeNames Sites</span>` +
            `<span class="blog-card-desc">${sites.length} hosted site${sites.length === 1 ? "" : "s"}</span>` +
          `</span>` +
          `<div class="blog-card-actions">` +
            `<button type="button" class="blog-card-toggle" aria-label="Toggle section" title="Collapse / expand">` +
              `<svg class="blog-card-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
            `</button>` +
          `</div>` +
        `</div>` +
        `<div class="fn-sites blog-card-pages">${sites
          .map((s) => `<a class="fn-site" href="${escapeHtml(`${origin}/v1/contract/web/${s.target}/`)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(s.target)}">${escapeHtml(label(s.name))}</a>`)
          .join("")}</div>` +
      `</div>`
    : "";
  const h = freenet.handleOf(pubkey);
  const handleHtml = h
    ? `<span class="fn-name" style="background:var(--accent-tint, rgba(56,189,248,0.12));color:var(--accent,#38bdf8);border:1px solid var(--border);" title="Radica Handle">@${escapeHtml(h)}</span>`
    : "";
  uviewNames.innerHTML = handleHtml + names
    .map((n) => `<a class="fn-name" href="${escapeHtml(nameHref(origin, n))}" target="_blank" rel="noopener noreferrer" title="Name on FreeNames">fn:${escapeHtml(n)}</a>`)
    .join("");
}

/** The Delta blog a persona named (set in Edit Profile): a card with its name and all its pages, opening in Delta. */

/** The Orto blog of a persona (from their Orto vault on Freenet or custom URL): a card with its posts. */
/** Build wallet chip markup for `#uview-wallets` and `#pp-wallets`. */
function renderWalletChipsHtml(w: Wallets): string {
  return WALLET_KINDS.filter((k) => w[k.kind])
    .map((k) => {
      const addr = escapeHtml(w[k.kind]!);
      return `<span class="wallet-chip" role="button" tabindex="0" data-copy="${addr}" title="${escapeHtml(k.label)}: ${addr} (tap to copy)">${k.icon} ${escapeHtml(k.label)} <code>${addr}</code><a href="${escapeHtml(walletUri(k.kind, w[k.kind]!))}" title="Open in a wallet app" rel="noopener">↗</a></span>`;
    })
    .join("");
}

function wireWalletChipClicks(el: HTMLElement | null): void {
  el?.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>(".wallet-chip");
    if (!chip || (e.target as HTMLElement).closest("a")) return;
    void navigator.clipboard.writeText(chip.dataset.copy ?? "").then(
      () => showToast("Address copied", "info"),
      () => showToast("Could not copy the address", "error")
    );
  });
}

function renderMyProfilePageWallets(): void {
  const el = document.getElementById("pp-wallets");
  if (!el || !currentIdentity) return;
  const html = renderWalletChipsHtml(freenet.walletsOf(currentIdentity.pubkey));
  if (el.innerHTML !== html) el.innerHTML = html;
}

function refreshOpenProfileExtrasUI(): void {
  if (profilePage && !profilePage.hidden) renderMyProfilePageWallets();
  if (userProfileModal && userProfileModal.style.display !== "none" && uviewKey.textContent) {
    const el = document.getElementById("uview-wallets");
    if (el) {
      const html = renderWalletChipsHtml(freenet.walletsOf(uviewKey.textContent));
      if (el.innerHTML !== html) el.innerHTML = html;
    }
  }
}

/** A persona's wallets under their bio: one chip each, a tap copies the address, ↗ opens the wallet app. */
async function renderWallets(pubkey: string) {
  const el = document.getElementById("uview-wallets");
  if (!el) return;
  const draw = () => {
    if (uviewKey.textContent !== pubkey) return;
    const html = renderWalletChipsHtml(freenet.walletsOf(pubkey));
    if (el.innerHTML !== html) el.innerHTML = html;
  };
  draw();
  await freenet.refreshLog(`wallets/${pubkey}`, false, true);
  draw();
}
wireWalletChipClicks(document.getElementById("uview-wallets"));
wireWalletChipClicks(document.getElementById("pp-wallets"));

async function renderOrtoBlog(pubkey: string) {
  if (!uviewOrtoBlog) return;
  const stillHere = () => uviewKey.textContent === pubkey;
  const draw = async () => {
    const blog = await freenet.ortoBlog(pubkey);
    if (!stillHere()) return;
    if (!blog || !blog.posts.length) return void (uviewOrtoBlog.innerHTML = "");
    const origin = nodeOrigin();
    const blogUrl = blog.url || `${origin}/v1/contract/web/${ORTO_SITE}/#/`;
    const head = (title: string) =>
      `<div class="blog-card-head">` +
      `<span class="link-card-icon" aria-hidden="true">&#x1F331;</span>` +
      `<span class="link-card-text"><span class="link-card-host">Blog on Orto</span><span class="link-card-title">${escapeHtml(title)}</span>` +
      `</span>` +
      `<div class="blog-card-actions">` +
      `<a class="blog-card-open" href="${escapeHtml(blogUrl)}" target="_blank" rel="noopener noreferrer" title="Open on Orto" aria-label="Open on Orto">\u2197</a>` +
      `<button type="button" class="blog-card-toggle" aria-label="Toggle section" title="Collapse / expand">` +
      `<svg class="blog-card-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
      `</button>` +
      `</div>` +
      `</div>`;
    const pages = blog.posts
      .slice(0, 10)
      .map((p) => {
        const href = ortoPostHref(origin, p);
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.title || "Untitled")}</a>`;
      })
      .join("");
    const wasCollapsed = uviewOrtoBlog.querySelector(".blog-card")?.classList.contains("collapsed");
    uviewOrtoBlog.innerHTML =
      `<div class="blog-card${wasCollapsed ? " collapsed" : ""}">${head(blog.title || `${getAuthorDisplayName(pubkey)}'s Blog`)}` +
      (pages ? `<div class="blog-card-pages">${pages}</div>` : "") +
      `</div>`;
  };
  await draw();
  await freenet.refreshLog(`orto/${pubkey}`, false, true);
  if (stillHere()) await draw();
}

/** The Asocial games profile of a persona: a card with their key, nickname, works, and link to Asocial. */
async function renderAsocial(pubkey: string) {
  if (!uviewAsocial) return;
  const stillHere = () => uviewKey.textContent === pubkey;
  const draw = async () => {
    const key = freenet.asocialKeyOf(pubkey);
    if (!key) return void (uviewAsocial.innerHTML = "");
    const wasCollapsed = uviewAsocial.querySelector(".blog-card")?.classList.contains("collapsed");
    const cached = freenet.cachedAsocialProfile(key);
    if (!cached && !uviewAsocial.innerHTML) {
      uviewAsocial.innerHTML = `<div class="blog-card asocial-profile-card"><div class="blog-card-head"><span class="link-card-icon" aria-hidden="true">🎮</span><span class="link-card-text"><span class="link-card-host">Games on Asocial</span><span class="link-card-title">@${escapeHtml(key.slice(0, 6))}…</span><span class="blog-card-desc"><span class="boot-bar" style="width: 50px; height: 3px; display: inline-block; vertical-align: middle; margin-right: 6px;"><span></span></span>Loading games…</span></span></div></div>`;
    } else if (cached) {
      uviewAsocial.innerHTML = asocialProfileCard(pubkey, key, cached, nodeOrigin());
      if (wasCollapsed) uviewAsocial.querySelector(".blog-card")?.classList.add("collapsed");
    }
    const data = await freenet.asocialProfile(key);
    if (stillHere() && data) {
      uviewAsocial.innerHTML = asocialProfileCard(pubkey, key, data, nodeOrigin());
      if (wasCollapsed) uviewAsocial.querySelector(".blog-card")?.classList.add("collapsed");
    }
  };
  await draw();
  await freenet.refreshLog(`asocial/${pubkey}`, false, true);
  if (stillHere()) await draw();
}

/** The FreeTunes releases and artist profile of a persona. */
async function renderFreetunes(pubkey: string) {
  if (!uviewFreetunes) return;
  const stillHere = () => uviewKey.textContent === pubkey;
  const draw = async () => {
    const artistData = await freenet.freetunesArtist(pubkey);
    if (!stillHere()) return;
    if (!artistData) {
      uviewFreetunes.innerHTML = "";
      return;
    }
    const wasCollapsed = uviewFreetunes.querySelector(".blog-card")?.classList.contains("collapsed");
    uviewFreetunes.innerHTML = freetunesProfileCard(artistData, nodeOrigin(), getAuthorDisplayName(pubkey));
    if (wasCollapsed) uviewFreetunes.querySelector(".blog-card")?.classList.add("collapsed");
    fillFreetunesProfile(uviewFreetunes, (id) => freenet.appContract(id));
  };
  await draw();
  await freenet.refreshLog(`freetunes/${pubkey}`, false, true);
  freenet.clearFreetunesArtistCache(pubkey);
  if (stillHere()) await draw();
}

/** The Fisherman's Horizon bookmarks list of a persona. */
async function renderFh(pubkey: string) {
  if (!uviewFh) return;
  const stillHere = () => uviewKey.textContent === pubkey;
  const draw = async () => {
    const fhData = await freenet.fhList(pubkey);
    if (!stillHere()) return;
    if (!fhData || !fhData.sites.length) {
      uviewFh.innerHTML = "";
      return;
    }
    const wasCollapsed = uviewFh.querySelector(".blog-card")?.classList.contains("collapsed");
    uviewFh.innerHTML = fhProfileCard(getAuthorDisplayName(pubkey), fhData, nodeOrigin());
    if (wasCollapsed) uviewFh.querySelector(".blog-card")?.classList.add("collapsed");
  };
  await draw();
  await freenet.refreshLog(`fh/${pubkey}`, false, true);
  if (stillHere()) await draw();
}

/** The Freetree profile hub of a persona. */
async function renderFreetree(pubkey: string) {
  if (!uviewFreetree) return;
  const stillHere = () => uviewKey.textContent === pubkey;
  const draw = async () => {
    const raw = freenet.freetreeOf(pubkey);
    const prefix = raw ? parseFreetreeInput(raw) : null;
    if (!stillHere()) return;
    if (!prefix) {
      uviewFreetree.innerHTML = "";
      return;
    }
    const wasCollapsed = uviewFreetree.querySelector(".blog-card")?.classList.contains("collapsed");
    uviewFreetree.innerHTML = freetreeProfileCard(getAuthorDisplayName(pubkey), prefix, nodeOrigin());
    if (wasCollapsed) uviewFreetree.querySelector(".blog-card")?.classList.add("collapsed");
  };
  await draw();
  await freenet.refreshLog(`freetree/${pubkey}`, false, true);
  if (stillHere()) await draw();
}

async function renderBlog(pubkey: string) {
  const stillHere = () => uviewKey.textContent === pubkey;
  const draw = async () => {
    const prefix = freenet.deltaSiteOf(pubkey);
    if (!prefix) return void (uviewBlog.innerHTML = "");
    const origin = nodeOrigin();
    const head = (name: string, sub: string, loading = false) =>
      `<div class="blog-card-head">` +
      `<span class="link-card-icon" aria-hidden="true">${renderIcon("layers", { className: "icon-sm" })}</span>` +
      `<span class="link-card-text"><span class="link-card-host">Blog on Delta</span><span class="link-card-title">${escapeHtml(name)}</span>` +
      (sub ? `<span class="blog-card-desc">${sub}</span>` : "") +
      `</span>` +
      (!loading
        ? `<div class="blog-card-actions">` +
          `<a class="blog-card-open" href="${escapeHtml(pageHref(origin, prefix))}" target="_blank" rel="noopener noreferrer" title="Open on Delta" aria-label="Open on Delta">\u2197</a>` +
          `<button type="button" class="blog-card-toggle" aria-label="Toggle section" title="Collapse / expand">` +
          `<svg class="blog-card-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
          `</button>` +
          `</div>`
        : "") +
      `</div>`;
    if (!uviewBlog.innerHTML) {
      uviewBlog.innerHTML = `<div class="blog-card">${head(prefix, `<span class="boot-bar" style="width: 50px; height: 3px; display: inline-block; vertical-align: middle; margin-right: 6px;"><span></span></span>Loading articles…`, true)}</div>`;
    }
    const site = await freenet.deltaSite(prefix);
    if (!stillHere()) return;
    const pages = (site?.pages ?? [])
      .map((p) => `<a href="${escapeHtml(pageHref(origin, prefix, p.id))}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.title || "Untitled")}</a>`)
      .join("");
    const wasCollapsed = uviewBlog.querySelector(".blog-card")?.classList.contains("collapsed");
    uviewBlog.innerHTML =
      `<div class="blog-card${wasCollapsed ? " collapsed" : ""}">${head(site?.name ?? prefix, site ? escapeHtml(site.description) : "Not found on the network right now.")}` +
      (pages ? `<div class="blog-card-pages">${pages}</div>` : "") +
      `</div>`;
  };
  await draw();
  await freenet.refreshLog(`delta/${pubkey}`, false, true);
  if (stillHere()) await draw();
}

function renderProfileChannelCard(bio: string, authorPubkey: string, authorName: string): string {
  const INVITE_URL_RE = /(?:https?:\/\/[^\s<>"']*(?:[?#&]invitation=|[#&]river_invite=|[#&]join_room=)[^\s<>"']*|freenet:[^\s<>"']*(?:[?#&]invitation=|[#&]river_invite=|[#&]join_room=)[^\s<>"']*|#[^\s<>"']*(?:river_invite=|join_room=)[^\s<>"']*)/i;
  const match = INVITE_URL_RE.exec(bio);
  if (!match) return "";
  const inviteUrl = match[0].replace(/[.,;:!?)\]]+$/, "");
  const rawParams = inviteUrl.includes("#")
    ? inviteUrl.slice(inviteUrl.indexOf("#") + 1)
    : inviteUrl.includes("?")
    ? inviteUrl.slice(inviteUrl.indexOf("?") + 1)
    : "";
  const params = new URLSearchParams(rawParams);
  const isChannel = params.get("chan") === "1" || params.get("is_channel") === "true" || /channel/i.test(bio) || /channel/i.test(inviteUrl);
  const roomIdParam = params.get("room_id") || params.get("join_room");
  const existingRoom = allPrivateRooms.find((r) =>
    (roomIdParam && r.id === roomIdParam) ||
    (isChannel ? (Boolean(r.is_channel) && r.creator === authorPubkey) : false)
  );
  const isJoined = Boolean(existingRoom);
  const customName = params.get("name");
  const title = customName ? decodeURIComponent(customName) : (isChannel ? `${authorName}'s Broadcast Channel` : `${authorName}'s Chat Room`);
  const hostLabel = isChannel ? "Broadcast Channel on Radica" : "Private Chat Room on Radica";
  const desc = isChannel ? "Follow updates and announcements directly in Chat" : "End-to-end encrypted chat room";
  const buttonLabel = isJoined ? "Open in Chat" : isChannel ? "Join Channel" : "Join Room";
  const icon = isChannel ? "\u{1F4E2}" : "\u{1F4AC}";
  const roomIdAttr = existingRoom ? ` data-room-id="${escapeHtml(existingRoom.id)}"` : "";

  return `<div class="blog-card channel-profile-card">
    <div class="blog-card-head" style="cursor: default;">
      <span class="link-card-icon" aria-hidden="true">${icon}</span>
      <span class="link-card-text" style="flex: 1; min-width: 0;">
        <span class="link-card-host">${escapeHtml(hostLabel)}</span>
        <span class="link-card-title">${escapeHtml(title)}</span>
        <span class="blog-card-desc">${escapeHtml(desc)}</span>
      </span>
      <div class="blog-card-actions">
        <button type="button" class="btn-primary btn-sm btn-icon-text channel-card-join-btn" data-channel-url="${escapeHtml(inviteUrl)}"${roomIdAttr}>
          ${renderIcon(isChannel ? "megaphone" : "messageSquare", { className: "icon-xs" })}
          <span>${escapeHtml(buttonLabel)}</span>
        </button>
      </div>
    </div>
  </div>`.trim();
}

async function copyUserWallLink(pubkey: string) {
  const loc = window.location;
  const baseUrl = `${loc.protocol}//${loc.host}${loc.pathname}`;
  const wallUrl = `${baseUrl}#user=${encodeURIComponent(pubkey)}`;
  try {
    await navigator.clipboard.writeText(wallUrl);
    showToast("✓ Wall link copied! Paste it in any post or chat.", "info");
  } catch {
    showToast(`Wall link: ${wallUrl}`, "info", 6000);
  }
}

async function openAuthorWallInFeed(pubkey: string) {
  userProfileModal.style.display = "none";
  closeRailPages();
  showProfilePage(false);
  activeCommunity = null;
  if (communityHeaderBanner) communityHeaderBanner.style.display = "none";
  composerCommunitySelect.value = "";
  activeTagFilter = null;
  searchQuery = "";
  feedSearchInput.value = "";
  currentCategory = "all";
  document.querySelectorAll(".cat-btn").forEach((b) => b.classList.toggle("active", (b as HTMLElement).dataset.cat === "all"));

  currentFeedScope = "myposts";
  updateScopeBtnActive(scopeMyPostsBtn);
  const isSelf = pubkey === currentIdentity?.pubkey;
  feedAuthor = isSelf ? null : pubkey;
  if (!isSelf) {
    scopeMyPostsBtn.classList.remove("active");
    if (activeFilterPrefix) activeFilterPrefix.textContent = "Viewing Wall:";
    if (activeFilterTag) activeFilterTag.textContent = `@${getAuthorDisplayName(pubkey)}`;
    if (activeFilterBanner) activeFilterBanner.style.display = "flex";
    const cached = await freenet.getFeed(pubkey).catch(() => null);
    if (!cached || Object.keys(cached.posts || {}).length === 0) {
      await freenet.refresh(pubkey, true, true).catch(() => null);
    }
  } else if (activeFilterBanner) {
    activeFilterBanner.style.display = "none";
  }

  await reloadPosts();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function openUserProfile(pubkey: string, initialTab: "posts" | "reposts" | "moments" | "videos" | "boards" | "comments" | "likes" = "posts") {
  markSeen((n) => n.type === "follow" && n.from === pubkey);
  const isSelf = pubkey === currentIdentity?.pubkey;
  const uviewNameHtml = (displayName: string) => {
    const b = getWebOfTrust().trustBadge(pubkey);
    const badges = [renderTrustBadgeHtml(b), pohProviderBadgesHtml(pubkey), anteBadgeHtml(pubkey)].filter(Boolean).join("");
    return `${escapeHtml(displayName)}${badges ? ` <span class="uview-badges">${badges}</span>` : ""}`;
  };
  // open at once with what is known; the feed (bio, posts) may take a few seconds to come from the network
  uviewName.innerHTML = uviewNameHtml(getAuthorDisplayName(pubkey));
  uviewKey.textContent = pubkey;
  uviewAvatar.src = getAuthorAvatarUrl(pubkey);
  uviewBio.textContent = "";
  if (uviewChannel) uviewChannel.innerHTML = "";
  uviewPostsGallery.innerHTML = `<div style="grid-column: 1 / -1; font-size: 0.85rem; color: var(--text-muted);">Loading…</div>`;
  userProfileModal.querySelector(".uview-layout")?.classList.remove("uview-show-connections");
  drawUviewPosts = () => {}; // the tabs wait for this persona's posts, and do not draw the last profile's
  const uviewLinfa = document.getElementById("uview-linfa");
  if (uviewLinfa) {
    uviewLinfa.innerHTML = "";
    delete uviewLinfa.dataset.linfa;
  }
  uviewBlog.innerHTML = "";
  if (uviewOrtoBlog) uviewOrtoBlog.innerHTML = "";
  if (uviewAsocial) uviewAsocial.innerHTML = "";
  if (uviewFreetunes) uviewFreetunes.innerHTML = "";
  if (uviewFh) uviewFh.innerHTML = "";
  if (uviewFreetree) uviewFreetree.innerHTML = "";

  const uviewEcoLoader = document.getElementById("uview-ecosystem-loader");
  if (uviewEcoLoader) uviewEcoLoader.style.display = "flex";

  const appLoaders = Promise.allSettled([
    renderBlog(pubkey),
    renderOrtoBlog(pubkey),
    renderWallets(pubkey),
    renderAsocial(pubkey),
    renderFreetunes(pubkey),
    renderFh(pubkey),
    renderFreetree(pubkey),
    renderNames(pubkey),
  ]);
  void Promise.race([appLoaders, new Promise((r) => setTimeout(r, 6000))]).then(() => {
    if (uviewKey.textContent === pubkey && uviewEcoLoader) {
      uviewEcoLoader.style.display = "none";
    }
  });

  userProfileModal.style.display = "flex";
  uviewFollowBtn.style.display = uviewTalkBtn.style.display = uviewHideBtn.style.display = isSelf ? "none" : "";
  uviewBlockBtn.style.display = uviewTrustBtn.style.display = isSelf ? "none" : "";
  // only the maintainer names global moderators
  const isMod = () => freenet.modsOf(DEFAULT_CURATOR).has(pubkey);
  const paintModBtn = () => (uviewModBtn.textContent = isMod() ? "Remove as Radica moderator" : "Make Radica moderator");
  uviewModBtn.style.display = !isSelf && currentIdentity?.pubkey === DEFAULT_CURATOR ? "" : "none";
  paintModBtn();
  uviewModBtn.onclick = async () => {
    const on = !isMod();
    if (on && !(await confirmDialog(`Make ${getAuthorDisplayName(pubkey)} a Radica moderator? What they remove or block is hidden for everyone who follows your blocklist.`))) return;
    await freenet.setGlobalMod(pubkey, on);
    paintModBtn();
    refreshTrustedBlocklists();
  };
  const iBlock = () => (currentIdentity ? freenet.blockedBy(currentIdentity.pubkey).has(pubkey) : false);
  const paintListBtns = () => {
    uviewBlockBtn.textContent = iBlock() ? "Remove from my blocklist" : "Add to my blocklist";
    uviewTrustBtn.textContent = trustedCurators().includes(pubkey) ? "Stop trusting their blocklist" : "Trust their blocklist";
  };
  paintListBtns();
  uviewBlockBtn.onclick = async () => {
    await toggleBlockAuthor(pubkey);
    paintListBtns();
  };
  uviewTrustBtn.onclick = () => {
    setCuratorTrusted(pubkey, !trustedCurators().includes(pubkey));
    paintListBtns();
    refreshTrustedBlocklists();
    renderTimeline();
  };
  uviewHideBtn.innerHTML = hideButtonHtml(hiddenUsers().includes(pubkey));
  uviewHideBtn.onclick = () => {
    const hide = !hiddenUsers().includes(pubkey);
    setUserHidden(pubkey, hide);
    uviewHideBtn.innerHTML = hideButtonHtml(hide);
    renderTimeline();
    if (blocklistsModal.style.display === "flex") renderBlocklists();
  };
  // wait for the network only when there is no local copy to show; otherwise show it now and update in the background
  if (!isSelf) {
    const fetched = freenet.refresh(pubkey, true);
    if (!safeStorage.getItem(`freenet_feed_${pubkey}`)) await Promise.race([fetched, new Promise((r) => setTimeout(r, 4000))]);
  }
  const feed = await freenet.getFeed(pubkey);
  const name = feed.profile?.display_name || getAuthorDisplayName(pubkey);
  const bio = feed.profile?.bio || "No bio available.";
  const avatar = feed.profile?.avatar_url || generateDefaultAvatar(pubkey);

  uviewAvatar.src = avatar;
  uviewAvatar.onerror = () => {
    uviewAvatar.src = generateDefaultAvatar(pubkey);
  };
  uviewName.innerHTML = uviewNameHtml(name);
  if (!githubPohKeys.has(pubkey) || !googlePohKeys.has(pubkey)) {
    void freenet.visoPoh(pubkey).then((badges) => {
      if (!badges.length) return;
      let changed = false;
      if (!pohKeys.includes(pubkey)) {
        pohKeys = [...pohKeys, pubkey].sort();
        lastWotKey = "";
        changed = true;
      }
      if (badges.some((b) => b.provider === "github") && !githubPohKeys.has(pubkey)) {
        githubPohKeys = new Set([...githubPohKeys, pubkey]);
        changed = true;
      }
      if (badges.some((b) => b.provider === "google") && !googlePohKeys.has(pubkey)) {
        googlePohKeys = new Set([...googlePohKeys, pubkey]);
        changed = true;
      }
      if (changed) {
        cardCache.clear();
        if (isSelf) renderMyPohBadges();
        if (uviewKey.textContent === pubkey) uviewName.innerHTML = uviewNameHtml(name);
      }
    });
  }
  if (!anteBitsByKey.has(pubkey)) {
    void freenet.visoAnte(pubkey).then((bits) => {
      if (bits === null || anteBitsByKey.get(pubkey) === bits) return;
      anteBitsByKey.set(pubkey, bits);
      cardCache.clear();
      if (isSelf) renderMyPohBadges();
      if (uviewKey.textContent === pubkey) uviewName.innerHTML = uviewNameHtml(name);
    });
  }
  uviewKey.textContent = pubkey;
  setProfileBio(uviewBio, feed.profile?.bio, "No bio available.");
  if (uviewChannel) {
    uviewChannel.innerHTML = feed.profile?.bio ? renderProfileChannelCard(feed.profile.bio, pubkey, name) : "";
  }

  const isFollowing = followingKeys.includes(pubkey);
  uviewFollowBtn.innerHTML = isFollowing
    ? `<span class="btn-icon-text">${renderIcon("userCheck", { className: "icon-xs" })} <span>Following</span></span>`
    : `<span class="btn-icon-text">${renderIcon("userPlus", { className: "icon-xs" })} <span>Follow</span></span>`;
  uviewFollowBtn.onclick = async () => {
    if (!requireIdentity("follow people") || !currentIdentity) return;
    const nowFollowing = await freenet.toggleFollow(currentIdentity, pubkey);
    if (nowFollowing) {
      followingKeys.push(pubkey);
      uviewFollowBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("userCheck", { className: "icon-xs" })} <span>Following</span></span>`;
    } else {
      followingKeys = followingKeys.filter((k) => k !== pubkey);
      uviewFollowBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("userPlus", { className: "icon-xs" })} <span>Follow</span></span>`;
    }
    renderFollowingList();
    timelinePosts = await freenet.getTimeline(currentIdentity);
    renderTimeline();
  };

  uviewTalkBtn.onclick = () => {
    if (!requireIdentity("send a direct message")) return;
    userProfileModal.style.display = "none";
    openChatWithPeer(pubkey);
  };
  if (uviewShareWallBtn) {
    uviewShareWallBtn.onclick = () => void copyUserWallLink(pubkey);
  }
  if (uviewOpenWallFeedBtn) {
    uviewOpenWallFeedBtn.onclick = () => void openAuthorWallInFeed(pubkey);
  }

  void showLinfa(uviewLinfa, pubkey);

  // their posts, newest first: rendered as a clean feed-style Wall (posts first, info in the sidebar); a click opens the post in the feed.
  // What they wrote and what they reposted are two tabs (a repost is a post that shares another: repost.ts).
  const captionOf = (p: Post) => freenet.postEdit(pubkey, p.id)?.caption ?? p.caption;
  const mePk = currentIdentity?.pubkey || "";
  const rawAuthorPosts = Object.values(feed.posts).sort((a, b) => b.timestamp - a.timestamp);
  const policy = getModerationPolicy([...timelinePosts, ...rawAuthorPosts]);
  const authorPosts = rawAuthorPosts.filter((p) => policy.isPostHidden(p) === null);
  const videoPosts = authorPosts.filter(isVideoReelPost);
  const postBoards = authorPosts.map((p) => parseBoardPostCaption(captionOf(p))).filter((b): b is CuratedBoard => Boolean(b));
  const localAuthorBoards = loadLocalBoards(pubkey);
  const mergedBoardsMap = new Map<string, CuratedBoard>();
  for (const b of [...postBoards, ...localAuthorBoards]) mergedBoardsMap.set(b.id, b);
  const authorBoards = filterVisibleBoards([...mergedBoardsMap.values()], {
    viewerPubkey: mePk,
    hiddenAuthors: policy.hiddenAuthors,
    reportedTargets: policy.reportedTargets,
  }).sort((a, b) => b.updatedAt - a.updatedAt);

  const momentPosts = authorPosts.filter((p) => !repostRef(captionOf(p)) && Boolean(p.media_uri));
  const articlePosts = authorPosts.filter((p) => Boolean(parseArticleCaption(captionOf(p))));
  const byTab = {
    posts: authorPosts.filter((p) => !repostRef(captionOf(p))),
    reposts: authorPosts.filter((p) => repostRef(captionOf(p))),
    moments: momentPosts,
    videos: videoPosts,
    boards: authorBoards,
    articles: articlePosts,
    comments: [] as CommentEntry[], // filled by loadComments(): they live in other people's feeds, so they come later
    likes: [] as LikeEntry[], // filled by loadLikes(): likes live on target posts
  };
  let shownTab: Parameters<typeof drawUviewPosts>[0] = initialTab;
  let commentsLoaded = false;
  let likesLoaded = false;
  let profileActivityLoading: Promise<void> | null = null;
  const loadProfileActivity = () =>
    (profileActivityLoading ??= (async () => {
      const seen = await freenet.getExploreTimeline(currentIdentity).catch(() => [] as Post[]);
      const wot = getWebOfTrust();
      const allPostsForActivity = [...seen, ...timelinePosts, ...rawAuthorPosts];
      const activityPolicy = getModerationPolicy(allPostsForActivity);
      byTab.comments = commentsBy(allPostsForActivity, pubkey, {
        // what the feed hides stays hidden here: a profile is no way around a blocklist, a report or an AI hold
        hidePost: (p) => activityPolicy.isPostHidden(p) !== null,
        hideComment: (c) => activityPolicy.isCommentHidden(c) || (c.author !== mePk && isWotModerationEnabled() && unprovenComment(c, wot)),
      });
      byTab.likes = likesBy(allPostsForActivity, pubkey, {
        hidePost: (p) => activityPolicy.isPostHidden(p) !== null,
      });
      commentsLoaded = true;
      likesLoaded = true;
      if (uviewKey.textContent === pubkey) drawUviewPosts(shownTab);
    })());
  drawUviewPosts = (tab) => {
    shownTab = tab;
    userProfileModal.querySelector(".uview-layout")?.classList.toggle("uview-show-connections", tab === "connections");
    uviewTabs.querySelectorAll<HTMLElement>("button").forEach((b) => {
      const t = b.dataset.tab as keyof typeof byTab | "connections";
      b.setAttribute("aria-selected", String(t === tab));
      if (t === "connections") {
        b.textContent = "🔗 Connections";
        return;
      }
      if (t === "comments") {
        b.textContent = commentsLoaded ? `💬 Comments (${byTab.comments.length})` : "💬 Comments";
        return;
      }
      if (t === "likes") {
        b.textContent = likesLoaded ? `♥ Likes (${byTab.likes.length})` : "♥ Likes";
        return;
      }
      const label =
        t === "posts"
          ? "Posts"
          : t === "reposts"
            ? "Reposts"
            : t === "moments"
              ? "🖼️ Moments"
              : t === "videos"
                ? "📺 Videos"
                : t === "boards"
                  ? "📌 Boards"
                  : "📰 Articles";
      b.textContent = `${label} (${byTab[t].length})`;
    });
    if (tab === "connections") return;
    const shouldMask = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";

    if (tab === "comments") {
      if (!commentsLoaded) {
        uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">Loading…</div>`;
        void loadProfileActivity();
        return;
      }
      if (byTab.comments.length === 0) {
        uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">No comments seen on this device yet. Comments live in the feed of the post they answer, so only the ones this device holds are listed.</div>`;
        return;
      }
      uviewPostsGallery.innerHTML = byTab.comments
        .map(({ post, comment }) => {
          const art = parseArticleCaption(freenet.postEdit(post.author, post.id)?.caption ?? post.caption);
          const about = art ? `📰 ${art.title}` : (freenet.postEdit(post.author, post.id)?.caption ?? post.caption).slice(0, 90);
          const text = shouldMask ? maskProfanity(comment.text) : comment.text;
          return `<div class="uview-post" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" role="button" tabindex="0" title="Open this post">
            <div class="uview-post-head">
              <div><span class="uview-post-author">On ${escapeHtml(getAuthorDisplayName(post.author))}'s post</span> <span class="uview-post-time">· ${formatTimeAgo(comment.timestamp)}</span></div>
            </div>
            <div class="uview-post-body">
              <div class="uview-post-text">${renderCaption(text, getAuthorDisplayName)}</div>
              <div class="uview-post-meta"><span>${escapeHtml(about)}</span><span class="uview-post-open">Open post →</span></div>
            </div>
          </div>`;
        })
        .join("");
      return;
    }

    if (tab === "likes") {
      if (!likesLoaded) {
        uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">Loading…</div>`;
        void loadProfileActivity();
        return;
      }
      if (byTab.likes.length === 0) {
        uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">No liked posts seen on this device yet. Likes live on the posts they target, so only the ones this device holds are listed.</div>`;
        return;
      }
      uviewPostsGallery.innerHTML = byTab.likes
        .map(({ post, ts }) => {
          const rawCap = freenet.postEdit(post.author, post.id)?.caption ?? post.caption;
          const cap = shouldMask ? maskProfanity(rawCap) : rawCap;
          const art = parseArticleCaption(cap);
          const likes = Object.values(post.likes ?? {}).filter((l) => l.liked).length;
          const comments = Object.values(post.comments ?? {}).filter((c) => c.text !== "").length;
          const modActions =
            post.author !== mePk
              ? `<button type="button" class="btn-secondary btn-xs" data-uview-act="report" aria-label="Report post">🚩 Report</button><button type="button" class="btn-secondary btn-xs" data-uview-act="hide" aria-label="Hide author">Hide author</button>`
              : "";
          return `<div class="uview-post" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" role="button" tabindex="0" title="Open this post">
            <div class="uview-post-head">
              <div><span class="uview-post-author">${escapeHtml(getAuthorDisplayName(post.author))}</span> <span class="uview-post-time">· liked ${formatTimeAgo(ts)}</span></div>
            </div>
            <div class="uview-post-body">
              ${art ? renderArticleFeedCardHtml(post, art) : cap ? `<div class="uview-post-text">${renderCaption(cap, getAuthorDisplayName)}</div>` : ""}
              ${post.media_uri && !videoRef(post.media_uri) ? `<div class="uview-post-thumb"><img ${mediaAttr(mediaUris(post.media_uri)[0])} alt="Post" loading="lazy" decoding="async" /></div>` : ""}
              <div class="uview-post-meta">
                <span>♥ ${likes} · 💬 ${comments}</span>
                <span class="uview-post-actions">${modActions}<span class="uview-post-open">Open post →</span></span>
              </div>
            </div>
          </div>`;
        })
        .join("");
      showMedia(uviewPostsGallery);
      return;
    }

    if (tab === "videos") {
      if (videoPosts.length === 0) {
        uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">No videos published on this channel yet.</div>`;
        return;
      }
      uviewPostsGallery.innerHTML = `<div class="uview-channel-grid">${videoPosts
        .map((p) => {
          const likes = Object.values(p.likes ?? {}).filter((l) => l.liked).length;
          const comments = Object.values(p.comments ?? {}).filter((c) => c.text !== "").length;
          const cap = captionOf(p) || "Video";
          const vref = videoRef(p.media_uri);
          const badge = vref ? "Moment Video" : "Blob Video";
          return `<div class="uview-video-card" data-post-id="${escapeHtml(p.id)}" data-author="${escapeHtml(pubkey)}">
            <div class="uview-video-thumb">
              <span class="uview-video-badge">${badge}</span>
              <button type="button" class="btn-primary btn-sm uview-watch-btn" data-post-id="${escapeHtml(p.id)}" data-media="${escapeHtml(p.media_uri || "")}">▶ Watch</button>
            </div>
            <div class="uview-video-info">
              <div class="uview-video-title">${renderCaption(cap.slice(0, 110), getAuthorDisplayName)}</div>
              <div class="uview-post-meta"><span>♥ ${likes} · 💬 ${comments} · ${formatTimeAgo(p.timestamp)}</span></div>
            </div>
          </div>`;
        })
        .join("")}</div>`;
      uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".uview-watch-btn").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const uri = btn.dataset.media;
          if (uri && videoRef(uri)) {
            playVideoFullscreen(uri);
          } else if (btn.dataset.postId) {
            userProfileModal.style.display = "none";
            void showMyPost(btn.dataset.postId, pubkey);
          }
        });
      });
      return;
    }

    if (tab === "articles") {
      if (articlePosts.length === 0) {
        uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">No articles published yet.</div>`;
        return;
      }
      uviewPostsGallery.innerHTML = `<div class="uview-boards-list">${articlePosts
        .map((p) => renderArticleFeedCardHtml(p, parseArticleCaption(captionOf(p))!))
        .join("")}</div>`;
      return;
    }

    if (tab === "boards") {
      const headerHtml = isSelf
        ? `<div class="uview-boards-bar"><button type="button" class="btn-primary btn-sm" id="uview-new-board-btn">+ New Board</button></div>`
        : "";
      if (authorBoards.length === 0) {
        uviewPostsGallery.innerHTML = `${headerHtml}<div style="font-size: 0.85rem; color: var(--text-muted);">No curated boards yet.</div>`;
      } else {
        uviewPostsGallery.innerHTML = `${headerHtml}<div class="uview-boards-list">${authorBoards
          .map((b) => renderBoardSummaryCardHtml(b, shouldMask, isSelf))
          .join("")}</div>`;
      }
      document.getElementById("uview-new-board-btn")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openBoardPickerModal(null);
      });
      if (isSelf && currentIdentity) {
        const me = currentIdentity;
        uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".board-edit-btn").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const card = btn.closest(".board-card");
            const form = card?.querySelector<HTMLFormElement>(".board-edit-form");
            if (form) form.style.display = form.style.display === "none" ? "flex" : "none";
          });
        });
        uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".board-edit-cancel-btn").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const form = btn.closest<HTMLFormElement>(".board-edit-form");
            if (form) form.style.display = "none";
          });
        });
        uviewPostsGallery.querySelectorAll<HTMLFormElement>(".board-edit-form").forEach((form) => {
          form.addEventListener("submit", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const bid = form.dataset.boardId;
            if (!bid) return;
            const title = form.querySelector<HTMLInputElement>(".board-edit-title")?.value.trim() || "";
            if (!title) return showToast("Board title cannot be empty.", "error");
            const desc = form.querySelector<HTMLInputElement>(".board-edit-desc")?.value.trim() || "";
            const vis = (form.querySelector<HTMLSelectElement>(".board-edit-vis")?.value === "private" ? "private" : "public") as "public" | "private";
            const local = loadLocalBoards(me.pubkey);
            const idx = local.findIndex((b) => b.id === bid);
            const existing = idx >= 0 ? local[idx] : authorBoards.find((b) => b.id === bid);
            if (!existing) return;
            const updated: CuratedBoard = { ...existing, title, description: desc, visibility: vis, updatedAt: Date.now() };
            if (idx >= 0) local[idx] = updated;
            else local.unshift(updated);
            saveLocalBoards(me.pubkey, local);
            if (updated.visibility === "public") {
              void freenet.publishPost(me, "thought", serializeBoardPostCaption(updated)).catch(() => {});
            }
            showToast(`Updated board "${updated.title}".`, "info");
            void openUserProfile(pubkey, "boards");
          });
        });
        uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".board-item-remove-btn").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const bid = btn.dataset.boardId;
            const pid = btn.dataset.postId;
            const auth = btn.dataset.author;
            if (!bid || !pid || !auth) return;
            const local = loadLocalBoards(me.pubkey);
            const idx = local.findIndex((b) => b.id === bid);
            const existing = idx >= 0 ? local[idx] : authorBoards.find((b) => b.id === bid);
            if (!existing) return;
            const updated = removeItemFromBoard(existing, auth, pid);
            if (idx >= 0) local[idx] = updated;
            else local.unshift(updated);
            saveLocalBoards(me.pubkey, local);
            if (updated.visibility === "public") {
              void freenet.publishPost(me, "thought", serializeBoardPostCaption(updated)).catch(() => {});
            }
            showToast("Removed item from board.", "info");
            void openUserProfile(pubkey, "boards");
          });
        });
        uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".board-delete-btn").forEach((btn) => {
          btn.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            const bid = btn.dataset.boardId;
            if (!bid || !(await confirmDialog("Delete this board? (Saved posts themselves are not deleted.)", { danger: true }))) return;
            const local = loadLocalBoards(me.pubkey).filter((b) => b.id !== bid);
            saveLocalBoards(me.pubkey, local);
            const snapshotPosts = authorPosts.filter((p) => parseBoardPostCaption(captionOf(p))?.id === bid);
            for (const sp of snapshotPosts) {
              timelinePosts = timelinePosts.filter((p) => p.id !== sp.id);
              await freenet.deletePost(me, sp.id).catch(() => {});
            }
            showToast("Board deleted.", "info");
            void openUserProfile(pubkey, "boards");
          });
        });
      }
      uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".board-item-chip").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const pid = btn.dataset.postId;
          const auth = btn.dataset.author;
          if (pid) {
            userProfileModal.style.display = "none";
            void showMyPost(pid, auth);
          }
        });
      });
      uviewPostsGallery.querySelectorAll<HTMLButtonElement>(".board-copy-link-btn").forEach((btn) => {
        btn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const bid = btn.dataset.boardId;
          const own = btn.dataset.owner;
          if (!bid || !own) return;
          const url = `${window.location.origin}${window.location.pathname}${boardPermalink(own, bid)}`;
          try {
            await navigator.clipboard.writeText(url);
            showToast("Board link copied!", "info");
          } catch {
            showToast("Could not copy link.", "error");
          }
        });
      });
      return;
    }

    if (byTab[tab].length === 0) {
      uviewPostsGallery.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">${tab === "posts" ? "No posts yet." : tab === "moments" ? "No moments yet." : "Nothing reposted yet."}</div>`;
      return;
    }
    const displayName = name || getAuthorDisplayName(pubkey);
    uviewPostsGallery.innerHTML = byTab[tab]
      .map((p) => {
        const likes = Object.values(p.likes ?? {}).filter((l) => l.liked).length;
        const comments = Object.values(p.comments ?? {}).filter((c) => c.text !== "").length;
        const edit = freenet.postEdit(pubkey, p.id);
        const caption = captionOf(p);
        const own = tab === "reposts" ? repostText(caption) : caption;
        const comm = p.community_id ? `<span class="gram-badge">r/${escapeHtml(p.community_id.replace(/^c_/, ""))}</span>` : "";
        const editedTag = edit ? ` · <span class="gram-edited" title="Edited ${formatTimeAgo(edit.ts)}">edited</span>` : "";
        return `<div class="uview-post" data-post-id="${escapeHtml(p.id)}" data-author="${escapeHtml(pubkey)}" role="button" tabindex="0" title="Open this post">
          <div class="uview-post-head">
            <div><span class="uview-post-author">${escapeHtml(displayName)}</span> <span class="uview-post-time">· ${formatTimeAgo(p.timestamp)}${editedTag}</span></div>
            ${comm}
          </div>
          <div class="uview-post-body">
            ${(() => {
              const aRef = own ? parseArticleCaption(own) : null;
              if (aRef) return renderArticleFeedCardHtml(p, aRef);
              const bRef = own ? parseBoardPostCaption(own) : null;
              if (bRef) return renderBoardSummaryCardHtml(bRef, shouldMask, false);
              return own ? `<div class="uview-post-text">${renderCaption(own, getAuthorDisplayName)}</div>` : "";
            })()}
            ${p.media_uri && !videoRef(p.media_uri) ? `<div class="uview-post-thumb"><img ${mediaAttr(mediaUris(p.media_uri)[0])} alt="Post" loading="lazy" decoding="async" /></div>` : ""}
            ${tab === "reposts" ? repostCard(caption) : ""}
            <div class="uview-post-meta">
              <span>♥ ${likes} · 💬 ${comments}</span>
              <span class="uview-post-open">Open post →</span>
            </div>
          </div>
        </div>`;
      })
      .join("");
    showMedia(uviewPostsGallery);
    fillReposts(uviewPostsGallery);
  };
  drawUviewPosts(initialTab);
  void loadProfileActivity(); // tabs show their counts once this node has looked

  userProfileModal.style.display = "flex";
}

uviewCloseBtn.addEventListener("click", () => {
  userProfileModal.style.display = "none";
});

// Collapsible app connection cards in user profile
userProfileModal.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (!target) return;

  const chanBtn = target.closest<HTMLElement>(".channel-card-join-btn");
  if (chanBtn) {
    e.preventDefault();
    const roomId = chanBtn.dataset.roomId;
    const existing = roomId ? allPrivateRooms.find((r) => r.id === roomId) : undefined;
    userProfileModal.style.display = "none";
    if (existing) {
      chatModal.style.display = "flex";
      void selectPrivateRoom(existing);
      void renderChatSidebar();
    } else {
      const url = chanBtn.dataset.channelUrl;
      if (url) {
        void handleJoinFromInviteUrl(url);
      }
    }
    return;
  }

  // If clicked inside an external open link, any link, or FreeTunes play button, let it perform its normal action
  if (target.closest(".blog-card-open") || target.closest("a") || target.closest("[data-ft-play]")) return;

  const head = target.closest<HTMLElement>(".blog-card-head");
  if (head) {
    const card = head.closest<HTMLElement>(".blog-card");
    if (card) {
      const isCollapsed = card.classList.toggle("collapsed");
      const toggleBtn = head.querySelector<HTMLButtonElement>(".blog-card-toggle");
      if (toggleBtn) {
        toggleBtn.setAttribute("aria-expanded", (!isCollapsed).toString());
        toggleBtn.title = isCollapsed ? "Expand" : "Collapse";
      }
      if (isCollapsed) {
        card.querySelector<HTMLAudioElement>("audio")?.pause();
      }
    }
  }
});
// a post in the profile opens in the feed; its links, mentions and picture keep their own click
const openProfilePost = (e: Event) => {
  const t = e.target as HTMLElement;
  const actBtn = t.closest<HTMLElement>("[data-uview-act]");
  if (actBtn) {
    e.stopPropagation();
    const row = actBtn.closest<HTMLElement>(".uview-post");
    const pid = row?.dataset.postId;
    const auth = row?.dataset.author;
    const act = actBtn.dataset.uviewAct;
    if (act === "report" && pid && auth) {
      void reportContentTarget(auth, pid).then(() => {
        const pk = uviewKey.textContent?.trim();
        if (pk) void openUserProfile(pk, "likes");
      });
    } else if (act === "hide" && auth) {
      hideAuthorWithToast(auth);
      const pk = uviewKey.textContent?.trim();
      if (pk) void openUserProfile(pk, "likes");
    }
    return;
  }
  const row = t.closest<HTMLElement>(".uview-post");
  if (!row) return;
  if (t.closest("a.post-link")) return openPostLink.call(t.closest("a.post-link") as HTMLAnchorElement, e);
  if (t.closest(".mention")) return void openUserProfile(t.closest<HTMLElement>(".mention")!.dataset.author!);
  if (t.closest(".uview-post-thumb img")) return; // the picture opens full size
  userProfileModal.style.display = "none";
  const shared = t.closest<HTMLElement>(".repost-card");
  if (shared) return openRepost(shared); // the post that was reposted, not the repost
  void showMyPost(row.dataset.postId!, row.dataset.author!);
};
uviewPostsGallery.addEventListener("click", openProfilePost);
/** Draw one tab of the open profile (set by openUserProfile, which knows whose posts they are). */
let drawUviewPosts: (tab: "posts" | "reposts" | "moments" | "videos" | "boards" | "articles" | "comments" | "likes" | "connections") => void = () => {};
const uviewTabs = document.getElementById("uview-tabs") as HTMLElement;
uviewTabs.addEventListener("click", (e) => {
  const tab = (e.target as Element).closest<HTMLElement>("button")?.dataset.tab;
  if (tab === "posts" || tab === "reposts" || tab === "moments" || tab === "videos" || tab === "boards" || tab === "articles" || tab === "comments" || tab === "likes" || tab === "connections")
    drawUviewPosts(tab);
});

const boardPickerModal = document.getElementById("board-picker-modal") as HTMLElement | null;
const boardPickerCloseBtn = document.getElementById("board-picker-close-btn") as HTMLButtonElement | null;
const boardPickerExisting = document.getElementById("board-picker-existing") as HTMLElement | null;
const boardNewTitle = document.getElementById("board-new-title") as HTMLInputElement | null;
const boardNewDesc = document.getElementById("board-new-desc") as HTMLInputElement | null;
const boardItemNote = document.getElementById("board-item-note") as HTMLInputElement | null;
const boardNewVisibility = document.getElementById("board-new-visibility") as HTMLSelectElement | null;
const boardCreateSaveBtn = document.getElementById("board-create-save-btn") as HTMLButtonElement | null;
let boardPickerTargetPost: Post | null = null;

function openBoardPickerModal(post: Post | null) {
  if (!requireIdentity("save to a board") || !currentIdentity) return;
  if (!boardPickerModal || !boardPickerExisting) return;
  boardPickerTargetPost = post;
  if (boardNewTitle) boardNewTitle.value = "";
  if (boardNewDesc) boardNewDesc.value = "";
  if (boardItemNote) boardItemNote.value = "";
  const boards = loadLocalBoards(currentIdentity.pubkey);
  boardPickerExisting.innerHTML = boards.length
    ? boards
        .map(
          (b) =>
            `<button type="button" class="btn-secondary btn-sm board-pick-btn" data-board-id="${escapeHtml(b.id)}">` +
              `<span>📌 ${escapeHtml(b.title)}</span>` +
              `<small>${b.visibility === "private" ? "🔒" : "🌐"} ${b.items.length}</small>` +
            `</button>`
        )
        .join("")
    : `<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px;">No boards yet. Create your first one below!</div>`;

  boardPickerExisting.querySelectorAll<HTMLButtonElement>(".board-pick-btn").forEach((btn) => {
    btn.onclick = async () => {
      if (!currentIdentity) return;
      const bid = btn.dataset.boardId;
      const list = loadLocalBoards(currentIdentity.pubkey);
      const idx = list.findIndex((b) => b.id === bid);
      if (idx === -1) return;
      if (boardPickerTargetPost) {
        list[idx] = addItemToBoard(list[idx], {
          postId: boardPickerTargetPost.id,
          author: boardPickerTargetPost.author,
          captionPreview: (() => {
            const art = parseArticleCaption(boardPickerTargetPost.caption || "");
            return art ? `📰 ${art.title}` : boardPickerTargetPost.caption || "";
          })(),
          mediaUri: boardPickerTargetPost.media_uri,
          note: boardItemNote?.value.trim() || undefined,
          addedAt: Date.now(),
        });
      }
      saveLocalBoards(currentIdentity.pubkey, list);
      if (list[idx].visibility === "public") {
        void freenet.publishPost(currentIdentity, "thought", serializeBoardPostCaption(list[idx])).catch(() => {});
      }
      boardPickerModal.style.display = "none";
      showToast(`Saved to "${list[idx].title}"!`, "info");
      if (userProfileModal.style.display !== "none") drawUviewPosts("boards");
    };
  });

  boardPickerModal.style.display = "flex";
}

boardPickerCloseBtn?.addEventListener("click", () => {
  if (boardPickerModal) boardPickerModal.style.display = "none";
});

boardCreateSaveBtn?.addEventListener("click", async () => {
  if (!currentIdentity || !boardPickerModal) return;
  const title = boardNewTitle?.value.trim() || "";
  if (!title) {
    showToast("Enter a board title.", "warning");
    return;
  }
  const desc = boardNewDesc?.value.trim() || "";
  const vis = (boardNewVisibility?.value === "private" ? "private" : "public") as "public" | "private";
  let board = createBoard(currentIdentity.pubkey, title, desc, vis);
  if (boardPickerTargetPost) {
    board = addItemToBoard(board, {
      postId: boardPickerTargetPost.id,
      author: boardPickerTargetPost.author,
      captionPreview: (() => {
        const art = parseArticleCaption(boardPickerTargetPost.caption || "");
        return art ? `📰 ${art.title}` : boardPickerTargetPost.caption || "";
      })(),
      mediaUri: boardPickerTargetPost.media_uri,
      note: boardItemNote?.value.trim() || undefined,
      addedAt: Date.now(),
    });
  }
  const existing = loadLocalBoards(currentIdentity.pubkey);
  saveLocalBoards(currentIdentity.pubkey, [board, ...existing]);
  if (board.visibility === "public") {
    void freenet.publishPost(currentIdentity, "thought", serializeBoardPostCaption(board)).catch(() => {});
  }
  boardPickerModal.style.display = "none";
  showToast(`Created board "${board.title}"!`, "info");
  if (userProfileModal.style.display !== "none") drawUviewPosts("boards");
});

document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".save-to-board-btn");
  if (!btn) return;
  const pid = btn.dataset.postId;
  const author = btn.dataset.author;
  if (!pid || !author) return;
  const post = timelinePosts.find((p) => p.id === pid && p.author === author);
  if (post) openBoardPickerModal(post);
});
uviewPostsGallery.addEventListener("keydown", (e) => {
  if ((e as KeyboardEvent).key === "Enter") openProfilePost(e);
});

// ---- P2P Chat & Community Chatrooms ----

const CHAT_LAYOUT_KEY = "radica_chat_layout";
let chatOnlineState = false;

function currentChatLayout(): ChatLayoutMode {
  return "messenger"; // the Classic view is retired: a stored "classic" choice is ignored, its code goes next
}

function applyChatLayoutAttr(mode: ChatLayoutMode) {
  chatModal.dataset.chatLayout = mode;
  chatModal.querySelectorAll<HTMLButtonElement>("[data-layout-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.layoutMode === mode);
  });
  syncMiniPlayerSlot();
}

function setChatFullscreen(on: boolean) {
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

window.addEventListener("message", (e) => {
  if (e.data && e.data.type === "radica_set_app_mode" && e.data.mode === "messenger") {
    document.documentElement.setAttribute("data-app-mode", "messenger");
    document.title = "Radica Messenger";
    safeStorage.setItem(CHAT_LAYOUT_KEY, "messenger");
    setChatFullscreen(true);
    if (isOpen(identityModal)) renderIdentityModal();
    paintModButton();
    if (!isOpen(chatModal)) {
      if (chatModal.dataset.messengerReady) chatModal.style.display = "flex";
      else openChatBtn.click();
    }
  }
});

/** Open the chat at once with a loading bar, draw the conversation after the open chat is painted, then drop the bar. */
async function showChat(load: () => Promise<unknown>) {
  chatModal.dataset.messengerReady = "1";
  applyChatLayoutAttr(currentChatLayout());
  // full screen stays what the reader chose (the button); phones get the whole screen from body.chat-open
  chatModal.classList.add("chat-loading");
  chatModal.style.display = "flex";
  syncMiniPlayerSlot();
  applyFullWidth(document.documentElement.getAttribute("data-fullwidth") === "true");
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); // after the next paint
  try {
    await load();
    messengerChat.showInboxOnMobileIfEmpty();
  } finally {
    chatModal.classList.remove("chat-loading");
    syncMiniPlayerSlot();
  }
}

function openChatWithPeer(peerPubkey?: string, focusThread = true, isSecret = false) {
  if (!requireIdentity("use chat")) return;
  if (peerPubkey) {
    activeChatPeer = peerPubkey;
    activeChatPrivateRoom = null;
    activeChatSecret = isSecret;
  }
  void showChat(async () => {
    const isMessenger = currentChatLayout() === "messenger";
    if (!isMessenger) {
      await renderChatSidebar();
    }
    if (activeChatPrivateRoom) await selectPrivateRoom(activeChatPrivateRoom);
    else if (activeChatPeer) await selectChatPeer(activeChatPeer, activeChatSecret);
    else if (allPrivateRooms.length > 0) await selectPrivateRoom(allPrivateRooms[0]);
    else messengerChat.renderThread();
    if (focusThread && peerPubkey) {
      messengerChat.openThreadOnMobile();
      const open = openRoomId(); // the select above ran behind the inbox on phones
      if (open) markOpenRead(open);
    }
  });
}

openChatBtn.addEventListener("click", () => {
  if (!requireIdentity("use chat")) return;
  if (activeChatPrivateRoom) {
    messengerChat.showInboxOnMobile(); // phones open on the conversations list, not on the last open room
    void showChat(async () => {
      await renderChatSidebar();
      await selectPrivateRoom(activeChatPrivateRoom!);
    });
  } else {
    const chatPeers = currentIdentity
      ? freenet
          .getChatPeers(currentIdentity.pubkey)
          .filter((pk) => pk !== currentIdentity?.pubkey && !freenet.isChatPeerRemoved(currentIdentity!.pubkey, pk))
      : [];
    const discovered = currentIdentity ? freenet.getDiscoveredPeers(currentIdentity.pubkey).map((p) => p.pubkey) : [];
    const validDiscovered = discovered.filter(
      (pk) => pk !== currentIdentity?.pubkey && !freenet.isChatPeerRemoved(currentIdentity!.pubkey, pk)
    );
    const validFollowed = followingKeys.filter(
      (pk) => pk !== currentIdentity?.pubkey && !freenet.isChatPeerRemoved(currentIdentity!.pubkey, pk)
    );
    messengerChat.showInboxOnMobile(); // phones open on the conversations list, not on the last or first chat
    // the last conversation reopens as it was: a Secret Chat stays secret, not the plain DM with the same person
    if (activeChatPeer) openChatWithPeer(activeChatPeer, false, activeChatSecret);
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
    classicVoice.cancelVoiceRec();
  }
  if (open === freenet.feedsPaused) return;
  freenet.feedsPaused = open;
  if (!open && currentIdentity) {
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
  chatBody?.classList.remove("show-rooms");
});

chatCloseBtn.addEventListener("click", () => {
  if (isMessengerApp) return;
  chatModal.style.display = "none";
});

// The rail's places are pages of the main column, one at a time: opening one closes the others, and with none open the
// feed (or the profile page) shows again.
const railPages: [HTMLElement, string][] = [
  [chatModal, "open-chat-btn"],
  [mailModal, "open-mail-btn"],
  [notifsModal, "open-notifs-btn"],
  [identityModal, "open-identity-btn"],
  [settingsModal, "settings-open-btn"],
  [updatesModal, "updates-open-btn"],
  [guideModal, "guide-open-btn"],
  [greenhouseModal, "greenhouse-open-btn"],
  [appsModal, "open-apps-btn"],
  [mediaModal, "open-media-btn"],
  [document.getElementById("tree-modal") as HTMLElement, "open-tree-btn"],
  [communitiesModal, "open-communities-btn"],
  [articlesModal, "open-articles-btn"],
  [musicModal, "open-music-btn"],
  [welcomeModal, ""], // first steps: no rail button
  [blocklistsModal, "blocklists-open-btn"],
  [userProfileModal, ""], // someone's profile: no rail button
];
const isOpen = (el: HTMLElement) => el.style.display !== "none" && el.style.display !== "";
// Radica Messenger: the chat is the base layer under every other page, never closed by one and never closing one
// (a background showChat() — sync, notification, resume — used to close Identity or Settings while they were read)
const isBaseLayer = (el: HTMLElement) => isMessengerApp && el === chatModal;
function closeRailPages(except?: HTMLElement) {
  stopActiveVideos({ keepHost: except ?? null });
  if (
    except !== mediaModal &&
    (currentMomentsFilter === "reels" || document.body.classList.contains("reels-fullscreen-mobile"))
  ) {
    exitReelsToMoments(false);
  }
  for (const [el] of railPages) if (el !== except && isOpen(el) && !isBaseLayer(el)) el.style.display = "none";
}

// ---- Living Tree (Albero di Radica): Interactive Botanical Network Graph ----
const treeModal = document.getElementById("tree-modal") as HTMLElement;
let treeExplorePosts: Post[] | null = null;
/** FreeTunes directory releases, hung on the tree's Music bough (not post authors: they get no root). */
let treeReleases: FtReleaseItem[] = [];

function collectTreePosts(): Post[] {
  const byKey = new Map<string, Post>();
  const add = (p: Post) => {
    if (!p || isHiddenAuthor(p.author)) return;
    byKey.set(`${p.author}:${p.id}`, p);
  };
  for (const p of treeExplorePosts ?? []) add(p);
  for (const p of timelinePosts) add(p);
  for (const p of Object.values(freenet.peerCache || {})) add(p);
  return [...byKey.values()];
}

function collectTreePeers(posts: Post[]): TreePeerInput[] {
  const wot = getWebOfTrust();
  const me = currentIdentity?.pubkey ?? "";
  const now = Date.now();
  const postCountBy = new Map<string, number>();
  const commentCountBy = new Map<string, number>();
  const firstSeenBy = new Map<string, number>();
  const lastActiveBy = new Map<string, number>();

  const noteActivity = (pk: string, ts: number) => {
    if (!pk || !ts) return;
    firstSeenBy.set(pk, Math.min(firstSeenBy.get(pk) ?? Infinity, ts));
    lastActiveBy.set(pk, Math.max(lastActiveBy.get(pk) ?? 0, ts));
  };

  for (const p of posts) {
    postCountBy.set(p.author, (postCountBy.get(p.author) ?? 0) + 1);
    noteActivity(p.author, p.timestamp);
    for (const c of Object.values(p.comments ?? {})) {
      if (!c || c.text === "") continue;
      commentCountBy.set(c.author, (commentCountBy.get(c.author) ?? 0) + 1);
      noteActivity(c.author, c.timestamp);
    }
  }

  const allKeys = new Set<string>([
    ...(me ? [me] : []),
    ...followingKeys,
    ...Object.keys(freenet.knownPeers || {}),
    ...postCountBy.keys(),
    ...commentCountBy.keys(),
  ]);

  const supporterSet = new Set([...supporterKeys, ...ghostkeyKeys]);
  const trustFn = (pk: string) => wot.trustTier(pk);

  return [...allKeys]
    .filter((pk) => pk && !isHiddenAuthor(pk))
    .map((pk) => {
      const postsCnt = postCountBy.get(pk) ?? 0;
      const commentsCnt = commentCountBy.get(pk) ?? 0;
      const lastActive = lastActiveBy.get(pk) ?? 0;
      const joinedAt = firstSeenBy.get(pk) ?? 0;
      const linfaTotal = postsCnt > 0 || commentsCnt > 0 ? linfaOf(posts, pk, trustFn, now).total : 0;
      return {
        pubkey: pk,
        name: getAuthorDisplayName(pk),
        trustTier: wot.trustTier(pk),
        postCount: postsCnt,
        commentCount: commentsCnt,
        linfaTotal,
        fresh: lastActive > 0 && now - lastActive <= 24 * 60 * 60 * 1000,
        joinedAt: Number.isFinite(joinedAt) ? joinedAt : 0,
        supporter: supporterSet.has(pk),
      };
    });
}

// Slim top bar while a lazy page chunk downloads (shown only after 150ms, so cached loads stay invisible).
let pagesLoading = 0;
function withPageLoading<T>(p: Promise<T>): Promise<T> {
  const t = setTimeout(() => document.body.classList.add("page-loading"), 150);
  pagesLoading++;
  const done = () => {
    clearTimeout(t);
    if (--pagesLoading === 0) document.body.classList.remove("page-loading");
  };
  p.then(done, done);
  return p;
}

let treePageModP: Promise<typeof import("./treePage.ts")> | null = null;
function loadTreePage() {
  if (!treePageModP) {
    treePageModP = withPageLoading(import("./treePage.ts")).then((m) => {
      m.initTreePage({
        getPosts: () => {
          const posts = collectTreePosts();
          return [...posts, ...releaseTreePosts(treeReleases.filter((r) => !isHiddenAuthor(r.owner)), posts)];
        },
        getCommunities: () => {
          const hidden = hiddenCommunityIds();
          return allCommunities.filter((c) => !hidden.has(c.id));
        },
        getPeers: () => collectTreePeers(collectTreePosts()),
        getMyPubkey: () => currentIdentity?.pubkey ?? "",
        getMyName: () => (currentIdentity ? getAuthorDisplayName(currentIdentity.pubkey) : "You"),
        getDisplayName: getAuthorDisplayName,
        refreshNetwork: async () => {
          treeReleases = await freenet.freetunesDirectory();
          treeExplorePosts = await freenet.getExploreTimeline(currentIdentity, {
            prefer: currentIdentity
              ? [...new Set([...getWebOfTrust().tier2, ...supporterKeys, ...ghostkeyKeys])]
              : guestPreferKeys(RADICA_MAINTAINER, supporterKeys, ghostkeyKeys),
            skip: isHiddenAuthor,
          });
        },
        onOpenPost: (postId, author) => {
          if (postId.startsWith(FT_TREE_PREFIX)) return openMusicBtn?.click(); // a FreeTunes release: play it in Music
          closeRailPages();
          void showMyPost(postId, author);
        },
        onOpenProfile: (pubkey) => {
          void openUserProfile(pubkey);
        },
        onOpenCommunity: (commId) => {
          const comm = allCommunities.find((c) => c.id === commId) ?? null;
          closeRailPages();
          showProfilePage(false);
          selectCommunity(comm);
        },
        onOpenMilestones: async () => {
          renderMilestones(networkCounts(await freenet.getExploreTimeline(currentIdentity)));
          milestonesModal.style.display = "flex";
          growRoots();
        },
      });
      return m;
    });
  }
  return treePageModP;
}

document.getElementById("open-tree-btn")?.addEventListener("click", () => {
  closeRailPages(treeModal);
  void loadTreePage().then((m) => m.openTreePage());
});
document.getElementById("tree-close-btn")?.addEventListener("click", () => {
  if (treeModal) treeModal.style.display = "none";
});
document.getElementById("feed-open-tree-btn")?.addEventListener("click", () => {
  closeRailPages(treeModal);
  void loadTreePage().then((m) => m.openTreePage());
});
document.getElementById("milestones-open-tree-btn")?.addEventListener("click", () => {
  milestonesModal.style.display = "none";
  closeRailPages(treeModal);
  void loadTreePage().then((m) => m.openTreePage());
});
let feedScrollY = 0; // where the feed was when a page covered it: closing the page returns there
// pressing the button of the page that is open closes it again (before the button's own handler would reopen it)
document.querySelector(".rail")?.addEventListener(
  "click",
  (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>(".rail-btn");
    const page = railPages.find(([, id]) => id && id === btn?.id)?.[0];
    if (page && isOpen(page)) {
      e.stopPropagation();
      if (!closeModal(page)) page.style.display = "none"; // no visible close button (e.g. the messenger layout)
    }
  },
  true
);
for (const [page, btnId] of railPages) {
  new MutationObserver(() => {
    if (!isOpen(mediaModal)) {
      if (document.body.classList.contains("reels-fullscreen-mobile") || currentMomentsFilter === "reels") {
        exitReelsToMoments(false);
      }
      if (activeVideoLightboxClose) activeVideoLightboxClose();
    }
    const wasOpen = document.body.classList.contains("page-open");
    if (isOpen(page)) {
      stopActiveVideos({ keepHost: page });
      if (!wasOpen) {
        feedScrollY = window.scrollY;
        if (!(isMessengerApp && page === chatModal)) pushBackStep("page"); // Back (Android gesture) closes the page instead of leaving Radica
      }
      if (!isBaseLayer(page)) closeRailPages(page);
      window.scrollTo({ top: 0 });
    }
    const open = railPages.some(([el]) => isOpen(el));
    if (!open && isMessengerApp && currentIdentity) {
      if (chatModal.dataset.messengerReady) chatModal.style.display = "flex";
      else openChatBtn.click();
      syncBackBridge();
      return;
    }
    const chatOpen = isOpen(chatModal);
    const mailOpen = isOpen(mailModal);
    document.body.classList.toggle("page-open", open);
    document.body.classList.toggle("chat-open", chatOpen);
    document.body.classList.toggle("mail-open", mailOpen);
    document.body.classList.toggle("chat-fullscreen", chatOpen && chatModal.classList.contains("fullscreen"));
    if (wasOpen && !open) requestAnimationFrame(() => window.scrollTo({ top: feedScrollY }));
    document.getElementById(btnId)?.classList.toggle("active", isOpen(page));
    const isMobileRail = window.matchMedia("(max-width: 768px)").matches;
    const moreSelector = isMobileRail ? "#rail-more-group .rail-btn" : "#rail-utility-group .rail-btn";
    const moreIds = Array.from(document.querySelectorAll(moreSelector), (b) => b.id);
    railMoreBtn?.classList.toggle("active", railPages.some(([el, id]) => moreIds.includes(id) && isOpen(el)));
    syncBackBridge();
  }).observe(page, { attributes: true, attributeFilter: ["style"] });
}

// phones: the conversations list is an overlay; picking a conversation closes it
document.getElementById("chat-rooms-btn")?.addEventListener("click", () => chatBody?.classList.toggle("show-rooms"));
document.querySelector(".chat-peers-sidebar")?.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest(".remove-peer-btn") && t.closest("[data-peer], [data-comm-id], [data-privroom-id]")) chatBody?.classList.remove("show-rooms");
});

if (chatParticipantsToggleBtn && chatBody) {
  chatParticipantsToggleBtn.addEventListener("click", () => {
    // on phones the members panel opens over the conversation, so it starts closed there
    chatBody.classList.toggle(matchMedia("(max-width: 768px)").matches ? "show-members" : "hide-participants");
  });
}

async function clearActiveChat() {
  if (!currentIdentity) return;
  if (activeChatPrivateRoom) {
    if (!(await confirmDialog("Clear all messages in this private encrypted room?", { danger: true }))) return;
    await freenet.clearChatRoom(activeChatPrivateRoom.id);
    await selectPrivateRoom(activeChatPrivateRoom);
  } else if (activeChatPeer) {
    if (!(await confirmDialog("Clear this conversation history?", { danger: true }))) return;
    const roomId = activeChatSecret
      ? freenet.getSecretRoomId(currentIdentity.pubkey, activeChatPeer)
      : freenet.getRoomId(currentIdentity.pubkey, activeChatPeer);
    await freenet.clearChatRoom(roomId);
    await selectChatPeer(activeChatPeer, activeChatSecret);
  }
}

chatClearBtn.addEventListener("click", () => void clearActiveChat());

chatTtlBtn?.addEventListener("click", () => {
  if (!activeChatSecret || !activeChatPeer || !currentIdentity) return;
  const roomId = freenet.getSecretRoomId(currentIdentity.pubkey, activeChatPeer);
  const next = { seconds: nextTtl(freenet.getSecretChatTTL(roomId)), label: "" };
  next.label = formatTtlLabel(next.seconds);
  freenet.setSecretChatTTL(roomId, next.seconds);
  chatTtlBtn.innerHTML = `<span>⏱️ ${next.label}</span>`;
  chatTtlBtn.title = `Disappearing messages timer: ${next.label}`;
  showToast(`Disappearing timer set to ${next.label}`, "info");
  messengerChat.renderThread();
});

newSecretChatBtn?.addEventListener("click", () => {
  messengerChat.openNewChatModal(true);
});
newDirectChatBtn?.addEventListener("click", () => {
  messengerChat.openNewChatModal(false);
});

// The message I am answering, and the messages on screen (to find it again by id).
let replyingTo: ChatMessage | null = null;
let shownMessages: ChatMessage[] = [];

/** A bridge's relay line as `{name, text}`, masked per the reader's setting (layer 1); null for anyone else. */
function chatRelayOf(m: ChatMessage, room: PrivateRoom | null = activeChatPrivateRoom): { name: string; text: string } | null {
  return maskedRelay(m, room, safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0" ? maskProfanity : null);
}

function setReply(m: ChatMessage | null) {
  replyingTo = m;
  chatReplyBar.style.display = m ? "flex" : "none";
  const relay = m ? chatRelayOf(m) : null;
  if (m) chatReplyText.textContent = `Replying to ${m.sender === currentIdentity?.pubkey ? "yourself" : relay ? relay.name : getAuthorDisplayName(m.sender)}: ${chatExcerpt(relay ? relay.text : m.text)}`;
  messengerChat.renderReplyBanner();
}

// Redraws by key: only new, changed or removed children touch the DOM, the rest keep their images, input text and scroll.
// Children listen through delegation on the container. `nodeSrc` keeps the html a child was built from: its live
// outerHTML differs (onerror rewrites src).
const nodeSrc = new WeakMap<Element, string>();
function reconcile(container: HTMLElement, html: string, keyOf: (el: HTMLElement) => string | undefined) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const next = Array.from(tpl.content.children) as HTMLElement[];
  const cur = Array.from(container.children) as HTMLElement[];
  const keyed = (l: HTMLElement[]) => l.length > 0 && l.every((n) => keyOf(n));
  if (!keyed(next) || !keyed(cur)) {
    // empty states and the like: plain redraw
    container.replaceChildren(...Array.from(tpl.content.childNodes));
    for (const n of Array.from(container.children)) nodeSrc.set(n, n.outerHTML);
    return;
  }
  const old = new Map(cur.map((n) => [keyOf(n)!, n]));
  const keep = new Set<Element>();
  let cursor: Element | null = container.firstElementChild;
  for (const n of next) {
    const src = n.outerHTML;
    const ex = old.get(keyOf(n)!);
    const el = ex && nodeSrc.get(ex) === src ? ex : n;
    nodeSrc.set(el, src);
    keep.add(el);
    if (el === cursor) cursor = cursor.nextElementSibling;
    else {
      const nextCur = cursor && cursor === ex ? cursor.nextElementSibling : cursor;
      container.insertBefore(el, cursor);
      cursor = nextCur;
    }
  }
  for (const n of cur) if (!keep.has(n)) n.remove();
}

/** Same as `reconcile`, from html already split per child: an unchanged child is neither parsed nor serialized again. */
function reconcileItems(container: HTMLElement, items: { key: string; html: string }[], keyOf: (el: HTMLElement) => string | undefined) {
  const old = new Map<string, Element>();
  for (const n of Array.from(container.children) as HTMLElement[]) {
    const k = keyOf(n);
    if (k) old.set(k, n);
    else n.remove(); // an empty state drawn before
  }
  const keep = new Set<Element>();
  let cursor: Element | null = container.firstElementChild;
  for (const { key, html } of items) {
    let el = old.get(key);
    if (!el || nodeSrc.get(el) !== html) {
      const tpl = document.createElement("template");
      tpl.innerHTML = html;
      el = tpl.content.firstElementChild!;
      nodeSrc.set(el, html);
    }
    keep.add(el);
    if (el === cursor) cursor = cursor.nextElementSibling;
    else {
      const ex = old.get(key);
      const nextCur = cursor && cursor === ex ? cursor.nextElementSibling : cursor;
      container.insertBefore(el, cursor);
      cursor = nextCur;
    }
  }
  for (const n of old.values()) if (!keep.has(n)) n.remove();
}

// For small lists whose rows get listeners after each draw: an identical draw is skipped (the DOM and its listeners stay).
const lastHtml = new WeakMap<Element, string>();
function setHtmlIfChanged(el: Element, html: string): boolean {
  if (lastHtml.get(el) === html) return false;
  lastHtml.set(el, html);
  el.innerHTML = html;
  return true;
}

function paintChat(html: string | (() => string)) {
  if (currentChatLayout() !== "classic") return;
  reconcile(chatMessagesList, typeof html === "function" ? html() : html, (el) => el.dataset.msgId);
  fillChatMedia(chatMessagesList, (h) => freenet.getMedia(h));
  fillFreepolls(chatMessagesList, pollNet);
  fillFreetunes(chatMessagesList, (id) => freenet.appContract(id), nodeOrigin(), (pk) => freenet.freetunesArtist(pk));
  fillFreenames(chatMessagesList, freenet);
  fillDelta(chatMessagesList, freenet);
  fillOrto(chatMessagesList);
  fillAsocial(chatMessagesList);
  fillFh(chatMessagesList, freenet, nodeOrigin());
  fillWormhole(chatMessagesList);
}

/** Draw the open conversation again, keeping the reader's place. */
async function rerenderChat() {
  const top = chatMessagesList.scrollTop;
  if (activeChatPrivateRoom) await selectPrivateRoom(activeChatPrivateRoom);
  else if (activeChatPeer) await selectChatPeer(activeChatPeer, activeChatSecret);
  chatMessagesList.scrollTop = top;
}

let classicReactPicker: HTMLElement | null = null;
const closeClassicReactPicker = () => {
  classicReactPicker?.remove();
  classicReactPicker = null;
};

function openClassicReactPicker(msgId: string, roomId: string, anchorEl: HTMLElement) {
  if (classicReactPicker && classicReactPicker.dataset.forMsg === msgId) {
    closeClassicReactPicker();
    return;
  }
  closeClassicReactPicker();
  const picker = document.createElement("div");
  picker.className = "rv-react-picker";
  picker.dataset.forMsg = msgId;
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", "Reactions");
  picker.innerHTML = `
    <div class="rv-react-grid">
      ${CHAT_REACTIONS.map((emoji) => `<button type="button" class="rv-react-opt" data-react-opt="${emoji}" title="${emoji}">${emoji}</button>`).join("")}
    </div>
  `;
  document.body.appendChild(picker);
  classicReactPicker = picker;

  const rect = anchorEl.getBoundingClientRect();
  const pWidth = 168;
  const pHeight = 176;

  let left = rect.left;
  if (left + pWidth > window.innerWidth - 12) {
    left = window.innerWidth - pWidth - 12;
  }
  if (left < 12) left = 12;

  let top = rect.top - pHeight - 6;
  if (top < 10) {
    top = rect.bottom + 6;
  }
  picker.style.left = `${Math.round(left)}px`;
  picker.style.top = `${Math.round(top)}px`;

  picker.addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>("[data-react-opt]");
    if (!btn) return;
    const emoji = btn.dataset.reactOpt;
    if (!emoji) return;
    closeClassicReactPicker();
    try {
      await freenet.reactToChatMessage(
        roomId,
        msgId,
        emoji,
        activeChatPrivateRoom ? undefined : activeChatPeer ?? undefined
      );
    } catch (err: any) {
      showToast(`Could not react: ${err.message || err}`, "error");
    }
    await rerenderChat();
  });
}

document.addEventListener("pointerdown", (e) => {
  if (!(e.target as HTMLElement).closest(".rv-react-picker, .rv-open-react-btn")) {
    closeClassicReactPicker();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeClassicReactPicker();
});
chatMessagesList.addEventListener("scroll", closeClassicReactPicker, { passive: true });

chatReplyCancel.addEventListener("click", () => setReply(null));

chatMessagesList.addEventListener("click", async (e) => {
  const t = e.target as HTMLElement;
  const openReact = t.closest<HTMLElement>(".rv-open-react-btn");
  if (openReact) {
    e.stopPropagation();
    openClassicReactPicker(openReact.dataset.msgId!, openReact.dataset.roomId!, openReact);
    return;
  }
  const react = t.closest<HTMLElement>("[data-react]");
  if (react) {
    try {
      await freenet.reactToChatMessage(react.dataset.roomId!, react.dataset.msgId!, react.dataset.react!, activeChatPrivateRoom ? undefined : activeChatPeer ?? undefined);
    } catch (err: any) {
      showToast(`Could not react: ${err.message || err}`, "error");
    }
    await rerenderChat();
    return;
  }
  const delBtn = t.closest<HTMLElement>(".chat-bubble-del");
  if (delBtn) {
    e.stopPropagation();
    const roomId = delBtn.dataset.roomId!;
    const msgId = delBtn.dataset.msgId!;
    if (await confirmDialog("Delete this message?", { danger: true })) {
      shownMessages = shownMessages.filter((m) => m.id !== msgId);
      const bubble = chatMessagesList.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`);
      bubble?.remove();
      messengerChat.renderThread();
      void messengerChat.refreshInbox();
      freenet.deleteChatMessage(roomId, msgId).catch((err) => {
        showToast(`Could not delete: ${err.message || err}`, "error");
        void rerenderChat();
      });
    }
    return;
  }
  const reportBridged = t.closest<HTMLElement>(".rv-report-bridged-btn");
  if (reportBridged) {
    e.stopPropagation();
    const reason = await promptDialog("Report this bridged message. Reason (optional):", { placeholder: "spam, abuse…", okLabel: "Report" });
    if (reason === null) return;
    try {
      await withBusy(reportBridged, "", () => reportChatMessage(reportBridged.dataset.sender!, reportBridged.dataset.msgId!, reason.trim() || "Reported from a bridged room"));
      showToast("Message reported: hidden for you and whoever trusts your list.", "info");
    } catch (err: any) {
      showToast(`Could not report: ${err.message || err}`, "error");
    }
    return;
  }
  const hideBridge = t.closest<HTMLElement>(".rv-hide-bridge-btn");
  if (hideBridge) {
    e.stopPropagation();
    if (!(await confirmDialog("Hide this Matrix bridge on this device? Every message it relays (all Matrix users) disappears for you.", { okLabel: "Hide bridge", danger: true }))) return;
    hideChatAuthor(hideBridge.dataset.sender!);
    return;
  }
  const reply = t.closest<HTMLElement>(".rv-reply-btn");
  if (reply) {
    setReply(shownMessages.find((m) => m.id === reply.dataset.msgId) ?? null);
    chatMessageInput.focus();
    return;
  }
  const jump = t.closest<HTMLElement>(".rv-quote");
  if (jump) chatMessagesList.querySelector(`[data-msg-id="${CSS.escape(jump.dataset.jump!)}"]`)?.scrollIntoView({ block: "center" });
});

function attachBubbleDeleteListeners() {
  // Delegated to chatMessagesList click listener for maximum performance
}

function openRoomId(): string | null {
  if (!currentIdentity) return null;
  if (activeChatPrivateRoom) return activeChatPrivateRoom.id;
  if (activeChatPeer) {
    return activeChatSecret
      ? freenet.getSecretRoomId(currentIdentity.pubkey, activeChatPeer)
      : freenet.getRoomId(currentIdentity.pubkey, activeChatPeer);
  }
  return null;
}

function switchChatLayout(mode: ChatLayoutMode) {
  if (isMessengerApp) mode = "messenger";
  safeStorage.setItem(CHAT_LAYOUT_KEY, mode);
  applyChatLayoutAttr(mode);
  if (mode === "messenger") {
    void messengerChat.refreshInbox();
    messengerChat.renderThread();
    messengerChat.refreshDrawer();
    messengerChat.showInboxOnMobileIfEmpty();
  } else {
    void renderChatSidebar();
    renderChatParticipants();
    if (activeChatPrivateRoom || activeChatPeer) {
      void rerenderChat();
    }
  }
}

const conversation = createConversationState({
  me: () => currentIdentity?.pubkey,
  secretRooms: () => {
    const me = currentIdentity?.pubkey;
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
    await freenet.burnSecretMessage(roomId, msgId, dmPeerOf(roomId, currentIdentity?.pubkey ?? "") ?? undefined, { localOnly: true });
    void messengerChat.refreshInbox();
  },
  sendTyping: (roomId) => freenet.sendTyping(roomId),
  readStore: safeStorage,
  logReadMarks: () => freenet.readMarks(),
  countSince: (roomId, since) => freenet.unreadCount(roomId, currentIdentity?.pubkey ?? "", since),
  publishRead: (roomId, upto) => void freenet.markRoomRead(roomId, upto),
});

const messengerChat = createMessengerChat({
  conversation,
  rootEl: document.getElementById("rm-messenger-card") as HTMLElement,
  pollNet,
  isVisible: () => chatModal.style.display !== "none" && currentChatLayout() === "messenger",
  getIdentity: () => currentIdentity,
  getAllPrivateRooms: () => allPrivateRooms,
  getAllCommunities: () => allCommunities,
  getFollowingKeys: () => followingKeys,
  getActiveState: () => ({
    peer: activeChatPeer,
    isSecret: activeChatSecret,
    privateRoom: activeChatPrivateRoom,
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
    chatMessagesList.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`)?.remove();
    messengerChat.renderThread();
    void messengerChat.refreshInbox();
    const deleteAction = freenet.isSecretRoomId(roomId)
      ? freenet.burnSecretMessage(roomId, msgId, activeChatPeer ?? undefined)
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
    if (!currentIdentity) return;
    try {
      await freenet.setRoomPinnedMessage(currentIdentity, roomId, msgId);
      await rerenderChat();
      showToast(msgId ? "Message pinned 📌" : "Message unpinned", "info");
    } catch (err: any) {
      showToast(`Could not pin message: ${err.message || err}`, "error");
    }
  },
  onClearActiveChat: clearActiveChat,
  onRemovePeer: (peer, secret) => removePeerFromRecent(peer, secret ?? (activeChatSecret && activeChatPeer === peer)),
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
  onSwitchLayout: switchChatLayout,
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
  onReportMessage: reportChatMessage,
  isRoomContentHidden: (room, author, id) =>
    isRoomMessageHidden({ id, sender: author }, room, { policy: getModerationPolicy([]), held: freenet.aiHeldTargets(), me: currentIdentity?.pubkey }),
});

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

const rmInfoDrawer = document.getElementById("rm-info-drawer");

function canStepBackInRadica(): boolean {
  if (activeVideoLightboxClose) return true;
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

function syncBackBridge(): void {
  syncNativeCanStepBack(canStepBackInRadica());
}

// Back, one step at a time: popup -> chat drawer/thread -> chat/rail page -> feed.
// Also works when Android's Back gesture exits HTML fullscreen (where browsers suppress popstate) or inside sandboxed iframes.
function performStepBack(): boolean {
  if (isPickingFile()) return false;
  if (activeVideoLightboxClose) {
    activeVideoLightboxClose();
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
    filter: currentMomentsFilter,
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
new MutationObserver(() => {
  if (messengerChat.isThreadOpenOnMobile() && history.state?.radica !== "thread") pushBackStep("thread");
  syncBackBridge();
}).observe(document.getElementById("rm-workspace")!, { attributes: true, attributeFilter: ["class"] });
if (rmInfoDrawer) {
  new MutationObserver(() => {
    if (rmInfoDrawer.classList.contains("open") && history.state?.radica !== "drawer") pushBackStep("drawer");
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
let pendingFullscreenBack = false;
handleFullscreenBackExit = () => {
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
// no overlaysContent: interactive-widget=resizes-content (and the Android app's own IME padding) already shrink the page;
// overlaying on top of that made the keyboard count twice in the Android app and hid half the composer
virtualKb?.addEventListener?.("geometrychange", syncMobileViewport);

let currentUiZoom = 1;
let lastVvh: number | null = null;
let lastVvt: number | null = null;
let mobileViewportRaf = 0;

function syncMobileViewport() {
  const chatIsOpen = isOpen(chatModal);
  const mailIsOpen = !!(mailModal && isOpen(mailModal));
  const fsActive = !!document.fullscreenElement;
  const textFocused = isMobileTextEntry(document.activeElement);
  if (!chatIsOpen && !mailIsOpen && !fsActive && !textFocused) {
    if (lastVvh !== null) {
      document.documentElement.style.removeProperty("--rm-vvh");
      lastVvh = null;
    }
    if (lastVvt !== null) {
      document.documentElement.style.removeProperty("--rm-vvt");
      lastVvt = null;
    }
    return;
  }
  const vv = window.visualViewport;
  if (!vv || (vv.scale && Math.abs(vv.scale - 1) >= 0.05)) {
    if (lastVvh !== null) {
      document.documentElement.style.removeProperty("--rm-vvh");
      lastVvh = null;
    }
    if (lastVvt !== null) {
      document.documentElement.style.removeProperty("--rm-vvt");
      lastVvt = null;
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
  const zoom = currentUiZoom || 1; // Text Size zooms px too (cached in applyTextSize to avoid style recalc during scroll)
  const heightChanged = h !== lastVvh;
  if (heightChanged) {
    document.documentElement.style.setProperty("--rm-vvh", `${h / zoom}px`);
    lastVvh = h;
  }
  if (t !== lastVvt) {
    document.documentElement.style.setProperty("--rm-vvt", `${t / zoom}px`);
    lastVvt = t;
  }
  if (chatIsOpen && window.scrollY !== 0) window.scrollTo(0, 0);
  if (chatIsOpen && heightChanged) messengerChat.onViewportResize(h);
}

function scheduleSyncMobileViewport() {
  if (mobileViewportRaf) return;
  mobileViewportRaf = requestAnimationFrame(() => {
    mobileViewportRaf = 0;
    syncMobileViewport();
  });
}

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


freenet.onTyping((roomId, sender) => conversation.remoteTyping(roomId, sender));
conversation.onTypingChange((roomId) => {
  if (roomId !== openRoomId() || !chatClassicTypingBar || !chatClassicTypingText) return;
  const typers = conversation.typersIn(roomId);
  chatClassicTypingText.textContent = typers.length ? `${typers.map((s) => getAuthorDisplayName(s)).join(", ")} is typing...` : "";
  chatClassicTypingBar.style.display = typers.length ? "flex" : "none";
});

// one countdown for both chat views; burning the messages themselves is conversation.sweepBurns()'s job
setInterval(() => {
  if (chatModal && chatModal.style.display !== "none" && !document.hidden) {
    if (currentChatLayout() === "messenger" && !messengerChat.hasBurnCountdowns()) return;
    tickBurnCountdowns(chatModal);
  }
}, 500);
startVersionCheck();

applyChatLayoutAttr(currentChatLayout());
document.querySelector(".chat-header")?.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-layout-mode]");
  if (!btn?.dataset.layoutMode) return;
  switchChatLayout(btn.dataset.layoutMode as ChatLayoutMode);
});
function unreadBadge(roomId: string, read: Record<string, number>): string {
  const n = conversation.unread(roomId, read);
  return n ? `<span class="chat-unread-badge" title="${n} unread">${n > 99 ? "99+" : n}</span>` : "";
}

/** Read as of now, unless it sits behind the inbox on phones: the inbox-row tap marks it read when shown. */
function markOpenRead(roomId: string) {
  if (currentChatLayout() !== "messenger" || messengerChat.isThreadVisible()) conversation.markRead(roomId);
  updateChatBadge();
}

async function renderChatSidebar() {
  if (!currentIdentity) return;

  // the conversation on screen is read as of now
  const open = openRoomId();
  if (open) markOpenRead(open);
  const read = conversation.readMarks();

  // 0. Render Private Rooms & Broadcast Channels
  allPrivateRooms = await freenet.getPrivateRooms(currentIdentity);
  if (currentChatLayout() === "messenger") {
    void messengerChat.refreshInbox();
    return;
  }

  const pins = getPinnedSet();

  const channelRooms = allPrivateRooms.filter((r) => r.is_channel);
  channelRooms.sort((a, b) => {
    const aPin = pins.has(`priv:${a.id}`);
    const bPin = pins.has(`priv:${b.id}`);
    if (aPin !== bPin) return Number(bPin) - Number(aPin);
    return (b.created_at || 0) - (a.created_at || 0);
  });

  const groupRooms = allPrivateRooms.filter((r) => !r.is_channel);
  groupRooms.sort((a, b) => {
    const aPin = pins.has(`priv:${a.id}`);
    const bPin = pins.has(`priv:${b.id}`);
    if (aPin !== bPin) return Number(bPin) - Number(aPin);
    return (b.created_at || 0) - (a.created_at || 0);
  });

  // 0a. Render Broadcast Channels
  if (chatChannelsList) {
    if (channelRooms.length === 0) {
      setHtmlIfChanged(chatChannelsList, `<div style="font-size: 0.72rem; color: var(--text-muted); padding: 4px;">No broadcast channels yet.<br/>Click <strong>+</strong> above to start a channel.</div>`);
    } else {
      const channelItems = await Promise.all(
        channelRooms.map(async (r) => {
          const isActive = activeChatPrivateRoom?.id === r.id;
          const isPinned = pins.has(`priv:${r.id}`);
          const name = await freenet.getPrivateRoomDecryptedName(currentIdentity!, r).catch(() => `Channel (${r.id.slice(9, 15)})`);
          return `
            <div class="chat-privroom-item ${isActive ? "active" : ""}" data-privroom-id="${escapeHtml(r.id)}" title="Enter ${escapeHtml(name)}">
              <div style="display: flex; align-items: center; gap: 6px; overflow: hidden;">
                <span>${isPinned ? "📌 " : ""}📢</span>
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(name)}</span>
              </div>
              <span>${unreadBadge(r.id, read)}<span class="chat-privroom-badge">${r.members.length}</span></span>
            </div>
          `;
        })
      );
      const paintedChannels = setHtmlIfChanged(chatChannelsList, channelItems.join(""));
      if (paintedChannels) chatChannelsList.querySelectorAll(".chat-privroom-item").forEach((el) => {
        el.addEventListener("click", () => {
          const rId = (el as HTMLElement).dataset.privroomId!;
          const found = allPrivateRooms.find((r) => r.id === rId);
          if (found) selectPrivateRoom(found);
        });
      });
    }
  }

  // 0b. Render Private Groups
  if (chatPrivateRoomsList) {
    if (groupRooms.length === 0) {
      setHtmlIfChanged(chatPrivateRoomsList, `<div style="font-size: 0.72rem; color: var(--text-muted); padding: 4px;">No private groups yet.<br/>Click <strong>+</strong> to start an E2EE group.</div>`);
    } else {
      const roomItems = await Promise.all(
        groupRooms.map(async (r) => {
          const isActive = activeChatPrivateRoom?.id === r.id;
          const isPinned = pins.has(`priv:${r.id}`);
          // one room that cannot be read must not leave the whole list (and the ones below it) empty
          const name = await freenet.getPrivateRoomDecryptedName(currentIdentity!, r).catch(() => `Private Room (${r.id.slice(9, 15)})`);
          return `
            <div class="chat-privroom-item ${isActive ? "active" : ""}" data-privroom-id="${escapeHtml(r.id)}" title="Enter ${escapeHtml(name)}">
              <div style="display: flex; align-items: center; gap: 6px; overflow: hidden;">
                <span>${isPinned ? "📌 " : ""}${renderIcon("lock", { className: "icon-xs" })}</span>
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(name)}</span>
              </div>
              <span>${unreadBadge(r.id, read)}<span class="chat-privroom-badge">${r.members.length}</span></span>
            </div>
          `;
        })
      );
      const paintedRooms = setHtmlIfChanged(chatPrivateRoomsList, roomItems.join(""));

      if (paintedRooms) chatPrivateRoomsList.querySelectorAll(".chat-privroom-item").forEach((el) => {
        el.addEventListener("click", () => {
          const rId = (el as HTMLElement).dataset.privroomId!;
          const found = allPrivateRooms.find((r) => r.id === rId);
          if (found) selectPrivateRoom(found);
        });
      });
    }
  }

  const me = currentIdentity!.pubkey;
  const myBlocked = freenet.blockedBy(me);
  const localHidden = new Set(hiddenUsers());

  // 1b. Render Secret Chats (PFS)
  if (chatSecretList) {
    const secretPeers = freenet.getSecretChatPeers(currentIdentity.pubkey)
      .filter((pk) => pk && pk !== me && !myBlocked.has(pk) && !localHidden.has(pk));

    if (secretPeers.length === 0) {
      setHtmlIfChanged(chatSecretList, `<div style="font-size: 0.72rem; color: var(--text-muted); padding: 4px;">No secret chats yet.<br/>Click <strong>+</strong> to start an ephemeral PFS chat.</div>`);
    } else {
      secretPeers.sort((a, b) => {
        const aPin = pins.has(`secret:${a}`);
        const bPin = pins.has(`secret:${b}`);
        if (aPin !== bPin) return Number(bPin) - Number(aPin);
        return getAuthorDisplayName(a).localeCompare(getAuthorDisplayName(b));
      });

      setHtmlIfChanged(
        chatSecretList,
        secretPeers
          .map((pk) => {
            const displayName = getAuthorDisplayName(pk);
            const secretRoomId = freenet.getSecretRoomId(me, pk);
            const isActive = activeChatPeer === pk && activeChatSecret && !activeChatPrivateRoom;
            const isPinned = pins.has(`secret:${pk}`);
            return `
              <div class="chat-secret-item ${isActive ? "active" : ""}" data-secret-peer="${escapeHtml(pk)}" title="Secret Chat with ${escapeHtml(displayName)} (PFS)">
                <div style="display: flex; align-items: center; gap: 6px; overflow: hidden; flex: 1;">
                  <img src="${safeUrl(getAuthorAvatarUrl(pk))}" loading="lazy" decoding="async" style="width: 18px; height: 18px; border-radius: 50%; object-fit: cover; flex-shrink: 0;" onerror="this.onerror=null; this.src='${generateDefaultAvatar(pk)}'" />
                  <span style="overflow: hidden; min-width: 0;">
                    <span style="display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${isPinned ? "📌 " : ""}${escapeHtml(displayName)}</span>
                  </span>
                </div>
                ${unreadBadge(secretRoomId, read)}
                <span class="chat-secret-badge">🔐</span>
                <button class="remove-secret-peer-btn" data-secret-peer="${escapeHtml(pk)}" title="Remove secret chat from list" style="background: transparent; border: none; cursor: pointer; color: var(--rv-muted); padding: 2px 4px;">${renderIcon("x", { className: "icon-xs" })}</button>
              </div>
            `;
          })
          .join("")
      );

      if (!chatSecretList.dataset.bound) {
        chatSecretList.dataset.bound = "1";
        chatSecretList.addEventListener("click", (e) => {
          const target = e.target as HTMLElement;
          const rm = target.closest<HTMLElement>(".remove-secret-peer-btn");
          const peer = (rm ?? target.closest<HTMLElement>("[data-secret-peer]"))?.dataset.secretPeer;
          if (!peer) return;
          if (!rm) return void selectChatPeer(peer, true);
          e.stopPropagation();
          freenet.removeSecretChatPeer(me, peer);
          renderChatSidebar();
        });
      }
    }
  }

  // 2. Render Direct Message contacts (excluding self!)
  const rawPeers = Array.from(
    new Set([
      ...freenet.getChatPeers(currentIdentity.pubkey),
      ...followingKeys,
      ...(activeChatPeer && !activeChatSecret ? [activeChatPeer] : []), // an open Secret Chat does not list the plain DM
    ])
  );
  // a conversation I removed stays out of the list (followed or discovered people too) until I open it again
  freenet.warmPeers(rawPeers);
  const knownPeers = rawPeers.filter(
    (pk) => pk && pk !== me && !myBlocked.has(pk) && !localHidden.has(pk) && ((pk === activeChatPeer && !activeChatSecret) || !freenet.isChatPeerRemoved(me, pk))
  );

  if (knownPeers.length === 0) {
    setHtmlIfChanged(chatPeersList, `<div style="font-size: 0.75rem; color: var(--text-muted); padding: 4px;">No direct messages yet.</div>`);
    void messengerChat.refreshInbox();
    return;
  }

  // two contacts can share a name (a Radica one, a River one): tell them apart by key
  const nameCount = new Map<string, number>();
  for (const pk of knownPeers) nameCount.set(getAuthorDisplayName(pk), (nameCount.get(getAuthorDisplayName(pk)) ?? 0) + 1);

  knownPeers.sort((a, b) => {
    const aPin = pins.has(`dm:${a}`);
    const bPin = pins.has(`dm:${b}`);
    if (aPin !== bPin) return Number(bPin) - Number(aPin);
    return getAuthorDisplayName(a).localeCompare(getAuthorDisplayName(b));
  });

  setHtmlIfChanged(chatPeersList, knownPeers
    .map((pk) => {
      const displayName = getAuthorDisplayName(pk);
      const dup = (nameCount.get(displayName) ?? 0) > 1 ? ` <span class="peer-key">${escapeHtml(pk.slice(0, 4))}</span>` : "";
      const isActive = activeChatPeer === pk && !activeChatPrivateRoom;
      const isPinned = pins.has(`dm:${pk}`);
      return `
    <div class="chat-peer-item ${isActive ? "active" : ""}" data-peer="${escapeHtml(pk)}" title="${escapeHtml(pk)}">
      <div style="display: flex; align-items: center; gap: 6px; overflow: hidden; flex: 1;">
        <img src="${safeUrl(getAuthorAvatarUrl(pk))}" loading="lazy" decoding="async" style="width: 18px; height: 18px; border-radius: 50%; object-fit: cover; flex-shrink: 0;" onerror="this.onerror=null; this.src='${generateDefaultAvatar(pk)}'" />
        <span style="overflow: hidden; min-width: 0;">
          <span style="display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${isPinned ? "📌 " : ""}${escapeHtml(displayName)}${dup}</span>
        </span>
      </div>
      ${unreadBadge(freenet.getRoomId(currentIdentity!.pubkey, pk), read)}
      <button class="remove-peer-btn" data-peer="${escapeHtml(pk)}" title="Remove conversation from list">${renderIcon("x", { className: "icon-xs" })}</button>
    </div>
  `;
    })
    .join(""));

  // one delegated listener, bound once, instead of two per row on every render
  if (!chatPeersList.dataset.bound) {
    chatPeersList.dataset.bound = "1";
    chatPeersList.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const rm = target.closest<HTMLElement>(".remove-peer-btn");
      const peer = (rm ?? target.closest<HTMLElement>(".chat-peer-item"))?.dataset.peer;
      if (!peer) return;
      if (!rm) return void selectChatPeer(peer);
      e.stopPropagation();
      removePeerFromRecent(peer);
    });
  }

  void messengerChat.refreshInbox();
}

async function removePeerFromRecent(peer: string, secret = false) {
  if (!currentIdentity || !(await confirmDialog(`Remove ${secret ? "the Secret Chat with " : ""}@${shortenKey(peer)} from recent chats list?`, { danger: true }))) return;
  if (secret) freenet.removeSecretChatPeer(currentIdentity.pubkey, peer);
  else freenet.removeChatPeer(currentIdentity.pubkey, peer);
  if (activeChatPeer === peer) {
    activeChatPeer = null;
    shownMessages = [];
    setReply(null);
    chatPeerInfo.textContent = "Select conversation";
    chatClearBtn.style.display = "none";
    paintChat(`<div class="empty-state" style="padding: 20px;">Conversation removed. Select another room or peer.</div>`);
    messengerChat.renderThread();
    messengerChat.refreshDrawer();
  }
  void renderChatSidebar();
}

async function toggleBlockAuthor(peer: string): Promise<boolean> {
  if (!requireIdentity("block users") || !currentIdentity) return false;
  const me = currentIdentity.pubkey;
  const isBlocked = freenet.blockedBy(me).has(peer);
  const willBlock = !isBlocked;
  if (willBlock) {
    const name = getAuthorDisplayName(peer);
    if (!(await confirmDialog(`Block @${name} (${shortenKey(peer)})?\n\nThey will be added to your blocklist: their feed posts and comments will be hidden, and direct messages & notifications will be blocked.`, { danger: true }))) return false;
  }
  await freenet.setBlocked(peer, willBlock);
  if (willBlock) {
    freenet.removeChatPeer(me, peer);
    if (activeChatPeer === peer) {
      activeChatPeer = null;
      shownMessages = [];
      setReply(null);
      chatPeerInfo.textContent = "Select conversation";
      chatClearBtn.style.display = "none";
      paintChat(`<div class="empty-state" style="padding: 20px;">Contact blocked. Select another room or peer.</div>`);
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

function renderChatParticipants() {
  if (!chatParticipantsList || !chatParticipantsTitle || !chatParticipantsCount || !currentIdentity) return;
  if (currentChatLayout() === "messenger") {
    messengerChat.refreshDrawer();
    return;
  }
  messengerChat.refreshDrawer();

  if (activeChatPrivateRoom) {
    const room = activeChatPrivateRoom;
    const members = [...new Set(room.members)];
    const creator = room.creator;
    chatParticipantsTitle.innerHTML = `<span class="btn-icon-text">${renderIcon("lock", { className: "icon-sm" })} <span>Room Members</span></span>`;
    chatParticipantsCount.textContent = members.length.toString();
    if (chatParticipantsHeaderCount) {
      chatParticipantsHeaderCount.textContent = members.length.toString();
    }

    const isRoomCreator = currentIdentity.pubkey === creator;
    const roomMods = room.moderators ?? [];
    const iAmRoomMod = roomMods.includes(currentIdentity.pubkey);

    const items = members.map((memberPk) => {
      const isCreator = memberPk === creator;
      const isYou = memberPk === currentIdentity!.pubkey;
      const isRoomMod = roomMods.includes(memberPk);
      const canKick = !isYou && !isCreator && (isRoomCreator || (iAmRoomMod && !isRoomMod));
      const peerProfile = freenet.knownPeers[memberPk];
      const displayName = peerProfile?.display_name || personaName(memberPk);
      const shortPk = shortenKey(memberPk);
      const avatarUrl =
        peerProfile?.avatar_url || generateDefaultAvatar(memberPk);

      return `
        <div class="chat-participant-item" data-pubkey="${escapeHtml(memberPk)}" title="Public Key: ${escapeHtml(memberPk)}">
          <img src="${safeUrl(avatarUrl)}" loading="lazy" decoding="async" class="chat-participant-avatar" onerror="this.onerror=null; this.src='${generateDefaultAvatar(memberPk)}'" />
          <div class="chat-participant-details">
            <div class="chat-participant-name">
              <span>${escapeHtml(displayName)}</span>
              ${isCreator ? `<span class="chat-participant-tag creator btn-icon-text">${renderIcon("crown", { className: "icon-xs" })} <span>Creator</span></span>` : ""}
              ${isRoomMod ? `<span class="chat-participant-tag mod btn-icon-text" title="Moderator of this room"><span>🛡 Moderator</span></span>` : ""}
              ${isYou ? `<span class="chat-participant-tag you">You</span>` : ""}
            </div>
            <div class="chat-participant-key">@${shortPk}</div>
          </div>
          <div class="chat-participant-actions">
            ${!isYou ? `<button type="button" class="btn-secondary btn-sm chat-part-dm-btn" data-pubkey="${escapeHtml(memberPk)}" title="Send Direct Message" style="padding: 2px 6px; font-size: 0.7rem;">${renderIcon("chat", { className: "icon-xs" })}</button>` : ""}
            <button type="button" class="btn-secondary btn-sm chat-part-copy-btn" data-pubkey="${escapeHtml(memberPk)}" title="Copy Public Key" style="padding: 2px 6px; font-size: 0.7rem;">${renderIcon("copy", { className: "icon-xs" })}</button>
            ${isRoomCreator && !isYou && !isCreator ? `<button type="button" class="btn-secondary btn-sm chat-part-mod-btn" data-pubkey="${escapeHtml(memberPk)}" data-on="${isRoomMod ? "0" : "1"}" title="${isRoomMod ? "Remove moderator" : "Let this member kick others"}" style="padding: 2px 6px; font-size: 0.7rem;">${isRoomMod ? "Unmod" : "Make mod"}</button>` : ""}
            ${canKick ? `<button type="button" class="btn-secondary btn-sm chat-part-kick-btn btn-icon-text" data-pubkey="${escapeHtml(memberPk)}" title="Kick member from private room" style="padding: 2px 6px; font-size: 0.7rem; color: var(--danger);">${renderIcon("userX", { className: "icon-xs" })} <span>Kick</span></button>` : ""}
          </div>
        </div>
      `;
    });

    const bottomActions = `
      <div style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px;">
        <button type="button" class="btn-primary btn-sm btn-icon-text" id="part-invite-btn" style="width: 100%; font-size: 0.75rem; justify-content: center;">
          ${renderIcon("plus", { className: "icon-xs" })}
          <span>Invite to Room</span>
        </button>
        <button type="button" class="btn-secondary btn-sm btn-icon-text" id="part-copy-link-btn" style="width: 100%; font-size: 0.75rem; justify-content: center;">
          ${renderIcon("share2", { className: "icon-xs" })}
          <span>Share Invite Link</span>
        </button>
        <button type="button" class="btn-secondary btn-sm btn-icon-text" id="part-leave-btn" style="width: 100%; font-size: 0.75rem; justify-content: center; color: var(--danger);">${renderIcon("userX", { className: "icon-xs" })}<span>${isRoomCreator ? "Remove Room" : "Leave Room"}</span></button>
      </div>
    `;

    if (!setHtmlIfChanged(chatParticipantsList, items.join("") + bottomActions)) return; // nothing changed: the rows and their listeners stay

    // Attach listeners for member actions
    chatParticipantsList.querySelectorAll(".chat-part-dm-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const pk = (btn as HTMLElement).dataset.pubkey;
        if (pk) selectChatPeer(pk);
      });
    });

    chatParticipantsList.querySelectorAll(".chat-part-copy-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const pk = (btn as HTMLElement).dataset.pubkey;
        if (pk) {
          navigator.clipboard.writeText(pk);
          showToast(`Public key for member copied to clipboard:\n${pk}`, "info");
        }
      });
    });

    chatParticipantsList.querySelectorAll(".chat-part-mod-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const el = btn as HTMLElement;
        const pk = el.dataset.pubkey;
        if (!pk || !currentIdentity || !activeChatPrivateRoom) return;
        try {
          const updated = await freenet.setPrivateRoomModerator(currentIdentity, activeChatPrivateRoom.id, pk, el.dataset.on === "1");
          await selectPrivateRoom(updated);
        } catch (err: any) {
          showToast(`Could not change moderators: ${err.message || err}`, "error");
        }
      });
    });

    chatParticipantsList.querySelectorAll(".chat-part-kick-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const pk = (btn as HTMLElement).dataset.pubkey;
        if (!pk || !currentIdentity || !activeChatPrivateRoom) return;
        const p = freenet.knownPeers[pk];
        const name = p?.display_name || `@${shortenKey(pk)}`;
        if (
          !(await confirmDialog(
            `Are you sure you want to kick ${name} from this private room?\n\nThey will be removed, the room encryption key will be rotated for remaining members, and they will lose access.`, { danger: true }
          ))
        ) {
          return;
        }
        try {
          const updated = await freenet.kickMemberFromPrivateRoom(
            currentIdentity,
            activeChatPrivateRoom.id,
            pk
          );
          await selectPrivateRoom(updated);
          showToast(`User ${name} was kicked from the private room.`, "info");
        } catch (err: any) {
          showToast(`Could not kick member: ${err.message || err}`, "error");
        }
      });
    });

    const partInviteBtn = chatParticipantsList.querySelector("#part-invite-btn");
    if (partInviteBtn && chatInviteBtn) {
      partInviteBtn.addEventListener("click", () => {
        chatInviteBtn.click();
      });
    }

    chatParticipantsList.querySelector("#part-leave-btn")?.addEventListener("click", () => {
      if (activeChatPrivateRoom) void leaveActivePrivateRoom(activeChatPrivateRoom);
    });

    const partCopyLinkBtn = chatParticipantsList.querySelector("#part-copy-link-btn");
    if (partCopyLinkBtn) {
      partCopyLinkBtn.addEventListener("click", async () => {
        const roomName = await freenet.getPrivateRoomDecryptedName(currentIdentity!, room);
        const link = await inviteLinkOf(room);
        if (link) {
          await navigator.clipboard.writeText(link);
          showToast(`Zero-knowledge invite link copied to clipboard!\n\nAnyone opening this link can decrypt and join "${roomName}".`, "info", 6000);
        }
      });
    }
  } else if (activeChatPeer) {
    const peerPk = activeChatPeer;
    chatParticipantsTitle.innerHTML = `<span class="btn-icon-text">${renderIcon("lock", { className: "icon-sm" })} <span>Direct Chat</span></span>`;
    chatParticipantsCount.textContent = "2";
    if (chatParticipantsHeaderCount) {
      chatParticipantsHeaderCount.textContent = "2";
    }

    const participants = [currentIdentity.pubkey, peerPk];
    const items = participants.map((pk) => {
      const isYou = pk === currentIdentity!.pubkey;
      const peerProfile = freenet.knownPeers[pk];
      const displayName = peerProfile?.display_name || personaName(pk);
      const shortPk = shortenKey(pk);
      const avatarUrl =
        peerProfile?.avatar_url || generateDefaultAvatar(pk);

      return `
        <div class="chat-participant-item" data-pubkey="${escapeHtml(pk)}" title="Public Key: ${escapeHtml(pk)}">
          <img src="${safeUrl(avatarUrl)}" loading="lazy" decoding="async" class="chat-participant-avatar" onerror="this.onerror=null; this.src='${generateDefaultAvatar(pk)}'" />
          <div class="chat-participant-details">
            <div class="chat-participant-name">
              <span>${escapeHtml(displayName)}</span>
              ${isYou ? `<span class="chat-participant-tag you">You</span>` : ""}
            </div>
            <div class="chat-participant-key">@${shortPk}</div>
          </div>
          <div class="chat-participant-actions">
            <button type="button" class="btn-secondary btn-sm chat-part-copy-btn" data-pubkey="${escapeHtml(pk)}" title="Copy Public Key" style="padding: 2px 6px; font-size: 0.7rem;">${renderIcon("copy", { className: "icon-xs" })}</button>
          </div>
        </div>
      `;
    });

    if (!setHtmlIfChanged(chatParticipantsList, items.join(""))) return; // nothing changed: the rows and their listeners stay

    chatParticipantsList.querySelectorAll(".chat-part-copy-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const pk = (btn as HTMLElement).dataset.pubkey;
        if (pk) {
          navigator.clipboard.writeText(pk);
          showToast(`Public key copied to clipboard:\n${pk}`, "info");
        }
      });
    });
  } else {
    chatParticipantsTitle.innerHTML = `<span class="btn-icon-text">${renderIcon("users", { className: "icon-sm" })} <span>Participants</span></span>`;
    chatParticipantsCount.textContent = "0";
    if (chatParticipantsHeaderCount) {
      chatParticipantsHeaderCount.textContent = "0";
    }
    setHtmlIfChanged(chatParticipantsList, `<div style="font-size: 0.75rem; color: var(--text-muted); padding: 8px;">Select a conversation to view members.</div>`);
  }
}

async function leaveActivePrivateRoom(room: PrivateRoom) {
  if (!currentIdentity) return;
  const roomName = await freenet.getPrivateRoomDecryptedName(currentIdentity, room);
  const mine = room.creator === currentIdentity.pubkey;
  const text = mine
    ? `Remove "${roomName}" from your list?\n\nYou made it, so it cannot be deleted from the network: its members keep it and can still chat, but nobody can invite new people. It disappears from your list on all your devices. An invite link brings it back.`
    : `Leave "${roomName}"?\n\nIt disappears from your list. You can join again with an invite link. Messages you already read stay readable on this device.`;
  if (!(await confirmDialog(text, { danger: true }))) return;
  try {
    await freenet.leavePrivateRoom(currentIdentity, room.id);
  } catch (err: any) {
    showToast(`Could not leave the room: ${err.message || err}`, "error");
    return;
  }
  activeChatPrivateRoom = null;
  shownMessages = [];
  setReply(null);
  chatPeerInfo.textContent = "Select conversation";
  chatClearBtn.style.display = "none";
  if (chatInviteBtn) chatInviteBtn.style.display = "none";
  paintChat(`<div class="empty-state" style="padding: 20px;">The room is gone from your list. Select another room or peer.</div>`);
  if (chatParticipantsList) setHtmlIfChanged(chatParticipantsList, "");
  messengerChat.renderThread();
  messengerChat.refreshDrawer();
  void renderChatSidebar();
}

let classicThreadQuery = "";
function filterClassicMessages(msgs: ChatMessage[]): ChatMessage[] {
  if (!classicThreadQuery) return msgs;
  const q = classicThreadQuery.toLowerCase();
  return msgs.filter((m) => {
    return m.text.toLowerCase().includes(q) || getAuthorDisplayName(m.sender).toLowerCase().includes(q);
  });
}

async function selectPrivateRoom(room: PrivateRoom, preserveScroll = false) {
  if (!currentIdentity) return;
  markChatSeen((n) => n.linkRoomId === room.id);
  activeChatPrivateRoom = room;
  activeChatPeer = null;
  updateChatPinBtnUI();

  const decryptedName = await freenet.getPrivateRoomDecryptedName(currentIdentity, room);
  const isChannel = !!room.is_channel;
  const memberCount = () => room.members.length;
  const gardenerActive =
    !room.river &&
    !isChannel &&
    !!AI_REPORTERS[0] &&
    room.members.some((m) => m.toLowerCase() === AI_REPORTERS[0].toLowerCase());
  const badgeHtml = (isChannel
    ? `<span class="chat-security-badge e2ee btn-icon-text" title="Broadcast Channel (Read-Only for Subscribers)"><span>📢</span> <span>Broadcast Channel</span></span>`
    : `<span class="chat-security-badge e2ee btn-icon-text" title="On-device AES-256-GCM + X25519 ECIES">${renderIcon("lock", { className: "icon-xs" })} <span>E2EE Group</span></span>`) +
    (gardenerActive ? ` <span class="chat-security-badge" title="Moderated by 🌱 The Gardener (AI moderation helper)">🌱 AI Mod</span>` : "");
  let linkedBtnHtml = "";
  if (room.linked_room_id) {
    linkedBtnHtml = ` <button type="button" class="btn-secondary btn-sm" id="chat-linked-comments-btn" style="padding: 2px 8px; font-size: 0.72rem; margin-left: 6px; cursor: pointer;">${isChannel ? "💬 Comments Room" : "📢 Main Channel"}</button>`;
  }
  chatPeerInfo.innerHTML = `<strong>${escapeHtml(decryptedName)}</strong> (${memberCount()} ${isChannel ? "subscribers" : "members"}) ${badgeHtml}${linkedBtnHtml}`;

  const me = currentIdentity.pubkey;
  const isOwner = me === room.creator;
  const isMod = (room.moderators ?? []).includes(me);
  const canPost = !room.river && (!isChannel || isOwner || isMod);
  if (chatTtlBtn) chatTtlBtn.style.display = "none";
  chatMessageInput.disabled = !canPost;
  chatMessageInput.placeholder = canPost
    ? (isChannel ? "Broadcast a message to subscribers… (Shift+Enter: new line)" : "Type a message… (Shift+Enter: new line)")
    : "Broadcast channel: only administrators can post messages";
  const chatSendBtn = document.getElementById("chat-send-btn") as HTMLButtonElement | null;
  if (chatSendBtn) chatSendBtn.disabled = !canPost;
  if (chatBtnAttach) chatBtnAttach.disabled = !canPost;
  const allowVoice = canRecordVoice();
  const allowVnote = canCaptureVideoNote();
  if (chatPttBtn) {
    chatPttBtn.hidden = !allowVoice;
    chatPttBtn.disabled = !canPost || !allowVoice;
  }
  if (chatVnoteBtn) {
    chatVnoteBtn.hidden = !allowVnote;
    chatVnoteBtn.disabled = !canPost || !allowVnote;
  }
  if (chatWalkieBtn) chatWalkieBtn.disabled = false;
  const chatSendForm = document.getElementById("chat-send-form") as HTMLFormElement | null;
  if (chatSendForm) chatSendForm.style.display = canPost ? "flex" : "none";
  if (chatSafetyBtn) chatSafetyBtn.style.display = "inline-flex";
  
  if (chatInviteBtn) {
    chatInviteBtn.style.display = "inline-block";
  }
  chatClearBtn.style.display = "inline-block";
  chatClearBtn.title = "Delete entire room conversation history";

  const isMessenger = currentChatLayout() === "messenger";
  if (!isMessenger) {
    renderChatSidebar();
    renderChatParticipants();
  }

  const roomId = room.id;
  markOpenRead(roomId);

  // River rooms are River's: Radica cannot drop a sender there, but hides what my blocks (and the blocklists I follow) cover
  const messages = (await freenet.getPrivateRoomChatMessages(currentIdentity, room)).filter((m) => !isRoomMessageHidden(m, room, { policy: getModerationPolicy([]), held: freenet.aiHeldTargets(), me }));
  shownMessages = messages;

  if (!isMessenger) {
    const wasNearBottom = chatMessagesList.scrollHeight - chatMessagesList.scrollTop - chatMessagesList.clientHeight < 90;
    if (room.river) {
      // reading the room told us who is in it
      renderChatParticipants();
      const count = chatPeerInfo.querySelector("strong")?.nextSibling;
      if (count) count.textContent = ` (${memberCount()} ${isChannel ? "subscribers" : "members"}) `;
    }

    const visibleMessages = filterClassicMessages(messages);
    if (visibleMessages.length === 0) {
      paintChat(classicThreadQuery ? `<div class="empty-state" style="padding: 20px;">No messages matching "${escapeHtml(classicThreadQuery)}".</div>` : `<div class="empty-state" style="padding: 20px;">Welcome to <strong>${escapeHtml(decryptedName)}</strong>!<br/>This room is end-to-end encrypted with an on-device symmetric AES key. Only authorized members can decrypt messages.</div>`);
    } else {
      paintChat(() => visibleMessages
        .map((msg, i) =>
          renderChatMessage({
            msg,
            prev: visibleMessages[i - 1],
            all: visibleMessages,
            roomId,
            isMine: msg.sender === currentIdentity!.pubkey,
            senderName: getAuthorDisplayName(msg.sender),
            badge: msg.sender === room.creator ? `<span class="rv-badge">${renderIcon("crown", { className: "icon-xs" })}</span>` : "",
            canDelete: !room.river,
          })
        )
        .join(""));
    }
    attachBubbleDeleteListeners();
    if (!preserveScroll || wasNearBottom) chatMessagesList.scrollTop = chatMessagesList.scrollHeight;
    const switchedClassic = roomId !== lastClassicRoomId;
    if (switchedClassic) {
      lastClassicRoomId = roomId;
      classicVoice.resetRoomWalkie(roomId, messages);
    } else {
      classicVoice.ingestRoomMessages(
        roomId,
        messages,
        me,
        isHiddenAuthor,
        (sender, caption) => caption.split("\n").find((l) => l.trim())?.trim().slice(0, 80) || getAuthorDisplayName(sender)
      );
      classicVoice.syncWalkieUi();
    }
  }

  if (replyingTo && replyingTo.room_id !== roomId) setReply(null); // another conversation
  if (room.linked_room_id) {
    document.getElementById("chat-linked-comments-btn")?.addEventListener("click", () => {
      const targetRoom = allPrivateRooms.find((r) => r.id === room.linked_room_id);
      if (targetRoom) void selectPrivateRoom(targetRoom);
      else showToast("Linked discussion room not found locally.", "warning");
    });
  }

  if (isMessenger) {
    messengerChat.renderThread(!preserveScroll);
    messengerChat.refreshDrawer();
    void messengerChat.refreshInbox(!preserveScroll);
  }

  freenet.warmPeers([...new Set(messages.map((x) => x.sender))]);
}

function setChatStatus(online: boolean) {
  chatOnlineState = online;
  document.getElementById("chat-status-pill")?.classList.toggle("online", online);
  const t = document.getElementById("chat-status-text");
  if (t) t.textContent = online ? "Connected" : hasLanMesh() ? "Local network" : "Offline";
  messengerChat.updateStatusBanner();
}

chatMessagesList.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>(".post-link");
  if (a) openPostLink.call(a, e);
});
commBannerDesc.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>(".post-link");
  if (a) openPostLink.call(a, e);
});

document.getElementById("chat-join-code-btn")?.addEventListener("click", () => document.getElementById("join-private-room-btn")?.click());

/** Time of a chat message the way River shows it: the clock for today, the date for older ones. */
function chatTime(ts: number): string {
  const d = new Date(ts);
  const clock = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? clock : `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${clock}`;
}

const chatExcerpt = (t: string) => (t.length > 80 ? t.slice(0, 80) + "\u2026" : t).replace(/\s+/g, " ");

/** One chat message: author and time above a rounded bubble; the author is left out when the previous message is theirs and close in time.
 * `all` (the room's messages) lets a reply show what it answers; reactions show as chips under the bubble. */
function renderChatMessage(opts: { msg: ChatMessage; prev?: ChatMessage; all?: ChatMessage[]; roomId: string; isMine: boolean; badge?: string; canDelete: boolean; senderName: string }): string {
  const { msg, prev, all, roomId, isMine, badge, canDelete, senderName } = opts;
  const me = currentIdentity?.pubkey ?? "";
  if (msg.system_event === "join") {
    const members = msg.join_members && msg.join_members.length > 0 ? msg.join_members : [msg.sender];
    const names = members.map((pk) => (pk === me ? "You" : getAuthorDisplayName(pk)));
    let joinText = "";
    if (names.length === 1) joinText = `${escapeHtml(names[0])} joined`;
    else if (names.length === 2) joinText = `${escapeHtml(names[0])} and ${escapeHtml(names[1])} joined`;
    else if (names.length <= 4) joinText = `${escapeHtml(names.slice(0, -1).join(", "))} and ${escapeHtml(names[names.length - 1])} joined`;
    else joinText = `${names.length} people joined`;
    return `<div class="rm-system-event-row" data-msg-id="${escapeHtml(msg.id)}"><span class="rm-system-icon">→]</span> <span class="rm-system-text">${joinText}</span> <span class="rm-system-time">· ${escapeHtml(chatTime(msg.timestamp))}</span></div>`;
  }
  // bridged line: show the Matrix-side name and text, not the relay bot's
  const bridgeRoom = activeChatPrivateRoom?.id === roomId ? activeChatPrivateRoom : null;
  const relay = chatRelayOf(msg, bridgeRoom);
  const grouped = !relay && !!prev && prev.sender === msg.sender && msg.timestamp - prev.timestamp < 5 * 60 * 1000;

  // Read receipt checkmarks (Classic view)
  const peerPk = dmPeerOf(roomId, me);
  const readReceiptHtml = isMine ? checksHtml(deliveryOf(msg, peerPk ? freenet.getPeerReadUpto(roomId, peerPk) : 0, freenet.isOnNetwork(msg.id)), "rv") : "";

  // TTL Disappearing timer badge (Classic view)
  let ttlTagHtml = "";
  const burnAt = burnAtOf(msg);
  if (burnAt) {
    ttlTagHtml = `<span class="rv-ttl-tag" data-burn-at="${burnAt}" data-msg-id="${escapeHtml(msg.id)}" title="Disappearing message">⏱️ <span class="rv-ttl-val"></span></span>`;
  }

  const metaHtml = `<span class="rv-time">${chatTime(msg.timestamp)}${ttlTagHtml}${readReceiptHtml}</span>`;
  const head = grouped
    ? (ttlTagHtml || readReceiptHtml ? `<div class="rv-msg-head grouped">${metaHtml}</div>` : "")
    : `<div class="rv-msg-head"><span class="rv-author">${escapeHtml(isMine ? "You" : relay ? relay.name : senderName)}</span>${relay ? `<span class="rv-badge" title="Relayed from a Matrix room by the room's bridge">via Matrix</span>` : ""}${badge ?? ""}${metaHtml}</div>`;
  const del = canDelete
    ? `<button class="chat-bubble-del" data-room-id="${escapeHtml(roomId)}" data-msg-id="${escapeHtml(msg.id)}" title="Delete message">${renderIcon("trash2", { className: "icon-xs" })}</button>`
    : "";
  const ids = `data-room-id="${escapeHtml(roomId)}" data-msg-id="${escapeHtml(msg.id)}"`;
  const bridgeActions = relay
    ? `<button type="button" class="rv-report-bridged-btn" data-sender="${escapeHtml(msg.sender)}" data-msg-id="${escapeHtml(msg.id)}" title="Report message" aria-label="Report message">${renderIcon("alertTriangle", { size: 13, className: "icon-xs" })}</button><button type="button" class="rv-hide-bridge-btn" data-sender="${escapeHtml(msg.sender)}" title="Hide bridge (hides every message it relays)" aria-label="Hide bridge">${renderIcon("userX", { size: 13, className: "icon-xs" })}</button>`
    : "";
  const actions = `<div class="rv-actions"><button type="button" class="rv-reply-btn" ${ids} title="Reply" aria-label="Reply">\u21A9</button><button type="button" class="rv-open-react-btn" ${ids} title="Add reaction" aria-label="Add reaction">☺</button>${bridgeActions}</div>`;
  const original = msg.reply_to ? all?.find((m) => m.id === msg.reply_to) : undefined;
  const origRelay = original ? chatRelayOf(original, bridgeRoom) : null;
  const quote = msg.reply_to
    ? `<div class="rv-quote" data-jump="${escapeHtml(msg.reply_to)}"><b>${original ? escapeHtml(original.sender === me ? "You" : origRelay ? origRelay.name : getAuthorDisplayName(original.sender)) : "Message"}</b> ${original ? escapeHtml(chatExcerpt(summarizeChatMediaText(origRelay ? origRelay.text : original.text))) : "not available"}</div>`
    : "";
  const chips = Object.entries(msg.reactions ?? {})
    .filter(([e, who]) => CHAT_REACTIONS.includes(e) && who.length)
    .map(([e, who]) => `<button type="button" class="rv-chip${who.includes(me) ? " mine" : ""}" data-react="${e}" ${ids} title="${escapeHtml(who.map((w) => (w === me ? "You" : getAuthorDisplayName(w))).join(", "))}">${e} ${who.length}</button>`)
    .join("");
  const face = isMine || grouped ? "" : `<img class="rv-avatar" alt="" loading="lazy" decoding="async" src="${safeUrl(getAuthorAvatarUrl(msg.sender))}" onerror="this.onerror=null; this.src='${generateDefaultAvatar(msg.sender)}'" />`;
  const { items: mediaItems, caption: textWithoutMedia } = parseChatMedia(relay ? relay.text : msg.text);
  const mediaCards = chatMediaCardsHtml(mediaItems, textWithoutMedia);
  const embeddedCards = freetunesCard(textWithoutMedia) + freepollsCard(textWithoutMedia) + freenamesCard(textWithoutMedia) + deltaCard(textWithoutMedia) + ortoCard(textWithoutMedia) + asocialCard(textWithoutMedia) + fhCard(textWithoutMedia, nodeOrigin()) + wormholeCard(textWithoutMedia, nodeOrigin()) + freetreeCard(textWithoutMedia, nodeOrigin()) + sporeRadioCard(textWithoutMedia);
  const bodyText = textWithoutMedia ? renderChatText(textWithoutMedia, getAuthorDisplayName) : "";
  return `<div class="chat-bubble ${isMine ? "mine" : "theirs"}${grouped ? " grouped" : ""}" data-msg-id="${escapeHtml(msg.id)}">${face}${head}<div class="rv-bubble">${del}${actions}${quote}${bodyText}${embeddedCards}${mediaCards}</div>${chips ? `<div class="rv-chips">${chips}</div>` : ""}</div>`;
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
function appendChatMessageToView(opts: {
  msg: ChatMessage;
  prev?: ChatMessage;
  all?: ChatMessage[];
  roomId: string;
  isMine: boolean;
  badge?: string;
  canDelete: boolean;
  senderName: string;
}) {
  if (currentChatLayout() === "classic") {
    chatMessagesList.querySelector(".empty-state")?.remove();
    chatMessagesList.insertAdjacentHTML("beforeend", renderChatMessage(opts));
    tickBurnCountdowns(chatMessagesList);
    fillChatMedia(chatMessagesList, (h) => freenet.getMedia(h));
    fillFreepolls(chatMessagesList, pollNet);
    fillFreetunes(chatMessagesList, (id) => freenet.appContract(id), nodeOrigin(), (pk) => freenet.freetunesArtist(pk));
    fillFreenames(chatMessagesList, freenet);
    fillDelta(chatMessagesList, freenet);
    fillOrto(chatMessagesList);
    fillAsocial(chatMessagesList);
    fillFh(chatMessagesList, freenet, nodeOrigin());
    fillWormhole(chatMessagesList);
  }




  shownMessages.push(opts.msg);
  chatMessagesList.scrollTop = chatMessagesList.scrollHeight;
  messengerChat.renderThread(true);
  scheduleChatInboxRefresh(true);
}

async function selectChatPeer(peerPubkey: string, isSecret = false, preserveScroll = false) {
  if (!currentIdentity) return;
  markChatSeen((n) => n.from === peerPubkey && !!n.isSecret === isSecret && !(n.linkRoomId && !n.linkRoomId.includes(":"))); // a room id without ":" is a private room, not a DM
  activeChatPeer = peerPubkey;
  activeChatSecret = isSecret;
  activeChatPrivateRoom = null;
  updateChatPinBtnUI();
  if (chatInviteBtn) chatInviteBtn.style.display = "none";
  if (chatSafetyBtn) chatSafetyBtn.style.display = "inline-flex";
  if (chatBtnAttach) chatBtnAttach.disabled = false;
  const allowVoice = canRecordVoice();
  const allowVnote = canCaptureVideoNote();
  if (chatPttBtn) {
    chatPttBtn.hidden = !allowVoice;
    chatPttBtn.disabled = !allowVoice;
  }
  if (chatVnoteBtn) {
    chatVnoteBtn.hidden = !allowVnote;
    chatVnoteBtn.disabled = !allowVnote;
  }
  if (chatWalkieBtn) chatWalkieBtn.disabled = false;
  const chatSendFormPeer = document.getElementById("chat-send-form") as HTMLFormElement | null;
  if (chatSendFormPeer) chatSendFormPeer.style.display = "flex";

  const name = getAuthorDisplayName(peerPubkey);
  const badgeHtml = isSecret
    ? `<span class="chat-security-badge e2ee btn-icon-text" style="background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.4);" title="Protected by ephemeral ratchet keys (Forward Secrecy). Stored on this device only.">${renderIcon("lock", { className: "icon-xs" })} <span>🔐 Secret Chat</span></span>`
    : `<span class="chat-security-badge e2ee btn-icon-text" title="End-to-End Encrypted via X25519 ECDH + AES-256-GCM">${renderIcon("lock", { className: "icon-xs" })} <span>E2EE Private</span></span>`;
  chatPeerInfo.innerHTML = `<strong>${escapeHtml(name)}</strong> <span style="font-size: 0.75rem; color: var(--text-muted); font-family: monospace;">(@${shortenKey(personaName(peerPubkey))})</span> ${badgeHtml}`;
  if (chatTtlBtn) {
    if (isSecret) {
      const curTtl = freenet.getSecretChatTTL(freenet.getSecretRoomId(currentIdentity.pubkey, peerPubkey));
      const ttlLabel = formatTtlLabel(curTtl);
      chatTtlBtn.style.display = "inline-flex";
      chatTtlBtn.innerHTML = `<span>⏱️ ${ttlLabel}</span>`;
      chatTtlBtn.title = `Disappearing messages timer: ${ttlLabel}`;
      chatMessageInput.placeholder = `Secret message to ${name} (ephemeral)… (Shift+Enter: new line)`;
    } else {
      chatTtlBtn.style.display = "none";
      chatMessageInput.placeholder = "Type a message... (Shift+Enter: new line)";
    }
  }
  chatClearBtn.style.display = "inline-block";
  chatClearBtn.title = "Delete entire conversation history";

  const isMessenger = currentChatLayout() === "messenger";
  if (!isMessenger) {
    renderChatSidebar();
    renderChatParticipants();
  }

  const roomId = isSecret
    ? freenet.getSecretRoomId(currentIdentity.pubkey, peerPubkey)
    : freenet.getRoomId(currentIdentity.pubkey, peerPubkey);

  markOpenRead(roomId);

  const messages = isSecret
    ? await freenet.getSecretChatMessages(currentIdentity, peerPubkey)
    : await freenet.getChatMessages(currentIdentity, peerPubkey);
  shownMessages = messages;
  if (isSecret) conversation.sweepBurns();

  if (!isMessenger) {
    const wasNearBottom = chatMessagesList.scrollHeight - chatMessagesList.scrollTop - chatMessagesList.clientHeight < 90;
    const visibleMessages = filterClassicMessages(messages);
    if (visibleMessages.length === 0) {
      paintChat(classicThreadQuery ? `<div class="empty-state" style="padding: 20px;">No messages matching "${escapeHtml(classicThreadQuery)}".</div>` : (isSecret ? `<div class="empty-state" style="padding: 20px;">🔒 Secret Chat started. Messages use ephemeral ratchet keys (Forward Secrecy), exist only on this device, and can auto-destruct.</div>` : `<div class="empty-state" style="padding: 20px;">No messages yet. Direct messages are End-to-End Encrypted (E2EE).</div>`));
    } else {
      paintChat(() => visibleMessages
        .map((msg, i) =>
          renderChatMessage({
            msg,
            prev: visibleMessages[i - 1],
            all: visibleMessages,
            roomId,
            isMine: msg.sender === currentIdentity!.pubkey,
            senderName: getAuthorDisplayName(msg.sender),
            canDelete: true,
          })
        )
        .join(""));
      tickBurnCountdowns(chatMessagesList);
    }
    attachBubbleDeleteListeners();
    chatMessageInput.disabled = false;
    chatMessageInput.placeholder = "Type a message… (Shift+Enter: new line)";
    const chatSendBtn = document.getElementById("chat-send-btn") as HTMLButtonElement | null;
    if (chatSendBtn) chatSendBtn.disabled = false;
    if (!preserveScroll || wasNearBottom) chatMessagesList.scrollTop = chatMessagesList.scrollHeight;
    const switchedClassic = roomId !== lastClassicRoomId;
    if (switchedClassic) {
      lastClassicRoomId = roomId;
      classicVoice.resetRoomWalkie(roomId, messages);
    } else {
      classicVoice.ingestRoomMessages(
        roomId,
        messages,
        currentIdentity!.pubkey,
        isHiddenAuthor,
        (sender, caption) => caption.split("\n").find((l) => l.trim())?.trim().slice(0, 80) || getAuthorDisplayName(sender)
      );
      classicVoice.syncWalkieUi();
    }
  }

  if (replyingTo && replyingTo.room_id !== roomId) setReply(null); // another conversation

  if (isMessenger) {
    messengerChat.renderThread(!preserveScroll);
    messengerChat.refreshDrawer();
    void messengerChat.refreshInbox(!preserveScroll);
  }

  freenet.warmPeers([...new Set(messages.map((x) => x.sender))]);
}

async function sendActiveChatText(rawText: string, sourceBox?: HTMLElement, onAccepted?: () => void): Promise<boolean> {
  if (!currentIdentity) return false;
  const text = rawText.trim();
  if (!text) return false;
  if (!activeChatPrivateRoom && !activeChatPeer) return false;

  if (activeChatPeer && isHiddenAuthor(activeChatPeer)) {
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
    const bubble = chatMessagesList.querySelector(`[data-msg-id="${optId}"]`);
    // a reload while sending may already show the real message: then drop the placeholder instead of showing it twice
    if (!sameId && shownMessages.some((m) => m.id === sentMsg.id)) {
      bubble?.remove();
      shownMessages = shownMessages.filter((m) => m.id !== optId);
    } else {
      bubble?.setAttribute("data-msg-id", sentMsg.id);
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
    chatMessagesList.querySelector(`[data-msg-id="${optId}"]`)?.remove();
    shownMessages = shownMessages.filter((m) => m.id !== optId);
    messengerChat.renderThread();
    scheduleChatInboxRefresh(true);
  };

  if (activeChatPrivateRoom) {
    const room = activeChatPrivateRoom;
    const roomId = room.id;
    const roomKey = `freenet_chat_${roomId}`;
    const optId = `msg_opt_${Date.now()}`;
    const optMsg: ChatMessage = {
      id: optId,
      room_id: roomId,
      private_room_id: roomId,
      sender: currentIdentity.pubkey,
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
    appendChatMessageToView({
      msg: optMsg,
      prev: shownMessages[shownMessages.length - 1],
      all: shownMessages,
      roomId,
      isMine: true,
      canDelete: true,
      senderName: "You",
    });
    freenet.sendPrivateRoomChatMessage(currentIdentity, room, finalText, replyTo).then((sentMsg) => {
      if (room.river) {
        if (activeChatPrivateRoom?.id === room.id) void selectPrivateRoom(room);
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

  if (activeChatPeer) {
    const peer = activeChatPeer;
    const roomId = activeChatSecret
      ? freenet.getSecretRoomId(currentIdentity.pubkey, peer)
      : freenet.getRoomId(currentIdentity.pubkey, peer);
    const roomKey = `freenet_chat_${roomId}`;
    const raw = safeStorage.getItem(roomKey);
    const list: ChatMessage[] = raw ? JSON.parse(raw) : [];
    // a Secret Chat message is stored before it is delivered: with the placeholder's id it replaces it, not doubles it
    const optId = activeChatSecret ? `scmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` : `msg_opt_${Date.now()}`;
    const effectiveTtl = activeChatSecret ? freenet.getSecretChatTTL(roomId) : undefined;
    const burnAt = effectiveTtl && effectiveTtl > 0 ? (Date.now() + effectiveTtl * 1000) : undefined;
    const optMsg: ChatMessage = {
      id: optId,
      room_id: roomId,
      sender: currentIdentity.pubkey,
      recipient: peer,
      text: finalText,
      timestamp: Date.now(),
      sig: "",
      enc_pub: currentIdentity.encPub,
      is_secret: activeChatSecret,
      ttl_seconds: effectiveTtl,
      burn_at: burnAt,
      ...(replyTo ? { reply_to: replyTo } : {}),
    };
    list.push(optMsg);
    safeStorage.setItem(roomKey, JSON.stringify(list));
    appendChatMessageToView({
      msg: activeChatSecret ? { ...optMsg, pending: true } : optMsg, // a Secret Chat placeholder has its real id: say it is still sealing
      prev: shownMessages[shownMessages.length - 1],
      all: shownMessages,
      roomId,
      isMine: true,
      canDelete: true,
      senderName: "You",
    });

    const sendPromise = activeChatSecret
      ? freenet.sendSecretChatMessage(currentIdentity, peer, finalText, effectiveTtl, replyTo, optId)
      : freenet.sendChatMessage(currentIdentity, peer, finalText, replyTo);

    sendPromise.then((sentMsg) => {
      resolveOptimistic(optId, sentMsg, roomKey);
      if (activeChatSecret && effectiveTtl && effectiveTtl > 0) {
        conversation.sweepBurns();
      }
    }).catch((err) => {
      console.error(activeChatSecret ? "Secret chat error:" : "Direct chat error:", err);
      showToast(`Could not send message: ${err.message || err}`, "error");
      rejectOptimistic(optId, roomKey);
    });
    return true;
  }

  return false;
}

let classicStagedMedia: PreparedChatMedia | null = null;
function setClassicStagedMedia(next: PreparedChatMedia | null) {
  if (classicStagedMedia?.previewUrl && classicStagedMedia.previewUrl !== next?.previewUrl) {
    try {
      URL.revokeObjectURL(classicStagedMedia.previewUrl);
    } catch {}
  }
  classicStagedMedia = next;
  if (!chatMediaStage || !chatMediaStagePreview || !chatMediaStageLabel) return;
  if (!next) {
    chatMediaStage.classList.remove("open");
    chatMediaStage.style.display = "none";
    chatMediaStagePreview.innerHTML = "";
    chatMediaStageLabel.textContent = "";
    return;
  }
  chatMediaStage.classList.add("open");
  chatMediaStage.style.display = "flex";
  if (next.kind === "img" && next.previewUrl) {
    chatMediaStagePreview.innerHTML = `<img src="${next.previewUrl}" alt="" style="max-height: 48px; border-radius: 6px;" />`;
    chatMediaStageLabel.textContent = `Photo · ${next.width || "?"}×${next.height || "?"} · ${formatBytes(next.sizeBytes || 0)}`;
  } else if (next.kind === "vnote") {
    chatMediaStagePreview.innerHTML = next.previewUrl
      ? `<img src="${next.previewUrl}" alt="" style="width: 44px; height: 44px; border-radius: 50%; object-fit: cover;" />`
      : `<span style="display:grid;place-items:center;">${renderIcon("video", { size: 20 })}</span>`;
    chatMediaStageLabel.textContent = `Video message · ${formatMediaDuration(next.durationSec)} · ${formatBytes(next.sizeBytes || 0)}`;
  } else if ((next.kind === "audio" || next.kind === "voice") && next.previewUrl) {
    chatMediaStagePreview.innerHTML = `<span style="display:grid;place-items:center;">${renderIcon("music", { size: 20 })}</span>`;
    chatMediaStageLabel.textContent = `Audio memo · ${formatBytes(next.sizeBytes || 0)}`;
  } else {
    chatMediaStagePreview.innerHTML = `<span style="display:grid;place-items:center;">${renderIcon("fileText", { size: 20 })}</span>`;
    chatMediaStageLabel.textContent = `${next.filename || "File"} · ${formatBytes(next.sizeBytes || 0)}`;
  }
}

function isClassicChatVisible(): boolean {
  return (
    currentChatLayout() === "classic" &&
    chatModal.style.display !== "none" &&
    chatModal.style.display !== ""
  );
}

async function sendClassicPreparedImmediate(prep: PreparedChatMedia) {
  if (chatMessageInput.disabled || (!activeChatPeer && !activeChatPrivateRoom)) {
    if (prep.previewUrl) {
      try {
        URL.revokeObjectURL(prep.previewUrl);
      } catch {}
    }
    return;
  }
  try {
    const token = await sendChatAttachment(prep, (b) => freenet.putMedia(b));
    await sendActiveChatText(token, chatMessageInput);
  } catch (err: any) {
    showToast(`Could not send media: ${err.message || err}`, "error");
  } finally {
    if (prep.previewUrl) {
      try {
        URL.revokeObjectURL(prep.previewUrl);
      } catch {}
    }
  }
}

const classicVoice = createChatVoiceController({
  store: safeStorage,
  elements: {
    walkieBtn: chatWalkieBtn,
    walkieBar: chatWalkieBar,
    walkieText: chatWalkieText,
    walkieResumeBtn: chatWalkieResumeBtn,
    walkieOffBtn: chatWalkieOffBtn,
    pttBtn: chatPttBtn,
    pttBar: chatPttBar,
    pttTimer: chatPttTimer,
    pttHint: chatPttHint,
    pttSendBtn: chatPttSendBtn,
    pttCancelBtn: chatPttCancelBtn,
    pttMeterBars: chatPttMeterBars,
  },
  isVisible: isClassicChatVisible,
  hasConversation: () => Boolean(activeChatPeer || activeChatPrivateRoom),
  isComposerDisabled: () => chatMessageInput.disabled,
  openRoomId: () => openRoomId() || "",
  getShownMessages: () => shownMessages,
  getDraftText: () => chatMessageInput.value,
  focusComposer: () => chatMessageInput.focus(),
  getMessagesContainer: () => chatMessagesList,
  onStagePrepared: (prep) => setClassicStagedMedia(prep),
  onSendPrepared: (prep) => sendClassicPreparedImmediate(prep),
  onFallbackAudioPicker: () => {
    if (chatFileAudio) {
      chatFileAudio.value = "";
      chatFileAudio.click();
    }
  },
  showToast: (msg, type) => showToast(msg, type),
});
classicVoice.bindEvents();

setVoiceEndedHandler((endedHash) => {
  if (currentChatLayout() === "messenger") messengerChat.onVoiceEnded(endedHash);
  else classicVoice.onVoiceEnded(endedHash);
});

async function processClassicVideoNote(file: File | Blob) {
  if (chatMessageInput.disabled || (!activeChatPeer && !activeChatPrivateRoom)) return;
  try {
    showToast("Preparing circular video note (checking frames on device)…", "info");
    const prep = await prepareChatVideoNote(file, {
      scan: analyzeImageFile,
      stopAt: NSFW_BLOCK,
    });
    setClassicStagedMedia(prep);
    chatMessageInput.focus();
  } catch (err: any) {
    showToast(err.message || String(err), "error");
  }
}

chatVnoteBtn?.addEventListener("click", () => {
  if (chatFileVideo) {
    chatFileVideo.value = "";
    chatFileVideo.click();
  }
});

chatFileVideo?.addEventListener("change", async () => {
  const f = chatFileVideo.files?.[0];
  if (!f) return;
  await processClassicVideoNote(f);
});

chatMediaStageCancel?.addEventListener("click", () => setClassicStagedMedia(null));

// File Pickers for Classic Chat
chatFileImage?.addEventListener("change", async () => {
  const f = chatFileImage.files?.[0];
  if (!f) return;
  try {
    showToast("Optimizing photo for Freenet…", "info");
    const prep = await prepareChatImageFile(f);
    setClassicStagedMedia(prep);
    chatMessageInput.focus();
  } catch (err: any) {
    showToast(err.message || String(err), "error");
  }
});

chatFileAudio?.addEventListener("change", async () => {
  const f = chatFileAudio.files?.[0];
  if (!f) return;
  try {
    showToast("Preparing audio file…", "info");
    const prep = await prepareChatAudioFile(f, "audio");
    setClassicStagedMedia(prep);
    chatMessageInput.focus();
  } catch (err: any) {
    showToast(err.message || String(err), "error");
  }
});

chatFileDoc?.addEventListener("change", async () => {
  const f = chatFileDoc.files?.[0];
  if (!f) return;
  try {
    showToast("Preparing document file…", "info");
    const prep = await prepareChatDocFile(f);
    setClassicStagedMedia(prep);
    chatMessageInput.focus();
  } catch (err: any) {
    showToast(err.message || String(err), "error");
  }
});

// Attachment plus button & popover menu for Classic Chat
chatBtnAttach?.addEventListener("click", (e) => {
  e.stopPropagation();
  const vBtn = chatAttachMenu?.querySelector<HTMLElement>('[data-chat-attach="voice"]');
  if (vBtn) vBtn.style.display = canRecordVoice() ? "flex" : "none";
  const vnBtn = chatAttachMenu?.querySelector<HTMLElement>('[data-chat-attach="vnote"]');
  if (vnBtn) vnBtn.style.display = canCaptureVideoNote() ? "flex" : "none";
  chatAttachMenu?.classList.toggle("open");
});
document.addEventListener("click", () => chatAttachMenu?.classList.remove("open"));

chatAttachMenu?.addEventListener("click", async (e) => {
  e.stopPropagation();
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-chat-attach]");
  if (!btn) return;
  chatAttachMenu?.classList.remove("open");
  const kind = btn.dataset.chatAttach;
  if (!currentIdentity) return;

  if (kind === "image") {
    if (chatFileImage) {
      chatFileImage.value = "";
      chatFileImage.click();
    }
  } else if (kind === "audio") {
    if (chatFileAudio) {
      chatFileAudio.value = "";
      chatFileAudio.click();
    }
  } else if (kind === "voice") {
    if (canRecordVoice()) void classicVoice.startPtt(true, null);
  } else if (kind === "vnote") {
    if (!canCaptureVideoNote()) return;
    if (chatFileVideo) {
      chatFileVideo.value = "";
      chatFileVideo.click();
    }
  } else if (kind === "file") {
    if (chatFileDoc) {
      chatFileDoc.value = "";
      chatFileDoc.click();
    }
  } else if (kind === "mention") {
    chatMessageInput.value += (chatMessageInput.value && !chatMessageInput.value.endsWith(" ") ? " " : "") + "@";
    fitChatInput();
    chatMessageInput.focus();
    chatMessageInput.dispatchEvent(new Event("input", { bubbles: true }));
  } else if (kind === "my-key") {
    chatMessageInput.value += (chatMessageInput.value ? "\n" : "") + currentIdentity.pubkey;
    fitChatInput();
    chatMessageInput.focus();
  } else if (kind === "room-link") {
    const room = activeChatPrivateRoom ?? allPrivateRooms[0];
    if (!room) {
      showToast("You don't have any private rooms to share yet.", "warning");
      return;
    }
    const link = await inviteLinkOf(room);
    if (link) {
      const rName = await freenet.getPrivateRoomDecryptedName(currentIdentity, room);
      chatMessageInput.value += (chatMessageInput.value ? "\n" : "") + `Invite to "${rName}": ${link}`;
      fitChatInput();
      chatMessageInput.focus();
    }
  } else if (kind === "poll") {
    if (!openRoomId()) {
      showToast("Select a conversation first.", "warning");
      return;
    }
    messengerChat.openPollModal();
  }
});

// Drag and drop support on Classic Chat composer
const handleClassicDropFiles = async (files: FileList | null) => {
  if (!files || !files.length) return;
  const file = files[0];
  try {
    if (file.type.startsWith("image/")) {
      showToast("Optimizing dropped photo…", "info");
      const prep = await prepareChatImageFile(file);
      setClassicStagedMedia(prep);
      chatMessageInput.focus();
    } else if (file.type.startsWith("audio/")) {
      showToast("Preparing dropped audio…", "info");
      const prep = await prepareChatAudioFile(file, "audio");
      setClassicStagedMedia(prep);
      chatMessageInput.focus();
    } else if ((file.type.startsWith("video/") || normalizeVideoMime(file.type, file.name)) && file.size <= MAX_VNOTE_BYTES) {
      await processClassicVideoNote(file);
    } else {
      showToast("Preparing dropped document…", "info");
      const prep = await prepareChatDocFile(file);
      setClassicStagedMedia(prep);
      chatMessageInput.focus();
    }
  } catch (err: any) {
    showToast(err.message || String(err), "error");
  }
};

chatSendForm.addEventListener("dragover", (e) => {
  e.preventDefault();
  chatSendForm.style.borderColor = "var(--rv-accent)";
});
chatSendForm.addEventListener("dragleave", () => {
  chatSendForm.style.borderColor = "var(--border)";
});
chatSendForm.addEventListener("drop", (e) => {
  e.preventDefault();
  chatSendForm.style.borderColor = "var(--border)";
  void handleClassicDropFiles(e.dataTransfer?.files ?? null);
});

chatMessageInput.addEventListener("paste", async (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (!file) continue;
      e.preventDefault();
      try {
        showToast("Processing pasted image…", "info");
        const prep = await prepareChatImageFile(file);
        setClassicStagedMedia(prep);
        chatMessageInput.focus();
      } catch (err: any) {
        showToast(err.message || String(err), "error");
      }
      return;
    }
  }
});

// In-thread Search listeners for Classic Chat
let classicSearchTimer = 0;
chatSearchBtn?.addEventListener("click", () => {
  if (!chatThreadSearchBar) return;
  const isHidden = chatThreadSearchBar.style.display === "none";
  chatThreadSearchBar.style.display = isHidden ? "flex" : "none";
  if (isHidden) {
    chatThreadSearchInput?.focus();
  } else {
    clearTimeout(classicSearchTimer);
    classicThreadQuery = "";
    if (chatThreadSearchInput) chatThreadSearchInput.value = "";
    void rerenderChat();
  }
});

chatThreadSearchInput?.addEventListener("input", () => {
  classicThreadQuery = (chatThreadSearchInput.value || "").trim().toLowerCase();
  clearTimeout(classicSearchTimer);
  classicSearchTimer = window.setTimeout(() => void rerenderChat(), 120);
});

chatThreadSearchClose?.addEventListener("click", () => {
  clearTimeout(classicSearchTimer);
  classicThreadQuery = "";
  if (chatThreadSearchInput) chatThreadSearchInput.value = "";
  if (chatThreadSearchBar) chatThreadSearchBar.style.display = "none";
  void rerenderChat();
});

// Safety Number Verification button for Classic Chat
chatSafetyBtn?.addEventListener("click", () => {
  messengerChat.openSafetyModal();
});

chatSendForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  let text = chatMessageInput.value;
  if (!text.trim() && !classicStagedMedia) return;

  const chatSendBtn = document.getElementById("chat-send-btn") as HTMLButtonElement | null;
  const prevBtnHtml = chatSendBtn ? chatSendBtn.innerHTML : "Send";

  if (classicStagedMedia) {
    if (chatSendBtn) {
      chatSendBtn.disabled = true;
      chatSendBtn.innerHTML = `<span style="font-size:0.75rem;">🔒…</span>`;
    }
    try {
      showToast("Encrypting media for Freenet…", "info");
      const token = await sendChatAttachment(classicStagedMedia, (b) => freenet.putMedia(b), (done, total) => {
        if (chatSendBtn) chatSendBtn.innerHTML = `<span style="font-size:0.75rem;">🔒 ${total > 1 ? `${done}/${total}` : "…"}</span>`;
      });
      text = text ? `${text}\n${token}` : token;
      setClassicStagedMedia(null);
    } catch (err: any) {
      showToast(`Could not send media: ${err.message || err}`, "error");
      if (chatSendBtn) {
        chatSendBtn.disabled = false;
        chatSendBtn.innerHTML = prevBtnHtml;
      }
      return;
    } finally {
      if (chatSendBtn) {
        chatSendBtn.disabled = false;
        chatSendBtn.innerHTML = prevBtnHtml;
      }
    }
  }

  let cleared = false;
  const clearClassicComposer = () => {
    if (cleared) return;
    cleared = true;
    chatMessageInput.value = "";
    fitChatInput();
  };
  const sent = await sendActiveChatText(text, chatMessageInput, clearClassicComposer);
  if (sent) clearClassicComposer();
});

// Event listeners for Private Rooms & Channels
const updatePrivroomTypeUI = () => {
  const isChannel = !!privroomTypeChannel?.checked;
  privroomTypeGroupLabel?.classList.toggle("active", !isChannel);
  privroomTypeChannelLabel?.classList.toggle("active", isChannel);
  if (privroomChannelOptions) privroomChannelOptions.style.display = isChannel ? "block" : "none";
  if (privroomNameLabel) privroomNameLabel.textContent = isChannel ? "Channel Name" : "Room Name";
  if (privroomNameInput) privroomNameInput.placeholder = isChannel ? "e.g. Radica News, Daily Alpha..." : "e.g. Secret Council, Core Devs...";
  const submitText = createPrivroomSubmitBtn?.querySelector("span");
  if (submitText) submitText.textContent = isChannel ? "Create Broadcast Channel" : "Create Encrypted Room";
};
privroomTypeGroup?.addEventListener("change", updatePrivroomTypeUI);
privroomTypeChannel?.addEventListener("change", updatePrivroomTypeUI);

function resetPrivroomAvatarUI() {
  privroomAvatarData = null;
  if (privroomAvatarInput) privroomAvatarInput.value = "";
  if (privroomAvatarPreview) {
    privroomAvatarPreview.innerHTML = "📷";
    privroomAvatarPreview.style.border = "2px dashed var(--border)";
  }
  if (privroomAvatarRemoveBtn) privroomAvatarRemoveBtn.style.display = "none";
}

if (privroomAvatarPreview && privroomAvatarInput) {
  privroomAvatarPreview.addEventListener("click", () => {
    privroomAvatarInput.click();
  });

  privroomAvatarInput.addEventListener("change", async () => {
    const file = privroomAvatarInput.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressAvatarFile(file, 96, 0.6);
      privroomAvatarData = dataUrl;
      privroomAvatarPreview.innerHTML = `<img src="${safeUrl(dataUrl)}" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" />`;
      privroomAvatarPreview.style.border = "2px solid var(--primary)";
      if (privroomAvatarRemoveBtn) privroomAvatarRemoveBtn.style.display = "inline-block";
    } catch (err: any) {
      showToast(`Could not process image: ${err.message || err}`, "error");
    }
  });
}

if (privroomAvatarRemoveBtn) {
  privroomAvatarRemoveBtn.addEventListener("click", () => {
    resetPrivroomAvatarUI();
  });
}

if (newPrivateRoomBtn && createPrivateRoomModal) {
  newPrivateRoomBtn.addEventListener("click", () => {
    if (!currentIdentity) {
      showToast("Please sign in or create an identity first.", "warning");
      return;
    }
    resetPrivroomAvatarUI();
    if (privroomTypeGroup) privroomTypeGroup.checked = true;
    updatePrivroomTypeUI();
    if (privroomNameInput) privroomNameInput.value = "";
    if (privroomMembersInput) privroomMembersInput.value = "";

    // Quick-pick peers from following and known peers
    if (privroomQuickPick) {
      const candidates = Array.from(
        new Set([...followingKeys, ...freenet.getChatPeers(currentIdentity.pubkey)])
      ).filter((pk) => pk && pk !== currentIdentity!.pubkey);

      if (candidates.length === 0) {
        privroomQuickPick.innerHTML = `<span style="font-size: 0.75rem; color: var(--text-muted);">No contacts yet. You can paste 64-hex public keys directly.</span>`;
      } else {
        privroomQuickPick.innerHTML = candidates
          .map((pk) => {
            const p = freenet.knownPeers[pk];
            const name = p?.display_name || `@${shortenKey(pk)}`;
            return `<button type="button" class="btn-secondary btn-sm quick-pick-btn" data-key="${escapeHtml(pk)}" style="font-size: 0.7rem; padding: 2px 6px;">+ ${escapeHtml(name)}</button>`;
          })
          .join("");

        privroomQuickPick.querySelectorAll(".quick-pick-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const key = (btn as HTMLElement).dataset.key!;
            const cur = privroomMembersInput ? privroomMembersInput.value.trim() : "";
            if (privroomMembersInput) {
              if (cur.includes(key)) return;
              privroomMembersInput.value = cur ? `${cur}\n${key}` : key;
            }
          });
        });
      }
    }

    createPrivateRoomModal.style.display = "flex";
  });
}

if (newChannelBtn && createPrivateRoomModal) {
  newChannelBtn.addEventListener("click", () => {
    if (!currentIdentity) {
      showToast("Please sign in or create an identity first.", "warning");
      return;
    }
    resetPrivroomAvatarUI();
    if (privroomTypeChannel) privroomTypeChannel.checked = true;
    updatePrivroomTypeUI();
    if (privroomNameInput) privroomNameInput.value = "";
    if (privroomMembersInput) privroomMembersInput.value = "";
    createPrivateRoomModal.style.display = "flex";
    privroomNameInput?.focus();
  });
}

if (createPrivroomCloseBtn && createPrivateRoomModal) {
  createPrivroomCloseBtn.addEventListener("click", () => {
    createPrivateRoomModal.style.display = "none";
  });
}

if (createPrivroomCancelBtn && createPrivateRoomModal) {
  createPrivroomCancelBtn.addEventListener("click", () => {
    createPrivateRoomModal.style.display = "none";
  });
}

if (createPrivroomSubmitBtn && createPrivateRoomModal) {
  createPrivroomSubmitBtn.addEventListener("click", async () => {
    if (!currentIdentity) return;
    const name = privroomNameInput ? privroomNameInput.value.trim() : "";
    if (!name) {
      showToast("Please enter a room name.", "warning");
      return;
    }

    const rawMembers = privroomMembersInput ? privroomMembersInput.value : "";
    const memberKeys = rawMembers
      .split(/[\n,; ]+/)
      .map((k) => k.trim())
      .filter((k) => k.length === 64);

    const isChannel = !!privroomTypeChannel?.checked;
    const linkDiscussion = isChannel && !!privroomLinkDiscussionCheck?.checked;

    try {
      const identity = currentIdentity;
      const room = await withBusy(createPrivroomSubmitBtn, linkDiscussion ? "Creating the comments room…" : isChannel ? "Creating channel…" : "Creating room…", async (say) => {
        let discRoom: PrivateRoom | undefined;
        if (linkDiscussion) {
          discRoom = await freenet.createPrivateRoom(identity, `${name} · Comments`, memberKeys, undefined, {});
          say(isChannel ? "Creating channel…" : "Creating room…");
        }
        const created = await freenet.createPrivateRoom(identity, name, memberKeys, undefined, {
          is_channel: isChannel,
          linked_room_id: discRoom?.id,
          avatar_url: privroomAvatarData || undefined,
        });
        if (discRoom) {
          say("Linking the comments room…");
          await freenet.setRoomLinkedDiscussion(identity, discRoom.id, created.id);
        }
        return created;
      });
      createPrivateRoomModal.style.display = "none";
      await selectPrivateRoom(room);
      showToast(isChannel ? `Broadcast Channel "${name}" created!` : `Private Room "${name}" created with ${room.members.length} member(s)!`, "info");
    } catch (err: any) {
      const what = isChannel ? "channel" : "room";
      // a slow node can still publish it after we stop waiting: trying again at once could make a twin
      showToast(/timeout/i.test(String(err?.message ?? err))
        ? `Your Freenet node is slow to publish the new ${what} (few peers yet, or just started). Wait a minute and look for it in your chat list before trying again.`
        : `Could not create ${what}: ${err.message || err}`, "error", 10000);
    }
  });
}

if (chatInviteBtn && invitePrivroomModal) {
  chatInviteBtn.addEventListener("click", async () => {
    if (!activeChatPrivateRoom || !currentIdentity) return;
    if (invitePrivroomKeyInput) invitePrivroomKeyInput.value = "";
    if (copyLinkFeedback) copyLinkFeedback.style.display = "none";

    // Generate zero-knowledge invite link with room encryption key in URL fragment
    const link = await inviteLinkOf(activeChatPrivateRoom);
    if (link && invitePrivroomLinkInput) invitePrivroomLinkInput.value = link;

    if (sharePrivroomLinkBtn) {
      sharePrivroomLinkBtn.style.display = typeof navigator !== "undefined" && !!navigator.share ? "inline-block" : "none";
    }

    invitePrivroomModal.style.display = "flex";
  });
}

if (copyPrivroomLinkBtn && invitePrivroomLinkInput) {
  copyPrivroomLinkBtn.addEventListener("click", async () => {
    const link = invitePrivroomLinkInput.value.trim();
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      invitePrivroomLinkInput.select();
      document.execCommand("copy");
    }
    if (copyLinkFeedback) {
      copyLinkFeedback.style.display = "block";
      setTimeout(() => {
        if (copyLinkFeedback) copyLinkFeedback.style.display = "none";
      }, 3000);
    }
  });
}

if (sharePrivroomLinkBtn && invitePrivroomLinkInput) {
  sharePrivroomLinkBtn.addEventListener("click", async () => {
    const link = invitePrivroomLinkInput.value.trim();
    if (!link) return;
    const roomName =
      activeChatPrivateRoom && currentIdentity
        ? await freenet.getPrivateRoomDecryptedName(currentIdentity, activeChatPrivateRoom)
        : "Private Room";
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join ${roomName} on Radica`,
          text: `Join encrypted private room "${roomName}" on Radica:`,
          url: link,
        });
      } catch (err: any) {
        if (err.name !== "AbortError") {
          console.error("Error sharing invite link:", err);
        }
      }
    }
  });
}

if (joinPrivateRoomBtn && joinPrivroomModal) {
  joinPrivateRoomBtn.addEventListener("click", () => {
    if (!currentIdentity) {
      showToast("Please sign in or create an identity first.", "warning");
      return;
    }
    if (joinPrivroomInput) joinPrivroomInput.value = "";
    joinPrivroomModal.style.display = "flex";
  });
}

if (joinPrivroomCloseBtn && joinPrivroomModal) {
  joinPrivroomCloseBtn.addEventListener("click", () => {
    joinPrivroomModal.style.display = "none";
  });
}

if (joinPrivroomCancelBtn && joinPrivroomModal) {
  joinPrivroomCancelBtn.addEventListener("click", () => {
    joinPrivroomModal.style.display = "none";
  });
}

if (joinPrivroomSubmitBtn && joinPrivroomModal) {
  joinPrivroomSubmitBtn.addEventListener("click", async () => {
    if (!currentIdentity) return;
    const raw = joinPrivroomInput ? joinPrivroomInput.value.trim() : "";
    if (!raw) {
      showToast("Please paste a private room invite link or fragment.", "warning");
      return;
    }

    try {
      if (raw.includes("BEGIN RIVER IDENTITY") || riverCodeIn(raw)) {
        showToast("River invites no longer work: River rooms are retired. Ask the room owner for its new Radica invite link.", "warning", 6000);
        return;
      }
      let fragment = raw;
      if (raw.includes("#")) {
        fragment = raw.split("#")[1];
      } else if (raw.includes("?")) {
        fragment = raw.split("?")[1];
      }

      const invite = inviteFromParams(new URLSearchParams(fragment));
      if (!invite) {
        showToast("Invalid invite link format. Missing join_room or valid 64-hex encryption key.", "error");
        return;
      }
      const { name } = invite;
      const identity = currentIdentity;
      const room = await withBusy(joinPrivroomSubmitBtn, "Joining…", () => freenet.joinPrivateRoomFromInvite(identity, invite));

      joinPrivroomModal.style.display = "none";
      await selectPrivateRoom(room);
      showToast(`Successfully joined private room "${name}"!`, "info");
    } catch (err: any) {
      showToast(`Could not join private room: ${err.message || err}`, "error");
    }
  });
}

if (invitePrivroomCloseBtn && invitePrivroomModal) {
  invitePrivroomCloseBtn.addEventListener("click", () => {
    invitePrivroomModal.style.display = "none";
  });
}

if (invitePrivroomCancelBtn && invitePrivroomModal) {
  invitePrivroomCancelBtn.addEventListener("click", () => {
    invitePrivroomModal.style.display = "none";
  });
}

if (invitePrivroomSubmitBtn && invitePrivroomModal) {
  invitePrivroomSubmitBtn.addEventListener("click", async () => {
    if (!currentIdentity || !activeChatPrivateRoom) return;
    const key = invitePrivroomKeyInput ? invitePrivroomKeyInput.value.trim() : "";
    if (!key || key.length !== 64) {
      showToast("Please enter a valid 64-character hex public key.", "warning");
      return;
    }

    try {
      const [identity, roomId] = [currentIdentity, activeChatPrivateRoom.id];
      const updated = await withBusy(invitePrivroomSubmitBtn, "Inviting…", () => freenet.inviteMemberToPrivateRoom(identity, roomId, key));
      invitePrivroomModal.style.display = "none";
      await selectPrivateRoom(updated);
      showToast(`Peer invited! The room key has been encrypted and shared with @${shortenKey(key)}.`, "info");
    } catch (err: any) {
      showToast(`Could not invite member: ${err.message || err}`, "error");
    }
  });
}

// ---- Activity / Notifications Modal ----

const NOTIFS_SHOWN = 15;
let shownNotifs: NotificationItem[] = [];

/** Whose notifications count: me, my network (roots, friends of friends, supporters, GhostKeys) and the moderators I follow. */
function isKnownSender(pubkey: string): boolean {
  return pubkey === currentIdentity?.pubkey || getWebOfTrust().isTrusted(pubkey) || moderationCurators().includes(pubkey);
}

/** Which notifications count: a known sender's, or a stranger's that points to a real comment the feed shows. A claim with
 *  no comment behind it (what a script can write into my inbox) stays under "Others". */
async function notifCounts(): Promise<(n: NotificationItem) => boolean> {
  const mine = (await freenet.getFeed(currentIdentity!.pubkey)).posts;
  const wot = getWebOfTrust();
  return (n) => {
    // an event reminder is written on this device only: one claimed by an inbox entry, or for an event I did not RSVP to, is not
    if (n.type === "event") {
      if (!n.linkPostId || n.id !== eventReminderId(n.from, n.linkPostId)) return false;
      const mine = freenet.eventRsvps(n.from, n.linkPostId).get(currentIdentity!.pubkey)?.status;
      return mine === "going" || mine === "interested";
    }
    if (isKnownSender(n.from)) return true;
    if (n.type === "report") return true;
    if (n.type === "mail") return true;
    if (n.type !== "comment" || !n.linkPostId) return false;
    const post = mine[n.linkPostId] ?? freenet.peerCache[n.linkPostId] ?? timelinePosts.find((p) => p.id === n.linkPostId);
    return Object.values(post?.comments ?? {}).some((c) => c.author === n.from && c.text !== "" && !(isWotModerationEnabled() && unprovenComment(c, wot)));
  };
}

openNotifsBtn.addEventListener("click", async () => {
  if (!requireIdentity("view notifications") || !currentIdentity) return;
  // a click is the gesture the browser wants before it asks for permission to notify
  if (!toShell({ type: "notification_enable_prompt" })) {
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
    } catch {}
  }
  notifsModal.style.display = "flex"; // open at once on what was drawn last, then draw the current list
  // storage keeps 50; the panel shows the newest few
  const { main, others } = splitNotifs(await freenet.getNotifications(currentIdentity), await notifCounts());
  const notifs = [...main.slice(0, NOTIFS_SHOWN), ...others.slice(0, NOTIFS_SHOWN)];
  await renderNotifs(notifs);
  // only senders with no known name or avatar are fetched (at most every 10 min, parsed in a worker); redraw once they are
  void freenet.warmPeers(notifs.map((n) => n.from)).then(() => { if (notifsModal.style.display !== "none") void renderNotifs(notifs); });
});

async function renderNotifs(notifs: NotificationItem[]) {
  shownNotifs = notifs;
  const myPosts = (await freenet.getFeed(currentIdentity!.pubkey)).posts;
  // which of my posts a like or comment is about: its first words, or "photo" for a post with only a picture
  const aboutPost = (id?: string): string => {
    const p = id ? (myPosts[id] || freenet.peerCache[id] || timelinePosts.find((x) => x.id === id)) : undefined;
    if (!p) return "";
    const postCaption = freenet.postEdit(p.author, p.id)?.caption ?? p.caption;
    const words = postCaption.trim().replace(/\s+/g, " ");
    const label = words ? `\u201c${words.length > 60 ? words.slice(0, 60) + "\u2026" : words}\u201d` : p.media_uri ? (p.author === currentIdentity?.pubkey ? "your photo" : "a photo") : "";
    return label ? `<div style="font-size: 0.8rem; color: var(--text-muted); margin-top: 2px;">on ${escapeHtml(label)}</div>` : "";
  };

  const icon = (paths: string) => `<svg viewBox="0 0 24 24" class="svg-icon icon-md" aria-hidden="true">${paths}</svg>`;
  const row = (n: NotificationItem) => `
      <div class="notif-item ${n.read ? "" : "unread"}" data-notif-id="${escapeHtml(n.id)}">
        <div class="notif-text">
          ${n.type === "event" ? renderIcon("calendar", { className: "icon-xs", ariaLabel: "Event reminder" }) : ""}
          <span style="font-weight: 700;" title="${escapeHtml(n.from)}">${escapeHtml(getAuthorDisplayName(n.from))}</span>
          <span>${escapeHtml(n.text)}</span>
          ${aboutPost(n.linkPostId)}
        </div>
        <span class="notif-time">${formatTimeAgo(n.timestamp)}</span>
        <div class="notif-actions">
          ${notificationHasTarget(n) ? `<button type="button" class="notif-act" data-notif-act="open" title="Open" aria-label="Open">${icon('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>')}</button>` : ""}
          ${n.read ? "" : `<button type="button" class="notif-act" data-notif-act="read" title="Mark as read" aria-label="Mark as read">${icon('<path d="M20 6 9 17l-5-5"/>')}</button>`}
          <button type="button" class="notif-act" data-notif-act="delete" title="Delete" aria-label="Delete">${icon('<path d="M3 6h18"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>')}</button>
        </div>
      </div>
    `;
  const { main, others } = splitNotifs(notifs, await notifCounts());
  if (notifs.length === 0) {
    notifsList.innerHTML = `<div class="empty-state">No notifications yet.</div>`;
  } else {
    notifsList.innerHTML =
      (main.length ? main.map(row).join("") : `<div class="empty-state">Nothing from your network.</div>`) +
      (others.length
        ? `<details class="notif-others"><summary>Others (${others.length}): from people outside your network, they do not count as unread</summary>${others.map(row).join("")}</details>`
        : "");
  }
}

// Share Post & Freenet Details Modal logic
async function openSharePostModal(postId: string, authorPubkey: string) {
  if (!sharePostModal) return;
  const post = timelinePosts.find((p) => p.id === postId) || (await freenet.getFeed(authorPubkey).catch(() => null))?.posts?.[postId];
  const loc = window.location;
  const baseUrl = `${loc.protocol}//${loc.host}${loc.pathname}`;
  const permalink = `${baseUrl}#post=${encodeURIComponent(postId)}&author=${encodeURIComponent(authorPubkey)}`;

  if (sharePostSnippet) {
    const postCaption = post ? (freenet.postEdit(authorPubkey, postId)?.caption ?? post.caption) : "";
    const previewText = postCaption ? (postCaption.length > 140 ? postCaption.slice(0, 140) + "…" : postCaption) : "(No text caption)";
    sharePostSnippet.innerHTML = `<strong>${escapeHtml(getAuthorDisplayName(authorPubkey))}</strong>: <span>${escapeHtml(previewText)}</span>`;
  }

  if (sharePostLinkInput) {
    sharePostLinkInput.value = permalink;
  }

  if (sharePostAuthor) {
    sharePostAuthor.textContent = authorPubkey;
  }

  if (sharePostFeedId) {
    sharePostFeedId.textContent = `feed:${authorPubkey}`;
  }

  if (sharePostFreenetUri) {
    sharePostFreenetUri.textContent = "Deriving ContractKey…";
    freenet.getContractUri(`feed:${authorPubkey}`)
      .then((uri) => {
        if (sharePostFreenetUri) sharePostFreenetUri.textContent = uri;
      })
      .catch(() => {
        if (sharePostFreenetUri) sharePostFreenetUri.textContent = `freenet:feed:${shortenKey(authorPubkey)}`;
      });
  }

  if (sharePostMediaRow && sharePostMediaUri) {
    if (post?.media_uri) {
      sharePostMediaRow.style.display = "block";
      sharePostMediaUri.textContent = post.media_uri;
    } else {
      sharePostMediaRow.style.display = "none";
    }
  }

  if (sharePostNativeBtn) {
    sharePostNativeBtn.style.display = typeof navigator !== "undefined" && !!navigator.share ? "inline-block" : "none";
  }

  // Auto-copy permalink to clipboard for immediate convenience
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(permalink);
      showToast("Post link copied to clipboard!", "info");
    }
  } catch {}

  sharePostModal.style.display = "flex";
}

if (sharePostCloseBtn && sharePostModal) {
  sharePostCloseBtn.addEventListener("click", () => (sharePostModal.style.display = "none"));
}
if (sharePostDoneBtn && sharePostModal) {
  sharePostDoneBtn.addEventListener("click", () => (sharePostModal.style.display = "none"));
}
if (sharePostCopyBtn && sharePostLinkInput) {
  sharePostCopyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(sharePostLinkInput.value);
      showToast("Permalink copied to clipboard!", "info");
    } catch {
      showToast("Could not copy link to clipboard.", "error");
    }
  });
}
if (sharePostCopyAuthor && sharePostAuthor) {
  sharePostCopyAuthor.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(sharePostAuthor.textContent || "");
      showToast("Author pubkey copied!", "info");
    } catch {}
  });
}
if (sharePostCopyFreenetUri && sharePostFreenetUri) {
  sharePostCopyFreenetUri.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(sharePostFreenetUri.textContent || "");
      showToast("Freenet URI copied!", "info");
    } catch {}
  });
}
if (sharePostCopyMedia && sharePostMediaUri) {
  sharePostCopyMedia.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(sharePostMediaUri.textContent || "");
      showToast("Media URI copied!", "info");
    } catch {}
  });
}
if (sharePostNativeBtn && sharePostLinkInput) {
  sharePostNativeBtn.addEventListener("click", async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Radica Post",
          text: "Check out this post on Radica (Freenet)",
          url: sharePostLinkInput.value,
        });
      } catch {}
    }
  });
}

// Permalink post or user wall opening from URL hash: #post=<postId>&author=<pubkey> or #user=<pubkey>
async function checkUrlPostHash(fromHash = window.location.hash) {
  const hash = fromHash ? fromHash.replace(/^#/, "") : "";
  if (!hash) return;
  const params = new URLSearchParams(hash);
  const articleId = params.get("article");
  const articleAuthor = params.get("author") || undefined;
  if (articleId && articleAuthor) {
    try {
      const cached = await freenet.getFeed(articleAuthor).catch(() => null);
      if (!cached?.posts?.[articleId]) await freenet.refresh(articleAuthor, true, true);
      closeRailPages(articlesModal);
      const articlesPage = await loadArticlesPage();
      await articlesPage.openReader({ postId: articleId, author: articleAuthor });
    } catch (err) {
      console.warn("Could not navigate to article from hash:", err);
    }
    return;
  }

  const ghHash = parseGreenhouseHash(hash);
  if (ghHash.isGreenhouse) {
    try {
      closeRailPages(greenhouseModal);
      greenhouseModal.style.display = "flex";
      document.body.classList.add("page-open");
      await openGreenhouse(ghHash.seedId);
    } catch (err) {
      console.warn("Could not navigate to Greenhouse from hash:", err);
    }
    return;
  }

  const boardHash = parseBoardHash(hash);
  if (boardHash?.owner) {
    try {
      await openUserProfile(boardHash.owner, "boards");
    } catch (err) {
      console.warn("Could not navigate to board from hash:", err);
    }
    return;
  }

  const postId = params.get("post");
  const author = params.get("author") || undefined;
  if (postId) {
    try {
      if (author) {
        // someone else's feed is often not cached yet: getFeed answers empty at once, so wait for the network copy
        const cached = await freenet.getFeed(author).catch(() => null);
        if (!cached?.posts?.[postId]) await freenet.refresh(author, true, true);
      }
      chatModal.style.display = "none";
      await showMyPost(postId, author);
    } catch (err) {
      console.warn("Could not navigate to post from hash:", err);
    }
    return;
  }

  const userKey = params.get("user") || params.get("wall");
  if (userKey && /^[0-9a-f]{64}$/i.test(userKey)) {
    try {
      const normKey = userKey.toLowerCase();
      const cached = await freenet.getFeed(normKey).catch(() => null);
      if (!cached || Object.keys(cached.posts || {}).length === 0) {
        await freenet.refresh(normKey, true, true);
      }
      chatModal.style.display = "none";
      await openUserProfile(normKey);
    } catch (err) {
      console.warn("Could not navigate to user wall from hash:", err);
    }
  }
}
window.addEventListener("hashchange", () => void checkUrlPostHash());

/** Show a post in the feed: its author's posts (mine by default), no filter, the page that holds it, scrolled to and flashed. */
async function showMyPost(postId: string, author = currentIdentity?.pubkey, fresh = false) {
  if (fresh && author) await freenet.refresh(author, true, true); // notifications can outrace the local feed cache (#309, #310)
  markSeen((n) => n.linkPostId === postId);
  showProfilePage(false);
  chatModal.style.display = "none";
  currentFeedScope = "myposts";
  updateScopeBtnActive(scopeMyPostsBtn);
  feedAuthor = author === currentIdentity?.pubkey ? null : author ?? null;
  if (feedAuthor) scopeMyPostsBtn.classList.remove("active"); // someone else's posts: not "my posts"
  activeCommunity = null;
  communityHeaderBanner.style.display = "none";
  activeTagFilter = null;
  activeFilterBanner.style.display = "none";
  searchQuery = "";
  feedSearchInput.value = "";
  currentCategory = "all";
  document.querySelectorAll(".cat-btn").forEach((b) => b.classList.toggle("active", (b as HTMLElement).dataset.cat === "all"));
  await reloadPosts();
  const index = timelinePosts.findIndex((p) => p.id === postId);
  if (index >= visiblePosts) {
    visiblePosts = index + 1; // the post is on a later page
    renderTimeline();
  }
  const card = document.getElementById(`card-${postId}`);
  if (!card) {
    const owner = author ?? currentIdentity?.pubkey ?? "";
    const stored = localStorage.getItem(`freenet_feed_${owner}`) !== null; // no stored feed: the author's feed has not reached this device
    return showToast(GONE_MESSAGE[whyGone(stored ? await freenet.getFeed(owner) : null, postId)], "info");
  }
  card.classList.add("notif-flash");
  setTimeout(() => card.classList.remove("notif-flash"), 2500);
  // Async images, videos, and link embeds above the target card expand after initial scroll;
  // keep anchoring the target card in view until layout settles or the user interacts.
  anchorElementInViewport(() => document.getElementById(`card-${postId}`), postsContainer);
}

/** Whether a notification points anywhere: a post, a profile, a chat or a mail. */
function notificationHasTarget(n: NotificationItem): boolean {
  return !!(n.linkPostId || n.type === "follow" || n.type === "chat" || n.linkRoomId || n.type === "mail" || n.linkMailId);
}

/** Go to what a notification is about; opening it also marks it read. */
async function openNotification(n: NotificationItem) {
  if (!currentIdentity) return;
  freenet.markNotificationRead(currentIdentity, n.id);
  notifsModal.style.display = "none";
  void updateNotificationsBadge();
  if (n.type === "mail" || n.linkMailId) {
    openMailModal();
    if (n.linkMailId) {
      const store = loadMailStore(currentIdentity.pubkey);
      const target = store.messages.find((m) => m.id === n.linkMailId);
      if (target) selectMail(target);
    }
  } else if (n.type === "report") {
    if (amGlobalMod()) {
      paintModButton();
      showBlocklistTab("moderation", false);
      blocklistsModal.style.display = "flex";
      renderModDashboard();
      const target = n.linkPostOwner && n.linkPostId ? `${n.linkPostOwner}:${n.linkPostId}` : "";
      let toasted = false;
      const announceIfHandled = () => {
        if (!target || toasted) return;
        const existing = freenet.modDecisionFor(target);
        if (!existing) return;
        toasted = true;
        const who = existing.moderator === currentIdentity!.pubkey ? "you" : `@${getAuthorDisplayName(existing.moderator)}`;
        showToast(`Already ${existing.action} by ${who} (${formatTimeAgo(existing.ts)}).`, "info");
      };
      announceIfHandled();
      void refreshAllGlobalModLogs().then(() => {
        if (isOpen(blocklistsModal) && paneModeration?.style.display !== "none") renderModDashboard();
        announceIfHandled();
      });
    } else if (n.linkPostId) {
      await showMyPost(n.linkPostId, n.linkPostOwner, true);
      const repName = getAuthorDisplayName(n.from);
      showToast(`Report from @${repName}: ${n.text}`, "info");
    }
  } else if (n.linkPostId) {
    await showMyPost(n.linkPostId, n.linkPostOwner, true);
  } else if (n.type === "follow") {
    await openUserProfile(n.from);
  } else if (n.type === "chat" || n.linkRoomId) {
    const isSecret = !!(
      n.isSecret ||
      (n.linkRoomId && freenet.isSecretRoomId(n.linkRoomId)) ||
      n.text.toLowerCase().includes("secret chat")
    );
    if (isSecret) {
      openChatWithPeer(n.from, true, true);
    } else if (n.linkRoomId && !n.linkRoomId.includes(":")) {
      // Named private room
      activeChatPeer = null;
      void showChat(async () => {
        allPrivateRooms = await freenet.getPrivateRooms(currentIdentity!);
        const room = allPrivateRooms.find((r) => r.id === n.linkRoomId);
        if (room) await selectPrivateRoom(room);
        else openChatWithPeer(n.from, true, false);
      });
    } else {
      openChatWithPeer(n.from, true, false);
    }
  }
}

notifsList.addEventListener("click", (e) => {
  const button = (e.target as HTMLElement).closest<HTMLElement>("[data-notif-act]");
  const item = button?.closest<HTMLElement>("[data-notif-id]");
  const n = item && shownNotifs.find((x) => x.id === item.dataset.notifId);
  if (!button || !n || !currentIdentity) return;
  const act = button.dataset.notifAct;
  if (act === "open") return void openNotification(n);
  if (act === "read") {
    freenet.markNotificationRead(currentIdentity, n.id);
    n.read = true;
    if (n.type === "mail" && n.linkMailId) {
      setMailReadStatus(currentIdentity.pubkey, n.linkMailId, true);
      updateMailBadges();
    }
  }
  if (act === "delete") {
    freenet.dismissNotification(currentIdentity, n.id);
    void durable.flush();
    shownNotifs = shownNotifs.filter((x) => x.id !== n.id);
  }
  void renderNotifs(shownNotifs);
  void updateNotificationsBadge();
});

notifsCloseBtn.addEventListener("click", () => {
  notifsModal.style.display = "none";
});

document.getElementById("notifs-clear-btn")!.addEventListener("click", async () => {
  if (!currentIdentity || !(await confirmDialog("Remove all notifications? This holds on your other devices too.", { danger: true }))) return;
  notifsModal.style.display = "none"; // close first: the log write below goes over the network
  await freenet.clearNotifications(currentIdentity);
  updateNotificationsBadge();
});

notifsMarkReadBtn.addEventListener("click", async () => {
  if (!currentIdentity) return;
  const written = freenet.markNotificationsAsRead(currentIdentity); // the local copy is marked at once, the log write goes over the network
  for (const n of shownNotifs) {
    n.read = true;
    if ((n.type === "mail" || n.linkMailId) && n.linkMailId) {
      setMailReadStatus(currentIdentity.pubkey, n.linkMailId, true);
    }
  }
  void renderNotifs(shownNotifs);
  await written;
  updateMailBadges();
  updateNotificationsBadge();
});

function updateNotifsSoundBtn() {
  const enabled = isSoundEnabled();
  if (notifsSoundBtn) {
    notifsSoundBtn.innerHTML = `${renderIcon(enabled ? "volume2" : "volumeX", { className: "icon-xs" })}<span>${enabled ? "Sound on" : "Sound off"}</span>`;
    notifsSoundBtn.title = enabled ? "Notification sound enabled (click to mute)" : "Notification sound muted (click to enable)";
  }
  if (settingsSoundToggle) {
    settingsSoundToggle.checked = enabled;
  }
}
updateNotifsSoundBtn();

if (notifsSoundBtn) {
  notifsSoundBtn.addEventListener("click", () => {
    toggleSoundEnabled();
    updateNotifsSoundBtn();
  });
}

const BASE_TITLE = document.title;
const startedAt = Date.now(); // only what arrives after the page opened is worth an alert
const alerted = new Set<string>();

/** Ask Freenet's shell page to do something for the sandboxed app (it is the one allowed to notify and to set the tab title). */
function toShell(msg: Record<string, unknown>): boolean {
  if (window.parent === window) return false; // not in the gateway's shell (Electron, dev server)
  window.parent.postMessage({ __freenet_shell__: true, ...msg }, "*");
  return true;
}

// the gateway's shell shows Freenet's rabbit in the tab: hand it Radica's own icon (it takes https: and data: URLs)
const ownIcon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.getAttribute("href");
if (ownIcon) toShell({ type: "favicon", href: ownIcon });

/** Unread count in the tab title (the shell mirrors document.title) and, while the tab is hidden, a system
 *  notification per new item. The shell gates it on the browser permission and the user's consent for this app. */
function alertUnread(notifs: NotificationItem[], unreadCount: number) {
  document.title = unreadCount ? `(${unreadCount}) ${BASE_TITLE}` : BASE_TITLE;
  let hasNew = false;
  for (const n of notifs) {
    if (n.read || n.timestamp < startedAt || alerted.has(n.id)) continue;
    alerted.add(n.id);
    hasNew = true;
    if (document.hidden) {
      const [title, body] = [getAuthorDisplayName(n.from), n.text];
      if (toShell({ type: "notification", title, body, tag: n.id })) continue;
      try {
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          const sysNotif = new Notification(title, { body, tag: n.id });
          sysNotif.onclick = () => {
            window.focus();
            void openNotification(n);
          };
        }
      } catch {}
    }
  }
  if (hasNew) {
    playPopSound();
  }
}

const chatBadge = document.getElementById("chat-badge") as HTMLElement;
let prevChatUnread = -1;
/** Unread messages on the Chat button: every DM conversation (one never opened counts from its start) and the rooms
 *  already opened once (a room I never read would count its whole history). */
function updateChatBadge() {
  if (!currentIdentity) return;
  const me = currentIdentity.pubkey;
  const read = conversation.readMarks();
  let n = 0;
  // count only what the chat list shows, so every badge unit has a pill to clear (blocked/removed peers are hidden there; secret chats are listed)
  for (const peer of freenet.getChatPeers(me)) {
    if (peer !== me && !isHiddenAuthor(peer) && !freenet.isChatPeerRemoved(me, peer)) n += conversation.unread(freenet.getRoomId(me, peer), read);
  }
  for (const peer of freenet.getSecretChatPeers(me)) if (peer && peer !== me) n += conversation.unread(freenet.getSecretRoomId(me, peer), read);
  for (const r of allPrivateRooms) n += conversation.unread(r.id, read);
  chatBadge.textContent = n > 99 ? "99+" : String(n);
  chatBadge.style.display = n ? "inline-block" : "none";
  if (prevChatUnread !== -1 && n > prevChatUnread) {
    playPopSound();
  }
  prevChatUnread = n;
}

/** Opening what a notification is about reads it: mark the unread ones that match, and redraw the bell and the list. */
function markSeen(matches: (n: NotificationItem) => boolean): void {
  if (!currentIdentity) return;
  if (!freenet.markNotificationsReadWhere(currentIdentity, matches)) return;
  void updateNotificationsBadge();
  for (const n of shownNotifs) if (!n.read && matches(n)) n.read = true;
  if (notifsModal.style.display !== "none") void renderNotifs(shownNotifs);
}

/** The same for a conversation, only while the chat is on screen: a background sync that reselects a room has not shown it. */
function markChatSeen(matches: (n: NotificationItem) => boolean): void {
  if (chatModal.style.display !== "none" && !document.hidden) markSeen((n) => n.type === "chat" && matches(n));
}

function syncMailNotifications() {
  if (!currentIdentity || isMessengerMode()) return;
  const fmail = getOrDeriveFmailIdentity();
  if (!fmail) return;
  const store = loadMailStore(currentIdentity.pubkey, fmail);
  for (const m of store.messages) {
    if (m.folder === "inbox" && !m.read) {
      freenet.recordLocalNotification(currentIdentity.pubkey, {
        id: `notif_mail_${m.id}`,
        type: "mail",
        from: m.fromAddress || m.from,
        text: `sent you an encrypted post-quantum mail: "${m.subject || "(No subject)"}"`,
        timestamp: m.timestamp,
        read: false,
        linkMailId: m.id,
      });
    }
  }
}

/** Local reminders for visible events I am Going to or Interested in, starting within the lead time (once per event by id). */
function syncEventReminders() {
  if (!currentIdentity || isMessengerMode()) return;
  const me = currentIdentity.pubkey;
  const events = visibleUpcomingEvents(buildModerationSets(me).policy);
  for (const n of dueReminders(events, (e) => freenet.eventRsvps(e.post.author, e.post.id).get(me)?.status))
    freenet.recordLocalNotification(me, n);
}

async function updateNotificationsBadge() {
  updateChatBadge();
  updateBlocklistsBadge();
  updateMailBadges();
  syncMailNotifications();
  syncEventReminders();
  if (!currentIdentity) return;
  const notifs = splitNotifs(await freenet.getNotifications(currentIdentity), await notifCounts()).main; // strangers' are under "Others"
  const unreadCount = notifs.filter((n) => !n.read).length;
  alertUnread(notifs, unreadCount);

  if (unreadCount > 0) {
    notifBadge.textContent = unreadCount.toString();
    notifBadge.style.display = "inline-block";
  } else {
    notifBadge.style.display = "none";
  }
}

// ---- Hashtags & Search ----

// Trending hashtags of the Explore feed: one click filters by one
const trendingEl = document.getElementById("trending-tags") as HTMLElement;
function renderTrending() {
  const tags =
    currentFeedScope === "explore" && !activeCommunity
      ? trendingTags(
          timelinePosts.map((p) => ({
            author: p.author,
            caption: freenet.postEdit(p.author, p.id)?.caption ?? p.caption,
            timestamp: p.timestamp,
          }))
        )
      : [];
  trendingEl.hidden = tags.length === 0;
  setHtmlIfChanged(trendingEl, tags.length ? `<span>Trending</span>` + tags.map((t) => `<button type="button" class="trend-chip${t.toLowerCase() === activeTagFilter?.toLowerCase() ? " active" : ""}" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`).join("") : "");
}
trendingEl.addEventListener("click", (e) => {
  const tag = (e.target as HTMLElement).closest<HTMLElement>(".trend-chip")?.dataset.tag;
  if (tag) setTagFilter(tag.toLowerCase() === activeTagFilter?.toLowerCase() ? null : tag);
});

function setTagFilter(tag: string | null) {
  activeTagFilter = tag;
  if (activeTagFilter) {
    if (activeFilterPrefix) activeFilterPrefix.textContent = "Filtered by tag:";
    activeFilterTag.textContent = `#${activeTagFilter}`;
    activeFilterBanner.style.display = "flex";
  } else {
    activeFilterBanner.style.display = "none";
  }
  renderTimeline();
  renderTrending();
}

clearFilterBtn.addEventListener("click", () => {
  if (feedAuthor) {
    feedAuthor = null;
    currentFeedScope = freenet.circleOnly ? "following" : "explore";
    updateScopeBtnActive(freenet.circleOnly ? scopeFollowingBtn : scopeExploreBtn);
    activeFilterBanner.style.display = "none";
    void reloadPosts();
    return;
  }
  setTagFilter(null);
});

let feedSearchTimer = 0;
feedSearchInput.addEventListener("input", () => {
  searchQuery = feedSearchInput.value.trim();
  clearTimeout(feedSearchTimer);
  feedSearchTimer = window.setTimeout(() => renderTimeline(), 120);
});

// ---- Communities Logic & Moderation ----

function selectCommunity(comm: Community | null, preserveFilter = false) {
  if (!preserveFilter) document.body.classList.remove("panel-open"); // phones: back from the panel to the community's feed
  activeCommunity = comm;
  if (activeCommunity) {
    communityHeaderBanner.style.display = "block";
    commBannerSlug.textContent = `r/${activeCommunity.slug}`;
    // links in the description are clickable (linkify escapes the text first)
    if (activeCommunity.description) commBannerDesc.innerHTML = linkify(activeCommunity.description);
    else commBannerDesc.textContent = "No description provided.";
    const maskBad = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
    commBannerName.textContent = maskBad ? maskProfanity(activeCommunity.name) : activeCommunity.name;
    commBannerName.style.display = activeCommunity.name ? "block" : "none";
    commMembersCount.textContent = activeCommunity.members.length.toString();
    commModsCount.textContent = activeCommunity.moderators.length.toString();

    const isOwner = currentIdentity && activeCommunity.creator === currentIdentity.pubkey;
    const isMod = currentIdentity && activeCommunity.moderators.includes(currentIdentity.pubkey);
    const canEdit = Boolean(currentIdentity && canEditCommunity(activeCommunity, currentIdentity.pubkey));
    const isMember = currentIdentity && activeCommunity.members.includes(currentIdentity.pubkey);

    if (isOwner) {
      commRoleBadge.textContent = "Founder / Owner";
      commRoleBadge.style.display = "inline-block";
      commModBtn.style.display = "inline-block";
    } else if (isMod) {
      commRoleBadge.textContent = "Moderator";
      commRoleBadge.style.display = "inline-block";
      commModBtn.style.display = "inline-block";
    } else {
      commRoleBadge.style.display = "none";
      commModBtn.style.display = "none";
    }

    commEditBtn.style.display = canEdit ? "inline-flex" : "none";
    commHideBtn.style.display = amGlobalMod() && activeCommunity.id !== "c_radica" ? "inline-block" : "none"; // Radica's own home cannot be hidden
    commJoinBtn.textContent = isMember ? "Joined" : "Join Community";
    commJoinBtn.className = isMember ? "btn-secondary btn-sm" : "btn-primary btn-sm";

    composerCommunitySelect.value = activeCommunity.id;
  } else {
    communityHeaderBanner.style.display = "none";
    composerCommunitySelect.value = "";
  }

  // Update active styling in sidebar
  document.querySelectorAll(".comm-item").forEach((el) => {
    const item = el as HTMLElement;
    if (activeCommunity && item.dataset.id === activeCommunity.id) {
      item.classList.add("active");
    } else {
      item.classList.remove("active");
    }
  });

  if (!preserveFilter) {
    // Reset category filter and ensure All Posts button is active
    currentCategory = "all";
    document.querySelectorAll(".cat-btn").forEach((b) => {
      const btn = b as HTMLElement;
      if (btn.dataset.cat === "all") {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });

    renderTimeline();
  }
}

/** Tiles drawn at once; "Show more" adds this many. Typing narrows the list long before a few hundred communities matter. */
const COMMUNITIES_PER_PAGE = 8;
let communityTiles = COMMUNITIES_PER_PAGE;

/** When the communities list was last fetched from the network on purpose (a name nobody seems to have was typed). */
let commsCheckedAt = 0;
let commsChecking: Promise<void> | null = null;
function checkCommunitiesOnNetwork(): Promise<void> {
  return (commsChecking ??= freenet.refreshLog("communities", true).then(async () => {
    allCommunities = await loadCommunities();
  }).finally(() => {
    commsCheckedAt = Date.now();
    commsChecking = null;
    renderCommunities();
  }));
}

function renderCommunities() {
  if (!communitiesList) return;

  // joined ones (and the one on screen) first, then the rest; both in the chosen order
  const postsIn = new Map<string, number>();
  for (const p of timelinePosts) if (p.community_id) postsIn.set(p.community_id, (postsIn.get(p.community_id) ?? 0) + 1);
  const found = findCommunities({
    communities: allCommunities,
    query: findCommInput.value,
    sort: commSortSelect.value as CommunitySort,
    pinned: (c) => isJoined(c) || c.id === activeCommunity?.id,
    postsIn,
    limit: communityTiles,
  });
  const item = (c: Community) => `
    <div class="comm-item ${activeCommunity?.id === c.id ? "active" : ""}" data-id="${escapeHtml(c.id)}" title="${escapeHtml(c.name)}">
      <span class="comm-item-title">r/${escapeHtml(c.slug)}</span>
      <span class="comm-item-badge" title="Members">${c.members.length}</span>
    </div>`;
  const joined = found.shown.slice(0, found.pinnedCount);
  const others = found.shown.slice(found.pinnedCount);
  // before offering to create a name, ask the network for the list: on a device that just opened Radica it may not be in yet
  const checking = !!found.create && Date.now() - commsCheckedAt > 60_000;
  if (checking) void checkCommunitiesOnNetwork();
  const createTile = checking
    ? `<div class="comm-section">Looking for r/${escapeHtml(found.create!)} on the network…</div>`
    : found.create
    ? `<button type="button" class="comm-item comm-item-new" data-create="${escapeHtml(found.create)}">
         <span class="comm-item-title">+ r/${escapeHtml(found.create)}</span><span class="comm-item-badge">new</span>
       </button>`
    : "";
  const painted = setHtmlIfChanged(communitiesList,
    createTile + // a name nobody has comes first, before everything else
    (joined.length ? `<div class="comm-section">Joined</div>${joined.map(item).join("")}` : "") +
    (others.length ? `<div class="comm-section">${findCommInput.value.trim() ? "Found" : "More"}</div>${others.map(item).join("")}` : "") +
    (found.more > 0 ? `<button type="button" class="comm-more" id="comm-more-btn">Show more (${found.more})</button>` : "") +
    (!found.shown.length && !createTile ? `<div class="comm-section">No communities yet</div>` : ""));

  if (painted) {
    communitiesList.querySelectorAll<HTMLElement>(".comm-item[data-id]").forEach((el) => {
      el.addEventListener("click", () => {
        // the community on screen, pressed again: the filter goes and the standard feed shows
        selectCommunity(activeCommunity?.id === el.dataset.id ? null : allCommunities.find((c) => c.id === el.dataset.id) || null);
      });
    });
    communitiesList.querySelector("#comm-more-btn")?.addEventListener("click", () => {
      communityTiles += COMMUNITIES_PER_PAGE;
      renderCommunities();
    });
    // a name nobody has: the create dialog opens with it filled in
    communitiesList.querySelector<HTMLElement>("[data-create]")?.addEventListener("click", (e) => {
      const slug = (e.currentTarget as HTMLElement).dataset.create!;
      openCreateCommunityDialog(findCommInput.value.trim().replace(/^r\//i, "") || slug, slug);
    });
  }

  const shown = allCommunities.filter((c) => isJoined(c) || c.id === activeCommunity?.id);

  setHtmlIfChanged(composerCommunitySelect, `
    <option value="">Everyone (public)</option>
    ${shown
      .map(
        (c) => `
      <option value="${escapeHtml(c.id)}" ${activeCommunity?.id === c.id ? "selected" : ""}>
        r/${escapeHtml(c.slug)} - ${escapeHtml(c.name)}
      </option>
    `
      )
      .join("")}
  `);
  if (communitiesModal && isOpen(communitiesModal)) {
    renderCommunitiesPage();
  }
}

let moderatingCommunity: Community | null = null;
let selectedRedditCommunity: Community | null = null;

function openModerationPanel(comm: Community) {
  if (!currentIdentity) return;
  moderatingCommunity = comm;
  modModalCommTitle.textContent = `r/${comm.slug} - ${comm.name}`;
  modDeletedCount.textContent = comm.deleted_post_ids.length.toString();

  commModsList.innerHTML = comm.moderators
    .map((modPk) => {
      const isOwner = modPk === comm.creator;
      const canRemove = currentIdentity!.pubkey === comm.creator && !isOwner;
      const isSystem = modPk === "system";
      const displayName = isSystem ? "Radica Genesis" : getAuthorDisplayName(modPk);
      const avatarUrl = isSystem ? generateDefaultAvatar("system") : getAuthorAvatarUrl(modPk);
      const isClickable = !isSystem;

      return `
      <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: var(--card-footer-bg, rgba(0,0,0,0.03)); border: 1px solid var(--border); border-radius: 8px; font-size: 0.85rem; gap: 10px;">
        <div ${isClickable ? `class="author-clickable" data-author="${escapeHtml(modPk)}"` : ""} style="display: flex; align-items: center; gap: 10px; ${isClickable ? "cursor: pointer;" : ""} flex: 1; min-width: 0;" title="${isClickable ? `View Profile: ${escapeHtml(modPk)}` : "System Root"}">
          <img src="${safeUrl(avatarUrl)}" loading="lazy" decoding="async" class="following-img" style="width: 32px; height: 32px; border-radius: 50%; object-fit: cover; flex-shrink: 0;" onerror="this.onerror=null; this.src='${generateDefaultAvatar(modPk)}'" />
          <div style="display: flex; flex-direction: column; min-width: 0;">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span style="font-weight: 700; color: var(--text-main); ${isClickable ? "text-decoration: underline; text-underline-offset: 2px;" : ""}">${escapeHtml(displayName)}</span>
              ${isOwner ? '<span style="color: var(--primary); font-weight: 700; font-size: 0.75rem;">(Founder / Root)</span>' : '<span style="color: var(--text-muted); font-size: 0.75rem;">(Moderator)</span>'}
            </div>
            <span style="font-family: monospace; font-size: 0.75rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(modPk)}">@${shortenKey(modPk)}</span>
          </div>
        </div>
        <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
          ${
            isClickable
              ? `<button type="button" class="btn-secondary btn-sm mod-view-profile-btn" data-author="${escapeHtml(modPk)}" title="View Profile" style="font-size: 0.75rem; padding: 3px 8px;">Profile</button>`
              : ""
          }
          ${
            canRemove
              ? `<button type="button" class="remove-mod-btn btn-secondary btn-sm" data-mod="${escapeHtml(modPk)}" style="color: var(--danger); font-size: 0.75rem; padding: 3px 8px;">Remove</button>`
              : ""
          }
        </div>
      </div>
    `;
    })
    .join("");

  commModsList.querySelectorAll(".author-clickable, .mod-view-profile-btn").forEach((el) => {
    el.addEventListener("click", () => {
      const pk = (el as HTMLElement).dataset.author;
      if (pk && pk !== "system") {
        commModModal.style.display = "none";
        openUserProfile(pk);
      }
    });
  });

  commModsList.querySelectorAll(".remove-mod-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const modPk = (e.currentTarget as HTMLElement).dataset.mod!;
      if (!(await confirmDialog(`Remove @${shortenKey(modPk)} from moderators?`, { danger: true }))) return;
      const res = await freenet.removeCommunityModerator(currentIdentity!, comm.id, modPk);
      showToast(res.msg, res.success ? "info" : "error");
      if (res.success) {
        allCommunities = await loadCommunities();
        const updated = allCommunities.find((c) => c.id === comm.id)!;
        if (activeCommunity?.id === comm.id) activeCommunity = updated;
        if (selectedRedditCommunity?.id === comm.id) selectedRedditCommunity = updated;
        openModerationPanel(updated);
        renderCommunities();
      }
    });
  });

  if (comm.deleted_post_ids.length === 0) {
    commDeletedPostsList.innerHTML = "No posts removed by moderation yet.";
  } else {
    commDeletedPostsList.innerHTML = comm.deleted_post_ids
      .map(
        (pid) => `
      <div style="padding: 4px 0; border-bottom: 1px solid var(--border); font-family: monospace; display: flex; align-items: center; gap: 6px;">
        ${renderIcon("trash2", { className: "icon-xs" })}
        <span>Post ID: ${escapeHtml(pid)}</span>
      </div>
    `
      )
      .join("");
  }

  commModModal.style.display = "flex";
}

// Search as you type: matching communities are tiles, a name nobody has becomes a "create" tile
let findCommTimer = 0;
findCommInput.addEventListener("input", () => {
  communityTiles = COMMUNITIES_PER_PAGE;
  clearTimeout(findCommTimer);
  findCommTimer = window.setTimeout(() => renderCommunities(), 120);
});
findCommInput.addEventListener("keydown", (e) => {
  const q = findCommInput.value.trim().toLowerCase().replace(/^r\//, "");
  if (e.key !== "Enter" || !q) return;
  if (findCommTimer) {
    clearTimeout(findCommTimer);
    findCommTimer = 0;
    renderCommunities();
  }
  // the exact name wins over the sort order ("art" opens r/art, not a busier r/party)
  const exact = allCommunities.find((c) => c.slug.toLowerCase() === q || c.id.toLowerCase() === q || c.name.toLowerCase() === q);
  if (exact) return selectCommunity(exact);
  (communitiesList.querySelector<HTMLElement>(".comm-item[data-id]") ?? communitiesList.querySelector<HTMLElement>("[data-create]"))?.click(); // else the first match, or the new name when nothing matches
});
commSortSelect.value = safeStorage.getItem("radica_comm_sort") || "popular";
commSortSelect.addEventListener("change", () => {
  safeStorage.setItem("radica_comm_sort", commSortSelect.value);
  communityTiles = COMMUNITIES_PER_PAGE;
  renderCommunities();
});

// Exit community banner
commExitBtn.addEventListener("click", () => {
  selectCommunity(null);
});

// Join community button
commJoinBtn.addEventListener("click", async () => {
  if (!requireIdentity("join communities") || !currentIdentity || !activeCommunity) return;
  await freenet.toggleJoinCommunity(currentIdentity, activeCommunity.id);
  allCommunities = await loadCommunities();
  activeCommunity = allCommunities.find((c) => c.id === activeCommunity!.id) || null;
  if (selectedRedditCommunity && activeCommunity && selectedRedditCommunity.id === activeCommunity.id) {
    selectedRedditCommunity = activeCommunity;
  }
  selectCommunity(activeCommunity);
  renderCommunities();
});

// Open moderation modal button
commModBtn.addEventListener("click", () => {
  if (activeCommunity) {
    openModerationPanel(activeCommunity);
  }
});

commModCloseBtn.addEventListener("click", () => {
  commModModal.style.display = "none";
});

// Add moderator form
addModForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const targetComm = moderatingCommunity ?? activeCommunity;
  if (!currentIdentity || !targetComm) return;
  const modPk = addModPubkeyInput.value.trim();
  if (!modPk) return;

  const res = await freenet.addCommunityModerator(currentIdentity, targetComm.id, modPk);
  showToast(res.msg, res.success ? "info" : "error");
  if (res.success) {
    addModPubkeyInput.value = "";
    allCommunities = await loadCommunities();
    const updated = allCommunities.find((c) => c.id === targetComm.id)!;
    if (activeCommunity?.id === targetComm.id) activeCommunity = updated;
    if (selectedRedditCommunity?.id === targetComm.id) selectedRedditCommunity = updated;
    openModerationPanel(updated);
    renderCommunities();
  }
});

// Create Community Modal triggers; the same dialog edits a community (editingCommunityId set).
// The slug is never typed here: it was chosen in the search (so it is known to be free) or belongs to the community being edited.
let editingCommunityId: string | null = null;
let dialogSlug = "";
let linkedPickerRoomId: string | null = null;
let commRoomPickerSeq = 0;
let commRoomLinkSeq = 0;
/** My private groups and channels as picker options (name decrypted), for linking a room from a community or an event. */
async function myRoomEntries(identity: UserIdentity): Promise<{ id: string; label: string }[]> {
  if (allPrivateRooms.length === 0) {
    allPrivateRooms = await freenet.getPrivateRooms(identity).catch(() => []);
  }
  const myRooms = allPrivateRooms.filter((r) =>
    r.river ? r.creator === identity.pubkey : r.creator === identity.pubkey || r.members.includes(identity.pubkey)
  );
  return Promise.all(
    myRooms.map(async (r) => {
      const name = await freenet
        .getPrivateRoomDecryptedName(identity, r)
        .catch(() => (r.is_channel ? `Channel (${r.id.slice(9, 15)})` : `Group (${r.id.slice(9, 15)})`));
      return { id: r.id, label: `${r.is_channel ? "📢" : "💬"} ${name}` };
    }),
  );
}
let eventRoomPickerSeq = 0;
/** Fill the Event tab's linked-room select with my groups and channels (kept selection if still there). */
async function populateEventRoomPicker() {
  if (!currentIdentity) return;
  const seq = ++eventRoomPickerSeq;
  const entries = await myRoomEntries(currentIdentity);
  if (seq !== eventRoomPickerSeq) return;
  const keep = postEventRoom.value;
  postEventRoom.innerHTML = `<option value="">${entries.length ? "None (no linked room)" : "No private groups or channels yet — create one in Chat"}</option>${entries
    .map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.label)}</option>`)
    .join("")}`;
  postEventRoom.disabled = !entries.length;
  postEventRoom.value = entries.some((e) => e.id === keep) ? keep : "";
}
async function populateCommunityRoomPicker(currentDesc = commDescInput.value) {
  if (!commLinkRoomBox || !commLinkRoomSelect || !commInsertRoomBtn) return;
  if (!currentIdentity) {
    commLinkRoomBox.style.display = "none";
    linkedPickerRoomId = null;
    return;
  }
  const seq = ++commRoomPickerSeq;
  commLinkRoomBox.style.display = "";
  const identity = currentIdentity;
  const entries = await myRoomEntries(identity);
  if (seq !== commRoomPickerSeq || currentIdentity?.pubkey !== identity.pubkey) return;
  if (entries.length === 0) {
    commLinkRoomSelect.innerHTML = `<option value="">No private groups or channels yet — create one in Chat</option>`;
    commLinkRoomSelect.disabled = true;
    commInsertRoomBtn.disabled = true;
    linkedPickerRoomId = null;
    return;
  }
  commLinkRoomSelect.disabled = false;
  commInsertRoomBtn.disabled = false;
  commLinkRoomSelect.innerHTML = `<option value="">None (no linked chat)</option>${entries
    .map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.label)}</option>`)
    .join("")}`;
  const linkedIds = extractLinkedRoomIds(currentDesc);
  const matched = linkedIds.find((id) => entries.some((e) => e.id === id)) ?? "";
  commLinkRoomSelect.value = matched;
  linkedPickerRoomId = matched || null;
}
function openCreateCommunityDialog(name = "", slug = "", edit?: Community) {
  if (!edit && !requireIdentity("create a community")) return;
  editingCommunityId = edit?.id ?? null;
  dialogSlug = edit ? edit.slug : slug;
  const initialDesc = edit ? edit.description : "";
  commNameInput.value = edit ? edit.name : name;
  commDescInput.value = initialDesc;
  if (commRequireTrustedInput) {
    commRequireTrustedInput.checked = edit ? !!edit.require_trusted_to_post : false;
  }
  const createCommTitle = document.getElementById("create-comm-title");
  if (createCommTitle) {
    const titleSpan = createCommTitle.querySelector("span") ?? createCommTitle;
    titleSpan.textContent = `${edit ? "Edit" : "Create"} r/${dialogSlug}`;
  }
  document.getElementById("create-comm-intro")!.textContent = edit
    ? "Founders and community moderators can update the title, description, rules, and linked private group or broadcast channel."
    : "As the creator, you become the founder and primary moderator with powers to manage mods and remove posts.";
  createCommSaveBtn.textContent = edit ? "Save" : "Create Community";
  createCommModal.style.display = "flex";
  void populateCommunityRoomPicker(initialDesc);
  commNameInput.focus();
}
commLinkRoomSelect?.addEventListener("change", async () => {
  if (!currentIdentity || !commLinkRoomSelect) return;
  const roomId = commLinkRoomSelect.value;
  const seq = ++commRoomLinkSeq;
  if (!roomId) {
    if (linkedPickerRoomId) {
      commDescInput.value = upsertLinkedRoomInDescription(commDescInput.value, null, { replaceRoomId: linkedPickerRoomId });
      linkedPickerRoomId = null;
    }
    return;
  }
  const room = allPrivateRooms.find((r) => r.id === roomId);
  if (!room) return;
  const link = await inviteLinkOf(room);
  if (seq !== commRoomLinkSeq || commLinkRoomSelect.value !== roomId || !link) return;
  commDescInput.value = upsertLinkedRoomInDescription(commDescInput.value, link, {
    replaceRoomId: linkedPickerRoomId,
    nextRoomId: roomId,
  });
  linkedPickerRoomId = roomId;
});
commInsertRoomBtn?.addEventListener("click", async () => {
  if (!currentIdentity || !commLinkRoomSelect) return;
  const roomId = commLinkRoomSelect.value;
  if (!roomId) {
    showToast("Select a private group or broadcast channel first.", "warning");
    return;
  }
  const room = allPrivateRooms.find((r) => r.id === roomId);
  if (!room) {
    showToast("Selected room not found.", "error");
    return;
  }
  commInsertRoomBtn.disabled = true;
  try {
    const link = await inviteLinkOf(room);
    if (!link) {
      showToast("Could not generate an invite link for this room.", "error");
      return;
    }
    commDescInput.value = upsertLinkedRoomInDescription(commDescInput.value, link, {
      replaceRoomId: linkedPickerRoomId,
      nextRoomId: room.id,
    });
    linkedPickerRoomId = room.id;
    commDescInput.focus();
    showToast("Invite link added to description.", "info");
  } finally {
    commInsertRoomBtn.disabled = false;
  }
});
commEditBtn.addEventListener("click", () => {
  if (activeCommunity) openCreateCommunityDialog("", "", activeCommunity);
});

createCommCancelBtn.addEventListener("click", () => {
  createCommModal.style.display = "none";
});

createCommSaveBtn.addEventListener("click", async () => {
  if (!currentIdentity) return;
  const name = commNameInput.value.trim();
  const slug = dialogSlug;
  let desc = commDescInput.value.trim();

  if (!name) {
    showToast("Please provide a title.", "warning");
    return;
  }

  const editing = editingCommunityId;
  const idle = editing ? "Save" : "Create Community";
  createCommSaveBtn.disabled = true;
  createCommSaveBtn.textContent = editing ? "Saving..." : "Creating...";

  const selectedRoomId = commLinkRoomSelect && !commLinkRoomSelect.disabled ? commLinkRoomSelect.value : "";
  if (selectedRoomId && !extractLinkedRoomIds(desc).includes(selectedRoomId)) {
    const room = allPrivateRooms.find((r) => r.id === selectedRoomId);
    if (room) {
      const link = await inviteLinkOf(room);
      if (link) {
        desc = upsertLinkedRoomInDescription(desc, link, {
          replaceRoomId: linkedPickerRoomId,
          nextRoomId: selectedRoomId,
        });
        commDescInput.value = desc;
        linkedPickerRoomId = selectedRoomId;
      }
    }
  }

  if (!(await okToPublish(`${name}\n${desc}`))) {
    createCommSaveBtn.disabled = false;
    createCommSaveBtn.textContent = idle;
    return;
  }

  const reqTrusted = commRequireTrustedInput ? commRequireTrustedInput.checked : false;

  try {
    const comm = editing
      ? await freenet.updateCommunity(currentIdentity, editing, name, desc, reqTrusted)
      : await freenet.createCommunity(currentIdentity, name, slug, desc, undefined, reqTrusted);
    allCommunities = await loadCommunities();
    const savedComm = allCommunities.find((c) => c.id === comm.id) ?? comm;
    createCommModal.style.display = "none";
    if (isOpen(communitiesModal)) {
      selectedRedditCommunity = savedComm;
      if (activeCommunity?.id === savedComm.id) {
        activeCommunity = savedComm;
        selectCommunity(savedComm, true);
      }
      renderCommunities();
    } else {
      renderCommunities();
      selectCommunity(savedComm);
    }
    if (freenet.hasUnsentLog("communities")) {
      showToast("Saved locally — syncing to Freenet node when connected.", "warning");
    } else {
      showToast(editing ? "Community saved!" : "Community created!", "info");
    }
  } catch (err: any) {
    console.error("Error saving community:", err);
    showToast(err?.message || (editing ? "Could not save the community." : "Could not create community on Freenet."), "error");
  } finally {
    createCommSaveBtn.disabled = false;
    createCommSaveBtn.textContent = idle;
  }
});

// Scope Switcher buttons
function updateScopeBtnActive(activeBtn: HTMLButtonElement) {
  feedAuthor = null; // a scope button shows my own posts again; showMyPost sets it back after this when needed
  scopeExploreBtn.classList.remove("active");
  scopeFollowingBtn.classList.remove("active");
  scopeMyPostsBtn.classList.remove("active");
  scopeSavedBtn.classList.remove("active");
  openMediaBtn.classList.remove("active");
  openCommunitiesBtn?.classList.remove("active");
  openArticlesBtn?.classList.remove("active");
  openMusicBtn?.classList.remove("active");
  activeBtn.classList.add("active");
}

// --- Dedicated Communities (Reddit-style r/slug) Rail Page ---
const communitiesCountPill = document.getElementById("communities-count-pill") as HTMLElement;
const commPageNewBtn = document.getElementById("comm-page-new-btn") as HTMLButtonElement;
const communitiesCloseBtn = document.getElementById("communities-close-btn") as HTMLButtonElement;
const commPageSearch = document.getElementById("comm-page-search") as HTMLInputElement;
const commPagePills = document.getElementById("comm-page-pills") as HTMLElement;
const redditSubHero = document.getElementById("reddit-sub-hero") as HTMLElement;
const redditPostCommSelect = document.getElementById("reddit-post-comm-select") as HTMLSelectElement;
const redditFlairTabs = document.getElementById("reddit-flair-tabs") as HTMLElement;
const redditPostTitle = document.getElementById("reddit-post-title") as HTMLInputElement;
const redditPostBody = document.getElementById("reddit-post-body") as HTMLTextAreaElement;
const redditEventFields = document.getElementById("reddit-event-fields") as HTMLElement;
const redditEventLocation = document.getElementById("reddit-event-location") as HTMLInputElement;
const redditEventDate = document.getElementById("reddit-event-date") as HTMLInputElement;
const redditPostPreview = document.getElementById("reddit-post-preview") as HTMLElement;
const redditPostPreviewImg = document.getElementById("reddit-post-preview-img") as HTMLImageElement;
const redditPostRemoveImg = document.getElementById("reddit-post-remove-img") as HTMLButtonElement;
const redditPostFile = document.getElementById("reddit-post-file") as HTMLInputElement;
const redditPostImgBtn = document.getElementById("reddit-post-img-btn") as HTMLButtonElement;
const redditPublishBtn = document.getElementById("reddit-publish-btn") as HTMLButtonElement;
const redditToolbar = document.getElementById("reddit-toolbar") as HTMLElement;
const redditThreadsContainer = document.getElementById("reddit-threads-container") as HTMLElement;
const redditSidebarContent = document.getElementById("reddit-sidebar-content") as HTMLElement;

let redditSort: RedditSort = "hot";
let redditFlairFilter: RedditFlairFilter = "all";
let redditViewMode: RedditViewMode = "card";
let redditComposeFlair: PostCategory = "thought";
let redditSearchQuery = "";
let redditStagedFile: File | null = null;
let redditStagedBlobUrl: string | null = null;
let redditStagedNsfw = false;
let redditStagedNsfwScore = 0;
const expandedRedditComments = new Set<string>();

function clearRedditStagedImage() {
  if (redditStagedBlobUrl) {
    URL.revokeObjectURL(redditStagedBlobUrl);
    redditStagedBlobUrl = null;
  }
  redditStagedFile = null;
  redditStagedNsfw = false;
  redditStagedNsfwScore = 0;
  redditPostFile.value = "";
  redditPostPreview.style.display = "none";
  redditPostPreviewImg.src = "";
}

function setRedditComposeFlair(flair: PostCategory) {
  redditComposeFlair = flair;
  redditFlairTabs.querySelectorAll<HTMLButtonElement>(".reddit-flair-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rflair === flair);
  });
  redditEventFields.style.display = flair === "event" ? "grid" : "none";
}

async function createCommunityFromPage(prefillName = "") {
  if (!requireIdentity("create a community")) return;
  const candidate = prefillName.trim() || commPageSearch.value.trim();
  const candidateSlug = slugOf(candidate);
  const exactFromSearch = candidateSlug ? allCommunities.find((c) => c.slug === candidateSlug) : undefined;
  const raw =
    prefillName.trim() ||
    (candidate && candidateSlug && !exactFromSearch ? candidate.replace(/^r\//i, "") : "") ||
    ((await promptDialog("Enter new community name (e.g. Freenet builders):")) ?? "").trim();
  if (!raw) return;
  const slug = slugOf(raw);
  if (!slug) {
    showToast("Use letters or numbers for the community slug.", "warning");
    return;
  }
  const existing = allCommunities.find((c) => c.slug === slug);
  if (existing) {
    selectedRedditCommunity = existing;
    renderCommunitiesPage();
    return;
  }
  openCreateCommunityDialog(raw.replace(/^r\//i, ""), slug);
}

function openCommunitiesPage(comm?: Community | null) {
  closeRailPages(communitiesModal);
  if (comm !== undefined) {
    selectedRedditCommunity = comm;
  } else if (activeCommunity) {
    selectedRedditCommunity = activeCommunity;
  }
  communitiesModal.style.display = "flex";
  renderCommunitiesPage();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderCommunitiesPage() {
  if (!communitiesModal || !isOpen(communitiesModal)) return;

  const me = currentIdentity?.pubkey ?? "";
  const hiddenComms = hiddenCommunityIds();
  const visibleComms = allCommunities.filter((c) => !hiddenComms.has(c.id));
  const commById = new Map(visibleComms.map((c) => [c.id, c]));

  if (selectedRedditCommunity) {
    const fresh = visibleComms.find((c) => c.id === selectedRedditCommunity!.id) ?? null;
    selectedRedditCommunity = fresh;
  }

  communitiesCountPill.textContent = `${visibleComms.length} ${visibleComms.length === 1 ? "community" : "communities"}`;

  // Moderation & blocklists filters aligned with main feed
  const policy = getModerationPolicy();

  const validPost = (p: Post): boolean => {
    if (!SAFE_ID.test(p.id) || !HEX64.test(p.author)) return false;
    if (!p.community_id) return false;
    const comm = commById.get(p.community_id);
    if (!comm) return false;
    if (isPostDeletedInCommunity(comm, p)) return false;
    if (policy.isPostHidden(p) !== null) return false;
    return true;
  };

  const allCommPosts = timelinePosts.filter(validPost);
  const postCounts = new Map<string, number>();
  for (const p of allCommPosts) {
    if (p.community_id) postCounts.set(p.community_id, (postCounts.get(p.community_id) ?? 0) + 1);
  }

  // Topbar community pills
  const finder = findCommunities({
    communities: visibleComms,
    query: redditSearchQuery,
    sort: "members",
    pinned: (c) => isJoined(c) || c.id === selectedRedditCommunity?.id,
    postsIn: postCounts,
    limit: 30,
  });
  const typedSlug = slugOf(redditSearchQuery);
  const slugTaken = typedSlug ? allCommunities.some((c) => c.slug === typedSlug) : false;

  const pillsHtml = [
    `<button type="button" class="comm-pill ${!selectedRedditCommunity ? "active" : ""}" data-comm-id="">${renderIcon("globe", { className: "icon-xs" })} r/all <span class="comm-pill-count">${allCommPosts.length}</span></button>`,
    ...finder.shown.map((c) => {
      const active = selectedRedditCommunity?.id === c.id;
      const joinedDot = isJoined(c) ? `<span class="comm-pill-joined" title="Joined">●</span>` : "";
      return `<button type="button" class="comm-pill ${active ? "active" : ""}" data-comm-id="${escapeHtml(c.id)}" title="${escapeHtml(c.name)}">${joinedDot}r/${escapeHtml(c.slug)} <span class="comm-pill-count">${postCounts.get(c.id) ?? 0}</span></button>`;
    }),
    typedSlug && !slugTaken
      ? `<button type="button" class="comm-pill comm-pill-create" data-create-slug="${escapeHtml(typedSlug)}">+ Create r/${escapeHtml(typedSlug)}</button>`
      : "",
  ]
    .filter(Boolean)
    .join("");
  setHtmlIfChanged(commPagePills, pillsHtml);

  // Composer community selector (preserve current pick unless empty or stale)
  const prevSelectVal = redditPostCommSelect.value;
  const sortedForSelect = [...visibleComms].sort((a, b) => Number(isJoined(b)) - Number(isJoined(a)) || b.members.length - a.members.length);
  const preferredCommId =
    selectedRedditCommunity?.id ||
    (prevSelectVal && commById.has(prevSelectVal) ? prevSelectVal : sortedForSelect[0]?.id ?? "");

  if (sortedForSelect.length === 0) {
    setHtmlIfChanged(redditPostCommSelect, `<option value="">No communities yet — create one first</option>`);
  } else {
    setHtmlIfChanged(
      redditPostCommSelect,
      sortedForSelect
        .map(
          (c) =>
            `<option value="${escapeHtml(c.id)}" ${c.id === preferredCommId ? "selected" : ""}>r/${escapeHtml(c.slug)} — ${escapeHtml(c.name)}</option>`,
        )
        .join(""),
    );
  }

  // Subreddit-style hero header
  redditSubHero.style.display = "flex";
  if (selectedRedditCommunity) {
    const c = selectedRedditCommunity;
    const joined = isJoined(c);
    const canEdit = !!me && canEditCommunity(c, me);
    const isMod = !!me && c.moderators.includes(me);
    const commThreads = postCounts.get(c.id) ?? 0;
    setHtmlIfChanged(
      redditSubHero,
      `
      <div class="reddit-hero-main">
        <div class="reddit-hero-badge">r/${escapeHtml(c.slug)}</div>
        <div class="reddit-hero-titles">
          <h4 class="reddit-hero-name">${escapeHtml(c.name)}</h4>
          <p class="reddit-hero-desc">${c.description ? linkify(c.description) : "Decentralized Freenet community forum."}</p>
          <div class="reddit-hero-meta">
            <span>${renderIcon("users", { className: "icon-xs" })} <b>${c.members.length}</b> ${c.members.length === 1 ? "member" : "members"}</span>
            <span>·</span>
            <span>${renderIcon("messageSquare", { className: "icon-xs" })} <b>${commThreads}</b> ${commThreads === 1 ? "thread" : "threads"}</span>
            <span>·</span>
            <span>${renderIcon("shield", { className: "icon-xs" })} <b>${c.moderators.length}</b> ${c.moderators.length === 1 ? "mod" : "mods"}</span>
          </div>
        </div>
      </div>
      <div class="reddit-hero-actions">
        <button type="button" class="${joined ? "btn-secondary" : "btn-primary"} btn-sm" data-rhero-action="join">${joined ? "✓ Joined" : "+ Join"}</button>
        <button type="button" class="btn-secondary btn-sm" data-rhero-action="feed" title="View in main feed">Feed View</button>
        ${canEdit ? `<button type="button" class="btn-secondary btn-sm" data-rhero-action="edit" title="Edit community title, description & linked private group">${renderIcon("edit", { className: "icon-xs" })} Edit</button>` : ""}
        ${isMod ? `<button type="button" class="btn-secondary btn-sm" data-rhero-action="mod" title="Open community moderation tools">${renderIcon("shield", { className: "icon-xs" })} Mod</button>` : ""}
        ${amGlobalMod() ? `<button type="button" class="btn-secondary btn-sm danger" data-rhero-action="hide" title="Radica moderator: hide community">${renderIcon("ban", { className: "icon-xs" })} Hide</button>` : ""}
      </div>
      `,
    );
  } else {
    setHtmlIfChanged(
      redditSubHero,
      `
      <div class="reddit-hero-main">
        <div class="reddit-hero-badge">r/all</div>
        <div class="reddit-hero-titles">
          <h4 class="reddit-hero-name">All Decentralized Communities</h4>
          <p class="reddit-hero-desc">Browse popular threads across every community on your Freenet node, or select an r/community pill above.</p>
          <div class="reddit-hero-meta">
            <span>${renderIcon("globe", { className: "icon-xs" })} <b>${visibleComms.length}</b> ${visibleComms.length === 1 ? "community" : "communities"}</span>
            <span>·</span>
            <span>${renderIcon("messageSquare", { className: "icon-xs" })} <b>${allCommPosts.length}</b> ${allCommPosts.length === 1 ? "thread" : "threads"}</span>
          </div>
        </div>
      </div>
      <div class="reddit-hero-actions">
        <button type="button" class="btn-primary btn-sm" data-rhero-action="new">+ Create Community</button>
      </div>
      `,
    );
  }

  // Toolbar active button states
  redditToolbar.querySelectorAll<HTMLButtonElement>(".reddit-sort-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.rsort === redditSort);
  });
  redditToolbar.querySelectorAll<HTMLButtonElement>(".reddit-filter-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.rfilter === redditFlairFilter);
  });
  redditToolbar.querySelectorAll<HTMLButtonElement>(".reddit-view-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.rview === redditViewMode);
  });

  // Filter & sort threads
  const qLower = redditSearchQuery.trim().toLowerCase();
  const threadPool = allCommPosts.filter((p) => {
    if (selectedRedditCommunity && p.community_id !== selectedRedditCommunity.id) return false;
    const isPoll = Boolean(freepollsLink(p.caption));
    if (redditFlairFilter !== "all") {
      if (redditFlairFilter === "poll" && !isPoll) return false;
      if (redditFlairFilter !== "poll" && (p.category !== redditFlairFilter || isPoll)) return false;
    }
    if (qLower) {
      const comm = commById.get(p.community_id!);
      const authorName = getAuthorDisplayName(p.author).toLowerCase();
      const matchesPost =
        p.caption.toLowerCase().includes(qLower) ||
        authorName.includes(qLower) ||
        (p.location?.toLowerCase().includes(qLower) ?? false) ||
        (comm ? comm.slug.toLowerCase().includes(qLower) || comm.name.toLowerCase().includes(qLower) : false);
      if (!matchesPost) return false;
    }
    return true;
  });

  const dislikersOf = (p: Post) => freenet.postDislikers(p.author, p.id);
  const likesCountOf = (p: Post) => likers(p).length;
  const sortedThreads = sortRedditThreads(
    threadPool,
    redditSort,
    likesCountOf,
    (p) => dislikersOf(p).length,
  );

  // Thread cards
  if (sortedThreads.length === 0) {
    setHtmlIfChanged(
      redditThreadsContainer,
      `
      <div class="reddit-empty-state">
        <div class="reddit-empty-icon">${renderIcon("messageSquare", { className: "icon-lg" })}</div>
        <h4>${selectedRedditCommunity ? `No threads in r/${escapeHtml(selectedRedditCommunity.slug)} yet` : "No community threads match this filter"}</h4>
        <p>${selectedRedditCommunity ? "Start the conversation using the thread box above!" : "Try clearing your search or flair filter, or create a new thread."}</p>
      </div>
      `,
    );
  } else {
    const cardsHtml = sortedThreads
      .map((post) => {
        const comm = commById.get(post.community_id!);
        const edit = freenet.postEdit(post.author, post.id);
        const rawCaption = edit ? edit.caption : post.caption;
        const ownText = repostRef(rawCaption) ? repostText(rawCaption) : rawCaption;
        const { title, body } = splitThreadTitleAndBody(ownText);
        const postLikers = likers(post);
        const postDislikers = dislikersOf(post);
        const netScore = computeNetScore(postLikers.length, postDislikers.length);
        const isLiked = !!me && postLikers.includes(me);
        const isDisliked = !!me && postDislikers.includes(me);
        const isPoll = Boolean(freepollsLink(rawCaption));
        const flair = flairInfoForPost(post, isPoll);
        const isMyPost = !!me && post.author === me;
        const isCommMod = Boolean(comm && me && comm.moderators.includes(me));
        const saved = !!me && isSaved(me, post);
        const isExpanded = expandedRedditComments.has(post.id);

        const visibleComments = Object.values(post.comments ?? {})
          .filter((c) => c && c.text !== "" && !policy.isCommentHidden(c))
          .sort((a, b) => a.timestamp - b.timestamp);

        const embedRender = body ? renderPost(body, getAuthorDisplayName) : { html: "", card: renderPost(ownText, getAuthorDisplayName).card };
        const embedsHtml =
          embedRender.card +
          freetunesCard(rawCaption) +
          freepollsCard(rawCaption) +
          freenamesCard(rawCaption) +
          deltaCard(rawCaption) +
          ortoCard(rawCaption) +
          asocialCard(rawCaption) +
          fhCard(rawCaption, nodeOrigin()) +
          wormholeCard(rawCaption, nodeOrigin()) +
          freetreeCard(rawCaption, nodeOrigin()) +
          sporeRadioCard(rawCaption) +
          repostCard(rawCaption);

        const mediaHtml = post.media_uri
          ? `<div class="reddit-post-media gram-media ${post.is_nsfw ? "nsfw-shielded" : ""}" id="reddit-media-${escapeHtml(post.id)}">
              ${
                videoRef(post.media_uri)
                  ? `${videoRef(post.media_uri)!.posterHash ? `<img class="video-poster" loading="lazy" decoding="async" data-vposter="${escapeHtml(post.media_uri)}" alt="Video preview" />` : ""}<button type="button" class="video-load btn-icon-text" data-video="${escapeHtml(post.media_uri)}">▶ <span>Play video</span></button>`
                  : postImagesHtml(post.media_uri)
              }
              ${
                post.is_nsfw
                  ? `<div class="nsfw-overlay" data-media-id="reddit-media-${escapeHtml(post.id)}">
                      <div class="nsfw-overlay-card">
                        <div style="font-size: 1.2rem; margin-bottom: 6px; color: #ef4444; display: flex; align-items: center; justify-content: center;">${renderIcon("ban", { className: "icon-lg" })}</div>
                        <div style="font-weight: 700; font-size: 0.9rem;">Sensitive / Adult Media</div>
                        <div style="font-size: 0.72rem; color: var(--text-muted); margin-bottom: 10px;">Scanned on-device by Desert Ant</div>
                        <button type="button" class="btn-reveal-nsfw btn-icon-text" data-media-id="reddit-media-${escapeHtml(post.id)}">${renderIcon("eye", { className: "icon-xs" })} <span>Click to View</span></button>
                      </div>
                    </div>`
                  : ""
              }
            </div>`
          : "";

        const eventMetaHtml = eventDetailsHtml(post, rawCaption, "reddit-event-bar");

        const showExpandedBody = redditViewMode === "card" || isExpanded;

        return `
        <article class="reddit-post-card ${redditViewMode === "compact" ? "compact" : ""}" id="reddit-card-${escapeHtml(post.id)}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">
          <div class="reddit-vote-col" aria-label="Thread votes">
            <button type="button" class="reddit-vote-btn up ${isLiked ? "active" : ""}" data-raction="upvote" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="${isLiked ? "Remove upvote" : "Upvote"}" aria-label="Upvote">▲</button>
            <span class="reddit-score ${isLiked ? "up" : isDisliked ? "down" : ""}" title="${postLikers.length} upvotes, ${postDislikers.length} downvotes">${netScore}</span>
            <button type="button" class="reddit-vote-btn down ${isDisliked ? "active" : ""}" data-raction="downvote" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="${isDisliked ? "Remove downvote" : "Downvote"}" aria-label="Downvote">▼</button>
          </div>

          <div class="reddit-post-main">
            <div class="reddit-post-meta">
              ${comm ? `<button type="button" class="reddit-comm-chip" data-select-comm="${escapeHtml(comm.id)}" title="Open r/${escapeHtml(comm.slug)}">r/${escapeHtml(comm.slug)}</button>` : ""}
              <span class="reddit-meta-sep">•</span>
              <span>Posted by <span class="author-clickable reddit-author-link" data-author="${escapeHtml(post.author)}">${escapeHtml(getAuthorDisplayName(post.author))}</span></span>
              <span class="reddit-meta-sep">•</span>
              <span title="${escapeHtml(new Date(post.timestamp).toLocaleString())}">${formatTimeAgo(post.timestamp)}</span>
              ${edit ? `<span class="reddit-edited-tag">(edited)</span>` : ""}
              <span class="reddit-flair ${flair.cssClass}">${renderIcon(flair.icon, { className: "icon-xs" })} ${escapeHtml(flair.label)}</span>
            </div>

            <h4 class="reddit-post-title" data-raction="open-single" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Open post">${title ? renderCaption(title, getAuthorDisplayName) : `<span class="reddit-untitled">${renderIcon(flair.icon, { className: "icon-xs" })} ${escapeHtml(flair.label)} thread</span>`}</h4>

            ${showExpandedBody && body && embedRender.html ? `<div class="reddit-post-text">${embedRender.html}</div>` : ""}
            ${showExpandedBody ? eventMetaHtml + embedsHtml + mediaHtml : ""}

            <div class="reddit-post-footer">
              <button type="button" class="reddit-footer-btn ${isExpanded ? "active" : ""}" data-raction="toggle-comments" data-post-id="${escapeHtml(post.id)}">${renderIcon("messageSquare", { className: "icon-xs" })} ${visibleComments.length} ${visibleComments.length === 1 ? "Comment" : "Comments"}</button>
              <button type="button" class="reddit-footer-btn" data-raction="open-single" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" title="Open post in standalone view">${renderIcon("maximize2", { className: "icon-xs" })} Open</button>
              <button type="button" class="reddit-footer-btn" data-raction="repost" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">${renderIcon("repeat", { className: "icon-xs" })} Repost</button>
              <button type="button" class="reddit-footer-btn ${saved ? "active" : ""}" data-raction="save" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">${renderIcon("bookmark", { className: "icon-xs" })} ${saved ? "Saved" : "Save"}</button>
              <button type="button" class="reddit-footer-btn" data-raction="share" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">${renderIcon("share2", { className: "icon-xs" })} Share</button>
              ${isMyPost ? `<button type="button" class="reddit-footer-btn danger" data-raction="delete" data-post-id="${escapeHtml(post.id)}">${renderIcon("trash2", { className: "icon-xs" })} Delete</button>` : ""}
              ${isCommMod && !isMyPost && comm ? `<button type="button" class="reddit-footer-btn danger" data-raction="mod-delete" data-post-id="${escapeHtml(post.id)}" data-comm-id="${escapeHtml(comm.id)}">${renderIcon("shield", { className: "icon-xs" })} Mod Remove</button>` : ""}
            </div>

            ${
              isExpanded
                ? `
              <div class="reddit-comments-section">
                <form class="comment-form reddit-comment-form" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}">
                  ${commentReplyBannerHtml(post.id)}
                  <div class="reddit-comment-form-row">
                    <textarea class="comment-input" rows="1" placeholder="Add a comment to this thread…"></textarea>
                    <button type="submit" class="btn-primary btn-sm">Reply</button>
                  </div>
                </form>
                <div class="reddit-comments-list">
                  ${
                    visibleComments.length === 0
                      ? `<div class="reddit-no-comments">No comments yet. Be the first to reply!</div>`
                      : flattenCommentTree(buildCommentTree(visibleComments), collapsedKeysForPost(post.id))
                          .map((item) => {
                            const c = item.node.comment;
                            const commKey = item.node.key;
                            const cLikers = freenet.commentLikers(post.author, post.id, commKey);
                            const isCLiked = !!me && cLikers.includes(me);
                            const replyCls = item.node.depth > 0 ? " is-reply" : "";
                            const replyStyle = item.node.depth > 0 ? ` style="--reply-depth:${item.node.depth};"` : "";
                            const toggleBtn = item.node.descendantCount > 0
                              ? `<button type="button" class="comment-thread-toggle" data-post-id="${escapeHtml(post.id)}" data-key="${escapeHtml(commKey)}" title="${item.collapsed ? "Expand replies" : "Collapse replies"}">${item.collapsed ? `+ ${item.hiddenReplies} ${item.hiddenReplies === 1 ? "reply" : "replies"}` : "−"}</button>`
                              : "";
                            return `
                            <div class="reddit-comment-item${replyCls}"${replyStyle}>
                              <div class="reddit-comment-head">
                                <img src="${safeUrl(getAuthorAvatarUrl(c.author))}" alt="" loading="lazy" decoding="async" class="reddit-comment-avatar" onerror="this.onerror=null; this.src='${generateDefaultAvatar(c.author)}'" />
                                <span class="author-clickable reddit-comment-author" data-author="${escapeHtml(c.author)}">${escapeHtml(getAuthorDisplayName(c.author))}</span>
                                <span class="reddit-comment-time">${formatTimeAgo(c.timestamp)}</span>
                                <button type="button" class="comment-like-btn${isCLiked ? " liked" : ""}" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-comment-key="${escapeHtml(commKey)}" data-comment-author="${escapeHtml(c.author)}" title="Like comment">
                                  <span class="comment-heart">${renderIcon(isCLiked ? "heartFilled" : "heart", { className: "icon-xs", ariaLabel: isCLiked ? "Liked" : "Like" })}</span>${cLikers.length > 0 ? `<span class="comment-like-count">${cLikers.length}</span>` : ""}
                                </button>
                                <button type="button" class="comment-reply-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-reply-to="${escapeHtml(commKey)}" data-reply-author="${escapeHtml(c.author)}" title="Reply to this comment">Reply</button>
                                ${toggleBtn}
                                ${c.author === me && c.sig ? `${commentEditBtnHtml(post, commKey)}<button type="button" class="comment-del-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-key="${escapeHtml(commKey)}" title="Delete comment">✕</button>` : ""}
                              </div>
                              ${commentEditorHtml(post, commKey) ?? `<div class="reddit-comment-body">${renderComment(c.text, getAuthorDisplayName)}</div>`}
                            </div>
                            `;
                          })
                          .join("")
                  }
                </div>
              </div>
              `
                : ""
            }
          </div>
        </article>
        `;
      })
      .join("");
    setHtmlIfChanged(redditThreadsContainer, cardsHtml);
  }

  showMedia(redditThreadsContainer);
  fillFreetunes(redditThreadsContainer, (id) => freenet.appContract(id), nodeOrigin(), (pk) => freenet.freetunesArtist(pk));
  fillFreepolls(redditThreadsContainer, pollNet);
  fillFreenames(redditThreadsContainer, freenet);
  fillDelta(redditThreadsContainer, freenet);
  fillOrto(redditThreadsContainer);
  fillAsocial(redditThreadsContainer);
  fillFh(redditThreadsContainer, freenet, nodeOrigin());
  fillWormhole(redditThreadsContainer);
  fillReposts(redditThreadsContainer);

  // Right Sidebar: About Community, Rules, Moderators, Directory
  const aboutCard = selectedRedditCommunity
    ? (() => {
        const c = selectedRedditCommunity!;
        const joined = isJoined(c);
        const canEdit = !!me && canEditCommunity(c, me);
        return `
        <div class="reddit-sidebar-card">
          <h5>About Community</h5>
          <div class="reddit-about-slug">r/${escapeHtml(c.slug)}</div>
          <p class="reddit-about-desc">${c.description ? linkify(c.description) : "A peer-to-peer Freenet community with signed moderation logs and local-first threads."}</p>
          <div class="reddit-about-stats">
            <div><b>${c.members.length}</b><span>Members</span></div>
            <div><b>${postCounts.get(c.id) ?? 0}</b><span>Threads</span></div>
            <div><b>${c.moderators.length}</b><span>Mods</span></div>
          </div>
          <div class="reddit-about-btns">
            <button type="button" class="${joined ? "btn-secondary" : "btn-primary"} btn-sm" data-rside-join="${escapeHtml(c.id)}">${joined ? "✓ Joined" : "Join Community"}</button>
            ${canEdit ? `<button type="button" class="btn-secondary btn-sm" data-rside-edit="${escapeHtml(c.id)}">${renderIcon("edit", { className: "icon-xs" })} Edit description</button>` : ""}
          </div>
        </div>`;
      })()
    : `
      <div class="reddit-sidebar-card">
        <h5>About Radica Communities</h5>
        <p class="reddit-about-desc">Explore topic-based decentralized forums hosted directly on Freenet. Upvote top threads, filter by flair, or launch your own r/community.</p>
        <div class="reddit-about-stats">
          <div><b>${visibleComms.length}</b><span>Communities</span></div>
          <div><b>${allCommPosts.length}</b><span>Threads</span></div>
        </div>
        <button type="button" class="btn-primary btn-sm" style="width: 100%;" data-rside-new="1">+ Create Community</button>
      </div>`;

  const rulesCard = `
    <div class="reddit-sidebar-card">
      <h5>Community Etiquette</h5>
      <ol class="reddit-rules-list">
        <li>Keep discussions constructive and on-topic.</li>
        <li>Tag media and events with the right flair.</li>
        <li>Moderators sign removals on the community's Freenet log.</li>
        <li>No automated spam or unverified bots.</li>
      </ol>
    </div>`;

  const modsCard = selectedRedditCommunity
    ? `
      <div class="reddit-sidebar-card">
        <h5>Moderators (${selectedRedditCommunity.moderators.length})</h5>
        <div class="reddit-mods-list">
          ${selectedRedditCommunity.moderators
            .map((modPk) => {
              const isSystem = modPk === "system";
              const name = isSystem ? "Radica Genesis" : getAuthorDisplayName(modPk);
              const isFounder = modPk === selectedRedditCommunity!.creator;
              return `
              <div class="reddit-mod-row">
                <span class="${isSystem ? "" : "author-clickable"} reddit-mod-name" ${isSystem ? "" : `data-author="${escapeHtml(modPk)}"`}>${escapeHtml(name)}</span>
                <span class="reddit-mod-role">${isFounder ? "Founder" : "Mod"}</span>
              </div>`;
            })
            .join("")}
        </div>
        ${me && selectedRedditCommunity.moderators.includes(me) ? `<button type="button" class="btn-secondary btn-sm" style="width: 100%; margin-top: 8px;" data-rside-mod="${escapeHtml(selectedRedditCommunity.id)}">${renderIcon("shield", { className: "icon-xs" })} Open Mod Panel</button>` : ""}
      </div>`
    : "";

  const directoryItems = [...visibleComms]
    .sort((a, b) => b.members.length - a.members.length)
    .slice(0, 12)
    .map((c) => {
      const joined = isJoined(c);
      const isSelected = selectedRedditCommunity?.id === c.id;
      return `
      <div class="reddit-dir-item ${isSelected ? "active" : ""}">
        <button type="button" class="reddit-dir-link" data-rside-select="${escapeHtml(c.id)}">
          <span class="reddit-dir-slug">r/${escapeHtml(c.slug)}</span>
          <span class="reddit-dir-meta">${c.members.length} members · ${postCounts.get(c.id) ?? 0} threads</span>
        </button>
        <button type="button" class="reddit-dir-join ${joined ? "joined" : ""}" data-rside-join="${escapeHtml(c.id)}">${joined ? "Joined" : "Join"}</button>
      </div>`;
    })
    .join("");

  const directoryCard = `
    <div class="reddit-sidebar-card">
      <h5>Communities Directory</h5>
      <div class="reddit-dir-list">
        ${directoryItems || `<div class="reddit-no-comments">No communities yet.</div>`}
      </div>
    </div>`;

  setHtmlIfChanged(redditSidebarContent, aboutCard + rulesCard + modsCard + directoryCard);
}

openCommunitiesBtn?.addEventListener("click", () => {
  openCommunitiesPage(activeCommunity ?? selectedRedditCommunity);
});

let articlesPageP: Promise<ReturnType<typeof import("./articlesPage.ts").createArticlesPage>> | null = null;
function loadArticlesPage() {
  if (!articlesPageP) {
    articlesPageP = withPageLoading(import("./articlesPage.ts")).then(({ createArticlesPage }) =>
      createArticlesPage({
        getIdentity: () => currentIdentity,
        requireIdentity,
        getAllPosts: () => {
          const byKey = new Map<string, Post>();
          for (const p of timelinePosts) if (p) byKey.set(`${p.author}:${p.id}`, p);
          for (const p of Object.values(freenet.peerCache || {})) if (p) byKey.set(`${p.author}:${p.id}`, p);
          const policy = getModerationPolicy(byKey.values());
          return [...byKey.values()].filter((p) => policy.isPostHidden(p) === null);
        },
        getPostById: async (author, postId) => {
          // someone else's feed is often not cached yet: getFeed answers empty at once, so wait for the network copy
          let feed = await freenet.getFeed(author).catch(() => null);
          if (!feed?.posts?.[postId]) {
            await freenet.refresh(author, true, true).catch(() => {});
            feed = await freenet.getFeed(author).catch(() => null);
          }
          return feed?.posts?.[postId] ?? null;
        },
        getFollowing: () => new Set(followingKeys),
        getAuthorName: (pk) => getAuthorDisplayName(pk),
        getAuthorAvatar: (pk) => getAuthorAvatarUrl(pk),
        getMediaUrl: async (uri) => {
          if (!uri) return undefined;
          const ref = mediaRef(uri);
          if (ref) return await mediaUrl(ref, (h) => freenet.getMedia(h));
          return uri;
        },
        getArticleBytes: (hash) => freenet.getMedia(hash),
        putArticleBytes: (bytes) => freenet.putMedia(bytes),
        publishArticlePost: (caption, coverUri, isNsfw, nsfwScore) => {
          if (!currentIdentity) throw new Error("Not signed in");
          return freenet.publishPost(currentIdentity, "thought", caption, coverUri, undefined, undefined, undefined, isNsfw, nsfwScore);
        },
        getPostEdit: (author, postId) => freenet.postEdit(author, postId),
        editArticlePost: async (postId, caption) => {
          await freenet.editPost(postId, caption);
          cardCache.delete(postId);
          scheduleRenderTimeline();
        },
        deleteArticlePost: async (postId) => {
          if (!currentIdentity) throw new Error("Not signed in");
          const prev = [...timelinePosts];
          timelinePosts = timelinePosts.filter((p) => p.id !== postId);
          cardCache.delete(postId);
          if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
          scheduleRenderTimeline();
          try {
            await freenet.deletePost(currentIdentity, postId);
          } catch (err) {
            timelinePosts = prev;
            scheduleRenderTimeline();
            throw err;
          }
        },
        compressCoverImage: (file) => compressPostImageFile(file, 1024, 0.8),
        getMailIdentity: () => getOrDeriveFmailIdentity(),
        openUserWall: (pk) => void openUserProfile(pk),
        openPostInFeed: (postId, author) => void showMyPost(postId, author),
        saveToBoard: (post) => openBoardPickerModal(post),
        toggleLike: async (author, postId) => {
          if (!requireIdentity("like articles") || !currentIdentity) return;
          const me = currentIdentity.pubkey;
          const idx = timelinePosts.findIndex((p) => p.id === postId && p.author === author);
          const prevPost = idx !== -1 ? timelinePosts[idx] : undefined;
          if (idx !== -1 && prevPost) {
            const currentlyLiked = Boolean(prevPost.likes?.[me]?.liked);
            timelinePosts[idx] = {
              ...prevPost,
              likes: {
                ...prevPost.likes,
                [me]: { liked: !currentlyLiked, ts: Date.now(), sig: "" },
              },
            };
            scheduleRenderTimeline();
          }
          try {
            await freenet.toggleLike(currentIdentity, author, postId);
          } catch (err) {
            if (idx !== -1 && prevPost) {
              timelinePosts[idx] = prevPost;
              scheduleRenderTimeline();
            }
            showToast("Could not update like on Freenet.", "error");
            throw err;
          }
        },
        reportArticle: async (author, postId) => {
          await reportContentTarget(author, postId);
        },
        hideAuthor: (author) => hideAuthorWithToast(author),
        shouldMaskBadWords: () => safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0",
        getAppBaseUrl: () => `${window.location.origin}${window.location.pathname}`,
        showToast: (msg, isError) => showToast(msg, isError ? "error" : "info"),
        closeModal: () => {
          articlesModal.style.display = "none";
        },
        onPublished: () => scheduleRenderTimeline(),
        getFreenetClient: () => freenet,
      }),
    );
  }
  return articlesPageP;
}

openArticlesBtn?.addEventListener("click", () => {
  closeRailPages(articlesModal);
  void loadArticlesPage().then((p) => p.openList());
});

let musicPageP: Promise<ReturnType<typeof import("./musicPage.ts").createMusicPage>> | null = null;
function loadMusicPage() {
  if (!musicPageP) {
    musicPageP = withPageLoading(import("./musicPage.ts")).then(({ createMusicPage }) =>
      createMusicPage({
        loadDirectory: () => freenet.freetunesDirectory(),
        getRawContract: (id) => freenet.appContract(id),
        getMyPubkey: () => currentIdentity?.pubkey || "",
        getHiddenAuthors: () => getModerationPolicy().hiddenAuthors,
        getReportedTargets: () => getModerationPolicy().reportedTargets,
        getFollowing: () => new Set(followingKeys),
        shouldMaskBadWords: () => safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0",
        openUserWall: (pk) => void openUserProfile(pk),
        toggleFollow: async (pk) => {
          if (!requireIdentity("follow artists") || !currentIdentity) {
            return followingKeys.includes(pk);
          }
          const nowFollowing = await freenet.toggleFollow(currentIdentity, pk);
          followingKeys = nowFollowing ? [...new Set([...followingKeys, pk])] : followingKeys.filter((k) => k !== pk);
          renderFollowingList();
          scheduleRenderTimeline();
          showToast(nowFollowing ? `Following ${getAuthorDisplayName(pk)}` : `Unfollowed ${getAuthorDisplayName(pk)}`, "info");
          return nowFollowing;
        },
        shareReleaseToFeed: (item) => {
          if (!requireIdentity("share releases to the feed")) return;
          musicModal.style.display = "none";
          const link = `#/r/${item.id}.${item.params}`;
          postCaption.value = `🎵 Listening to **${item.title}** by ${item.artist}\n\n${link}`;
          postCaption.dispatchEvent(new Event("input"));
          setTimeout(() => postCaption.focus(), 50);
        },
        reportRelease: (owner, id, title) => reportContentTarget(owner, id, { label: title }),
        hideAuthor: (pk) => hideAuthorWithToast(pk),
        showToast: (msg, isError) => showToast(msg, isError ? "error" : "info"),
        closeModal: () => {
          musicModal.style.display = "none";
        },
      })
    );
  }
  return musicPageP;
}

openMusicBtn?.addEventListener("click", () => {
  closeRailPages(musicModal);
  void loadMusicPage().then((p) => p.open());
});

const reelsPlayer = createReelsPlayer({
  getPosts: () => {
    const byKey = new Map<string, Post>();
    for (const p of timelinePosts) if (p) byKey.set(`${p.author}:${p.id}`, p);
    for (const p of Object.values(freenet.peerCache || {})) if (p) byKey.set(`${p.author}:${p.id}`, p);
    return [...byKey.values()];
  },
  getMyPubkey: () => currentIdentity?.pubkey || "",
  getHiddenAuthors: () => getModerationPolicy().hiddenAuthors,
  getReportedTargets: () => getModerationPolicy().reportedTargets,
  getReportedMedia: () => getModerationPolicy().reportedMedia,
  getFollowing: () => new Set(followingKeys),
  getAuthorName: (pk) => getAuthorDisplayName(pk),
  getAuthorAvatar: (pk) => getAuthorAvatarUrl(pk),
  shouldMaskBadWords: () => safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0",
  mountVideo: (post, onProgress, onReady) => {
    const vref = videoRef(post.media_uri);
    if (vref) {
      const { video, cancel } = playVideo(post.media_uri!, (h) => freenet.getMedia(h), onProgress, onReady);
      return {
        video,
        cleanup: () => {
          cancel();
        },
      };
    }
    const bref = parseBlobVideoRef(post.caption);
    let cancelled = false;
    let blobUrl = "";
    if (bref) {
      void freenet.getMedia(bref.hash).then((bytes) => {
        if (cancelled) return;
        if (!bytes) {
          onProgress(0, 0, 1);
          return;
        }
        blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "video/mp4" }));
        const v = document.createElement("video");
        v.src = blobUrl;
        onReady(v);
      });
    } else {
      onProgress(0, 0, 1);
    }
    return {
      cleanup: () => {
        cancelled = true;
        if (blobUrl) URL.revokeObjectURL(blobUrl);
      },
    };
  },
  toggleLike: async (author, postId) => {
    if (!requireIdentity("like videos") || !currentIdentity) return;
    const me = currentIdentity.pubkey;
    const idx = timelinePosts.findIndex((p) => p.id === postId && p.author === author);
    const prevPost = idx !== -1 ? timelinePosts[idx] : undefined;
    if (idx !== -1 && prevPost) {
      const currentlyLiked = Boolean(prevPost.likes?.[me]?.liked);
      timelinePosts[idx] = {
        ...prevPost,
        likes: {
          ...prevPost.likes,
          [me]: { liked: !currentlyLiked, ts: Date.now(), sig: "" },
        },
      };
      renderTimeline();
    }
    try {
      await freenet.toggleLike(currentIdentity, author, postId);
    } catch (err) {
      if (idx !== -1 && prevPost) {
        timelinePosts[idx] = prevPost;
        scheduleRenderTimeline();
      }
      showToast("Could not update like on Freenet.", "error");
      throw err;
    }
  },
  openComments: (postId, author) => {
    exitReelsToMoments(false);
    mediaModal.style.display = "none";
    void showMyPost(postId, author);
  },
  openUserWall: (pk) => {
    exitReelsToMoments(false);
    mediaModal.style.display = "none";
    void openUserProfile(pk);
  },
  reportPost: async (author, postId) => {
    await reportContentTarget(author, postId);
  },
  hideAuthor: (author) => hideAuthorWithToast(author),
  showToast: (msg, isError) => showToast(msg, isError ? "error" : "info"),
  onExit: () => {
    exitReelsToMoments(true);
    if (history.state?.radica === "reels") {
      try {
        history.replaceState({ radica: "page" }, "");
      } catch {}
    }
  },
});

document.addEventListener("keydown", (e) => {
  if (mediaModal.style.display !== "none" && currentMomentsFilter === "reels") {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      reelsPlayer.step(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      reelsPlayer.step(-1);
    }
  }
});

document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>(".open-article-reader-btn");
  if (!btn) return;
  const postId = btn.dataset.articlePostId;
  const author = btn.dataset.articleAuthor;
  const hash = btn.dataset.articleHash;
  if (postId && author) {
    closeRailPages(articlesModal);
    void loadArticlesPage().then((p) => p.openReader({ postId, author, hash }));
  }
});

commRedditViewBtn?.addEventListener("click", () => {
  if (activeCommunity) openCommunitiesPage(activeCommunity);
  else openCommunitiesPage();
});

communitiesCloseBtn.addEventListener("click", () => {
  communitiesModal.style.display = "none";
});

commPageNewBtn.addEventListener("click", () => {
  createCommunityFromPage();
});

commPageSearch.addEventListener("input", () => {
  redditSearchQuery = commPageSearch.value;
  renderCommunitiesPage();
});

commPagePills.addEventListener("click", (e) => {
  const createBtn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-create-slug]");
  if (createBtn) {
    createCommunityFromPage(commPageSearch.value.trim() || createBtn.dataset.createSlug);
    return;
  }
  const pill = (e.target as HTMLElement).closest<HTMLButtonElement>(".comm-pill[data-comm-id]");
  if (!pill) return;
  const id = pill.dataset.commId || "";
  selectedRedditCommunity = id ? allCommunities.find((c) => c.id === id) ?? null : null;
  renderCommunitiesPage();
});

redditSubHero.addEventListener("click", async (e) => {
  const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.post-link");
  if (link) {
    openPostLink.call(link, e);
    return;
  }
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-rhero-action]");
  if (!btn) return;
  const action = btn.dataset.rheroAction;
  if (action === "new") {
    createCommunityFromPage();
    return;
  }
  const comm = selectedRedditCommunity;
  if (!comm) return;

  if (action === "join") {
    if (!requireIdentity("join communities") || !currentIdentity) return;
    await freenet.toggleJoinCommunity(currentIdentity, comm.id);
    allCommunities = await loadCommunities();
    selectedRedditCommunity = allCommunities.find((c) => c.id === comm.id) ?? null;
    if (activeCommunity?.id === comm.id) {
      activeCommunity = selectedRedditCommunity;
      selectCommunity(activeCommunity, true);
    }
    renderCommunities();
  } else if (action === "feed") {
    communitiesModal.style.display = "none";
    selectCommunity(comm);
  } else if (action === "edit") {
    openCreateCommunityDialog("", "", comm);
  } else if (action === "mod") {
    openModerationPanel(comm);
  } else if (action === "hide") {
    const reason = (await promptDialog(`Hide r/${comm.slug} (${comm.name}) for everyone who follows your moderation?\n\nReason (optional):`)) ?? null;
    if (reason === null) return;
    await hideCommunityForAll(comm.id, reason);
    if (selectedRedditCommunity?.id === comm.id) selectedRedditCommunity = null;
    renderCommunities();
    renderTimeline();
  }
});

redditFlairTabs.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".reddit-flair-tab");
  if (!btn) return;
  const flair = btn.dataset.rflair as PostCategory | undefined;
  if (flair) setRedditComposeFlair(flair);
});

redditPostImgBtn.addEventListener("click", () => redditPostFile.click());
redditPostRemoveImg.addEventListener("click", () => clearRedditStagedImage());

redditPostFile.addEventListener("change", async () => {
  const file = redditPostFile.files?.[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    showToast("Select an image file.", "warning");
    redditPostFile.value = "";
    return;
  }
  redditStagedFile = file;
  if (redditStagedBlobUrl) URL.revokeObjectURL(redditStagedBlobUrl);
  redditStagedBlobUrl = URL.createObjectURL(file);
  redditPostPreviewImg.src = redditStagedBlobUrl;
  redditPostPreview.style.display = "inline-block";
  redditStagedNsfw = false;
  redditStagedNsfwScore = 0;

  if (redditComposeFlair === "thought") setRedditComposeFlair("moment");

  try {
    const res = await analyzeImageFile(file);
    if (!redditStagedFile) return;
    if (res.score >= NSFW_BLOCK) {
      redditStagedNsfw = true;
      showToast("Image blocked: explicit or adult content detected.", "error");
    } else {
      redditStagedNsfwScore = res.score;
    }
  } catch (err) {
    console.warn("reddit image scan failed:", err);
  }
});

redditPublishBtn.addEventListener("click", async () => {
  if (!requireIdentity("publish a thread") || !currentIdentity) return;
  const commId = redditPostCommSelect.value;
  if (!commId) {
    showToast("Create or choose a community first.", "warning");
    return;
  }

  const title = redditPostTitle.value.trim();
  const body = redditPostBody.value.trim();
  const rawCaption = formatThreadComposeCaption(title, body);
  if (!rawCaption && !redditStagedFile) {
    showToast("Write a thread title or attach an image.", "warning");
    return;
  }
  if (redditStagedNsfw || redditStagedNsfwScore >= NSFW_BLOCK) {
    showToast("Publishing prohibited: image flagged for adult content.", "error");
    return;
  }
  if (rawCaption && !(await okToPublish(rawCaption))) return;

  const isTrustedAuthor = amVouched();
  const requiredCooldownMs = isTrustedAuthor ? POST_COOLDOWN_MS : 15000;
  const now = Date.now();
  if (lastPostTime > 0 && now - lastPostTime < requiredCooldownMs) {
    const waitSec = Math.ceil((requiredCooldownMs - (now - lastPostTime)) / 1000);
    showToast(`Please wait ${waitSec}s before posting again.`, "warning");
    return;
  }
  recentPostTimestamps = recentPostTimestamps.filter((t) => now - t < 60000);
  if (recentPostTimestamps.length >= MAX_POSTS_PER_MINUTE) {
    showToast("Rate limit: maximum 10 posts per minute.", "warning");
    return;
  }
  const normalizedCaption = rawCaption.toLowerCase().replace(/\s+/g, " ");
  if (normalizedCaption && recentPostContents.includes(normalizedCaption)) {
    showToast("Duplicate post detected.", "warning");
    return;
  }

  const idleLabel = redditPublishBtn.textContent || "Post Thread";
  redditPublishBtn.disabled = true;
  redditPublishBtn.textContent = "Posting…";

  try {
    let mediaUri: string | undefined;
    if (redditStagedFile) {
      redditPublishBtn.textContent = "Uploading image…";
      const compressed = await compressPostImageFile(redditStagedFile);
      const bytes = dataUrlBytes(compressed) ?? new Uint8Array(await redditStagedFile.arrayBuffer());
      recentPostContents.push(normalizedCaption);
      if (recentPostContents.length > 5) recentPostContents.shift();
    }

    redditPostTitle.value = "";
    redditPostBody.value = "";
    redditEventLocation.value = "";
    redditEventDate.value = "";
    clearRedditStagedImage();
    setRedditComposeFlair("thought");

    const targetComm = allCommunities.find((c) => c.id === commId);
    if (targetComm) selectedRedditCommunity = targetComm;
    renderCommunitiesPage();
    renderTimeline();
    showToast("Thread published!", "info");
  } catch (err) {
    console.error("Failed to publish community thread:", err);
    showToast("Could not publish thread. Please retry.", "error");
  } finally {
    redditPublishBtn.disabled = false;
    redditPublishBtn.textContent = idleLabel;
  }
});

redditToolbar.addEventListener("click", (e) => {
  const sortBtn = (e.target as HTMLElement).closest<HTMLButtonElement>(".reddit-sort-btn");
  if (sortBtn?.dataset.rsort) {
    redditSort = sortBtn.dataset.rsort as RedditSort;
    renderCommunitiesPage();
    return;
  }
  const filterBtn = (e.target as HTMLElement).closest<HTMLButtonElement>(".reddit-filter-btn");
  if (filterBtn?.dataset.rfilter) {
    redditFlairFilter = filterBtn.dataset.rfilter as RedditFlairFilter;
    renderCommunitiesPage();
    return;
  }
  const viewBtn = (e.target as HTMLElement).closest<HTMLButtonElement>(".reddit-view-btn");
  if (viewBtn?.dataset.rview) {
    redditViewMode = viewBtn.dataset.rview as RedditViewMode;
    renderCommunitiesPage();
  }
});

redditThreadsContainer.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement;

  const commChip = target.closest<HTMLButtonElement>("[data-select-comm]");
  if (commChip?.dataset.selectComm) {
    const comm = allCommunities.find((c) => c.id === commChip.dataset.selectComm) ?? null;
    if (comm) {
      selectedRedditCommunity = comm;
      renderCommunitiesPage();
    }
    return;
  }

  const authorEl = target.closest<HTMLElement>(".author-clickable");
  if (authorEl?.dataset.author) {
    openUserProfile(authorEl.dataset.author);
    return;
  }

  const nsfwBtn = target.closest<HTMLElement>(".btn-reveal-nsfw, .nsfw-overlay");
  if (nsfwBtn) {
    e.stopPropagation();
    nsfwBtn.closest(".gram-media")?.classList.toggle("revealed");
    return;
  }

  const videoBtn = target.closest<HTMLButtonElement>(".video-load");
  if (videoBtn?.dataset.video) {
    playVideoFullscreen(videoBtn.dataset.video);
    return;
  }

  const cLikeBtn = target.closest<HTMLButtonElement>(".comment-like-btn");
  if (cLikeBtn) {
    await toggleCommentLikeFromButton(cLikeBtn);
    if (isOpen(communitiesModal)) renderCommunitiesPage();
    return;
  }

  const cDelBtn = target.closest<HTMLButtonElement>(".comment-del-btn");
  if (cDelBtn) {
    await deleteCommentFromCard(cDelBtn);
    if (isOpen(communitiesModal)) renderCommunitiesPage();
    return;
  }

  const actionBtn = target.closest<HTMLElement>("[data-raction]");
  if (!actionBtn) return;
  const raction = actionBtn.dataset.raction;
  const postId = actionBtn.dataset.postId;
  const author = actionBtn.dataset.author;

  if (raction === "open-single" && postId && author) {
    void openSinglePostModal(postId, author);
  } else if (raction === "toggle-comments" && postId) {
    if (expandedRedditComments.has(postId)) expandedRedditComments.delete(postId);
    else expandedRedditComments.add(postId);
    renderCommunitiesPage();
  } else if (raction === "upvote" && postId && author) {
    await toggleLikeFromCard(actionBtn);
  } else if (raction === "downvote" && postId && author) {
    await toggleDislikeFromCard(actionBtn);
  } else if (raction === "share" && postId && author) {
    await openSharePostModal(postId, author);
  } else if (raction === "repost" && postId && author) {
    if (!requireIdentity("repost")) return;
    stageRepost({ id: postId, author });
    communitiesModal.style.display = "none";
  } else if (raction === "save" && postId) {
    if (!requireIdentity("save posts") || !currentIdentity) return;
    const post = timelinePosts.find((p) => p.id === postId);
    if (!post) return;
    showToast(toggleSaved(currentIdentity.pubkey, post) ? "Saved: find it under Saved." : "Removed from Saved.", "info");
    renderCommunitiesPage();
  } else if (raction === "delete" && postId) {
    await deletePostFromCard(actionBtn);
  } else if (raction === "mod-delete" && postId) {
    await modDeleteFromCard(actionBtn);
  }
});

redditThreadsContainer.addEventListener("submit", async (e) => {
  const form = (e.target as HTMLElement).closest<HTMLFormElement>(".reddit-comment-form");
  if (!form) return;
  e.preventDefault();
  await submitCommentFromCard(form);
});

redditThreadsContainer.addEventListener("keydown", (e) => {
  const input = e.target as HTMLTextAreaElement;
  if (!input.classList.contains("comment-input")) return;
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    input.closest("form")?.requestSubmit();
  }
});

redditSidebarContent.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement;

  const link = target.closest<HTMLAnchorElement>("a.post-link");
  if (link) {
    openPostLink.call(link, e);
    return;
  }

  const authorEl = target.closest<HTMLElement>(".author-clickable");
  if (authorEl?.dataset.author) {
    openUserProfile(authorEl.dataset.author);
    return;
  }

  if (target.closest("[data-rside-new]")) {
    createCommunityFromPage();
    return;
  }

  const selectBtn = target.closest<HTMLElement>("[data-rside-select]");
  if (selectBtn?.dataset.rsideSelect) {
    const comm = allCommunities.find((c) => c.id === selectBtn.dataset.rsideSelect) ?? null;
    selectedRedditCommunity = comm;
    renderCommunitiesPage();
    return;
  }

  const joinBtn = target.closest<HTMLElement>("[data-rside-join]");
  if (joinBtn?.dataset.rsideJoin) {
    if (!requireIdentity("join communities") || !currentIdentity) return;
    const commId = joinBtn.dataset.rsideJoin;
    await freenet.toggleJoinCommunity(currentIdentity, commId);
    allCommunities = await loadCommunities();
    if (selectedRedditCommunity?.id === commId) {
      selectedRedditCommunity = allCommunities.find((c) => c.id === commId) ?? null;
    }
    if (activeCommunity?.id === commId) {
      activeCommunity = allCommunities.find((c) => c.id === commId) ?? null;
      selectCommunity(activeCommunity, true);
    }
    renderCommunities();
    return;
  }

  const editBtn = target.closest<HTMLElement>("[data-rside-edit]");
  if (editBtn?.dataset.rsideEdit) {
    const comm = allCommunities.find((c) => c.id === editBtn.dataset.rsideEdit);
    if (comm) openCreateCommunityDialog("", "", comm);
    return;
  }

  const modBtn = target.closest<HTMLElement>("[data-rside-mod]");
  if (modBtn?.dataset.rsideMod) {
    const comm = allCommunities.find((c) => c.id === modBtn.dataset.rsideMod);
    if (comm) openModerationPanel(comm);
  }
});

// The rail opens pages of the main column. The profile page opens from my picture, the logo (or the back button) returns to the feed.
const feedView = document.getElementById("feed-view") as HTMLElement;
const profilePage = document.getElementById("profile-page") as HTMLElement;
const ppBio = document.getElementById("pp-bio") as HTMLElement | null;
wireBioLinks(ppBio);
const headAvatar = document.getElementById("head-avatar") as HTMLImageElement;
// the pictures in the feed header and the post box follow the one in the sidebar (set from several places)
const syncHeadAvatar = () => (headAvatar.src = composerAvatar.src = sidebarAvatar.src);
new MutationObserver(syncHeadAvatar).observe(sidebarAvatar, { attributes: true, attributeFilter: ["src"] });
syncHeadAvatar();
function showProfilePage(show: boolean) {
  closeRailPages(); // the feed and the profile page replace the chat and the other rail pages
  feedView.hidden = show;
  profilePage.hidden = !show;
  if (show) {
    (document.getElementById("pp-avatar") as HTMLImageElement).src = sidebarAvatar.src;
    document.getElementById("pp-name")!.textContent = sidebarName.textContent;
    document.getElementById("pp-meta")!.textContent = sidebarHandle?.textContent ?? "";
    renderMyPohBadges();
    setProfileBio(ppBio, currentProfile?.bio, "No bio yet.");
    renderMyProfilePageWallets();
    renderRoots();
    if (currentIdentity) {
      void showLinfa(document.getElementById("pp-linfa"), currentIdentity.pubkey);
      void freenet.refreshLog(`wallets/${currentIdentity.pubkey}`, false, true).then(() => renderMyProfilePageWallets());
    }
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}
async function showFeed() {
  const wasPageOpen = document.body.classList.contains("page-open");
  feedScrollY = 0; // returning home via the Radica logo must not restore an older feed scroll offset
  stopActiveVideos({ keepHost: document.getElementById("feed-view") });
  document.body.classList.remove("panel-open");
  showProfilePage(false);
  // Close open modals / overlays if any
  document.querySelectorAll<HTMLElement>(".chat-page, .rail-page, .modal-overlay").forEach((m) => {
    if (m.id !== "boot-screen" && m.style.display !== "none") {
      m.style.display = "none";
    }
  });
  // Clear any active community filter
  selectCommunity(null);
  // Clear any active hashtag filter
  setTagFilter(null);
  // Clear any active search query
  if (feedSearchInput) {
    feedSearchInput.value = "";
    searchQuery = "";
  }
  // Reset category to "all" and update active tab
  currentCategory = "all";
  document.querySelectorAll(".cat-btn").forEach((b) => {
    const btn = b as HTMLElement;
    btn.classList.toggle("active", btn.dataset.cat === "all");
  });
  // Switch scope to full global explore timeline (my circle in circle-only mode)
  currentFeedScope = freenet.circleOnly ? "following" : "explore";
  updateScopeBtnActive(freenet.circleOnly ? scopeFollowingBtn : scopeExploreBtn);
  window.scrollTo({ top: 0, behavior: wasPageOpen ? "auto" : "smooth" });
  await reloadPosts();
}
document.getElementById("rail-home-btn")!.addEventListener("click", () => void showFeed());
// phones: the right panel in place of the feed; picking a community or a person in it goes back to the feed
const showPanel = (open: boolean) => {
  if (open) feedScrollY = window.scrollY;
  document.body.classList.toggle("panel-open", open);
  window.scrollTo({ top: open ? 0 : feedScrollY });
};
document.getElementById("head-panel-btn")!.addEventListener("click", () => showPanel(true));
document.getElementById("panel-back-btn")!.addEventListener("click", () => showPanel(false));
document.getElementById("pp-back-btn")!.addEventListener("click", () => showProfilePage(false));
document.getElementById("head-profile-btn")!.addEventListener("click", () => {
  if (!requireIdentity("view your profile")) return;
  showProfilePage(true);
});
const openMyPublicProfile = () => {
  if (currentIdentity?.pubkey) void openUserProfile(currentIdentity.pubkey);
};
document.getElementById("pp-avatar")?.addEventListener("click", openMyPublicProfile);
document.getElementById("pp-name")?.addEventListener("click", openMyPublicProfile);
document.getElementById("pp-view-public-btn")?.addEventListener("click", openMyPublicProfile);
document.getElementById("pp-share-wall-btn")?.addEventListener("click", () => {
  if (currentIdentity?.pubkey) void copyUserWallLink(currentIdentity.pubkey);
});
document.getElementById("pp-edit-btn")!.addEventListener("click", () => document.getElementById("edit-profile-btn")?.click());
document.getElementById("pp-backup-btn")!.addEventListener("click", () => document.getElementById("open-identity-btn")?.click());
// anything picked in the right panel (a community, my posts) shows up in the feed; my picture, name and handle open the profile
document.querySelector(".sidebar")?.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("#sidebar-avatar, #sidebar-name, #sidebar-handle")) return;
  if (feedView.hidden) showProfilePage(false);
}, true);

// Feed order buttons: Recent / Top
document.querySelectorAll<HTMLButtonElement>(".sort-btn").forEach((btn) =>
  btn.addEventListener("click", () => {
    currentFeedSort = btn.dataset.sort as FeedSort;
    document.querySelectorAll(".sort-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderTimeline();
  }),
);

scopeExploreBtn.addEventListener("click", async () => {
  currentFeedScope = "explore";
  updateScopeBtnActive(scopeExploreBtn);
  await reloadPosts();
});

scopeFollowingBtn.addEventListener("click", async () => {
  if (!requireIdentity("view your following feed")) return;
  currentFeedScope = "following";
  updateScopeBtnActive(scopeFollowingBtn);
  await reloadPosts();
});

function switchToMyPostsScope() {
  if (!feedAuthor && !requireIdentity("view your posts")) return;
  currentFeedScope = "myposts";
  updateScopeBtnActive(scopeMyPostsBtn);
  activeCommunity = null;
  if (communityHeaderBanner) communityHeaderBanner.style.display = "none";
  activeTagFilter = null;
  if (activeFilterBanner) activeFilterBanner.style.display = "none";
  reloadPosts();
}

scopeMyPostsBtn.addEventListener("click", switchToMyPostsScope);

scopeSavedBtn.addEventListener("click", async () => {
  if (!requireIdentity("view saved posts")) return;
  currentFeedScope = "saved";
  updateScopeBtnActive(scopeSavedBtn);
  await reloadPosts();
});

// Clicking a stat or the badge filters to My Posts; my picture, name and handle (sidebar) open the profile page
myPubkeyBadge.addEventListener("click", switchToMyPostsScope);
for (const el of [sidebarAvatar, sidebarName, sidebarHandle]) el?.addEventListener("click", () => showProfilePage(!feedView.hidden)); // again: back to the feed
if (sidebarStatMyPosts) sidebarStatMyPosts.addEventListener("click", switchToMyPostsScope);

// ---- Theme Management (Dark / Light Mode) ----

const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;

function initTheme() {
  const saved = safeStorage.getItem("radica_theme") || safeStorage.getItem("spruce_theme");
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(saved || (prefersDark ? "dark" : "light"));
  // the sandboxed page storage does not outlive a session: the choice is kept on the node too
  if (!saved)
    void import("./delegate.ts")
      .then((m) => m.nodeGet("theme"))
      .then((t) => (t === "dark" || t === "light") && applyTheme(t), () => {});
}

function applyTheme(theme: string) {
  document.documentElement.setAttribute("data-theme", theme);
  if (themeIcon) {
    themeIcon.innerHTML = theme === "dark"
      ? renderIcon("sun", { className: "icon-md" })
      : renderIcon("moon", { className: "icon-md" });
  }
  if (themeToggleBtn) {
    themeToggleBtn.title = theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode";
  }
  const mobileThemeIcon = document.getElementById("mobile-theme-icon");
  if (mobileThemeIcon) {
    mobileThemeIcon.innerHTML = theme === "dark"
      ? renderIcon("sun", { className: "icon-md" })
      : renderIcon("moon", { className: "icon-md" });
  }
  const mobileThemeLabel = document.getElementById("mobile-theme-label");
  if (mobileThemeLabel) {
    mobileThemeLabel.textContent = theme === "dark" ? "Light mode" : "Dark mode";
  }
  if (themeSelect) {
    themeSelect.value = theme === "dark" ? "dark" : "light";
  }
}

function setThemeChoice(next: "light" | "dark") {
  applyTheme(next);
  safeStorage.setItem("radica_theme", next); // only a choice is kept: the system default is not
  void import("./delegate.ts").then((m) => m.nodePut("theme", next), () => {});
}

if (themeToggleBtn) {
  themeToggleBtn.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "light";
    setThemeChoice(current === "dark" ? "light" : "dark");
  });
}

document.getElementById("mobile-theme-btn")?.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  setThemeChoice(current === "dark" ? "light" : "dark");
});

if (themeSelect) {
  themeSelect.addEventListener("change", () => {
    setThemeChoice(themeSelect.value === "dark" ? "dark" : "light");
  });
}

// ---- Colour theme (Identity page): the accent, on top of light / dark ----

const accentSelect = document.getElementById("accent-select") as HTMLSelectElement | null;
function applyAccent(accent: string) {
  if (!accentSelect || !Array.from(accentSelect.options).some((o) => o.value === accent)) accent = ""; // a stored value this version does not know
  if (accent) document.documentElement.setAttribute("data-accent", accent);
  else document.documentElement.removeAttribute("data-accent");
  if (accentSelect) accentSelect.value = accent;
}
if (accentSelect) {
  const savedAccent = safeStorage.getItem("radica_accent");
  applyAccent(savedAccent || "");
  accentSelect.addEventListener("change", () => {
    applyAccent(accentSelect.value);
    safeStorage.setItem("radica_accent", accentSelect.value);
    void import("./delegate.ts").then((m) => m.nodePut("accent", accentSelect.value), () => {});
  });
  // like the theme, the choice is kept on the node too
  if (savedAccent === null)
    void import("./delegate.ts")
      .then((m) => m.nodeGet("accent"))
      .then((a) => a && applyAccent(a), () => {});
}

// ---- Translation language (Identity page) ----

const langSelect = document.getElementById("translate-lang-select") as HTMLSelectElement | null;
function setReaderLang(lang: string) {
  safeStorage.setItem(READER_LANG_KEY, lang);
  if (langSelect) langSelect.value = readerLang();
  cardCache.clear(); // Translate buttons depend on it
  renderTimeline();
}
if (langSelect) {
  langSelect.innerHTML = availableLangs().map((l) => `<option value="${l}">${escapeHtml(LANGS[l])}</option>`).join("");
  langSelect.value = readerLang();
  langSelect.addEventListener("change", () => {
    setReaderLang(langSelect.value);
    void import("./delegate.ts").then((m) => m.nodePut("lang", langSelect.value), () => {});
  });
  // like the theme, the choice is kept on the node too: the sandboxed page storage does not outlive a session
  if (!safeStorage.getItem(READER_LANG_KEY))
    void import("./delegate.ts")
      .then((m) => m.nodeGet("lang"))
      .then((l) => l && LANGS[l] && setReaderLang(l), () => {});
}

// ---- Offensive words (Identity page): masked when reading, the reader's choice ----

const MASK_BAD_WORDS_KEY = "radica_mask_bad_words";
const maskToggle = document.getElementById("mask-bad-words-toggle") as HTMLInputElement | null;
function applyMaskBadWords(on: boolean) {
  safeStorage.setItem(MASK_BAD_WORDS_KEY, on ? "1" : "0");
  setMaskBadWords(on);
  if (maskToggle) maskToggle.checked = on;
  cardCache.clear();
  renderTimeline();
  void rerenderChat();
}
setMaskBadWords(safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0");
if (maskToggle) {
  maskToggle.checked = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
  maskToggle.addEventListener("change", () => {
    applyMaskBadWords(maskToggle.checked);
    void import("./delegate.ts").then((m) => m.nodePut("mask-bad-words", maskToggle.checked ? "1" : "0"), () => {});
  });
  // kept on the node too: the sandboxed page storage does not outlive a session
  if (safeStorage.getItem(MASK_BAD_WORDS_KEY) === null)
    void import("./delegate.ts")
      .then((m) => m.nodeGet("mask-bad-words"))
      .then((v) => v === "0" && applyMaskBadWords(false), () => {});
}

// ---- My circle only (Settings): fetch only the feeds of the people I follow, for a lighter node ----

const circleToggle = document.getElementById("circle-only-toggle") as HTMLInputElement | null;
function applyCircleOnly(on: boolean, reload = true) {
  safeStorage.setItem(CIRCLE_ONLY_KEY, on ? "1" : "0");
  freenet.circleOnly = on;
  if (circleToggle) circleToggle.checked = on;
  scopeExploreBtn.title = on ? "My circle only is on (Settings): Explore shows the people you follow" : "";
  if (on && (currentFeedScope === "explore" || currentFeedScope === "media")) {
    currentFeedScope = "following";
    updateScopeBtnActive(scopeFollowingBtn);
  }
  if (reload) void reloadPosts();
}
if (safeStorage.getItem(CIRCLE_ONLY_KEY) === "1") applyCircleOnly(true, false); // before init loads the first timeline
if (circleToggle) {
  circleToggle.addEventListener("change", () => {
    applyCircleOnly(circleToggle.checked);
    void import("./delegate.ts").then((m) => m.nodePut("circle-only", circleToggle.checked ? "1" : "0"), () => {});
  });
  // kept on the node too: the sandboxed page storage does not outlive a session
  if (safeStorage.getItem(CIRCLE_ONLY_KEY) === null)
    void import("./delegate.ts")
      .then((m) => m.nodeGet("circle-only"))
      .then((v) => v === "1" && applyCircleOnly(true), () => {});
}

// ---- Text size (Settings): the whole interface scaled, for readers who find it small ----

const TEXT_SIZE_KEY = "radica_text_size";
const TEXT_SIZES = ["90", "100", "115", "130"];
const textSizeSelect = document.getElementById("text-size-select") as HTMLSelectElement | null;
function applyTextSize(v: string | null) {
  const pct = v && TEXT_SIZES.includes(v) ? v : "100";
  // zoom, not font-size: most of style.css is in px, so only zoom scales text, buttons and spacing together
  document.documentElement.style.zoom = pct === "100" ? "" : `${pct}%`;
  currentUiZoom = Number(pct) / 100 || 1;
  // zoom scales vh/vw and px lengths too: CSS divides viewport units by this, so full-height pages still fit the screen
  document.documentElement.style.setProperty("--ui-zoom", String(currentUiZoom));
  if (textSizeSelect) textSizeSelect.value = pct;
  if (lastVvh !== null || lastVvt !== null) {
    lastVvh = null;
    lastVvt = null;
    scheduleSyncMobileViewport();
  }
}
applyTextSize(safeStorage.getItem(TEXT_SIZE_KEY));
// after a node restart the page storage is empty: sign-in brings the durable key back from the node, apply it then
void durable.ready.then(() => applyTextSize(safeStorage.getItem(TEXT_SIZE_KEY)));
textSizeSelect?.addEventListener("change", () => {
  safeStorage.setItem(TEXT_SIZE_KEY, textSizeSelect.value);
  applyTextSize(textSizeSelect.value);
});

// ---- Interface Width (Standard vs Full Width) ----

const FULLWIDTH_KEY = "radica_fullwidth";
const layoutWidthSelect = document.getElementById("layout-width-select") as HTMLSelectElement | null;

function applyFullWidth(on: boolean) {
  if (on) {
    document.documentElement.setAttribute("data-fullwidth", "true");
  } else {
    document.documentElement.removeAttribute("data-fullwidth");
  }
  if (widthIcon) {
    widthIcon.innerHTML = on
      ? `<svg viewBox="0 0 24 24" class="svg-icon icon-md" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 8 8 12 4 16"/><polyline points="20 8 16 12 20 16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`
      : `<svg viewBox="0 0 24 24" class="svg-icon icon-md" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 8 22 12 18 16"/><polyline points="6 8 2 12 6 16"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`;
  }
  if (widthToggleBtn) {
    widthToggleBtn.title = on ? "Switch to Standard Width" : "Switch to Full Width Layout";
    widthToggleBtn.setAttribute("aria-pressed", String(on));
  }
  if (layoutWidthSelect) {
    layoutWidthSelect.value = on ? "full" : "standard";
  }
  const rmFwBtn = document.getElementById("rm-btn-fullwidth");
  if (rmFwBtn) {
    rmFwBtn.setAttribute("aria-pressed", String(on));
    const label = rmFwBtn.querySelector("span");
    if (label) label.textContent = on ? "Standard width" : "Full width";
  }
}

function setFullWidth(on: boolean) {
  applyFullWidth(on);
  safeStorage.setItem(FULLWIDTH_KEY, on ? "1" : "0");
  void import("./delegate.ts").then((m) => m.nodePut("fullwidth", on ? "1" : "0"), () => {});
}

function initFullWidth() {
  const saved = safeStorage.getItem(FULLWIDTH_KEY);
  if (saved !== null) {
    applyFullWidth(saved === "1");
  } else {
    void import("./delegate.ts")
      .then((m) => m.nodeGet("fullwidth"))
      .then((v) => {
        if (v === "1" || v === "0") applyFullWidth(v === "1");
      }, () => {});
  }
}
initFullWidth();

if (widthToggleBtn) {
  widthToggleBtn.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-fullwidth") === "true";
    setFullWidth(!current);
  });
}

  if (layoutWidthSelect) {
  layoutWidthSelect.addEventListener("change", () => {
    setFullWidth(layoutWidthSelect.value === "full");
  });
}

function reapplyDurablePreferences() {
  const savedTheme = safeStorage.getItem("radica_theme") || safeStorage.getItem("spruce_theme");
  if (savedTheme === "dark" || savedTheme === "light") applyTheme(savedTheme);
  const savedAccent = safeStorage.getItem("radica_accent");
  if (savedAccent !== null) applyAccent(savedAccent);
  const savedWidth = safeStorage.getItem(FULLWIDTH_KEY);
  if (savedWidth === "1" || savedWidth === "0") applyFullWidth(savedWidth === "1");
  const savedLang = safeStorage.getItem(READER_LANG_KEY);
  if (savedLang && LANGS[savedLang] && langSelect) langSelect.value = readerLang();
}

// ---- Identity & Key Management Modal ----

/** The Devices section of Identity & keys: my announced device keys, and a Revoke button on each but this device's own. */
async function renderDevices(): Promise<void> {
  const box = document.getElementById("identity-devices-list");
  if (!box) return;
  const me = currentIdentity?.pubkey;
  const list = me ? await freenet.ownDevices().catch(() => []) : [];
  if (currentIdentity?.pubkey !== me) return; // signed out or switched while the log loaded
  box.innerHTML = list.length
    ? ""
    : `<span style="color: var(--text-muted);">No device has announced a key yet.</span>`;
  for (const d of list) {
    const row = document.createElement("div");
    row.style.cssText = "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;";
    row.innerHTML = `<code>${d.key.slice(0, 12)}…</code><span style="color: var(--text-muted);">last heard ${new Date(d.seen).toISOString().slice(0, 10)}</span>${d.current ? `<span class="identity-badge local">This device</span>` : ""}`;
    if (!d.current) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary btn-sm";
      btn.style.cssText = "color: var(--danger); margin-left: auto;";
      btn.textContent = "Revoke";
      btn.onclick = async () => {
        if (!(await confirmDialog(`Revoke ${d.key.slice(0, 12)}…? It stops receiving new messages, for good: it keeps what it already has and can only come back with a new key.`, { danger: true }))) return;
        btn.disabled = true;
        try {
          await freenet.revokeDevice(d.key);
          showToast("Device revoked", "info");
        } catch (e) {
          showToast((e as Error).message || "Could not revoke", "error");
        }
        void renderDevices();
      };
      row.appendChild(btn);
    }
    box.appendChild(row);
  }
}

function renderIdentityModal() {
  const canBrowseGuest = !currentIdentity && !isMessengerMode();
  identityCloseBtn.style.display = currentIdentity || canBrowseGuest ? "" : "none"; // nothing to go back to before signing in in Messenger
  if (idBrowseReadonlyBtn) idBrowseReadonlyBtn.hidden = !canBrowseGuest;
  if (!currentIdentity) {
    identityPersonaName.textContent = "Not signed in";
    identityPubkeyVal.textContent = "Choose how to sign in below.";
    identityTypeBadge.className = "identity-badge";
    identityTypeBadge.textContent = "● No identity";
    identityBackupActions.style.display = "none";
    identityVisoActions.style.display = "none";
  } else if (currentIdentity.type === "viso") {
    identityPersonaName.textContent = currentIdentity.personaName || personaName(currentIdentity.pubkey);
    identityPubkeyVal.textContent = currentIdentity.pubkey;
    identityTypeBadge.className = "identity-badge viso";
    identityTypeBadge.textContent = "● Viso Persona";
    identityBackupActions.style.display = "none";
    identityVisoActions.style.display = "flex";
  } else {
    identityPersonaName.textContent = currentIdentity.personaName || personaName(currentIdentity.pubkey);
    identityPubkeyVal.textContent = currentIdentity.pubkey;
    identityTypeBadge.className = "identity-badge local";
    identityTypeBadge.textContent = "● Local Keypair";
    identityBackupActions.style.display = "flex";
    identityVisoActions.style.display = "none";
    idSecretKeyDisplay.style.display = "none";
    idSecretKeyDisplay.textContent = localIdentityKey() || "";
    idShowKeyBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("eye", { className: "icon-sm" })} <span>Show Secret Key</span></span>`;
  }

  visoUrlInput.value = safeStorage.getItem("radica_viso_url") || safeStorage.getItem("spruce_viso_url") || officialViso();
  visoStatusMsg.textContent = "";
  localCreateMsg.textContent = "";
  localImportMsg.textContent = "";

  void renderDevices();

  // Update Radica @handle section
  const idHandleVal = document.getElementById("identity-handle-val");
  const idCopyHandleBtn = document.getElementById("identity-copy-handle-btn") as HTMLButtonElement | null;
  const idHandleInput = document.getElementById("identity-handle-input") as HTMLInputElement | null;
  const idHandleStatus = document.getElementById("identity-handle-status");
  if (idHandleVal) {
    if (!currentIdentity) {
      idHandleVal.textContent = "None (sign in first)";
      if (idCopyHandleBtn) idCopyHandleBtn.style.display = "none";
    } else {
      const activeH = freenet.handleOf(currentIdentity.pubkey);
      if (activeH) {
        idHandleVal.textContent = `@${activeH}`;
        if (idCopyHandleBtn) {
          idCopyHandleBtn.style.display = "inline-flex";
          idCopyHandleBtn.onclick = () => {
            void navigator.clipboard.writeText(`@${activeH}`);
            showToast(`Copied @${activeH} to clipboard`, "info");
          };
        }
        if (idHandleInput && !idHandleInput.value) idHandleInput.value = activeH;
        if (idHandleStatus) idHandleStatus.textContent = `Active handle @${activeH} registered on Freenet. Leave empty and click Register to release.`;
      } else {
        idHandleVal.textContent = "No @handle registered";
        if (idCopyHandleBtn) idCopyHandleBtn.style.display = "none";
        if (idHandleStatus) idHandleStatus.textContent = "3-30 chars: lowercase letters, numbers, hyphens and underscores. First-come, first-served on Freenet.";
      }
    }
  }

  // Update Freenet Mail section
  if (identityFmailSection) {
    if (!isMessengerMode() && currentIdentity && currentIdentity.secretKey && currentIdentity.secretKey.length >= 32) {
      try {
        const alias = resolveMailAlias(currentIdentity.pubkey, currentIdentity.personaName, currentProfile?.display_name);
        currentFmailIdentity = deriveMailIdentity(alias, currentIdentity.secretKey);
        identityFmailSection.style.display = "block";
        if (fmailAliasInput) {
          fmailAliasInput.value = currentFmailIdentity.alias;
        }
        if (fmailInboxVal) {
          fmailInboxVal.textContent = currentFmailIdentity.inboxAddress;
        }
        if (fmailContactCardVal) {
          fmailContactCardVal.textContent = currentFmailIdentity.contactCard;
        }
        if (fmailKeyWordsBadge) {
          fmailKeyWordsBadge.textContent = `key: ${currentFmailIdentity.fingerprintShort}`;
        }
        if (fmailAddressVal) {
          fmailAddressVal.textContent = `${currentFmailIdentity.alias}@${currentFmailIdentity.inboxAddress}`;
        }
        if (fmailOpenAppLink) {
          fmailOpenAppLink.href = `${nodeOrigin()}/v1/contract/web/${FREENET_MAIL_CONTAINER_KEY}/#/`;
        }
        if (fmailStatusMsg) {
          fmailStatusMsg.textContent = "";
        }
      } catch (err) {
        console.warn("[Freenet Mail] identity derivation error:", err);
        identityFmailSection.style.display = "none";
      }
    } else {
      identityFmailSection.style.display = "none";
    }
  }

  if (!isMessengerMode()) {
    renderSupporterStatus();
    updateMailBadges();
  }
}

function openIdentityModal() {
  renderIdentityModal();
  identityModal.style.display = "flex";
  identityModal.scrollTop = 0;
  const card = identityModal.querySelector<HTMLElement>(".identity-modal-card");
  if (card) card.scrollTop = 0;
}

function openSettingsModal() {
  if (settingsSoundToggle) {
    settingsSoundToggle.checked = isSoundEnabled();
  }
  settingsModal.style.display = "flex";
  settingsModal.scrollTop = 0;
  const card = settingsModal.querySelector<HTMLElement>(".identity-modal-card");
  if (card) card.scrollTop = 0;
}

if (openIdentityBtn) {
  openIdentityBtn.addEventListener("click", openIdentityModal);
}

identityCloseBtn.addEventListener("click", () => {
  identityModal.style.display = "none";
});

guestSigninBtn?.addEventListener("click", openIdentityModal);
idBrowseReadonlyBtn?.addEventListener("click", () => {
  identityModal.style.display = "none";
});

if (settingsOpenBtn) {
  settingsOpenBtn.addEventListener("click", openSettingsModal);
}

if (settingsCloseBtn) {
  settingsCloseBtn.addEventListener("click", () => {
    settingsModal.style.display = "none";
  });
}

if (idOpenSettingsBtn) {
  idOpenSettingsBtn.addEventListener("click", () => {
    identityModal.style.display = "none";
    openSettingsModal();
  });
}

if (settingsToIdentityBtn) {
  settingsToIdentityBtn.addEventListener("click", () => {
    settingsModal.style.display = "none";
    openIdentityModal();
  });
}

for (const [btnId, targetRailBtnId] of [
  ["settings-to-blocklists-btn", "blocklists-open-btn"],
  ["settings-to-updates-btn", "updates-open-btn"],
  ["settings-to-guide-btn", "guide-open-btn"],
] as const) {
  document.getElementById(btnId)?.addEventListener("click", () => {
    settingsModal.style.display = "none";
    document.getElementById(targetRailBtnId)?.click();
  });
}

if (settingsSoundToggle) {
  settingsSoundToggle.checked = isSoundEnabled();
  settingsSoundToggle.addEventListener("change", () => {
    if (settingsSoundToggle.checked !== isSoundEnabled()) {
      toggleSoundEnabled();
      updateNotifsSoundBtn();
    }
  });
}

if (settingsShortcutsBtn) {
  settingsShortcutsBtn.addEventListener("click", () => {
    toggleShortcutsModal(true);
  });
}

const settingsAppVersionLabel = document.getElementById("settings-app-version-label");
if (settingsAppVersionLabel) {
  // in the native apps the page is the site the node serves: say both, they update apart
  const app = getNativeAppVersion();
  settingsAppVersionLabel.textContent = app ? `v${app} (web v${getAppVersion()})` : `v${getAppVersion()}`;
}

const settingsCheckUpdateBtn = document.getElementById("settings-check-update-btn");
if (settingsCheckUpdateBtn) {
  settingsCheckUpdateBtn.addEventListener("click", async () => {
    const textEl = document.getElementById("settings-check-update-btn-text");
    const originalText = textEl?.textContent || "Check for updates";
    if (textEl) textEl.textContent = "Checking…";
    settingsCheckUpdateBtn.setAttribute("disabled", "true");
    try {
      await checkNativeAppUpdate({
        force: true,
        onResult: async (res) => {
          if (res.unreachable) {
            if (await confirmDialog("Radica could not reach GitHub to check for a new release.\n\nOpen the releases page instead?")) openExternalUrl(GITHUB_RELEASES_PAGE, { fallbackWindowOpen: true });
          } else if (!res.hasUpdate) {
            showToast(`You are on the latest version of Radica (v${res.current ?? getAppVersion()}).`);
          }
        },
      });
    } catch {
      showToast("Unable to reach update servers. Check your connection.", "warning");
    } finally {
      if (textEl) textEl.textContent = originalText;
      settingsCheckUpdateBtn.removeAttribute("disabled");
    }
  });
}

idShowKeyBtn.addEventListener("click", () => {
  if (idSecretKeyDisplay.style.display === "none") {
    idSecretKeyDisplay.style.display = "block";
    idShowKeyBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("eye", { className: "icon-sm" })} <span>Hide Secret Key</span></span>`;
  } else {
    idSecretKeyDisplay.style.display = "none";
    idShowKeyBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("eye", { className: "icon-sm" })} <span>Show Secret Key</span></span>`;
  }
});

idDownloadKeyBtn.addEventListener("click", () => {
  const sk = localIdentityKey();
  if (!sk || !currentIdentity) return;
  const shortName = (currentIdentity.personaName || currentIdentity.pubkey).slice(0, 8);
  const blob = new Blob(
    [`Radica Decentralized Identity Private Key (keep it secret):\n${sk}\n`],
    { type: "text/plain" }
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `radica-identity-${shortName}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
});

if (fmailCopyRecoveryBtn) {
  fmailCopyRecoveryBtn.addEventListener("click", async () => {
    if (!currentFmailIdentity) return;
    try {
      await navigator.clipboard.writeText(currentFmailIdentity.recoveryKey);
      if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Recovery Key copied! Paste it in Freenet Mail -> Restore identity.";
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
    } catch {
      void promptDialog("Copy your Freenet Mail recovery key:", { defaultValue: currentFmailIdentity.recoveryKey, readOnly: true });
    }
  });
}

if (fmailDownloadBackupBtn) {
  fmailDownloadBackupBtn.addEventListener("click", () => {
    if (!currentFmailIdentity) return;
    downloadIdentityBackup(currentFmailIdentity.alias, currentFmailIdentity.seeds, "Radica decentralized identity");
    if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Backup JSON downloaded! Upload it in Freenet Mail -> Restore identity.";
    setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
  });
}

if (fmailSaveAliasBtn) {
  fmailSaveAliasBtn.addEventListener("click", () => {
    if (!currentIdentity) return;
    const raw = fmailAliasInput?.value?.trim() || "";
    const clean = sanitizeMailAlias(raw);
    if (!clean) {
      showToast("Please enter a valid handle (letters, numbers, dot, dash, underscore).", "error");
      return;
    }
    safeStorage.setItem(`radica_mail_alias_${currentIdentity.pubkey}`, clean);
    currentFmailIdentity = null;
    const fmail = getOrDeriveFmailIdentity();
    if (fmail) {
      if (fmailInboxVal) {
        fmailInboxVal.textContent = fmail.inboxAddress;
      }
      if (fmailContactCardVal) {
        fmailContactCardVal.textContent = fmail.contactCard;
      }
      if (fmailKeyWordsBadge) {
        fmailKeyWordsBadge.textContent = `key: ${fmail.fingerprintShort}`;
      }
      if (fmailAddressVal) {
        fmailAddressVal.textContent = `${fmail.alias}@${fmail.inboxAddress}`;
      }
      if (mailUserAddressDisplay) {
        mailUserAddressDisplay.textContent = `${fmail.alias}@${fmail.inboxAddress.substring(0, 6)}…`;
      }
    }
    renderMailList();
    showToast(`✓ Mail handle saved: @${clean}`, "info");
    if (fmailStatusMsg) {
      fmailStatusMsg.textContent = `✓ Mail handle saved: @${clean}`;
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
    }
  });
}

const idHandleClaimBtn = document.getElementById("identity-handle-claim-btn") as HTMLButtonElement | null;
if (idHandleClaimBtn) {
  idHandleClaimBtn.addEventListener("click", async () => {
    if (!currentIdentity) return;
    const input = document.getElementById("identity-handle-input") as HTMLInputElement | null;
    const status = document.getElementById("identity-handle-status");
    const val = input?.value.trim().replace(/^@+/, "") || "";
    idHandleClaimBtn.disabled = true;
    try {
      if (!val) {
        await freenet.releaseHandle(currentIdentity);
        if (status) status.textContent = "Handle released.";
        renderIdentityModal();
        if (sidebarHandle) sidebarHandle.textContent = `@${shortenKey(personaName(currentIdentity.pubkey))}`;
        showToast("Handle released.", "info");
      } else {
        const res = await freenet.claimHandle(currentIdentity, val);
        if (res.success) {
          const norm = normalizeHandle(val);
          if (status) status.textContent = `Registered active handle: @${norm}`;
          renderIdentityModal();
          if (sidebarHandle) sidebarHandle.textContent = `@${norm}`;
          showToast(`Handle @${norm} registered!`, "info");
        } else {
          if (status) status.textContent = res.error || "Could not claim handle.";
          showToast(res.error || "Could not claim handle", "error");
        }
      }
    } finally {
      idHandleClaimBtn.disabled = false;
    }
  });
}

if (fmailCopyInboxBtn) {
  fmailCopyInboxBtn.addEventListener("click", async () => {
    if (!currentFmailIdentity) return;
    try {
      await navigator.clipboard.writeText(currentFmailIdentity.inboxAddress);
      if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Native Freenet Mail inbox address copied!";
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      showToast("✓ Copied native Freenet Mail inbox address!", "info");
    } catch {
      void promptDialog("Copy inbox address:", { defaultValue: currentFmailIdentity.inboxAddress, readOnly: true });
    }
  });
}

if (fmailInboxVal) {
  fmailInboxVal.addEventListener("click", async () => {
    if (!currentFmailIdentity) return;
    try {
      await navigator.clipboard.writeText(currentFmailIdentity.inboxAddress);
      if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Native inbox address copied!";
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      showToast("✓ Copied native inbox address!", "info");
    } catch {
      void promptDialog("Copy inbox address:", { defaultValue: currentFmailIdentity.inboxAddress, readOnly: true });
    }
  });
}

if (fmailCopyCardBtn) {
  fmailCopyCardBtn.addEventListener("click", async () => {
    if (!currentFmailIdentity) return;
    try {
      await navigator.clipboard.writeText(currentFmailIdentity.contactCard);
      if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Contact card token copied!";
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      showToast("✓ Copied contact card token!", "info");
    } catch {
      void promptDialog("Copy contact token:", { defaultValue: currentFmailIdentity.contactCard, readOnly: true });
    }
  });
}

if (fmailContactCardVal) {
  fmailContactCardVal.addEventListener("click", async () => {
    if (!currentFmailIdentity) return;
    try {
      await navigator.clipboard.writeText(currentFmailIdentity.contactCard);
      if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Contact card token copied!";
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      showToast("✓ Copied contact card token!", "info");
    } catch {
      void promptDialog("Copy contact token:", { defaultValue: currentFmailIdentity.contactCard, readOnly: true });
    }
  });
}

if (fmailAddressVal) {
  fmailAddressVal.addEventListener("click", async () => {
    if (!currentFmailIdentity) return;
    const full = `${currentFmailIdentity.alias}@${currentFmailIdentity.inboxAddress}`;
    try {
      await navigator.clipboard.writeText(full);
      if (fmailStatusMsg) fmailStatusMsg.textContent = `✓ Mail address copied: ${full}`;
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
    } catch {
      void promptDialog("Copy mail address:", { defaultValue: full, readOnly: true });
    }
  });
}

// ── Radica Mail: Built-in Client Implementation ──────────────────────────

function getOrDeriveFmailIdentity(): FreenetMailIdentity | null {
  if (currentFmailIdentity) return currentFmailIdentity;
  if (currentIdentity && currentIdentity.secretKey && currentIdentity.secretKey.length >= 32) {
    try {
      const alias = resolveMailAlias(currentIdentity.pubkey, currentIdentity.personaName, currentProfile?.display_name);
      currentFmailIdentity = deriveMailIdentity(alias, currentIdentity.secretKey);
      return currentFmailIdentity;
    } catch (err) {
      console.warn("[Freenet Mail] derivation error:", err);
    }
  }
  return null;
}

/** New mail arrives by subscription to the persona's own inbox (Freenet Mail delivers by updating it), not on Refresh. */
function watchOwnInbox(fmail: FreenetMailIdentity): void {
  const me = currentIdentity!.pubkey;
  freenet.watchMailInbox(fmail.inboxAddress, () => {
    if (currentIdentity?.pubkey !== me) return; // signed out or switched persona since
    void syncFreenetMailInbox(me, fmail, freenet).then((r) => {
      if (r.newCount <= 0) return;
      updateMailBadges();
      void updateNotificationsBadge();
      if (mailModal.style.display !== "none") renderMailList();
    }, () => {});
  });
}

let prevMailUnread = -1;
function updateMailBadges() {
  if (!currentIdentity || isMessengerMode()) return;
  const fmail = getOrDeriveFmailIdentity();
  if (fmail) watchOwnInbox(fmail);
  const store = loadMailStore(currentIdentity.pubkey, fmail);
  const unreadCount = getUnreadMailCount(store.messages);
  const sentCount = store.messages.filter((m) => m.folder === "sent").length;
  const draftsCount = store.messages.filter((m) => m.folder === "drafts").length;
  const contactsCount = loadMailContacts(currentIdentity.pubkey).length;

  if (mailBadge) {
    mailBadge.textContent = String(unreadCount);
    mailBadge.style.display = unreadCount > 0 ? "inline-block" : "none";
  }
  if (mailInboxBadge) {
    mailInboxBadge.textContent = String(unreadCount);
    mailInboxBadge.style.display = unreadCount > 0 ? "inline-block" : "none";
  }
  if (mailSentBadge) {
    mailSentBadge.textContent = String(sentCount);
    mailSentBadge.style.display = sentCount > 0 ? "inline-block" : "none";
  }
  if (mailDraftsBadge) {
    mailDraftsBadge.textContent = String(draftsCount);
    mailDraftsBadge.style.display = draftsCount > 0 ? "inline-block" : "none";
  }
  if (mailContactsBadge) {
    mailContactsBadge.textContent = String(contactsCount);
    mailContactsBadge.style.display = contactsCount > 0 ? "inline-block" : "none";
  }
  if (prevMailUnread !== -1 && unreadCount > prevMailUnread) {
    playPopSound();
  }
  prevMailUnread = unreadCount;
}

function formatMailContent(content: string): string {
  if (!content) return "";
  const lines = escapeHtml(content).split("\n");
  const result: string[] = [];
  let inQuote = false;
  let quoteLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("&gt; ") || line === "&gt;") {
      inQuote = true;
      quoteLines.push(line.replace(/^&gt;\s?/, ""));
    } else {
      if (inQuote) {
        result.push(`<blockquote>${quoteLines.join("<br/>")}</blockquote>`);
        quoteLines = [];
        inQuote = false;
      }
      result.push(line);
    }
  }
  if (inQuote) {
    result.push(`<blockquote>${quoteLines.join("<br/>")}</blockquote>`);
  }
  return result.join("<br/>");
}

function renderMailList() {
  if (!currentIdentity || !mailList) return;
  const fmail = getOrDeriveFmailIdentity();
  const store = loadMailStore(currentIdentity.pubkey, fmail);
  const query = mailSearchInput?.value || "";
  const filtered = filterMailMessages(store.messages, activeMailFolder, query);

  if (mailUserAddressDisplay && fmail) {
    mailUserAddressDisplay.textContent = `${fmail.alias}@${fmail.inboxAddress.substring(0, 6)}…`;
    mailUserAddressChip?.setAttribute("title", `Freenet Mail: ${fmail.alias}@${fmail.inboxAddress}\nClick to view Tokens & Keys`);
  }
  if (mailCompanionLink) {
    mailCompanionLink.href = `${nodeOrigin()}/v1/contract/web/${FREENET_MAIL_CONTAINER_KEY}/#/`;
  }

  [mailFolderInboxBtn, mailFolderSentBtn, mailFolderDraftsBtn, mailFolderContactsBtn].forEach((btn) => {
    if (btn) {
      btn.classList.toggle("active", btn.dataset.folder === activeMailFolder);
    }
  });

  updateMailBadges();

  if (filtered.length === 0) {
    mailList.innerHTML = `
      <div style="padding: 28px 16px; text-align: center; color: var(--text-muted); font-size: 0.88rem;">
        No messages in ${activeMailFolder}.
      </div>
    `;
    return;
  }

  mailList.innerHTML = filtered
    .map((m) => {
      const isUnread = !m.read && m.folder === "inbox";
      const isActive = m.id === activeMailId;
      let peer = "";
      if (m.folder === "sent") {
        const toClean = m.to.includes("<") ? m.to.split("<")[0].trim() : m.to;
        peer = `To: ${escapeHtml(toClean)}`;
      } else {
        const fromClean = m.from.includes("<") ? m.from.split("<")[0].trim() : (m.from || m.fromAddress);
        peer = escapeHtml(fromClean);
      }
      const timeStr = formatMailDate(m.timestamp);
      const snippet = escapeHtml(m.content.slice(0, 70));

      return `
        <div class="mail-item-card ${isUnread ? "unread" : ""} ${isActive ? "active" : ""}" data-id="${escapeHtml(m.id)}">
          <div class="mail-item-header">
            <span class="mail-item-from">
              ${isUnread ? `<span class="mail-unread-dot"></span>` : ""}
              <span>${peer}</span>
            </span>
            <span class="mail-item-time">${timeStr}</span>
          </div>
          <div class="mail-item-subject">${escapeHtml(m.subject || "(No subject)")}</div>
          <div class="mail-item-snippet">${snippet}</div>
        </div>
      `;
    })
    .join("");

  mailList.querySelectorAll<HTMLElement>(".mail-item-card").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.dataset.id;
      if (!id) return;
      const target = store.messages.find((m) => m.id === id);
      if (target) {
        if (target.folder === "drafts") {
          openMailComposer({
            to: target.to,
            subject: target.subject,
            content: target.content,
            draftId: target.id,
          });
        } else {
          selectMail(target);
        }
      }
    });
  });
}

function selectMail(m: MailMessage) {
  if (!currentIdentity) return;
  activeMailId = m.id;
  activeReplyToId = null;
  activeDraftId = null;

  if (!m.read) {
    setMailReadStatus(currentIdentity.pubkey, m.id, true);
    m.read = true;
    updateMailBadges();
  }
  freenet.markNotificationsReadWhere(currentIdentity, (n) => n.linkMailId === m.id);
  void updateNotificationsBadge();

  if (mailReadView) mailReadView.style.display = "flex";
  if (mailComposeView) mailComposeView.style.display = "none";
  if (mailEmptyView) mailEmptyView.style.display = "none";
  if (mailBodyContainer) mailBodyContainer.classList.add("in-detail");
  if (window.innerWidth <= 768 && history.state?.radica !== "page") {
    pushBackStep("page");
  }

  if (mailReadSubject) mailReadSubject.textContent = m.subject || "(No subject)";
  if (mailReadFrom) mailReadFrom.textContent = m.from || m.fromAddress;
  if (mailReadTo) mailReadTo.textContent = m.to;
  if (mailReadTime) mailReadTime.textContent = new Date(m.timestamp).toLocaleString();
  if (mailReadBody) {
    mailReadBody.innerHTML = formatMailContent(m.content);
  }
  if (mailToggleReadLabel) {
    mailToggleReadLabel.textContent = m.read ? "Mark Unread" : "Mark Read";
  }

  // Handle "Save to Contacts"
  if (mailAddContactBtn && currentIdentity) {
    const rawAddr = normalizeMailAddress(m.fromAddress || m.from);
    const contacts = loadMailContacts(currentIdentity.pubkey);
    const isSaved = contacts.some((c) => c.address.toLowerCase() === rawAddr.toLowerCase());
    const isSelfOrSystem =
      rawAddr.endsWith("@official") ||
      rawAddr.startsWith("welcome@") ||
      (currentFmailIdentity &&
        (rawAddr === `${currentFmailIdentity.alias}@${currentFmailIdentity.address}` ||
          rawAddr === currentFmailIdentity.address));

    mailAddContactBtn.style.display = !isSaved && !isSelfOrSystem && rawAddr.includes("@") ? "inline-block" : "none";
    mailAddContactBtn.onclick = () => {
      if (!currentIdentity) return;
      const aliasName = m.from.includes("<") ? m.from.split("<")[0].trim() : rawAddr.split("@")[0];
      const saved = saveMailContact(currentIdentity.pubkey, {
        name: aliasName || "Contact",
        address: rawAddr,
      });
      safeStorage.flush();
      void durable.flush();
      mailAddContactBtn.style.display = "none";
      showToast(`✓ Saved "${saved.name}" to Mail Contacts!`, "info");
    };
  }

  mailList?.querySelectorAll(".mail-item-card").forEach((el) => {
    el.classList.toggle("active", (el as HTMLElement).dataset.id === m.id);
    if ((el as HTMLElement).dataset.id === m.id) {
      el.classList.remove("unread");
      el.querySelector(".mail-unread-dot")?.remove();
    }
  });
}

function openMailComposer(opts: { to?: string; subject?: string; content?: string; replyToId?: string; draftId?: string } = {}) {
  activeMailId = null;
  activeReplyToId = opts.replyToId || null;
  activeDraftId = opts.draftId || null;

  if (mailReadView) mailReadView.style.display = "none";
  if (mailComposeView) mailComposeView.style.display = "flex";
  if (mailEmptyView) mailEmptyView.style.display = "none";
  if (mailBodyContainer) mailBodyContainer.classList.add("in-detail");
  if (mailToSuggestions) mailToSuggestions.style.display = "none";
  if (window.innerWidth <= 768 && history.state?.radica !== "page") {
    pushBackStep("page");
  }

  if (mailComposeTitle) {
    mailComposeTitle.textContent = opts.replyToId ? "Reply" : (opts.draftId ? "Edit Draft" : "New Message");
  }
  if (mailToInput) mailToInput.value = opts.to || "";
  if (mailSubjectInput) mailSubjectInput.value = opts.subject || "";
  if (mailContentInput) mailContentInput.value = opts.content || "";
  if (mailComposeStatus) mailComposeStatus.textContent = "";

  if (!opts.to && mailToInput) {
    mailToInput.focus();
  } else if (mailContentInput) {
    mailContentInput.focus();
  }
}

function renderMailToSuggestions(filter = "") {
  if (!mailToSuggestions || !currentIdentity) return;
  const fmail = getOrDeriveFmailIdentity();
  const contacts = loadMailContacts(currentIdentity.pubkey);
  const suggestions = getRecipientSuggestions(filter, fmail, contacts, freenet.knownPeers);
  const filterTrimmed = filter.trim();

  if (suggestions.length === 0 && !filterTrimmed) {
    mailToSuggestions.style.display = "none";
    mailToSuggestions.innerHTML = "";
    return;
  }

  const itemsHtml = suggestions
    .map(
      (s) => `
        <div class="mail-suggestion-item" data-address="${escapeHtml(s.address)}" data-name="${escapeHtml(s.displayName)}">
          <div class="mail-suggestion-info">
            <span class="mail-suggestion-name">
              <span>${escapeHtml(s.displayName)}</span>
              ${s.handle ? `<small style="color: var(--text-muted); font-size: 0.76rem;">${escapeHtml(s.handle)}</small>` : ""}
            </span>
            <span class="mail-suggestion-addr">${escapeHtml(s.address)}</span>
          </div>
          <span class="mail-suggestion-tag">${s.source === "self" ? "You" : s.source === "contact" ? "Contact" : "Radica Peer"}</span>
          ${s.source === "contact" ? `<button type="button" class="mail-suggestion-del-btn" data-del-addr="${escapeHtml(s.address)}" title="Remove contact">✕</button>` : ""}
        </div>
      `
    )
    .join("");

  const addOptionHtml = `
    <div class="mail-suggestion-item mail-suggestion-add-contact" style="border-top: 1px dashed var(--border); color: var(--primary); font-weight: 500; cursor: pointer;">
      <div class="mail-suggestion-info">
        <span class="mail-suggestion-name">➕ Add "${escapeHtml(filterTrimmed || "new contact")}"</span>
        <span class="mail-suggestion-addr">Import via token or address</span>
      </div>
    </div>
  `;

  mailToSuggestions.innerHTML = itemsHtml + addOptionHtml;
  mailToSuggestions.style.display = "block";

  mailToSuggestions.querySelectorAll<HTMLElement>(".mail-suggestion-item:not(.mail-suggestion-add-contact)").forEach((item) => {
    item.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement).closest(".mail-suggestion-del-btn")) return;
      e.preventDefault();
      const addr = item.dataset.address;
      const name = item.dataset.name;
      if (addr && mailToInput) {
        mailToInput.value = name && !name.includes("(") ? `${name} <${addr}>` : addr;
        mailToSuggestions.style.display = "none";
        mailSubjectInput?.focus();
      }
    });
  });

  mailToSuggestions.querySelectorAll<HTMLButtonElement>(".mail-suggestion-del-btn").forEach((btn) => {
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const addr = btn.dataset.delAddr;
      if (!addr || !currentIdentity) return;
      deleteMailContact(currentIdentity.pubkey, addr);
      updateMailBadges();
      renderMailToSuggestions(mailToInput?.value || "");
      if (activeMailFolder === "contacts") renderMailContacts();
      showToast("Contact removed.", "info");
    });
  });

  const addBtn = mailToSuggestions.querySelector<HTMLElement>(".mail-suggestion-add-contact");
  if (addBtn) {
    addBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      mailToSuggestions.style.display = "none";
      openMailContactModal(filterTrimmed);
    });
  }
}

function openMailModal() {
  if (!requireIdentity("use Freenet Mail") || !currentIdentity) return;
  mailModal.style.display = "flex";
  renderMailList();
  // fetch new mail, and publish this persona's inbox if the network has none (others cannot add or mail it before)
  const fmail = getOrDeriveFmailIdentity();
  if (fmail)
    void syncFreenetMailInbox(currentIdentity.pubkey, fmail, freenet).then((r) => {
      if (r.newCount > 0) {
        renderMailList();
        updateMailBadges();
      }
    }, () => {});
  if (mailReadView) mailReadView.style.display = "none";
  if (mailComposeView) mailComposeView.style.display = "none";
  if (mailEmptyView) mailEmptyView.style.display = "flex";
  mailBodyContainer?.classList.remove("in-detail");
}

if (openMailBtn) {
  openMailBtn.addEventListener("click", openMailModal);
}
if (mailCloseBtn) {
  mailCloseBtn.addEventListener("click", () => {
    mailModal.style.display = "none";
  });
}
if (mailNewBtn) {
  mailNewBtn.addEventListener("click", () => openMailComposer());
}
if (mailEmptyComposeBtn) {
  mailEmptyComposeBtn.addEventListener("click", () => openMailComposer());
}
if (mailRefreshBtn) {
  mailRefreshBtn.addEventListener("click", async () => {
    if (currentIdentity) {
      const fmail = getOrDeriveFmailIdentity();
      if (fmail) {
        showToast("Checking Freenet network for mail...", "info");
        const syncRes = await syncFreenetMailInbox(currentIdentity.pubkey, fmail, freenet);
        if (syncRes.newCount > 0) {
          showToast(`✓ Received ${syncRes.newCount} new email(s) from network!`, "info");
          updateMailBadges();
          void updateNotificationsBadge();
        } else if (syncRes.error) {
          showToast(syncRes.error, "warning");
        } else {
          showToast("✓ Mailbox refreshed", "info");
        }
      }
    }
    renderMailList();
  });
}
function renderMailContacts() {
  if (!currentIdentity || !mailContactsList) return;
  const contacts = loadMailContacts(currentIdentity.pubkey);
  const query = (mailSearchInput?.value || "").trim().toLowerCase();
  const filtered = query
    ? contacts.filter((c) => c.name.toLowerCase().includes(query) || c.address.toLowerCase().includes(query))
    : contacts;

  updateMailBadges();

  // senders blocked in Radica Mail, with the way back: their mail returns on the next sync
  const blockedIds = blockedMailSenders(currentIdentity.pubkey);
  const blockedHtml = blockedIds.length
    ? `<div class="mail-blocked-section" style="padding: 12px 16px; border-top: 1px solid var(--border);">
        <div style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 6px;">🚫 Blocked senders (${blockedIds.length})</div>
        ${blockedIds
          .map(
            (id) => `<div class="mail-contact-card">
          <div class="mail-contact-left"><div class="mail-contact-info"><span class="mail-contact-addr" title="${escapeHtml(id)}">${escapeHtml(id)}</span></div></div>
          <div class="mail-contact-actions"><button type="button" class="btn-secondary btn-sm mail-unblock-btn" data-id="${escapeHtml(id)}">Unblock</button></div>
        </div>`,
          )
          .join("")}
      </div>`
    : "";
  const bindUnblock = () =>
    mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-unblock-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!currentIdentity) return;
        unblockMailSender(currentIdentity.pubkey, btn.dataset.id || "");
        const fmail = getOrDeriveFmailIdentity();
        if (fmail) await syncFreenetMailInbox(currentIdentity.pubkey, fmail, freenet).catch(() => {}); // their mail is still in the inbox contract
        updateMailBadges();
        void updateNotificationsBadge();
        showToast("Sender unblocked.", "info");
        renderMailContacts();
      });
    });

  if (filtered.length === 0) {
    mailContactsList.innerHTML = `
      <div style="padding: 32px 16px; text-align: center; color: var(--text-muted); font-size: 0.88rem;">
        ${query ? "No contacts match your search." : "No saved contacts yet. Click ➕ Add Contact to import a Freenet Mail address or token."}
      </div>
    ${blockedHtml}`;
    bindUnblock();
    return;
  }

  mailContactsList.innerHTML = filtered
    .map((c) => {
      const initial = escapeHtml((c.name || c.address || "?").charAt(0).toUpperCase());
      return `
        <div class="mail-contact-card" data-address="${escapeHtml(c.address)}">
          <div class="mail-contact-left">
            <div class="mail-contact-avatar">${initial}</div>
            <div class="mail-contact-info">
              <span class="mail-contact-name">${escapeHtml(c.name)}</span>
              <span class="mail-contact-addr" title="${escapeHtml(c.address)}">${escapeHtml(c.address)}</span>
            </div>
          </div>
          <div class="mail-contact-actions">
            <button type="button" class="btn-secondary btn-sm mail-contact-send-btn" data-name="${escapeHtml(c.name)}" data-addr="${escapeHtml(c.address)}" title="Send Mail" aria-label="Send Mail"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="icon-xs" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg></button>
            <button type="button" class="btn-secondary btn-sm mail-contact-copy-btn" data-addr="${escapeHtml(c.address)}" title="Copy Address" aria-label="Copy Address">${renderIcon("copy", { className: "icon-xs" })}</button>
            <button type="button" class="btn-secondary btn-sm mail-contact-del-btn" data-addr="${escapeHtml(c.address)}" title="Delete Contact" aria-label="Delete Contact">${renderIcon("trash2", { className: "icon-xs" })}</button>
          </div>
        </div>
      `;
    })
    .join("") + blockedHtml;
  bindUnblock();

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-send-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.dataset.name || "";
      const addr = btn.dataset.addr || "";
      if (mailContactsView) mailContactsView.style.display = "none";
      openMailComposer({ to: name ? `${name} <${addr}>` : addr });
    });
  });

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const addr = btn.dataset.addr || "";
      if (!addr) return;
      try {
        await navigator.clipboard.writeText(addr);
        showToast("✓ Contact address copied!", "info");
      } catch {
        showToast("Could not copy address.", "error");
      }
    });
  });

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-del-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const addr = btn.dataset.addr || "";
      if (!addr || !currentIdentity) return;
      deleteMailContact(currentIdentity.pubkey, addr);
      renderMailContacts();
      showToast("Contact removed.", "info");
    });
  });
}

if (mailFolderInboxBtn) {
  mailFolderInboxBtn.addEventListener("click", () => {
    activeMailFolder = "inbox";
    renderMailList();
    if (mailContactsView) mailContactsView.style.display = "none";
    if (mailReadView) mailReadView.style.display = "none";
    if (mailComposeView) mailComposeView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
    mailBodyContainer?.classList.remove("in-detail");
  });
}
if (mailFolderSentBtn) {
  mailFolderSentBtn.addEventListener("click", () => {
    activeMailFolder = "sent";
    renderMailList();
    if (mailContactsView) mailContactsView.style.display = "none";
    if (mailReadView) mailReadView.style.display = "none";
    if (mailComposeView) mailComposeView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
    mailBodyContainer?.classList.remove("in-detail");
  });
}
if (mailFolderDraftsBtn) {
  mailFolderDraftsBtn.addEventListener("click", () => {
    activeMailFolder = "drafts";
    renderMailList();
    if (mailContactsView) mailContactsView.style.display = "none";
    if (mailReadView) mailReadView.style.display = "none";
    if (mailComposeView) mailComposeView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
    mailBodyContainer?.classList.remove("in-detail");
  });
}
if (mailFolderContactsBtn) {
  mailFolderContactsBtn.addEventListener("click", () => {
    activeMailFolder = "contacts";
    [mailFolderInboxBtn, mailFolderSentBtn, mailFolderDraftsBtn, mailFolderContactsBtn].forEach((btn) => {
      if (btn) btn.classList.toggle("active", btn === mailFolderContactsBtn);
    });
    renderMailContacts();
    if (mailReadView) mailReadView.style.display = "none";
    if (mailComposeView) mailComposeView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "none";
    if (mailContactsView) mailContactsView.style.display = "flex";
    mailBodyContainer?.classList.add("in-detail");
  });
}
if (mailContactsAddBtn) {
  mailContactsAddBtn.addEventListener("click", () => {
    openMailContactModal("");
  });
}
if (mailContactsMobileBackBtn) {
  mailContactsMobileBackBtn.addEventListener("click", () => {
    mailBodyContainer?.classList.remove("in-detail");
    if (mailContactsView) mailContactsView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
  });
}

if (mailSearchInput) {
  mailSearchInput.addEventListener("input", () => {
    if (mailSearchClearBtn) {
      mailSearchClearBtn.style.display = mailSearchInput.value ? "block" : "none";
    }
    renderMailList();
  });
}
if (mailSearchClearBtn) {
  mailSearchClearBtn.addEventListener("click", () => {
    if (mailSearchInput) mailSearchInput.value = "";
    mailSearchClearBtn.style.display = "none";
    renderMailList();
  });
}

if (mailReplyBtn) {
  mailReplyBtn.addEventListener("click", () => {
    if (!currentIdentity || !activeMailId) return;
    const store = loadMailStore(currentIdentity.pubkey);
    const current = store.messages.find((m) => m.id === activeMailId);
    if (!current) return;
    const reply = buildReplyDraft(current);
    openMailComposer({
      to: reply.to,
      subject: reply.subject,
      content: reply.content,
      replyToId: current.id,
    });
  });
}

if (mailToggleReadBtn) {
  mailToggleReadBtn.addEventListener("click", () => {
    if (!currentIdentity || !activeMailId) return;
    const store = loadMailStore(currentIdentity.pubkey);
    const current = store.messages.find((m) => m.id === activeMailId);
    if (!current) return;
    const newStatus = !current.read;
    setMailReadStatus(currentIdentity.pubkey, current.id, newStatus);
    current.read = newStatus;
    if (mailToggleReadLabel) {
      mailToggleReadLabel.textContent = newStatus ? "Mark Unread" : "Mark Read";
    }
    if (newStatus) {
      freenet.markNotificationsReadWhere(currentIdentity, (n) => n.linkMailId === current.id);
    } else {
      freenet.recordLocalNotification(currentIdentity.pubkey, {
        id: `notif_mail_${current.id}`,
        type: "mail",
        from: current.fromAddress || current.from,
        text: `sent you an encrypted post-quantum mail: "${current.subject || "(No subject)"}"`,
        timestamp: current.timestamp,
        read: false,
        linkMailId: current.id,
      });
    }
    updateMailBadges();
    void updateNotificationsBadge();
    renderMailList();
  });
}

const mailBlockBtn = document.getElementById("mail-block-btn") as HTMLButtonElement | null;
if (mailBlockBtn) {
  mailBlockBtn.addEventListener("click", async () => {
    if (!currentIdentity || !activeMailId) return;
    const fmail = getOrDeriveFmailIdentity();
    const msgs = loadMailStore(currentIdentity.pubkey, fmail).messages;
    const msg = msgs.find((m) => m.id === activeMailId);
    const key = msg ? mailSenderKey(msg.fromAddress) : "";
    if (!msg || !key) return void showToast("This sender cannot be blocked: no Freenet Mail address.", "warning");
    if (key === fmail?.inboxAddress) return void showToast("That is your own address.", "warning");
    if (!(await confirmDialog(`Block ${msg.fromAddress}? Their mail is hidden and no longer stored on this device. You can undo it in Contacts → Blocked senders.`, { danger: true }))) return;
    for (const m of msgs) {
      if (m.folder === "inbox" && mailSenderKey(m.fromAddress) === key) freenet.dismissNotification(currentIdentity, `notif_mail_${m.id}`);
    }
    const removed = blockMailSender(currentIdentity.pubkey, msg.fromAddress);
    activeMailId = null;
    renderMailList();
    void updateNotificationsBadge();
    if (mailReadView) mailReadView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
    mailBodyContainer?.classList.remove("in-detail");
    showToast(`Sender blocked${removed ? ` (${removed} message${removed === 1 ? "" : "s"} hidden)` : ""}.`, "info");
  });
}

if (mailDeleteBtn) {
  mailDeleteBtn.addEventListener("click", async () => {
    if (!currentIdentity || !activeMailId) return;
    if (await confirmDialog("Delete this message?", { danger: true })) {
      freenet.dismissNotification(currentIdentity, `notif_mail_${activeMailId}`);
      deleteMailMessage(currentIdentity.pubkey, activeMailId);
      activeMailId = null;
      renderMailList();
      void updateNotificationsBadge();
      if (mailReadView) mailReadView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
      mailBodyContainer?.classList.remove("in-detail");
      showToast("Message deleted.", "info");
    }
  });
}

if (mailSendBtn) {
  mailSendBtn.addEventListener("click", async () => {
    if (!currentIdentity) return;
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) {
      showToast("Identity not ready.", "error");
      return;
    }
    const to = mailToInput?.value || "";
    const subject = mailSubjectInput?.value || "";
    const content = mailContentInput?.value || "";

    if (mailComposeStatus) mailComposeStatus.textContent = "Encrypting & delivering...";
    mailSendBtn.disabled = true;

    try {
      const res = await sendMailMessage(
        currentIdentity.pubkey,
        fmail,
        to,
        subject,
        content,
        activeReplyToId || undefined,
        freenet.knownPeers,
        freenet
      );
      if (!res.success) {
        if (mailComposeStatus) mailComposeStatus.textContent = `❌ ${res.error || "Failed to send"}`;
        showToast(res.error || "Could not send mail", "error");
        return;
      }

      if (activeDraftId) {
        deleteMailMessage(currentIdentity.pubkey, activeDraftId);
        activeDraftId = null;
      }

      if (res.networkDelivered) {
        showToast("✓ Mail sent & delivered to Freenet network!", "info");
      } else if (res.networkDetails?.startsWith("Network dispatch note:")) {
        showToast(`⚠ Saved locally, network delivery failed: ${res.networkDetails.replace("Network dispatch note: ", "")}`, "warning");
      } else if (res.networkDetails) {
        showToast(`✓ Mail sent (${res.networkDetails})`, "info");
      } else {
        showToast("✓ Mail sent!", "info");
      }
      activeMailFolder = "sent";
      renderMailList();
      void updateNotificationsBadge();
      if (res.message) {
        selectMail(res.message);
      }
    } finally {
      mailSendBtn.disabled = false;
      if (mailComposeStatus) mailComposeStatus.textContent = "";
    }
  });
}

if (mailSaveDraftBtn) {
  mailSaveDraftBtn.addEventListener("click", () => {
    if (!currentIdentity) return;
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) return;
    const to = mailToInput?.value || "";
    const subject = mailSubjectInput?.value || "";
    const content = mailContentInput?.value || "";

    saveDraftMessage(currentIdentity.pubkey, fmail, to, subject, content, activeDraftId || undefined);
    showToast("✓ Draft saved", "info");
    activeMailFolder = "drafts";
    renderMailList();
  });
}

if (mailCancelComposeBtn) {
  mailCancelComposeBtn.addEventListener("click", () => {
    if (mailComposeView) mailComposeView.style.display = "none";
    if (mailEmptyView) mailEmptyView.style.display = "flex";
    mailBodyContainer?.classList.remove("in-detail");
    if (mailToSuggestions) mailToSuggestions.style.display = "none";
  });
}

if (mailToInput) {
  mailToInput.addEventListener("input", () => {
    renderMailToSuggestions(mailToInput.value);
  });
  mailToInput.addEventListener("focus", () => {
    renderMailToSuggestions(mailToInput.value);
  });
  mailToInput.addEventListener("blur", () => {
    setTimeout(() => {
      if (mailToSuggestions) mailToSuggestions.style.display = "none";
    }, 250);
  });
}

if (mailContactsToggleBtn) {
  mailContactsToggleBtn.addEventListener("click", () => {
    if (mailToSuggestions && mailToSuggestions.style.display === "block") {
      mailToSuggestions.style.display = "none";
    } else {
      renderMailToSuggestions("");
      mailToInput?.focus();
    }
  });
}

function openMailContactModal(prefill = "") {
  if (!mailContactModal) return;
  if (mailContactNameInput) mailContactNameInput.value = "";
  if (mailContactAddrInput) mailContactAddrInput.value = prefill;
  if (prefill && prefill.includes("@")) {
    const parts = prefill.split("@");
    if (mailContactNameInput) mailContactNameInput.value = parts[0];
  }
  mailContactModal.style.display = "flex";
  (mailContactAddrInput?.value ? mailContactNameInput : (mailContactAddrInput || mailContactNameInput))?.focus();
}

if (mailImportContactBtn) {
  mailImportContactBtn.addEventListener("click", () => {
    openMailContactModal(mailToInput?.value.trim() || "");
  });
}

if (mailContactModalCloseBtn && mailContactModal) {
  mailContactModalCloseBtn.addEventListener("click", () => {
    mailContactModal.style.display = "none";
  });
}

if (mailContactModalCancelBtn && mailContactModal) {
  mailContactModalCancelBtn.addEventListener("click", () => {
    mailContactModal.style.display = "none";
  });
}

if (mailContactModalSaveBtn && mailContactModal) {
  mailContactModalSaveBtn.addEventListener("click", () => {
    if (!currentIdentity) {
      showToast("Please sign in first.", "info");
      return;
    }
    const rawName = mailContactNameInput?.value.trim() || "";
    const rawAddr = mailContactAddrInput?.value.trim() || "";
    if (!rawAddr) {
      showToast("Please enter a Freenet Mail token or address.", "error");
      return;
    }
    const parsed = parseFmailContactInput(rawAddr, rawName);
    if (!parsed) {
      showToast("Invalid Freenet Mail address or contact token format.", "error");
      return;
    }
    const saved = saveMailContact(currentIdentity.pubkey, {
      name: parsed.name,
      address: parsed.address,
    });
    safeStorage.flush();
    void durable.flush();
    mailContactModal.style.display = "none";
    showToast(`✓ Contact "${saved.name}" saved!`, "info");
    if (mailToInput) {
      mailToInput.value = `${saved.name} <${saved.address}>`;
      mailSubjectInput?.focus();
    }
  });
}

if (mailMobileBackBtn) {
  mailMobileBackBtn.addEventListener("click", () => {
    mailBodyContainer?.classList.remove("in-detail");
  });
}
if (mailComposeMobileBackBtn) {
  mailComposeMobileBackBtn.addEventListener("click", () => {
    mailBodyContainer?.classList.remove("in-detail");
  });
}

function openMailTokensModal() {
  const fmail = getOrDeriveFmailIdentity();
  if (!fmail || !mailTokensModal) return;

  if (modalFmailInboxInput) {
    modalFmailInboxInput.value = fmail.inboxAddress;
  }
  if (modalFmailCardTextarea) {
    modalFmailCardTextarea.value = fmail.contactCard;
  }
  if (modalFmailKeyShort) {
    modalFmailKeyShort.textContent = fmail.fingerprintShort;
  }
  if (modalFmailFpFull) {
    modalFmailFpFull.textContent = fmail.fingerprintFull;
  }

  mailTokensModal.style.display = "flex";
}

if (mailTokensBtn) {
  mailTokensBtn.addEventListener("click", () => openMailTokensModal());
}

if (mailUserAddressChip) {
  mailUserAddressChip.addEventListener("click", () => openMailTokensModal());
}

if (mailTokensModalCloseBtn && mailTokensModal) {
  mailTokensModalCloseBtn.addEventListener("click", () => {
    mailTokensModal.style.display = "none";
  });
}

if (modalFmailDoneBtn && mailTokensModal) {
  modalFmailDoneBtn.addEventListener("click", () => {
    mailTokensModal.style.display = "none";
  });
}

if (mailTokensModal) {
  mailTokensModal.addEventListener("click", (e) => {
    if (e.target === mailTokensModal) {
      mailTokensModal.style.display = "none";
    }
  });
}

if (modalCopyInboxBtn) {
  modalCopyInboxBtn.addEventListener("click", async () => {
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) return;
    try {
      await navigator.clipboard.writeText(fmail.inboxAddress);
      showToast("✓ Copied native Freenet Mail inbox address!", "info");
    } catch {
      void promptDialog("Copy inbox address:", { defaultValue: fmail.inboxAddress, readOnly: true });
    }
  });
}

if (modalCopyCardBtn) {
  modalCopyCardBtn.addEventListener("click", async () => {
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) return;
    try {
      await navigator.clipboard.writeText(fmail.contactCard);
      showToast("✓ Copied contact card token!", "info");
    } catch {
      void promptDialog("Copy contact token:", { defaultValue: fmail.contactCard, readOnly: true });
    }
  });
}

if (modalCopyFpBtn) {
  modalCopyFpBtn.addEventListener("click", async () => {
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) return;
    try {
      await navigator.clipboard.writeText(fmail.fingerprintFull);
      showToast("✓ Copied verification words!", "info");
    } catch {
      void promptDialog("Copy verification words:", { defaultValue: fmail.fingerprintFull, readOnly: true });
    }
  });
}

if (modalFmailCopyRecoveryBtn) {
  modalFmailCopyRecoveryBtn.addEventListener("click", async () => {
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) return;
    try {
      await navigator.clipboard.writeText(fmail.recoveryKey);
      showToast("✓ Copied recovery key! Paste in Freenet Mail -> Restore identity.", "info");
    } catch {
      void promptDialog("Copy recovery key:", { defaultValue: fmail.recoveryKey, readOnly: true });
    }
  });
}

if (modalFmailBackupBtn) {
  modalFmailBackupBtn.addEventListener("click", () => {
    const fmail = getOrDeriveFmailIdentity();
    if (!fmail) return;
    downloadIdentityBackup(fmail.alias, fmail.seeds);
    showToast("✓ Downloaded identity backup JSON", "info");
  });
}

const handleSignOut = async () => {
  const isLocal = currentIdentity?.type === "local";
  if (
    isLocal &&
    !(await confirmDialog(
      "Signing out deletes this key from this browser. Without your backup file or key, this identity cannot be recovered. Are you sure you want to sign out?", { danger: true }
    ))
  ) {
    return;
  }
  await signOut();
  restart();
};

idSignoutBtn.addEventListener("click", handleSignOut);
idVisoSignoutBtn.addEventListener("click", handleSignOut);

visoUseOfficialBtn.addEventListener("click", () => {
  visoUrlInput.value = officialViso();
});

visoSigninBtn.addEventListener("click", async () => {
  try {
    visoStatusMsg.textContent = "Opening Viso...";
    const targetUrl = visoUrlInput.value.trim() || officialViso();
    const connectUrl = await startSignIn(targetUrl);
    goTo(connectUrl);
  } catch (err) {
    console.error("Viso sign-in start failed:", err);
    visoStatusMsg.textContent = (err as Error).message || "Failed to start Viso sign-in.";
  }
});

createNewKeyBtn.addEventListener("click", async () => {
  try {
    if (
      currentIdentity?.type === "local" &&
      !(await confirmDialog("Generate a new identity keypair? Make sure your current key is backed up first.", { danger: true }))
    ) {
      return;
    }
    localCreateMsg.textContent = "Generating...";
    await createLocalIdentity();
    restart();
  } catch (err) {
    localCreateMsg.textContent = (err as Error).message || "Error generating identity.";
  }
});

importKeyBtn.addEventListener("click", async () => {
  try {
    const rawKey = importKeyInput.value.trim();
    if (!rawKey) {
      localImportMsg.textContent = "Enter a 64-character hex key or a Nostr nsec1… key.";
      return;
    }
    const { seedHex, source } = resolveLocalSeedInput(rawKey);
    if (
      currentIdentity?.type === "local" &&
      !(await confirmDialog("Replace your current local identity with this imported key? Make sure your current key is backed up first.", { danger: true }))
    ) {
      return;
    }
    importKeyInput.value = "";
    localImportMsg.textContent = source === "nostr" ? "Deriving isolated Radica key from Nostr nsec..." : "Importing...";
    await createLocalIdentity(seedHex);
    restart();
  } catch (err) {
    localImportMsg.textContent = (err as Error).message || "Invalid key format.";
  }
});

// Copy public key to clipboard when clicking on identity pubkey box
identityPubkeyVal.addEventListener("click", () => {
  if (currentIdentity) {
    navigator.clipboard.writeText(currentIdentity.pubkey);
    showToast("Public key copied to clipboard!", "info");
  }
});

initGreenhouse({
  whoAmI: () => currentIdentity?.pubkey ?? null,
  displayName: getAuthorDisplayName,
  showToast: (msg, type) => showToast(msg, type),
  isHidden: isHiddenAuthor,
  isReported: (target) => getModerationPolicy().isTargetReported(target),
  hideAuthor: (pk) => hideAuthorWithToast(pk),
  requireIdentity,
  report: (author, id, reason) => {
    if (!requireIdentity("report content")) return Promise.reject(new Error("Sign in first"));
    return freenet.reportPost(author, id, reason, null, true);
  },
  shouldMaskBadWords: () => safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0",
  linfaForAuthors: async (authors) => {
    const [seen, feeds] = await Promise.all([
      freenet.getExploreTimeline(currentIdentity).catch(() => [] as Post[]),
      Promise.all(authors.map((a) => freenet.getFeed(a).catch(() => null))),
    ]);
    const allPosts = new Map<string, Post>();
    for (const p of seen) allPosts.set(`${p.author}:${p.id}`, p);
    for (const f of feeds) if (f?.posts) for (const p of Object.values(f.posts)) allPosts.set(`${p.author}:${p.id}`, p);
    const list = [...allPosts.values()];
    const wot = getWebOfTrust();
    const trust = (k: string) => wot.trustTier(k);
    const weights = new Map<string, number>();
    for (const a of authors) weights.set(a, linfaGreenhouseWeight(list, a, trust));
    if (!currentIdentity) return { weights };
    const me = currentIdentity.pubkey;
    const myLinfa = linfaOf(list, me, trust);
    return { weights, myStage: stageOf(myLinfa.total).name, myTotal: myLinfa.total };
  },
});

initSupporterPanel({
  whoAmI: () => currentIdentity?.pubkey ?? null,
  displayName: getAuthorDisplayName,
  openLink: openPostLink,
  onBadgeChange: () => {
    lastWotKey = ""; // my own GhostKey proof counts at once
    void refreshSupporters();
  },
});

/** The invite link to a private room (its key in the fragment); archived River rooms have none. */
async function inviteLinkOf(room: PrivateRoom): Promise<string | null> {
  const name = await freenet.getPrivateRoomDecryptedName(currentIdentity!, room);
  if (room.river) return null;
  const key = await freenet.getPrivateRoomKey(currentIdentity!, room);
  if (!key) return null;
  let linkedKey: Uint8Array | null = null;
  if (room.is_channel && room.linked_room_id) {
    const linked = (await freenet.getPrivateRooms(currentIdentity!)).find((r) => r.id === room.linked_room_id);
    if (linked) linkedKey = await freenet.getPrivateRoomKey(currentIdentity!, linked);
  }
  return freenet.getPrivateRoomInviteLink(room, key, name, linkedKey);
}

/** A River invitation code in what was pasted: a bare code, River's `?invitation=` link, or Radica's `#river_invite=`. */
function riverCodeIn(raw: string): string | null {
  const m = /(?:[?#&]invitation=|[#&]river_invite=)([1-9A-HJ-NP-Za-km-z]+)/.exec(raw) ?? /^\s*([1-9A-HJ-NP-Za-km-z]{60,})\s*$/.exec(raw);
  return m ? m[1] : null;
}

/** What an invite link (its fragment) asks to join, or null if it is not one. */
const inviteFromParams = parseRoomInviteParams;
const INVITE_PARAMS = ["join_room", "key", "name", "creator", "river_owner", "k", "m", "s", "river_invite", "room_id", "chan", "is_channel", "lr", "linked_room_id", "lr_invite", "lr_key"];

/** Auto-join a private room or broadcast channel from an invite URL string without opening extra tabs. */
async function handleJoinFromInviteUrl(urlStr: string): Promise<boolean> {
  if (!currentIdentity) return false;
  try {
    const raw = urlStr.includes("#")
      ? urlStr.slice(urlStr.indexOf("#") + 1)
      : urlStr.includes("?")
      ? urlStr.slice(urlStr.indexOf("?") + 1)
      : urlStr;
    const params = new URLSearchParams(raw);
    const code = riverCodeIn(urlStr);
    const isChannel = params.get("chan") === "1" || params.get("is_channel") === "true";
    const linkedRoomId = params.get("lr") || params.get("linked_room_id") || undefined;
    const roomIdParam = params.get("room_id") || undefined;
    const creatorParam = params.get("creator") || undefined;
    const nameParam = params.get("name") || undefined;

    if (code) {
      showToast("River invites no longer work: River rooms are retired. Ask the room owner for its new Radica invite link.", "warning", 6000);
      return false;
    }
    const invite = inviteFromParams(params);
    if (!invite) return false;

    const room = await freenet.joinPrivateRoomFromInvite(currentIdentity, invite);
    const name = invite.name;

    // Clear the invite fragment parameters from the URL while preserving auth_state if present
    const currentHash = window.location.hash ? window.location.hash.substring(1) : "";
    if (currentHash && (currentHash.includes("join_room=") || currentHash.includes("river_invite="))) {
      const remainingParts = currentHash
        .split("&")
        .filter((p) => p && !INVITE_PARAMS.includes(p.split("=")[0]));
      const cleanHash = remainingParts.length > 0 ? "#" + remainingParts.join("&") : "";
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ __freenet_shell__: true, type: "hash", hash: cleanHash || "#" }, "*");
        }
      } catch {}
      try {
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + cleanHash);
      } catch {}
    }
    safeStorage.flush();

    // Open the chat dialog and select the newly joined room
    chatModal.style.display = "flex";
    await selectPrivateRoom(room);
    await renderChatSidebar();
    await messengerChat.refreshInbox();
    showToast(`Successfully joined ${room.is_channel ? "broadcast channel" : "private room"} "${name}"!`, "info");
    return true;
  } catch (err) {
    console.error("Failed to auto-join private room from URL:", err);
    showToast("Failed to join room: " + ((err as Error).message || err), "error");
    return false;
  }
}

// Check URL fragment for private room invite link
async function checkUrlInviteHash() {
  const hash = window.location.hash ? window.location.hash.substring(1) : "";
  if (!hash || !(hash.includes("join_room=") || hash.includes("river_invite="))) return;
  if (!requireIdentity("accept an invite")) return;
  await handleJoinFromInviteUrl(window.location.href);
}

// ---- Initialize App ----

// Startup screen: shown until initial local/node setup and first feed paint complete (at most BOOT_MAX_MS)
const BOOT_MAX_MS = 8000;
const bootStep = (msg: string) => {
  const p = document.getElementById("boot-msg");
  if (p) p.textContent = msg;
};
function hideBoot() {
  const el = document.getElementById("boot-screen");
  if (!el || el.classList.contains("done")) return;
  el.classList.add("done");
  setTimeout(() => el.remove(), 400);
}
setTimeout(hideBoot, BOOT_MAX_MS); // never stuck behind it, whatever init does

async function init() {
  initTheme();
  initFullWidth();

  // Strip any stale #auth_state= fragment from the URL in normal-origin or native contexts
  try {
    const canRealStorage = (() => {
      try {
        window.localStorage.setItem("__radica_chk__", "1");
        window.localStorage.removeItem("__radica_chk__");
        return true;
      } catch {
        return false;
      }
    })();
    if (window.location.hash && /(?:^#|&)auth_state=/i.test(window.location.hash) && (canRealStorage || hasNativeBridge())) {
      const kept = window.location.hash.replace(/^#/, "").split("&").filter((p) => p && !p.startsWith("auth_state="));
      const cleanHash = kept.length > 0 ? "#" + kept.join("&") : "";
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + cleanHash);
    }
  } catch {}

  // Check Viso callback in URL query parameters
  const queryParams = new URLSearchParams(window.location.search);
  if (
    queryParams.has("viso") ||
    queryParams.has("whoiam") ||
    (queryParams.has("pk") && queryParams.has("sig"))
  ) {
    try {
      const { persona, replayed } = await finishSignIn(queryParams);
      try {
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState(window.history.state, "", cleanUrl);
      } catch {}
      if (!replayed) showToast(`Successfully signed in with Viso persona: ${personaName(persona)}!`, "info");
    } catch (err) {
      console.error("Viso sign-in verification error:", err);
      showToast("Viso sign-in failed: " + ((err as Error).message || err), "error");
      try {
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState(window.history.state, "", cleanUrl);
      } catch {}
    }
  }

  let identity = await getIdentity();
  if (!identity) {
    // page storage was lost (new tab, cleared data): take the key the node kept for a local identity, or the Viso sign-in
    const { nodeGet } = await import("./delegate.ts");
    // the Viso sign-in first: making a local identity clears it, while a local seed stays after signing in with Viso
    const viso = await nodeGet("viso-session");
    const seed = viso ? null : await nodeGet("local-seed");
    if (viso) {
      safeStorage.setItem("radica_session", viso);
      identity = await getIdentity(); // checks the sign-in still names this device's app key
    } else if (seed) {
      try {
        await createLocalIdentity(seed);
        identity = await getIdentity();
      } catch {}
    }
  }
  if (!identity) {
    if (!shouldStartInGuestMode(false, isMessengerApp)) {
      // Standalone Messenger is private E2EE chat only: require sign-in first
      hideBoot();
      openIdentityModal();
      return;
    }

    document.body.classList.add("guest-mode");
    if (guestBanner) guestBanner.hidden = false;
    sidebarName.textContent = "Guest";
    if (sidebarHandle) sidebarHandle.textContent = "@read-only";
    setProfileBio(sidebarBio, "Browsing public Freenet posts in read-only mode.", "Browsing public Freenet posts in read-only mode.");
    sidebarAvatar.src = composerAvatar.src = generateDefaultAvatar("radica-guest");
    sidebarAvatar.onerror = composerAvatar.onerror = function (this: HTMLImageElement) {
      this.src = generateDefaultAvatar("radica-guest");
    };
    const ecoFooter = document.getElementById("sidebar-ecosystem-footer");
    if (ecoFooter) ecoFooter.innerHTML = ecosystemFooter(nodeOrigin());

    await checkUrlInviteHash();
    window.addEventListener("hashchange", () => checkUrlInviteHash());
    const postLink = window.location.hash;

    allCommunities = await loadCommunities();
    renderCommunities();
    renderDiscoveredPeers();
    void refreshSupporters();

    let guestSyncBusy = false;
    let guestSyncAgain = false;
    freenet.onSyncUpdate(async function guestSyncPass() {
      if (currentIdentity) return;
      if (guestSyncBusy) {
        guestSyncAgain = true;
        return;
      }
      guestSyncBusy = true;
      try {
        void refreshSupporters();
        allCommunities = await loadCommunities();
        if (activeCommunity) {
          const refreshed = allCommunities.find((c) => c.id === activeCommunity!.id);
          if (refreshed) {
            activeCommunity = refreshed;
            selectCommunity(activeCommunity, true);
          }
        }
        renderCommunities();
        renderDiscoveredPeers();
        await reloadPosts({ background: true });
      } finally {
        guestSyncBusy = false;
        if (guestSyncAgain) {
          guestSyncAgain = false;
          void guestSyncPass();
        }
      }
    });

    bootStep("Connecting to your Freenet node…");
    const connected = await freenet.connect();
    if (connected) {
      refreshTrustedBlocklists();
      void freenet.refreshLog("communities", true, true);
      void freenet.refreshLog("directory", false, true);
      void freenet.refreshLog("reports");
      freenetDot.classList.add("online");
      freenetStatusLabel.textContent = "Your node is online";
      setChatStatus(true);
    } else {
      freenetDot.classList.remove("online");
      setChatStatus(false);
      freenetStatusLabel.textContent = "Local-First Storage";
      freenetStatusLabel.title = `Freenet node unreachable: ${freenet.connectError}`;
    }
    if (postLink) void checkUrlPostHash(postLink);

    bootStep("Loading posts…");
    await reloadPosts();
    if (!timelinePosts.length && connected) {
      bootStep("Fetching new posts from the network…");
      const t0 = Date.now();
      while (!timelinePosts.length && Date.now() - t0 < 3500) await new Promise((r) => setTimeout(r, 150));
    }
    hideBoot();
    return;
  }
  document.body.classList.remove("guest-mode");
  if (guestBanner) guestBanner.hidden = true;
  currentIdentity = identity;
  if (currentIdentity.type === "local") {
    // Zero-loss backfill: ensure existing browser local-seed users have their seed backed up in the node delegate
    void import("./delegate.ts").then(async (m) => {
      const existing = await m.nodeGet("local-seed");
      const sk = localIdentityKey();
      if (!existing && sk) await m.nodePut("local-seed", sk);
    }, () => {});
  }
  freenet.setIdentity(currentIdentity);
  { const slots = loadDashboardSlots(); applyDashboardSlots(slots); paintDashboardSlotSelects(slots); } // re-read now the per-identity key is known (the anon default ran first)
  conversation.sweepBurns(); // TTL messages burn on time even in chats that stay closed
  freenet.onSyncUpdate(() => conversation.sweepBurns());
  void listsFromNode.then(() => {
    refreshTrustedBlocklists();
    scheduleRenderTimeline();
  });
  if (certShowsHost(identity.cert))
    showToast("Your Viso sign-in carries your node's address, and it is published with what you post. Sign out and sign in with Viso again to replace it with a generic one.", "warning", 15000);

  // Check if user followed an invite link hash or post permalink hash
  await checkUrlInviteHash();
  window.addEventListener("hashchange", () => checkUrlInviteHash());
  const postLink = window.location.hash; // opened after the node connects: the post may have to come from the network

  // Load Feed to check profile and following
  const myFeed = await freenet.getFeed(currentIdentity.pubkey);
  let savedProfile = myFeed.profile || null;
  if (!savedProfile) {
    const rawSaved = safeStorage.getItem(`radica_profile_${currentIdentity.pubkey}`);
    if (rawSaved) {
      try {
        savedProfile = JSON.parse(rawSaved);
      } catch {}
    }
  }
  currentProfile = savedProfile;
  if (currentProfile) {
    freenet.knownPeers[currentIdentity.pubkey] = {
      display_name: currentProfile.display_name,
      avatar_url: currentProfile.avatar_url,
    };
  }
  followingKeys = myFeed.following || [];

  // Populate UI with identity (Base58 Persona name + shortened pubkey)
  const personaBase58 = currentIdentity.personaName || personaName(currentIdentity.pubkey);
  const shortPersona = personaBase58.length > 10 ? `${personaBase58.slice(0, 10)}...` : personaBase58;
  myPubkeyBadge.textContent = `@${shortPersona}`;
  myPubkeyBadge.title = `Persona: ${personaBase58}\nPubkey: ${currentIdentity.pubkey}\nClick to manage identity`;
  sidebarName.textContent = currentProfile?.display_name || `Persona @${shortPersona}`;
  renderMyPohBadges();
  setProfileBio(sidebarBio, currentProfile?.bio, "No bio yet.");
  if (sidebarHandle) {
    const myH = freenet.handleOf(currentIdentity.pubkey);
    sidebarHandle.textContent = myH ? `@${myH}` : `@${shortPersona}`;
    sidebarHandle.title = myH ? `Handle: @${myH}\nPersona: ${personaBase58}\nClick to open my profile` : `Persona: ${personaBase58}\nClick to open my profile`;
  }
  sidebarAvatar.src = composerAvatar.src = currentProfile?.avatar_url || generateDefaultAvatar(currentIdentity.pubkey);
  sidebarAvatar.onerror = composerAvatar.onerror = function (this: HTMLImageElement) {
    this.src = generateDefaultAvatar(currentIdentity?.pubkey || "radica");
  };

  if (!isMessengerApp) {
    await updateMyPostsAndScopeCounts();
    renderFollowingList();
    renderDiscoveredPeers();
  }
  await durable.ready; // renderIdentityModal derives & caches the Freenet Mail identity from the saved alias,
  // which lives in durable storage: rendering it before this resolves poisons the cache with the "user_…" fallback
  reapplyDurablePreferences();
  refreshOpenProfileExtrasUI();
  renderIdentityModal();
  updateNotificationsBadge();
  void maybeShowWelcome();
  if (!isMessengerMode()) void refreshSupporters();
  // a post I was writing when the page closed
  const draft = safeStorage.getItem(draftKey(currentIdentity.pubkey));
  if (draft && !postCaption.value) postCaption.value = draft;

  // Announce persona to peer network and subscribe to real-time events
  freenet.announceIdentity(currentIdentity, currentProfile);
  let syncBusy = false, syncAgain = false; // passes never overlap: a slow one (decrypt + redraw) queues one rerun instead of piling up
  let roomSyncBusy = false, roomSyncAgain = false;
  function scheduleBackgroundRoomSync() {
    if (roomSyncBusy) { roomSyncAgain = true; return; }
    roomSyncBusy = true;
    void (async () => {
      try {
        await freenet.syncCommentedPosts(currentIdentity!);
        const activeRoom = chatModal.style.display !== "none" && !document.hidden && (currentChatLayout() !== "messenger" || messengerChat.isThreadVisible()) ? openRoomId() : null;
        await freenet.syncPrivateRooms(currentIdentity!, activeRoom);
        await updateNotificationsBadge();
        updateChatBadge();
      } catch (e) {
        console.warn("[Sync] Background room sync error:", e);
      } finally {
        roomSyncBusy = false;
        if (roomSyncAgain) { roomSyncAgain = false; scheduleBackgroundRoomSync(); }
      }
    })();
  }
  freenet.onSyncUpdate(async function syncPass() {
    if (syncBusy) { syncAgain = true; return; }
    syncBusy = true;
    try { await syncBody(); } finally { syncBusy = false; if (syncAgain) { syncAgain = false; void syncPass(); } }
  });
  async function syncBody() {
    // my feed can arrive from the network after startup (fresh sandbox, empty local cache): take profile and follows from it
    const mine = await freenet.getFeed(currentIdentity!.pubkey);
    if (mine.profile && (!currentProfile || (mine.profile.updated_at ?? 0) > (currentProfile.updated_at ?? 0))) {
      currentProfile = mine.profile;
      sidebarName.textContent = mine.profile.display_name;
      setProfileBio(sidebarBio, mine.profile.bio, "No bio yet.");
      if (profilePage && !profilePage.hidden) {
        document.getElementById("pp-name")!.textContent = mine.profile.display_name;
        setProfileBio(ppBio, mine.profile.bio, "No bio yet.");
      }
      if (mine.profile.avatar_url) sidebarAvatar.src = composerAvatar.src = mine.profile.avatar_url;
      freenet.knownPeers[currentIdentity!.pubkey] = { display_name: mine.profile.display_name, avatar_url: mine.profile.avatar_url };
      void freenet.announceIdentity(currentIdentity!, mine.profile);
      void updateMyPostsAndScopeCounts();
      if (welcomeModal.style.display !== "none" && !hasDefaultName()) finishWelcome(); // a returning user: their name came late
    }
    if (sidebarHandle) {
      const myH = freenet.handleOf(currentIdentity!.pubkey);
      if (myH && sidebarHandle.textContent !== `@${myH}`) {
        sidebarHandle.textContent = `@${myH}`;
        sidebarHandle.title = `Handle: @${myH}\nPersona: ${personaBase58}\nClick to open my profile`;
      }
    }
    if (!isMessengerMode()) {
      refreshOpenProfileExtrasUI();
      void refreshSupporters().then(() => renderMyPohBadges()); // the supporters wall or PoH/ante badges may have changed
    }
    if (mine.following?.length && mine.following.length !== followingKeys.length) {
      followingKeys = [...new Set([...followingKeys, ...mine.following])];
      void updateMyPostsAndScopeCounts();
    }
    const chatOpen = chatModal.style.display !== "none"; // feed, lists and posts sit behind the chat: redrawn when it closes
    if (!chatOpen) renderFollowingList(); // names and avatars of the people I follow arrive with their feeds
    await yieldToMain(); // a sync pass is many draws: let a click in between be handled and painted first
    [allCommunities, allPrivateRooms] = await Promise.all([
      loadCommunities(),
      freenet.getPrivateRooms(currentIdentity!),
    ]);
    if (activeCommunity) {
      const refreshed = allCommunities.find((c) => c.id === activeCommunity!.id);
      if (refreshed) {
        activeCommunity = refreshed;
        selectCommunity(activeCommunity, true);
      }
    }
    if (!chatOpen) {
      renderCommunities();
      renderDiscoveredPeers();
    }
    await yieldToMain();
    if (amGlobalMod()) {
      void freenet.refreshLog("reports").then(() => updateBlocklistsBadge());
    }
    await updateNotificationsBadge();
    await yieldToMain();

    // Live update open chat dialog
    if (chatModal.style.display !== "none") {
      if (!activeChatPrivateRoom && !activeChatPeer) renderChatSidebar(); // the select* below draws it itself
      if (activeChatPrivateRoom) {
        await selectPrivateRoom(activeChatPrivateRoom, true);
      } else if (activeChatPeer && currentIdentity) {
        await selectChatPeer(activeChatPeer, activeChatSecret, true); // a sync must not turn an open Secret Chat into the plain DM
      }
    }

    if (!chatOpen) await reloadPosts({ background: true });
    scheduleBackgroundRoomSync(); // slow/missing room or River lookups must never stall syncBusy or timeline updates
  }

  // Load Communities & Private Rooms in parallel
  const [comms, rooms] = await Promise.all([
    loadCommunities(),
    currentIdentity ? freenet.getPrivateRooms(currentIdentity) : Promise.resolve([]),
  ]);
  allCommunities = comms;
  allPrivateRooms = rooms;
  renderCommunities();
  if (currentIdentity) {
    updateChatBadge();
  }
  const ecoFooter = document.getElementById("sidebar-ecosystem-footer");
  if (ecoFooter) ecoFooter.innerHTML = ecosystemFooter(nodeOrigin());

  // Connect to Freenet Node
  bootStep("Connecting to your Freenet node…");
  const connected = await freenet.connect();
  if (connected) {
    // Own profile & feed first, then communities/directory/moderation, then room access & deferred profile extras.
    void freenet.syncOwnFeed(currentIdentity!);
    void freenet.refreshLog("communities", true, true);
    void freenet.refreshLog("directory", false, true);
    refreshTrustedBlocklists();
    void freenet.getPrivateRooms(currentIdentity!).then((r) => {
      allPrivateRooms = r;
      updateChatBadge();
    });
    void updateNotificationsBadge();
    setTimeout(() => {
      void freenet.refreshProfileExtras(currentIdentity!.pubkey, { force: false, urgent: false }).then(() => refreshOpenProfileExtrasUI());
    }, 1500);
    freenetDot.classList.add("online");
    freenetStatusLabel.textContent = "Your node is online";
    setChatStatus(true);
  } else {
    freenetDot.classList.remove("online");
    setChatStatus(false);
    freenetStatusLabel.textContent = "Local-First Storage";
    freenetStatusLabel.title = `Freenet node unreachable: ${freenet.connectError}`;
  }
  if (postLink) void checkUrlPostHash(postLink);

  if (isMessengerApp) {
    safeStorage.setItem(CHAT_LAYOUT_KEY, "messenger");
    setChatFullscreen(true);
    if (!isOpen(chatModal)) openChatBtn.click();
    hideBoot();
    return;
  }

  // Load Timeline (Explore by default so all posts on network are immediately visible)
  bootStep("Loading posts…");
  await reloadPosts();
  if (!timelinePosts.length && connected) {
    bootStep("Fetching new posts from the network…");
    const t0 = Date.now();
    while (!timelinePosts.length && Date.now() - t0 < 3500) await new Promise((r) => setTimeout(r, 150));
  }
  hideBoot();

  if (safeStorage.getItem("radica_open_chat_on_boot") === "1" || queryParams.get("chat") === "messenger") {
    safeStorage.removeItem("radica_open_chat_on_boot");
    safeStorage.setItem(CHAT_LAYOUT_KEY, "messenger");
    openChatBtn.click();
  }
}

init();


