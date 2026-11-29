// Comment response threading (TASK-022), DOM-free.
// Parent linkage rides inside signed `comment.text` as a trailing metadata line `radica-reply:<authorHex>:<commentId>`
// so `contract/src/lib.rs` requires zero schema changes and older clients simply ignore the suffix.

import type { Comment } from "./types.ts";

export const MAX_THREAD_DEPTH = 3;

const REPLY_LINE_RE = /(?:^|\n)radica-reply:([0-9a-f]{64}:[^\s]+)\s*$/;
const PARENT_KEY_RE = /^[0-9a-f]{64}:[^\s]+$/;

/** Strip trailing `radica-reply:<parentKey>` metadata from `rawText`, returning clean body text + parent key. */
export function parseCommentReply(rawText: string): { text: string; replyTo: string | null } {
  const src = rawText ?? "";
  const m = REPLY_LINE_RE.exec(src);
  if (!m) return { text: src, replyTo: null };
  return { text: src.slice(0, m.index).trimEnd(), replyTo: m[1] };
}

/** Attach (or replace) a valid `radica-reply:<parentKey>` metadata line onto `text`. */
export function withCommentReply(text: string, replyTo?: string | null): string {
  const clean = parseCommentReply(text).text.trimEnd();
  if (!replyTo || !PARENT_KEY_RE.test(replyTo)) return clean;
  return clean ? `${clean}\nradica-reply:${replyTo}` : `radica-reply:${replyTo}`;
}

export interface ThreadedComment {
  comment: Comment;
  key: string;
  body: string;
  parentKey: string | null;
  depth: number;
  children: ThreadedComment[];
  descendantCount: number;
  orphanedParent: boolean;
}

export interface FlatThreadItem {
  node: ThreadedComment;
  collapsed: boolean;
  hiddenReplies: number;
}

function wouldCreateCycle(nodeKey: string, parentKey: string, byKey: Map<string, ThreadedComment>): boolean {
  const seen = new Set<string>([nodeKey]);
  let cur: string | null = parentKey;
  while (cur) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = byKey.get(cur)?.parentKey ?? null;
  }
  return false;
}

function assignDepthAndCounts(node: ThreadedComment, depth: number): number {
  node.depth = Math.min(MAX_THREAD_DEPTH, depth);
  let descendants = 0;
  for (const child of node.children) {
    descendants += 1 + assignDepthAndCounts(child, depth + 1);
  }
  node.descendantCount = descendants;
  return descendants;
}

/** Build a chronological tree of comments, promoting orphans/cycles safely and capping visual depth at `MAX_THREAD_DEPTH`. */
export function buildCommentTree(comments: readonly Comment[]): ThreadedComment[] {
  const sorted = [...comments].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  const byKey = new Map<string, ThreadedComment>();
  const ordered: ThreadedComment[] = [];

  for (const comment of sorted) {
    const key = `${comment.author}:${comment.id}`;
    if (byKey.has(key)) continue;
    const parsed = parseCommentReply(comment.text);
    const node: ThreadedComment = {
      comment,
      key,
      body: parsed.text,
      parentKey: parsed.replyTo,
      depth: 0,
      children: [],
      descendantCount: 0,
      orphanedParent: false,
    };
    byKey.set(key, node);
    ordered.push(node);
  }

  const roots: ThreadedComment[] = [];
  for (const node of ordered) {
    const parent = node.parentKey ? byKey.get(node.parentKey) : undefined;
    if (parent && !wouldCreateCycle(node.key, node.parentKey!, byKey)) {
      parent.children.push(node);
    } else {
      node.orphanedParent = Boolean(node.parentKey);
      roots.push(node);
    }
  }

  for (const root of roots) {
    assignDepthAndCounts(root, 0);
  }
  return roots;
}

/** Depth-first flatten of threaded comments, skipping children inside `collapsedKeys`. */
export function flattenCommentTree(
  roots: readonly ThreadedComment[],
  collapsedKeys?: ReadonlySet<string>,
): FlatThreadItem[] {
  const out: FlatThreadItem[] = [];
  const walk = (nodes: readonly ThreadedComment[]) => {
    for (const node of nodes) {
      const collapsed = Boolean(collapsedKeys?.has(node.key) && node.descendantCount > 0);
      out.push({
        node,
        collapsed,
        hiddenReplies: collapsed ? node.descendantCount : 0,
      });
      if (!collapsed && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(roots);
  return out;
}
