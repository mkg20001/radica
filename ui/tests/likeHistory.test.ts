import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { likesBy } from "../src/likeHistory.ts";
import type { Post } from "../src/types.ts";

const liker = "aa".repeat(32);
const other = "bb".repeat(32);
const hiddenAuthor = "cc".repeat(32);

function makePost(id: string, author: string, ts: number, likes: Post["likes"] = {}): Post {
  return {
    id,
    author,
    category: "thought",
    caption: `Post ${id}`,
    timestamp: ts,
    sig: "sig",
    likes,
    comments: {},
  };
}

test("likeHistory: likesBy returns liked posts newest-like-first, deduplicated, ignoring unliked", () => {
  const p1 = makePost("p1", other, 100, { [liker]: { liked: true, ts: 200, sig: "s1" } });
  const p2 = makePost("p2", other, 150, { [liker]: { liked: false, ts: 300, sig: "s2" } });
  const p3 = makePost("p3", other, 50, { [liker]: { liked: true, ts: 500, sig: "s3" } });

  const entries = likesBy([p1, p2, p3, p1], liker);
  assert.deepEqual(entries.map((e) => e.post.id), ["p3", "p1"]);
  assert.deepEqual(entries.map((e) => e.ts), [500, 200]);
});

test("likeHistory: likesBy applies Layer 2 hidePost filter while keeping author's own visible when unhidden", () => {
  const pHidden = makePost("h1", hiddenAuthor, 100, { [liker]: { liked: true, ts: 400, sig: "s1" } });
  const pOwn = makePost("own1", liker, 120, { [liker]: { liked: true, ts: 300, sig: "s2" } });
  const pOk = makePost("ok1", other, 140, { [liker]: { liked: true, ts: 200, sig: "s3" } });

  const entries = likesBy([pHidden, pOwn, pOk], liker, {
    hidePost: (p) => p.author === hiddenAuthor,
  });
  assert.deepEqual(entries.map((e) => e.post.id), ["own1", "ok1"]);
});

test("UI exposes Cyan colour theme and public Profile Likes tab", () => {
  const html = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");
  const css = readFileSync(fileURLToPath(new URL("../src/style.css", import.meta.url)), "utf8");
  assert.match(html, /id="accent-select"[\s\S]*?<option value="cyan">Cyan<\/option>/);
  assert.ok(css.includes('[data-accent="cyan"]'));
  assert.ok(css.includes('[data-theme="dark"][data-accent="cyan"]'));
  assert.match(html, /id="uview-tabs"[\s\S]*?data-tab="likes"/);
});
