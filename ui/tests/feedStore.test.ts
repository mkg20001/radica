import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import {
  FEED_POW_BITS,
  bytesToHex,
  commentMsg3,
  deleteMsg3,
  followingMsg3,
  formatFollowingSignatureMessage,
  formatPostSignatureMessage,
  formatProfileSignatureMessage,
  grindNonce,
  postMsg3,
  powBits,
  profileMsg4,
} from "../src/crypto.ts";
import { WORKER_SRC, lightFeedAsync, lightFeedOf, type LightFeed } from "../src/feedlight.ts";
import { FeedStore, type FeedNetworkAdapter, type FeedStorageLike } from "../src/feedStore.ts";
import type { Comment, FeedState, Post, ProfileInfo, UserIdentity } from "../src/types.ts";
import { appPath, connectMessage, type Cert } from "../src/whoiam.ts";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const enc = new TextEncoder();

function makeStorage(): FeedStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

function makeIdentity(seedByte: number): UserIdentity {
  const secretKey = new Uint8Array(32).fill(seedByte);
  const pubBytes = ed.getPublicKey(secretKey);
  const pubkey = bytesToHex(pubBytes);
  return {
    pubkey,
    secretKey,
    encPub: pubkey,
    sign: async (msg: string) => bytesToHex(await ed.signAsync(enc.encode(msg), secretKey)),
  };
}

async function makeVisoIdentity(personaSeed: number, appSeed: number): Promise<UserIdentity> {
  const personaSk = new Uint8Array(32).fill(personaSeed);
  const personaPk = ed.getPublicKey(personaSk);
  const pubkey = bytesToHex(personaPk);
  const appSk = new Uint8Array(32).fill(appSeed);
  const appPk = bytesToHex(ed.getPublicKey(appSk));
  const base = `http://127.0.0.1:7509${appPath()}`;
  const challenge = `wd1.${appPk}.cafe01`;
  const ts = 1_700_000_000_000;
  const sig = bytesToHex(await ed.signAsync(connectMessage(personaPk, base, challenge, ts), personaSk));
  const cert: Cert = { base, challenge, ts, sig };
  return {
    pubkey,
    secretKey: appSk,
    type: "viso",
    cert,
    encPub: appPk,
    sign: async (msg: string) => bytesToHex(await ed.signAsync(enc.encode(msg), appSk)),
  };
}

async function signPost(id: UserIdentity, postId: string, caption: string, ts: number, overrides: Partial<Post> = {}): Promise<Post> {
  const post: Post = {
    id: postId,
    author: id.pubkey,
    category: "thought",
    caption,
    timestamp: ts,
    sig: "",
    v: 3,
    comments: {},
    likes: {},
    ...(id.cert ? { cert: id.cert } : {}),
    ...overrides,
  };
  post.sig = await id.sign(postMsg3(post));
  return post;
}

async function signLegacyPost(id: UserIdentity, postId: string, caption: string, ts: number): Promise<Post> {
  const post: Post = {
    id: postId,
    author: id.pubkey,
    category: "thought",
    caption,
    timestamp: ts,
    sig: "",
    comments: {},
    likes: {},
  };
  post.sig = await id.sign(formatPostSignatureMessage(post));
  return post;
}

async function signProfile(id: UserIdentity, displayName: string, updatedAt: number, overrides: Partial<ProfileInfo> = {}): Promise<ProfileInfo> {
  const profile: ProfileInfo = {
    display_name: displayName,
    bio: "",
    avatar_url: "",
    enc_pub: id.encPub,
    updated_at: updatedAt,
    sig: "",
    v: 3,
    ...(id.cert ? { cert: id.cert } : {}),
    ...overrides,
  };
  profile.sig = await id.sign(profileMsg4(id.pubkey, profile));
  return profile;
}

async function signFollowing(id: UserIdentity, list: string[], updatedAt: number): Promise<Pick<FeedState, "following" | "following_updated_at" | "following_sig" | "following_v" | "following_cert">> {
  return {
    following: list,
    following_updated_at: updatedAt,
    following_v: 3,
    ...(id.cert ? { following_cert: id.cert } : {}),
    following_sig: await id.sign(followingMsg3(id.pubkey, updatedAt, list)),
  };
}

describe("feedlight WORKER_SRC", () => {
  it("parses and executes standalone worker JS for profiles, canonical posts, and deltas", () => {
    const fn = new Function("self", WORKER_SRC);
    assert.equal(typeof fn, "function");
    const posted: { id: number; feed: any }[] = [];
    const selfStub: { postMessage: (msg: { id: number; feed: any }) => void; onmessage?: (e: { data: any }) => void } = {
      postMessage: (msg) => void posted.push(msg),
    };
    fn(selfStub);
    assert.equal(typeof selfStub.onmessage, "function");

    const raw = JSON.stringify({
      owner: "peer1",
      profile: { display_name: "Ivvor", avatar_url: "data:image/webp;base64,AAA", updated_at: 10, sig: "psig" },
      following: ["k1", 42],
      posts: {
        p1: { id: "p1", author: "peer1", category: "thought", caption: "hello", media_uri: `radica-media:${"ab".repeat(32)}`, timestamp: 100, sig: "s1", likes: {}, comments: {} },
        bad: { id: "bad", author: "peer1", category: "thought:hi", caption: "x", timestamp: 200, sig: "s2", likes: {}, comments: {} },
        pv: { id: "pv", author: "peer1", category: "moment", caption: "video", media_uri: `radica-video:${"aa".repeat(32)}:${"bb".repeat(32)}:${"dd".repeat(32)}`, timestamp: 50, sig: "s4", likes: {}, comments: {} },
        badv: { id: "badv", author: "peer1", category: "moment", caption: "video", media_uri: `radica-video:${"AA".repeat(32)}:${"bb".repeat(32)}`, timestamp: 60, sig: "s5", likes: {}, comments: {} },
      },
    });
    selfStub.onmessage!({ data: { id: 1, raw } });
    assert.deepEqual(posted[0].feed, lightFeedOf(raw));
    assert.deepEqual(posted[0].feed.posts.map((p: Post) => p.id), ["p1", "pv"]); // the worker's regex copy keeps video, drops malformed
    assert.equal(posted[0].feed.profile?.avatar_url, "data:image/webp;base64,AAA");
    assert.equal(posted[0].feed.profile?.display_name, "Ivvor");

    const delta = JSON.stringify({
      owner: "peer1",
      profile: { display_name: "Ivvor", avatar_url: "data:image/webp;base64,BBB", updated_at: 20, sig: "psig2" },
      posts: { p2: { id: "p2", author: "peer1", category: "thought", caption: "newer", timestamp: 300, sig: "s3", likes: {}, comments: {} } },
      following: [],
    });
    selfStub.onmessage!({ data: { id: 2, raw, delta } });
    assert.equal(posted[1].feed.profile?.avatar_url, "data:image/webp;base64,BBB");
    assert.deepEqual(posted[1].feed.posts.map((p: Post) => p.id), ["p2", "p1", "pv"]);
    assert.ok(JSON.parse(posted[1].feed.text).posts.p1);

    selfStub.onmessage!({ data: { id: 3, raw: "{oops" } });
    assert.deepEqual(posted[2].feed, { posts: [] });
  });
});

describe("FeedStore", () => {
  it("isolates returned following/top-level copies while keeping posts ref stability until saveFeed", async () => {
    const storage = makeStorage();
    const me = makeIdentity(1);
    const feed: FeedState = {
      owner: me.pubkey,
      posts: { p1: await signPost(me, "p1", "hi", 100) },
      ...(await signFollowing(me, ["peer1"], 10)),
    };
    storage.setItem(`freenet_feed_${me.pubkey}`, JSON.stringify(feed));

    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => ["feed:a"] },
      isConnected: () => false,
      me: () => me.pubkey,
      onPeerProfile: () => {},
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    assert.equal(store.hostedFeeds(), 1);
    const a = await store.getFeed(me.pubkey);
    const b = await store.getFeed(me.pubkey);
    assert.equal(a.posts, b.posts); // Preserves UI `sizedPosts` ref check between cached reads.
    a.following.push("mutated-locally");
    const c = await store.getFeed(me.pubkey);
    assert.deepEqual(c.following, ["peer1"]);

    await store.saveFeed(c);
    const d = await store.getFeed(me.pubkey);
    assert.notEqual(d.posts, b.posts); // saveFeed refreshes `posts` reference.
  });

  it("handles peer delta ingestion, fallback refresh, and profile updates", async () => {
    const storage = makeStorage();
    const me = makeIdentity(1);
    const peer = makeIdentity(2);
    const peerFeed: FeedState = {
      owner: peer.pubkey,
      profile: await signProfile(peer, "Bob", 10),
      posts: { p1: await signPost(peer, "p1", "post one", 10) },
      ...(await signFollowing(peer, [me.pubkey], 10)),
    };
    const profiles: string[] = [];
    let getTextCalls = 0;

    const net: FeedNetworkAdapter = {
      getText: async () => {
        getTextCalls++;
        return JSON.stringify(peerFeed);
      },
      push: async () => {},
      liveAge: () => null,
      liveIds: () => [],
    };
    const store = new FeedStore({
      storage,
      net,
      isConnected: () => true,
      me: () => me.pubkey,
      onPeerProfile: (_o, p) => profiles.push(p.display_name),
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    storage.setItem(`freenet_feed_${peer.pubkey}`, JSON.stringify(peerFeed));
    await store.applyChange(peer.pubkey, {
      delta: JSON.stringify({
        owner: peer.pubkey,
        posts: { p2: await signPost(peer, "p2", "post two", 20) },
        following: [],
      }),
    });
    assert.deepEqual(store.followingOf(peer.pubkey), [me.pubkey]);
    assert.deepEqual(store.followersOf(me.pubkey), [peer.pubkey]);
    assert.equal(store.knownPostCount(), 2);
    assert.deepEqual(profiles, ["Bob"]);

    // Corrupt change falls back to full refresh.
    await store.applyChange(peer.pubkey, { delta: "{invalid" });
    assert.equal(getTextCalls, 1);
  });

  it("requeues lost own deletions and syncs fresh browser feed before migrating v3", async () => {
    const storage = makeStorage();
    const me = makeIdentity(3);
    const post = await signLegacyPost(me, "p1", "hello", 100);
    const legacyProfile: ProfileInfo = {
      display_name: "Alice",
      bio: "bio",
      avatar_url: "",
      enc_pub: "old",
      updated_at: 10,
      sig: await me.sign(formatProfileSignatureMessage(me.pubkey, "Alice", "bio", "", "old", 10)),
    };
    const remoteState: FeedState = {
      owner: me.pubkey,
      profile: legacyProfile,
      posts: { p1: post },
      following: ["f1"],
      following_updated_at: 10,
      following_sig: await me.sign(formatFollowingSignatureMessage(me.pubkey, 10, ["f1"])),
    };
    const pushedDeltas: FeedState[] = [];
    const scheduled: Array<() => void> = [];

    const store = new FeedStore({
      storage,
      net: {
        getText: async () => JSON.stringify(remoteState),
        push: async (_id, d) => void pushedDeltas.push(d as FeedState),
        liveAge: () => null,
        liveIds: () => [],
      },
      isConnected: () => true,
      me: () => me.pubkey,
      onPeerProfile: () => {},
      onChanged: () => {},
      yieldToMain: async () => {},
      now: () => 5000,
      schedule: (fn) => scheduled.push(fn),
    });

    let afterInitialFetch = false;
    await store.syncOwnFeed(me, {
      onAfterInitialFetch: () => {
        afterInitialFetch = true;
      },
    });
    assert.equal(afterInitialFetch, true);
    assert.equal(storage.getItem(`radica_feed_v4_${me.pubkey}`), "1");
    const migrated = await store.getFeed(me.pubkey);
    assert.equal(migrated.profile?.enc_pub, me.encPub);
    assert.equal(migrated.posts.p1.v, 3);
    assert.ok(await ed.verifyAsync(Buffer.from(migrated.posts.p1.sig, "hex"), enc.encode(postMsg3(migrated.posts.p1)), Buffer.from(me.pubkey, "hex")));
    assert.ok(await ed.verifyAsync(Buffer.from(migrated.profile!.sig, "hex"), enc.encode(profileMsg4(me.pubkey, migrated.profile!)), Buffer.from(me.pubkey, "hex")));
    // Let saveFeed's background refresh settle before mutating storage out-of-band for requeueLostDeletions.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(pushedDeltas.length, 1);
    assert.equal(scheduled.length, 0);

    // Test requeueLostDeletions when valid local tombstone is missing in fetched state.
    const validDelSig = await me.sign(deleteMsg3(me.pubkey, "p1"));
    const withDel: FeedState = {
      owner: me.pubkey,
      posts: {},
      following: [],
      deleted: { p1: { sig: validDelSig, v: 3 } },
    };
    storage.setItem(`freenet_feed_${me.pubkey}`, JSON.stringify(withDel));
    const networkWithoutDel: FeedState = {
      owner: me.pubkey,
      posts: { p1: migrated.posts.p1 },
      following: [],
    };
    await store.takeFeed(me.pubkey, JSON.stringify(networkWithoutDel));
    assert.equal(scheduled.length, 1);
    const afterTake = JSON.parse(storage.getItem(`freenet_feed_${me.pubkey}`)!);
    assert.equal(afterTake.posts.p1, undefined);
    assert.equal(afterTake.deleted.p1.sig, validDelSig);
  });

  it("emits onPeerProfile when reading stored feeds via getFeed and peerPosts", async () => {
    const storage = makeStorage();
    const me = makeIdentity(1);
    const peer = makeIdentity(2);
    const peer2 = makeIdentity(3);
    storage.setItem(
      `freenet_feed_${peer.pubkey}`,
      JSON.stringify({
        owner: peer.pubkey,
        profile: await signProfile(peer, "Ivvor", 50, { avatar_url: "data:image/webp;base64,IVV" }),
        posts: { p1: await signPost(peer, "p1", "hi", 10) },
        following: [],
      }),
    );
    storage.setItem(
      `freenet_feed_${peer2.pubkey}`,
      JSON.stringify({
        owner: peer2.pubkey,
        profile: await signProfile(peer2, "HostFat", 60, { avatar_url: "https://example.com/a.png" }),
        posts: { p2: await signPost(peer2, "p2", "yo", 20) },
        following: [],
      }),
    );
    const seen: Record<string, string | undefined> = {};
    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => false,
      me: () => me.pubkey,
      onPeerProfile: (owner, prof) => {
        seen[owner] = prof.avatar_url;
      },
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    await store.getFeed(peer.pubkey);
    assert.equal(seen[peer.pubkey], "data:image/webp;base64,IVV");
    await store.peerPosts(peer2.pubkey);
    assert.equal(seen[peer2.pubkey], "https://example.com/a.png");
  });

  it("saveFeed enqueues and pushes a newly published delta post alongside existing feed posts", async () => {
    const storage = makeStorage();
    const me = makeIdentity(4);
    const oldPost = await signPost(me, "p_old", "existing", 100);
    const newPost = await signPost(me, "p_new", "brand new", 200);
    const feed: FeedState = {
      owner: me.pubkey,
      posts: { p_old: oldPost, p_new: newPost },
      following: [],
    };
    const pushed: Array<{ id: string; value: FeedState }> = [];
    let pushResolve!: () => void;
    const pushedDone = new Promise<void>((r) => {
      pushResolve = r;
    });

    const store = new FeedStore({
      storage,
      net: {
        getText: async () => null,
        push: async (id, value) => {
          pushed.push({ id, value: value as FeedState });
          pushResolve();
        },
        liveAge: () => null,
        liveIds: () => [],
      },
      isConnected: () => true,
      me: () => me.pubkey,
      onPeerProfile: () => {},
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    await store.saveFeed(feed, { owner: me.pubkey, posts: { p_new: newPost }, following: [] });
    await pushedDone;

    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].id, `feed:${me.pubkey}`);
    assert.deepEqual(Object.keys(pushed[0].value.posts), ["p_new"]);
    assert.equal(pushed[0].value.posts.p_new.caption, "brand new");
  });

  it("drops forged records from net.getText and scrubs tampered cold storage across getFeed, peerPosts, followingOf, knownPostCount, and onPeerProfile", async () => {
    const storage = makeStorage();
    const me = makeIdentity(5);
    const peerA = makeIdentity(6);
    const peerB = makeIdentity(7);
    const peerNet = makeIdentity(8);

    const validA = await signPost(peerA, "p_ok_a", "valid A", 100);
    const forgedA: Post = { ...validA, id: "p_bad_a", caption: "forged A", sig: "ff".repeat(64) };
    storage.setItem(
      `freenet_feed_${peerA.pubkey}`,
      JSON.stringify({
        owner: peerA.pubkey,
        profile: { display_name: "SpoofA", bio: "", avatar_url: "", updated_at: 999, sig: "ff".repeat(64), v: 3 },
        following: [me.pubkey],
        following_updated_at: 500,
        following_sig: "ff".repeat(64),
        following_v: 3,
        posts: { p_ok_a: validA, p_bad_a: forgedA },
      }),
    );

    const validB = await signPost(peerB, "p_ok_b", "valid B", 120);
    const forgedB: Post = { ...validB, id: "p_bad_b", caption: "forged B", sig: "ee".repeat(64) };
    storage.setItem(
      `freenet_feed_${peerB.pubkey}`,
      JSON.stringify({
        owner: peerB.pubkey,
        profile: { display_name: "SpoofB", bio: "", avatar_url: "", updated_at: 999, sig: "ee".repeat(64), v: 3 },
        following: [me.pubkey],
        following_updated_at: 500,
        following_sig: "ee".repeat(64),
        following_v: 3,
        posts: { p_ok_b: validB, p_bad_b: forgedB },
      }),
    );

    const validNet = await signPost(peerNet, "p_ok_net", "valid Net", 140);
    const forgedNet: Post = { ...validNet, id: "p_bad_net", caption: "forged Net", sig: "dd".repeat(64) };
    const netPayload = JSON.stringify({
      owner: peerNet.pubkey,
      profile: { display_name: "SpoofNet", bio: "", avatar_url: "", updated_at: 999, sig: "dd".repeat(64), v: 3 },
      following: [me.pubkey],
      following_updated_at: 500,
      following_sig: "dd".repeat(64),
      following_v: 3,
      posts: { p_ok_net: validNet, p_bad_net: forgedNet },
    });

    const seenProfiles: Array<{ owner: string; name: string }> = [];
    const store = new FeedStore({
      storage,
      net: {
        getText: async (id) => (id === `feed:${peerNet.pubkey}` ? netPayload : null),
        push: async () => {},
        liveAge: () => null,
        liveIds: () => [],
      },
      isConnected: () => true,
      me: () => me.pubkey,
      onPeerProfile: (owner, p) => seenProfiles.push({ owner, name: p.display_name }),
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    // Cold getFeed scrubs tampered storage and drops forged profile/following/posts
    const feedA = await store.getFeed(peerA.pubkey);
    assert.equal(feedA.profile, undefined);
    assert.deepEqual(feedA.following, []);
    assert.deepEqual(Object.keys(feedA.posts), ["p_ok_a"]);
    const scrubbedA = JSON.parse(storage.getItem(`freenet_feed_${peerA.pubkey}`)!);
    assert.equal(scrubbedA.posts.p_bad_a, undefined);
    assert.equal(scrubbedA.profile, undefined);

    // Cold peerPosts scrubs tampered storage and drops forged profile/following/posts
    const postsB = await store.peerPosts(peerB.pubkey);
    assert.deepEqual(postsB.map((p) => p.id), ["p_ok_b"]);
    assert.deepEqual(store.followingOf(peerB.pubkey), []);
    const scrubbedB = JSON.parse(storage.getItem(`freenet_feed_${peerB.pubkey}`)!);
    assert.equal(scrubbedB.posts.p_bad_b, undefined);

    // Network refresh drops forged records from net.getText
    await store.refresh(peerNet.pubkey, true);
    const postsNet = await store.peerPosts(peerNet.pubkey);
    assert.deepEqual(postsNet.map((p) => p.id), ["p_ok_net"]);
    assert.deepEqual(store.followingOf(peerNet.pubkey), []);
    assert.equal(store.knownPostCount(), 3); // 1 from peerA + 1 from peerB + 1 from peerNet
    assert.deepEqual(seenProfiles, []);
  });

  it("ignores forged applyChange delta (profile, following, deleted, post) so valid peer state stays intact", async () => {
    const storage = makeStorage();
    const me = makeIdentity(9);
    const peer = makeIdentity(10);
    const validPost = await signPost(peer, "p1", "legit caption", 100);
    const validFeed: FeedState = {
      owner: peer.pubkey,
      profile: await signProfile(peer, "RealPeer", 100),
      ...(await signFollowing(peer, [me.pubkey], 100)),
      posts: { p1: validPost },
    };
    storage.setItem(`freenet_feed_${peer.pubkey}`, JSON.stringify(validFeed));

    const seenProfiles: string[] = [];
    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => true,
      me: () => me.pubkey,
      onPeerProfile: (_o, p) => seenProfiles.push(p.display_name),
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    await store.applyChange(peer.pubkey, {
      delta: JSON.stringify({
        owner: peer.pubkey,
        profile: { display_name: "EvilPeer", bio: "", avatar_url: "", updated_at: 999_999, sig: "ff".repeat(64), v: 3 },
        following: ["cc".repeat(32)],
        following_updated_at: 999_999,
        following_sig: "ff".repeat(64),
        following_v: 3,
        deleted: { p1: { sig: "ff".repeat(64), v: 3 } },
        posts: {
          p1: { ...validPost, caption: "TAMPERED", sig: "ff".repeat(64) },
          p_forged: { ...validPost, id: "p_forged", caption: "forged post", sig: "ff".repeat(64) },
        },
      }),
    });

    const posts = await store.peerPosts(peer.pubkey);
    assert.deepEqual(posts.map((p) => p.id), ["p1"]);
    assert.equal(posts[0].caption, "legit caption");
    assert.deepEqual(store.followingOf(peer.pubkey), [me.pubkey]);
    assert.deepEqual(seenProfiles, ["RealPeer"]);
    const saved = await store.getFeed(peer.pubkey);
    assert.equal(saved.profile?.display_name, "RealPeer");
    assert.equal(saved.deleted, undefined);
  });

  it("ignores forged radica_profile_<owner> fallback and accepts genuinely signed fallback", async () => {
    const storage = makeStorage();
    const me = makeIdentity(11);
    const peer = makeIdentity(12);
    storage.setItem(
      `freenet_feed_${peer.pubkey}`,
      JSON.stringify({ owner: peer.pubkey, posts: {}, following: [] }),
    );
    storage.setItem(
      `radica_profile_${peer.pubkey}`,
      JSON.stringify({ display_name: "ForgedFallback", bio: "", avatar_url: "", updated_at: 50, sig: "ff".repeat(64), v: 3 }),
    );

    const seen: string[] = [];
    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => false,
      me: () => me.pubkey,
      onPeerProfile: (_o, p) => seen.push(p.display_name),
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    const first = await store.getFeed(peer.pubkey);
    assert.equal(first.profile, undefined);
    assert.deepEqual(seen, []);

    const signedProf = await signProfile(peer, "SignedFallback", 60);
    storage.setItem(`radica_profile_${peer.pubkey}`, JSON.stringify(signedProf));
    const second = await store.getFeed(peer.pubkey);
    assert.equal(second.profile?.display_name, "SignedFallback");
    assert.deepEqual(seen, ["SignedFallback"]);
  });

  it("ignores forged tombstones in requeueLostDeletions while requeuing valid signed tombstones", async () => {
    const storage = makeStorage();
    const me = makeIdentity(13);
    const p1 = await signPost(me, "p1", "keep me", 100);
    const p2 = await signPost(me, "p2", "delete me", 200);
    const validDelP2 = await me.sign(deleteMsg3(me.pubkey, "p2"));

    storage.setItem(
      `freenet_feed_${me.pubkey}`,
      JSON.stringify({
        owner: me.pubkey,
        posts: {},
        following: [],
        deleted: {
          p1: { sig: "ff".repeat(64), v: 3 },
          p2: { sig: validDelP2, v: 3 },
        },
      }),
    );

    const scheduled: Array<() => void> = [];
    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => false,
      me: () => me.pubkey,
      onPeerProfile: () => {},
      onChanged: () => {},
      yieldToMain: async () => {},
      schedule: (fn) => scheduled.push(fn),
    });

    await store.takeFeed(
      me.pubkey,
      JSON.stringify({ owner: me.pubkey, posts: { p1, p2 }, following: [] }),
    );

    assert.equal(scheduled.length, 1);
    const stored = JSON.parse(storage.getItem(`freenet_feed_${me.pubkey}`)!);
    assert.ok(stored.posts.p1);
    assert.equal(stored.posts.p2, undefined);
    assert.equal(stored.deleted?.p1, undefined);
    assert.equal(stored.deleted?.p2?.sig, validDelP2);
  });

  it("migrateOwnFeed keeps valid Viso-delegated comment and drops non-PoW non-owner v3 comment", async () => {
    const storage = makeStorage();
    const me = makeIdentity(14);
    const visoPeer = await makeVisoIdentity(15, 16);
    const noPowPeer = makeIdentity(17);

    const legacyPost = await signLegacyPost(me, "p1", "own post", 100);

    // Valid Viso-delegated non-owner v3 comment with 12-bit PoW
    const visoComment: Comment = {
      id: "c_viso",
      post_id: "p1",
      author: visoPeer.pubkey,
      text: "viso delegated comment",
      timestamp: 200,
      v: 3,
      cert: visoPeer.cert,
      nonce: 0,
      sig: "",
    };
    visoComment.nonce = grindNonce((n) => commentMsg3(me.pubkey, { ...visoComment, nonce: n }), 0);
    visoComment.sig = await visoPeer.sign(commentMsg3(me.pubkey, visoComment));

    // Non-owner v3 comment with valid signature but missing 12-bit BLAKE3 PoW
    let badNonce = 0;
    while (powBits(commentMsg3(me.pubkey, { id: "c_nopow", post_id: "p1", author: noPowPeer.pubkey, text: "no pow", timestamp: 201, nonce: badNonce })) >= FEED_POW_BITS) {
      badNonce++;
    }
    const noPowComment: Comment = {
      id: "c_nopow",
      post_id: "p1",
      author: noPowPeer.pubkey,
      text: "no pow",
      timestamp: 201,
      v: 3,
      nonce: badNonce,
      sig: "",
    };
    noPowComment.sig = await noPowPeer.sign(commentMsg3(me.pubkey, noPowComment));

    legacyPost.comments = {
      [`${visoPeer.pubkey}:c_viso`]: visoComment,
      [`${noPowPeer.pubkey}:c_nopow`]: noPowComment,
    };

    storage.setItem(
      `freenet_feed_${me.pubkey}`,
      JSON.stringify({ owner: me.pubkey, posts: { p1: legacyPost }, following: [] }),
    );

    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => false,
      me: () => me.pubkey,
      onPeerProfile: () => {},
      onChanged: () => {},
      yieldToMain: async () => {},
    });

    await store.migrateOwnFeed(me);
    const migrated = await store.getFeed(me.pubkey);
    assert.equal(migrated.posts.p1.v, 3);
    assert.ok(migrated.posts.p1.comments[`${visoPeer.pubkey}:c_viso`]);
    assert.equal(migrated.posts.p1.comments[`${noPowPeer.pubkey}:c_nopow`], undefined);
  });

  it("takeFeed re-runs lightFeed when sanitization drops records (json !== text) even if light was supplied", async () => {
    const storage = makeStorage();
    const me = makeIdentity(18);
    const peer = makeIdentity(19);
    const validPost = await signPost(peer, "p_valid", "clean", 100);
    const forgedPost: Post = { ...validPost, id: "p_forged", caption: "forged", sig: "ff".repeat(64) };

    let lightCalls = 0;
    const seenProfiles: string[] = [];
    const store = new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => false,
      me: () => me.pubkey,
      onPeerProfile: (_o, p) => seenProfiles.push(p.display_name),
      onChanged: () => {},
      yieldToMain: async () => {},
      lightFeed: async (raw, delta) => {
        lightCalls++;
        return lightFeedAsync(raw, delta);
      },
    });

    const dirtyText = JSON.stringify({
      owner: peer.pubkey,
      profile: { display_name: "ForgedName", bio: "", avatar_url: "", updated_at: 999, sig: "ff".repeat(64), v: 3 },
      posts: { p_valid: validPost, p_forged: forgedPost },
      following: [],
    });
    const staleLight: LightFeed = {
      posts: [forgedPost, validPost],
      profile: { display_name: "ForgedName", bio: "", avatar_url: "", updated_at: 999, sig: "ff".repeat(64), v: 3 },
      total: 2,
      following: [],
    };

    await store.takeFeed(peer.pubkey, dirtyText, staleLight);
    assert.equal(lightCalls, 1);
    assert.deepEqual(seenProfiles, []);
    assert.equal(store.knownPostCount(), 1);
    assert.deepEqual((await store.peerPosts(peer.pubkey)).map((p) => p.id), ["p_valid"]);

    // Clean text with supplied light reuses light without re-running lightFeed
    const cleanPeer = makeIdentity(20);
    const cleanPost = await signPost(cleanPeer, "p_clean", "clean", 200);
    const cleanProf = await signProfile(cleanPeer, "CleanPeer", 200);
    const cleanText = JSON.stringify({
      owner: cleanPeer.pubkey,
      profile: cleanProf,
      posts: { p_clean: cleanPost },
      following: [],
    });
    const cleanLight: LightFeed = { posts: [cleanPost], profile: cleanProf, total: 1, following: [] };
    await store.takeFeed(cleanPeer.pubkey, cleanText, cleanLight);
    assert.equal(lightCalls, 1);
    assert.deepEqual(seenProfiles, ["CleanPeer"]);
  });

  const offlineStore = (storage: FeedStorageLike, me: string) =>
    new FeedStore({
      storage,
      net: { getText: async () => null, push: async () => {}, liveAge: () => null, liveIds: () => [] },
      isConnected: () => false,
      me: () => me,
      onPeerProfile: () => {},
      onChanged: () => {},
      yieldToMain: async () => {},
    });

  it("a reader keeps a signed v3 video post (TASK-126)", async () => {
    const storage = makeStorage();
    const author = makeIdentity(21);
    const reader = makeIdentity(22);
    const p1 = await signPost(author, "p1", "photo", 100, { media_uri: `radica-media:${"ab".repeat(32)}` });
    const pv = await signPost(author, "pv", "LIGHT OF SALVATION / old video art piece by me. #video #art", 200, {
      category: "moment",
      community_id: "art",
      is_nsfw: true,
      media_uri: `radica-video:${"aa".repeat(32)}:${"bb".repeat(32)}:${"dd".repeat(32)}`,
    });
    storage.setItem(`freenet_feed_${author.pubkey}`, JSON.stringify({ owner: author.pubkey, posts: { p1, pv }, following: [] }));

    const store = offlineStore(storage, reader.pubkey);
    assert.deepEqual((await store.peerPosts(author.pubkey)).map((p) => p.id), ["pv", "p1"]);
    assert.ok((await store.getFeed(author.pubkey)).posts.pv);
  });

  it("peerPosts(me) never rewrites my stored feed (TASK-126)", async () => {
    const storage = makeStorage();
    const me = makeIdentity(23);
    const p1 = await signPost(me, "p1", "canonical", 100);
    const pi = await signPost(me, "pi", "media the reader whitelist rejects", 200, { media_uri: "ipfs://x" });
    const key = `freenet_feed_${me.pubkey}`;
    const stored = JSON.stringify({ owner: me.pubkey, posts: { p1, pi }, following: [] });
    storage.setItem(key, stored);

    const store = offlineStore(storage, me.pubkey);
    await store.peerPosts(me.pubkey);
    assert.equal(storage.getItem(key), stored);
    assert.deepEqual(Object.keys((await store.getFeed(me.pubkey)).posts).sort(), ["p1", "pi"]);
  });
});
