// A persona's liked posts, drawn in the Likes tab of their profile.
//
// Likes are signed entries stored on the posts they target (`Post.likes`), not in the liker's own feed,
// so this node can only list the ones it holds: counted from what it sees, like commentHistory.ts. Nothing is stored.
import type { Post } from "./types.ts";

export interface LikeEntry {
  post: Post;
  ts: number;
}

/** What the reader does not want to see: posts hidden, blocked, reported or AI-held (the feed's own rules). */
export interface LikeFilters {
  hidePost?: (post: Post) => boolean;
}

/** Every post liked by `liker` in the given posts, newest like first. */
export function likesBy(posts: Iterable<Post>, liker: string, { hidePost }: LikeFilters = {}): LikeEntry[] {
  const seen = new Set<string>();
  const out: LikeEntry[] = [];
  for (const post of posts) {
    const key = `${post.author}:${post.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const like = post.likes?.[liker];
    if (!like?.liked) continue;
    if (hidePost?.(post)) continue;
    out.push({ post, ts: like.ts || post.timestamp });
  }
  return out.sort((a, b) => b.ts - a.ts || b.post.timestamp - a.post.timestamp);
}
