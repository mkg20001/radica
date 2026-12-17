// Pure Vertical Video Reels helpers (TASK-006). Zero DOM dependencies so it can be unit-tested in Node.
import { videoRef } from "./video.ts";
import { parseBlobVideoRef, type BlobVideoRef } from "./videoRefs.ts";
export { parseBlobVideoRef, type BlobVideoRef };
import type { Post } from "./types.ts";
import { plainMentions, type NameOf } from "./caption.ts";


/** True when a post carries a `radica-video:` video. */
export function isVideoReelPost(post: Pick<Post, "media_uri">): boolean {
  return Boolean(videoRef(post.media_uri));
}

/**
 * Filter & sort video posts for Moments Reels mode, applying local/AI/curator moderation.
 */
export function filterVideoReels(
  posts: Post[],
  opts: {
    hiddenAuthors?: Set<string>;
    reported?: Set<string>;
    reportedMedia?: Set<string>;
    myPubkey?: string;
    following?: Set<string>;
    onlyFollowing?: boolean;
    /** Keep only this author's videos (a Tube channel); moderation still applies. */
    author?: string;
  } = {}
): Post[] {
  const me = opts.myPubkey || "";
  const out: Post[] = [];
  const seen = new Set<string>();

  for (const p of posts) {
    if (!p || !isVideoReelPost(p)) continue;
    if (opts.author && p.author !== opts.author) continue;
    const key = `${p.author}:${p.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (p.author !== me) {
      if (opts.hiddenAuthors?.has(p.author)) continue;
      if (opts.reported?.has(key)) continue;
      const mh = videoRef(p.media_uri)?.hash;
      if (mh && opts.reportedMedia?.has(mh)) continue;
    }
    if (opts.onlyFollowing && opts.following && !opts.following.has(p.author) && p.author !== me) continue;
    out.push(p);
  }

  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/** A video's title: the caption's first non-blank line as plain text, capped at 100 chars; `fallback` when empty. */
export function videoTitle(caption: string, fallback: string, nameOf?: NameOf): string {
  const line = (caption || "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  const title = plainMentions(line, nameOf).replace(/\s+/g, " ").trim();
  return title ? (title.length > 100 ? `${title.slice(0, 99)}…` : title) : fallback;
}

/** Clamp reel navigation index within `[0, total - 1]`. */
export function stepReelIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, current + delta));
}

export type MomentsBackAction = "exit-reels" | "close-moments" | "clear-stale-reels" | "none";

/** Decide what Back should do for Moments/Reels given current modal, filter, and body class state. */
export function resolveMomentsBackAction(state: {
  mediaOpen: boolean;
  filter: string;
  bodyHasReelsClass: boolean;
}): MomentsBackAction {
  const inReels = state.filter === "reels" || state.bodyHasReelsClass;
  if (state.mediaOpen && inReels) return "exit-reels";
  if (!state.mediaOpen && inReels) return "clear-stale-reels";
  if (state.mediaOpen) return "close-moments";
  return "none";
}
