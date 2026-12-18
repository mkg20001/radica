// Run with: npm test
// TASK-093 test-9: conversation wake-ups ("Reality check: live DMs", cause 2). A `dm_ref` in my inbox says "this
// conversation's own log changed"; while that log counted as live, the unforced read it triggered was skipped for up to
// 10 minutes. Now a newer `dm_ref` than the one handled forces the `dm/` read (the first inbox fold after sign-in only
// records the stamps), and `keysFresh` forces its refresh of the peer's profile and devices, still at most once per
// KEYS_FRESH_TTL_MS per peer. `dmRefStamps` (logfold.ts) is pure; the rest is the real `FreenetClient` without network
// (loader hooks as in calls.test.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { dmRefStamps, type LogEntry } from "../src/logfold.ts";
import { KEYS_FRESH_TTL_MS } from "../src/chatSend.ts";
import { getSecretRoomId } from "../src/secretChat.ts";
import { safeStorage } from "../src/storage.ts";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@desert-ant-labs/moderator") return { url: "stub:model", shortCircuit: true };
    if (/\.(wasm|css)$|\?url$|\.wasm\?/.test(spec)) return { url: "stub:asset", shortCircuit: true };
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (url === "stub:asset") return { format: "module", source: "export default ''", shortCircuit: true };
    if (url === "stub:model") return { format: "module", source: "export const Moderator = { load: async () => ({ analyze: async () => ({}) }) };", shortCircuit: true };
    return next(url, ctx);
  },
});
delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel; // the client singleton would keep the test process open
const { FreenetClient } = await import("../src/freenet.ts");

const ME = "a".repeat(64);
const PEER = "b".repeat(64);
const STRANGER = "c".repeat(64);
const OTHER = "d".repeat(64);
const room = (x: string, y: string) => (x < y ? `${x}:${y}` : `${y}:${x}`);
const ROOM = room(ME, PEER);
const SECRET = getSecretRoomId(ME, PEER);
let seq = 0;
const ref = (author: string, ts: number, r: string): LogEntry => ({ author, id: `r${++seq}`, ts, sig: `s${seq}`, body: JSON.stringify({ type: "dm_ref", room: r }) });

test("dmRefStamps: the newest dm_ref per room, from me or the room's peer only", () => {
  const stamps = dmRefStamps(
    [
      ref(PEER, 10, ROOM),
      ref(ME, 20, ROOM), // my other device
      ref(PEER, 15, ROOM), // older than the newest: ignored
      ref(STRANGER, 99, ROOM), // anyone may append to my inbox, but cannot wake a conversation that is not theirs
      ref(PEER, 5, SECRET), // Secret Chat rooms too
      ref(STRANGER, 7, room(STRANGER, ME)), // the stranger's own conversation with me does count
      ref(PEER, 50, room(PEER, OTHER)), // a room I am not in
      ref(PEER, 60, "not-a-room"),
      { author: PEER, id: "notif", ts: 70, sig: "x", body: JSON.stringify({ type: "notif", room: ROOM }) },
      { author: PEER, id: "bad-json", ts: 80, sig: "x", body: "{" },
      { author: PEER, id: "no-room", ts: 90, sig: "x", body: JSON.stringify({ type: "dm_ref", room: 5 }) },
      { author: PEER, id: "no-ts", ts: "100" as unknown as number, sig: "x", body: JSON.stringify({ type: "dm_ref", room: ROOM }) },
    ],
    ME
  );
  assert.deepEqual(
    [...stamps].sort(),
    [
      [ROOM, 20],
      [SECRET, 5],
      [room(STRANGER, ME), 7],
    ].sort()
  );
  assert.equal(dmRefStamps([], ME).size, 0);
  assert.equal(dmRefStamps([ref(PEER, 1, ROOM)], OTHER).size, 0, "someone else's inbox view: not their room");
});

// ---- the real client, no network ----
type Call = [string, boolean, boolean];
function client(me = ME) {
  const c = new FreenetClient() as any;
  c.me = me;
  c.logs.scheduleRetry = () => 0;
  c.applyDm = () => {};
  c.deliverCallSignals = () => {};
  const reads: Call[] = [];
  c.refreshLog = async (name: string, force = false, urgent = false) => void reads.push([name, force, urgent]);
  return { c, reads };
}
const putInbox = (me: string, entries: LogEntry[]) =>
  safeStorage.setItem(`freenet_log_inbox/${me}`, JSON.stringify(Object.fromEntries(entries.map((e) => [`${e.author}:${e.id}`, e]))));
const dmReads = (reads: Call[]) => reads.filter(([n]) => n.startsWith("dm/"));

test("applyLog: the first inbox fold only records dm_ref stamps; a newer one forces that conversation's read", () => {
  const { c, reads } = client();
  const roomOther = room(ME, OTHER);
  const inbox = [ref(PEER, 100, ROOM), ref(OTHER, 100, roomOther)];
  putInbox(ME, inbox);
  c.applyLog(`inbox/${ME}`);
  assert.deepEqual(dmReads(reads).sort(), [[`dm/${ROOM}`, false, false], [`dm/${roomOther}`, false, false]].sort(), "a start reads every log anyway: no forcing");

  reads.length = 0;
  c.applyLog(`inbox/${ME}`); // the same inbox again (a duplicate notification, a poll)
  assert.ok(dmReads(reads).every(([, f, u]) => !f && !u), "nothing newer: unforced");

  reads.length = 0;
  inbox.push(ref(PEER, 200, ROOM)); // Bob wrote in our conversation
  putInbox(ME, inbox);
  c.applyLog(`inbox/${ME}`);
  assert.deepEqual(dmReads(reads).find(([n]) => n === `dm/${ROOM}`), [`dm/${ROOM}`, true, true], "newer dm_ref: forced and urgent");
  assert.deepEqual(dmReads(reads).find(([n]) => n === `dm/${roomOther}`), [`dm/${roomOther}`, false, false], "the other conversation is not forced");

  reads.length = 0;
  c.applyLog(`inbox/${ME}`);
  assert.ok(dmReads(reads).every(([, f]) => !f), "handled once: the same stamp does not force again");

  reads.length = 0;
  inbox.push(ref(STRANGER, 300, ROOM)); // a stranger cannot wake my conversation with Bob
  putInbox(ME, inbox);
  c.applyLog(`inbox/${ME}`);
  assert.ok(dmReads(reads).every(([, f]) => !f), "a stranger's dm_ref forces nothing");

  reads.length = 0;
  inbox.push(ref(ME, 400, ROOM)); // my other device wrote
  putInbox(ME, inbox);
  c.applyLog(`inbox/${ME}`);
  assert.deepEqual(dmReads(reads).find(([n]) => n === `dm/${ROOM}`), [`dm/${ROOM}`, true, true], "my other device's dm_ref forces too");
});

test("applyLog: a new persona on the same client seeds its stamps again without forcing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] }); // setIdentity starts background work (delegate retries)
  const { c, reads } = client();
  c.loadDmHistory = async () => {};
  putInbox(ME, [ref(PEER, 100, ROOM)]);
  c.applyLog(`inbox/${ME}`);
  // sign in as someone else: their first fold only records
  const sk = new Uint8Array(32).fill(7);
  c.setIdentity({ pubkey: OTHER, secretKey: sk, encPub: OTHER, sign: async () => "" });
  reads.length = 0;
  const r = room(OTHER, PEER);
  putInbox(OTHER, [ref(PEER, 500, r)]);
  c.applyLog(`inbox/${OTHER}`);
  assert.deepEqual(dmReads(reads), [[`dm/${r}`, false, false]]);
  reads.length = 0;
  putInbox(OTHER, [ref(PEER, 500, r), ref(PEER, 600, r)]);
  c.applyLog(`inbox/${OTHER}`);
  assert.deepEqual(dmReads(reads), [[`dm/${r}`, true, true]]);
});

test("keysFresh: forces the peer's profile and devices refresh, at most once per KEYS_FRESH_TTL_MS per peer", async (t) => {
  const { c, reads } = client();
  const refreshed: Call[] = [];
  c.refresh = async (owner: string, force = false, urgent = false) => void refreshed.push([owner, force, urgent]);
  const profiles = new Set([PEER, OTHER]);
  c.getFeed = async (pk: string) => (profiles.has(pk) ? { profile: { name: pk } } : {});
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const devReads = () => reads.filter(([n]) => n.startsWith("devices/"));

  await c.keysFresh(PEER);
  assert.deepEqual(refreshed, [[PEER, true, true]], "forced: a subscribed feed would otherwise be skipped for minutes");
  assert.deepEqual(devReads(), [[`devices/${PEER}`, true, false]]);

  refreshed.length = reads.length = 0;
  now += KEYS_FRESH_TTL_MS - 1;
  await c.keysFresh(PEER);
  assert.deepEqual(refreshed, [], "within the TTL: no refresh at all");
  assert.deepEqual(devReads(), []);

  await c.keysFresh(OTHER); // another peer has its own window
  assert.deepEqual(refreshed, [[OTHER, true, true]]);
  assert.deepEqual(devReads(), [[`devices/${OTHER}`, true, false]]);

  refreshed.length = reads.length = 0;
  now += 1; // TTL reached for PEER (checked at 1_000_000)
  await c.keysFresh(PEER);
  assert.deepEqual(refreshed, [[PEER, true, true]], "forced again once the TTL is over");
  assert.deepEqual(devReads(), [[`devices/${PEER}`, true, false]]);

  // a first contact (no profile on this device) always waits for the network, but inside the TTL it is not forced
  refreshed.length = reads.length = 0;
  profiles.delete(PEER);
  now += 10;
  await c.keysFresh(PEER);
  assert.deepEqual(refreshed, [[PEER, false, true]]);
  assert.deepEqual(devReads(), [[`devices/${PEER}`, false, false]]);
});

test("applyLog: a forced dm_ref whose dm/ read ends empty and unlive rolls back dmRefHandled (TASK-130)", async () => {
  const { c, reads } = client();
  const dmKey = `freenet_log_dm/${ROOM}`;
  safeStorage.removeItem?.(dmKey);
  safeStorage.setItem(dmKey, "{}");

  const inbox = [ref(PEER, 100, ROOM)];
  putInbox(ME, inbox);
  c.applyLog(`inbox/${ME}`);

  reads.length = 0;
  inbox.push(ref(PEER, 200, ROOM));
  putInbox(ME, inbox);
  c.applyLog(`inbox/${ME}`);
  assert.deepEqual(dmReads(reads), [[`dm/${ROOM}`, true, true]], "forced read on newer dm_ref");

  await Promise.resolve();
  reads.length = 0;
  c.applyLog(`inbox/${ME}`);
  assert.deepEqual(dmReads(reads), [[`dm/${ROOM}`, true, true]], "rolled back when dm/ stayed unlive and empty, so forced again");

  safeStorage.setItem(dmKey, JSON.stringify({ [`${PEER}:m1`]: { author: PEER, id: "m1", ts: 201, sig: "s", body: "{}" } }));
  await Promise.resolve();
  reads.length = 0;
  c.applyLog(`inbox/${ME}`);
  assert.deepEqual(dmReads(reads), [[`dm/${ROOM}`, false, false]], "once dm/ has entries, dmRefHandled stays at 200");
});
