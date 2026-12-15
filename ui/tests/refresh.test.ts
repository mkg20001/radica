import test from "node:test";
import assert from "node:assert/strict";
import { shouldFetch, ownInboxPollDue, OWN_INBOX_POLL_MS, OWN_INBOX_HIDDEN_POLL_MS, REFRESH_EVERY_MS, LIVE_RECHECK_MS, changeOf } from "../src/refresh.ts";

const base = { force: false, sinceLast: 5 * REFRESH_EVERY_MS, liveAge: 5 * REFRESH_EVERY_MS, unsent: false };

test("refresh: a subscribed contract is not reread until the safety recheck", () => {
  assert.equal(shouldFetch(base), false);
  assert.equal(shouldFetch({ ...base, liveAge: LIVE_RECHECK_MS + 1 }), true);
});

test("refresh: a forced fetch, unsent changes, or no live subscription always fetch (after the 1 min throttle)", () => {
  assert.equal(shouldFetch({ ...base, force: true, sinceLast: 0 }), true); // a change notification
  assert.equal(shouldFetch({ ...base, unsent: true }), true);
  assert.equal(shouldFetch({ ...base, liveAge: null }), true); // never fetched, or the socket dropped
  assert.equal(shouldFetch({ ...base, liveAge: null, sinceLast: 1000 }), false); // still throttled
});

test("changeOf: state, delta, or nothing usable", () => {
  const b = (s: string) => Array.from(new TextEncoder().encode(s));
  assert.deepEqual(changeOf({ updateDataType: 1, updateData: { state: b("{}") } }), { state: "{}" });
  assert.deepEqual(changeOf({ updateDataType: 3, updateData: { state: b("S"), delta: b("D") } }), { state: "S" });
  assert.deepEqual(changeOf({ updateDataType: 2, updateData: { delta: b("D") } }), { delta: "D" });
  assert.deepEqual(changeOf({ updateDataType: 2, updateData: { delta: [] } }), { delta: undefined });
  assert.deepEqual(changeOf({ updateDataType: 4, updateData: null }), {});
  assert.deepEqual(changeOf(undefined), {});
});

// TASK-115: a persona nobody wrote to has no inbox contract, so nothing is subscribed; poll it until it is live
const T0 = 1_000_000;
const poll = (o: { since: number; liveAge?: number | null; visible?: boolean; lastPoll?: number }) =>
  ownInboxPollDue({ now: T0 + o.since, lastPoll: o.lastPoll ?? T0, liveAge: o.liveAge === undefined ? null : o.liveAge, visible: o.visible ?? true });

test("ownInboxPollDue: the periods are 10 s visible, the ordinary refresh hidden", () => {
  assert.equal(OWN_INBOX_POLL_MS, 10_000);
  assert.equal(OWN_INBOX_HIDDEN_POLL_MS, REFRESH_EVERY_MS);
});

test("ownInboxPollDue: a live inbox is never polled", () => {
  for (const liveAge of [0, 1, 5000, LIVE_RECHECK_MS * 10])
    for (const visible of [true, false]) {
      assert.equal(poll({ since: 10 * REFRESH_EVERY_MS, liveAge, visible }), false, `liveAge ${liveAge}, visible ${visible}`);
      assert.equal(ownInboxPollDue({ now: T0, lastPoll: 0, liveAge, visible }), false, "not even never polled");
    }
});

test("ownInboxPollDue: not live and visible: due from 9 s (1 s slack), not at 8 s", () => {
  assert.equal(poll({ since: 0 }), false);
  assert.equal(poll({ since: 8000 }), false);
  assert.equal(poll({ since: 8999 }), false);
  assert.equal(poll({ since: 9000 }), true);
  assert.equal(poll({ since: 10_000 }), true);
  assert.equal(poll({ since: 120_000 }), true);
});

test("ownInboxPollDue: not live and hidden: not at 30 s, due at 60 s", () => {
  assert.equal(poll({ since: 10_000, visible: false }), false);
  assert.equal(poll({ since: 30_000, visible: false }), false);
  assert.equal(poll({ since: REFRESH_EVERY_MS - 1001, visible: false }), false);
  assert.equal(poll({ since: REFRESH_EVERY_MS - 1000, visible: false }), true);
  assert.equal(poll({ since: 60_000, visible: false }), true);
});

test("ownInboxPollDue: never polled (lastPoll 0) is due at once, visible or hidden", () => {
  assert.equal(ownInboxPollDue({ now: T0, lastPoll: 0, liveAge: null, visible: true }), true);
  assert.equal(ownInboxPollDue({ now: T0, lastPoll: 0, liveAge: null, visible: false }), true);
});

test("ownInboxPollDue: live, then null again (the socket dropped): due again", () => {
  assert.equal(poll({ since: 20_000, liveAge: 3000 }), false);
  assert.equal(poll({ since: 20_000, liveAge: null }), true);
  assert.equal(poll({ since: 5000, liveAge: null }), false, "still within the period of the last poll");
});
