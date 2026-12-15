import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NATIVE_BLOB_BUDGET,
  NATIVE_STORAGE_WAIT_MS,
  SafeStorage,
  safeStorage,
  waitForNativeStorage,
} from "../src/storage.ts";

test("safeStorage: stores and retrieves items without throwing", () => {
  safeStorage.setItem("test_key", "test_val");
  assert.equal(safeStorage.getItem("test_key"), "test_val");

  safeStorage.removeItem("test_key");
  assert.equal(safeStorage.getItem("test_key"), null);
});

test("safeStorage: works when localStorage throws SecurityError", () => {
  const origLocalStorage = (globalThis as any).localStorage;
  try {
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new DOMException(
          "Failed to read the 'localStorage' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag.",
          "SecurityError"
        );
      },
      configurable: true,
    });

    safeStorage.setItem("sandboxed_key", "secret123");
    assert.equal(safeStorage.getItem("sandboxed_key"), "secret123");
    safeStorage.removeItem("sandboxed_key");
    assert.equal(safeStorage.getItem("sandboxed_key"), null);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  }
});

test("safeStorage: preserves newest Moment media_uri in feed under budget and across hash reload", () => {
  const owner = "test_persona_pubkey_123456789";
  const profileKey = `radica_profile_${owner}`;
  const feedKey = `freenet_feed_${owner}`;

  safeStorage.setItem(
    profileKey,
    JSON.stringify({ display_name: "Tester", bio: "Bio", avatar_url: "data:image/svg+xml;base64,mock" })
  );

  const sampleMomentMedia = "data:image/webp;base64," + "A".repeat(1800);
  const feed = {
    owner,
    posts: {
      post_1: {
        id: "post_1",
        author: owner,
        category: "moment",
        caption: "Helicopter in the sky",
        media_uri: sampleMomentMedia,
        timestamp: Date.now(),
        sig: "sig_abc",
        likes: [],
        comments: {},
      },
      post_0: {
        id: "post_0",
        author: owner,
        category: "thought",
        caption: "Earlier thought",
        timestamp: Date.now() - 10000,
        sig: "sig_def",
        likes: [],
        comments: {},
      },
    },
    following: [],
    profile: { display_name: "Tester" },
  };

  safeStorage.setItem(feedKey, JSON.stringify(feed));

  // Compute the budgeted URL hash state
  const { authObj, hash } = safeStorage.computeBudgetedState();
  assert.ok(hash.length <= 7500, `Hash length ${hash.length} must be <= 7500`);
  assert.ok(authObj[feedKey], "Feed must be present in budgeted state");

  // Simulate F5 browser reload: clear memory and rehydrate strictly from hash
  safeStorage.clear();
  assert.equal(safeStorage.getItem(feedKey), null, "State must be empty after clear");

  safeStorage.hydrateFromHashString(hash);
  const reloaded = JSON.parse(safeStorage.getItem(feedKey) || "{}");
  assert.ok(reloaded.posts, "feed should contain posts after reload");
  assert.equal(reloaded.posts["post_1"]?.media_uri, sampleMomentMedia, "Newest Moment media_uri must survive reload");
  assert.equal(reloaded.posts["post_0"]?.caption, "Earlier thought", "Thought must survive reload");

  safeStorage.clear();
});

test("safeStorage: strips older moment media first when budget is tight, preserving newest moment media across reload", () => {
  const owner = "test_persona_pubkey_multi";
  const profileKey = `radica_profile_${owner}`;
  const feedKey = `freenet_feed_${owner}`;

  safeStorage.setItem(
    profileKey,
    JSON.stringify({ display_name: "MultiTester", bio: "Bio", avatar_url: "data:image/svg+xml;base64,mock" })
  );

  // Two moment images that together exceed 7500 char budget
  const momentMediaNew = "data:image/webp;base64," + "B".repeat(2400);
  const momentMediaOld = "data:image/webp;base64," + "C".repeat(3200);

  const feed = {
    owner,
    posts: {
      post_new: {
        id: "post_new",
        author: owner,
        category: "moment",
        caption: "Sunset today",
        media_uri: momentMediaNew,
        timestamp: 2000,
        sig: "sig_new",
        likes: [],
        comments: {},
      },
      post_old: {
        id: "post_old",
        author: owner,
        category: "moment",
        caption: "Helicopter yesterday",
        media_uri: momentMediaOld,
        timestamp: 1000,
        sig: "sig_old",
        likes: [],
        comments: {},
      },
    },
    following: [],
    profile: { display_name: "MultiTester" },
  };

  safeStorage.setItem(feedKey, JSON.stringify(feed));

  const { hash } = safeStorage.computeBudgetedState();
  assert.ok(hash.length <= 7500, `Hash length ${hash.length} must be <= 7500`);

  // Simulate F5 browser reload from hash
  safeStorage.clear();
  safeStorage.hydrateFromHashString(hash);

  const reloaded = JSON.parse(safeStorage.getItem(feedKey) || "{}");
  assert.ok(reloaded.posts, "feed should contain posts after reload");
  // Newest post keeps its media
  assert.equal(reloaded.posts["post_new"]?.media_uri, momentMediaNew, "Newest moment media must be kept across reload");
  // Older post is preserved (caption, comments, etc.) but its media is stripped to fit budget
  assert.equal(reloaded.posts["post_old"]?.caption, "Helicopter yesterday", "Older post caption must be kept across reload");
  assert.equal(reloaded.posts["post_old"]?.media_uri, undefined, "Older moment media should be stripped when exceeding budget");

  safeStorage.clear();
});

test("safeStorage: a big room list keeps newest rooms in budget and never exports secret keys to #auth_state", () => {
  safeStorage.setItem("radica_ed25519_seed", "ab".repeat(32));
  safeStorage.setItem("radica_read_keys", JSON.stringify(["ef".repeat(32)]));
  safeStorage.setItem("radica_session", JSON.stringify({ persona: "cd".repeat(32), type: "local" }));
  safeStorage.setItem("freenet_private_rooms", JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ id: `privroom_${i}`, created_at: i, keys: "k".repeat(1200) }))));
  const { authObj, hash } = safeStorage.computeBudgetedState();
  assert.ok(hash.length <= 7500, `hash is ${hash.length} chars`);
  assert.equal(authObj["radica_ed25519_seed"], undefined);
  assert.equal(authObj["radica_read_keys"], undefined);
  assert.equal(authObj["radica_session"], undefined);
  const kept = JSON.parse(authObj["freenet_private_rooms"] ?? "[]");
  assert.equal(kept[0]?.id, "privroom_19"); // newest first
  assert.ok(kept.length > 0 && kept.length < 20); // the newest rooms that fit; the rest is left to the node and the network
  safeStorage.removeItem("freenet_private_rooms");
  safeStorage.removeItem("radica_session");
  safeStorage.removeItem("radica_read_keys");
  safeStorage.removeItem("radica_ed25519_seed");
});

test("safeStorage: syncs the whole store to window.__radicaNative, unbudgeted", () => {
  const origLocalStorage = (globalThis as any).localStorage;
  const origBridge = (globalThis as any).__radicaNative;
  let blob: string | null = null;
  try {
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new DOMException("sandboxed", "SecurityError");
      },
      configurable: true,
    });
    (globalThis as any).__radicaNative = {
      getAll: () => blob,
      setAll: (json: string) => {
        blob = json;
      },
    };

    const bigFeed = JSON.stringify({ posts: { a: "x".repeat(20000) } }); // far past the hash's 7500-char budget
    safeStorage.setItem("freenet_feed_native_test", bigFeed);
    safeStorage.syncNativeBridge();

    assert.ok(blob, "setAll must have been called");
    const synced = JSON.parse(blob!);
    assert.equal(synced["freenet_feed_native_test"], bigFeed, "the bridge gets the full value, not a trimmed one");

    // a log/room cache is still left out, same as the window.name sync
    safeStorage.setItem("freenet_log_test", "noise");
    safeStorage.syncNativeBridge();
    assert.ok(!("freenet_log_test" in JSON.parse(blob!)));

    // over the apps' size limit: feed caches go (biggest first) so pins and settings still get saved
    const huge = "y".repeat(NATIVE_BLOB_BUDGET);
    safeStorage.setItem("freenet_feed_native_huge", huge);
    safeStorage.setItem("radica_pinned_chats_native_test", JSON.stringify(["dm:abc"]));
    safeStorage.syncNativeBridge();
    const fitted = JSON.parse(blob!);
    assert.ok(blob!.length <= NATIVE_BLOB_BUDGET);
    assert.ok(!("freenet_feed_native_huge" in fitted), "the biggest feed cache is dropped");
    assert.equal(fitted["radica_pinned_chats_native_test"], JSON.stringify(["dm:abc"]));
    assert.equal(fitted["freenet_feed_native_test"], bigFeed, "smaller caches stay when it already fits");
    safeStorage.removeItem("freenet_feed_native_huge");
    safeStorage.removeItem("radica_pinned_chats_native_test");

    safeStorage.removeItem("freenet_feed_native_test");
    safeStorage.removeItem("freenet_log_test");
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
    (globalThis as any).__radicaNative = origBridge;
  }
});

test("safeStorage: preserves pinned and verified chats across sandbox hash reload, while excluding secrets", () => {
  const me = "11".repeat(32);
  const pinnedKey = `radica_pinned_chats_${me}`;
  const verifiedKey = `radica_verified_chats_${me}`;
  safeStorage.setItem("radica_ed25519_seed", "ab".repeat(32));
  safeStorage.setItem(pinnedKey, JSON.stringify(["priv:channel1", "dm:peer2"]));
  safeStorage.setItem(verifiedKey, JSON.stringify(["priv:channel1"]));
  safeStorage.setItem("river_key_room123", "secretkey123");
  safeStorage.setItem("river_join_room123", JSON.stringify({ member: "mem1", secret: "sec1" }));

  const { authObj, hash } = safeStorage.computeBudgetedState();
  assert.ok(hash.length > 0);
  assert.equal(authObj["radica_ed25519_seed"], undefined);
  assert.equal(authObj["river_key_room123"], undefined);
  assert.equal(authObj["river_join_room123"], undefined);

  // Even a forged #auth_state= payload with secrets or sensitive config must be rejected by hydrateFromHashString
  const forgedPayload = Buffer.from(
    JSON.stringify({
      radica_ed25519_seed: "ff".repeat(32),
      radica_session: '{"persona":"bad"}',
      radica_viso_url: "https://evil.example/",
      radica_trusted_blocklists: '["attacker"]',
      river_key_room123: "stolen",
      [pinnedKey]: JSON.stringify(["priv:injected"]),
    }),
    "utf8",
  ).toString("base64");

  safeStorage.clear();
  assert.equal(safeStorage.getItem(pinnedKey), null);
  assert.equal(safeStorage.getItem(verifiedKey), null);

  safeStorage.hydrateFromHashString(hash);
  assert.deepEqual(JSON.parse(safeStorage.getItem(pinnedKey) || "[]"), ["priv:channel1", "dm:peer2"]);
  assert.deepEqual(JSON.parse(safeStorage.getItem(verifiedKey) || "[]"), ["priv:channel1"]);
  // Secrets never round-trip through hash
  assert.equal(safeStorage.getItem("river_key_room123"), null);
  assert.equal(safeStorage.getItem("river_join_room123"), null);

  // Attempt forged #auth_state= injection on top: secrets/security keys dropped, existing keys never overwritten
  safeStorage.hydrateFromHashString(`#auth_state=${forgedPayload}`);
  assert.equal(safeStorage.getItem("radica_ed25519_seed"), null);
  assert.equal(safeStorage.getItem("radica_session"), null);
  assert.equal(safeStorage.getItem("radica_viso_url"), null);
  assert.equal(safeStorage.getItem("radica_trusted_blocklists"), null);
  assert.equal(safeStorage.getItem("river_key_room123"), null);
  assert.deepEqual(JSON.parse(safeStorage.getItem(pinnedKey) || "[]"), ["priv:channel1", "dm:peer2"]);

  safeStorage.clear();
});

test("safeStorage: ignores #auth_state completely when real localStorage is available", () => {
  const origLocalStorage = (globalThis as any).localStorage;
  const origWindow = (globalThis as any).window;
  const store = new Map<string, string>();
  const mockLs = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  try {
    (globalThis as any).localStorage = mockLs;
    (globalThis as any).window = { ...(origWindow || {}), localStorage: mockLs };
    (safeStorage as any).localStorageAvailable = null;
    safeStorage.clear();
    const payload = Buffer.from(JSON.stringify({ radica_profile_test: "injected" }), "utf8").toString("base64");
    safeStorage.hydrateFromHashString(`#auth_state=${payload}`);
    assert.equal(safeStorage.getItem("radica_profile_test"), null);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
    (safeStorage as any).localStorageAvailable = null;
    safeStorage.clear();
  }
});

test("safeStorage: excludes radica_profile_extras_ from #auth_state= and rejects forged hash injection in sandbox", () => {
  const origLocalStorage = (globalThis as any).localStorage;
  const me = "22".repeat(32);
  const extrasKey = `radica_profile_extras_${me}`;
  const forged = JSON.stringify({ wallets: { author: me, id: "x", ts: 9999999999999, body: '{"btc":"1Attacker"}', sig: "aa".repeat(64) } });
  try {
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new DOMException("sandboxed", "SecurityError");
      },
      configurable: true,
    });
    (safeStorage as any).localStorageAvailable = null;
    safeStorage.clear();
    safeStorage.setItem(extrasKey, forged);
    const { authObj } = safeStorage.computeBudgetedState();
    assert.equal(authObj[extrasKey], undefined, "radica_profile_extras_ must never be serialized to #auth_state=");

    safeStorage.clear();
    const payload = Buffer.from(JSON.stringify({ [extrasKey]: forged, [`radica_profile_${me}`]: '{"display_name":"Ok"}' }), "utf8").toString("base64");
    safeStorage.hydrateFromHashString(`#auth_state=${payload}`);
    assert.equal(safeStorage.getItem(extrasKey), null, "radica_profile_extras_ must be rejected from #auth_state= in sandbox");
    assert.equal(safeStorage.getItem(`radica_profile_${me}`), '{"display_name":"Ok"}');
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
    (safeStorage as any).localStorageAvailable = null;
    safeStorage.clear();
  }
});

test("safeStorage.flush: skips bridge.setAll when clean, flushes once per mutation, and ignores identical values", () => {
  const origBridge = (globalThis as any).__radicaNative;
  let blob: string | null = null;
  let setAllCalls = 0;
  try {
    safeStorage.clear();
    safeStorage.flush();

    (globalThis as any).__radicaNative = {
      getAll: () => blob,
      setAll: (json: string) => {
        setAllCalls++;
        blob = json;
      },
    };

    // Nothing changed since flush -> skipped
    safeStorage.flush();
    assert.equal(setAllCalls, 0);

    // Mutation marks dirty and flushes once
    safeStorage.setItem("dirty_test_key", "v1");
    safeStorage.flush();
    assert.equal(setAllCalls, 1);
    assert.equal(JSON.parse(blob!)["dirty_test_key"], "v1");

    // Second flush with no new changes -> skipped
    safeStorage.flush();
    assert.equal(setAllCalls, 1);

    // Setting an identical value does not mark dirty
    safeStorage.setItem("dirty_test_key", "v1");
    safeStorage.flush();
    assert.equal(setAllCalls, 1);

    // Removing an existing key marks dirty and flushes once
    safeStorage.removeItem("dirty_test_key");
    safeStorage.flush();
    assert.equal(setAllCalls, 2);
    assert.equal("dirty_test_key" in JSON.parse(blob!), false);

    // Subsequent flush -> skipped again
    safeStorage.flush();
    assert.equal(setAllCalls, 2);
  } finally {
    safeStorage.clear();
    safeStorage.flush();
    (globalThis as any).__radicaNative = origBridge;
  }
});

test("safeStorage.syncNativeBridge: prunes largest freenet_feed_* entries under NATIVE_BLOB_BUDGET while keeping non-feed keys", () => {
  const origBridge = (globalThis as any).__radicaNative;
  let blob: string | null = null;
  try {
    safeStorage.clear();
    safeStorage.flush();
    (globalThis as any).__radicaNative = {
      getAll: () => blob,
      setAll: (json: string) => {
        blob = json;
      },
    };

    const pinnedVal = JSON.stringify(["dm:peer1", "priv:room1"]);
    const settingsVal = JSON.stringify({ theme: "dark", maskBadWords: true });
    safeStorage.setItem("radica_pinned_chats_prune_test", pinnedVal);
    safeStorage.setItem("radica_settings_prune_test", settingsVal);
    safeStorage.setItem("freenet_feed_small", "s".repeat(1024));
    safeStorage.setItem("freenet_feed_medium", "m".repeat(3_500_000));
    safeStorage.setItem("freenet_feed_largest", "L".repeat(4_000_000));

    safeStorage.syncNativeBridge();
    assert.ok(blob !== null, "setAll should be called");
    assert.ok(blob!.length <= NATIVE_BLOB_BUDGET, `blob length ${blob!.length} must be <= ${NATIVE_BLOB_BUDGET}`);

    const parsed = JSON.parse(blob!);
    assert.equal("freenet_feed_largest" in parsed, false, "largest feed cache should be pruned");
    assert.equal("freenet_feed_medium" in parsed, true, "medium feed cache should remain when it fits budget");
    assert.equal("freenet_feed_small" in parsed, true, "small feed cache should remain");
    assert.equal(parsed["radica_pinned_chats_prune_test"], pinnedVal);
    assert.equal(parsed["radica_settings_prune_test"], settingsVal);

    // Adding another huge feed drops both huge feeds while still preserving small feed & non-feed keys
    safeStorage.setItem("freenet_feed_huge_2", "H".repeat(3_600_000));
    safeStorage.syncNativeBridge();
    assert.ok(blob!.length <= NATIVE_BLOB_BUDGET);
    const parsed2 = JSON.parse(blob!);
    assert.equal("freenet_feed_largest" in parsed2, false);
    assert.equal("freenet_feed_huge_2" in parsed2, false);
    assert.equal("freenet_feed_medium" in parsed2, true);
    assert.equal("freenet_feed_small" in parsed2, true);
    assert.equal(parsed2["radica_pinned_chats_prune_test"], pinnedVal);
    assert.equal(parsed2["radica_settings_prune_test"], settingsVal);
  } finally {
    safeStorage.clear();
    safeStorage.flush();
    (globalThis as any).__radicaNative = origBridge;
  }
});

test("safeStorage: storage events synchronize mem, ignore forbidden proto keys, and clear on null", () => {
  const origAddEventListener = globalThis.addEventListener;
  const listeners = new Map<string, Array<(e: any) => void>>();
  let s: SafeStorage | undefined;
  try {
    (globalThis as any).addEventListener = (type: string, cb: (e: any) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(cb);
      listeners.set(type, arr);
    };
    s = new SafeStorage();
    const storageListeners = listeners.get("storage") ?? [];
    assert.equal(storageListeners.length, 1);
    const emit = (e: { key: string | null; newValue: string | null }) => {
      for (const cb of storageListeners) cb(e);
    };

    s.setItem("other_tab_key", "v1");
    s.setItem("keep_key", "v2");

    emit({ key: "other_tab_key", newValue: "v1_from_tab2" });
    assert.equal(s.getItem("other_tab_key"), "v1_from_tab2");

    emit({ key: "other_tab_key", newValue: null });
    assert.equal(s.getItem("other_tab_key"), null);

    for (const bad of ["__proto__", "constructor", "prototype"]) {
      emit({ key: bad, newValue: "polluted" });
      assert.equal((s as any).mem.has(bad), false, `must ignore forbidden key ${bad}`);
    }

    emit({ key: null, newValue: null });
    assert.equal(s.getItem("keep_key"), null);
  } finally {
    s?.clear();
    s?.flush();
    if (origAddEventListener === undefined) delete (globalThis as any).addEventListener;
    else globalThis.addEventListener = origAddEventListener;
  }
});

test("safeStorage: getItem('radica_secret_*') reads external window.localStorage mutations directly", () => {
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const origWindow = (globalThis as any).window;
  const backing = new Map<string, string>();
  const mockLs = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => void backing.set(k, v),
    removeItem: (k: string) => void backing.delete(k),
    clear: () => void backing.clear(),
    key: (i: number) => [...backing.keys()][i] ?? null,
    get length() {
      return backing.size;
    },
  };
  try {
    Object.defineProperty(globalThis, "localStorage", { value: mockLs, configurable: true, writable: true });
    (globalThis as any).window = { ...(origWindow || {}), localStorage: mockLs };
    (safeStorage as any).localStorageAvailable = null;
    safeStorage.clear();

    safeStorage.setItem("radica_secret_sessions_v2", '{"step":1}');
    safeStorage.setItem("radica_theme", "light");

    // Another tab updates localStorage outside this page's mem cache
    backing.set("radica_secret_sessions_v2", '{"step":2}');
    backing.set("radica_theme", "dark");

    assert.equal(safeStorage.getItem("radica_secret_sessions_v2"), '{"step":2}');
    assert.equal(safeStorage.getItem("radica_theme"), "light", "non-secret keys keep mem cache until storage event");

    // External deletion in another tab is observed immediately too
    backing.delete("radica_secret_sessions_v2");
    assert.equal(safeStorage.getItem("radica_secret_sessions_v2"), null);
    assert.equal((safeStorage as any).mem.has("radica_secret_sessions_v2"), false);
  } finally {
    safeStorage.clear();
    safeStorage.flush();
    if (origLocalStorageDesc) Object.defineProperty(globalThis, "localStorage", origLocalStorageDesc);
    else delete (globalThis as any).localStorage;
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
    (safeStorage as any).localStorageAvailable = null;
  }
});

// ---- TASK-114: waitForNativeStorage, a new desktop document waits for the host's current storage file ----

/** Collects warn calls; silences and records console.debug (the round-trip line) for the duration of `fn`. */
async function withConsole<T>(fn: (warns: unknown[][], debugs: unknown[][]) => Promise<T>): Promise<T> {
  const warns: unknown[][] = [];
  const debugs: unknown[][] = [];
  const origDebug = console.debug;
  console.debug = (...a: unknown[]) => void debugs.push(a);
  try {
    return await fn(warns, debugs);
  } finally {
    console.debug = origDebug;
  }
}

/** Tracks setTimeout handles made while `fn` runs, to prove none is left pending. */
async function trackTimers<T>(fn: () => Promise<T>): Promise<{ value: T; pending: number }> {
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const live = new Set<unknown>();
  (globalThis as any).setTimeout = (cb: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    const h = origSet(
      (...a: unknown[]) => {
        live.delete(h);
        cb(...a);
      },
      ms,
      ...rest,
    );
    live.add(h);
    return h;
  };
  (globalThis as any).clearTimeout = (h: any) => {
    live.delete(h);
    origClear(h);
  };
  try {
    const value = await fn();
    return { value, pending: live.size };
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
}

test("waitForNativeStorage: no bridge or no loadAll -> \"none\" at once, no warn, no timer", async () => {
  assert.equal(NATIVE_STORAGE_WAIT_MS, 1500);
  await withConsole(async (warns, debugs) => {
    const warn = (...a: unknown[]) => void warns.push(a);
    for (const bridge of [undefined, null, {}, { getAll: () => "{}", setAll: () => {} }, { loadAll: "nope" } as any]) {
      const t0 = Date.now();
      const { value, pending } = await trackTimers(() => waitForNativeStorage(bridge, 10_000, warn));
      assert.equal(value, "none");
      assert.equal(pending, 0);
      assert.ok(Date.now() - t0 < 1000, "no delay without loadAll");
    }
    assert.equal(warns.length, 0);
    assert.equal(debugs.length, 0);
  });
});

test("waitForNativeStorage: loadAll true -> \"fresh\", timer cleared, round trip logged without the store", async () => {
  await withConsole(async (warns, debugs) => {
    let calls = 0;
    const secret = "do-not-log-this-session-blob";
    const bridge = {
      getAll: () => JSON.stringify({ radica_session: secret }),
      loadAll: function (this: unknown) {
        calls++;
        assert.equal(this, bridge, "called as a bridge method");
        return Promise.resolve(true);
      },
    };
    const { value, pending } = await trackTimers(() =>
      waitForNativeStorage(bridge, 60_000, (...a) => void warns.push(a)),
    );
    assert.equal(value, "fresh");
    assert.equal(calls, 1);
    assert.equal(pending, 0, "the fallback timer is cleared on the fast path");
    assert.equal(warns.length, 0);
    assert.equal(debugs.length, 1);
    assert.match(String(debugs[0][0]), /^\[storage\] host answered in \d+ ms$/);
    assert.ok(!JSON.stringify(debugs).includes(secret), "the store is never logged");
  });
});

test("waitForNativeStorage: loadAll false -> \"launch\" with one warn", async () => {
  await withConsole(async (warns, debugs) => {
    const { value, pending } = await trackTimers(() =>
      waitForNativeStorage({ loadAll: async () => false }, 60_000, (...a) => void warns.push(a)),
    );
    assert.equal(value, "launch");
    assert.equal(pending, 0);
    assert.equal(warns.length, 1);
    assert.match(String(warns[0][0]), /declined.*launch copy/);
    assert.equal(debugs.length, 0);
  });
});

test("waitForNativeStorage: loadAll rejects or throws -> \"launch\" with one warn each", async () => {
  await withConsole(async (warns) => {
    const warn = (...a: unknown[]) => void warns.push(a);
    const rejecting = { loadAll: () => Promise.reject(new Error("ipc gone")) };
    const throwing = {
      loadAll: (): Promise<boolean> => {
        throw new Error("no ipc");
      },
    };
    for (const bridge of [rejecting, throwing]) {
      const { value, pending } = await trackTimers(() => waitForNativeStorage(bridge, 60_000, warn));
      assert.equal(value, "launch");
      assert.equal(pending, 0);
    }
    assert.equal(warns.length, 2);
    for (const w of warns) assert.match(String(w[0]), /request failed.*launch copy/);
    assert.ok(!warns.some((w) => String(w).includes("ipc gone")), "the error text is not needed in the warn");
  });
});

test("waitForNativeStorage: a host that never answers -> \"launch\" after ms; a late true changes nothing", async () => {
  await withConsole(async (warns, debugs) => {
    let answer!: (v: boolean) => void;
    const bridge = { loadAll: () => new Promise<boolean>((r) => (answer = r)) };
    const t0 = Date.now();
    const result = await waitForNativeStorage(bridge, 40, (...a) => void warns.push(a));
    const took = Date.now() - t0;
    assert.equal(result, "launch");
    assert.ok(took >= 35, `waited ${took} ms`);
    assert.ok(took < 1000, `waited ${took} ms`);
    assert.equal(warns.length, 1);
    assert.match(String(warns[0][0]), /within 40 ms.*launch copy/);

    answer(true); // the host answers late
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(warns.length, 1, "no second warn");
    assert.equal(debugs.length, 0, "a late answer is not reported as fresh");
  });
});

test("waitForNativeStorage: after the wait a new SafeStorage hydrates the fresh blob, not the launch copy", async () => {
  const origBridge = (globalThis as any).__radicaNative;
  const launch = JSON.stringify({
    radica_session: JSON.stringify({ persona: "ab".repeat(32), type: "viso" }),
    radica_sound_enabled: "true",
    radica_launch_only: "1",
  });
  const fresh = JSON.stringify({ radica_sound_enabled: "false", radica_fresh_only: "2" });
  let loaded = false;
  const bridge = {
    getAll: () => (loaded ? fresh : launch),
    setAll: () => {},
    loadAll: () => new Promise<boolean>((r) => setTimeout(() => ((loaded = true), r(true)), 5)),
  };
  try {
    (globalThis as any).__radicaNative = bridge;
    await withConsole(async () => {
      assert.equal(await waitForNativeStorage(bridge, 5_000, () => assert.fail("no warn expected")), "fresh");
    });
    const s = new SafeStorage();
    assert.equal(s.getItem("radica_session"), null, "the signed-out session does not come back");
    assert.equal(s.getItem("radica_launch_only"), null);
    assert.equal(s.getItem("radica_sound_enabled"), "false", "a setting changed after launch survives");
    assert.equal(s.getItem("radica_fresh_only"), "2");
  } finally {
    (globalThis as any).__radicaNative = origBridge;
  }
});

test("waitForNativeStorage: without the wait the constructor would read the launch copy (the TASK-114 bug)", () => {
  const origBridge = (globalThis as any).__radicaNative;
  try {
    (globalThis as any).__radicaNative = {
      getAll: () => JSON.stringify({ radica_session: "launch-session" }),
      setAll: () => {},
      loadAll: () => new Promise<boolean>(() => {}),
    };
    assert.equal(new SafeStorage().getItem("radica_session"), "launch-session");
  } finally {
    (globalThis as any).__radicaNative = origBridge;
  }
});

test("storage.ts module: with a desktop bridge, importing it waits for loadAll before safeStorage hydrates", async () => {
  const origBridge = (globalThis as any).__radicaNative;
  let loaded = false;
  let requests = 0;
  try {
    (globalThis as any).__radicaNative = {
      getAll: () =>
        loaded ? JSON.stringify({ radica_theme: "dark" }) : JSON.stringify({ radica_session: "launch", radica_theme: "light" }),
      setAll: () => {},
      loadAll: () => {
        requests++;
        return new Promise<boolean>((r) => setTimeout(() => ((loaded = true), r(true)), 20));
      },
    };
    await withConsole(async (_w, debugs) => {
      const mod = await import("../src/storage.ts?task114-fresh");
      assert.equal(requests, 1, "one request per document");
      assert.equal(mod.safeStorage.getItem("radica_session"), null);
      assert.equal(mod.safeStorage.getItem("radica_theme"), "dark");
      assert.equal(debugs.length, 1);
    });
  } finally {
    (globalThis as any).__radicaNative = origBridge;
  }
});

test("storage.ts module: a desktop host that declines leaves the launch copy in safeStorage", async () => {
  const origBridge = (globalThis as any).__radicaNative;
  const origWarn = console.warn;
  const warns: unknown[][] = [];
  try {
    console.warn = (...a: unknown[]) => void warns.push(a);
    (globalThis as any).__radicaNative = {
      getAll: () => JSON.stringify({ radica_session: "launch" }),
      setAll: () => {},
      loadAll: async () => false,
    };
    const mod = await import("../src/storage.ts?task114-declined");
    assert.equal(mod.safeStorage.getItem("radica_session"), "launch");
    assert.equal(warns.filter((w) => /launch copy/.test(String(w[0]))).length, 1);
  } finally {
    console.warn = origWarn;
    (globalThis as any).__radicaNative = origBridge;
  }
});
