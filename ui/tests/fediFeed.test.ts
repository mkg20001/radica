// Run with: npm test
// TASK-105 test-3: the fediverse inbox → feed cards and Activity (`src/fediFeed.ts`): remote HTML to plain text (hostile
// markup, entities, links, bidi), cards vs mentions, Activity items and their Radica post links, rebuilds on remote
// edit/delete, the `published` clamp, unfollowed accounts, follow/like/reply folds, moderation layer 2 (local hide,
// curator block, my report, moderator Remove, AI hold) through the real `buildModerationPolicy`, the timeline merge, and
// the picture gate (verdicts, fail closed, the fetch rules). Inbox data from fedlink's own fixture where it exists.
import test from "node:test";
import assert from "node:assert/strict";
import { fx } from "./fedlinkFixtures.ts";
import {
  FEDI_FEED_MAX,
  FEDI_FUTURE_SKEW_SEC,
  FEDI_MEDIA_MAX_BYTES,
  MAX_FEDI_TEXT,
  actorMatchesHandle,
  attachmentKind,
  buildFediFeed,
  cleanText,
  decodeEntities,
  fediActivityItem,
  fediActor,
  fediFollows,
  fediHandle,
  fediHtmlToText,
  fediInView,
  fediItemOf,
  fediMediaShouldLoad,
  fediMediaUrl,
  fediMediaVerdict,
  fediMonogram,
  fediOutboxState,
  fediPlainText,
  fetchFediMedia,
  filterFediItems,
  followIndex,
  isFediItemHidden,
  mentionsHandle,
  mergeTimeline,
  noteTime,
  normalizeHandle,
  parseBridgePostId,
  safeHttpUrl,
  visibleFediItems,
  type FediItem,
  type FediNote,
  type TimelineFilter,
} from "../src/fediFeed.ts";
import { fediAuthorKey, fediTarget } from "../src/fediKeys.ts";
import { outboxItem, parseInbox, replyContent, type Command, type InboxEntry, type OwnedAccount } from "../src/fedlinkWire.ts";
import type { DeviceOutbox } from "../src/fedlink.ts";
import { buildModerationPolicy, setHiddenUser, type ModerationLogSource, type StorageLike } from "../src/moderationPolicy.ts";
import { foldBlocklist, type LogEntry } from "../src/logfold.ts";
import { NSFW_BLOCK, NSFW_SENSITIVE, maskProfanity } from "../src/moderation.ts";
import { RADICA_MAINTAINER } from "../src/types.ts";

const INBOX = fx("inbox");
const FIXTURE_ENTRIES: InboxEntry[] = parseInbox(INBOX.log)!;
const byId = (id: string) => FIXTURE_ENTRIES.find((e) => e.id === id)!;

const ME = "ca93ac1705187071d67b83c7ff0efe8108e8ec4530575d7726879333dbdabe7c"; // fixture persona
const MY_HANDLE = "@alice@radica.localhost:7731";
const APP = "8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c";
const OTHER_APP = "ed4928c628d1c2c6eae90338905995612959273a5c63f93636c14614ac8737d1";

const outbox = (cmds: [string, number, Command][], appKey = APP, mine = true): DeviceOutbox => ({
  appKey,
  mine,
  version: cmds.length,
  exists: true,
  items: cmds.map(([id, at, c]) => outboxItem(id, at, c)),
});
const account = (following: OwnedAccount["following"] = [], handle = MY_HANDLE) => ({ following, handle });
const actor = (user: string, host = "gts.example", extra: Record<string, string> = {}) => ({ id: `https://${host}/users/${user}`, handle: `@${user}@${host}`, ...extra });
const note = (id: string, at: number, a: ReturnType<typeof actor>, content: string, extra: Partial<FediNote> = {}): InboxEntry => ({
  id,
  at,
  item: { type: "note", object: `${a.id}/statuses/${id}`, actor: a, content, sensitive: false, attachments: [], ...extra } as FediNote,
});
const GERDA = actor("gerda");

// ---------------------------------------------------------------- html → text

test("fediHtmlToText: paragraphs, <br>, entities, hashtag links (fixture note i2)", () => {
  const i2 = byId("i2").item as FediNote;
  assert.equal(fediHtmlToText(i2.content), "Hello #radica & friends\nline 2\n\npara");
  assert.equal(fediHtmlToText("<p>one</p><p>two</p>"), "one\n\ntwo");
  assert.equal(fediHtmlToText("<ul><li>a</li><li>b</li></ul>"), "• a\n• b");
  assert.equal(fediHtmlToText("<p>  lots \n\t of   space </p>"), "lots of space");
  assert.equal(fediHtmlToText("<pre>a\n  b</pre>"), "a\nb", "<pre> keeps its line breaks (lines trimmed)");
  assert.equal(fediHtmlToText("<p>a\n  b</p>"), "a b", "elsewhere a newline is a space");
  for (const v of [undefined, null, 42, {}, ""]) assert.equal(fediHtmlToText(v), "");
});

test("fediHtmlToText: scripts, styles, embeds and comments are dropped with their content", () => {
  assert.equal(fediHtmlToText("<p>a<script>alert(1)</script>b</p>"), "ab");
  assert.equal(fediHtmlToText("<p>a<SCRIPT type='x'>alert(1)</SCRIPT >b</p>"), "ab");
  assert.equal(fediHtmlToText("<style>p{color:red}</style><p>x</p>"), "x");
  assert.equal(fediHtmlToText("x<iframe src='https://evil.example'>inner</iframe>y"), "xy");
  assert.equal(fediHtmlToText("x<svg><script>alert(1)</script></svg>y"), "xy");
  assert.equal(fediHtmlToText("x<!-- <script>alert(1)</script> -->y"), "xy");
  assert.equal(fediHtmlToText("x<![CDATA[ hi ]]>y"), "xy");
  // an unclosed script swallows the rest instead of leaking it as text
  assert.equal(fediHtmlToText("safe<script>alert(1)"), "safe");
  assert.equal(fediHtmlToText("<textarea>t</textarea><button>b</button>ok"), "ok");
});

test("fediHtmlToText: attributes never become text; <img> gives its alt (custom emoji), never the picture", () => {
  assert.equal(fediHtmlToText(`<img src=x onerror="alert(1)">`), "");
  assert.equal(fediHtmlToText(`hi <img src="https://e.example/blob.png" alt=":blobcat:" title="t"> there`), "hi :blobcat: there");
  assert.equal(fediHtmlToText(`<p onclick="alert(1)" style="x">text</p>`), "text");
  assert.equal(fediHtmlToText(`<p title='a > b'>q</p>`), "q", "a > inside a quoted attribute does not end the tag");
  // a lone < that is no tag stays text
  assert.equal(fediHtmlToText("1 < 2 and 3 <4"), "1 < 2 and 3 <4");
});

test("fediHtmlToText: entities are decoded after the markup is read, so escaped tags stay literal text", () => {
  assert.equal(fediHtmlToText("&lt;script&gt;alert(1)&lt;/script&gt;"), "<script>alert(1)</script>");
  assert.equal(fediHtmlToText("<p>&lt;b&gt;bold?&lt;/b&gt;</p>"), "<b>bold?</b>");
  assert.equal(fediHtmlToText("a &amp;lt; b"), "a &lt; b", "decoded once, not twice");
  assert.equal(fediHtmlToText("&#x1F600; &#128512; &quot;q&quot; &apos;"), "😀 😀 \"q\" '");
});

test("fediHtmlToText: links keep http(s) targets as text, other schemes lose theirs", () => {
  assert.equal(fediHtmlToText(`<a href="javascript:alert(1)">click me</a>`), "click me");
  assert.equal(fediHtmlToText(`<a href="data:text/html,<script>x</script>">d</a>`), "d");
  assert.equal(fediHtmlToText(`<a href="https://evil.example/login">mybank.com</a>`), "mybank.com (https://evil.example/login)");
  assert.equal(fediHtmlToText(`<a href="https://example.com/a">https://example.com/a</a>`), "https://example.com/a");
  assert.equal(fediHtmlToText(`<a href="https://example.com/a"></a>`), "https://example.com/a");
  assert.equal(fediHtmlToText(`<a href="https://user:pw@example.com/">x</a>`), "x", "credentials in a URL: not a safe link");
  // Mastodon's shortened link: invisible spans around the visible part
  assert.equal(
    fediHtmlToText(`<a href="https://example.com/very/long/path/here"><span class="invisible">https://</span><span class="ellipsis">example.com/very/long/pa</span><span class="invisible">th/here</span></a>`),
    "https://example.com/very/long/path/here",
  );
  // mentions and hashtags keep their text, not their profile/tag URL
  assert.equal(fediHtmlToText(`<span class="h-card"><a href="https://m.example/@bob" class="u-url mention">@<span>bob</span></a></span> hi`), "@bob hi");
  assert.equal(fediHtmlToText(`<a href="https://m.example/tags/x" rel="tag">#<span>x</span></a>`), "#x");
  // a nested <a> is ignored: the first </a> ends the outer link, the nested javascript: href is never kept
  assert.equal(fediHtmlToText(`<a href="https://a.example/">A <a href="javascript:x">B</a> C</a>`), "A B (https://a.example/) C");
});

test("fediHtmlToText: bidi overrides and controls are removed, length is capped", () => {
  assert.equal(fediHtmlToText("evil‮gnp.exe"), "evilgnp.exe");
  assert.equal(fediHtmlToText("a⁦b⁩c"), "abc");
  assert.equal(fediHtmlToText("a\u0000b\u0007c\u009bd"), "abcd");
  assert.equal(fediHtmlToText("&#x202E;x"), "x", "an encoded override is removed too");
  const long = fediHtmlToText("<p>" + "x".repeat(MAX_FEDI_TEXT + 500) + "</p>");
  assert.equal(long.length, MAX_FEDI_TEXT);
  assert.ok(long.endsWith("…"));
  assert.equal(fediHtmlToText("abcdef", 4), "abc…");
});

test("fediHtmlToText: pathological input stays bounded", () => {
  for (const s of ["<".repeat(300_000), "<a b".repeat(60_000), "<a x='".repeat(40_000), "&amp;".repeat(50_000), `<a href='https://x.example/'>`.repeat(8000)]) {
    const t0 = Date.now();
    const out = fediHtmlToText(s);
    assert.ok(out.length <= MAX_FEDI_TEXT);
    assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  }
});

test("decodeEntities / fediPlainText / cleanText", () => {
  assert.equal(decodeEntities("&#0;&#xD800;&#x110000;"), "���");
  assert.equal(decodeEntities("&nosuch; &amp &hellip"), "&nosuch; & &hellip", "only legacy names work without ';'");
  assert.equal(decodeEntities("no refs"), "no refs");
  // the bridge's summary is tag-free but HTML-escaped: decoded once, one line, tag-like text stays literal
  assert.equal(fediPlainText("CW: food &amp; drink"), "CW: food & drink");
  assert.equal(fediPlainText("&lt;img src=x onerror=alert(1)&gt;\n\nspoiler"), "<img src=x onerror=alert(1)> spoiler");
  assert.equal(fediPlainText("x".repeat(600)).length, 500);
  assert.equal(cleanText("a‮b\tc\nd", 100), "ab\tc\nd");
});

test("safeHttpUrl: only http(s) without credentials, spaces or controls", () => {
  assert.equal(safeHttpUrl("https://Example.com/a b"), null);
  assert.equal(safeHttpUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(safeHttpUrl("HTTP://EXAMPLE.com"), "http://example.com/");
  for (const bad of ["javascript:alert(1)", "data:image/png;base64,AA", "/relative", "//proto.example/x", "ftp://x.example/", "https://u:p@x.example/", "https://x.example/\u0000", "", 7, null, "https://" + "a".repeat(2050)]) {
    assert.equal(safeHttpUrl(bad), null, String(bad));
  }
});

// ---------------------------------------------------------------- items

test("fediItemOf: every F5 field of fixture note i2, plain and safe", () => {
  const e = byId("i2") as InboxEntry & { item: FediNote };
  const it = fediItemOf(e);
  assert.equal(it.kind, "fedi");
  assert.equal(it.entryId, "i2");
  assert.equal(it.object, "https://mastodon.example/users/bob/statuses/2");
  assert.equal(it.url, "https://mastodon.example/@bob/2");
  assert.equal(it.authorKey, fediAuthorKey("https://mastodon.example/users/bob"));
  assert.equal(it.target, fediTarget("https://mastodon.example/users/bob", it.object));
  assert.deepEqual(it.actor, {
    id: "https://mastodon.example/users/bob",
    key: "fedi:https://mastodon.example/users/bob",
    handle: "@bob@mastodon.example",
    name: "Bob <B>", // plain text: the card sets it with textContent
    url: "https://mastodon.example/@bob",
    avatar: "https://mastodon.example/avatars/bob.png",
  });
  assert.equal(it.text, "Hello #radica & friends\nline 2\n\npara");
  assert.equal(it.summary, "CW: food & drink");
  assert.equal(it.sensitive, true);
  assert.deepEqual(it.attachments, [
    { url: "https://mastodon.example/media/1.png", kind: "image", mediaType: "image/png", description: "a <cat>" },
    { url: "https://mastodon.example/media/2.mp4", kind: "video", mediaType: null, description: "" },
  ]);
  assert.equal(it.inReplyTo, "https://elsewhere.example/notes/9");
  assert.equal(it.ts, 1765640000 * 1000, "published is used (before the entry time)");
  // an old bridge's note (i1): no F5 fields
  const i1 = fediItemOf(byId("i1") as InboxEntry & { item: FediNote });
  assert.equal(i1.text, "old bridge note");
  assert.deepEqual([i1.summary, i1.sensitive, i1.attachments, i1.inReplyTo, i1.ts], ["", false, [], null, 1765650500_000]);
  assert.equal(i1.url, i1.object, "no url: Open original goes to the note id");
  assert.equal(i1.actor.name, "");
  assert.equal(i1.actor.avatar, null);
});

test("fediItemOf: hostile URLs and names are neutralised; mask applies to text and summary", () => {
  const evil = {
    id: "https://evil.example/users/x",
    handle: "x@evil.example",
    name: "<img src=x onerror=alert(1)>‮",
    avatar: "javascript:alert(1)",
    url: "data:text/html,hi",
  };
  const e = note("n1", 100, evil as never, "<p>darn it</p>", {
    url: "javascript:alert(2)",
    in_reply_to: "javascript:alert(3)",
    summary: "darn &lt;b&gt;",
    attachments: [{ url: "javascript:alert(4)" }, { url: "https://evil.example/a.gif", description: "alt‮ <script>" }, { url: "https://evil.example/f.bin", media_type: "application/x-evil" }],
  }) as InboxEntry & { item: FediNote };
  const it = fediItemOf(e, (s) => s.replace(/darn/g, "d**n"));
  assert.equal(it.actor.handle, "@x@evil.example", "a handle without @ gets one");
  assert.equal(it.actor.name, "<img src=x onerror=alert(1)>", "plain text, override stripped (escaped by the card)");
  assert.equal(it.actor.avatar, null);
  assert.equal(it.actor.url, "https://evil.example/users/x", "a bad profile URL falls back to the actor id");
  assert.equal(it.url, "https://evil.example/users/x/statuses/n1", "a bad page URL falls back to the note id");
  assert.equal(it.inReplyTo, null);
  assert.equal(it.text, "d**n it");
  assert.equal(it.summary, "d**n <b>");
  assert.deepEqual(it.attachments.map((a) => [a.url, a.kind, a.description]), [
    ["https://evil.example/a.gif", "image", "alt <script>"],
    ["https://evil.example/f.bin", "other", ""],
  ]);
});

test("small helpers: handles, monogram, attachment kinds, note time clamp", () => {
  assert.equal(fediHandle("gerda@gts.example"), "@gerda@gts.example");
  assert.equal(fediHandle("@gerda@gts.example"), "@gerda@gts.example");
  assert.equal(normalizeHandle(" @Gerda@GTS.example "), "gerda@gts.example");
  assert.equal(fediMonogram({ name: "  émile", handle: "@x@y" }), "É");
  assert.equal(fediMonogram({ name: "!!!", handle: "@9lives@y" }), "9");
  assert.equal(fediMonogram({ name: "", handle: "@" }), "?");
  assert.equal(attachmentKind("IMAGE/PNG", "x"), "image");
  assert.equal(attachmentKind("audio/ogg", "x"), "audio");
  assert.equal(attachmentKind("application/pdf", "https://e.example/a.png"), "other", "a given type wins over the extension");
  assert.equal(attachmentKind(undefined, "https://e.example/a.JPG?x=1"), "image");
  assert.equal(attachmentKind(null, "https://e.example/a.webm"), "video");
  assert.equal(attachmentKind(null, "https://e.example/a"), "other");
  // published used unless it lies more than the skew after the entry time
  assert.equal(noteTime(1000), 1_000_000);
  assert.equal(noteTime(1000, 900), 900_000);
  assert.equal(noteTime(1000, 1000 + FEDI_FUTURE_SKEW_SEC), (1000 + FEDI_FUTURE_SKEW_SEC) * 1000);
  assert.equal(noteTime(1000, 1000 + FEDI_FUTURE_SKEW_SEC + 1), 1_000_000, "a note cannot pin itself to the top");
  assert.equal(noteTime(1000, 4_000_000_000), 1_000_000);
});

// ---------------------------------------------------------------- whole inbox

const FIXTURE_OUTBOX = outbox([["o1", 1765650000, { type: "follow", actor: "gerda@gts.example" }]]);
const FIXTURE_ACCOUNT = account([{ actor: "https://mastodon.example/users/bob", handle: null, accepted: true }]);

test("buildFediFeed on fedlink's inbox fixture: followed notes are cards, the rest is Activity", () => {
  const feed = buildFediFeed(FIXTURE_ENTRIES, { me: ME, account: FIXTURE_ACCOUNT, outboxes: [FIXTURE_OUTBOX] });
  // i1: gerda (my outbox follow, pending), i2: bob (bridge list, handle null) → cards; newest first by note time
  assert.deepEqual(feed.items.map((i) => i.entryId), ["i1", "i2"]);
  const act = Object.fromEntries(feed.activity.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(act), ["fedi_i3", "fedi_i4", "fedi_i5", "fedi_i6"], "oldest first, no card twice");
  // i3: reply to my post `post/<id>` → comment linking my post
  assert.equal(act.fedi_i3.type, "comment");
  assert.equal(act.fedi_i3.from, fediAuthorKey("https://mastodon.example/users/carol"));
  assert.equal(act.fedi_i3.text, 'replied to your post on the fediverse: "a reply to your post"');
  assert.equal(act.fedi_i3.linkPostId, "0123456789abcdef");
  assert.equal(act.fedi_i3.linkPostOwner, ME);
  assert.equal(act.fedi_i3.linkUrl, "https://mastodon.example/users/carol/statuses/3");
  assert.equal(act.fedi_i3.timestamp, 1765650690_000, "published (before the entry time)");
  // i4: like on `comment/<id>/k1` → my post + comment
  assert.equal(act.fedi_i4.type, "like");
  assert.equal(act.fedi_i4.text, "liked your post on the fediverse");
  assert.deepEqual([act.fedi_i4.linkPostId, act.fedi_i4.linkPostOwner, act.fedi_i4.linkCommentId, act.fedi_i4.linkUrl], ["0123456789abcdef", ME, "k1", undefined]);
  // i5: boost on `fedlink-outbox:` (my reply sent from Radica) → no Radica post, the booster's profile
  assert.equal(act.fedi_i5.text, "boosted your post on the fediverse");
  assert.equal(act.fedi_i5.linkPostId, undefined);
  assert.equal(act.fedi_i5.linkPostOwner, undefined);
  assert.equal(act.fedi_i5.linkUrl, "https://mastodon.example/users/dave");
  // i6: followed → follow, profile link
  assert.deepEqual([act.fedi_i6.type, act.fedi_i6.text, act.fedi_i6.linkUrl], ["follow", "followed you on the fediverse", "https://mastodon.example/@erin"]);
  for (const n of feed.activity) assert.equal(n.read, false);
  // every author is known for names in Activity rows / the Hidden list
  assert.deepEqual([...feed.actors.keys()].sort(), ["bob", "carol", "dave", "erin", "gerda"].map((u) => fediAuthorKey(`https://${u === "gerda" ? "gts.example" : "mastodon.example"}/users/${u}`)).sort());
  assert.equal(feed.actors.get(fediAuthorKey("https://mastodon.example/users/erin"))!.name, "Erin");
});

test("buildFediFeed: a note from an account I do not follow is a mention, never a card", () => {
  const stranger = actor("mallory", "m.example");
  const feed = buildFediFeed([note("s1", 10, stranger, `<p><a href="https://radica.localhost:7731/users/alice" class="mention">@alice</a> hi</p>`)], { me: ME, account: account(), outboxes: [] });
  assert.equal(feed.items.length, 0);
  assert.equal(feed.activity.length, 1);
  assert.equal(feed.activity[0].type, "mention");
  assert.equal(feed.activity[0].text, 'mentioned you on the fediverse: "@alice hi"');
  assert.equal(feed.activity[0].linkUrl, `${stranger.id}/statuses/s1`);
  assert.equal(feed.activity[0].linkPostId, undefined);
});

test("buildFediFeed: after an unfollow, old posts are dropped (not mentions) unless they mention me", () => {
  const outs = [outbox([["f", 10, { type: "follow", actor: "gerda@gts.example" }], ["u", 20, { type: "unfollow", actor: "gerda@gts.example" }]])];
  const entries = [note("a", 15, GERDA, "<p>just a post</p>"), note("b", 25, GERDA, "<p>hey @alice look</p>")];
  const feed = buildFediFeed(entries, { me: ME, account: account(), outboxes: outs });
  assert.equal(feed.items.length, 0);
  assert.deepEqual(feed.activity.map((n) => n.id), ["fedi_b"]);
  // the bridge still lists the follow but my newest command is an unfollow: same result
  const listed = buildFediFeed(entries, { me: ME, account: account([{ actor: GERDA.id, handle: GERDA.handle, accepted: true }]), outboxes: outs });
  assert.equal(listed.items.length, 0);
  // follow again → cards
  const again = [outbox([["f", 10, { type: "follow", actor: "gerda@gts.example" }], ["u", 20, { type: "unfollow", actor: "gerda@gts.example" }], ["f2", 30, { type: "follow", actor: GERDA.id }]])];
  assert.deepEqual(buildFediFeed(entries, { me: ME, account: account(), outboxes: again }).items.map((i) => i.entryId).sort(), ["a", "b"]);
});

test("buildFediFeed: rebuilt from the whole log, so a remote edit replaces and a delete removes the card", () => {
  const opts = { me: ME, account: account([{ actor: GERDA.id, handle: GERDA.handle, accepted: true }]), outboxes: [] };
  const v1 = [note("e1", 100, GERDA, "<p>first draft</p>"), note("e2", 110, GERDA, "<p>other</p>")];
  const f1 = buildFediFeed(v1, opts);
  assert.deepEqual(f1.items.map((i) => [i.entryId, i.text]), [["e2", "other"], ["e1", "first draft"]]);
  // the bridge rewrote e1 in place (a remote Update): same entry id, new content, content warning, sensitive
  const v2 = [note("e1", 100, GERDA, "<p>edited</p>", { summary: "spoiler", sensitive: true }), v1[1]];
  const f2 = buildFediFeed(v2, opts);
  assert.deepEqual(f2.items.map((i) => [i.entryId, i.text, i.summary, i.sensitive]), [["e2", "other", "", false], ["e1", "edited", "spoiler", true]]);
  // a remote Delete: the entry is gone from the log
  assert.deepEqual(buildFediFeed([v1[1]], opts).items.map((i) => i.entryId), ["e2"]);
  assert.equal(f1.items.find((i) => i.entryId === "e1")!.text, "first draft", "earlier results are not mutated");
  // two entries for one note: the newest entry wins, one card
  const dup = [note("d1", 100, GERDA, "<p>old</p>"), { ...note("d2", 200, GERDA, "<p>new</p>"), item: { ...(note("d2", 200, GERDA, "<p>new</p>").item as FediNote), object: (v1[0].item as FediNote).object.replace("e1", "d1") } }];
  const fd = buildFediFeed(dup as InboxEntry[], opts);
  assert.deepEqual(fd.items.map((i) => [i.entryId, i.text]), [["d2", "new"]]);
});

test("buildFediFeed: a far-future `published` does not lift a note to the top; cards capped at maxItems", () => {
  const opts = { me: ME, account: account([{ actor: GERDA.id, handle: GERDA.handle, accepted: true }]), outboxes: [] };
  const entries = [note("liar", 100, GERDA, "<p>pinned?</p>", { published: 9_999_999_999 }), note("honest", 200, GERDA, "<p>newer</p>", { published: 195 })];
  const feed = buildFediFeed(entries, opts);
  assert.deepEqual(feed.items.map((i) => [i.entryId, i.ts]), [["honest", 195_000], ["liar", 100_000]]);
  const many = Array.from({ length: FEDI_FEED_MAX + 25 }, (_, i) => note(`m${i}`, 1000 + i, GERDA, `<p>${i}</p>`));
  const capped = buildFediFeed(many, opts);
  assert.equal(capped.items.length, FEDI_FEED_MAX);
  assert.equal(capped.items[0].entryId, `m${FEDI_FEED_MAX + 24}`, "the newest are kept");
  assert.equal(buildFediFeed(many, { ...opts, maxItems: 3 }).items.length, 3);
});

test("buildFediFeed: masking (layer 1) reaches cards and Activity snippets; a content warning replaces the snippet", () => {
  const mask = maskProfanity;
  const stranger = actor("s", "m.example");
  const entries = [
    note("c", 10, GERDA, "<p>what the fuck</p>", { summary: "fuck &amp; co" }),
    note("m", 11, stranger, "<p>@alice fuck this</p>"),
    note("w", 12, stranger, "<p>@alice secret</p>", { summary: "spoilers" }),
  ];
  const feed = buildFediFeed(entries, { me: ME, account: account([{ actor: GERDA.id, handle: GERDA.handle, accepted: true }]), outboxes: [], mask });
  assert.ok(!/fuck/i.test(feed.items[0].text) && !/fuck/i.test(feed.items[0].summary), feed.items[0].text);
  assert.ok(!/fuck/i.test(feed.activity[0].text), feed.activity[0].text);
  assert.equal(feed.activity[1].text, "mentioned you on the fediverse: (content warning: spoilers)");
  assert.ok(!feed.activity[1].text.includes("secret"));
  // without a mask the text is as written
  assert.match(buildFediFeed(entries, { me: ME, account: account([{ actor: GERDA.id, handle: GERDA.handle, accepted: true }]), outboxes: [] }).items[0].text, /fuck/);
});

// ---------------------------------------------------------------- follow, like and reply folds

test("fediFollows: the bridge's list first, my outbox follows it has not listed as pending", () => {
  const outs = [
    outbox([["a", 10, { type: "follow", actor: "gerda@gts.example" }], ["b", 11, { type: "follow", actor: "@new@m.example" }]]),
    outbox([["c", 12, { type: "follow", actor: "https://x.example/users/url" }], ["d", 13, { type: "unfollow", actor: "https://m.example/users/bob" }]], OTHER_APP, false),
  ];
  const acc = account([
    { actor: GERDA.id, handle: null, accepted: false }, // not fetched yet: matched to my user@host follow
    { actor: "https://m.example/users/bob", handle: "bob@m.example", accepted: true },
  ]);
  assert.deepEqual(fediFollows(acc, outs), [
    { target: GERDA.id, actor: GERDA.id, handle: null, accepted: false, pending: false, unfollowing: false },
    { target: "https://m.example/users/bob", actor: "https://m.example/users/bob", handle: "@bob@m.example", accepted: true, pending: false, unfollowing: true },
    { target: "@new@m.example", actor: null, handle: "@new@m.example", accepted: false, pending: true, unfollowing: false },
    { target: "https://x.example/users/url", actor: "https://x.example/users/url", handle: null, accepted: false, pending: true, unfollowing: false },
  ]);
  // an old bridge (no `following`): every outbox follow is pending; an unfollow removes it
  assert.deepEqual(fediFollows(null, [outbox([["a", 1, { type: "follow", actor: "x@y.example" }], ["b", 2, { type: "unfollow", actor: "X@Y.example" }]])]), []);
  assert.deepEqual(fediFollows(null, []), []);
});

test("followIndex / actorMatchesHandle", () => {
  assert.ok(actorMatchesHandle("https://gts.example/users/gerda", "@gerda@gts.example"));
  assert.ok(actorMatchesHandle("https://gts.example/@Gerda/", "gerda@GTS.example"));
  assert.ok(actorMatchesHandle("http://localhost:7733/users/gerda", "gerda@localhost:7733"));
  assert.ok(!actorMatchesHandle("https://evil.example/users/gerda", "gerda@gts.example"));
  assert.ok(!actorMatchesHandle("https://gts.example/users/gerdax", "gerda@gts.example"));
  assert.ok(!actorMatchesHandle("not a url", "gerda@gts.example"));
  assert.ok(!actorMatchesHandle(GERDA.id, "gerda"));
  const idx = followIndex(account([{ actor: GERDA.id, handle: GERDA.handle, accepted: true }]), [outbox([["x", 5, { type: "follow", actor: "bob@m.example" }]])]);
  assert.ok(idx.follows(GERDA));
  assert.ok(idx.follows({ id: "https://m.example/users/bob", handle: "@bob@m.example" }), "a pending follow counts");
  assert.ok(!idx.follows(actor("carol")));
  assert.ok(idx.followed(GERDA));
  assert.ok(idx.follows({ id: GERDA.id.toUpperCase(), handle: "" }), "actor ids compare case-insensitively");
});

test("fediOutboxState: newest like/unlike wins over all my outboxes; replies minus deleted ones", () => {
  const n1 = "https://gts.example/users/gerda/statuses/1";
  const n2 = "https://gts.example/users/gerda/statuses/2";
  const outs = [
    outbox([["l1", 10, { type: "like", object: n1 }], ["r1", 11, { type: "post", content: replyContent("hi <there>\nline"), in_reply_to: n1 }], ["r2", 12, { type: "post", content: "<p>gone</p>", in_reply_to: n1 }], ["x", 13, { type: "delete", post: "r2" }]]),
    outbox([["l2", 20, { type: "unlike", object: n1 }], ["l3", 5, { type: "like", object: n2 }], ["p", 6, { type: "post", content: "<p>top-level</p>" }]], OTHER_APP, false),
  ];
  const s = fediOutboxState(outs);
  assert.deepEqual([...s.liked], [n2], "n1: unlike at 20 after like at 10");
  assert.deepEqual(s.replies.get(n1)!.map((r) => [r.entryId, r.text, r.mine, r.appKey]), [["r1", "hi <there>\nline", true, APP]]);
  assert.equal(s.replies.size, 1, "a top-level post is no reply");
  // unreadable entries are skipped
  const raw: DeviceOutbox = { appKey: APP, mine: true, version: 1, exists: true, items: [{ id: "q", at: 1, command: null, raw: { type: "react" } }] };
  assert.deepEqual(fediOutboxState([raw]).liked.size, 0);
});

// ---------------------------------------------------------------- moderation layer 2

function memStore(init: Record<string, string> = {}): StorageLike {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}
function logs(o: Partial<{ mods: string[]; blocked: Record<string, string[]>; reported: Record<string, string[]>; ai: string[] }> = {}): ModerationLogSource {
  return {
    modsOf: (c) => new Set(c === RADICA_MAINTAINER ? o.mods ?? [] : []),
    blockedBy: (c) => new Set(o.blocked?.[c] ?? []),
    reportedBy: (c) => new Map((o.reported?.[c] ?? []).map((t) => [t, "r"])),
    reportedMediaBy: () => new Set(),
    hiddenCommunitiesBy: () => new Map(),
    aiHeldTargets: () => new Set(o.ai ?? []),
  };
}

test("visibleFediItems: local hide, curator block, my report, moderator Remove and AI hold all drop cards", () => {
  const MOD = "4".repeat(64);
  const CURATOR = "5".repeat(64);
  const mk = (user: string, n: string) => fediItemOf(note(n, 1, actor(user), "<p>x</p>") as InboxEntry & { item: FediNote });
  const items = [mk("hidden", "a"), mk("blocked", "b"), mk("ok", "c"), mk("ok", "d"), mk("ok", "e"), mk("ok", "f"), mk("ok", "g")];
  const [hidden, blocked, , mine, removed, held] = items;
  const store = memStore();
  setHiddenUser(store, hidden.authorKey, true);
  setHiddenUser(store, "fedi:https://trusted.example/users/irrelevant", true);
  store.setItem("radica_trusted_blocklists", JSON.stringify([RADICA_MAINTAINER, CURATOR]));
  // a curator's blocklist entry names the actor in another case: foldBlocklist lowercases, as fediAuthorKey does
  const entry = (author: string, body: object): LogEntry => ({ author, id: Math.random().toString(36), ts: 1, body: JSON.stringify(body), sig: "" });
  const curatorBlocks = foldBlocklist([entry(CURATOR, { type: "block", target: "fedi:" + "HTTPS://GTS.EXAMPLE/users/BLOCKED", on: true })], CURATOR);
  assert.ok(curatorBlocks.has(blocked.authorKey), [...curatorBlocks].join());
  const policy = buildModerationPolicy({
    me: ME,
    store,
    logs: logs({
      mods: [MOD],
      blocked: { [CURATOR]: [...curatorBlocks] },
      reported: { [ME]: [mine.target], [MOD]: [removed.target] },
      ai: [held.target],
    }),
  });
  const visible = visibleFediItems(items, policy);
  assert.deepEqual(visible.map((i) => i.entryId), ["c", "g"]);
  for (const i of [hidden, blocked, mine, removed, held]) assert.ok(isFediItemHidden(i, policy), i.entryId);
  // an untrusted curator's block and an untrusted reporter's report do nothing
  const lax = buildModerationPolicy({ me: ME, store: memStore(), logs: logs({ blocked: { ["6".repeat(64)]: [blocked.authorKey] }, reported: { ["6".repeat(64)]: [mine.target] } }) });
  assert.equal(visibleFediItems(items, lax).length, items.length);
  // a hide keyed with a differently-cased actor id still matches (fediAuthorKey lowercases)
  const s2 = memStore();
  setHiddenUser(s2, fediAuthorKey("HTTPS://GTS.example/USERS/OK"), true);
  assert.equal(visibleFediItems(items, buildModerationPolicy({ me: ME, store: s2, logs: logs() })).length, 2);
  // remote authors are never "me": even with me = "" a hidden remote author stays hidden
  assert.ok(buildModerationPolicy({ me: "", store, logs: logs() }).isAuthorHidden(hidden.authorKey));
});

test("buildFediFeed with a policy drops hidden authors' and reported notes' Activity; cards stay for render-time filtering", () => {
  const carol = "https://mastodon.example/users/carol";
  const store = memStore();
  setHiddenUser(store, fediAuthorKey(carol), true);
  const policy = buildModerationPolicy({ me: ME, store, logs: logs({ reported: { [ME]: [fediTarget("https://mastodon.example/users/bob", "https://mastodon.example/users/bob/statuses/2")] } }) });
  const feed = buildFediFeed(FIXTURE_ENTRIES, { me: ME, account: FIXTURE_ACCOUNT, outboxes: [FIXTURE_OUTBOX], policy });
  assert.deepEqual(feed.activity.map((n) => n.id), ["fedi_i5", "fedi_i6"], "carol's reply and like dropped");
  assert.deepEqual(feed.items.map((i) => i.entryId), ["i1", "i2"], "cards unfiltered here");
  assert.deepEqual(visibleFediItems(feed.items, policy).map((i) => i.entryId), ["i1"], "bob's reported note filtered at render");
  // a reported mention is dropped, as is a hidden author's follow
  const stranger = actor("m", "m.example");
  const pol2 = buildModerationPolicy({ me: ME, store: memStore(), logs: logs({ reported: { [ME]: [fediTarget(stranger.id, `${stranger.id}/statuses/x`)] } }) });
  assert.equal(buildFediFeed([note("x", 1, stranger, "<p>@alice</p>")], { me: ME, account: account(), outboxes: [], policy: pol2 }).activity.length, 0);
});

// ---------------------------------------------------------------- Activity details

test("parseBridgePostId: Radica posts, comments, my replies; junk is null", () => {
  assert.deepEqual(parseBridgePostId("post/abc"), { kind: "post", postId: "abc" });
  assert.deepEqual(parseBridgePostId(`comment/abc/${"a".repeat(64)}:c1`), { kind: "comment", postId: "abc", commentKey: `${"a".repeat(64)}:c1` });
  assert.deepEqual(parseBridgePostId("fedlink-outbox:AKnL4NNf:e6"), { kind: "reply", appKey8: "AKnL4NNf", entryId: "e6" });
  for (const bad of ["post/", "post/a/b", "comment/abc", "posts/abc", "post/a b", "post/a\nb", "https://x.example/post/1", "", 3, null, "post/" + "x".repeat(1100)]) {
    assert.equal(parseBridgePostId(bad), null, String(bad));
  }
});

test("fediActivityItem: comment keys with a persona prefix give the comment id; no Radica link for my replies", () => {
  const carol = actor("carol", "m.example");
  const like: InboxEntry = { id: "L", at: 50, item: { type: "like", actor: carol, post: `comment/p1/${"b".repeat(64)}:c9` } };
  const n = fediActivityItem(like, "like", { me: ME });
  assert.deepEqual([n.id, n.type, n.linkPostId, n.linkPostOwner, n.linkCommentId, n.timestamp], ["fedi_L", "like", "p1", ME, "c9", 50_000]);
  const reply = note("R", 60, carol, "<p>nice</p>", { reply_to: "fedlink-outbox:AKnL4NNf:e6", url: "https://m.example/@carol/R" });
  const r = fediActivityItem(reply, "reply", { me: ME });
  assert.equal(r.type, "comment");
  assert.equal(r.linkPostId, undefined);
  assert.equal(r.linkUrl, "https://m.example/@carol/R");
  // a reply naming junk instead of a bridge id: no link to any Radica post
  assert.equal(fediActivityItem(note("J", 1, carol, "x", { reply_to: "post/../../etc" }), "reply", { me: ME }).linkPostId, undefined);
  // long text is cut for the snippet
  const long = fediActivityItem(note("S", 1, carol, `<p>${"word ".repeat(100)}</p>`), "mention", { me: ME });
  assert.ok(long.text.length < 140 && long.text.endsWith('…"'), long.text);
});

test("mentionsHandle: my name as a whole mention only", () => {
  assert.ok(mentionsHandle("hey @alice!", MY_HANDLE));
  assert.ok(mentionsHandle("@Alice@radica.localhost:7731 hi", MY_HANDLE));
  assert.ok(mentionsHandle("(@alice.)", MY_HANDLE));
  assert.ok(!mentionsHandle("hey @alice_testnet", MY_HANDLE));
  assert.ok(!mentionsHandle("hey @alicex", MY_HANDLE));
  assert.ok(!mentionsHandle("mail bob@alice.example", MY_HANDLE));
  assert.ok(!mentionsHandle("@alice.bob", MY_HANDLE));
  assert.ok(!mentionsHandle("@alice", null));
  assert.ok(!mentionsHandle("@alice", ""));
  assert.ok(mentionsHandle("cc @a.b+c", "@a.b+c@host"), "regex characters in a handle are literal");
  assert.ok(!mentionsHandle("cc @aXb", "@a.b@host"));
});

// ---------------------------------------------------------------- timeline merge

const F = (o: Partial<TimelineFilter> = {}): TimelineFilter => ({ scope: "explore", category: "all", sort: "recent", community: false, ...o });
const card = (id: string, ts: number, text = "x", user = "gerda") => ({ ...fediItemOf(note(id, ts / 1000, actor(user), `<p>${text}</p>`) as InboxEntry & { item: FediNote }) });

test("mergeTimeline: cards slot in by time; the posts keep their order", () => {
  const posts = [{ id: "p3", timestamp: 3000 }, { id: "p2", timestamp: 2000 }, { id: "p1", timestamp: 1000 }];
  const items = [card("c0", 500), card("c4", 4000), card("c2", 2500), card("same", 2000)];
  const out = mergeTimeline(posts, items, F());
  assert.deepEqual(out.map((e) => (e.kind === "post" ? e.post.id : e.item.entryId)), ["c4", "p3", "c2", "p2", "same", "p1", "c0"]);
  // "Following" scope and the Thought category show them too
  assert.equal(mergeTimeline(posts, items, F({ scope: "following", category: "thought" })).length, 7);
  // empty posts: the cards alone, newest first
  assert.deepEqual(mergeTimeline([], items, F()).map((e) => (e.kind === "fedi" ? e.item.entryId : "")), ["c4", "c2", "same", "c0"]);
  // a post order that is not by time is kept (e.g. a pinned post first)
  const odd = [{ id: "old-pinned", timestamp: 100 }, { id: "new", timestamp: 5000 }];
  assert.deepEqual(mergeTimeline(odd, [card("c", 3000)], F()).map((e) => (e.kind === "post" ? e.post.id : e.item.entryId)), ["c", "old-pinned", "new"]);
});

test("mergeTimeline / fediInView: no cards in Top, other categories, communities or other scopes", () => {
  const posts = [{ id: "p", timestamp: 10 }];
  const items = [card("c", 20)];
  for (const f of [F({ sort: "top_week" }), F({ category: "photo" }), F({ category: "poll" }), F({ community: true }), F({ scope: "mine" }), F({ scope: "communities" })]) {
    assert.equal(fediInView(f), false, JSON.stringify(f));
    assert.deepEqual(mergeTimeline(posts, items, f), [{ kind: "post", post: posts[0] }]);
  }
  assert.ok(fediInView(F()));
});

test("fediInView: the Fediverse scope always shows cards, whatever category, sort or community (TASK-131)", () => {
  for (const f of [
    F({ scope: "fediverse" }),
    F({ scope: "fediverse", sort: "top_week" }),
    F({ scope: "fediverse", sort: "top_all" }),
    F({ scope: "fediverse", category: "photo" }),
    F({ scope: "fediverse", category: "poll" }),
    F({ scope: "fediverse", community: true }),
    F({ scope: "fediverse", category: "video", sort: "top_day", community: true }),
  ]) {
    assert.equal(fediInView(f), true, JSON.stringify(f));
  }
  // the scope name is exact: neither case variants nor look-alikes open it
  assert.equal(fediInView(F({ scope: "Fediverse", sort: "top_week" })), false);
  assert.equal(fediInView(F({ scope: "fedi", sort: "top_week" })), false);
});

test("mergeTimeline: the Fediverse scope gives the cards alone, newest first; posts are dropped (TASK-131)", () => {
  const posts = [{ id: "p3", timestamp: 3000 }, { id: "p2", timestamp: 2000 }, { id: "p1", timestamp: 1000 }];
  const items = [card("c0", 500), card("c4", 4000), card("c2", 2500), card("same", 2000)];
  const ids = (out: ReturnType<typeof mergeTimeline>) => out.map((e) => (e.kind === "post" ? "post:" + e.post.id : e.item.entryId));
  const out = mergeTimeline(posts, items, F({ scope: "fediverse" }));
  assert.ok(out.every((e) => e.kind === "fedi"));
  assert.deepEqual(ids(out), ["c4", "c2", "same", "c0"]);
  // same under Top, another category or an open community (filters that would hide cards elsewhere)
  for (const f of [F({ scope: "fediverse", sort: "top_week" }), F({ scope: "fediverse", category: "photo" }), F({ scope: "fediverse", community: true })]) {
    assert.deepEqual(ids(mergeTimeline(posts, items, f)), ["c4", "c2", "same", "c0"], JSON.stringify(f));
  }
  // no cards: empty, even with posts passed in (the placeholder decides from this)
  assert.deepEqual(mergeTimeline(posts, [], F({ scope: "fediverse" })), []);
  assert.deepEqual(mergeTimeline([], [], F({ scope: "fediverse" })), []);
  // the input is not reordered in place
  assert.deepEqual(items.map((i) => i.entryId), ["c0", "c4", "c2", "same"]);
  // Explore still mixes posts in (unchanged)
  assert.equal(mergeTimeline(posts, items, F()).length, 7);
});

test("mergeTimeline: search and tag still filter the Fediverse scope (TASK-131)", () => {
  const a = card("a", 1000, "Learning #Rust today");
  const b = { ...card("b", 3000, "nothing", "bob"), summary: "Spoiler alert" };
  const c = card("c", 2000, "more #rust notes");
  const posts = [{ id: "p", timestamp: 5000 }];
  const ids = (f: Partial<TimelineFilter>) => mergeTimeline(posts, [a, b, c], F({ scope: "fediverse", ...f })).map((e) => (e.kind === "fedi" ? e.item.entryId : "post"));
  assert.deepEqual(ids({ tag: "rust" }), ["c", "a"]);
  assert.deepEqual(ids({ tag: "RUST", sort: "top_month" }), ["c", "a"]);
  assert.deepEqual(ids({ search: "spoiler" }), ["b"]);
  assert.deepEqual(ids({ search: "@bob@", category: "photo" }), ["b"]);
  assert.deepEqual(ids({ search: "nomatch" }), []);
  assert.deepEqual(ids({ search: "rust", tag: "rust" }), ["c", "a"]);
  assert.deepEqual(ids({ search: null, tag: null }), ["b", "c", "a"]);
});

test("Fediverse scope after visibleFediItems: hidden, reported and AI-held cards never show (TASK-131)", () => {
  const MOD = "4".repeat(64);
  const items = [card("hid", 4000, "x", "hidden"), card("rep", 3000), card("held", 2000), card("ok", 1000)];
  const [hidden, reported, held] = items;
  const store = memStore();
  setHiddenUser(store, hidden.authorKey, true);
  const policy = buildModerationPolicy({ me: ME, store, logs: logs({ mods: [MOD], reported: { [MOD]: [reported.target] }, ai: [held.target] }) });
  const out = mergeTimeline([], visibleFediItems(items, policy), F({ scope: "fediverse" }));
  assert.deepEqual(out.map((e) => (e.kind === "fedi" ? e.item.entryId : "")), ["ok"]);
  // all hidden: nothing left, so the setup placeholder shows instead of hidden cards
  setHiddenUser(store, items[3].authorKey, true);
  const policy2 = buildModerationPolicy({ me: ME, store, logs: logs({ mods: [MOD], reported: { [MOD]: [reported.target] }, ai: [held.target] }) });
  assert.deepEqual(mergeTimeline([], visibleFediItems(items, policy2), F({ scope: "fediverse" })), []);
});

test("filterFediItems: search over text, content warning, handle and name; tag filter", () => {
  const a = card("a", 1, "Learning #Rust today");
  const b = { ...card("b", 2, "nothing", "bob"), summary: "Spoiler alert" };
  const c = { ...card("c", 3, "plain"), actor: { ...card("c", 3).actor, name: "Gerda Großmann" } };
  const items = [a, b, c];
  const ids = (f: TimelineFilter) => filterFediItems(items, f).map((i) => i.entryId);
  assert.deepEqual(ids(F({ search: "rust" })), ["a"]);
  assert.deepEqual(ids(F({ search: "spoiler" })), ["b"]);
  assert.deepEqual(ids(F({ search: "@bob@" })), ["b"]);
  assert.deepEqual(ids(F({ search: "großmann" })), ["c"]);
  assert.deepEqual(ids(F({ tag: "rust" })), ["a"]);
  assert.deepEqual(ids(F({ tag: "RUST" })), ["a"]);
  assert.deepEqual(ids(F({ tag: "go" })), []);
  assert.deepEqual(ids(F({ search: "", tag: null })), ["a", "b", "c"]);
  assert.deepEqual(ids(F({ search: "rust", sort: "top_day" })), []);
});

// ---------------------------------------------------------------- picture gate

test("fediMediaVerdict: blocked, blurred, shown; no score is unverified (fail closed)", () => {
  assert.equal(fediMediaVerdict({ score: null }), "unverified");
  assert.equal(fediMediaVerdict({ score: undefined }), "unverified");
  assert.equal(fediMediaVerdict({ score: Number.NaN }), "unverified");
  assert.equal(fediMediaVerdict({ score: NSFW_BLOCK }), "blocked");
  assert.equal(fediMediaVerdict({ score: 0.99, sensitive: false }), "blocked");
  assert.equal(fediMediaVerdict({ score: NSFW_SENSITIVE }), "blurred");
  assert.equal(fediMediaVerdict({ score: 0.01, sensitive: true }), "blurred", "Mastodon's sensitive flag");
  assert.equal(fediMediaVerdict({ score: 0.01, contentWarning: true }), "blurred");
  assert.equal(fediMediaVerdict({ score: 0.01 }), "shown");
  assert.equal(fediMediaShouldLoad(false, false), false, "pictures load only on a tap by default");
  assert.ok(fediMediaShouldLoad(false, true) && fediMediaShouldLoad(true, false));
  assert.equal(fediMediaUrl("http://x.example/a.png"), null);
  assert.equal(fediMediaUrl("http://x.example/a.png", true), "http://x.example/a.png");
  assert.equal(fediMediaUrl("https://x.example/a.png"), "https://x.example/a.png");
  assert.equal(fediMediaUrl("javascript:alert(1)", true), null);
});

function fakeFetch(res: { status?: number; type?: string; body?: Uint8Array; url?: string; length?: string; stream?: boolean } | "throw") {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (res === "throw") throw new TypeError("Failed to fetch");
    const headers = new Headers();
    if (res.type) headers.set("content-type", res.type);
    if (res.length) headers.set("content-length", res.length);
    const body = res.body ?? new Uint8Array([1, 2, 3]);
    const r = new Response(res.stream === false ? null : body, { status: res.status ?? 200, headers });
    Object.defineProperty(r, "url", { value: res.url ?? url });
    if (res.stream === false) Object.defineProperty(r, "arrayBuffer", { value: async () => body.buffer });
    return r;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

test("fetchFediMedia: no cookies, no referrer; type, size, redirect and network refusals; never throws", async () => {
  const ok = fakeFetch({ type: "image/png; charset=binary" });
  const got = await fetchFediMedia("https://m.example/a.png", { fetchFn: ok.fn });
  assert.ok(got.ok);
  if (got.ok) {
    assert.equal(got.type, "image/png");
    assert.equal(got.blob.size, 3);
  }
  assert.equal(ok.calls[0].init.credentials, "omit");
  assert.equal(ok.calls[0].init.referrerPolicy, "no-referrer");
  const reason = async (url: string, f: ReturnType<typeof fakeFetch>, o: { allowHttp?: boolean; maxBytes?: number } = {}) => {
    const r = await fetchFediMedia(url, { fetchFn: f.fn, ...o });
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(await reason("http://m.example/a.png", ok), "url", "http only in a testnet build");
  assert.equal(await reason("http://m.example/a.png", fakeFetch({ type: "image/png" }), { allowHttp: true }), "ok");
  assert.equal(await reason("javascript:alert(1)", ok), "url");
  assert.equal(await reason("https://m.example/a.svg", fakeFetch({ type: "image/svg+xml" })), "type", "SVG can carry script");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "text/html" })), "type");
  assert.equal(await reason("https://m.example/a", fakeFetch({})), "type", "no content type");
  assert.equal(await reason("https://m.example/a", fakeFetch({ status: 404, type: "image/png" })), "status");
  assert.equal(await reason("https://m.example/a", fakeFetch("throw")), "network", "CORS / network refusal");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "image/png", url: "http://m.example/redirected" })), "url", "a redirect to http is refused");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "image/png", url: "file:///etc/passwd" })), "url");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "image/png", length: String(FEDI_MEDIA_MAX_BYTES + 1) })), "size");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "image/png", body: new Uint8Array(11) }), { maxBytes: 10 }), "size", "streamed body over the limit");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "image/png", body: new Uint8Array(10) }), { maxBytes: 10 }), "ok");
  assert.equal(await reason("https://m.example/a", fakeFetch({ type: "image/png", body: new Uint8Array(11), stream: false }), { maxBytes: 10 }), "size", "no stream: whole body checked");
});

test("fediActor: names cut and cleaned, the key lowercased", () => {
  const a = fediActor({ id: "https://GTS.example/Users/Gerda", handle: "gerda@gts.example", name: "G".repeat(500) + "&amp;" });
  assert.equal(a.key, "fedi:https://gts.example/users/gerda");
  assert.equal(a.name.length, 200);
  assert.equal(a.url, "https://gts.example/Users/Gerda");
});
