// TASK-127: a stale read of my own feed must not erase a post I saved (lost own record).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, commentMsg3, deleteMsg3, formatPostSignatureMessage, postMsg3 } from "../src/crypto.ts";
import { FeedStore, type FeedNetworkAdapter } from "../src/feedStore.ts";
import type { Comment, FeedState, Post, UserIdentity } from "../src/types.ts";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));
const enc = new TextEncoder();

function makeIdentity(seed: number): UserIdentity {
  const secretKey = new Uint8Array(32).fill(seed);
  const pubkey = bytesToHex(ed.getPublicKey(secretKey));
  return { pubkey, secretKey, encPub: pubkey, sign: async (m: string) => bytesToHex(await ed.signAsync(enc.encode(m), secretKey)) };
}

async function signPost(id: UserIdentity, postId: string, ts: number, caption = postId): Promise<Post> {
  const p: Post = { id: postId, author: id.pubkey, category: "thought", caption, timestamp: ts, sig: "", v: 3, comments: {}, likes: {} };
  p.sig = await id.sign(postMsg3(p));
  return p;
}

async function signLegacyPost(id: UserIdentity, postId: string, ts: number, caption: string): Promise<Post> {
  const p: Post = { id: postId, author: id.pubkey, category: "thought", caption, timestamp: ts, sig: "", comments: {}, likes: {} };
  p.sig = await id.sign(formatPostSignatureMessage(p));
  return p;
}

async function ownComment(me: UserIdentity, postId: string): Promise<Record<string, Comment>> {
  const c: Comment = { id: "c1", post_id: postId, author: me.pubkey, text: "first!", timestamp: 300, sig: "", v: 3 };
  c.sig = await me.sign(commentMsg3(me.pubkey, c));
  return { [`${me.pubkey}:c1`]: c };
}

const feedOf = (owner: string, posts: Record<string, Post>, extra: Partial<FeedState> = {}): FeedState => ({ owner, posts, following: [], ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** FeedStore over a map, `schedule` captured (never run by itself), every refresh promise tracked so `settle` is exact. */
function setup(me: UserIdentity, getText: FeedNetworkAdapter["getText"]) {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  const pushes: FeedState[] = [];
  const scheduled: Array<() => void> = [];
  const store = new FeedStore({
    storage,
    net: { getText, push: async (_id, d) => void pushes.push(JSON.parse(JSON.stringify(d))), liveAge: () => null, liveIds: () => [] },
    isConnected: () => true,
    me: () => me.pubkey,
    onPeerProfile: () => {},
    onChanged: () => {},
    yieldToMain: async () => {},
    schedule: (fn) => void scheduled.push(fn),
  });
  const runs: Promise<void>[] = [];
  const refresh = store.refresh.bind(store);
  store.refresh = (...a) => {
    const p = refresh(...a);
    runs.push(p);
    return p;
  };
  const settle = async () => {
    while (runs.length) await runs.shift();
  };
  const stored = (): FeedState => JSON.parse(storage.getItem(`freenet_feed_${me.pubkey}`)!);
  return { store, storage, pushes, scheduled, settle, stored };
}

describe("FeedStore own save vs a stale read (TASK-127)", () => {
  it("(ii) a read without the new post keeps it, schedules one refresh, and re-pushes it as a bare header", async () => {
    const me = makeIdentity(41);
    const p1 = await signPost(me, "p1", 100);
    const p2 = { ...(await signPost(me, "p2", 200)), comments: await ownComment(me, "p2") };
    const h = setup(me, async () => JSON.stringify(feedOf(me.pubkey, { p1 })));

    await h.store.saveFeed(feedOf(me.pubkey, { p1, p2 }), feedOf(me.pubkey, { p2 }));
    await h.settle();

    assert.ok(h.stored().posts.p2, "p2 lost from the stored feed");
    assert.equal(h.stored().posts.p2.sig, p2.sig);
    assert.equal(h.scheduled.length, 1);
    assert.equal(h.pushes.length, 1); // the save's own delta

    h.scheduled[0]();
    await h.settle();
    assert.equal(h.pushes.length, 2);
    const re = h.pushes[1];
    assert.deepEqual(Object.keys(re.posts), ["p2"]);
    assert.equal(re.posts.p2.sig, p2.sig);
    assert.deepEqual(re.posts.p2.comments, {});
    assert.deepEqual(re.posts.p2.likes, {});
    assert.deepEqual(re.deleted ?? {}, {});

    assert.ok((await h.store.getFeed(me.pubkey)).posts.p2);
    await h.settle();
  });

  it("(i) a GET in flight before the push, shared by the post's refresh, keeps the new post", async () => {
    const me = makeIdentity(42);
    const p1 = await signPost(me, "p1", 100);
    const p2 = await signPost(me, "p2", 200);
    let gets = 0;
    let release!: (s: string) => void;
    let inflight: Promise<string | null> | null = null;
    const stale = JSON.stringify(feedOf(me.pubkey, { p1 }));
    let released = false;
    // shares one in-flight GET per contract, like FreenetNetwork.getText's inflightGet; later reads answer stale at once
    const h = setup(me, () => {
      gets++;
      if (released) return Promise.resolve(stale);
      return (inflight ??= new Promise<string>((r) => (release = r)).finally(() => (inflight = null)));
    });

    void h.store.refresh(me.pubkey, true); // network still has {p1}
    await tick();
    assert.ok(inflight, "first GET not in flight");
    await h.store.saveFeed(feedOf(me.pubkey, { p1, p2 }), feedOf(me.pubkey, { p2 }));
    for (let i = 0; i < 50 && gets < 2; i++) await tick();
    assert.equal(gets, 2, "the post's refresh did not reach its GET");
    assert.equal(h.pushes.length, 1); // pushed, pending emptied before the shared GET answers

    released = true;
    release(stale);
    await h.settle();

    assert.ok(h.stored().posts.p2, "p2 lost from the stored feed");
    assert.ok((await h.store.getFeed(me.pubkey)).posts.p2);
    assert.ok(h.scheduled.length > 0, "p2 not re-queued"); // both refreshes that shared the GET may re-queue it: idempotent
    await h.settle();
  });

  it("a network tombstone for the post drops it and schedules nothing (no resurrection)", async () => {
    const me = makeIdentity(43);
    const p1 = await signPost(me, "p1", 100);
    const p2 = await signPost(me, "p2", 200);
    const del = { sig: await me.sign(deleteMsg3(me.pubkey, "p2")), v: 3 };
    const h = setup(me, async () => null);
    h.storage.setItem(`freenet_feed_${me.pubkey}`, JSON.stringify(feedOf(me.pubkey, { p1, p2 })));

    await h.store.takeFeed(me.pubkey, JSON.stringify(feedOf(me.pubkey, { p1 }, { deleted: { p2: del } })));

    assert.equal(h.stored().posts.p2, undefined);
    assert.ok(h.stored().posts.p1);
    assert.equal(h.stored().deleted?.p2?.sig, del.sig);
    assert.equal(h.scheduled.length, 0);
    assert.equal(h.pushes.length, 0);
  });

  it("a local post with a bad signature or another author is neither kept nor pushed", async () => {
    const me = makeIdentity(44);
    const other = makeIdentity(45);
    const p1 = await signPost(me, "p1", 100);
    const bad = { ...(await signPost(me, "p2", 200)), caption: "tampered" };
    const foreign = await signPost(other, "p3", 300);
    const p4 = await signPost(me, "p4", 400);
    const h = setup(me, async () => JSON.stringify(feedOf(me.pubkey, { p1 })));
    h.storage.setItem(`freenet_feed_${me.pubkey}`, JSON.stringify(feedOf(me.pubkey, { p1, p2: bad, p3: foreign, p4 })));

    await h.store.takeFeed(me.pubkey, JSON.stringify(feedOf(me.pubkey, { p1 })));

    const s = h.stored();
    assert.deepEqual(Object.keys(s.posts).sort(), ["p1", "p4"]);
    assert.equal(h.scheduled.length, 1);
    h.scheduled[0]();
    await h.settle();
    assert.equal(h.pushes.length, 1);
    assert.deepEqual(Object.keys(h.pushes[0].posts), ["p4"]);
  });

  it("the network's body wins for an id it has (legacy-signed vs my re-signed copy): nothing scheduled", async () => {
    const me = makeIdentity(46);
    const mine = await signPost(me, "p1", 100, "re-signed");
    const legacy = await signLegacyPost(me, "p1", 100, "legacy body");
    const h = setup(me, async () => null);
    h.storage.setItem(`freenet_feed_${me.pubkey}`, JSON.stringify(feedOf(me.pubkey, { p1: mine })));

    await h.store.takeFeed(me.pubkey, JSON.stringify(feedOf(me.pubkey, { p1: legacy })));

    const p1 = h.stored().posts.p1;
    assert.equal(p1.sig, legacy.sig);
    assert.equal(p1.caption, "legacy body");
    assert.equal(p1.v, undefined);
    assert.equal(h.scheduled.length, 0);
    assert.equal(h.pushes.length, 0);
  });
});
