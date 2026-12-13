// Communities logic and moderation: the sidebar list and search, the community banner, join/leave,
// the moderation panel, the create/edit dialog. Moved out of main.ts; initCommunities runs where the block was.
import { freenet } from "./freenet";
import { safeStorage } from "./storage";
import { MASK_BAD_WORDS_KEY } from "./preferences.ts";
import { maskProfanity } from "./moderation";
import { linkify } from "./caption.ts";
import { escapeHtml, safeUrl, shortenKey } from "./html.ts";
import { renderIcon } from "./icons";
import { confirmDialog, showToast } from "./dialogs.ts";
import { imeComposing } from "./messengerLogic.ts";
import { generateDefaultAvatar } from "./avatar";
import { canEditCommunity, COMMUNITY_DESC_MAX } from "./logfold";
import { findCommunities, type CommunitySort } from "./communityFinder";
import { buildPrivateRoomInviteLink, extractLinkedRoomIds, upsertLinkedRoomInDescription } from "./nativeRooms.ts";
import type { Community, Post, PostCategory, PrivateRoom, UserIdentity } from "./types.ts";

/** main.ts state the block reads and writes: live getters/setters, the variables stay in main.ts. */
export interface CommunitiesState {
  activeCommunity: Community | null;
  allCommunities: Community[];
  allPrivateRooms: PrivateRoom[];
  currentCategory: "all" | "poll" | PostCategory;
  readonly currentIdentity: UserIdentity | null;
  readonly timelinePosts: Post[];
  selectedRedditCommunity: Community | null;
}

/** What the block needs from main.ts. */
export interface CommunitiesDeps {
  state: CommunitiesState;
  amGlobalMod(): boolean;
  getAuthorAvatarUrl(pubkey: string): string;
  getAuthorDisplayName(pubkey: string): string;
  inviteLinkOf(room: PrivateRoom): Promise<string | null>;
  isJoined(c: Community): boolean;
  isOpen(el: HTMLElement): boolean;
  loadCommunities(): Promise<Community[]>;
  okToPublish(text: string): Promise<boolean>;
  openUserProfile(pubkey: string): unknown;
  renderCommunitiesPage(): void;
  renderTimeline(): void;
  requireIdentity(action?: string): boolean;
  setHtmlIfChanged(el: Element, html: string): boolean;
  commBannerDesc: HTMLElement;
  commExitBtn: HTMLButtonElement;
  commHideBtn: HTMLButtonElement;
  communitiesModal: HTMLElement;
  communityHeaderBanner: HTMLElement;
  composerCommunitySelect: HTMLSelectElement;
  postEventRoom: HTMLSelectElement;
}

let S: CommunitiesState;
let amGlobalMod: CommunitiesDeps["amGlobalMod"];
let getAuthorAvatarUrl: CommunitiesDeps["getAuthorAvatarUrl"];
let getAuthorDisplayName: CommunitiesDeps["getAuthorDisplayName"];
let inviteLinkOf: CommunitiesDeps["inviteLinkOf"];
let isJoined: CommunitiesDeps["isJoined"];
let isOpen: CommunitiesDeps["isOpen"];
let loadCommunities: CommunitiesDeps["loadCommunities"];
let okToPublish: CommunitiesDeps["okToPublish"];
let openUserProfile: CommunitiesDeps["openUserProfile"];
let renderCommunitiesPage: CommunitiesDeps["renderCommunitiesPage"];
let renderTimeline: CommunitiesDeps["renderTimeline"];
let requireIdentity: CommunitiesDeps["requireIdentity"];
let setHtmlIfChanged: CommunitiesDeps["setHtmlIfChanged"];
let commBannerDesc: HTMLElement;
let commExitBtn: HTMLButtonElement;
let commHideBtn: HTMLButtonElement;
let communitiesModal: HTMLElement;
let communityHeaderBanner: HTMLElement;
let composerCommunitySelect: HTMLSelectElement;
let postEventRoom: HTMLSelectElement;

// Elements only this block uses (looked up in initCommunities)

let communitiesList: HTMLElement;
let findCommInput: HTMLInputElement;
let commSortSelect: HTMLSelectElement;
let commBannerSlug: HTMLElement;
let commRoleBadge: HTMLElement;
let commMembersCount: HTMLElement;
let commModsCount: HTMLElement;
let commJoinBtn: HTMLButtonElement;
let commModBtn: HTMLButtonElement;
let commEditBtn: HTMLButtonElement;
let commChatBtn: HTMLButtonElement;
// community ids, this session: a chat being made, and one already made (even if linking it failed)
const chatPending = new Set<string>();
const chatDone = new Set<string>();
let commBannerName: HTMLElement;
let createCommModal: HTMLElement;
let commNameInput: HTMLInputElement;
let commDescInput: HTMLTextAreaElement;
let commLinkRoomBox: HTMLElement | null;
let commLinkRoomSelect: HTMLSelectElement | null;
let commInsertRoomBtn: HTMLButtonElement | null;
let commRequireTrustedInput: HTMLInputElement | null;
let createCommCancelBtn: HTMLButtonElement;
let createCommSaveBtn: HTMLButtonElement;
let commModModal: HTMLElement;
let modModalCommTitle: HTMLElement;
let commModsList: HTMLElement;
let addModForm: HTMLFormElement;
let addModPubkeyInput: HTMLInputElement;
let modDeletedCount: HTMLElement;
let commDeletedPostsList: HTMLElement;
let commModCloseBtn: HTMLButtonElement;

// ---- Communities Logic & Moderation ----

function selectCommunity(comm: Community | null, preserveFilter = false) {
  if (!preserveFilter) document.body.classList.remove("panel-open"); // phones: back from the panel to the community's feed
  S.activeCommunity = comm;
  if (S.activeCommunity) {
    communityHeaderBanner.style.display = "block";
    commBannerSlug.textContent = `r/${S.activeCommunity.slug}`;
    // links in the description are clickable (linkify escapes the text first)
    if (S.activeCommunity.description) commBannerDesc.innerHTML = linkify(S.activeCommunity.description);
    else commBannerDesc.textContent = "No description provided.";
    const maskBad = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
    commBannerName.textContent = maskBad ? maskProfanity(S.activeCommunity.name) : S.activeCommunity.name;
    commBannerName.style.display = S.activeCommunity.name ? "block" : "none";
    commMembersCount.textContent = S.activeCommunity.members.length.toString();
    commModsCount.textContent = S.activeCommunity.moderators.length.toString();

    const isOwner = S.currentIdentity && S.activeCommunity.creator === S.currentIdentity.pubkey;
    const isMod = S.currentIdentity && S.activeCommunity.moderators.includes(S.currentIdentity.pubkey);
    const canEdit = Boolean(S.currentIdentity && canEditCommunity(S.activeCommunity, S.currentIdentity.pubkey));
    const isMember = S.currentIdentity && S.activeCommunity.members.includes(S.currentIdentity.pubkey);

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
    syncChatButton(S.activeCommunity);
    commHideBtn.style.display = amGlobalMod() && S.activeCommunity.id !== "c_radica" ? "inline-block" : "none"; // Radica's own home cannot be hidden
    commJoinBtn.textContent = isMember ? "Joined" : "Join Community";
    commJoinBtn.className = isMember ? "btn-secondary btn-sm" : "btn-primary btn-sm";

    composerCommunitySelect.value = S.activeCommunity.id;
  } else {
    communityHeaderBanner.style.display = "none";
    composerCommunitySelect.value = "";
  }

  // Update active styling in sidebar
  document.querySelectorAll(".comm-item").forEach((el) => {
    const item = el as HTMLElement;
    if (S.activeCommunity && item.dataset.id === S.activeCommunity.id) {
      item.classList.add("active");
    } else {
      item.classList.remove("active");
    }
  });

  if (!preserveFilter) {
    // Reset category filter and ensure All Posts button is active
    S.currentCategory = "all";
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

function syncChatButton(comm: Community) {
  const busy = chatPending.has(comm.id);
  const show = busy || (comm.creator === S.currentIdentity?.pubkey && !chatDone.has(comm.id) && !extractLinkedRoomIds(comm.description).length);
  commChatBtn.style.display = show ? "inline-block" : "none";
  commChatBtn.disabled = busy;
  commChatBtn.setAttribute("aria-busy", String(busy));
  commChatBtn.textContent = busy ? "Creating..." : "Create community chat";
}

async function createCommunityChat() {
  const identity = S.currentIdentity;
  const comm = S.activeCommunity;
  if (!identity || !comm || chatPending.has(comm.id) || chatDone.has(comm.id)) return;
  const placeholder = { id: `privroom_${Date.now()}_${"0".repeat(32)}`, creator: identity.pubkey } as PrivateRoom;
  const probe = upsertLinkedRoomInDescription(comm.description, buildPrivateRoomInviteLink(placeholder, new Uint8Array(32), comm.name));
  if (probe.length > COMMUNITY_DESC_MAX) {
    showToast("No room for an invite link: shorten the description first.", "warning");
    return;
  }
  chatPending.add(comm.id);
  syncChatButton(comm);
  let created = false;
  try {
    if (!(await confirmDialog(`Create a private group for r/${comm.slug}?\n\nIts invite link goes in the community's public description, so anyone who reads it can join.`, { okLabel: "Create chat" }))) return;
    if (S.currentIdentity?.pubkey !== identity.pubkey) return;
    const room = await freenet.createPrivateRoom(identity, comm.name, []);
    created = true;
    chatDone.add(comm.id);
    // inviteLinkOf reads with the identity on screen
    if (S.currentIdentity?.pubkey !== identity.pubkey) throw new Error("Identity changed");
    const link = await inviteLinkOf(room);
    const fresh = await freenet.getCommunity(comm.id);
    if (!link || !fresh || S.currentIdentity?.pubkey !== identity.pubkey) throw new Error("Could not link the chat");
    if (extractLinkedRoomIds(fresh.description).length) {
      showToast("This community already has a linked chat. The new group is in your chats.", "warning");
    } else {
      await freenet.updateCommunity(identity, fresh.id, fresh.name, upsertLinkedRoomInDescription(fresh.description, link), fresh.require_trusted_to_post);
      showToast("Community chat created and linked.", "info");
    }
    S.allCommunities = await loadCommunities();
    const updated = S.allCommunities.find((c) => c.id === comm.id);
    if (updated) {
      if (S.selectedRedditCommunity?.id === comm.id) S.selectedRedditCommunity = updated;
      if (S.activeCommunity?.id === comm.id) selectCommunity(updated, true);
      renderCommunities();
    }
  } catch (err: any) {
    console.error("Error creating community chat:", err);
    showToast(created ? "The group was created but not linked: link it from Edit." : err?.message || "Could not create the community chat.", "error");
  } finally {
    chatPending.delete(comm.id);
    if (S.activeCommunity) syncChatButton(S.activeCommunity);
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
    S.allCommunities = await loadCommunities();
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
  for (const p of S.timelinePosts) if (p.community_id) postsIn.set(p.community_id, (postsIn.get(p.community_id) ?? 0) + 1);
  const found = findCommunities({
    communities: S.allCommunities,
    query: findCommInput.value,
    sort: commSortSelect.value as CommunitySort,
    pinned: (c) => isJoined(c) || c.id === S.activeCommunity?.id,
    postsIn,
    limit: communityTiles,
  });
  const item = (c: Community) => `
    <div class="comm-item ${S.activeCommunity?.id === c.id ? "active" : ""}" data-id="${escapeHtml(c.id)}" title="${escapeHtml(c.name)}">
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
        selectCommunity(S.activeCommunity?.id === el.dataset.id ? null : S.allCommunities.find((c) => c.id === el.dataset.id) || null);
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

  const shown = S.allCommunities.filter((c) => isJoined(c) || c.id === S.activeCommunity?.id);

  setHtmlIfChanged(composerCommunitySelect, `
    <option value="">Everyone (public)</option>
    ${shown
      .map(
        (c) => `
      <option value="${escapeHtml(c.id)}" ${S.activeCommunity?.id === c.id ? "selected" : ""}>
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

function openModerationPanel(comm: Community) {
  if (!S.currentIdentity) return;
  moderatingCommunity = comm;
  modModalCommTitle.textContent = `r/${comm.slug} - ${comm.name}`;
  modDeletedCount.textContent = comm.deleted_post_ids.length.toString();

  commModsList.innerHTML = comm.moderators
    .map((modPk) => {
      const isOwner = modPk === comm.creator;
      const canRemove = S.currentIdentity!.pubkey === comm.creator && !isOwner;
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
      const res = await freenet.removeCommunityModerator(S.currentIdentity!, comm.id, modPk);
      showToast(res.msg, res.success ? "info" : "error");
      if (res.success) {
        S.allCommunities = await loadCommunities();
        const updated = S.allCommunities.find((c) => c.id === comm.id)!;
        if (S.activeCommunity?.id === comm.id) S.activeCommunity = updated;
        if (S.selectedRedditCommunity?.id === comm.id) S.selectedRedditCommunity = updated;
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
// Create Community Modal triggers; the same dialog edits a community (editingCommunityId set).
// The slug is never typed here: it was chosen in the search (so it is known to be free) or belongs to the community being edited.
let editingCommunityId: string | null = null;
let dialogSlug = "";
let linkedPickerRoomId: string | null = null;
let commRoomPickerSeq = 0;
let commRoomLinkSeq = 0;
/** My private groups and channels as picker options (name decrypted), for linking a room from a community or an event. */
async function myRoomEntries(identity: UserIdentity): Promise<{ id: string; label: string }[]> {
  if (S.allPrivateRooms.length === 0) {
    S.allPrivateRooms = await freenet.getPrivateRooms(identity).catch(() => []);
  }
  const myRooms = S.allPrivateRooms.filter((r) =>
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
  if (!S.currentIdentity) return;
  const seq = ++eventRoomPickerSeq;
  const entries = await myRoomEntries(S.currentIdentity);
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
  if (!S.currentIdentity) {
    commLinkRoomBox.style.display = "none";
    linkedPickerRoomId = null;
    return;
  }
  const seq = ++commRoomPickerSeq;
  commLinkRoomBox.style.display = "";
  const identity = S.currentIdentity;
  const entries = await myRoomEntries(identity);
  if (seq !== commRoomPickerSeq || S.currentIdentity?.pubkey !== identity.pubkey) return;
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

export function initCommunities(deps: CommunitiesDeps) {
  S = deps.state;
  ({
    amGlobalMod, getAuthorAvatarUrl, getAuthorDisplayName, inviteLinkOf, isJoined, isOpen, loadCommunities, okToPublish,
    openUserProfile, renderCommunitiesPage, renderTimeline, requireIdentity, setHtmlIfChanged,
    commBannerDesc, commExitBtn, commHideBtn, communitiesModal, communityHeaderBanner, composerCommunitySelect, postEventRoom,
  } = deps);

  communitiesList = document.getElementById("communities-list") as HTMLElement;
  findCommInput = document.getElementById("find-comm-input") as HTMLInputElement;
  commSortSelect = document.getElementById("comm-sort-select") as HTMLSelectElement;
  commBannerSlug = document.getElementById("comm-banner-slug") as HTMLElement;
  commRoleBadge = document.getElementById("comm-role-badge") as HTMLElement;
  commMembersCount = document.getElementById("comm-members-count") as HTMLElement;
  commModsCount = document.getElementById("comm-mods-count") as HTMLElement;
  commJoinBtn = document.getElementById("comm-join-btn") as HTMLButtonElement;
  commModBtn = document.getElementById("comm-mod-btn") as HTMLButtonElement;
  commEditBtn = document.getElementById("comm-edit-btn") as HTMLButtonElement;
  commChatBtn = document.getElementById("comm-chat-btn") as HTMLButtonElement;
  commBannerName = document.getElementById("comm-banner-name") as HTMLElement;
  createCommModal = document.getElementById("create-comm-modal") as HTMLElement;
  commNameInput = document.getElementById("comm-name-input") as HTMLInputElement;
  commDescInput = document.getElementById("comm-desc-input") as HTMLTextAreaElement;
  commLinkRoomBox = document.getElementById("comm-link-room-box") as HTMLElement | null;
  commLinkRoomSelect = document.getElementById("comm-link-room-select") as HTMLSelectElement | null;
  commInsertRoomBtn = document.getElementById("comm-insert-room-btn") as HTMLButtonElement | null;
  commRequireTrustedInput = document.getElementById("comm-require-trusted-input") as HTMLInputElement | null;
  createCommCancelBtn = document.getElementById("create-comm-cancel-btn") as HTMLButtonElement;
  createCommSaveBtn = document.getElementById("create-comm-save-btn") as HTMLButtonElement;
  commModModal = document.getElementById("comm-mod-modal") as HTMLElement;
  modModalCommTitle = document.getElementById("mod-modal-comm-title") as HTMLElement;
  commModsList = document.getElementById("comm-mods-list") as HTMLElement;
  addModForm = document.getElementById("add-mod-form") as HTMLFormElement;
  addModPubkeyInput = document.getElementById("add-mod-pubkey-input") as HTMLInputElement;
  modDeletedCount = document.getElementById("mod-deleted-count") as HTMLElement;
  commDeletedPostsList = document.getElementById("comm-deleted-posts-list") as HTMLElement;
  commModCloseBtn = document.getElementById("comm-mod-close-btn") as HTMLButtonElement;

  findCommInput.addEventListener("input", () => {
    communityTiles = COMMUNITIES_PER_PAGE;
    clearTimeout(findCommTimer);
    findCommTimer = window.setTimeout(() => renderCommunities(), 120);
  });
  findCommInput.addEventListener("keydown", (e) => {
    if (imeComposing(e)) return;
    const q = findCommInput.value.trim().toLowerCase().replace(/^r\//, "");
    if (e.key !== "Enter" || !q) return;
    if (findCommTimer) {
      clearTimeout(findCommTimer);
      findCommTimer = 0;
      renderCommunities();
    }
    // the exact name wins over the sort order ("art" opens r/art, not a busier r/party)
    const exact = S.allCommunities.find((c) => c.slug.toLowerCase() === q || c.id.toLowerCase() === q || c.name.toLowerCase() === q);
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
    if (!requireIdentity("join communities") || !S.currentIdentity || !S.activeCommunity) return;
    await freenet.toggleJoinCommunity(S.currentIdentity, S.activeCommunity.id);
    S.allCommunities = await loadCommunities();
    S.activeCommunity = S.allCommunities.find((c) => c.id === S.activeCommunity!.id) || null;
    if (S.selectedRedditCommunity && S.activeCommunity && S.selectedRedditCommunity.id === S.activeCommunity.id) {
      S.selectedRedditCommunity = S.activeCommunity;
    }
    selectCommunity(S.activeCommunity);
    renderCommunities();
  });

  // Open moderation modal button
  commModBtn.addEventListener("click", () => {
    if (S.activeCommunity) {
      openModerationPanel(S.activeCommunity);
    }
  });

  commModCloseBtn.addEventListener("click", () => {
    commModModal.style.display = "none";
  });

  // Add moderator form
  addModForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const targetComm = moderatingCommunity ?? S.activeCommunity;
    if (!S.currentIdentity || !targetComm) return;
    const modPk = addModPubkeyInput.value.trim();
    if (!modPk) return;

    const res = await freenet.addCommunityModerator(S.currentIdentity, targetComm.id, modPk);
    showToast(res.msg, res.success ? "info" : "error");
    if (res.success) {
      addModPubkeyInput.value = "";
      S.allCommunities = await loadCommunities();
      const updated = S.allCommunities.find((c) => c.id === targetComm.id)!;
      if (S.activeCommunity?.id === targetComm.id) S.activeCommunity = updated;
      if (S.selectedRedditCommunity?.id === targetComm.id) S.selectedRedditCommunity = updated;
      openModerationPanel(updated);
      renderCommunities();
    }
  });

  commLinkRoomSelect?.addEventListener("change", async () => {
    if (!S.currentIdentity || !commLinkRoomSelect) return;
    const roomId = commLinkRoomSelect.value;
    const seq = ++commRoomLinkSeq;
    if (!roomId) {
      if (linkedPickerRoomId) {
        commDescInput.value = upsertLinkedRoomInDescription(commDescInput.value, null, { replaceRoomId: linkedPickerRoomId });
        linkedPickerRoomId = null;
      }
      return;
    }
    const room = S.allPrivateRooms.find((r) => r.id === roomId);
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
    if (!S.currentIdentity || !commLinkRoomSelect) return;
    const roomId = commLinkRoomSelect.value;
    if (!roomId) {
      showToast("Select a private group or broadcast channel first.", "warning");
      return;
    }
    const room = S.allPrivateRooms.find((r) => r.id === roomId);
    if (!room) {
      showToast("Selected room not found.", "error");
      return;
    }
    commInsertRoomBtn!.disabled = true;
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
      commInsertRoomBtn!.disabled = false;
    }
  });
  commChatBtn.addEventListener("click", () => void createCommunityChat());
  commEditBtn.addEventListener("click", () => {
    if (S.activeCommunity) openCreateCommunityDialog("", "", S.activeCommunity);
  });

  createCommCancelBtn.addEventListener("click", () => {
    createCommModal.style.display = "none";
  });

  createCommSaveBtn.addEventListener("click", async () => {
    if (!S.currentIdentity) return;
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
      const room = S.allPrivateRooms.find((r) => r.id === selectedRoomId);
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
        ? await freenet.updateCommunity(S.currentIdentity, editing, name, desc, reqTrusted)
        : await freenet.createCommunity(S.currentIdentity, name, slug, desc, undefined, reqTrusted);
      S.allCommunities = await loadCommunities();
      const savedComm = S.allCommunities.find((c) => c.id === comm.id) ?? comm;
      createCommModal.style.display = "none";
      if (isOpen(communitiesModal)) {
        S.selectedRedditCommunity = savedComm;
        if (S.activeCommunity?.id === savedComm.id) {
          S.activeCommunity = savedComm;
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
}

export { selectCommunity, renderCommunities, populateEventRoomPicker, openCreateCommunityDialog, openModerationPanel };
