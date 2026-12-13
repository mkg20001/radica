// Run with: npm test
// TASK-093 test-7: the signed-in boot failure on a testnet ("Reality check: sign-in failure", cause 1). freenet-stdlib
// 0.4.0 settles every pending GET of a key with one Error reply, and rejects *every* request in flight when an Error names
// a key with nothing pending. Two GETs of one contract at once (DM history + inbox legacy probe) therefore made the
// second "missing contract" Error reject the user's own feed GET, which Radica then never asked again.
// The fake api below copies the stdlib's matching rules (websocket-interface.js `takeMatching`, `rejectForError`,
// `rejectAllPending`, `mentionsKey`); network.ts' private `sendGet` is tested through `getText` / `legacy`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomBytes } from "node:crypto";
import { BEFORE_DM_SPLIT, LEGACY } from "../src/legacy.ts";

// Node has no Vite: resolve the `?url` wasm imports to their own specifier (as legacyCarry.test.ts)
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.endsWith("?url")) return { url: "data:text/javascript," + encodeURIComponent("export default " + JSON.stringify(s)), shortCircuit: true };
  return next(s, c);
}`));
globalThis.fetch = (async (url: string) => new Response(new TextEncoder().encode(String(url)))) as typeof fetch;
const st = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms?: number) => { const t = st(f, ms); if ((ms ?? 0) >= 8000) t.unref(); return t; }) as typeof setTimeout;
const { FreenetNetwork, contractKey } = await import("../src/network.ts");
const { ContractKey } = await import("@freenetorg/freenet-stdlib");
const { blake3 } = await import("@noble/hashes/blake3.js");

// ---- freenet-stdlib 0.4.0's pending-request rules, copied ----
const BASE58_CHAR = /[1-9A-HJ-NP-Za-km-z]/;
function mentionsKey(message: string, key: string): boolean {
  for (let from = 0; ; from += 1) {
    const at = message.indexOf(key, from);
    if (at === -1) return false;
    const before = at === 0 ? "" : message[at - 1];
    const after = message[at + key.length] ?? "";
    if (!BASE58_CHAR.test(before) && !BASE58_CHAR.test(after)) return true;
    from = at;
  }
}
type Pending = { key: string; resolve: (v: unknown) => void; reject: (e: Error) => void };
type Answer = { state: Uint8Array } | "missing" | "notfound";

/** A node behind a stdlib-like socket. `answer(inst)` says what the node replies for an instance id, `delay(inst)` when.
 *  "missing" is an Error reply `client error: missing contract: <inst>` (what `freenet local` sends for a contract it
 *  lacks); "notfound" is a NotFound response. */
function fakeNode(answer: (inst: string) => Answer, delay: (inst: string) => number) {
  const pendingGets: Pending[] = [];
  const asked = new Map<string, number>();
  let maxSameKey = 0;
  const take = (key: string) => {
    const taken = pendingGets.filter((p) => p.key === key);
    for (const p of taken) pendingGets.splice(pendingGets.indexOf(p), 1);
    return taken;
  };
  const rejectAllPending = (e: Error) => { while (pendingGets.length) pendingGets.shift()!.reject(e); };
  /** websocket-interface.js `rejectForError`: by the key the message names, else every pending request. */
  const rejectForError = (cause: string) => {
    const e = new Error(cause);
    const hit = pendingGets.find((p) => mentionsKey(cause, p.key));
    if (hit) for (const p of take(hit.key)) p.reject(e);
    else rejectAllPending(e);
  };
  const reply = (inst: string, ck: unknown) => {
    const a = answer(inst);
    if (a === "missing") rejectForError(`client error: missing contract: ${inst}`);
    else if (a === "notfound") for (const p of take(inst)) p.reject(new Error("Contract not found"));
    else for (const p of take(inst)) p.resolve({ key: ck, state: a.state });
  };
  const api = {
    get(r: { key: InstanceType<typeof ContractKey> }) {
      const inst = r.key.encode();
      asked.set(inst, (asked.get(inst) ?? 0) + 1);
      const p = new Promise((resolve, reject) => pendingGets.push({ key: inst, resolve, reject }));
      maxSameKey = Math.max(maxSameKey, pendingGets.filter((x) => x.key === inst).length);
      st(() => reply(inst, r.key), delay(inst)); // the node answers every request it gets, once
      return p;
    },
    async put() {},
    async update() {},
    /** an Error reply naming `cause`'s key arriving out of the blue (a late duplicate's reply) */
    error: rejectForError,
  };
  const net = new FreenetNetwork(() => {});
  net.connect = async () => api as never;
  return { net, api, asked, get maxSameKey() { return maxSameKey; } };
}

/** The instance id of contract code `hex` with `id`'s params (network.ts `legacy`), for counting GETs per generation. */
const enc = new TextEncoder();
const legacyInst = (id: string, hex: string) => {
  const hash = Uint8Array.from(Buffer.from(hex, "hex"));
  const params = enc.encode(`radica/${id.slice(4)}|${appPathForTest}`);
  const buf = new Uint8Array(hash.length + params.length);
  buf.set(hash, 0);
  buf.set(params, hash.length);
  return new ContractKey(blake3(buf), hash).encode();
};
const { appPath } = await import("../src/whoiam.ts");
const appPathForTest = appPath();

const within = <T>(p: Promise<T>, ms = 3000) => {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, rej) => (t = st(() => rej(new Error("never settled")), ms)))]).finally(() => clearTimeout(t));
};
const me = () => randomBytes(32).toString("hex"); // a new persona per test: the PROBED marks stay apart
const feedState = (owner: string) => enc.encode(JSON.stringify({ owner, posts: { p1: { id: "p1" } }, following: ["b".repeat(64)] }));
const settle = () => new Promise((r) => st(r, 150));

test("signed-in boot: inbox lookup + DM history + own feed at once: the own feed comes back, each old key asked once", async () => {
  const pk = me();
  const feedInst = (await contractKey(`feed:${pk}`)).encode();
  const inboxInst = (await contractKey(`log:inbox/${pk}`)).encode();
  const oldInsts = LEGACY.log.map((h) => legacyInst(`log:inbox/${pk}`, h));
  const n = fakeNode(
    // the current inbox generation: NotFound (so getText probes the earlier ones); old generations: Error replies
    (inst) => (inst === feedInst ? { state: feedState(pk) } : inst === inboxInst ? "notfound" : "missing"),
    // the inbox answers first, the old generations while the probe's own lookups are in flight, the feed last
    (inst) => (inst === inboxInst ? 5 : inst === feedInst ? 80 : 40)
  );
  const [inbox, history, feed] = await within(Promise.all([
    n.net.getText(`log:inbox/${pk}`, true), // connect -> refreshLog("inbox/<me>")
    n.net.legacy(`log:inbox/${pk}`, BEFORE_DM_SPLIT), // setIdentity -> loadDmHistory
    n.net.getText(`feed:${pk}`, true), // feedStore.refresh(me)
  ]));
  assert.equal(inbox, null, "no inbox anywhere: null, not an error");
  assert.deepEqual(history, { states: [], complete: true }, "every generation missing: complete, so it is not probed on every boot");
  assert.ok(feed, "the own feed's state comes back");
  assert.equal(JSON.parse(feed!).owner, pk);
  for (const inst of oldInsts) assert.equal(n.asked.get(inst), 1, `old generation ${inst} asked once`);
  assert.equal(n.asked.get(feedInst), 1);
  assert.equal(n.maxSameKey, 1, "never two outstanding GETs of one contract on one socket");
  await settle();
});

test("two DM-history lookups at once + own feed: no duplicate on the wire, the feed is not rejected", async () => {
  const pk = me();
  const feedInst = (await contractKey(`feed:${pk}`)).encode();
  const n = fakeNode((inst) => (inst === feedInst ? { state: feedState(pk) } : "missing"), (inst) => (inst === feedInst ? 60 : 10));
  const [a, b, feed] = await within(Promise.all([
    n.net.legacy(`log:inbox/${pk}`, BEFORE_DM_SPLIT),
    n.net.legacy(`log:inbox/${pk}`, BEFORE_DM_SPLIT),
    n.net.getText(`feed:${pk}`, true),
  ]));
  assert.deepEqual(a, { states: [], complete: true });
  assert.deepEqual(b, { states: [], complete: true });
  assert.equal(JSON.parse(feed!).owner, pk);
  for (const h of BEFORE_DM_SPLIT) assert.equal(n.asked.get(legacyInst(`log:inbox/${pk}`, h)), 1);
  assert.equal(n.maxSameKey, 1);
  await settle();
});

test("a GET rejected by another contract's error is re-sent once and resolves", async () => {
  const pk = me();
  const feedInst = (await contractKey(`feed:${pk}`)).encode();
  const other = (await contractKey("log:somebody_elses_contract")).encode();
  const n = fakeNode((inst) => (inst === feedInst ? { state: feedState(pk) } : "missing"), () => 40);
  const p = n.net.getText(`feed:${pk}`, true);
  await new Promise((r) => st(r, 10));
  n.api.error(`client error: missing contract: ${other}`); // nothing pending for `other`: the stdlib rejects all
  const feed = await within(p);
  assert.equal(JSON.parse(feed!).owner, pk);
  assert.equal(n.asked.get(feedInst), 2, "asked again once");
  await settle();
});

test("rejected by other contracts' errors twice: fails, with an error that is neither 'missing' nor another key's", async () => {
  const pk = me();
  const feedInst = (await contractKey(`feed:${pk}`)).encode();
  const other = (await contractKey("log:somebody_elses_contract")).encode();
  const n = fakeNode((inst) => (inst === feedInst ? { state: feedState(pk) } : "missing"), () => 60);
  const p = n.net.getText(`feed:${pk}`, true);
  await new Promise((r) => st(r, 10));
  n.api.error(`client error: missing contract: ${other}`);
  await new Promise((r) => st(r, 10));
  n.api.error(`client error: missing contract: ${other}`);
  const err = await within(p.then(() => null, (e: Error) => e));
  assert.ok(err instanceof Error, "rejects");
  assert.doesNotMatch(err.message, /not found|missing contract/i);
  assert.ok(!err.message.includes(other));
  assert.equal(n.asked.get(feedInst), 2, "one re-send, not a loop");
  await settle();
});

test("an Error reply for the request's own contract is a real answer: missing -> null, no re-send", async () => {
  const pk = me();
  const feedInst = (await contractKey(`feed:${pk}`)).encode();
  const n = fakeNode(() => "missing", () => 5);
  // the feed is missing and so is every older feed generation: null, the feed asked exactly once
  assert.equal(await within(n.net.getText(`feed:${pk}`, true)), null);
  assert.equal(n.asked.get(feedInst), 1);
  await settle();
});

test("feedStore.refresh: a fetch that throws is asked again on the next sync pass (not throttled away)", async () => {
  const { FeedStore } = await import("../src/feedStore.ts");
  const map = new Map<string, string>();
  let calls = 0;
  let fail = true;
  const owner = me();
  const store = new FeedStore({
    storage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) },
    net: {
      getText: async () => {
        calls++;
        if (fail) throw new Error(`client error: missing contract: ${"A".repeat(44)}`);
        return null;
      },
      push: async () => {},
      liveAge: () => null,
      liveIds: () => [],
    },
    isConnected: () => true,
    me: () => owner,
    onPeerProfile: () => {},
    onChanged: () => {},
    yieldToMain: async () => {},
    now: () => 1_000_000, // same instant: only a restored lastRefresh lets the second pass fetch
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await store.refresh(owner);
    assert.equal(calls, 1);
    fail = false;
    await store.refresh(owner); // next sync pass, not forced
    assert.equal(calls, 2, "fetched again after the failure");
    await store.refresh(owner); // succeeded now: throttled as usual
    assert.equal(calls, 2, "a successful fetch is still throttled");
  } finally {
    console.warn = warn;
  }
});
