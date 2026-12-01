// Post-card actions: like / dislike, comments (write, reply, edit, like, delete), post delete, moderator delete,
// the "Liked by" line and the share modal. Moved out of main.ts; initPostActions runs where the block was.
import { freenet } from "./freenet";
import { likers, type Comment, type Community, type Post, type UserIdentity } from "./types.ts";
import { compressPostImageFile } from "./avatar";
import { confirmDialog, showToast } from "./dialogs.ts";
import { dataUrlBytes, keepMedia } from "./media.ts";
import { escapeHtml, shortenKey } from "./html.ts";
import { namesToKeys, withMentionKeys } from "./mentionPicker.ts";
import { parseCommentReply, withCommentReply } from "./commentThread.ts";
import { renderComment } from "./caption.ts";
import { renderIcon } from "./icons";
import { withBusy } from "./busy.ts";
import type { WebOfTrust } from "./wot.ts";

/** main.ts state the block reads and writes: live getters/setters, the variables stay in main.ts. */
export interface PostActionsState {
  readonly activeCommunity: Community | null;
  readonly allCommunities: Community[];
  readonly currentIdentity: UserIdentity | null;
  timelinePosts: Post[];
  readonly vouchedForAll: boolean;
}

/** What the block needs from main.ts. */
export interface PostActionsDeps {
  state: PostActionsState;
  formatTimeAgo(ts: number): string;
  getAuthorDisplayName(pubkey: string): string;
  getWebOfTrust(): WebOfTrust;
  isOpen(el: HTMLElement): boolean;
  okToPublish(text: string): Promise<boolean>;
  redrawCard(postId: string): void;
  removeStagedCommentMedia(postId: string): void;
  renderCommunitiesPage(): void;
  renderSinglePostIfOpen(postId?: string): void;
  renderTimeline(): void;
  requireIdentity(action?: string): boolean;
  showMedia(root: ParentNode): void;
  updateNotificationsBadge(): unknown;
  stagedCommentMedia: Map<string, { type: "file" | "url"; file?: File; url?: string }>;
  communitiesModal: HTMLElement;
}

let S: PostActionsState;
let formatTimeAgo: PostActionsDeps["formatTimeAgo"];
let getAuthorDisplayName: PostActionsDeps["getAuthorDisplayName"];
let getWebOfTrust: PostActionsDeps["getWebOfTrust"];
let isOpen: PostActionsDeps["isOpen"];
let okToPublish: PostActionsDeps["okToPublish"];
let redrawCard: PostActionsDeps["redrawCard"];
let removeStagedCommentMedia: PostActionsDeps["removeStagedCommentMedia"];
let renderCommunitiesPage: PostActionsDeps["renderCommunitiesPage"];
let renderSinglePostIfOpen: PostActionsDeps["renderSinglePostIfOpen"];
let renderTimeline: PostActionsDeps["renderTimeline"];
let requireIdentity: PostActionsDeps["requireIdentity"];
let showMedia: PostActionsDeps["showMedia"];
let updateNotificationsBadge: PostActionsDeps["updateNotificationsBadge"];
let stagedCommentMedia: PostActionsDeps["stagedCommentMedia"];
let communitiesModal: HTMLElement;

// Share Post & Freenet Info Modal Elements (looked up in initPostActions)

let sharePostModal: HTMLElement | null;
let sharePostCloseBtn: HTMLButtonElement | null;
let sharePostDoneBtn: HTMLButtonElement | null;
let sharePostSnippet: HTMLElement | null;
let sharePostLinkInput: HTMLInputElement | null;
let sharePostCopyBtn: HTMLButtonElement | null;
let sharePostAuthor: HTMLElement | null;
let sharePostCopyAuthor: HTMLButtonElement | null;
let sharePostFeedId: HTMLElement | null;
let sharePostFreenetUri: HTMLElement | null;
let sharePostCopyFreenetUri: HTMLButtonElement | null;
let sharePostMediaRow: HTMLElement | null;
let sharePostMediaUri: HTMLElement | null;
let sharePostCopyMedia: HTMLButtonElement | null;
let sharePostNativeBtn: HTMLButtonElement | null;

function paintCommentLikeButton(btn: HTMLElement, likers: string[], isLiked: boolean) {
  btn.classList.toggle("liked", isLiked);
  const heart = renderIcon(isLiked ? "heartFilled" : "heart", { className: "icon-xs", ariaLabel: isLiked ? "Liked" : "Like" });
  const countHtml = likers.length > 0 ? `<span class="comment-like-count">${likers.length}</span>` : "";
  btn.innerHTML = `<span class="comment-heart">${heart}</span>${countHtml}`;
  const names = likers.map(getAuthorDisplayName).join(", ");
  btn.title = likers.length > 0 ? `Liked by ${names}` : "Like comment";
}

export async function toggleCommentLikeFromButton(btn: HTMLElement) {
  if (!requireIdentity("like comments") || !S.currentIdentity) return;
  const identity = S.currentIdentity;
  const { postId, author, commentKey, commentAuthor } = btn.dataset as {
    postId: string;
    author: string;
    commentKey: string;
    commentAuthor: string;
  };
  if (!postId || !author || !commentKey) return;

  const idx = S.timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? S.timelinePosts[idx] : undefined;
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
export const editingCommentsOf = (postId: string) => [...editingComments.keys()].filter((k) => k.startsWith(`${postId}|`)).join(",");

export function collapsedKeysForPost(postId: string): Set<string> {
  const prefix = `${postId}|`;
  const out = new Set<string>();
  for (const k of collapsedCommentThreads) {
    if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
  }
  return out;
}

export function commentThreadStateOf(postId: string): string {
  const r = activeCommentReply.get(postId)?.key ?? "";
  const collapsed = [...collapsedKeysForPost(postId)].sort().join(",");
  return `${r}|${collapsed}`;
}

export function commentReplyBannerHtml(postId: string): string {
  const r = activeCommentReply.get(postId);
  if (!r) return "";
  const who = escapeHtml(getAuthorDisplayName(r.author));
  const snip = r.snippet ? `: "${escapeHtml(r.snippet)}"` : "";
  return `<div class="comment-reply-banner" data-post-id="${escapeHtml(postId)}"><span class="comment-reply-banner-text">Replying to <strong>${who}</strong>${snip}</span><button type="button" class="comment-reply-cancel" data-post-id="${escapeHtml(postId)}" title="Cancel reply" aria-label="Cancel reply">✕</button></div>`;
}

export function commentEditBtnHtml(post: Pick<Post, "id" | "author">, commKey: string): string {
  return `<button type="button" class="comment-edit-btn" data-post-id="${escapeHtml(post.id)}" data-author="${escapeHtml(post.author)}" data-key="${escapeHtml(commKey)}" title="Edit my comment" aria-label="Edit my comment">${renderIcon("edit", { className: "icon-xs" })}</button>`;
}

/** The editor in place of a comment's text, while I edit it; undefined otherwise. */
export function commentEditorHtml(post: Post, commKey: string): string | undefined {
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

export async function deleteCommentFromCard(btn: HTMLElement) {
  if (!S.currentIdentity || !(await confirmDialog("Delete this comment?", { danger: true }))) return;
  const { postId, author, key } = btn.dataset as { postId: string; author: string; key: string };
  const idx = S.timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? S.timelinePosts[idx] : undefined;
  const old = post?.comments[key];
  if (post && old) {
    // ponytail: clone post in timelinePosts so freenet.feedCache is not mutated before freenet.deleteComment reads old.text
    S.timelinePosts[idx] = { ...post, comments: { ...post.comments, [key]: { ...old, text: "" } } };
    renderTimeline();
    renderSinglePostIfOpen(postId);
  }
  const ok = await freenet.deleteComment(S.currentIdentity, author, postId, key).catch(() => false);
  if (!ok) {
    showToast("Could not delete the comment.", "error");
    if (post && old && idx !== -1) {
      S.timelinePosts[idx] = post;
      renderTimeline();
      renderSinglePostIfOpen(postId);
    }
  }
}

export async function modDeleteFromCard(btn: HTMLElement) {
  const commId = btn.dataset.commId || S.activeCommunity?.id;
  const targetComm = S.allCommunities.find((c) => c.id === commId) || S.activeCommunity;
  if (!S.currentIdentity || !targetComm) return;
  const postId = btn.dataset.postId!;
  const author = btn.dataset.author!;
  if (!(await confirmDialog(`Moderator Action: Remove this post from r/${targetComm.slug}?`, { danger: true }))) return;

  const res = await freenet.modDeletePost(S.currentIdentity, targetComm.id, postId, author);
  showToast(res.msg, res.success ? "info" : "error");
  if (res.success) {
    if (!targetComm.deleted_post_ids.includes(postId)) {
      targetComm.deleted_post_ids.push(postId);
    }
    renderTimeline();
    renderSinglePostIfOpen(postId);
  }
}

export async function deletePostFromCard(btn: HTMLElement) {
  const postId = btn.dataset.postId!;
  if (!(await confirmDialog("Are you sure you want to delete this post from Freenet?", { danger: true }))) return;
  if (!S.currentIdentity) return;

  const prev = [...S.timelinePosts];
  S.timelinePosts = S.timelinePosts.filter((p) => p.id !== postId);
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

  freenet.deletePost(S.currentIdentity, postId).catch((err) => {
    console.error("Failed to delete post:", err);
    showToast("Could not delete post from Freenet.", "error");
    S.timelinePosts = prev;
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

export async function toggleLikeFromCard(target: HTMLElement) {
  if (!requireIdentity("like posts") || !S.currentIdentity) return;
  const postId = target.dataset.postId!;
  const author = target.dataset.author!;
  const identity = S.currentIdentity;

  const idx = S.timelinePosts.findIndex((p) => p.id === postId);
  if (idx === -1) return;
  const post = S.timelinePosts[idx];

  const currentlyLiked = !!post.likes?.[identity.pubkey]?.liked;
  const newLiked = !currentlyLiked;
  // ponytail: clone post in timelinePosts so freenet.feedCache is not mutated before freenet.toggleLike reads current liked state
  const optimisticPost: Post = { ...post, likes: { ...post.likes, [identity.pubkey]: { liked: newLiked, ts: Date.now(), sig: "" } } };
  S.timelinePosts[idx] = optimisticPost;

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
    const curIdx = S.timelinePosts.findIndex((p) => p.id === postId);
    if (curIdx !== -1) S.timelinePosts[curIdx] = post;
    paintCardLikeButtons(postId, likers(post).length, currentlyLiked);
    paintReactionsBy(post);
    updateNotificationsBadge();
    if (communitiesModal && isOpen(communitiesModal)) renderCommunitiesPage();
  });
}

export async function toggleDislikeFromCard(btn: HTMLElement) {
  if (!requireIdentity("dislike posts") || !S.currentIdentity) return;
  const postId = btn.dataset.postId!;
  const author = btn.dataset.author!;
  const identity = S.currentIdentity;

  const curDislikers = freenet.postDislikers(author, postId);
  const currentlyDisliked = curDislikers.includes(identity.pubkey);
  const newDisliked = !currentlyDisliked;

  const idx = S.timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? S.timelinePosts[idx] : undefined;

  // Mutual exclusivity: if disliking, remove any existing like
  const currentlyLiked = !!post?.likes?.[identity.pubkey]?.liked;
  let optimisticPost = post;
  if (newDisliked && currentlyLiked && post) {
    optimisticPost = { ...post, likes: { ...post.likes, [identity.pubkey]: { liked: false, ts: Date.now(), sig: "" } } };
    S.timelinePosts[idx] = optimisticPost;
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

/** "Liked by A, B · Disliked by X": the names open the reactor's profile. */
export function reactionsByHtml(post: Post): string {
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

export async function submitCommentFromCard(target: HTMLFormElement) {
  if (!requireIdentity("comment on posts") || !S.currentIdentity) return;
  const postId = target.dataset.postId!;
  const author = target.dataset.author!;
  const input = target.querySelector(".comment-input") as HTMLTextAreaElement;
  const text = input.value.trim();
  const identity = S.currentIdentity;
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

  const idx = S.timelinePosts.findIndex((p) => p.id === postId);
  const post = idx !== -1 ? S.timelinePosts[idx] : undefined;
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
    S.timelinePosts[idx] = optimisticPost;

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

  freenet.addComment(identity, author, postId, storedText, !S.vouchedForAll).then((realComment) => {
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

let lastCommentTime = 0;
const COMMENT_COOLDOWN_MS = 1000; // 1s cooldown between comments

// Share Post & Freenet Details Modal logic
export async function openSharePostModal(postId: string, authorPubkey: string) {
  if (!sharePostModal) return;
  const post = S.timelinePosts.find((p) => p.id === postId) || (await freenet.getFeed(authorPubkey).catch(() => null))?.posts?.[postId];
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

export function initPostActions(deps: PostActionsDeps): void {
  S = deps.state;
  ({ formatTimeAgo, getAuthorDisplayName, getWebOfTrust, isOpen, okToPublish, redrawCard, removeStagedCommentMedia, renderCommunitiesPage, renderSinglePostIfOpen, renderTimeline, requireIdentity, showMedia, updateNotificationsBadge, stagedCommentMedia, communitiesModal } = deps);

  sharePostModal = document.getElementById("share-post-modal") as HTMLElement | null;
  sharePostCloseBtn = document.getElementById("share-post-close-btn") as HTMLButtonElement | null;
  sharePostDoneBtn = document.getElementById("share-post-done-btn") as HTMLButtonElement | null;
  sharePostSnippet = document.getElementById("share-post-snippet") as HTMLElement | null;
  sharePostLinkInput = document.getElementById("share-post-link-input") as HTMLInputElement | null;
  sharePostCopyBtn = document.getElementById("share-post-copy-btn") as HTMLButtonElement | null;
  sharePostAuthor = document.getElementById("share-post-author") as HTMLElement | null;
  sharePostCopyAuthor = document.getElementById("share-post-copy-author") as HTMLButtonElement | null;
  sharePostFeedId = document.getElementById("share-post-feed-id") as HTMLElement | null;
  sharePostFreenetUri = document.getElementById("share-post-freenet-uri") as HTMLElement | null;
  sharePostCopyFreenetUri = document.getElementById("share-post-copy-freenet-uri") as HTMLButtonElement | null;
  sharePostMediaRow = document.getElementById("share-post-media-row") as HTMLElement | null;
  sharePostMediaUri = document.getElementById("share-post-media-uri") as HTMLElement | null;
  sharePostCopyMedia = document.getElementById("share-post-copy-media") as HTMLButtonElement | null;
  sharePostNativeBtn = document.getElementById("share-post-native-btn") as HTMLButtonElement | null;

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
      const postObj = S.timelinePosts.find((p) => p.id === postId && (!author || p.author === author));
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
    if (!btn || !S.currentIdentity) return;
    const { postId, author, key } = btn.dataset as { postId: string; author: string; key: string };
    const ek = editKeyOf(postId, key);
    if (btn.classList.contains("comment-edit-btn")) {
      const c = S.timelinePosts.find((p) => p.id === postId && p.author === author)?.comments[key] ?? (await freenet.getFeed(author)).posts[postId]?.comments[key];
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
      const ok = await withBusy(btn, "Saving…", () => freenet.editComment(S.currentIdentity!, author, postId, key, finalText));
      if (!ok) return void showToast("Could not edit the comment.", "error");
      editingComments.delete(ek);
      const post = S.timelinePosts.find((p) => p.id === postId && p.author === author);
      if (post?.comments[key]) post.comments = { ...post.comments, [key]: { ...post.comments[key], text: finalText } };
      redrawAfterCommentEdit(postId);
    } catch (err: any) {
      showToast(`Could not edit the comment: ${err.message || err}`, "error");
    }
  });

  if (sharePostCloseBtn && sharePostModal) {
    sharePostCloseBtn.addEventListener("click", () => (sharePostModal!.style.display = "none"));
  }
  if (sharePostDoneBtn && sharePostModal) {
    sharePostDoneBtn.addEventListener("click", () => (sharePostModal!.style.display = "none"));
  }
  if (sharePostCopyBtn && sharePostLinkInput) {
    sharePostCopyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(sharePostLinkInput!.value);
        showToast("Permalink copied to clipboard!", "info");
      } catch {
        showToast("Could not copy link to clipboard.", "error");
      }
    });
  }
  if (sharePostCopyAuthor && sharePostAuthor) {
    sharePostCopyAuthor.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(sharePostAuthor!.textContent || "");
        showToast("Author pubkey copied!", "info");
      } catch {}
    });
  }
  if (sharePostCopyFreenetUri && sharePostFreenetUri) {
    sharePostCopyFreenetUri.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(sharePostFreenetUri!.textContent || "");
        showToast("Freenet URI copied!", "info");
      } catch {}
    });
  }
  if (sharePostCopyMedia && sharePostMediaUri) {
    sharePostCopyMedia.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(sharePostMediaUri!.textContent || "");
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
            url: sharePostLinkInput!.value,
          });
        } catch {}
      }
    });
  }
}
