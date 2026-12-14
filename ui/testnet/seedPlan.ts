// What each test persona does on the testnet, as a list of typed actions (TASK-093). Pure: seed.ts carries them out
// with Radica's own client calls. Phase 1 needs nothing from the others (profile, posts, PoH, the community); phase 2
// refers to other personas' posts by the ids phase 1 gave them (follows, joins, community post, comments, likes).
import { isValidHandle, RESERVED_HANDLES } from "../src/handles.ts";
import { ACTIONS, COMMUNITY, PERSONAS, communityId, personaById, type PersonaId } from "./personas.ts";

export type SeedAction =
  | { kind: "profile"; name: string; bio: string }
  | { kind: "hello"; name: string }
  | { kind: "handle"; handle: string }
  | { kind: "post"; key: string; caption: string }
  | { kind: "poh" }
  | { kind: "community"; slug: string; id: string; name: string; description: string }
  | { kind: "follow"; target: PersonaId }
  | { kind: "join"; id: string }
  | { kind: "community-post"; key: string; caption: string; id: string }
  | { kind: "comment"; post: string; postAuthor: PersonaId; postId: string; text: string }
  | { kind: "like"; post: string; postAuthor: PersonaId; postId: string };

/** Post key → post id, as phase 1 (and the community post of phase 2) reported them. */
export type PostIds = Record<string, string>;

const need = (id: string) => {
  const p = personaById(id);
  if (!p) throw new Error(`unknown persona ${id}`);
  return p;
};

/** Profile, directory hello, the @handle (the persona id), own (non-community) posts, the PoH entry if attested, the community if its creator. */
export function phase1(personaId: string): SeedAction[] {
  const p = need(personaId);
  const out: SeedAction[] = [{ kind: "profile", name: p.name, bio: p.bio }, { kind: "hello", name: p.name }, { kind: "handle", handle: p.id }];
  for (const post of ACTIONS.posts) if (post.author === p.id && !post.community) out.push({ kind: "post", key: post.key, caption: post.caption });
  if (p.poh) out.push({ kind: "poh" });
  if (COMMUNITY.creator === p.id)
    out.push({ kind: "community", slug: COMMUNITY.slug, id: communityId(COMMUNITY.slug), name: COMMUNITY.name, description: COMMUNITY.description });
  return out;
}

/** Follows, joining the community, community posts, then comments and likes on posts phase 1 made (`postIds`). */
export function phase2(personaId: string, postIds: PostIds): SeedAction[] {
  const p = need(personaId);
  const cid = communityId(COMMUNITY.slug);
  const authorOf = (key: string): PersonaId => {
    const post = ACTIONS.posts.find((x) => x.key === key);
    if (!post) throw new Error(`unknown post ${key}`);
    return post.author;
  };
  const idOf = (key: string): string => {
    const id = postIds[key];
    if (!id) throw new Error(`no id for post ${key} (phase 1 did not report it)`);
    return id;
  };
  const out: SeedAction[] = [];
  for (const [from, to] of ACTIONS.follows) if (from === p.id) out.push({ kind: "follow", target: to });
  if (COMMUNITY.members.includes(p.id)) out.push({ kind: "join", id: cid });
  for (const post of ACTIONS.posts) if (post.author === p.id && post.community) out.push({ kind: "community-post", key: post.key, caption: post.caption, id: cid });
  for (const c of ACTIONS.comments)
    if (c.by === p.id) out.push({ kind: "comment", post: c.post, postAuthor: authorOf(c.post), postId: idOf(c.post), text: c.text });
  for (const l of ACTIONS.likes) if (l.by === p.id) out.push({ kind: "like", post: l.post, postAuthor: authorOf(l.post), postId: idOf(l.post) });
  return out;
}

/** Post keys whose ids phase 2 needs (comment and like targets): every one must be a phase-1 post. */
export const phase2Targets = (): string[] => [...new Set([...ACTIONS.comments.map((c) => c.post), ...ACTIONS.likes.map((l) => l.post)])];

/** What is wrong with PERSONAS / COMMUNITY / ACTIONS; empty when they are consistent. */
export function validatePersonas(): string[] {
  const errors: string[] = [];
  const ids = PERSONAS.map((p) => p.id);
  const known = new Set<string>(ids);
  if (known.size !== ids.length) errors.push("persona ids are not unique");
  const seeds = new Set(PERSONAS.map((p) => p.seed));
  if (seeds.size !== PERSONAS.length) errors.push("persona seeds are not unique");
  for (const p of PERSONAS) if (!/^[0-9a-f]{64}$/.test(p.seed)) errors.push(`${p.id}: seed is not 32 bytes of hex`);
  for (const p of PERSONAS) if (!isValidHandle(p.id) || RESERVED_HANDLES.has(p.id)) errors.push(`${p.id}: not a claimable @handle`);
  if (!known.has(COMMUNITY.creator)) errors.push(`community creator ${COMMUNITY.creator} is not a persona`);
  for (const m of COMMUNITY.members) {
    if (!known.has(m)) errors.push(`community member ${m} is not a persona`);
    if (m === COMMUNITY.creator) errors.push(`community member ${m} is the creator`);
  }
  if (!/^[a-z0-9_]{1,40}$/.test(COMMUNITY.slug)) errors.push(`community slug ${COMMUNITY.slug} is not [a-z0-9_]`);
  const keys = ACTIONS.posts.map((p) => p.key);
  if (new Set(keys).size !== keys.length) errors.push("post keys are not unique");
  const byKey = new Map(ACTIONS.posts.map((p) => [p.key, p]));
  for (const post of ACTIONS.posts) {
    if (!known.has(post.author)) errors.push(`post ${post.key}: author ${post.author} is not a persona`);
    if (post.community && post.author !== COMMUNITY.creator && !COMMUNITY.members.includes(post.author))
      errors.push(`post ${post.key}: ${post.author} posts in the community without joining it`);
    if (!post.caption.trim()) errors.push(`post ${post.key}: empty caption`);
  }
  const follows = new Set<string>();
  for (const [from, to] of ACTIONS.follows) {
    if (!known.has(from) || !known.has(to)) errors.push(`follow ${from}→${to}: unknown persona`);
    if (from === to) errors.push(`follow ${from}→${to}: follows itself`);
    if (follows.has(`${from}>${to}`)) errors.push(`follow ${from}→${to}: listed twice`);
    follows.add(`${from}>${to}`);
  }
  for (const key of phase2Targets()) {
    const post = byKey.get(key);
    if (!post) errors.push(`comment/like target ${key} is not a post`);
    else if (post.community) errors.push(`comment/like target ${key} is a community post (phase 2 has no id for it yet)`);
  }
  for (const c of ACTIONS.comments) {
    if (!known.has(c.by)) errors.push(`comment on ${c.post}: ${c.by} is not a persona`);
    if (!c.text.trim()) errors.push(`comment by ${c.by} on ${c.post}: empty`);
  }
  const likes = new Set<string>();
  for (const l of ACTIONS.likes) {
    if (!known.has(l.by)) errors.push(`like on ${l.post}: ${l.by} is not a persona`);
    if (likes.has(`${l.by}>${l.post}`)) errors.push(`like by ${l.by} on ${l.post}: listed twice`);
    likes.add(`${l.by}>${l.post}`);
  }
  return errors;
}
