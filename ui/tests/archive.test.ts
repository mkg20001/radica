// TASK-120: the public archive's store (archive/src/store.js) and one pass of archive/src/main.js, offline.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { createStore } from "../../archive/src/store.js";
import { AUTHOR_LOGS, SHARED_LOGS, pass } from "../../archive/src/main.js";
import { bytesToHex, commentMsg3, deleteMsg3, grindNonce, postMsg3 } from "../src/crypto.ts";
import { appPath } from "../src/whoiam.ts";
import { AI_REPORTERS, RADICA_MAINTAINER, logEntryMessage } from "../../shared/protocol.js";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));
const enc = new TextEncoder();
const app = appPath();

const signer = (seed: number) => {
  const sk = new Uint8Array(32).fill(seed);
  return { pk: bytesToHex(ed.getPublicKey(sk)), sign: async (m: string) => bytesToHex(await ed.signAsync(enc.encode(m), sk)) };
};
type Signer = ReturnType<typeof signer>;
const MAINT = signer(1), ALICE = signer(2), BOB = signer(3), MOD = signer(4), USER = signer(5);
const AI = signer(6); // stands for an AI helper: the archive must ignore its holds whoever it is

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup(maxBytes = 1 << 20) {
  const dir = mkdtempSync(join(tmpdir(), "archive-"));
  dirs.push(dir);
  const logs: string[] = [];
  const open = (max = maxBytes) =>
    createStore({ dir, app, maxBytes: max, log: (...a: unknown[]) => logs.push(a.join(" ")), maintainer: MAINT.pk, defaultMods: [] });
  const load = (file: string) => (existsSync(join(dir, file)) ? JSON.parse(gunzipSync(readFileSync(join(dir, file))).toString()) : null);
  const feed = (s: Signer) => load(`feed-${s.pk}.json.gz`);
  const entries = (name: string) => load(`log-${name.replace("/", "-")}.json.gz`)?.entries ?? null;
  const size = () => readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  return { dir, logs, open, store: open(), feed, entries, size };
}

let ts = 1000;
async function entry(name: string, s: Signer, id: string, body: unknown, at = ++ts) {
  const b = typeof body === "string" ? body : JSON.stringify(body);
  return { author: s.pk, id, ts: at, body: b, sig: await s.sign(logEntryMessage(name, app, s.pk, id, at, b)) };
}
const net = (...es: { author: string; id: string }[]) => Object.fromEntries(es.map((e) => [`${e.author}:${e.id}`, e]));

async function post(s: Signer, id: string, extra: Record<string, unknown> = {}) {
  const p: any = { id, author: s.pk, category: "thought", caption: `post ${id}`, timestamp: 1000, sig: "", v: 3, likes: {}, comments: {}, ...extra };
  p.sig = await s.sign(postMsg3(p));
  return p;
}
async function comment(owner: Signer, s: Signer, postId: string, id: string, text: string, above = "") {
  const c: any = { id, post_id: postId, author: s.pk, text, timestamp: 1100, sig: "", v: 3, nonce: 0 };
  let from = 0;
  do {
    c.nonce = owner === s ? from : grindNonce((n) => commentMsg3(owner.pk, { ...c, nonce: n }), from);
    from = c.nonce + 1;
    c.sig = await s.sign(commentMsg3(owner.pk, c));
  } while (above && !(c.sig > above)); // the feed contract keeps the higher signature
  return c;
}
const feedOf = (s: Signer, posts: any[], extra: Record<string, unknown> = {}) => ({
  owner: s.pk, following: [], posts: Object.fromEntries(posts.map((p) => [p.id, p])), ...extra,
});
const withComments = (p: any, ...cs: any[]) => ({ ...p, comments: Object.fromEntries(cs.map((c) => [`${c.author}:${c.id}`, c])) });

const blocklist = (s: Signer) => `blocklist/${s.pk}`;
/** A curator's `report` / `block` / `mod` / `dismiss` entry, merged into the store. */
async function curate(store: any, curator: Signer, body: Record<string, unknown>) {
  const name = blocklist(curator);
  await store.addLog(name, net(await entry(name, curator, `c${ts}`, body)));
}

describe("archive: signed records only", () => {
  it("never stores a forged, misfiled or wrong-log entry", async () => {
    const t = setup();
    const good = await entry("people", ALICE, "a", { type: "hello" });
    const forged = { ...(await entry("people", BOB, "b", { type: "hello" })), body: "changed" };
    const otherLog = await entry("handles", BOB, "h", { type: "hello" });
    await t.store.addLog("people", { ...net(good, forged, otherLog), [`${BOB.pk}:zzz`]: good });
    assert.deepEqual(Object.keys(t.entries("people")), [`${ALICE.pk}:a`]);
    // a tampered copy of a stored entry does not replace it
    await t.store.addLog("people", net({ ...good, body: "changed", ts: good.ts + 1 }));
    assert.equal(t.entries("people")[`${ALICE.pk}:a`].body, good.body);
  });

  it("never stores a forged post, comment or a feed of someone else", async () => {
    const t = setup();
    const c = await comment(ALICE, BOB, "p1", "c1", "hi");
    const p1 = withComments(await post(ALICE, "p1"), c, { ...c, id: "c2" });
    const forged = { ...(await post(ALICE, "p2")), caption: "not what was signed" };
    const notHers = await post(BOB, "p3");
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [p1, forged, notHers]));
    assert.deepEqual(Object.keys(t.feed(ALICE).posts), ["p1"]);
    assert.deepEqual(Object.keys(t.feed(ALICE).posts.p1.comments), [`${BOB.pk}:c1`]);
    await t.store.addFeed("../x", feedOf(ALICE, [p1]));
    await t.store.addFeed(MOD.pk, { garbage: true });
    assert.deepEqual(readdirSync(t.dir), [`feed-${ALICE.pk}.json.gz`]);
  });

  it("keeps what the network dropped, and the newer (ts, sig) of an entry", async () => {
    const t = setup();
    const a = await entry("people", ALICE, "a", "old", 10), b = await entry("people", BOB, "b", "x", 10);
    await t.store.addLog("people", net(a, b));
    const newer = await entry("people", ALICE, "a", "new", 20);
    await t.store.addLog("people", net(newer));
    await t.store.addLog("people", net(a)); // a stale node serves the old one again
    await t.store.addLog("people", {});
    assert.equal(t.entries("people")[`${ALICE.pk}:a`].body, "new");
    assert.ok(t.entries("people")[`${BOB.pk}:b`]);

    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [await post(ALICE, "p1"), await post(ALICE, "p2")]));
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [await post(ALICE, "p3")]));
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, []));
    assert.deepEqual(Object.keys(t.feed(ALICE).posts).sort(), ["p1", "p2", "p3"]);
  });
});

describe("archive: author deletions", () => {
  it("a tombstone drops the post for good", async () => {
    const t = setup();
    const p1 = await post(ALICE, "p1");
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [p1]));
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [], { deleted: { p1: { v: 3, sig: await ALICE.sign(deleteMsg3(ALICE.pk, "p1")) } } }));
    assert.deepEqual(t.feed(ALICE).posts, {});
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [p1])); // an old copy of the feed
    assert.deepEqual(t.feed(ALICE).posts, {});
    assert.ok(t.feed(ALICE).deleted.p1);
  });

  it("a deleted comment replaces the old text", async () => {
    const t = setup();
    const c = await comment(ALICE, ALICE, "p1", "c1", "secret");
    const p1 = await post(ALICE, "p1");
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [withComments(p1, c)]));
    const gone = await comment(ALICE, ALICE, "p1", "c1", "", c.sig);
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [withComments(p1, gone)]));
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [withComments(p1, c)])); // an old copy of the feed
    assert.equal(t.feed(ALICE).posts.p1.comments[`${ALICE.pk}:c1`].text, "");
  });
});

describe("archive: curator removals", () => {
  async function filled() {
    const t = setup();
    const c = await comment(ALICE, BOB, "p1", "c1", "rude");
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [withComments(await post(ALICE, "p1"), c), await post(ALICE, "p2")]));
    await t.store.addFeed(BOB.pk, feedOf(BOB, [await post(BOB, "b1")]));
    await t.store.addLog("people", net(await entry("people", ALICE, "a", {}), await entry("people", BOB, "b", {})));
    const fh = `fh/${BOB.pk}`;
    await t.store.addLog(fh, net(await entry(fh, BOB, "f", {})));
    return t;
  }

  it("report: drops the post and the comment from stored files, and a withdrawn report lets the network's copy back", async () => {
    const t = await filled();
    await curate(t.store, MAINT, { type: "report", target: `${ALICE.pk}:p2` });
    await curate(t.store, MAINT, { type: "report", target: `${BOB.pk}:c1` });
    t.store.purge();
    assert.deepEqual(Object.keys(t.feed(ALICE).posts), ["p1"]);
    assert.deepEqual(t.feed(ALICE).posts.p1.comments, {});
    await curate(t.store, MAINT, { type: "report", target: `${ALICE.pk}:p2`, on: false });
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [await post(ALICE, "p2")]));
    assert.deepEqual(Object.keys(t.feed(ALICE).posts).sort(), ["p1", "p2"]);
  });

  it("report: a moderator appointed by the maintainer removes a log entry and every post with the same media", async () => {
    const t = await filled();
    const caption = `clip radica-video-blob:${"ab".repeat(32)}`;
    await t.store.addFeed(USER.pk, feedOf(USER, [await post(USER, "m1", { caption }), await post(USER, "m2")]));
    await curate(t.store, MAINT, { type: "mod", target: MOD.pk, on: true });
    assert.ok(t.store.curators().includes(MOD.pk));
    await curate(t.store, MOD, { type: "report", target: `${ALICE.pk}:a` });
    await curate(t.store, MOD, { type: "report", target: `${ALICE.pk}:other`, media: "ab".repeat(32) });
    t.store.purge();
    assert.deepEqual(Object.keys(t.entries("people")), [`${BOB.pk}:b`]);
    assert.deepEqual(Object.keys(t.feed(USER).posts), ["m2"]);
  });

  it("block: drops feed, own logs, comments, likes and shared entries, and stops fetching, also after a restart", async () => {
    const t = await filled();
    assert.ok(t.store.authors().includes(BOB.pk));
    await curate(t.store, MAINT, { type: "block", target: BOB.pk });
    const store = t.open(); // rules come from the stored blocklist
    store.purge();
    assert.equal(t.feed(BOB), null);
    assert.equal(t.entries(`fh/${BOB.pk}`), null);
    assert.deepEqual(Object.keys(t.entries("people")), [`${ALICE.pk}:a`]);
    assert.deepEqual(t.feed(ALICE).posts.p1.comments, {});
    assert.ok(!store.authors().includes(BOB.pk) && store.authors().includes(ALICE.pk));
    // the network still serves it: nothing comes back
    await store.addFeed(BOB.pk, feedOf(BOB, [await post(BOB, "b2")]));
    const fh = `fh/${BOB.pk}`;
    await store.addLog(fh, net(await entry(fh, BOB, "f2", {})));
    assert.equal(t.feed(BOB), null);
    assert.equal(t.entries(fh), null);
  });

  it("a moderator cannot block the maintainer away", async () => {
    const t = await filled();
    await curate(t.store, MAINT, { type: "mod", target: MOD.pk, on: true });
    await curate(t.store, MOD, { type: "block", target: MAINT.pk });
    t.store.purge();
    assert.ok(t.entries(blocklist(MAINT)));
    assert.ok(t.store.curators().includes(MAINT.pk));
  });

  it("community deletion drops the post and the post-edits that quote it; a stranger's does not", async () => {
    const t = setup();
    const community_id = "c_club";
    await t.store.addLog("communities", net(await entry("communities", MOD, "k", { type: "community_create", community: { id: community_id, name: "Club" } })));
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [await post(ALICE, "p1", { community_id }), await post(ALICE, "p2", { community_id })]));
    await t.store.addLog("post-edits", net(await entry("post-edits", ALICE, "e1", { post: "p1", caption: "quote" }), await entry("post-edits", ALICE, "e2", { post: "p2" })));
    await t.store.addLog("communities", net(await entry("communities", USER, "x", { type: "community_delete_post", community_id, post_id: "p2", post_author: ALICE.pk })));
    await t.store.addLog("communities", net(await entry("communities", MOD, "d", { type: "community_delete_post", community_id, post_id: "p1", post_author: ALICE.pk })));
    t.store.purge();
    assert.deepEqual(Object.keys(t.feed(ALICE).posts), ["p2"]);
    assert.deepEqual(Object.keys(t.entries("post-edits")), [`${ALICE.pk}:e2`]);
  });

  it("ordinary reports, AI holds, dismiss and hide_community delete nothing", async () => {
    const t = await filled();
    const target = `${ALICE.pk}:p1`;
    await curate(t.store, USER, { type: "report", target });
    await curate(t.store, USER, { type: "block", target: ALICE.pk });
    await curate(t.store, MAINT, { type: "dismiss", target });
    await curate(t.store, MAINT, { type: "hide_community", target: "c_club" });
    assert.ok(!AI_REPORTERS.includes(MAINT.pk));
    await t.store.addLog("reports", net(await entry("reports", AI, "h", { type: "report", target, hold: true })));
    await t.store.addLog("reports", net(await entry("reports", USER, "r", { type: "report", target })));
    t.store.purge();
    assert.deepEqual(Object.keys(t.feed(ALICE).posts).sort(), ["p1", "p2"]);
  });

  it("the maintainer is the real one by default", () => {
    const t = setup();
    assert.ok(createStore({ dir: t.dir, app, maxBytes: 1 }).curators().includes(RADICA_MAINTAINER));
  });
});

describe("archive: disk", () => {
  it("never overwrites a file it cannot read", async () => {
    const t = setup();
    const files = [`log-people.json.gz`, `feed-${ALICE.pk}.json.gz`];
    for (const f of files) writeFileSync(join(t.dir, f), "not gzip");
    await t.store.addLog("people", net(await entry("people", ALICE, "a", {})));
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [await post(ALICE, "p1")]));
    t.store.purge();
    for (const f of files) assert.equal(readFileSync(join(t.dir, f), "utf8"), "not gzip");
    assert.ok(t.logs.some((l) => l.includes("unreadable")));
  });

  it("ARCHIVE_MAX_MB stops growth but still applies removals", async () => {
    const t = setup();
    const noise = () => randomBytes(300).toString("hex");
    const c = await comment(ALICE, ALICE, "p1", "c1", "secret");
    const p1 = await post(ALICE, "p1"), p2 = await post(ALICE, "p2");
    await t.store.addFeed(ALICE.pk, feedOf(ALICE, [withComments(p1, c), p2]));
    await t.store.addLog("people", net(await entry("people", ALICE, "a", noise()), await entry("people", BOB, "b", noise())));
    const full = t.open(t.size()); // no room left (the total is recounted from disk)
    const before = t.size();
    await full.addLog("people", net(await entry("people", USER, "u", noise())));
    await full.addLog("handles", net(await entry("handles", USER, "u", noise())));
    await full.addFeed(BOB.pk, feedOf(BOB, [await post(BOB, "b1")]));
    assert.equal(t.size(), before);
    assert.equal(t.entries("handles"), null);
    assert.equal(t.logs.filter((l) => l.includes("ARCHIVE_MAX_MB")).length, 1, "logged once per pass");

    // one fetch brings a deletion, a comment deletion and new content that does not fit
    const gone = await comment(ALICE, ALICE, "p1", "c1", "", c.sig);
    const big = await post(ALICE, "p3", { caption: noise() });
    const extra = await comment(ALICE, ALICE, "p1", "c9", noise());
    const deleted = { p2: { v: 3, sig: await ALICE.sign(deleteMsg3(ALICE.pk, "p2")) } };
    await full.addFeed(ALICE.pk, feedOf(ALICE, [withComments(p1, gone, extra), big], { deleted }));
    assert.deepEqual(Object.keys(t.feed(ALICE).posts), ["p1"]);
    assert.deepEqual(Object.keys(t.feed(ALICE).posts.p1.comments), [`${ALICE.pk}:c1`]);
    assert.equal(t.feed(ALICE).posts.p1.comments[`${ALICE.pk}:c1`].text, "");

    // a curator removal is stored and applied although the disk is full
    await curate(full, MAINT, { type: "block", target: BOB.pk });
    full.purge();
    assert.deepEqual(Object.keys(t.entries("people")), [`${ALICE.pk}:a`]);
  });
});

describe("archive: one pass", () => {
  const PRIVATE = /^(inbox|mailbox|devices|dm|room|community-chat)\b/;

  it("asks only for allow-listed public logs and the feeds of listed people", async () => {
    const t = setup();
    const asked: string[] = [], feeds: string[] = [];
    const network = {
      async getEntries(_api: unknown, name: string) {
        asked.push(name);
        if (name === "people") return net(await entry(name, ALICE, "a", {}));
        if (name === "directory") throw new Error("boom"); // one unreadable log does not end the pass
        return null;
      },
      async getFeed(_api: unknown, author: string) {
        feeds.push(author);
        return JSON.stringify(feedOf(ALICE, [await post(ALICE, "p1")]));
      },
    };
    await pass(network, {}, t.open());
    assert.ok([...SHARED_LOGS, ...AUTHOR_LOGS].every((n) => !PRIVATE.test(n)));
    assert.equal(asked[0], `blocklist/${RADICA_MAINTAINER}`);
    assert.ok(asked.every((n) => !PRIVATE.test(n)));
    assert.ok(asked.every((n) => n === `blocklist/${RADICA_MAINTAINER}` || SHARED_LOGS.includes(n) || AUTHOR_LOGS.some((a) => n === `${a}/${ALICE.pk}`) || n.startsWith("blocklist/")));
    assert.deepEqual(feeds, [ALICE.pk]);
    assert.ok(t.feed(ALICE).posts.p1);
  });

  it("stops when the socket is closed", async () => {
    const t = setup();
    await assert.rejects(pass({ getEntries: async () => null, getFeed: async () => "" }, { closed: true }, t.store), /closed/);
  });
});
