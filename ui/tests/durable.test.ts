import test from "node:test";
import assert from "node:assert/strict";
import { createDurable, FAST_SAVE_DELAY_MS, isDurable, type DurableStore } from "../src/durable.ts";
import { isSensitiveStorageKey } from "../src/storageKeys.ts";

function memStore(): DurableStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  const store: DurableStore & { map: Map<string, string> } = {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
      store.onWrite?.(k);
    },
    keys: () => [...map.keys()],
  };
  return store;
}

function memNode() {
  const entries = new Map<string, string>();
  return { entries, get: async (k: string) => entries.get(k) ?? null, put: async (k: string, v: string) => void entries.set(k, v) };
}

test("durable: durable keys survive a refresh, other keys do not, the page wins over the node", async () => {
  const node = memNode();
  const before = memStore();
  const d1 = createDurable(before, node, 5);
  await d1.start("alice");
  before.setItem("radica_secret_sessions", '{"s":1}');
  before.setItem("radica_pinned_chats_alice", '["dm:x"]');
  before.setItem("freenet_chat_room1", "[]"); // not durable
  await d1.flush();
  assert.deepEqual(Object.keys(JSON.parse(node.entries.get("durable:alice")!)).sort(), ["radica_pinned_chats_alice", "radica_secret_sessions"]);

  // browser refresh: the page starts empty, except a key it already holds again
  const after = memStore();
  after.map.set("radica_pinned_chats_alice", '["dm:y"]');
  await createDurable(after, node, 5).start("alice");
  assert.equal(after.getItem("radica_secret_sessions"), '{"s":1}');
  assert.equal(after.getItem("radica_pinned_chats_alice"), '["dm:y"]');
  assert.equal(after.getItem("freenet_chat_room1"), null);
});

test("durable: writes made before sign-in reach the node once sign-in starts it", async () => {
  const node = memNode();
  const store = memStore();
  store.setItem("radica_hidden_users", '["bob"]');
  const d = createDurable(store, node, 5);
  await d.start("alice");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(JSON.parse(node.entries.get("durable:alice")!), { radica_hidden_users: '["bob"]' });
});

test("durable: ready waits for start, so a welcome seen on another visit is back before it is checked", async () => {
  const node = memNode();
  node.entries.set("durable:alice", JSON.stringify({ radica_welcomed_alice: "1" }));
  const store = memStore();
  const d = createDurable(store, node, 5);
  let done = false;
  void d.ready.then(() => (done = true));
  await Promise.resolve();
  assert.equal(done, false);
  await d.start("alice");
  await d.ready;
  assert.equal(store.getItem("radica_welcomed_alice"), "1");
});

test("durable: multi-group pinning persists multiple pinned groups across sign-in and flush", async () => {
  const node = memNode();
  const store1 = memStore();
  const d1 = createDurable(store1, node, 5000); // long debounce
  await d1.start("alice");

  // User pins 2 groups
  const twoGroups = ["priv:group1", "priv:group2"];
  store1.setItem("radica_pinned_chats_alice", JSON.stringify(twoGroups));

  // Immediate flush should write to node without waiting for debounce
  await d1.flush();
  const nodePkg = JSON.parse(node.entries.get("durable:alice")!);
  assert.deepEqual(JSON.parse(nodePkg["radica_pinned_chats_alice"]), twoGroups);

  // Next session: store starts empty
  const store2 = memStore();
  const d2 = createDurable(store2, node, 5000);
  await d2.start("alice");
  await d2.ready;
  assert.deepEqual(JSON.parse(store2.getItem("radica_pinned_chats_alice")!), twoGroups);
});

test("durable: a Curated Board created in one session still shows up in the next (no longer lost on refresh)", async () => {
  assert.ok(isDurable("radica_boards_alice"));
  const node = memNode();
  const store1 = memStore();
  const d1 = createDurable(store1, node, 5);
  await d1.start("alice");
  store1.setItem("radica_boards_alice", JSON.stringify([{ id: "brd_1", title: "Favorites", items: [] }]));
  await d1.flush();

  // browser refresh: a fresh page, same persona
  const store2 = memStore();
  await createDurable(store2, node, 5).start("alice");
  assert.deepEqual(JSON.parse(store2.getItem("radica_boards_alice")!), [{ id: "brd_1", title: "Favorites", items: [] }]);
});

test("durable: profile extras snapshot, secret failed tags, and secret burned ids use durable prefixes", () => {
  assert.ok(isDurable("radica_profile_extras_alice"));
  assert.ok(isDurable("radica_secret_burned_alice"));
  assert.ok(isDurable("radica_secret_failed_alice"));
});

test("durable: the Secret Chat device key is durable, sensitive, in chunk 0 and saved fast, with the sessions it made (TASK-079)", async () => {
  assert.ok(isDurable("radica_secret_device_alice"));
  assert.ok(isSensitiveStorageKey("radica_secret_device_alice"));

  // critical: in chunk 0 even when the package overflows
  const node = memNode();
  const store = memStore();
  const d = createDurable(store, node, 5);
  await d.start("alice");
  store.setItem("radica_fmail_store_alice", JSON.stringify({ sent: "M".repeat(175_000) }));
  store.setItem("radica_article_drafts_alice", JSON.stringify({ draft: "D".repeat(175_000) }));
  store.setItem("radica_secret_device_alice", "e".repeat(64));
  await d.flush();
  const chunk0 = JSON.parse(node.entries.get("durable:alice")!);
  assert.ok(Number(chunk0._more) >= 1, "the package spilled into more chunks");
  assert.equal(chunk0.radica_secret_device_alice, "e".repeat(64));

  // fast save: on the node well before the normal 1500 ms debounce
  const node2 = memNode();
  const store2 = memStore();
  await createDurable(store2, node2, 1500).start("alice");
  store2.setItem("radica_secret_device_alice", "f".repeat(64));
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(JSON.parse(node2.entries.get("durable:alice") || "{}").radica_secret_device_alice, "f".repeat(64));
});

test("durable: splits payloads over 256 KB across chunks with critical keys in chunk 0 and clears tail chunks on shrink", async () => {
  const node = memNode();
  const before = memStore();
  const d1 = createDurable(before, node, 5);
  await d1.start("alice");

  const sessionsVal = JSON.stringify({ "alice|bob": [{ base: "a".repeat(64) }] });
  const mailVal = JSON.stringify({ sent: "M".repeat(175_000) });
  const draftsVal = JSON.stringify({ draft: "D".repeat(175_000) });
  before.setItem("radica_secret_sessions_v2", sessionsVal);
  before.setItem("radica_fmail_store_alice", mailVal);
  before.setItem("radica_article_drafts_alice", draftsVal);
  await d1.flush();

  const chunk0Raw = node.entries.get("durable:alice");
  assert.ok(chunk0Raw, "chunk 0 must be written");
  assert.ok(Buffer.byteLength(chunk0Raw, "utf8") <= 256 * 1024, "chunk 0 must fit <= 256 KB UTF-8 bytes");
  const chunk0 = JSON.parse(chunk0Raw);
  assert.equal(chunk0.radica_secret_sessions_v2, sessionsVal, "critical Secret Chat sessions belong in chunk 0");
  const more = Number(chunk0._more);
  assert.ok(Number.isInteger(more) && more >= 1, "chunk 0 records _more count for overflow chunks");

  const restoredFromChunks: Record<string, string> = { ...chunk0 };
  for (let i = 1; i <= more; i++) {
    const extraRaw = node.entries.get(`durable:alice:${i}`);
    assert.ok(extraRaw, `extra chunk durable:alice:${i} must exist`);
    assert.ok(Buffer.byteLength(extraRaw, "utf8") <= 256 * 1024, `extra chunk ${i} must fit <= 256 KB UTF-8 bytes`);
    Object.assign(restoredFromChunks, JSON.parse(extraRaw));
  }
  assert.equal(restoredFromChunks.radica_fmail_store_alice, mailVal);
  assert.equal(restoredFromChunks.radica_article_drafts_alice, draftsVal);

  // Fresh session restores all keys from multi-chunk backup and never stores _more
  const after = memStore();
  await createDurable(after, node, 5).start("alice");
  assert.equal(after.getItem("_more"), null);
  assert.equal(after.getItem("radica_secret_sessions_v2"), sessionsVal);
  assert.equal(after.getItem("radica_fmail_store_alice"), mailVal);
  assert.equal(after.getItem("radica_article_drafts_alice"), draftsVal);

  // Shrinking back below 256 KB clears stale extra chunks
  before.setItem("radica_fmail_store_alice", "{}");
  before.setItem("radica_article_drafts_alice", "{}");
  await d1.flush();

  const shrunkRaw = node.entries.get("durable:alice")!;
  const shrunk = JSON.parse(shrunkRaw);
  assert.equal(shrunk._more, undefined);
  assert.equal(shrunk.radica_fmail_store_alice, "{}");
  assert.equal(shrunk.radica_article_drafts_alice, "{}");
  for (let i = 1; i <= more; i++) {
    assert.equal(node.entries.get(`durable:alice:${i}`), "", `stale extra chunk ${i} must be cleared`);
  }

  const afterShrink = memStore();
  await createDurable(afterShrink, node, 5).start("alice");
  assert.equal(afterShrink.getItem("radica_fmail_store_alice"), "{}");
  assert.equal(afterShrink.getItem("radica_article_drafts_alice"), "{}");
});

test("durable: fast debounce flushes radica_secret_sessions* and radica_secret_plain_* within ~250 ms even with normal writes", async () => {
  assert.equal(FAST_SAVE_DELAY_MS, 100);

  const node1 = memNode();
  const store1 = memStore();
  const d1 = createDurable(store1, node1, 1500);
  await d1.start("alice");
  store1.setItem("radica_secret_sessions_v2", '{"s":"fast"}');
  store1.setItem("radica_theme", "dark"); // normal durable write immediately after fast write
  await new Promise((r) => setTimeout(r, 250));
  const saved1 = JSON.parse(node1.entries.get("durable:alice") || "{}");
  assert.equal(saved1.radica_secret_sessions_v2, '{"s":"fast"}');
  assert.equal(saved1.radica_theme, "dark");

  const node2 = memNode();
  const store2 = memStore();
  const d2 = createDurable(store2, node2, 1500);
  await d2.start("alice");
  store2.setItem("radica_secret_plain_alice", '{"m1":{"text":"hi"}}');
  store2.setItem("radica_lang", "en");
  await new Promise((r) => setTimeout(r, 250));
  const saved2 = JSON.parse(node2.entries.get("durable:alice") || "{}");
  assert.equal(saved2.radica_secret_plain_alice, '{"m1":{"text":"hi"}}');
  assert.equal(saved2.radica_lang, "en");
});

