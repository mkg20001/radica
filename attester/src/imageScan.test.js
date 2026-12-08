import test from "node:test";
import assert from "node:assert/strict";
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "./core.js";
import { postImages, scanPosts, MAX_IMAGE_BYTES } from "./imageScan.js";

const A = "a".repeat(64);
const NOW = 1_800_000_000_000;
const DAY = 864e5;
const img = (s) => {
  const bytes = Buffer.from(s);
  const hash = bytesToHex(blake3(bytes));
  return { bytes, hash, uri: `radica-media:${hash}`, data: `data:image/png;base64,${bytes.toString("base64")}` };
};
const feed = (posts) => JSON.stringify({ posts: Object.fromEntries(posts.map((p) => [p.id, { author: A, timestamp: NOW, caption: "", ...p }])) });
const post = (key, ...images) => ({ key, uris: images.map((i) => i.uri) });
/** Fakes over a set of images: the "model" scores each image by its text, `n` or `n:name`. */
function fakes(...images) {
  const store = new Map(images.map((i) => [i.hash, i.bytes]));
  const calls = { get: 0, scan: 0 };
  const deps = {
    scores: {},
    getBytes: async (h) => (calls.get++, store.get(h) ?? null),
    scan: async (b) => (calls.scan++, parseFloat(b.toString())),
    log: () => {},
  };
  return { calls, deps };
}

test("postImages keeps image refs and inline images, newest first", () => {
  const a = img("one"), b = img("two");
  const out = postImages(feed([
    { id: "old", media_uri: a.uri, timestamp: NOW - 2 * DAY },
    { id: "carousel", media_uri: `${a.uri} ${b.data}` }, // image-only: no caption
  ]), A, NOW);
  assert.deepEqual(out, [{ key: `${A}:carousel`, uris: [a.uri, b.data] }, { key: `${A}:old`, uris: [a.uri] }]);
});

test("postImages ignores video, links, old posts, other authors, immune authors and junk", () => {
  const a = img("one");
  for (const media_uri of ["data:video/mp4;base64,AAAA", "https://example.com/x.jpg", "radica-media:xyz", "", 5])
    assert.deepEqual(postImages(feed([{ id: "p", media_uri }]), A, NOW), []);
  assert.deepEqual(postImages(feed([{ id: "p", media_uri: a.uri, timestamp: NOW - 8 * DAY }]), A, NOW), []);
  assert.deepEqual(postImages(feed([{ id: "p", media_uri: a.uri, timestamp: undefined }]), A, NOW), []);
  assert.deepEqual(postImages(feed([{ id: "p", media_uri: a.uri, author: "b".repeat(64) }]), A, NOW), []);
  assert.deepEqual(postImages(feed([{ id: "p", media_uri: a.uri }]), A, NOW, new Set([A])), []);
  for (const raw of [null, "", "not json", "{}", '{"posts":{"x":null}}']) assert.deepEqual(postImages(raw, A, NOW), []);
});

test("thresholds: 0.8 flags, 0.5 to 0.8 only logs, a post takes its worst image", async () => {
  const [low, mid, almost, block, high] = ["0.49", "0.5", "0.79", "0.8", "0.93"].map(img);
  const { deps } = fakes(low, mid, almost, block, high);
  const logged = [];
  deps.log = (...a) => logged.push(a[1]);
  const flagged = await scanPosts(
    [post("low", low), post("mid", mid), post("almost", almost), post("block", block), post("carousel", low, high, block)],
    deps,
  );
  assert.deepEqual(flagged, [{ key: "block", score: 0.8 }, { key: "carousel", score: 0.93 }]);
  assert.deepEqual(logged, ["mid", "almost"]);
});

test("an image is fetched and scored once, whatever post carries it, inline or not", async () => {
  const bad = img("0.9:once");
  const { calls, deps } = fakes(bad);
  const posts = [post("a", bad), post("b", bad), { key: "c", uris: [bad.data] }];
  assert.equal((await scanPosts(posts, deps)).length, 3);
  assert.equal((await scanPosts(posts, deps)).length, 3); // from the cache
  assert.deepEqual(calls, { get: 1, scan: 1 });
  assert.deepEqual(deps.scores, { [bad.hash]: 0.9 });
});

test("bytes that do not hash to the ref are not scanned or cached", async () => {
  const wanted = img("0.1:wanted"), other = img("0.9:other");
  const { calls, deps } = fakes();
  deps.getBytes = async () => other.bytes;
  assert.deepEqual(await scanPosts([post("p", wanted)], deps), []);
  assert.equal(calls.scan, 0);
  assert.deepEqual(deps.scores, {});
});

test("over the byte cap is refused without scanning, fetched or inline", async () => {
  const big = img("x".repeat(MAX_IMAGE_BYTES + 1)), huge = img("y".repeat(MAX_IMAGE_BYTES + 1));
  const { calls, deps } = fakes(big);
  assert.deepEqual(await scanPosts([post("a", big), { key: "b", uris: [huge.data] }], deps), []);
  assert.equal(calls.scan, 0);
  assert.deepEqual(deps.scores, { [big.hash]: -1, [huge.hash]: -1 });
});

test("at most `limit` new images per pass, the rest on the next; cached ones are free", async () => {
  const images = Array.from({ length: 12 }, (_, i) => img(`0.9:limit${i}`));
  const { calls, deps } = fakes(...images);
  const posts = images.map((x, i) => post(`p${i}`, x));
  assert.equal((await scanPosts(posts, deps)).length, 10);
  assert.equal(calls.scan, 10);
  assert.equal((await scanPosts(posts, deps)).length, 12);
  assert.equal(calls.scan, 12);
});

test("an image that cannot be fetched is skipped after 3 tries, so it does not starve the limit", async () => {
  const gone = img("0.9:gone"), there = img("0.9:there");
  const { calls, deps } = fakes(there);
  const posts = [post("gone", gone), post("there", there)];
  for (let i = 0; i < 3; i++) assert.deepEqual(await scanPosts(posts, { ...deps, limit: 1 }), []);
  assert.deepEqual(await scanPosts(posts, { ...deps, limit: 1 }), [{ key: "there", score: 0.9 }]);
  assert.equal(calls.get, 4);
  assert.equal(deps.scores[gone.hash], undefined);
});

test("a scanner error is not cached and does not stop the other posts", async () => {
  const flaky = img("0.9:flaky"), fine = img("0.9:fine");
  const { deps } = fakes(flaky, fine);
  const scan = deps.scan;
  const failing = async (b) => {
    if (b.equals(flaky.bytes)) throw new Error("boom");
    return scan(b);
  };
  const posts = [post("flaky", flaky), post("fine", fine)];
  assert.deepEqual(await scanPosts(posts, { ...deps, scan: failing }), [{ key: "fine", score: 0.9 }]);
  assert.equal(deps.scores[flaky.hash], undefined);
  assert.equal((await scanPosts(posts, deps)).length, 2);
});
