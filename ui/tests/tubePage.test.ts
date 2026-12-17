// TASK-122: the Tube page (grid, tabs, channel, moderation, card actions) and the single post view fixes it relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setMaskBadWords } from "../src/caption.ts";
import type { Post } from "../src/types.ts";

const ME = "1".repeat(64);
const BOB = "2".repeat(64);
const EVE = "3".repeat(64);
const KEY = "c".repeat(64);
const H = (c: string) => c.repeat(64);
const vid = (c: string, poster = false) => `radica-video:${H(c)}:${KEY}${poster ? `:${H("f")}` : ""}`;
const post = (o: Partial<Post>): Post => ({ id: "p", author: BOB, category: "moment", caption: "", timestamp: 1, sig: "s", likes: {}, comments: {}, ...o });

// just enough DOM for createTubePage: elements by id with innerHTML / textContent / hidden and click listeners
type FakeEl = { innerHTML: string; textContent: string; hidden: boolean; src: string; alt: string; listeners: ((e: unknown) => void)[]; addEventListener: (t: string, f: (e: unknown) => void) => void; querySelectorAll: () => unknown[]; closest: () => null };
const els = new Map<string, FakeEl>();
const el = (id: string) => {
  if (!els.has(id)) els.set(id, { innerHTML: "", textContent: "", hidden: false, src: "", alt: "", listeners: [], addEventListener(_t, f) { this.listeners.push(f); }, querySelectorAll: () => [], closest: () => null });
  return els.get(id)!;
};
(globalThis as { document?: unknown }).document = { getElementById: el };
// a click whose target sits inside an element carrying `attr="value"`
const click = (id: string, attr: string, value: string) =>
  el(id).listeners.forEach((f) => f({ target: { closest: (sel: string) => (sel === `[${attr}]` ? { getAttribute: () => value, dataset: {} } : null) } }));

const { createTubePage } = await import("../src/tubePage.ts");

function setup(posts: Post[], over: Partial<Record<string, unknown>> = {}) {
  const calls = { watch: [] as Post[], report: [] as string[], hide: [] as string[], composer: 0, showMedia: 0 };
  const state = { hidden: new Set<string>(), reported: new Set<string>(), media: new Set<string>(), following: new Set<string>(), identity: true };
  const page = createTubePage({
    getPosts: () => posts,
    getMyPubkey: () => ME,
    getHiddenAuthors: () => state.hidden,
    getReportedTargets: () => state.reported,
    getReportedMedia: () => state.media,
    getFollowing: () => state.following,
    getCaption: (p) => p.caption,
    getAuthorName: (pk) => ({ [ME]: "Me", [BOB]: "Bob", [EVE]: "Eve" })[pk] ?? "?",
    getAuthorAvatar: (pk) => `avatar:${pk.slice(0, 2)}`,
    formatTimeAgo: (ts) => `${ts}s ago`,
    showMedia: () => void calls.showMedia++,
    openWatch: (p) => void calls.watch.push(p),
    reportPost: async (a, id) => void calls.report.push(`${a}:${id}`),
    hideAuthor: (pk) => void calls.hide.push(pk),
    openComposer: () => void calls.composer++,
    requireIdentity: () => state.identity,
    ...over,
  });
  return { page, calls, state };
}
const cards = () => (el("tube-grid").innerHTML.match(/<article class="tube-card">/g) ?? []).length;

const POSTS: Post[] = [
  post({ id: "m1", author: ME, timestamp: 50, media_uri: vid("a"), caption: "My clip" }),
  post({ id: "b1", author: BOB, timestamp: 40, media_uri: vid("b", true), caption: "\nBob's long ride\nmore" }),
  post({ id: "b2", author: BOB, timestamp: 30, media_uri: vid("d"), caption: "" }),
  post({ id: "e1", author: EVE, timestamp: 60, media_uri: vid("e"), caption: "<b>shit</b> happens", is_nsfw: true }),
  post({ id: "t1", author: EVE, timestamp: 70, caption: "text only" }),
];

test("Tube grid: video posts only, newest first, titles escaped and masked, poster only when the URI names one", () => {
  const { page, calls } = setup(POSTS);
  page.open();
  const html = el("tube-grid").innerHTML;
  assert.equal(cards(), 4);
  assert.equal(el("tube-count-pill").textContent, "4 videos");
  assert.equal(el("tube-empty").hidden, true);
  const order = [...html.matchAll(/data-tube-channel="([0-9a-f]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, [EVE, ME, BOB, BOB]);
  assert.ok(/>Bob(&#39;|')s long ride<\/h4>/.test(html), "title = first non-blank line");
  assert.ok(html.includes(">Bob</h4>"), "empty caption falls back to the author name");
  assert.ok(!html.includes("<b>shit"), "caption HTML is escaped");
  assert.ok(html.includes("****"), "profanity masked by default");
  assert.equal((html.match(/data-vposter=/g) ?? []).length, 1);
  assert.ok(html.includes(`tube-thumb nsfw-shielded`), "NSFW thumb is blurred");
  assert.equal((html.match(/nsfw-shielded/g) ?? []).length, 1);
  assert.ok(calls.showMedia >= 1, "posters are filled through showMedia");
});

test("Tube grid: maskBadWords off shows the word (still escaped)", (t) => {
  t.after(() => setMaskBadWords(true));
  setMaskBadWords(false);
  const { page } = setup(POSTS);
  page.open();
  assert.ok(el("tube-grid").innerHTML.includes("&#60;b&#62;shit&#60;/b&#62; happens"));
});

test("Tube grid: hidden, reported, AI-held and reported-media videos are dropped; own videos always stay", () => {
  const { page, state } = setup(POSTS);
  state.hidden = new Set([EVE, ME]);
  state.reported = new Set([`${BOB}:b1`, `${ME}:m1`]); // reportedTargets carries AI helper holds too
  state.media = new Set([H("d"), H("a")]);
  page.render();
  const html = el("tube-grid").innerHTML;
  assert.equal(cards(), 1);
  assert.ok(html.includes(`data-tube-channel="${ME}"`));
  assert.equal(el("tube-count-pill").textContent, "1 video");
});

test("Tube grid: Report and Hide author on others' cards only, wired to the deps", () => {
  const { page, calls } = setup(POSTS);
  page.open();
  const html = el("tube-grid").innerHTML;
  assert.equal((html.match(/data-tube-report=/g) ?? []).length, 3);
  assert.equal((html.match(/data-tube-hide=/g) ?? []).length, 3);
  assert.ok(!html.includes(`data-tube-hide="${ME}"`));
  click("tube-grid", "data-tube-report", "0");
  click("tube-grid", "data-tube-hide", BOB);
  click("tube-grid", "data-tube-watch", "2");
  click("tube-grid", "data-tube-watch", "99"); // stale index: nothing
  assert.deepEqual(calls.report, [`${EVE}:e1`]);
  assert.deepEqual(calls.hide, [BOB]);
  assert.deepEqual(calls.watch.map((p) => p.id), ["b1"]);
});

test("Tube: Following tab, channel view and back, render signature", () => {
  const { page, state, calls } = setup(POSTS);
  page.open();
  state.following = new Set([BOB]);
  const tabBtns: { dataset: { tubeTab: string }; classList: { toggle: () => void }; setAttribute: () => void }[] = [];
  el("tube-filter-tabs").querySelectorAll = () => tabBtns;
  el("tube-filter-tabs").listeners.forEach((f) => f({ target: { closest: () => ({ dataset: { tubeTab: "following" } }) } }));
  assert.equal(cards(), 3, "Bob's two and my own");
  assert.ok(!el("tube-grid").innerHTML.includes(EVE));

  state.following = new Set();
  page.render();
  assert.equal(cards(), 1, "own videos stay under Following");
  el("tube-filter-tabs").listeners.forEach((f) => f({ target: { closest: () => ({ dataset: { tubeTab: "all" } }) } }));

  click("tube-grid", "data-tube-channel", BOB);
  assert.equal(cards(), 2);
  assert.equal(el("tube-channel-bar").hidden, false);
  assert.equal(el("tube-filter-tabs").hidden, true);
  assert.equal(el("tube-channel-name").textContent, "Bob");
  assert.equal(el("tube-channel-avatar").src, "avatar:22");
  state.hidden = new Set([BOB]);
  page.render();
  assert.equal(cards(), 0, "a channel is moderated too");
  assert.equal(el("tube-empty").hidden, false);
  assert.equal(el("tube-empty").textContent, "No videos from this author.");
  state.hidden = new Set();

  el("tube-channel-back").listeners.forEach((f) => f({}));
  assert.equal(cards(), 4);
  assert.equal(el("tube-channel-bar").hidden, true);

  // unchanged data: the grid is not rewritten (no poster flash on feed polls)
  const before = calls.showMedia;
  el("tube-grid").innerHTML = "untouched";
  page.render();
  assert.equal(el("tube-grid").innerHTML, "untouched");
  assert.equal(calls.showMedia, before);
  // open() always re-renders and leaves the channel
  page.open();
  assert.equal(cards(), 4);
});

test("Tube: Post a video asks for an identity first", () => {
  const { page, calls, state } = setup(POSTS);
  page.open();
  const post = () => el("tube-post-btn").listeners.at(-1)!({});
  state.identity = false;
  post();
  assert.equal(calls.composer, 0);
  state.identity = true;
  post();
  assert.equal(calls.composer, 1);
});

test("Tube: an empty node shows the empty state", () => {
  const { page } = setup([post({ id: "t", caption: "no video" })]);
  page.open();
  assert.equal(cards(), 0);
  assert.equal(el("tube-empty").hidden, false);
  assert.equal(el("tube-count-pill").textContent, "0 videos");
});

// main.ts cannot run under node: the two reality-check defects are checked on its source, like moments.test.ts does.
const mainTs = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const fn = (name: string) => {
  const i = mainTs.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  return mainTs.slice(i, mainTs.indexOf("\n}\n", i));
};

test("single post view: a re-render keeps a playing or loading video node (defect 1)", () => {
  const body = fn("renderSinglePostContent");
  const keep = body.indexOf("liveMedia.querySelector(\"video, .video-load:disabled\")");
  const rewrite = body.indexOf("singlePostBody.innerHTML = buildPostCardHtml(");
  const put = body.indexOf("?.replaceWith(keepMedia)");
  assert.ok(keep > 0 && rewrite > keep && put > rewrite, "kept before the rewrite, put back after it");
  assert.ok(mainTs.includes('const domPrefix = singleView ? "single-" : "";') && body.includes("`single-media-${post.id}`"), "same id as the card's media node");
  // renderTimeline still refreshes the view (comments, likes), the player survives it
  assert.ok(fn("renderTimeline").includes("renderSinglePostIfOpen()"));
});

test("single post view: closing stops, cancels, empties the player and forgets the cached file (defect 2)", () => {
  const release = fn("releaseSinglePostVideos");
  for (const s of ["entry.cancel()", "activeInlineVideos.delete(entry)", "v.pause()", 'v.removeAttribute("src")', "v.load()", "forgetVideoUrl(v.dataset.video)"]) {
    assert.ok(release.includes(s), s);
  }
  const close = fn("closeSinglePostModal");
  assert.ok(close.includes("releaseSinglePostVideos()"));
  assert.ok(close.includes('classList.remove("tube-watch")'));
  assert.ok(close.includes('singlePostBody.innerHTML = ""'));
  // the media_uri the release reads is put on the <video> when it replaces the Play button
  assert.ok(mainTs.includes("v.dataset.video = btn.dataset.video;"));
  // switching to another post, or the post becoming hidden / gone, releases too
  assert.ok(fn("openSinglePostModal").includes("releaseSinglePostVideos()"));
  assert.ok(fn("renderSinglePostIfOpen").includes("releaseSinglePostVideos()"));
});

test("watch mode: autostart skips NSFW and WoT-shielded posts; Tube is a routed rail page", () => {
  const open = fn("openSinglePostModal");
  assert.ok(open.includes('classList.toggle("tube-watch", Boolean(opts?.watch))'));
  assert.ok(/if \(!opts\?\.watch \|\| post\.is_nsfw \|\| singlePostBody\.querySelector\("\.gram-card\.wot-shielded"\)\) return;/.test(open));
  assert.ok(mainTs.includes('[tubeModal, "open-tube-btn"]') && mainTs.includes('[tubeModal, "tube"]'));
  assert.ok(mainTs.includes("if (isOpen(tubeModal)) tubePage.render();"));
  assert.ok(mainTs.includes("openWatch: (p) => void openSinglePostModal(p.id, p.author, { watch: true })"));
  assert.ok(mainTs.includes("getReportedTargets: () => getModerationPolicy().reportedTargets"));
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(/id="open-tube-btn"/.test(html));
  assert.ok(/<div id="tube-modal" class="rail-page"[^>]*role="region"[^>]*aria-label="Tube"/.test(html));
  assert.ok(/<details><summary>[^<]*Tube<\/summary>/.test(html), "#guide-modal has a Tube section");
});
