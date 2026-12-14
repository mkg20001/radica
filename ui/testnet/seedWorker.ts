// One step of the testnet seed (TASK-093), run in its own process by seed.ts: a persona's phase 1 or 2, or the final
// check by a reader with no identity. Radica's own client code does the work, against the node and app RADICA_WEB_URL
// names (src/nodeAddress.ts), with the store in RADICA_HOME (the native bridge below, as the terminal chat does).
// Every action first looks whether it is done already, so a re-run after a partial failure adds nothing twice.
import { shutdown } from "../cli/node-bridge.ts"; // first: the native bridge must exist before the client loads
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { freenet } from "../src/freenet.ts";
import { getIdentity } from "../src/crypto.ts";
import { safeStorage } from "../src/storage.ts";
import { solvePoW, POST_POW_BITS } from "../src/pow.ts";
import { verifyVisoPoh, type PohIssuer } from "../src/viso.ts";
import type { Post, ProfileInfo, UserIdentity } from "../src/types.ts";
import { ACTIONS, COMMUNITY, PERSONAS, communityId, personaById, personaPubkey, type PersonaId } from "./personas.ts";
import { phase1, phase2, type PostIds, type SeedAction } from "./seedPlan.ts";
import { nodeRsaPssSigner, pohAttestation } from "./poh.ts";

const FLUSH_MS = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (msg: string) => process.stderr.write(`${msg}\n`);
const pk = (id: PersonaId | string) => personaPubkey(personaById(id)!.seed);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export interface PohKeyFile {
  pkcs8Pem: string;
  issuer: PohIssuer;
}

const readPohKey = (): PohKeyFile | null => {
  const f = process.env.RADICA_TESTNET_POH_KEY;
  return f ? (JSON.parse(readFileSync(f, "utf8")) as PohKeyFile) : null;
};

/** Connect to the node RADICA_WEB_URL names (also the persona driver's, TASK-100). */
export async function connect(): Promise<void> {
  if (!(await freenet.connect())) throw new Error(`cannot reach the testnet node: ${freenet.connectError || "no answer"}`);
}

/** Send what this process wrote before it ends: feeds' queued changes and every log entry (also the persona driver's). */
export async function flush(feeds: Set<string>, logs: Set<string>): Promise<void> {
  for (const owner of feeds) await freenet.refresh(owner, true); // pushes the queued changes, then takes the merged feed
  const until = Date.now() + FLUSH_MS;
  for (const name of logs) {
    for (;;) {
      await freenet.refreshLog(name, true); // fetches the log and pushes what it misses of mine
      if (freenet.hasLoadedLog(name) && !freenet.hasUnsentLog(name)) break;
      if (Date.now() > until) throw new Error(`log ${name} was not sent within ${FLUSH_MS / 1000} s`);
      await sleep(1000);
    }
  }
}

const ownPostWith = (posts: Record<string, Post>, author: string, caption: string): Post | undefined =>
  Object.values(posts).find((p) => p.author === author && p.caption === caption);

/** Phase 1 or 2 of persona `id`; returns the post ids it made or found (`{ posts, community? }`). */
export async function runPersona(id: string, phase: 1 | 2, postIds: PostIds): Promise<{ posts: PostIds; community?: string }> {
  const persona = personaById(id);
  if (!persona) throw new Error(`unknown persona ${id}`);
  safeStorage.setItem("radica_ed25519_seed", persona.seed);
  const me = (await getIdentity()) as UserIdentity;
  if (!me || me.pubkey !== personaPubkey(persona.seed)) throw new Error("could not load the persona's identity");
  freenet.setIdentity(me);
  await connect();
  const feeds = new Set<string>([me.pubkey]);
  const logs = new Set<string>();
  await freenet.refresh(me.pubkey, true);
  // whatever this store holds of my feed goes out again (merging is idempotent): a run that ended before its changes
  // reached the node would otherwise find them here, skip them, and never send them
  await freenet.saveFeed(await freenet.getFeed(me.pubkey));

  const plan: SeedAction[] = phase === 1 ? phase1(id) : phase2(id, postIds);
  const out: { posts: PostIds; community?: string } = { posts: {} };
  for (const a of plan) {
    const tag = `${id}: phase ${phase}: ${a.kind}${"key" in a ? ` ${a.key}` : "post" in a ? ` on ${a.post}` : "target" in a ? ` ${a.target}` : ""}`;
    const done = await act(me, a, out, feeds, logs);
    say(`${tag}: ${a.kind === "hello" ? "sent if the directory lacked it" : done ? "done" : "already there"}`);
  }
  await flush(feeds, logs);
  return out;
}

/** Carry out one action unless it is done already; true when it wrote something. */
async function act(me: UserIdentity, a: SeedAction, out: { posts: PostIds; community?: string }, feeds: Set<string>, logs: Set<string>): Promise<boolean> {
  switch (a.kind) {
    case "profile": {
      const p = (await freenet.getFeed(me.pubkey)).profile;
      if (p?.display_name === a.name && p.bio === a.bio) return false;
      await freenet.updateProfile(me, a.name, a.bio, "");
      return true;
    }
    case "hello": {
      await freenet.refreshLog("directory", true);
      const profile = (await freenet.getFeed(me.pubkey)).profile as ProfileInfo | undefined;
      logs.add("directory");
      await freenet.announceIdentity(me, profile ?? null); // appends only when the directory lacks my current name
      return true;
    }
    case "handle": {
      await freenet.refreshLog("handles", true);
      if (freenet.handleOf(me.pubkey) === a.handle) return false;
      logs.add("handles");
      const res = await freenet.claimHandle(me, a.handle);
      if (!res.success) throw new Error(`claiming @${a.handle}: ${res.error}`);
      return true;
    }
    case "post":
    case "community-post": {
      const cid = a.kind === "community-post" ? a.id : undefined;
      const have = ownPostWith((await freenet.getFeed(me.pubkey)).posts, me.pubkey, a.caption);
      if (have) {
        out.posts[a.key] = have.id;
        return false;
      }
      const pow = await solvePoW(me.pubkey, Date.now(), POST_POW_BITS, "post");
      const post = await freenet.publishPost(me, "thought", a.caption, undefined, undefined, undefined, cid, false, 0, pow);
      out.posts[a.key] = post.id;
      return true;
    }
    case "poh": {
      const key = readPohKey();
      if (!key) throw new Error("RADICA_TESTNET_POH_KEY is not set: cannot attest");
      await freenet.refreshLog("poh", true);
      const mine = freenet.pohProofs().find((e) => e.author === me.pubkey)?.proof;
      if (mine && (await verifyVisoPoh(Buffer.from(mine, "hex"), me.pubkey, [key.issuer]))) return false;
      const att = pohAttestation(key.issuer.keyId, me.pubkey, new Uint8Array(randomBytes(32)), nodeRsaPssSigner(key.pkcs8Pem));
      logs.add("poh");
      await freenet.setPohProof(hex(att));
      return true;
    }
    case "community": {
      out.community = a.id;
      await freenet.refreshLog("communities", true);
      if (await freenet.getCommunity(a.id)) return false;
      logs.add("communities");
      await freenet.createCommunity(me, a.name, a.slug, a.description);
      return true;
    }
    case "join": {
      await freenet.refreshLog("communities", true);
      const c = await freenet.getCommunity(a.id);
      if (!c) throw new Error(`community ${a.id} does not exist (phase 1 of its creator did not create it)`);
      if (c.members.includes(me.pubkey)) return false;
      logs.add("communities");
      await freenet.toggleJoinCommunity(me, a.id);
      return true;
    }
    case "follow": {
      const target = pk(a.target);
      if ((await freenet.getFeed(me.pubkey)).following.includes(target)) return false;
      logs.add(`inbox/${target}`);
      await freenet.toggleFollow(me, target);
      return true;
    }
    case "comment": {
      const author = pk(a.postAuthor);
      await freenet.refresh(author, true);
      const post = (await freenet.getFeed(author)).posts[a.postId];
      if (!post) throw new Error(`post ${a.post} (${a.postId}) is not in ${a.postAuthor}'s feed`);
      if (Object.values(post.comments ?? {}).some((c) => c?.author === me.pubkey && c.text === a.text)) return false;
      feeds.add(author);
      logs.add(`inbox/${author}`);
      await freenet.addComment(me, author, a.postId, a.text);
      return true;
    }
    case "like": {
      const author = pk(a.postAuthor);
      await freenet.refresh(author, true);
      const post = (await freenet.getFeed(author)).posts[a.postId];
      if (!post) throw new Error(`post ${a.post} (${a.postId}) is not in ${a.postAuthor}'s feed`);
      if (post.likes?.[me.pubkey]?.liked) return false;
      feeds.add(author);
      if (author !== me.pubkey) logs.add(`inbox/${author}`);
      await freenet.toggleLike(me, author, a.postId);
      return true;
    }
  }
}

export interface SeedCounts {
  personas: number;
  posts: number;
  comments: number;
  likes: number;
  follows: number;
  communities: number;
  poh: number;
}

/** Read everything back as a reader with no identity (a fresh store: only what the node has counts) and check it. */
export async function runVerify(): Promise<SeedCounts> {
  await connect();
  const issuer = readPohKey()?.issuer;
  const cid = communityId(COMMUNITY.slug);
  let problems: string[] = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    problems = [];
    await Promise.all(PERSONAS.map((p) => freenet.refresh(pk(p.id), true)));
    await freenet.refreshLog("communities", true);
    await freenet.refreshLog("poh", true);
    const feeds = new Map(await Promise.all(PERSONAS.map(async (p) => [p.id, await freenet.getFeed(pk(p.id))] as const)));
    const postOf = (key: string) => {
      const spec = ACTIONS.posts.find((x) => x.key === key)!;
      return ownPostWith(feeds.get(spec.author)!.posts, pk(spec.author), spec.caption);
    };
    for (const p of PERSONAS) {
      const f = feeds.get(p.id)!;
      if (f.profile?.display_name !== p.name) problems.push(`${p.id}: profile name missing`);
    }
    for (const spec of ACTIONS.posts) {
      const post = postOf(spec.key);
      if (!post) problems.push(`post ${spec.key} missing`);
      else if (spec.community && post.community_id !== cid) problems.push(`post ${spec.key} is not in ${cid}`);
    }
    for (const [from, to] of ACTIONS.follows) if (!feeds.get(from)!.following.includes(pk(to))) problems.push(`${from} does not follow ${to}`);
    for (const c of ACTIONS.comments) {
      const post = postOf(c.post);
      if (!post || !Object.values(post.comments ?? {}).some((x) => x?.author === pk(c.by) && x.text === c.text)) problems.push(`comment by ${c.by} on ${c.post} missing`);
    }
    for (const l of ACTIONS.likes) if (!postOf(l.post)?.likes?.[pk(l.by)]?.liked) problems.push(`like by ${l.by} on ${l.post} missing`);
    const comm = await freenet.getCommunity(cid);
    if (!comm) problems.push(`community ${cid} missing`);
    else {
      if (comm.creator !== pk(COMMUNITY.creator)) problems.push(`community ${cid} has another creator`);
      for (const m of COMMUNITY.members) if (!comm.members.includes(pk(m))) problems.push(`${m} is not a member of ${cid}`);
    }
    const proofs = freenet.pohProofs();
    for (const p of PERSONAS.filter((x) => x.poh)) {
      const proof = proofs.find((e) => e.author === pk(p.id))?.proof;
      if (!proof) problems.push(`${p.id}: PoH entry missing`);
      else if (issuer && !(await verifyVisoPoh(Buffer.from(proof, "hex"), pk(p.id), [issuer]))) problems.push(`${p.id}: PoH entry does not verify with the test issuer`);
    }
    if (!problems.length) break;
    say(`verify: attempt ${attempt}: ${problems.length} missing (${problems.slice(0, 3).join("; ")}${problems.length > 3 ? "; …" : ""})`);
    if (attempt < 3) await sleep(3000);
  }
  if (problems.length) throw new Error(`the node does not have everything the seed wrote:\n  ${problems.join("\n  ")}`);
  return {
    personas: PERSONAS.length,
    posts: ACTIONS.posts.length,
    comments: ACTIONS.comments.length,
    likes: ACTIONS.likes.length,
    follows: ACTIONS.follows.length,
    communities: 1,
    poh: PERSONAS.filter((p) => p.poh).length,
  };
}

/** Run one step and end the process: the result as the last stdout line, exit 1 with the error on stderr. */
export async function workerMain(args: { persona?: string; phase?: number; posts?: string; verify?: boolean }): Promise<never> {
  let code = 0;
  try {
    let result: unknown;
    if (args.verify) result = await runVerify();
    else {
      if (args.phase !== 1 && args.phase !== 2) throw new Error("--phase must be 1 or 2");
      const postIds: PostIds = args.posts ? JSON.parse(readFileSync(args.posts, "utf8")) : {};
      result = await runPersona(args.persona!, args.phase, postIds);
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (e) {
    code = 1;
    say(`error: ${e instanceof Error ? e.message : String(e)}`);
    console.error("seed step failed:", e); // into chat.log, with the stack
  }
  await shutdown().catch(() => "");
  process.exit(code);
}
