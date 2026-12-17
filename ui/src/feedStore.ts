// Stateful Feed Store managing Freenet feed contracts (`freenet_feed_<owner>`):
// throttled fetches, cryptographic verification, delta/state ingestion, worker-based light parsing, pending push/retry, and v3 feed migration.

import {
  deleteMsg3,
  followingMsg3,
  postMsg3,
  profileMsg4,
  verifyAuthorSignature,
} from "./crypto.ts";
import { lightFeedAsync, type LightFeed } from "./feedlight.ts";
import { overlayFeed } from "./feedmerge.ts";
import {
  sanitizeFeedDelta,
  sanitizeFeedState,
  verifyFeedComment,
  verifyFeedDeletion,
  verifyFeedPost,
  verifyFeedProfile,
  type FeedVerifyFn,
} from "./feedVerify.ts";
import { shouldFetch, type Change } from "./refresh.ts";
import type { Comment, FeedState, Post, ProfileInfo, UserIdentity } from "./types.ts";

export { FEED_BUDGET, FEED_SHOW, FEED_TARGET, feedBytes, oldestToFree } from "./feedsize.ts";
export { GONE_MESSAGE, whyGone, type WhyGone } from "./postGone.ts";

export interface FeedStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface FeedNetworkAdapter {
  getText(id: `feed:${string}`, urgent?: boolean): Promise<string | null>;
  push(id: `feed:${string}`, value: unknown): Promise<void>;
  liveAge(id: `feed:${string}`): number | null;
  liveIds(): string[];
}

export interface FeedStoreDeps {
  storage: FeedStorageLike;
  net: FeedNetworkAdapter;
  isConnected: () => boolean;
  me: () => string;
  onPeerProfile: (owner: string, profile: ProfileInfo) => void;
  onChanged: () => void;
  verify?: FeedVerifyFn;
  yieldToMain?: () => Promise<void>;
  lightFeed?: (raw: string, delta?: string) => Promise<LightFeed>;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => void;
}

const FEED_KEY_PREFIX = "freenet_feed_";
const V4_MIGRATION_PREFIX = "radica_feed_v4_";
const PROFILE_FALLBACK_PREFIX = "radica_profile_";

const defaultYieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));

function normalizeFeedShape(rawObj: unknown, owner: string): FeedState {
  const obj = rawObj && typeof rawObj === "object" && !Array.isArray(rawObj) ? (rawObj as Record<string, unknown>) : {};
  const out: FeedState = {
    ...(obj as Partial<FeedState>),
    owner,
    posts: obj.posts && typeof obj.posts === "object" && !Array.isArray(obj.posts) ? (obj.posts as FeedState["posts"]) : {},
    following: Array.isArray(obj.following) ? (obj.following as string[]) : [],
  };
  if (out.profile === null) delete out.profile;
  if (out.deleted === null) delete out.deleted;
  return out;
}

function isNonEmptyDelta(d: FeedState): boolean {
  return Boolean(
    d.profile ||
    d.following_sig ||
    Object.keys(d.deleted ?? {}).length ||
    Object.keys(d.posts ?? {}).length,
  );
}

export class FeedStore {
  public feedsPaused = false;

  private readonly deps: FeedStoreDeps;
  private readonly verify: FeedVerifyFn;
  private readonly yieldToMain: () => Promise<void>;
  private readonly lightFeed: (raw: string, delta?: string) => Promise<LightFeed>;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => void;

  private lastRefresh = new Map<string, number>();
  private pending = new Map<string, FeedState[]>();
  private feedCache = new Map<string, { raw: string; feed: FeedState }>();
  private verifiedRaw = new Map<string, { raw: string; canonical: boolean }>();
  private peerPostsCache = new Map<string, { raw: string; posts: Post[] }>();
  private peerFollowing = new Map<string, string[]>();
  private postTotals = new Map<string, number>();

  constructor(deps: FeedStoreDeps) {
    this.deps = deps;
    this.verify = deps.verify ?? verifyAuthorSignature;
    this.yieldToMain = deps.yieldToMain ?? defaultYieldToMain;
    this.lightFeed = deps.lightFeed ?? lightFeedAsync;
    this.now = deps.now ?? (() => Date.now());
    this.schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
  }

  public lastRefreshOf(owner: string): number {
    return this.lastRefresh.get(owner) ?? 0;
  }

  public hostedFeeds(): number {
    return this.deps.net.liveIds().filter((id) => id.startsWith("feed:")).length;
  }

  public knownPostCount(): number {
    let n = 0;
    for (const v of this.postTotals.values()) n += v;
    return n;
  }

  public followingOf(pubkey: string): string[] {
    return this.peerFollowing.get(pubkey) ?? [];
  }

  public followersOf(pubkey: string): string[] {
    return [...this.peerFollowing].filter(([k, f]) => k !== pubkey && f.includes(pubkey)).map(([k]) => k);
  }

  private async ensureVerifiedStored(
    owner: string,
    raw: string,
    checkCanonical: boolean,
  ): Promise<{ feed: FeedState; raw: string }> {
    const key = `${FEED_KEY_PREFIX}${owner}`;
    const fHit = this.feedCache.get(key);
    const vHit = this.verifiedRaw.get(owner);
    if (vHit?.raw === raw && vHit.canonical === checkCanonical) {
      const feed = fHit?.raw === raw ? fHit.feed : normalizeFeedShape(JSON.parse(raw), owner);
      return { feed, raw };
    }
    const { feed, dropped } = await sanitizeFeedState(JSON.parse(raw), owner, this.verify, { checkCanonical });
    const cleanRaw = dropped ? JSON.stringify(feed) : raw;
    if (dropped) this.deps.storage.setItem(key, cleanRaw);
    this.verifiedRaw.set(owner, { raw: cleanRaw, canonical: checkCanonical });
    return { feed, raw: cleanRaw };
  }

  /** Fetch a feed from the network into local storage, throttled unless `force` or unsent local deltas exist. */
  public async refresh(owner: string, force = false, urgent = false): Promise<void> {
    if (!this.deps.isConnected()) return;
    if (this.feedsPaused && !force && !urgent) return;
    const me = this.deps.me();
    const now = this.now();
    const last = this.lastRefresh.get(owner) ?? 0;
    const unsent = (this.pending.get(owner)?.length ?? 0) > 0;
    if (!shouldFetch({ force, sinceLast: now - last, liveAge: this.deps.net.liveAge(`feed:${owner}`), unsent })) return;
    this.lastRefresh.set(owner, now);
    let text: string | null;
    try {
      await this.pushPending(owner);
      text = await this.deps.net.getText(`feed:${owner}`, urgent || owner === me);
    } catch (e) {
      // not fetched: the next sync pass asks again (no subscription brings it otherwise), unless a newer fetch or push came in
      if (this.lastRefresh.get(owner) === now) {
        if (last) this.lastRefresh.set(owner, last);
        else this.lastRefresh.delete(owner);
      }
      console.warn("[Freenet] Could not fetch feed", owner, e);
      return;
    }
    try {
      if (text !== null) await this.takeFeed(owner, text);
    } catch (e) {
      console.warn("[Freenet] Could not fetch feed", owner, e);
    }
  }

  /** Apply a pushed state or delta notification from the node, falling back to full refresh on error. */
  public async applyChange(owner: string, c: Change): Promise<void> {
    if (owner !== this.deps.me() && !this.pending.get(owner)?.length) {
      try {
        if (c.state !== undefined) {
          this.lastRefresh.set(owner, this.now());
          return await this.takeFeed(owner, c.state);
        }
        const stored = this.deps.storage.getItem(`${FEED_KEY_PREFIX}${owner}`);
        if (c.delta && stored) {
          const base = await this.ensureVerifiedStored(owner, stored, true);
          const rawDelta = JSON.parse(c.delta);
          const { delta: cleanDelta } = await sanitizeFeedDelta(base.feed, rawDelta, owner, this.verify, { checkCanonical: true });
          const light = await this.lightFeed(base.raw, JSON.stringify(cleanDelta));
          if (light.text !== undefined) {
            this.verifiedRaw.set(owner, { raw: light.text, canonical: true });
            this.lastRefresh.set(owner, this.now());
            return await this.takeFeed(owner, light.text, light);
          }
        }
      } catch (e) {
        console.warn("[Freenet] Could not apply the change of feed", owner, e);
      }
    }
    return this.refresh(owner, true);
  }

  /** Store a feed's text, overlay unsent deltas/deletions, update caches/names, and notify listeners on change. */
  public async takeFeed(owner: string, text: string, light?: LightFeed): Promise<void> {
    await this.yieldToMain();
    const me = this.deps.me();
    const pend = this.pending.get(owner) ?? [];
    const checkCanonical = owner !== me;
    const vHit = this.verifiedRaw.get(owner);
    const verified = vHit?.raw === text && vHit.canonical === checkCanonical;

    let json = text;
    let profile: ProfileInfo | undefined;
    if (pend.length || owner === me) {
      const rawObj = JSON.parse(text);
      const feed = verified
        ? normalizeFeedShape(rawObj, owner)
        : (await sanitizeFeedState(rawObj, owner, this.verify, { checkCanonical })).feed;
      for (const d of pend) overlayFeed(feed, d);
      if (owner === me) await this.requeueLostDeletions(feed);
      this.postTotals.set(owner, Object.keys(feed.posts ?? {}).length);
      json = JSON.stringify(feed);
      this.feedCache.set(`${FEED_KEY_PREFIX}${owner}`, { raw: json, feed });
      this.verifiedRaw.set(owner, { raw: json, canonical: checkCanonical });
      profile = feed.profile;
    } else {
      if (!verified) {
        const { feed, dropped } = await sanitizeFeedState(JSON.parse(text), owner, this.verify, { checkCanonical });
        json = dropped ? JSON.stringify(feed) : text;
        this.verifiedRaw.set(owner, { raw: json, canonical: checkCanonical });
      }
      const l = json !== text || !light ? await this.lightFeed(json) : light;
      this.peerPostsCache.set(owner, { raw: json, posts: l.posts });
      this.peerFollowing.set(owner, l.following ?? []);
      this.postTotals.set(owner, l.total ?? l.posts.length);
      profile = l.profile;
    }
    const key = `${FEED_KEY_PREFIX}${owner}`;
    const same = this.deps.storage.getItem(key) === json;
    if (!same) this.deps.storage.setItem(key, json);
    if (profile) this.deps.onPeerProfile(owner, profile);
    if (!same) this.deps.onChanged();
  }

  /** Lost own records: keep and re-queue verified local deletions (so deleted posts do not resurrect) and verified local posts (so a stale read does not drop a new post) the network read lacks. */
  public async requeueLostDeletions(feed: FeedState): Promise<void> {
    const key = `${FEED_KEY_PREFIX}${feed.owner}`;
    const raw = this.deps.storage.getItem(key);
    if (!raw) return;
    const hit = this.feedCache.get(key);
    let local: FeedState;
    try {
      local = hit?.raw === raw ? hit.feed : JSON.parse(raw);
    } catch {
      return;
    }
    if (!local || typeof local !== "object") return;
    const rawDeleted = local.deleted && typeof local.deleted === "object" && !Array.isArray(local.deleted) ? local.deleted : {};
    const lost: Array<[string, NonNullable<FeedState["deleted"]>[string]]> = [];
    for (const [id, del] of Object.entries(rawDeleted)) {
      if (feed.deleted?.[id]) continue;
      if (await verifyFeedDeletion(feed.owner, id, del, this.verify)) {
        lost.push([id, del]);
      }
    }
    const rawPosts = local.posts && typeof local.posts === "object" && !Array.isArray(local.posts) ? local.posts : {};
    const posts: FeedState["posts"] = {};
    for (const [id, p] of Object.entries(rawPosts)) {
      if (feed.posts[id] || feed.deleted?.[id] || rawDeleted[id]) continue;
      // bare header: unverified local comments must not make the contract reject the whole delta
      if (await verifyFeedPost(feed.owner, id, p, this.verify)) posts[id] = { ...p, comments: {}, likes: {} };
    }
    if (!lost.length && !Object.keys(posts).length) return;
    const d: FeedState = { owner: feed.owner, posts, following: [], deleted: Object.fromEntries(lost) };
    overlayFeed(feed, d);
    this.pending.set(feed.owner, [...(this.pending.get(feed.owner) ?? []), d]);
    this.lastRefresh.delete(feed.owner);
    this.schedule(() => void this.refresh(feed.owner, true), 0);
  }

  /** Load parsed feed for `ownerPubkey`, keeping `posts` reference stable for `sizedPosts` checks while isolating `following`. */
  public async getFeed(ownerPubkey: string): Promise<FeedState> {
    const key = `${FEED_KEY_PREFIX}${ownerPubkey}`;
    const raw = this.deps.storage.getItem(key);
    if (raw) {
      try {
        const checkCanonical = ownerPubkey !== this.deps.me();
        const hit = this.feedCache.get(key);
        const vHit = this.verifiedRaw.get(ownerPubkey);
        let parsed: FeedState;
        if (hit?.raw === raw && vHit?.raw === raw && vHit.canonical === checkCanonical) {
          parsed = hit.feed;
        } else {
          const verified = await this.ensureVerifiedStored(ownerPubkey, raw, checkCanonical);
          parsed = verified.feed;
          this.feedCache.set(key, { raw: verified.raw, feed: parsed });
          this.postTotals.set(ownerPubkey, Object.keys(parsed.posts ?? {}).length);
        }
        const out: FeedState = { ...parsed, following: [...(parsed.following ?? [])] };
        if (!out.profile) {
          const profRaw = this.deps.storage.getItem(`${PROFILE_FALLBACK_PREFIX}${ownerPubkey}`);
          if (profRaw) {
            try {
              const prof = JSON.parse(profRaw);
              if (await verifyFeedProfile(ownerPubkey, prof, this.verify)) {
                out.profile = prof;
              }
            } catch {}
          }
        }
        if (out.profile) this.deps.onPeerProfile(ownerPubkey, out.profile);
        void this.refresh(ownerPubkey);
        return out;
      } catch {}
    }
    void this.refresh(ownerPubkey);
    return {
      owner: ownerPubkey,
      posts: {},
      following: [],
    };
  }

  /** Newest posts of another person's stored feed, verified and parsed off the main thread when available. */
  public async peerPosts(pubkey: string): Promise<Post[]> {
    const raw = this.deps.storage.getItem(`${FEED_KEY_PREFIX}${pubkey}`);
    void this.refresh(pubkey);
    if (!raw) return [];
    // My own feed is never checked canonically, or a reader-only filter would rewrite my stored feed (TASK-126).
    const canonical = pubkey !== this.deps.me();
    const hit = this.peerPostsCache.get(pubkey);
    const vHit = this.verifiedRaw.get(pubkey);
    if (hit?.raw === raw && vHit?.raw === raw && vHit.canonical === canonical) return hit.posts;
    let rawToUse: string;
    try {
      rawToUse = (await this.ensureVerifiedStored(pubkey, raw, canonical)).raw;
    } catch {
      return [];
    }
    const { posts, profile, total, following } = await this.lightFeed(rawToUse);
    this.peerPostsCache.set(pubkey, { raw: rawToUse, posts });
    this.peerFollowing.set(pubkey, following ?? []);
    this.postTotals.set(pubkey, total ?? posts.length);
    if (profile) this.deps.onPeerProfile(pubkey, profile);
    return posts;
  }

  /** Save `feed` locally and enqueue verified `delta` to push in background. */
  public async saveFeed(feed: FeedState, delta: FeedState = feed): Promise<void> {
    const owner = feed.owner;
    const checkCanonical = owner !== this.deps.me();
    const key = `${FEED_KEY_PREFIX}${owner}`;
    const { feed: clean } = await sanitizeFeedState(feed, owner, this.verify, { checkCanonical });
    const cleanDelta =
      delta === feed
        ? clean
        : (await sanitizeFeedState(delta, owner, this.verify, { checkCanonical })).feed;
    clean.posts = { ...clean.posts }; // new ref triggers UI `sizedPosts` check without re-parsing JSON in getFeed
    const raw = JSON.stringify(clean);
    this.deps.storage.setItem(key, raw);
    this.feedCache.set(key, { raw, feed: clean });
    this.verifiedRaw.set(owner, { raw, canonical: checkCanonical });
    this.postTotals.set(owner, Object.keys(clean.posts).length);
    if (!this.deps.isConnected()) return;
    if (isNonEmptyDelta(cleanDelta)) {
      this.pending.set(owner, [...(this.pending.get(owner) ?? []), cleanDelta]);
      void this.refresh(owner, true);
    }
  }

  private async pushPending(owner: string): Promise<void> {
    for (const d of this.pending.get(owner) ?? []) {
      try {
        await this.deps.net.push(`feed:${owner}`, d);
        this.pending.set(owner, (this.pending.get(owner) ?? []).filter((x) => x !== d));
      } catch (e) {
        console.warn("[Freenet] The network did not accept a change to feed", owner, e);
      }
    }
  }

  /** Sync own feed: on a fresh browser fetch from network first before migrating or updating `enc_pub`. */
  public async syncOwnFeed(identity: UserIdentity, opts?: { onAfterInitialFetch?: () => void }): Promise<void> {
    const feedKey = `${FEED_KEY_PREFIX}${identity.pubkey}`;
    if (!this.deps.storage.getItem(feedKey)) {
      await this.refresh(identity.pubkey, true, true);
    }
    opts?.onAfterInitialFetch?.();
    if (!this.deps.storage.getItem(feedKey)) return;
    await this.migrateOwnFeed(identity);
    const feed = await this.getFeed(identity.pubkey);
    let encPubChanged = false;
    if (feed.profile && feed.profile.enc_pub !== identity.encPub) {
      const pr = { ...feed.profile, enc_pub: identity.encPub, cert: identity.cert, updated_at: this.now(), v: 3 };
      pr.sig = await identity.sign(profileMsg4(identity.pubkey, pr));
      feed.profile = pr;
      encPubChanged = true;
    }
    const hasContent = Boolean(feed.profile) || Object.keys(feed.posts ?? {}).length > 0 || (feed.following?.length ?? 0) > 0;
    if (encPubChanged || hasContent) {
      await this.saveFeed(feed);
    }
  }

  /** One-time re-sign of own feed into length-prefixed v3 format. */
  public async migrateOwnFeed(identity: UserIdentity): Promise<void> {
    const marker = `${V4_MIGRATION_PREFIX}${identity.pubkey}`;
    if (this.deps.storage.getItem(marker)) return;
    const me = identity.pubkey;
    const feed = await this.getFeed(me);
    const posts: Record<string, Post> = {};
    for (const p of Object.values(feed.posts)) {
      if (p.author !== me) continue;
      const comments: Record<string, Comment> = {};
      for (const [k, c] of Object.entries(p.comments || {})) {
        if (await verifyFeedComment(me, p.id, k, c, this.verify)) comments[k] = c;
      }
      const post: Post = { ...p, is_nsfw: !!p.is_nsfw, comments, likes: Array.isArray(p.likes) ? {} : p.likes || {} };
      post.cert = identity.cert;
      post.v = 3;
      post.sig = await identity.sign(postMsg3(post));
      posts[p.id] = post;
    }
    feed.posts = posts;
    const now = this.now();
    if (feed.profile) {
      const pr = { ...feed.profile };
      pr.enc_pub = identity.encPub;
      pr.cert = identity.cert;
      pr.updated_at = now;
      pr.v = 3;
      pr.sig = await identity.sign(profileMsg4(me, pr));
      feed.profile = pr;
    }
    if (feed.following.length) {
      feed.following_updated_at = now;
      feed.following_cert = identity.cert;
      feed.following_v = 3;
      feed.following_sig = await identity.sign(followingMsg3(me, feed.following_updated_at, feed.following));
    }
    const deleted: FeedState["deleted"] = {};
    for (const id of Object.keys(feed.deleted || {})) {
      deleted[id] = { sig: await identity.sign(deleteMsg3(me, id)), cert: identity.cert, v: 3 };
    }
    feed.deleted = deleted;
    this.deps.storage.setItem(`${FEED_KEY_PREFIX}${me}`, JSON.stringify(feed));
    this.deps.storage.setItem(marker, "1");
  }
}
