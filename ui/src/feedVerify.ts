// Pure, DOM-free client-side verification for feed records (`contract/src/lib.rs` parity).
// Verifies v3 length-prefixed (`lp`) and legacy `:`-joined signatures, Viso `Cert` delegations,
// lowercase hex64 keys and 12-bit BLAKE3 PoW on v3, UTF-8 byte-length bounds, and delta sanitization.

import {
  FEED_POW_BITS,
  commentMsg3,
  deleteMsg3,
  followingMsg3,
  formatCommentSignatureMessage,
  formatDeleteSignatureMessage,
  formatFollowingSignatureMessage,
  formatLikeSignatureMessage,
  formatPostSignatureMessage,
  formatProfileSignatureMessage,
  likeMsg3,
  postMsg3,
  powBits,
  profileMsg4,
  verifyAuthorSignature,
} from "./crypto.ts";
import { isCanonicalPost } from "./feedlight.ts";
import type { Comment, FeedState, Like, Post, ProfileInfo } from "./types.ts";
import type { Cert } from "./whoiam.ts";

export type FeedVerifyFn = (msg: string, sig: string, author: string, cert?: Cert) => Promise<boolean>;

const MAX_ID = 100;
const MAX_NAME = 100;
const MAX_TEXT = 4_000;
const MAX_MEDIA = 768 * 1024;
const MAX_AVATAR = 256 * 1024;
const MAX_FOLLOWING = 5_000;
const MAX_ENC_PUB = 64;
const MAX_POST_FIELD = MAX_NAME * 2;

const LOWER_HEX64 = /^[0-9a-f]{64}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const enc = new TextEncoder();

const utf8Bytes = (s: string): number => enc.encode(s).length;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isU64 = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function optStr(v: unknown): { ok: true; val: string } | { ok: false } {
  if (v === undefined || v === null) return { ok: true, val: "" };
  if (typeof v === "string") return { ok: true, val: v };
  return { ok: false };
}

function parseOptCert(raw: unknown): { ok: true; cert?: Cert } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, cert: undefined };
  if (!isPlainObject(raw)) return { ok: false };
  if (
    typeof raw.base !== "string" ||
    typeof raw.challenge !== "string" ||
    !isU64(raw.ts) ||
    typeof raw.sig !== "string"
  ) {
    return { ok: false };
  }
  return { ok: true, cert: raw as unknown as Cert };
}

async function verifySigned(
  who: string,
  v: unknown,
  v3Msg: () => string,
  legacyMsg: () => string,
  requirePow: boolean,
  sig: unknown,
  certRaw: unknown,
  verify: FeedVerifyFn,
): Promise<boolean> {
  if (typeof sig !== "string" || !sig) return false;
  if (v !== undefined && v !== null && v !== 3) return false;
  const certRes = parseOptCert(certRaw);
  if (!certRes.ok) return false;
  if (v === 3) {
    if (!LOWER_HEX64.test(who)) return false;
    const msg = v3Msg();
    if (requirePow && powBits(msg) < FEED_POW_BITS) return false;
    return verify(msg, sig, who, certRes.cert);
  }
  return verify(legacyMsg(), sig, who, certRes.cert);
}

/** Verify a feed owner's profile record (`radica/profile/v4` for `v === 3`, or legacy `v3` message). */
export async function verifyFeedProfile(
  owner: string,
  profile: unknown,
  verify: FeedVerifyFn = verifyAuthorSignature,
): Promise<boolean> {
  if (typeof owner !== "string" || !owner) return false;
  if (!isPlainObject(profile)) return false;
  if (
    typeof profile.display_name !== "string" ||
    typeof profile.bio !== "string" ||
    typeof profile.avatar_url !== "string" ||
    !isU64(profile.updated_at)
  ) {
    return false;
  }
  if (profile.enc_pub !== undefined && typeof profile.enc_pub !== "string") return false;
  const encPub = profile.enc_pub ?? "";
  if (
    utf8Bytes(profile.display_name) > MAX_NAME ||
    utf8Bytes(profile.bio) > MAX_TEXT ||
    utf8Bytes(profile.avatar_url) > MAX_AVATAR ||
    utf8Bytes(encPub) > MAX_ENC_PUB
  ) {
    return false;
  }
  const fields = {
    display_name: profile.display_name,
    bio: profile.bio,
    avatar_url: profile.avatar_url,
    enc_pub: encPub,
    updated_at: profile.updated_at,
  };
  return verifySigned(
    owner,
    profile.v,
    () => profileMsg4(owner, fields),
    () => formatProfileSignatureMessage(owner, fields.display_name, fields.bio, fields.avatar_url, fields.enc_pub, fields.updated_at),
    false,
    profile.sig,
    profile.cert,
    verify,
  );
}

/** Verify a feed owner's signed `following` list and metadata. */
export async function verifyFeedFollowing(
  owner: string,
  state: unknown,
  verify: FeedVerifyFn = verifyAuthorSignature,
): Promise<boolean> {
  if (typeof owner !== "string" || !owner) return false;
  if (!isPlainObject(state)) return false;
  if (!Array.isArray(state.following) || state.following.length > MAX_FOLLOWING) return false;
  for (const k of state.following) {
    if (typeof k !== "string") return false;
  }
  const updatedAt = state.following_updated_at === undefined ? 0 : state.following_updated_at;
  if (!isU64(updatedAt)) return false;
  const list = state.following as string[];
  return verifySigned(
    owner,
    state.following_v,
    () => followingMsg3(owner, updatedAt, list),
    () => formatFollowingSignatureMessage(owner, updatedAt, list),
    false,
    state.following_sig,
    state.following_cert,
    verify,
  );
}

/** Verify an owner's post deletion tombstone for `postId`. */
export async function verifyFeedDeletion(
  owner: string,
  postId: string,
  del: unknown,
  verify: FeedVerifyFn = verifyAuthorSignature,
): Promise<boolean> {
  if (typeof owner !== "string" || !owner) return false;
  if (typeof postId !== "string" || utf8Bytes(postId) > MAX_ID) return false;
  if (!isPlainObject(del)) return false;
  return verifySigned(
    owner,
    del.v,
    () => deleteMsg3(owner, postId),
    () => formatDeleteSignatureMessage(owner, postId),
    false,
    del.sig,
    del.cert,
    verify,
  );
}

/** Verify a post header owned by `owner` under key `id`. Does not inspect nested comments or likes. */
export async function verifyFeedPost(
  owner: string,
  id: string,
  post: unknown,
  verify: FeedVerifyFn = verifyAuthorSignature,
): Promise<boolean> {
  if (typeof owner !== "string" || !owner || typeof id !== "string") return false;
  if (!isPlainObject(post)) return false;
  if (post.id !== id || post.author !== owner) return false;
  if (post.category !== "thought" && post.category !== "moment" && post.category !== "event") return false;
  if (typeof post.caption !== "string" || !isU64(post.timestamp)) return false;
  if (post.is_nsfw !== undefined && typeof post.is_nsfw !== "boolean") return false;

  const media = optStr(post.media_uri);
  const community = optStr(post.community_id);
  const location = optStr(post.location);
  const eventDate = optStr(post.event_date);
  if (!media.ok || !community.ok || !location.ok || !eventDate.ok) return false;

  if (
    utf8Bytes(post.id) > MAX_ID ||
    utf8Bytes(post.caption) > MAX_TEXT ||
    utf8Bytes(media.val) > MAX_MEDIA ||
    utf8Bytes(community.val) > MAX_POST_FIELD ||
    utf8Bytes(location.val) > MAX_POST_FIELD ||
    utf8Bytes(eventDate.val) > MAX_POST_FIELD
  ) {
    return false;
  }

  const fields = {
    id: post.id,
    author: post.author,
    category: post.category,
    caption: post.caption,
    media_uri: media.val,
    community_id: community.val,
    location: location.val,
    event_date: eventDate.val,
    is_nsfw: Boolean(post.is_nsfw),
    timestamp: post.timestamp,
  };
  return verifySigned(
    owner,
    post.v,
    () => postMsg3(fields),
    () => formatPostSignatureMessage(fields),
    false,
    post.sig,
    post.cert,
    verify,
  );
}

/** Verify a comment on `owner`'s post `postId` stored under `key` (`<author>:<id>`), enforcing PoW for non-owner v3 comments. */
export async function verifyFeedComment(
  owner: string,
  postId: string,
  key: string,
  comment: unknown,
  verify: FeedVerifyFn = verifyAuthorSignature,
): Promise<boolean> {
  if (typeof owner !== "string" || !owner || typeof postId !== "string" || typeof key !== "string") return false;
  if (!isPlainObject(comment)) return false;
  if (
    typeof comment.id !== "string" ||
    typeof comment.post_id !== "string" ||
    typeof comment.author !== "string" ||
    !comment.author ||
    typeof comment.text !== "string" ||
    !isU64(comment.timestamp)
  ) {
    return false;
  }
  const nonce = comment.nonce === undefined ? 0 : comment.nonce;
  if (!isU64(nonce)) return false;
  if (comment.post_id !== postId || key !== `${comment.author}:${comment.id}`) return false;
  if (utf8Bytes(comment.id) > MAX_ID || utf8Bytes(comment.text) > MAX_TEXT) return false;

  const fields = {
    id: comment.id,
    post_id: comment.post_id,
    author: comment.author,
    text: comment.text,
    timestamp: comment.timestamp,
    nonce,
  };
  return verifySigned(
    comment.author,
    comment.v,
    () => commentMsg3(owner, fields),
    () => formatCommentSignatureMessage(fields.id, fields.post_id, fields.author, fields.text, fields.timestamp),
    comment.author !== owner,
    comment.sig,
    comment.cert,
    verify,
  );
}

/** Verify a like by `liker` on `owner`'s post `postId`, enforcing PoW for non-owner v3 likes. */
export async function verifyFeedLike(
  owner: string,
  postId: string,
  liker: string,
  like: unknown,
  verify: FeedVerifyFn = verifyAuthorSignature,
): Promise<boolean> {
  if (typeof owner !== "string" || !owner || typeof postId !== "string" || typeof liker !== "string" || !liker) {
    return false;
  }
  if (!isPlainObject(like)) return false;
  if (typeof like.liked !== "boolean" || !isU64(like.ts)) return false;
  const nonce = like.nonce === undefined ? 0 : like.nonce;
  if (!isU64(nonce)) return false;

  const fields = { liked: like.liked, ts: like.ts, nonce };
  return verifySigned(
    liker,
    like.v,
    () => likeMsg3(owner, postId, liker, fields),
    () => formatLikeSignatureMessage(owner, postId, liker, fields.liked, fields.ts),
    liker !== owner,
    like.sig,
    like.cert,
    verify,
  );
}

async function sanitizeHeaderFields(
  raw: Record<string, unknown>,
  owner: string,
  verify: FeedVerifyFn,
): Promise<{
  profile?: ProfileInfo;
  following: string[];
  following_updated_at?: number;
  following_sig?: string;
  following_cert?: Cert;
  following_v?: number;
  deleted: NonNullable<FeedState["deleted"]>;
  dropped: boolean;
}> {
  let dropped = false;
  if (raw.owner !== undefined && raw.owner !== "" && raw.owner !== owner) dropped = true;

  let profile: ProfileInfo | undefined;
  if (raw.profile !== undefined && raw.profile !== null) {
    if (await verifyFeedProfile(owner, raw.profile, verify)) {
      profile = raw.profile as ProfileInfo;
    } else {
      dropped = true;
    }
  }

  let following: string[] = [];
  let following_updated_at: number | undefined;
  let following_sig: string | undefined;
  let following_cert: Cert | undefined;
  let following_v: number | undefined;

  const hasFollowingArr = Array.isArray(raw.following);
  if (raw.following !== undefined && !hasFollowingArr) {
    dropped = true;
  } else {
    const rawList = hasFollowingArr ? (raw.following as unknown[]) : [];
    const hasMeta =
      (raw.following_sig !== undefined && raw.following_sig !== "") ||
      (raw.following_updated_at !== undefined && raw.following_updated_at !== 0) ||
      (raw.following_cert !== undefined && raw.following_cert !== null) ||
      (raw.following_v !== undefined && raw.following_v !== null);

    if (rawList.length > 0 || hasMeta) {
      const candidate = hasFollowingArr ? raw : { ...raw, following: [] };
      if (await verifyFeedFollowing(owner, candidate, verify)) {
        following = [...(rawList as string[])];
        if (typeof raw.following_updated_at === "number") following_updated_at = raw.following_updated_at;
        following_sig = raw.following_sig as string;
        if (raw.following_cert !== undefined && raw.following_cert !== null) following_cert = raw.following_cert as Cert;
        if (raw.following_v !== undefined && raw.following_v !== null) following_v = raw.following_v as number;
      } else {
        dropped = true;
      }
    }
  }

  const deleted: NonNullable<FeedState["deleted"]> = {};
  if (raw.deleted !== undefined && raw.deleted !== null) {
    if (!isPlainObject(raw.deleted)) {
      dropped = true;
    } else {
      for (const [id, del] of Object.entries(raw.deleted)) {
        if (FORBIDDEN_KEYS.has(id)) {
          dropped = true;
          continue;
        }
        if (await verifyFeedDeletion(owner, id, del, verify)) {
          deleted[id] = del as NonNullable<FeedState["deleted"]>[string];
        } else {
          dropped = true;
        }
      }
    }
  }

  return { profile, following, following_updated_at, following_sig, following_cert, following_v, deleted, dropped };
}

async function sanitizePostInteractions(
  owner: string,
  postId: string,
  rawPost: Record<string, unknown>,
  verify: FeedVerifyFn,
): Promise<{ comments: Record<string, Comment>; likes: Record<string, Like>; dropped: boolean }> {
  let dropped = false;
  const comments: Record<string, Comment> = {};
  if (rawPost.comments !== undefined) {
    if (!isPlainObject(rawPost.comments)) {
      dropped = true;
    } else {
      for (const [ck, c] of Object.entries(rawPost.comments)) {
        if (FORBIDDEN_KEYS.has(ck)) {
          dropped = true;
          continue;
        }
        if (await verifyFeedComment(owner, postId, ck, c, verify)) {
          comments[ck] = c as Comment;
        } else {
          dropped = true;
        }
      }
    }
  }

  const likes: Record<string, Like> = {};
  if (rawPost.likes !== undefined) {
    if (!isPlainObject(rawPost.likes)) {
      dropped = true;
    } else {
      for (const [liker, l] of Object.entries(rawPost.likes)) {
        if (FORBIDDEN_KEYS.has(liker)) {
          dropped = true;
          continue;
        }
        if (await verifyFeedLike(owner, postId, liker, l, verify)) {
          likes[liker] = l as Like;
        } else {
          dropped = true;
        }
      }
    }
  }

  return { comments, likes, dropped };
}

function assembleFeedState(
  owner: string,
  header: Awaited<ReturnType<typeof sanitizeHeaderFields>>,
  posts: Record<string, Post>,
): FeedState {
  const out: FeedState = {
    owner,
    posts,
    following: header.following,
  };
  if (header.profile) out.profile = header.profile;
  if (header.following_sig !== undefined) {
    out.following_sig = header.following_sig;
    if (header.following_updated_at !== undefined) out.following_updated_at = header.following_updated_at;
    if (header.following_cert !== undefined) out.following_cert = header.following_cert;
    if (header.following_v !== undefined) out.following_v = header.following_v;
  }
  if (Object.keys(header.deleted).length > 0) out.deleted = header.deleted;
  return out;
}

/** Verify and clean a full `FeedState` against `owner`. Returns `dropped = true` if any record or metadata was removed or normalized. */
export async function sanitizeFeedState(
  raw: unknown,
  owner: string,
  verify: FeedVerifyFn = verifyAuthorSignature,
  opts?: { checkCanonical?: boolean },
): Promise<{ feed: FeedState; dropped: boolean }> {
  if (!isPlainObject(raw)) {
    return { feed: { owner, posts: {}, following: [] }, dropped: true };
  }
  const header = await sanitizeHeaderFields(raw, owner, verify);
  let dropped = header.dropped;
  const posts: Record<string, Post> = {};

  if (raw.posts !== undefined) {
    if (!isPlainObject(raw.posts)) {
      dropped = true;
    } else {
      for (const [id, rawPost] of Object.entries(raw.posts)) {
        if (FORBIDDEN_KEYS.has(id) || header.deleted[id]) {
          dropped = true;
          continue;
        }
        if (!(await verifyFeedPost(owner, id, rawPost, verify))) {
          dropped = true;
          continue;
        }
        const post = rawPost as Post;
        if (opts?.checkCanonical && !isCanonicalPost(post)) {
          dropped = true;
          continue;
        }
        const inter = await sanitizePostInteractions(owner, id, rawPost as Record<string, unknown>, verify);
        if (inter.dropped) dropped = true;
        posts[id] = { ...post, comments: inter.comments, likes: inter.likes };
      }
    }
  }

  return { feed: assembleFeedState(owner, header, posts), dropped };
}

/** Verify an incoming `FeedState` delta against verified `base` before `overlayFeed` runs. */
export async function sanitizeFeedDelta(
  base: FeedState,
  rawDelta: unknown,
  owner: string,
  verify: FeedVerifyFn = verifyAuthorSignature,
  opts?: { checkCanonical?: boolean },
): Promise<{ delta: FeedState; dropped: boolean }> {
  if (!isPlainObject(rawDelta)) {
    return { delta: { owner, posts: {}, following: [] }, dropped: true };
  }
  const header = await sanitizeHeaderFields(rawDelta, owner, verify);
  let dropped = header.dropped;
  const posts: Record<string, Post> = {};

  if (rawDelta.posts !== undefined) {
    if (!isPlainObject(rawDelta.posts)) {
      dropped = true;
    } else {
      for (const [id, rawPost] of Object.entries(rawDelta.posts)) {
        if (FORBIDDEN_KEYS.has(id) || base.deleted?.[id] || header.deleted[id]) {
          dropped = true;
          continue;
        }
        const existing = base.posts?.[id];
        if (existing) {
          if (!isPlainObject(rawPost)) {
            dropped = true;
            continue;
          }
          const inter = await sanitizePostInteractions(owner, id, rawPost, verify);
          if (inter.dropped) dropped = true;
          if (Object.keys(inter.comments).length > 0 || Object.keys(inter.likes).length > 0) {
            posts[id] = { ...existing, comments: inter.comments, likes: inter.likes };
          } else {
            dropped = true;
          }
          continue;
        }
        if (!(await verifyFeedPost(owner, id, rawPost, verify))) {
          dropped = true;
          continue;
        }
        const post = rawPost as Post;
        if (opts?.checkCanonical && !isCanonicalPost(post)) {
          dropped = true;
          continue;
        }
        const inter = await sanitizePostInteractions(owner, id, rawPost as Record<string, unknown>, verify);
        if (inter.dropped) dropped = true;
        posts[id] = { ...post, comments: inter.comments, likes: inter.likes };
      }
    }
  }

  return { delta: assembleFeedState(owner, header, posts), dropped };
}
