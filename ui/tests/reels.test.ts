import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterVideoReels,
  isVideoReelPost,
  parseBlobVideoRef,
  resolveMomentsBackAction,
  stepReelIndex,
  videoTitle,
} from "../src/reels.ts";
import type { Post } from "../src/types.ts";

const HASH1 = "a".repeat(64);
const HASH2 = "b".repeat(64);
const AUTH1 = "1".repeat(64);
const AUTH2 = "2".repeat(64);

function makePost(overrides: Partial<Post>): Post {
  return {
    id: "p1",
    author: AUTH1,
    category: "moment",
    caption: "",
    timestamp: 1000,
    sig: "sig",
    likes: {},
    comments: {},
    ...overrides,
  };
}

const KEY = "c".repeat(64);
const video = (hash: string) => `radica-video:${hash}:${KEY}`;

test("reels: parseBlobVideoRef still reads the legacy token (moderation only)", async () => {
  assert.deepEqual(parseBlobVideoRef(`Sunset timelapse\n\nradica-video-blob:${HASH1}|42`), { hash: HASH1, durationSec: 42 });
  assert.deepEqual(parseBlobVideoRef(`radica-video-blob:${HASH1.toUpperCase()}`), { hash: HASH1 });
  assert.equal(parseBlobVideoRef("plain post"), null);
  assert.equal(parseBlobVideoRef(`radica-video-blob:${HASH1}x`), null);
  // the publisher is gone (TASK-121)
  const mod = (await import("../src/reels.ts")) as Record<string, unknown>;
  assert.equal(mod.formatBlobVideoCaption, undefined);
  assert.equal(mod.VIDEO_BLOB_PREFIX, undefined);
});

test("reels: isVideoReelPost detects radica-video: posts only; a blob token is no longer a Reel", () => {
  assert.equal(isVideoReelPost(makePost({ media_uri: `radica-video:${HASH1}|001122` })), false);
  assert.equal(isVideoReelPost(makePost({ media_uri: video(HASH1) })), true);
  assert.equal(isVideoReelPost(makePost({ caption: `Watch\n\nradica-video-blob:${HASH2}|90` })), false);
  assert.equal(isVideoReelPost(makePost({ caption: "Just text", media_uri: "radica-media:" + HASH1 })), false);
});

test("reels: filterVideoReels drops blob-token posts (unplayable) even from their author", () => {
  const posts: Post[] = [
    makePost({ id: "b1", author: AUTH1, caption: `radica-video-blob:${HASH1}` }),
    makePost({ id: "b2", author: AUTH2, caption: `radica-video-blob:${HASH2}` }),
    makePost({ id: "v1", author: AUTH2, media_uri: video(HASH1) }),
  ];
  assert.deepEqual(filterVideoReels(posts, { myPubkey: AUTH1 }).map((p) => p.id), ["v1"]);
});

test("reels: filterVideoReels applies moderation (hidden, reported, own-post exception) and sorts newest first", () => {
  const posts: Post[] = [
    makePost({ id: "v1", author: AUTH1, timestamp: 100, media_uri: video(HASH1) }),
    makePost({ id: "v2", author: AUTH2, timestamp: 300, media_uri: video(HASH2) }),
    makePost({ id: "v3", author: AUTH2, timestamp: 200, media_uri: video(HASH1) }),
  ];

  // Reported v2 is hidden for others, but v3 stays
  const res = filterVideoReels(posts, {
    myPubkey: AUTH1,
    reported: new Set([`${AUTH2}:v2`]),
  });
  assert.deepEqual(res.map((p) => p.id), ["v3", "v1"]);

  // Hidden author removes all of AUTH2
  const res2 = filterVideoReels(posts, {
    myPubkey: AUTH1,
    hiddenAuthors: new Set([AUTH2]),
  });
  assert.deepEqual(res2.map((p) => p.id), ["v1"]);

  // Reported media hash (the manifest hash) filters others' videos while preserving own posts
  const res3 = filterVideoReels(posts, {
    myPubkey: AUTH1,
    reportedMedia: new Set([HASH1]),
  });
  assert.deepEqual(res3.map((p) => p.id), ["v2", "v1"]);

  // the author still sees their own reported / hidden-author video
  const res4 = filterVideoReels(posts, { myPubkey: AUTH2, hiddenAuthors: new Set([AUTH2]), reported: new Set([`${AUTH2}:v2`]), reportedMedia: new Set([HASH2]) });
  assert.deepEqual(res4.map((p) => p.id), ["v2", "v3", "v1"]);
});

test("reels: stepReelIndex clamps safely", () => {
  assert.equal(stepReelIndex(0, -1, 3), 0);
  assert.equal(stepReelIndex(0, 1, 3), 1);
  assert.equal(stepReelIndex(2, 1, 3), 2);
  assert.equal(stepReelIndex(0, 1, 0), 0);
});

test("reels: resolveMomentsBackAction covers exit-reels, clear-stale-reels, close-moments, and none", () => {
  assert.equal(resolveMomentsBackAction({ mediaOpen: true, filter: "reels", bodyHasReelsClass: true }), "exit-reels");
  assert.equal(resolveMomentsBackAction({ mediaOpen: true, filter: "all", bodyHasReelsClass: true }), "exit-reels");
  assert.equal(resolveMomentsBackAction({ mediaOpen: false, filter: "reels", bodyHasReelsClass: false }), "clear-stale-reels");
  assert.equal(resolveMomentsBackAction({ mediaOpen: false, filter: "all", bodyHasReelsClass: true }), "clear-stale-reels");
  assert.equal(resolveMomentsBackAction({ mediaOpen: true, filter: "all", bodyHasReelsClass: false }), "close-moments");
  assert.equal(resolveMomentsBackAction({ mediaOpen: false, filter: "all", bodyHasReelsClass: false }), "none");
});

test("TASK-122: filterVideoReels author keeps one channel, still moderated, own posts kept, combines with onlyFollowing", () => {
  const AUTH3 = "3".repeat(64);
  const posts: Post[] = [
    makePost({ id: "a1", author: AUTH1, timestamp: 100, media_uri: video(HASH1) }),
    makePost({ id: "b1", author: AUTH2, timestamp: 400, media_uri: video(HASH1) }),
    makePost({ id: "b2", author: AUTH2, timestamp: 300, media_uri: video(HASH2) }),
    makePost({ id: "b3", author: AUTH2, timestamp: 200, media_uri: video("d".repeat(64)) }),
    makePost({ id: "b4", author: AUTH2, timestamp: 250, media_uri: video("e".repeat(64)) }),
    makePost({ id: "bt", author: AUTH2, timestamp: 500, caption: "text only" }),
    makePost({ id: "c1", author: AUTH3, timestamp: 600, media_uri: video(HASH2) }),
  ];
  const ids = (o: Parameters<typeof filterVideoReels>[1]) => filterVideoReels(posts, o).map((p) => p.id);

  assert.deepEqual(ids({ myPubkey: AUTH1, author: AUTH2 }), ["b1", "b2", "b4", "b3"]);
  assert.deepEqual(ids({ author: AUTH3 }), ["c1"]);
  assert.deepEqual(ids({ author: "f".repeat(64) }), []);
  // empty author = no channel filter
  assert.deepEqual(ids({ author: "" }).length, 6);

  // moderation still applies inside a channel: reported post, reported media, AI hold (in reported), hidden author
  const aiHeld = `${AUTH2}:b4`;
  assert.deepEqual(ids({ myPubkey: AUTH1, author: AUTH2, reported: new Set([`${AUTH2}:b2`, aiHeld]), reportedMedia: new Set(["d".repeat(64)]) }), ["b1"]);
  assert.deepEqual(ids({ myPubkey: AUTH1, author: AUTH2, hiddenAuthors: new Set([AUTH2]) }), []);

  // the author still sees their own channel whole
  assert.deepEqual(ids({ myPubkey: AUTH2, author: AUTH2, hiddenAuthors: new Set([AUTH2]), reported: new Set([`${AUTH2}:b2`, aiHeld]), reportedMedia: new Set([HASH1]) }), ["b1", "b2", "b4", "b3"]);

  // with onlyFollowing: a followed channel shows, an unfollowed one is empty, own channel always shows
  const following = new Set([AUTH2]);
  assert.deepEqual(ids({ myPubkey: AUTH1, author: AUTH2, following, onlyFollowing: true }), ["b1", "b2", "b4", "b3"]);
  assert.deepEqual(ids({ myPubkey: AUTH1, author: AUTH3, following, onlyFollowing: true }), []);
  assert.deepEqual(ids({ myPubkey: AUTH1, author: AUTH1, following, onlyFollowing: true }), ["a1"]);
});

test("TASK-122: videoTitle is the first non-blank caption line as plain text, capped, with a fallback", () => {
  const nameOf = (pk: string) => (pk === AUTH2 ? "Bob" : "?");
  assert.equal(videoTitle("\n  \n Sunset over the hills \nsecond line", "Alice"), "Sunset over the hills");
  assert.equal(videoTitle("\r\n\r\nWindows line\r\nnext", "Alice"), "Windows line");
  assert.equal(videoTitle(`Jam with @${AUTH2} tonight`, "Alice", nameOf), "Jam with @Bob tonight");
  // without nameOf a mention shows the short key, never the 64-char hex
  assert.equal(videoTitle(`hi @${AUTH2}`, "Alice"), `hi @${AUTH2.slice(0, 8)}`);
  assert.equal(videoTitle("Watch [the trailer](https://example.org/x) now", "Alice"), "Watch the trailer now");
  assert.equal(videoTitle("a\t\t b    c", "Alice"), "a b c");
  assert.equal(videoTitle("", "Alice"), "Alice");
  assert.equal(videoTitle("  \n\t\n ", "Alice"), "Alice");
  assert.equal(videoTitle(undefined as unknown as string, "Alice"), "Alice");

  const exact = "x".repeat(100);
  assert.equal(videoTitle(exact, "A"), exact);
  const long = videoTitle("y".repeat(250), "A");
  assert.equal(long.length, 100);
  assert.ok(long.endsWith("…"));
  assert.equal(long, `${"y".repeat(99)}…`);
});
