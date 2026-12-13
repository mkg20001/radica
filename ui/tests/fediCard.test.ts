// Run with: npm test
// TASK-098 test-3: the fediverse card skeleton (`src/fediCard.ts` `fediCardHtml`, pure). It must carry no remote data
// at all: a hostile note (names, text, content warning, alt text, URLs, ids with markup, event handlers, quotes) leaves
// none of its values in the HTML; the card key is a token or a hash; Remove only for global moderators; the content
// warning hides the body; the signature changes when the note, my like or the time label change; own `fedi-*` classes
// only, with Report and Hide author on every card (moderation layer 3).
import test from "node:test";
import assert from "node:assert/strict";
import { fediCardDomId, fediCardHtml, fediCardKey, fediCardSig, fediHash, type FediCardView } from "../src/fediCard.ts";
import { fediItemOf, type FediItem, type FediMyReply, type FediNote } from "../src/fediFeed.ts";
import type { InboxEntry } from "../src/fedlinkWire.ts";

const view = (o: Partial<FediCardView> = {}): FediCardView => ({ liked: false, likeBusy: false, timeAgo: "5m ago", globalMod: false, cwOpen: false, replying: false, replies: [], ...o });

const HOSTILE = {
  id: `https://evil.example/users/"><script>alert('id')</script>`,
  handle: `@x" onmouseover="alert('h')@evil.example`,
  name: `<img src=x onerror=alert('name')>`,
  avatar: `https://evil.example/a.png"><script>alert('av')</script>`,
  url: `https://evil.example/@x' onclick='alert(1)`,
};
function hostileItem(entryId = `<b id="e">`): FediItem {
  const e: InboxEntry = {
    id: entryId,
    at: 1765650000,
    item: {
      type: "note",
      object: `https://evil.example/notes/1"><svg onload=alert('obj')>`,
      actor: HOSTILE,
      content: `<p>&lt;script&gt;alert('text')&lt;/script&gt; <a href="javascript:alert('href')">click</a> <img src=x onerror="alert('img')"></p>`,
      url: `https://evil.example/@x/1?q="><iframe src=javascript:alert('url')>`,
      in_reply_to: `https://evil.example/parent"onfocus="alert('irt')`,
      sensitive: true,
      summary: `&lt;marquee&gt;CW payload&lt;/marquee&gt;" autofocus onfocus="alert('cw')`,
      attachments: [
        { url: `https://evil.example/m.png?"><script>alert('att')</script>`, media_type: `image/png"><script>alert('mt')</script>`, description: `alt" onerror="alert('alt')` },
        { url: "https://evil.example/v.mp4", media_type: "video/mp4", description: "" },
      ],
      published: 1765649000,
    } as FediNote,
  };
  return fediItemOf(e as InboxEntry & { item: FediNote });
}
const myReply = (text: string, i = 0): FediMyReply => ({ entryId: `r${i}`, inReplyTo: "https://evil.example/notes/1", text, at: 1, appKey: "a".repeat(64), mine: true });

/** Every remote value of the item (and of my replies), as found in the item: none may appear in the skeleton. */
function remoteValues(item: FediItem, v: FediCardView): string[] {
  const out = [item.entryId, item.object, item.url ?? "", item.text, item.summary, item.inReplyTo ?? "", item.actor.id, item.actor.handle, item.actor.name, item.actor.url ?? "", item.actor.avatar ?? "", item.actor.key, item.authorKey, item.target];
  for (const a of item.attachments) out.push(a.url, a.mediaType ?? "", a.description);
  for (const r of v.replies) out.push(r.text, r.inReplyTo);
  return out.filter((s) => s.length >= 4);
}

test("fediCardHtml: a hostile note leaves none of its values (nor their payloads) in the skeleton", () => {
  const item = hostileItem();
  for (const v of [view(), view({ cwOpen: true, liked: true, globalMod: true, replying: true, replies: [myReply(`<script>alert('reply')</script>`), myReply("plain reply", 1)] })]) {
    const html = fediCardHtml(item, v);
    for (const val of remoteValues(item, v)) assert.ok(!html.includes(val), `remote value in HTML: ${val.slice(0, 60)}`);
    for (const payload of ["alert(", "<script", "onerror", "onmouseover", "onclick", "onload", "onfocus", "autofocus", "javascript:", "<iframe", "<marquee", "<svg onload", "evil.example", "<img", "CW payload"]) {
      assert.ok(!html.includes(payload), `payload in HTML: ${payload}`);
    }
    // no href/src at all in the skeleton: links get their href from safeHttpUrl when filled
    assert.ok(!/\bhref=/.test(html) && !/\bsrc=/.test(html), "no href or src in the skeleton");
  }
});

test("fediCardHtml: Report and Hide author on every card; Remove only for global moderators; own classes only", () => {
  const item = hostileItem("plain-id_1");
  const plain = fediCardHtml(item, view());
  assert.match(plain, /data-fedi-act="report"/);
  assert.match(plain, /data-fedi-act="hide"/);
  assert.match(plain, /data-fedi-act="like" aria-pressed="false"/);
  assert.match(plain, /data-fedi-act="reply" aria-expanded="false"/);
  assert.match(plain, /data-fedi-slot="original"[^>]*target="_blank" rel="noopener noreferrer nofollow"/);
  assert.match(plain, />Fediverse</, "the Fediverse badge");
  assert.ok(!plain.includes(`data-fedi-act="remove"`));
  assert.match(fediCardHtml(item, view({ globalMod: true })), /data-fedi-act="remove"/);
  // the Radica post handlers never see these cards
  for (const cls of ["like-btn", "report-post-btn", "post-link", "author-clickable", "comment-btn"]) assert.ok(!plain.includes(cls), cls);
  assert.match(plain, /^<article class="gram-card fedi-card" id="fedi-card-plain-id_1" data-fedi-key="plain-id_1" data-fedi-sig="[0-9a-z]+">/);
  // liked / busy / replying states
  const liked = fediCardHtml(item, view({ liked: true, likeBusy: true, replying: true }));
  assert.match(liked, /data-fedi-act="like" aria-pressed="true" disabled/);
  assert.match(liked, /<span>Liked<\/span>/);
  assert.match(liked, /data-fedi-act="reply" aria-expanded="true"/);
});

test("fediCardHtml: the content warning hides the body until opened; no warning, no hidden body", () => {
  const item = hostileItem("cw1");
  const closed = fediCardHtml(item, view());
  assert.match(closed, /<div class="fedi-body" id="fedi-body-cw1" hidden>/);
  assert.match(closed, /data-fedi-act="cw" aria-expanded="false" aria-controls="fedi-body-cw1">Show</);
  const open = fediCardHtml(item, view({ cwOpen: true }));
  assert.match(open, /<div class="fedi-body" id="fedi-body-cw1">/);
  assert.match(open, /aria-expanded="true" aria-controls="fedi-body-cw1">Hide</);
  const noCw = { ...item, summary: "" };
  const html = fediCardHtml(noCw, view({ cwOpen: false }));
  assert.match(html, /<div class="fedi-body" id="fedi-body-cw1">/);
  assert.ok(!html.includes(`data-fedi-act="cw"`));
  // in-reply-to line only when the note answers another post
  assert.match(html, /data-fedi-slot="in-reply"/);
  assert.ok(!fediCardHtml({ ...noCw, inReplyTo: null }, view()).includes("in-reply"));
});

test("fediCardHtml: picture slots by kind and count, my replies as empty slots", () => {
  const item = hostileItem("m1");
  const html = fediCardHtml(item, view({ replies: [myReply("a"), myReply("b", 1)] }));
  assert.match(html, /data-fedi-media="0" data-fedi-kind="image" role="group" aria-label="Picture 1 of 2"/);
  assert.match(html, /data-fedi-media="1" data-fedi-kind="video" role="group" aria-label="Video 2 of 2"/);
  assert.equal((html.match(/data-fedi-slot="reply-\d"/g) ?? []).length, 2);
  assert.ok(!fediCardHtml({ ...item, attachments: [] }, view()).includes("fedi-media"));
  assert.ok(!fediCardHtml(item, view()).includes("fedi-replies"));
  // the time label is app-made but still escaped
  const t = fediCardHtml({ ...item, summary: "" }, view({ timeAgo: `<b>&"` }));
  assert.ok(t.includes("&#60;b&#62;&#38;&#34;") && !t.includes("<b>"));
});

test("fediCardKey / fediCardDomId: plain tokens kept, anything else hashed", () => {
  assert.equal(fediCardKey("i2"), "i2");
  assert.equal(fediCardKey("A-b_9"), "A-b_9");
  assert.equal(fediCardKey("x".repeat(64)), "x".repeat(64));
  for (const id of ["x".repeat(65), `"><script>`, "a b", "a:b", "", "ü", "a/b"]) {
    const k = fediCardKey(id);
    assert.match(k, /^h[0-9a-z]+$/, id);
    assert.equal(k, fediCardKey(id), "stable");
  }
  assert.notEqual(fediCardKey("a b"), fediCardKey("a c"));
  assert.equal(fediCardDomId("i2"), "fedi-card-i2");
  assert.match(fediCardDomId("<x>"), /^fedi-card-h[0-9a-z]+$/);
  assert.match(fediHash(""), /^[0-9a-z]+$/);
  assert.notEqual(fediHash("ab"), fediHash("ba"));
});

test("fediCardSig: changes with the note, my like, my replies and the time label; stable otherwise", () => {
  const item = hostileItem("s1");
  const base = fediCardSig(item, view());
  assert.equal(fediCardSig(item, view()), base, "stable");
  assert.equal(fediCardSig(hostileItem("s1"), view()), base, "same note built again");
  const changed = [
    fediCardSig({ ...item, text: item.text + " (edited)" }, view()),
    fediCardSig({ ...item, summary: "" }, view()),
    fediCardSig({ ...item, sensitive: false }, view()),
    fediCardSig({ ...item, attachments: item.attachments.slice(1) }, view()),
    fediCardSig({ ...item, actor: { ...item.actor, name: "Renamed" } }, view()),
    fediCardSig(item, view({ liked: true })),
    fediCardSig(item, view({ likeBusy: true })),
    fediCardSig(item, view({ timeAgo: "6m ago" })),
    fediCardSig(item, view({ cwOpen: true })),
    fediCardSig(item, view({ globalMod: true })),
    fediCardSig(item, view({ replies: [myReply("hi")] })),
  ];
  for (const s of changed) assert.notEqual(s, base);
  assert.equal(new Set(changed).size, changed.length);
  // the signature in the HTML is the one computed for that view
  assert.ok(fediCardHtml(item, view({ liked: true })).includes(`data-fedi-sig="${fediCardSig(item, view({ liked: true }))}"`));
});
