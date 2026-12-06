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
  formatCommentSignatureMessage,
  formatDeleteSignatureMessage,
  formatFollowingSignatureMessage,
  formatLikeSignatureMessage,
  formatPostSignatureMessage,
  formatProfileSignatureMessage,
  grindNonce,
  likeMsg3,
  postMsg3,
  powBits,
  profileMsg4,
} from "../src/crypto.ts";
import { overlayFeed } from "../src/feedmerge.ts";
import {
  sanitizeFeedDelta,
  sanitizeFeedState,
  verifyFeedComment,
  verifyFeedDeletion,
  verifyFeedFollowing,
  verifyFeedLike,
  verifyFeedPost,
  verifyFeedProfile,
  type FeedVerifyFn,
} from "../src/feedVerify.ts";
import type { Comment, FeedState, Like, Post, ProfileInfo } from "../src/types.ts";
import { appPath, connectMessage, type Cert } from "../src/whoiam.ts";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const enc = new TextEncoder();

interface TestSigner {
  pubkey: string;
  secretKey: Uint8Array;
  cert?: Cert;
  sign: (msg: string) => Promise<string>;
}

function makeSigner(seedByte: number): TestSigner {
  const secretKey = new Uint8Array(32).fill(seedByte);
  const pubkey = bytesToHex(ed.getPublicKey(secretKey));
  return {
    pubkey,
    secretKey,
    sign: async (msg: string) => bytesToHex(await ed.signAsync(enc.encode(msg), secretKey)),
  };
}

async function makeVisoSigner(personaSeed: number, appSeed: number, customBase?: string): Promise<TestSigner> {
  const personaSk = new Uint8Array(32).fill(personaSeed);
  const personaPkBytes = ed.getPublicKey(personaSk);
  const pubkey = bytesToHex(personaPkBytes);
  const appSk = new Uint8Array(32).fill(appSeed);
  const appPk = bytesToHex(ed.getPublicKey(appSk));
  const base = customBase ?? `http://127.0.0.1:7509${appPath()}`;
  const challenge = `wd1.${appPk}.deadbeef01`;
  const ts = 1_700_000_000_000;
  const certSig = bytesToHex(await ed.signAsync(connectMessage(personaPkBytes, base, challenge, ts), personaSk));
  const cert: Cert = { base, challenge, ts, sig: certSig };
  return {
    pubkey,
    secretKey: appSk,
    cert,
    sign: async (msg: string) => bytesToHex(await ed.signAsync(enc.encode(msg), appSk)),
  };
}

async function signProfileV3(signer: TestSigner, overrides: Partial<ProfileInfo> = {}): Promise<ProfileInfo> {
  const profile: ProfileInfo = {
    display_name: "Alice",
    bio: "hello",
    avatar_url: "",
    enc_pub: signer.pubkey,
    updated_at: 100,
    sig: "",
    v: 3,
    ...(signer.cert ? { cert: signer.cert } : {}),
    ...overrides,
  };
  profile.sig = await signer.sign(profileMsg4(signer.pubkey, profile));
  return profile;
}

async function signProfileLegacy(signer: TestSigner, overrides: Partial<ProfileInfo> = {}): Promise<ProfileInfo> {
  const profile: ProfileInfo = {
    display_name: "AliceLegacy",
    bio: "bio",
    avatar_url: "",
    enc_pub: signer.pubkey,
    updated_at: 90,
    sig: "",
    ...(signer.cert ? { cert: signer.cert } : {}),
    ...overrides,
  };
  profile.sig = await signer.sign(
    formatProfileSignatureMessage(
      signer.pubkey,
      profile.display_name,
      profile.bio,
      profile.avatar_url,
      profile.enc_pub ?? "",
      profile.updated_at,
    ),
  );
  return profile;
}

async function signPostV3(signer: TestSigner, id: string, overrides: Partial<Post> = {}): Promise<Post> {
  const post: Post = {
    id,
    author: signer.pubkey,
    category: "thought",
    caption: "hello world",
    timestamp: 1_000,
    sig: "",
    v: 3,
    likes: {},
    comments: {},
    ...(signer.cert ? { cert: signer.cert } : {}),
    ...overrides,
  };
  post.sig = await signer.sign(postMsg3(post));
  return post;
}

async function signPostLegacy(signer: TestSigner, id: string, overrides: Partial<Post> = {}): Promise<Post> {
  const post: Post = {
    id,
    author: signer.pubkey,
    category: "thought",
    caption: "legacy hello",
    timestamp: 900,
    sig: "",
    likes: {},
    comments: {},
    ...(signer.cert ? { cert: signer.cert } : {}),
    ...overrides,
  };
  post.sig = await signer.sign(formatPostSignatureMessage(post));
  return post;
}

async function signCommentV3(
  owner: string,
  signer: TestSigner,
  postId: string,
  id: string,
  text: string,
  timestamp = 1_100,
  withPow = signer.pubkey !== owner,
): Promise<Comment> {
  const base: Comment = {
    id,
    post_id: postId,
    author: signer.pubkey,
    text,
    timestamp,
    sig: "",
    v: 3,
    nonce: 0,
    ...(signer.cert ? { cert: signer.cert } : {}),
  };
  if (withPow) {
    base.nonce = grindNonce((n) => commentMsg3(owner, { ...base, nonce: n }), 0);
  }
  base.sig = await signer.sign(commentMsg3(owner, base));
  return base;
}

async function signCommentLegacy(
  signer: TestSigner,
  postId: string,
  id: string,
  text: string,
  timestamp = 950,
): Promise<Comment> {
  const comment: Comment = {
    id,
    post_id: postId,
    author: signer.pubkey,
    text,
    timestamp,
    sig: "",
    ...(signer.cert ? { cert: signer.cert } : {}),
  };
  comment.sig = await signer.sign(formatCommentSignatureMessage(id, postId, signer.pubkey, text, timestamp));
  return comment;
}

async function signLikeV3(
  owner: string,
  signer: TestSigner,
  postId: string,
  liked = true,
  ts = 1_200,
  withPow = signer.pubkey !== owner,
): Promise<Like> {
  const like: Like = {
    liked,
    ts,
    sig: "",
    v: 3,
    nonce: 0,
    ...(signer.cert ? { cert: signer.cert } : {}),
  };
  if (withPow) {
    like.nonce = grindNonce((n) => likeMsg3(owner, postId, signer.pubkey, { ...like, nonce: n }), 0);
  }
  like.sig = await signer.sign(likeMsg3(owner, postId, signer.pubkey, like));
  return like;
}

async function signLikeLegacy(
  owner: string,
  signer: TestSigner,
  postId: string,
  liked = true,
  ts = 960,
): Promise<Like> {
  const like: Like = {
    liked,
    ts,
    sig: "",
    ...(signer.cert ? { cert: signer.cert } : {}),
  };
  like.sig = await signer.sign(formatLikeSignatureMessage(owner, postId, signer.pubkey, liked, ts));
  return like;
}

async function signFollowingV3(signer: TestSigner, list: string[], updatedAt = 200): Promise<Partial<FeedState>> {
  return {
    following: list,
    following_updated_at: updatedAt,
    following_v: 3,
    ...(signer.cert ? { following_cert: signer.cert } : {}),
    following_sig: await signer.sign(followingMsg3(signer.pubkey, updatedAt, list)),
  };
}

async function signFollowingLegacy(signer: TestSigner, list: string[], updatedAt = 150): Promise<Partial<FeedState>> {
  return {
    following: list,
    following_updated_at: updatedAt,
    ...(signer.cert ? { following_cert: signer.cert } : {}),
    following_sig: await signer.sign(formatFollowingSignatureMessage(signer.pubkey, updatedAt, list)),
  };
}

async function signDeletionV3(signer: TestSigner, postId: string): Promise<{ sig: string; cert?: Cert; v: number }> {
  return {
    v: 3,
    ...(signer.cert ? { cert: signer.cert } : {}),
    sig: await signer.sign(deleteMsg3(signer.pubkey, postId)),
  };
}

async function signDeletionLegacy(signer: TestSigner, postId: string): Promise<{ sig: string; cert?: Cert }> {
  return {
    ...(signer.cert ? { cert: signer.cert } : {}),
    sig: await signer.sign(formatDeleteSignatureMessage(signer.pubkey, postId)),
  };
}

describe("feedVerify record verifiers", () => {
  it("accepts valid v3, legacy (undefined and null), and Viso Cert records across all 6 verifiers", async () => {
    const alice = makeSigner(1);
    const bob = makeSigner(2);
    const aliceViso = await makeVisoSigner(10, 11);
    const bobViso = await makeVisoSigner(12, 13);

    // 1. Profile
    const profV3 = await signProfileV3(alice);
    const profLeg = await signProfileLegacy(alice);
    const profLegNull = await signProfileLegacy(alice, { v: null as unknown as undefined });
    const profViso = await signProfileV3(aliceViso);
    assert.equal(await verifyFeedProfile(alice.pubkey, profV3), true);
    assert.equal(await verifyFeedProfile(alice.pubkey, profLeg), true);
    assert.equal(await verifyFeedProfile(alice.pubkey, profLegNull), true);
    assert.equal(await verifyFeedProfile(aliceViso.pubkey, profViso), true);

    // 2. Following (unsorted input order must still match contract's sorted BTreeSet)
    const folV3 = { owner: alice.pubkey, ...(await signFollowingV3(alice, ["zz", "aa"])) };
    const folLeg = { owner: alice.pubkey, ...(await signFollowingLegacy(alice, ["zz", "aa"])) };
    const folViso = { owner: aliceViso.pubkey, ...(await signFollowingV3(aliceViso, ["bb", "aa"])) };
    assert.equal(await verifyFeedFollowing(alice.pubkey, folV3), true);
    assert.equal(await verifyFeedFollowing(alice.pubkey, folLeg), true);
    assert.equal(await verifyFeedFollowing(aliceViso.pubkey, folViso), true);

    // 3. Deletion
    const delV3 = await signDeletionV3(alice, "p1");
    const delLeg = await signDeletionLegacy(alice, "p1");
    const delViso = await signDeletionV3(aliceViso, "p1");
    assert.equal(await verifyFeedDeletion(alice.pubkey, "p1", delV3), true);
    assert.equal(await verifyFeedDeletion(alice.pubkey, "p1", delLeg), true);
    assert.equal(await verifyFeedDeletion(aliceViso.pubkey, "p1", delViso), true);

    // 4. Post
    const postV3 = await signPostV3(alice, "p1", { community_id: "c_tech", location: "Rome", event_date: "2026-12-10", is_nsfw: true });
    const postLeg = await signPostLegacy(alice, "p2");
    const postViso = await signPostV3(aliceViso, "p3");
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", postV3), true);
    assert.equal(await verifyFeedPost(alice.pubkey, "p2", postLeg), true);
    assert.equal(await verifyFeedPost(aliceViso.pubkey, "p3", postViso), true);

    // 5. Comment (non-owner v3 with PoW, owner v3 without PoW, legacy, Viso)
    const cNonOwner = await signCommentV3(alice.pubkey, bob, "p1", "c1", "nice!");
    assert.ok(powBits(commentMsg3(alice.pubkey, cNonOwner)) >= FEED_POW_BITS);
    const cOwnerNoPow = await signCommentV3(alice.pubkey, alice, "p1", "c2", "owner reply", 1_101, false);
    const cLeg = await signCommentLegacy(bob, "p1", "c3", "legacy reply");
    const cViso = await signCommentV3(alice.pubkey, bobViso, "p1", "c4", "viso reply");
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c1`, cNonOwner), true);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:c2`, cOwnerNoPow), true);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c3`, cLeg), true);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bobViso.pubkey}:c4`, cViso), true);

    // 6. Like (non-owner v3 with PoW, owner v3 without PoW, legacy, Viso)
    const lNonOwner = await signLikeV3(alice.pubkey, bob, "p1");
    assert.ok(powBits(likeMsg3(alice.pubkey, "p1", bob.pubkey, lNonOwner)) >= FEED_POW_BITS);
    const lOwnerNoPow = await signLikeV3(alice.pubkey, alice, "p1", true, 1_201, false);
    const lLeg = await signLikeLegacy(alice.pubkey, bob, "p1", false);
    const lViso = await signLikeV3(alice.pubkey, bobViso, "p1");
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bob.pubkey, lNonOwner), true);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", alice.pubkey, lOwnerNoPow), true);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bob.pubkey, lLeg), true);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bobViso.pubkey, lViso), true);
  });

  it("rejects Viso Cert delegations with wrong appPath, wrong persona, persona-key sig, or malformed cert", async () => {
    const aliceViso = await makeVisoSigner(20, 21);
    const wrongAppViso = await makeVisoSigner(20, 21, "http://127.0.0.1:7509/v1/contract/web/WrongContractKey/");
    const otherPersona = makeSigner(22);

    const validProf = await signProfileV3(aliceViso);
    assert.equal(await verifyFeedProfile(aliceViso.pubkey, validProf), true);

    // Wrong app path in cert.base
    const wrongAppProf = await signProfileV3(wrongAppViso);
    assert.equal(await verifyFeedProfile(wrongAppViso.pubkey, wrongAppProf), false);

    // Cert signed for another persona
    assert.equal(await verifyFeedProfile(otherPersona.pubkey, validProf), false);

    // Record signed directly by personaSk while carrying a Viso delegation cert (must use delegated appKey)
    const personaSk = new Uint8Array(32).fill(20);
    const badDirectSig = bytesToHex(await ed.signAsync(enc.encode(profileMsg4(aliceViso.pubkey, validProf)), personaSk));
    assert.equal(await verifyFeedProfile(aliceViso.pubkey, { ...validProf, sig: badDirectSig }), false);

    // Malformed cert shape
    assert.equal(await verifyFeedProfile(aliceViso.pubkey, { ...validProf, cert: { base: "x" } }), false);

    // Also verify Viso wrong appPath is rejected on posts, comments, likes, deletions, following
    const badPost = await signPostV3(wrongAppViso, "p_bad");
    assert.equal(await verifyFeedPost(wrongAppViso.pubkey, "p_bad", badPost), false);
    const badDel = await signDeletionV3(wrongAppViso, "p_bad");
    assert.equal(await verifyFeedDeletion(wrongAppViso.pubkey, "p_bad", badDel), false);
    const badFol = { owner: wrongAppViso.pubkey, ...(await signFollowingV3(wrongAppViso, ["a"])) };
    assert.equal(await verifyFeedFollowing(wrongAppViso.pubkey, badFol), false);
    const badCom = await signCommentV3(otherPersona.pubkey, wrongAppViso, "p1", "c1", "hi");
    assert.equal(await verifyFeedComment(otherPersona.pubkey, "p1", `${wrongAppViso.pubkey}:c1`, badCom), false);
    const badLike = await signLikeV3(otherPersona.pubkey, wrongAppViso, "p1");
    assert.equal(await verifyFeedLike(otherPersona.pubkey, "p1", wrongAppViso.pubkey, badLike), false);
  });

  it("rejects tampered fields, v3 delimiter re-splits, bad/missing sigs, wrong authors, and mismatched map keys", async () => {
    const alice = makeSigner(30);
    const bob = makeSigner(31);

    // Tampered fields & missing/bad signatures
    const prof = await signProfileV3(alice);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...prof, display_name: "Mallory" }), false);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...prof, enc_pub: bob.pubkey }), false);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...prof, sig: "" }), false);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...prof, sig: "00".repeat(64) }), false);
    assert.equal(await verifyFeedProfile(bob.pubkey, prof), false);

    const fol = { owner: alice.pubkey, ...(await signFollowingV3(alice, [bob.pubkey])) };
    assert.equal(await verifyFeedFollowing(alice.pubkey, { ...fol, following: [bob.pubkey, "cc".repeat(32)] }), false);
    assert.equal(await verifyFeedFollowing(alice.pubkey, { ...fol, following_updated_at: 201 }), false);
    assert.equal(await verifyFeedFollowing(alice.pubkey, { ...fol, following_sig: "" }), false);
    assert.equal(await verifyFeedFollowing(bob.pubkey, fol), false);

    const del = await signDeletionV3(alice, "p1");
    assert.equal(await verifyFeedDeletion(alice.pubkey, "p2", del), false);
    assert.equal(await verifyFeedDeletion(alice.pubkey, "p1", { ...del, sig: "" }), false);
    assert.equal(await verifyFeedDeletion(bob.pubkey, "p1", del), false);

    // Post: tampered fields, delimiter re-split on v3, wrong author, mismatched id
    const post = await signPostV3(alice, "p1", { caption: "a:b", location: "" });
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...post, caption: "Tampered" }), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...post, caption: "a", location: "b" }), false); // v3 length-prefix stops delimiter re-split
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...post, is_nsfw: true }), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...post, sig: "" }), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p2", post), false); // id !== p.id

    // Post signed by bob claimed in alice's feed (p.author !== owner)
    const bobsPost = await signPostV3(bob, "p_bob");
    assert.equal(await verifyFeedPost(alice.pubkey, "p_bob", bobsPost), false);

    // Legacy post signed with delimiter re-split (`category: "thought:hi"`) is rejected by category check
    const forgedCatPost = await signPostLegacy(alice, "p_cat", { category: "thought:hi" as Post["category"], caption: "x" });
    assert.equal(await verifyFeedPost(alice.pubkey, "p_cat", forgedCatPost), false);

    // Comment: mismatched map key, wrong post_id, tampered text, missing sig, delimiter re-split on legacy
    const com = await signCommentV3(alice.pubkey, bob, "p1", "c1", "hello");
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c1`, { ...com, text: "edited" }), false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:wrong`, com), false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:c1`, com), false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p2", `${bob.pubkey}:c1`, com), false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c1`, { ...com, post_id: "p2" }), false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c1`, { ...com, sig: "" }), false);

    // Legacy comment signed with `text` trying to re-split across timestamp fails
    const legCom = await signCommentLegacy(bob, "p1", "c2", "hi:123");
    assert.equal(
      await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c2`, { ...legCom, text: "hi", timestamp: 123 }),
      false,
    );

    // Like: tampered liked/ts, wrong owner/post/liker, missing sig
    const like = await signLikeV3(alice.pubkey, bob, "p1", true, 1_200);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bob.pubkey, { ...like, liked: false }), false);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bob.pubkey, { ...like, ts: 1_201 }), false);
    assert.equal(await verifyFeedLike(alice.pubkey, "p2", bob.pubkey, like), false);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", alice.pubkey, like), false);
    assert.equal(await verifyFeedLike(bob.pubkey, "p1", bob.pubkey, like), false);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bob.pubkey, { ...like, sig: "" }), false);
  });

  it("rejects uppercase hex64 on v3, unknown versions, and non-owner v3 comments/likes without 12-bit PoW", async () => {
    const alice = makeSigner(40);
    const bob = makeSigner(41);
    const upperAlice: TestSigner = { ...alice, pubkey: alice.pubkey.toUpperCase() };
    const upperBob: TestSigner = { ...bob, pubkey: bob.pubkey.toUpperCase() };

    // Uppercase hex64 rejected on v3 across record types
    const upProf = await signProfileV3(upperAlice);
    assert.equal(await verifyFeedProfile(upperAlice.pubkey, upProf), false);
    const upPost = await signPostV3(upperAlice, "p1");
    assert.equal(await verifyFeedPost(upperAlice.pubkey, "p1", upPost), false);
    const upFol = { owner: upperAlice.pubkey, ...(await signFollowingV3(upperAlice, [])) };
    assert.equal(await verifyFeedFollowing(upperAlice.pubkey, upFol), false);
    const upDel = await signDeletionV3(upperAlice, "p1");
    assert.equal(await verifyFeedDeletion(upperAlice.pubkey, "p1", upDel), false);
    const upCom = await signCommentV3(alice.pubkey, upperBob, "p1", "c1", "hi");
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${upperBob.pubkey}:c1`, upCom), false);
    const upLike = await signLikeV3(alice.pubkey, upperBob, "p1");
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", upperBob.pubkey, upLike), false);

    // Unknown v (2, 4, 0, "3") rejected even if a custom verifier would say true
    const alwaysTrue: FeedVerifyFn = async () => true;
    const validProf = await signProfileV3(alice);
    const validPost = await signPostV3(alice, "p1");
    const validFol = { owner: alice.pubkey, ...(await signFollowingV3(alice, ["x"])) };
    const validDel = await signDeletionV3(alice, "p1");
    const validCom = await signCommentV3(alice.pubkey, alice, "p1", "c1", "ok", 100, false);
    const validLike = await signLikeV3(alice.pubkey, alice, "p1", true, 100, false);

    for (const badV of [0, 1, 2, 4, "3"]) {
      assert.equal(await verifyFeedProfile(alice.pubkey, { ...validProf, v: badV }, alwaysTrue), false);
      assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...validPost, v: badV }, alwaysTrue), false);
      assert.equal(await verifyFeedFollowing(alice.pubkey, { ...validFol, following_v: badV }, alwaysTrue), false);
      assert.equal(await verifyFeedDeletion(alice.pubkey, "p1", { ...validDel, v: badV }, alwaysTrue), false);
      assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:c1`, { ...validCom, v: badV }, alwaysTrue), false);
      assert.equal(await verifyFeedLike(alice.pubkey, "p1", alice.pubkey, { ...validLike, v: badV }, alwaysTrue), false);
    }

    // Missing 12-bit BLAKE3 PoW on non-owner v3 comment/like vs owner exemption & legacy exemption
    let noPowNonce = 0;
    while (powBits(commentMsg3(alice.pubkey, { id: "c_np", post_id: "p1", author: bob.pubkey, text: "no pow", timestamp: 500, nonce: noPowNonce })) >= FEED_POW_BITS) {
      noPowNonce++;
    }
    const comNoPow: Comment = {
      id: "c_np",
      post_id: "p1",
      author: bob.pubkey,
      text: "no pow",
      timestamp: 500,
      nonce: noPowNonce,
      v: 3,
      sig: "",
    };
    comNoPow.sig = await bob.sign(commentMsg3(alice.pubkey, comNoPow));
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${bob.pubkey}:c_np`, comNoPow), false);

    let noPowLikeNonce = 0;
    while (powBits(likeMsg3(alice.pubkey, "p1", bob.pubkey, { liked: true, ts: 500, nonce: noPowLikeNonce })) >= FEED_POW_BITS) {
      noPowLikeNonce++;
    }
    const likeNoPow: Like = {
      liked: true,
      ts: 500,
      nonce: noPowLikeNonce,
      v: 3,
      sig: "",
    };
    likeNoPow.sig = await bob.sign(likeMsg3(alice.pubkey, "p1", bob.pubkey, likeNoPow));
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", bob.pubkey, likeNoPow), false);

    // Owner on own post needs no PoW
    const ownComNoPow = await signCommentV3(alice.pubkey, alice, "p1", "c_own", "self", 500, false);
    const ownLikeNoPow = await signLikeV3(alice.pubkey, alice, "p1", true, 500, false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:c_own`, ownComNoPow), true);
    assert.equal(await verifyFeedLike(alice.pubkey, "p1", alice.pubkey, ownLikeNoPow), true);
  });

  it("enforces UTF-8 byte-length bounds before invoking signature verification", async () => {
    const alice = makeSigner(50);
    let verifyCalls = 0;
    const spyVerify: FeedVerifyFn = async () => {
      verifyCalls++;
      return true;
    };

    // Multi-byte UTF-8: 51 x "é" = 51 UTF-16 chars, 102 UTF-8 bytes (> MAX_ID/MAX_NAME = 100)
    const bytes102 = "é".repeat(51);
    const bytes100 = "é".repeat(50);
    // 2001 x "é" = 4002 UTF-8 bytes (> MAX_TEXT = 4000)
    const bytes4002 = "é".repeat(2001);
    const bytes4000 = "é".repeat(2000);
    // 101 x "é" = 202 UTF-8 bytes (> MAX_POST_FIELD = 200)
    const bytes202 = "é".repeat(101);
    const bytes200 = "é".repeat(100);

    // Profile limits: display_name (100), bio (4000), enc_pub (64), avatar_url (256 KiB)
    const baseProf: ProfileInfo = { display_name: "a", bio: "b", avatar_url: "", enc_pub: alice.pubkey, updated_at: 1, sig: "ff", v: 3 };
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...baseProf, display_name: bytes102 }, spyVerify), false);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...baseProf, bio: bytes4002 }, spyVerify), false);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...baseProf, enc_pub: "a".repeat(65) }, spyVerify), false);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...baseProf, avatar_url: "a".repeat(256 * 1024 + 1) }, spyVerify), false);
    assert.equal(verifyCalls, 0);
    assert.equal(await verifyFeedProfile(alice.pubkey, { ...baseProf, display_name: bytes100, bio: bytes4000 }, spyVerify), true);
    assert.equal(verifyCalls, 1);

    // Deletion limit: postId (100 bytes)
    verifyCalls = 0;
    assert.equal(await verifyFeedDeletion(alice.pubkey, bytes102, { sig: "ff", v: 3 }, spyVerify), false);
    assert.equal(verifyCalls, 0);
    assert.equal(await verifyFeedDeletion(alice.pubkey, bytes100, { sig: "ff", v: 3 }, spyVerify), true);
    assert.equal(verifyCalls, 1);

    // Post limits: id (100), caption (4000), media_uri (768 KiB), community_id/location/event_date (200)
    verifyCalls = 0;
    const basePost: Post = { id: "p1", author: alice.pubkey, category: "thought", caption: "ok", timestamp: 1, sig: "ff", v: 3, likes: {}, comments: {} };
    assert.equal(await verifyFeedPost(alice.pubkey, bytes102, { ...basePost, id: bytes102 }, spyVerify), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...basePost, caption: bytes4002 }, spyVerify), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...basePost, media_uri: "a".repeat(768 * 1024 + 1) }, spyVerify), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...basePost, community_id: bytes202 }, spyVerify), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...basePost, location: bytes202 }, spyVerify), false);
    assert.equal(await verifyFeedPost(alice.pubkey, "p1", { ...basePost, event_date: bytes202 }, spyVerify), false);
    assert.equal(verifyCalls, 0);
    assert.equal(
      await verifyFeedPost(
        alice.pubkey,
        bytes100,
        { ...basePost, id: bytes100, caption: bytes4000, community_id: bytes200, location: bytes200, event_date: bytes200 },
        spyVerify,
      ),
      true,
    );
    assert.equal(verifyCalls, 1);

    // Comment limits: id (100), text (4000)
    verifyCalls = 0;
    const baseCom: Comment = { id: "c1", post_id: "p1", author: alice.pubkey, text: "ok", timestamp: 1, sig: "ff", v: 3 };
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:${bytes102}`, { ...baseCom, id: bytes102 }, spyVerify), false);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:c1`, { ...baseCom, text: bytes4002 }, spyVerify), false);
    assert.equal(verifyCalls, 0);
    assert.equal(await verifyFeedComment(alice.pubkey, "p1", `${alice.pubkey}:${bytes100}`, { ...baseCom, id: bytes100, text: bytes4000 }, spyVerify), true);
    assert.equal(verifyCalls, 1);

    // Following limit: MAX_FOLLOWING = 5000
    verifyCalls = 0;
    const fol5001 = Array.from({ length: 5001 }, (_, i) => `k${i}`);
    const fol5000 = fol5001.slice(0, 5000);
    assert.equal(await verifyFeedFollowing(alice.pubkey, { following: fol5001, following_updated_at: 1, following_sig: "ff", following_v: 3 }, spyVerify), false);
    assert.equal(verifyCalls, 0);
    assert.equal(await verifyFeedFollowing(alice.pubkey, { following: fol5000, following_updated_at: 1, following_sig: "ff", following_v: 3 }, spyVerify), true);
    assert.equal(verifyCalls, 1);
  });
});

describe("sanitizeFeedState", () => {
  it("strips forged items, drops deleted posts, ignores forged tombstones, and enforces checkCanonical only when enabled", async () => {
    const alice = makeSigner(60);
    const bob = makeSigner(61);

    const validPost = await signPostV3(alice, "p_valid", { caption: "clean" });
    const nonCanonicalPost = await signPostV3(alice, "p_noncanon", {
      caption: "bad community",
      community_id: "bad:community!",
    });
    const deletedPost = await signPostV3(alice, "p_del");
    const postWithForgedDel = await signPostV3(alice, "p_keep_me");
    const forgedPost: Post = {
      id: "p_forged",
      author: alice.pubkey,
      category: "thought",
      caption: "injected",
      timestamp: 9999,
      sig: "aa".repeat(64),
      v: 3,
      likes: {},
      comments: {},
    };

    const validComment = await signCommentV3(alice.pubkey, bob, "p_valid", "c1", "legit");
    const forgedComment: Comment = {
      id: "c_bad",
      post_id: "p_valid",
      author: bob.pubkey,
      text: "forged",
      timestamp: 9999,
      sig: "bb".repeat(64),
      v: 3,
    };
    const validLike = await signLikeV3(alice.pubkey, bob, "p_valid");
    const forgedLike: Like = { liked: true, ts: 9999, sig: "cc".repeat(64), v: 3 };

    validPost.comments = { [`${bob.pubkey}:c1`]: validComment, [`${bob.pubkey}:c_bad`]: forgedComment };
    validPost.likes = { [bob.pubkey]: validLike, [alice.pubkey]: forgedLike };

    const validDel = await signDeletionV3(alice, "p_del");
    const forgedDel = { sig: "dd".repeat(64), v: 3 };

    const rawState: FeedState = {
      owner: bob.pubkey, // mismatched owner normalized to alice.pubkey
      profile: { display_name: "Forged", bio: "", avatar_url: "", updated_at: 999, sig: "ee".repeat(64), v: 3 },
      following: [bob.pubkey],
      following_updated_at: 500,
      following_sig: "ff".repeat(64),
      following_v: 3,
      deleted: { p_del: validDel, p_keep_me: forgedDel },
      posts: {
        p_valid: validPost,
        p_noncanon: nonCanonicalPost,
        p_del: deletedPost,
        p_keep_me: postWithForgedDel,
        p_forged: forgedPost,
      },
    };

    // Peer mode (checkCanonical: true) drops nonCanonicalPost
    const peerRes = await sanitizeFeedState(rawState, alice.pubkey, undefined, { checkCanonical: true });
    assert.equal(peerRes.dropped, true);
    assert.equal(peerRes.feed.owner, alice.pubkey);
    assert.equal(peerRes.feed.profile, undefined);
    assert.deepEqual(peerRes.feed.following, []);
    assert.equal(peerRes.feed.following_sig, undefined);
    assert.equal(peerRes.feed.following_updated_at, undefined);
    assert.equal(peerRes.feed.following_v, undefined);
    assert.deepEqual(Object.keys(peerRes.feed.deleted ?? {}), ["p_del"]);
    assert.deepEqual(Object.keys(peerRes.feed.posts).sort(), ["p_keep_me", "p_valid"]);
    assert.deepEqual(Object.keys(peerRes.feed.posts.p_valid.comments), [`${bob.pubkey}:c1`]);
    assert.deepEqual(Object.keys(peerRes.feed.posts.p_valid.likes), [bob.pubkey]);

    // Own mode (checkCanonical: false) preserves validly signed nonCanonicalPost
    const ownRes = await sanitizeFeedState(rawState, alice.pubkey, undefined, { checkCanonical: false });
    assert.equal(ownRes.dropped, true);
    assert.ok(ownRes.feed.posts.p_noncanon);

    // Clean state reports dropped: false
    const cleanInput: FeedState = {
      owner: alice.pubkey,
      profile: await signProfileV3(alice),
      ...(await signFollowingV3(alice, [bob.pubkey])),
      posts: {
        p_clean: await signPostV3(alice, "p_clean"),
      },
    };
    const cleanRes = await sanitizeFeedState(cleanInput, alice.pubkey, undefined, { checkCanonical: true });
    assert.equal(cleanRes.dropped, false);
    assert.ok(cleanRes.feed.posts.p_clean);
    assert.deepEqual(cleanRes.feed.following, [bob.pubkey]);
  });

  it("handles malformed inputs and rejects __proto__/constructor/prototype keys cleanly", async () => {
    const alice = makeSigner(62);
    for (const bad of [null, undefined, 42, "str", [], { owner: alice.pubkey, posts: [], deleted: [], following: "bad" }]) {
      const res = await sanitizeFeedState(bad, alice.pubkey);
      assert.equal(res.dropped, true);
      assert.equal(res.feed.owner, alice.pubkey);
      assert.deepEqual(res.feed.posts, {});
      assert.deepEqual(res.feed.following, []);
    }

    // Object with own "__proto__" key via JSON.parse
    const validPost = await signPostV3(alice, "p1");
    const rawJson = JSON.parse(
      `{"owner":"${alice.pubkey}","following":[],"deleted":{"__proto__":{"sig":"aa"}},"posts":{"__proto__":${JSON.stringify(validPost)},"constructor":${JSON.stringify(validPost)},"p1":${JSON.stringify({ ...validPost, comments: JSON.parse('{"__proto__":{}}'), likes: JSON.parse('{"prototype":{}}') })}}}`,
    );
    const res = await sanitizeFeedState(rawJson, alice.pubkey);
    assert.equal(res.dropped, true);
    assert.deepEqual(Object.keys(res.feed.posts), ["p1"]);
    assert.equal(Object.hasOwn(res.feed.posts, "__proto__"), false);
    assert.equal(Object.hasOwn(res.feed.posts.p1.comments, "__proto__"), false);
    assert.equal(Object.hasOwn(res.feed.posts.p1.likes, "prototype"), false);
  });
});

describe("sanitizeFeedDelta + overlayFeed", () => {
  it("drops forged profile, following, deletion, post, comment, and like even with higher ts/sig, preserving valid base", async () => {
    const alice = makeSigner(70);
    const bob = makeSigner(71);

    const origProfile = await signProfileV3(alice, { display_name: "Alice", updated_at: 100 });
    const origPost = await signPostV3(alice, "p1", { caption: "original caption", timestamp: 100 });
    const origComment = await signCommentV3(alice.pubkey, bob, "p1", "c1", "valid comment", 110);
    const origLike = await signLikeV3(alice.pubkey, bob, "p1", true, 120);
    origPost.comments[`${bob.pubkey}:c1`] = origComment;
    origPost.likes[bob.pubkey] = origLike;

    const base: FeedState = {
      owner: alice.pubkey,
      profile: origProfile,
      ...(await signFollowingV3(alice, [bob.pubkey], 100)),
      posts: { p1: origPost },
    };

    const newValidComment = await signCommentV3(alice.pubkey, bob, "p1", "c2", "second valid", 200);
    const newValidLike = await signLikeV3(alice.pubkey, alice, "p1", true, 210, false);

    const hostileDelta = {
      owner: alice.pubkey,
      profile: { display_name: "Hacked", bio: "pwned", avatar_url: "", updated_at: 999_999, sig: "ff".repeat(64), v: 3 },
      following: ["cc".repeat(32)],
      following_updated_at: 999_999,
      following_sig: "ff".repeat(64),
      following_v: 3,
      deleted: { p1: { sig: "ff".repeat(64), v: 3 } },
      posts: {
        // Forged new post
        p_forged: {
          id: "p_forged",
          author: alice.pubkey,
          category: "thought",
          caption: "forged post",
          timestamp: 999_999,
          sig: "ff".repeat(64),
          v: 3,
          likes: {},
          comments: {},
        },
        // Attempt to overwrite existing p1's caption + inject forged higher-sig comment/like alongside valid ones
        p1: {
          id: "p1",
          author: alice.pubkey,
          category: "thought",
          caption: "OVERWRITTEN CAPTION",
          timestamp: 999_999,
          sig: "ff".repeat(64),
          v: 3,
          comments: {
            [`${bob.pubkey}:c1`]: { ...origComment, text: "forged edit", sig: "ff".repeat(64) },
            [`${bob.pubkey}:c2`]: newValidComment,
          },
          likes: {
            [bob.pubkey]: { liked: false, ts: 999_999, sig: "ff".repeat(64), v: 3 },
            [alice.pubkey]: newValidLike,
          },
        },
      },
    };

    const { delta, dropped } = await sanitizeFeedDelta(base, hostileDelta, alice.pubkey, undefined, { checkCanonical: true });
    assert.equal(dropped, true);
    assert.equal(delta.profile, undefined);
    assert.deepEqual(delta.following, []);
    assert.equal(delta.following_sig, undefined);
    assert.equal(delta.deleted, undefined);
    assert.equal(delta.posts.p_forged, undefined);
    assert.ok(delta.posts.p1);
    assert.equal(delta.posts.p1.caption, "original caption");

    const merged = overlayFeed(structuredClone(base), delta);
    assert.equal(merged.profile?.display_name, "Alice");
    assert.deepEqual(merged.following, [bob.pubkey]);
    assert.ok(merged.posts.p1);
    assert.equal(merged.posts.p1.caption, "original caption");
    // Forged edit on c1 rejected; c1 keeps original text and c2 is added
    assert.equal(merged.posts.p1.comments[`${bob.pubkey}:c1`].text, "valid comment");
    assert.equal(merged.posts.p1.comments[`${bob.pubkey}:c2`].text, "second valid");
    // Forged unlike on bob rejected; alice's valid like is added
    assert.equal(merged.posts.p1.likes[bob.pubkey].liked, true);
    assert.equal(merged.posts.p1.likes[alice.pubkey].liked, true);
  });

  it("drops delta post entry when existing post carries only forged interactions, and respects deletions/checkCanonical", async () => {
    const alice = makeSigner(72);
    const bob = makeSigner(73);
    const basePost = await signPostV3(alice, "p1");
    const delP2 = await signDeletionV3(alice, "p2");
    const base: FeedState = {
      owner: alice.pubkey,
      posts: { p1: basePost },
      following: [],
      deleted: { p2: delP2 },
    };

    const deltaOnlyForgedInteraction = {
      owner: alice.pubkey,
      posts: {
        // Existing p1 with only forged comment/like -> omitted from delta.posts
        p1: {
          ...basePost,
          comments: { [`${bob.pubkey}:c1`]: { id: "c1", post_id: "p1", author: bob.pubkey, text: "bad", timestamp: 1, sig: "ff".repeat(64), v: 3 } },
          likes: { [bob.pubkey]: { liked: true, ts: 999, sig: "ff".repeat(64), v: 3 } },
        },
        // Validly signed post for already-deleted p2 -> skipped
        p2: await signPostV3(alice, "p2"),
        // Validly signed non-canonical post -> dropped when checkCanonical: true
        p3: await signPostV3(alice, "p3", { community_id: "bad:slug" }),
      },
      following: [],
    };

    const res = await sanitizeFeedDelta(base, deltaOnlyForgedInteraction, alice.pubkey, undefined, { checkCanonical: true });
    assert.equal(res.dropped, true);
    assert.deepEqual(res.delta.posts, {});

    // Valid deletion tombstone in delta deletes base post via overlayFeed
    const validDelP1 = await signDeletionV3(alice, "p1");
    const delRes = await sanitizeFeedDelta(base, { owner: alice.pubkey, posts: {}, following: [], deleted: { p1: validDelP1 } }, alice.pubkey);
    assert.equal(delRes.dropped, false);
    const merged = overlayFeed(structuredClone(base), delRes.delta);
    assert.equal(merged.posts.p1, undefined);
    assert.ok(merged.deleted?.p1);
  });
});
