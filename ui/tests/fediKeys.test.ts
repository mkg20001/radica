// Run with: npm test
// TASK-105 test-3: remote (fediverse) moderation keys (`src/fediKeys.ts`) and the moderation plumbing that carries them:
// curator blocklists, reports, AI holds, the moderators' queue and handled list (`logfold.ts`) with `fedi:` targets, the
// report body's `fedi {url, handle}` field, `submitContentReport` for a remote author (extra passed, no post link), and
// incoming network notifications losing any `linkUrl` (`freenet.ts`).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FEDI_PREFIX,
  fediAuthorKey,
  fediReportMeta,
  fediTarget,
  isFediKey,
  isFediTarget,
  parseFediTarget,
  splitReportTarget,
} from "../src/fediKeys.ts";
import { foldAiHolds, foldBlocklist, foldHandledReports, foldReportQueue, foldReports, type LogEntry } from "../src/logfold.ts";
import { reportExtraFor, submitContentReport, type ModerationActionSink, type ReportExtra } from "../src/moderationPolicy.ts";
import { RADICA_MAINTAINER } from "../src/types.ts";

const ACTOR = "https://gts.example/users/gerda";
const NOTE = "https://gts.example/users/gerda/statuses/01ABC";
const TARGET = `fedi:${ACTOR}:${NOTE}`;
const HEX = "a".repeat(64);
const MOD = "4".repeat(64);
const R1 = "1".repeat(64);
const R2 = "2".repeat(64);
const R3 = "3".repeat(64);

let n = 0;
const entry = (author: string, ts: number, body: object): LogEntry => ({ author, id: `e${n++}`, ts, body: JSON.stringify(body), sig: "" });

// ---------------------------------------------------------------- keys

test("fediAuthorKey / fediTarget: prefix, lowercase actor (as foldBlocklist), raw note id", () => {
  assert.equal(FEDI_PREFIX, "fedi:");
  assert.equal(fediAuthorKey(" HTTPS://GTS.example/Users/Gerda "), "fedi:https://gts.example/users/gerda");
  assert.equal(fediTarget("https://GTS.example/users/Gerda", " https://GTS.example/users/Gerda/statuses/01ABC "), "fedi:https://gts.example/users/gerda:https://GTS.example/users/Gerda/statuses/01ABC");
  assert.ok(isFediKey("fedi:x"));
  for (const k of [HEX, "", undefined, null, 5, "Fedi:x", " fedi:x"]) assert.equal(isFediKey(k), false, String(k));
  // a persona key can never be a fedi key
  assert.ok(!fediAuthorKey(ACTOR).match(/^[0-9a-f]{64}$/));
});

test("parseFediTarget / isFediTarget: well-formed targets only", () => {
  assert.deepEqual(parseFediTarget(TARGET), { author: `fedi:${ACTOR}`, object: NOTE });
  assert.deepEqual(parseFediTarget(fediTarget("http://localhost:7733/users/gerda", "http://localhost:7733/users/gerda/statuses/1")), {
    author: "fedi:http://localhost:7733/users/gerda",
    object: "http://localhost:7733/users/gerda/statuses/1",
  }, "a port in the actor is not taken for the separator");
  assert.ok(isFediTarget(TARGET));
  for (const bad of [
    "fedi:x",
    "fedi:x:y",
    `fedi:${ACTOR}`,
    `fedi:${ACTOR}:not-a-url`,
    `fedi:javascript:alert(1):${NOTE}`,
    `fedi:HTTPS://GTS.EXAMPLE/users/gerda:${NOTE}`, // the actor part must be lowercase (keys are)
    `fedi:${ACTOR}:${NOTE}\n`,
    `fedi:${ACTOR}:${NOTE}\u0085`,
    `fedi:${ACTOR}:${NOTE} x`,
    `fedi:${ACTOR}:https://x.example/${"a".repeat(2100)}`,
    `${HEX}:p1`,
    "",
    42,
    null,
  ]) {
    assert.equal(parseFediTarget(bad), null, String(bad).slice(0, 80));
    assert.equal(isFediTarget(bad), false);
  }
});

test("splitReportTarget: remote targets split at the note, persona targets at the first colon", () => {
  assert.deepEqual(splitReportTarget(TARGET), { author: `fedi:${ACTOR}`, id: NOTE });
  assert.deepEqual(splitReportTarget(`${HEX}:p1`), { author: HEX, id: "p1" });
  assert.deepEqual(splitReportTarget(`${HEX}:${HEX}:c1`), { author: HEX, id: `${HEX}:c1` }, "comment ids keep their colon");
  assert.deepEqual(splitReportTarget("nocolon"), { author: "nocolon", id: "" });
  // junk that only looks remote falls back to the plain split (never a fake remote author)
  assert.deepEqual(splitReportTarget("fedi:x"), { author: "fedi", id: "x" });
  // the old `indexOf(":")` split would cut a remote target after `fedi`
  assert.notEqual(TARGET.slice(0, TARGET.indexOf(":")), splitReportTarget(TARGET).author);
});

test("fediReportMeta: checked url and handle, anything else null", () => {
  assert.deepEqual(fediReportMeta({ url: " https://gts.example/@gerda/01ABC ", handle: " @gerda@gts.example ", extra: 1 }), { url: "https://gts.example/@gerda/01ABC", handle: "@gerda@gts.example" });
  for (const bad of [
    null,
    "x",
    [],
    {},
    { url: "https://x.example/" },
    { handle: "@a@b" },
    { url: "javascript:alert(1)", handle: "@a@b" },
    { url: "data:text/html,x", handle: "@a@b" },
    { url: "https://x.example/a b", handle: "@a@b" },
    { url: "https://x.example/\u0007", handle: "@a@b" },
    { url: "https://x.example/" + "a".repeat(2100), handle: "@a@b" },
    { url: "https://x.example/", handle: "" },
    { url: "https://x.example/", handle: "two words" },
    { url: "https://x.example/", handle: "a".repeat(300) },
    { url: "https://x.example/", handle: "@a @b" },
    { url: 5, handle: "@a@b" },
  ]) {
    assert.equal(fediReportMeta(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

// ---------------------------------------------------------------- folds

test("foldBlocklist / foldReports / foldAiHolds take remote keys and targets", () => {
  const log = [
    entry(MOD, 1, { type: "block", target: "fedi:HTTPS://GTS.EXAMPLE/USERS/GERDA" }),
    entry(MOD, 2, { type: "report", target: TARGET, reason: "spam" }),
    entry(R1, 3, { type: "block", target: "fedi:https://evil.example/users/x" }), // not the curator's entry
  ];
  const blocked = foldBlocklist(log, MOD);
  assert.ok(blocked.has(fediAuthorKey(ACTOR)), [...blocked].join());
  assert.equal(blocked.size, 1);
  assert.deepEqual([...foldReports(log, MOD)], [[TARGET, "spam"]]);
  const ai = "9".repeat(64);
  assert.deepEqual([...foldAiHolds([entry(ai, 1, { type: "report", target: TARGET, hold: true })], [ai])], [TARGET]);
});

test("foldReportQueue: remote targets are queued with url/handle from the newest report carrying a valid field", () => {
  const OTHER = fediTarget("https://m.example/users/bob", "https://m.example/users/bob/statuses/2");
  const log = [
    entry(R1, 10, { type: "report", target: TARGET, reason: "spam", fedi: { url: "https://gts.example/@gerda/old", handle: "@gerda@gts.example" } }),
    entry(R2, 20, { type: "report", target: TARGET, reason: "abuse", fedi: { url: "https://gts.example/@gerda/01ABC", handle: "@gerda@gts.example" } }),
    entry(R3, 30, { type: "report", target: TARGET, reason: "x", fedi: { url: "javascript:alert(1)", handle: "@evil" } }), // newest, but invalid: ignored
    entry(R1, 11, { type: "report", target: OTHER, reason: "no meta" }),
    entry(R1, 12, { type: "report", target: "fedi:x:y", reason: "junk" }),
    entry(R1, 13, { type: "report", target: "fedi:" + ACTOR, reason: "author only" }),
    entry(R1, 14, { type: "report", target: `${HEX}:p1`, reason: "radica", fedi: { url: "https://x.example/", handle: "@x@y" } }),
  ];
  const q = foldReportQueue(log, new Set());
  assert.deepEqual(q.map((i) => i.target), [TARGET, `${HEX}:p1`, OTHER], "most reporters first, junk skipped");
  const item = q[0];
  assert.equal(item.reporters, 3);
  assert.deepEqual([...item.reasons].sort(), ["abuse", "spam", "x"]);
  assert.equal(item.url, "https://gts.example/@gerda/01ABC");
  assert.equal(item.handle, "@gerda@gts.example");
  // a remote target without any valid field: no url/handle keys
  assert.ok(!("url" in q[2]) && !("handle" in q[2]));
  // a Radica target never gets them, even when a report body carries a fedi field: same shape as before
  assert.ok(!("url" in q[1]) && !("handle" in q[1]));
  assert.deepEqual(Object.keys(q[1]).sort(), ["reasons", "reporterKeys", "reporters", "reports", "score", "target", "trusted", "ts"]);
  // resolved (removed/dismissed) remote targets leave the queue; a withdrawn report does not count
  assert.deepEqual(foldReportQueue(log, new Set([TARGET])).map((i) => i.target), [`${HEX}:p1`, OTHER]);
  const withdrawn = [...log, entry(R1, 40, { type: "report", target: OTHER, on: false })];
  assert.ok(!foldReportQueue(withdrawn, new Set()).some((i) => i.target === OTHER));
});

test("foldHandledReports: remote decisions carry the moderator's own url/handle, else the newest report's", () => {
  const OTHER = fediTarget("https://m.example/users/bob", "https://m.example/users/bob/statuses/2");
  const modLog = [
    entry(MOD, 50, { type: "report", target: TARGET, reason: "Removed by Radica's moderators", fedi: { url: "https://gts.example/@gerda/01ABC", handle: "@gerda@gts.example" } }),
    entry(MOD, 51, { type: "dismiss", target: OTHER }),
    entry(MOD, 52, { type: "report", target: "fedi:x:y" }),
    entry(MOD, 53, { type: "report", target: `${HEX}:p9`, reason: "r" }),
  ];
  const reports = [
    entry(R1, 10, { type: "report", target: TARGET, reason: "spam", fedi: { url: "https://gts.example/from-report", handle: "@g@gts.example" } }),
    entry(R2, 11, { type: "report", target: OTHER, reason: "meh", fedi: { url: "https://m.example/@bob/2", handle: "@bob@m.example" } }),
  ];
  const handled = foldHandledReports([{ moderator: MOD, entries: modLog }], reports);
  assert.deepEqual(handled.map((h) => [h.target, h.action]), [[`${HEX}:p9`, "removed"], [OTHER, "dismissed"], [TARGET, "removed"]]);
  const t = handled.find((h) => h.target === TARGET)!;
  assert.deepEqual([t.url, t.handle, t.reporters, t.reasons], ["https://gts.example/@gerda/01ABC", "@gerda@gts.example", 1, ["spam"]]);
  const o = handled.find((h) => h.target === OTHER)!;
  assert.deepEqual([o.url, o.handle], ["https://m.example/@bob/2", "@bob@m.example"], "from the report: the dismiss carried none");
  const r = handled.find((h) => h.target === `${HEX}:p9`)!;
  assert.ok(!("url" in r) && !("handle" in r));
  // the moderator withdraws the removal: gone from the handled list
  const undone = foldHandledReports([{ moderator: MOD, entries: [...modLog, entry(MOD, 60, { type: "report", target: TARGET, on: false })] }], reports);
  assert.ok(!undone.some((h) => h.target === TARGET));
  // another author's entries in the moderator's log do not count
  assert.deepEqual(foldHandledReports([{ moderator: MOD, entries: [entry(R1, 1, { type: "report", target: TARGET })] }], reports), []);
});

// ---------------------------------------------------------------- reports (layer 3)

function sink() {
  const calls: unknown[][] = [];
  const notes: { to: string; item: Record<string, unknown> }[] = [];
  const s: ModerationActionSink = {
    async reportPost(...args) {
      calls.push(args);
    },
    async addNotification(to, item) {
      notes.push({ to, item: item as Record<string, unknown> });
    },
  };
  return { s, calls, notes };
}
const logs = { modsOf: (c: string) => new Set(c === RADICA_MAINTAINER ? [MOD] : []) };

test("submitContentReport: a remote author gets the fedi extra in the report, moderators no post link", async () => {
  const { s, calls, notes } = sink();
  const extra: ReportExtra = { fedi: { url: "https://gts.example/@gerda/01ABC", handle: "@gerda@gts.example" } };
  const { recipients } = await submitContentReport({ author: fediAuthorKey(ACTOR), targetId: NOTE, reason: "  spam  ", reporterPubkey: R1, authorDisplayName: "Gerda", logs, sink: s, extra });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls, [[fediAuthorKey(ACTOR), NOTE, "spam", null, true, extra]]);
  assert.deepEqual(recipients.sort(), [RADICA_MAINTAINER, MOD].sort());
  assert.equal(notes.length, 2);
  for (const nt of notes) {
    assert.deepEqual(nt.item, { type: "report", from: R1, text: `reported @gerda@gts.example's fediverse post: "spam"` });
    assert.ok(!("linkPostId" in nt.item) && !("linkPostOwner" in nt.item));
  }
  // the report's target is what the policy and the queue look for
  assert.equal(`${calls[0][0]}:${calls[0][1]}`, TARGET);
});

test("submitContentReport: invalid or misplaced extras are dropped; handle fallbacks", async () => {
  // a bad url: the report goes out with five arguments (no fedi field), still without a post link
  const bad = sink();
  await submitContentReport({ author: fediAuthorKey(ACTOR), targetId: NOTE, reason: "", reporterPubkey: R1, authorDisplayName: "gerda@gts.example", logs, sink: bad.s, extra: { fedi: { url: "javascript:alert(1)", handle: "@x" } } });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(bad.calls[0].length, 5);
  assert.equal(bad.notes[0].item.text, "reported @gerda@gts.example's fediverse post");
  assert.ok(!("linkPostId" in bad.notes[0].item));
  // an actor URL as the name is not prefixed with @
  const url = sink();
  await submitContentReport({ author: fediAuthorKey(ACTOR), targetId: NOTE, reason: "r", reporterPubkey: R1, authorDisplayName: ACTOR, logs, sink: url.s });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(url.notes[0].item.text, `reported ${ACTOR}'s fediverse post: "r"`);
  // a Radica author: extra never passed, the post linked as before
  const local = sink();
  await submitContentReport({ author: HEX, targetId: "p1", reason: "r", reporterPubkey: R1, authorDisplayName: "Bob", logs, sink: local.s, extra: { fedi: { url: "https://x.example/", handle: "@x@y" } } });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(local.calls, [[HEX, "p1", "r", null, true]]);
  assert.deepEqual(local.notes[0].item, { type: "report", from: R1, text: `reported @Bob's post: "r"`, linkPostId: "p1", linkPostOwner: HEX });
  // reportExtraFor directly
  assert.deepEqual(reportExtraFor(fediAuthorKey(ACTOR), { fedi: { url: "https://x.example/", handle: "@x@y" } }), { fedi: { url: "https://x.example/", handle: "@x@y" } });
  assert.equal(reportExtraFor(HEX, { fedi: { url: "https://x.example/", handle: "@x@y" } }), undefined);
  assert.equal(reportExtraFor(fediAuthorKey(ACTOR), {}), undefined);
  assert.equal(reportExtraFor(fediAuthorKey(ACTOR), undefined), undefined);
});

test("freenet.ts: network notifications lose linkUrl (only this device's fediverse Activity has external links)", () => {
  const src = readFileSync(new URL("../src/freenet.ts", import.meta.url), "utf8");
  const at = src.indexOf(`b.type === "notif"`);
  assert.ok(at > 0);
  const block = src.slice(at, at + 800);
  assert.match(block, /const \{ linkUrl: _\w*, \.\.\.notif \} = b\.notif;/);
  assert.match(block, /const item: NotificationItem = \{ \.\.\.notif,/);
  assert.ok(!/\.\.\.b\.notif/.test(block), "the raw network object is never spread into the stored item");
  // freenet.reportPost passes the checked extra into the report body
  assert.match(src, /reportPost\([^)]*extra\?: ReportExtra/);
  assert.match(src, /reportExtraFor\(/);
});
