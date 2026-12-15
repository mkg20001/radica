// TASK-112 test-1: the fediverse bridge starts with the app after a reload. The durable claim marker
// (`radica_fedlink_claimed_<persona>_<bridge key>`, `src/fedlinkConfig.ts`): key, parse, write-on-change, storage rules
// (durable, shared package, not sensitive, not hash-safe), sign-out and bridge-key-change removal; its lifecycle in
// `FedlinkClient.readStatus` (claimed writes, unclaimed removes, an unseen persona leaves it); the pure startup rule
// `fedlinkAutostart`; and a `createDurable` round trip where a wiped page gets the marker back from the node, never the
// (non-durable) inbox cache.
import test from "node:test";
import assert from "node:assert/strict";
import type { ContractKey } from "@freenetorg/freenet-stdlib";
import { fx } from "./fedlinkFixtures.ts";
import { FedlinkClient, fedlinkAutostart, radicaAccount, type FedlinkNet, type FedlinkStore, type PersonaState } from "../src/fedlink.ts";
import { encodeLog, responsesName, seal, shardKey, signShard, unhex } from "../src/fedlinkWire.ts";
import {
  FEDLINK_BRIDGE_KEY,
  FEDLINK_CLAIMED_PREFIX,
  FEDLINK_MEDIA_KEY,
  dropFedlinkCache,
  fedlinkCacheKey,
  fedlinkClaimKey,
  fedlinkClaimValue,
  isFedlinkCacheKey,
  parseFedlinkClaim,
  readFedlinkClaim,
  resetFedlinkBridge,
  saveFedlinkBridge,
  writeFedlinkClaim,
} from "../src/fedlinkConfig.ts";
import { isDurableStorageKey, isHashSafeStorageKey, isPerDeviceStorageKey, isSensitiveStorageKey } from "../src/storageKeys.ts";
import { createDurable, type DurableStore } from "../src/durable.ts";
import { safeStorage } from "../src/storage.ts";

const keys = fx("keys");
const responsesFx = fx("responses");
const BRIDGE = unhex(keys.bridge.seed);
const APP = unhex(keys.app.seed);
const appPub: string = keys.app.public;
const bridgePub: string = keys.bridge.public;
const PERSONA: string = keys.persona.public;
const OTHER_PERSONA = "ab".repeat(32);
const BRIDGE_KEY: string = keys.bridge.base58; // the fixture bridge key [2;32]
const OTHER_BRIDGE_KEY: string = keys.other.base58;
const DEFAULT_KEY = "DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg"; // the production default bridge
const ACCOUNT = "alice.radica";
const ALICE = JSON.parse(responsesFx.plain.find((p: { id: string }) => p.id === `account:${ACCOUNT}`).value);
const HANDLE = "@alice@radica.bridge.example";

/** A page store that counts writes (each write would schedule a durable save in the app). */
class CountingStore implements FedlinkStore {
  m = new Map<string, string>();
  sets = 0;
  removes = 0;
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.sets++;
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.removes++;
    this.m.delete(k);
  }
}

// ---------------------------------------------------------------- key and parse

test("fedlink claim marker: key under radica_fedlink_claimed_, never a persona's cache key", () => {
  assert.equal(FEDLINK_CLAIMED_PREFIX, "radica_fedlink_claimed_");
  const k = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  assert.equal(k, `radica_fedlink_claimed_${PERSONA}_${BRIDGE_KEY}`);
  assert.notEqual(k, fedlinkCacheKey(PERSONA, BRIDGE_KEY));
  assert.notEqual(fedlinkClaimKey(PERSONA, OTHER_BRIDGE_KEY), k);
  assert.notEqual(fedlinkClaimKey(OTHER_PERSONA, BRIDGE_KEY), k);
  assert.deepEqual(JSON.parse(fedlinkClaimValue(HANDLE)), { v: 1, handle: HANDLE });
});

test("fedlink claim marker: only v1 with a string handle counts as claimed", () => {
  assert.deepEqual(parseFedlinkClaim(fedlinkClaimValue(HANDLE)), { handle: HANDLE });
  assert.deepEqual(parseFedlinkClaim('{"v":1,"handle":"","extra":true}'), { handle: "" }); // the handle is for logs only
  for (const raw of [
    null,
    undefined,
    "",
    "{oops",
    "null",
    "1",
    '"claimed"',
    "[]",
    '{"v":2,"handle":"@a@b"}',
    '{"v":"1","handle":"@a@b"}',
    '{"handle":"@a@b"}',
    '{"v":1}',
    '{"v":1,"handle":null}',
    '{"v":1,"handle":7}',
  ]) {
    assert.equal(parseFedlinkClaim(raw as string | null | undefined), null, String(raw));
  }
});

test("fedlink claim marker: readFedlinkClaim reads one persona on one bridge; a throwing store is not claimed", () => {
  const s = new CountingStore();
  assert.equal(readFedlinkClaim(PERSONA, BRIDGE_KEY, s), null);
  s.setItem(fedlinkClaimKey(PERSONA, BRIDGE_KEY), fedlinkClaimValue(HANDLE));
  assert.deepEqual(readFedlinkClaim(PERSONA, BRIDGE_KEY, s), { handle: HANDLE });
  assert.equal(readFedlinkClaim(PERSONA, OTHER_BRIDGE_KEY, s), null);
  assert.equal(readFedlinkClaim(OTHER_PERSONA, BRIDGE_KEY, s), null);
  s.setItem(fedlinkClaimKey(PERSONA, BRIDGE_KEY), "{damaged");
  assert.equal(readFedlinkClaim(PERSONA, BRIDGE_KEY, s), null);
  const broken = {
    getItem: () => {
      throw new Error("SecurityError");
    },
  };
  assert.equal(readFedlinkClaim(PERSONA, BRIDGE_KEY, broken), null);
});

test("fedlink claim marker: writeFedlinkClaim writes only on change, null removes, errors are swallowed", () => {
  const s = new CountingStore();
  const k = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, null, s), false, "nothing to remove");
  assert.deepEqual([s.sets, s.removes], [0, 0]);
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE, s), true);
  assert.equal(s.getItem(k), fedlinkClaimValue(HANDLE));
  for (let i = 0; i < 5; i++) assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE, s), false, "same value: no rewrite");
  assert.deepEqual([s.sets, s.removes], [1, 0]);
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, "@alice@other.example", s), true, "another handle: rewritten");
  assert.equal(s.sets, 2);
  s.m.set(k, "{damaged"); // a damaged value is replaced by a good one
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE, s), true);
  assert.deepEqual(readFedlinkClaim(PERSONA, BRIDGE_KEY, s), { handle: HANDLE });
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, null, s), true);
  assert.equal(s.getItem(k), null);
  assert.equal(s.removes, 1);
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, null, s), false);
  assert.equal(s.removes, 1);
  const throwing: FedlinkStore = {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  };
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE, throwing), false);
});

test("fedlink claim marker: through safeStorage, a same-value write does not reach onWrite (no durable save)", () => {
  const k = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  safeStorage.removeItem(k);
  const seen: string[] = [];
  const prev = safeStorage.onWrite;
  safeStorage.onWrite = (key: string) => {
    if (key === k) seen.push(key);
  };
  try {
    assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE), true);
    assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE), false);
    assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE), false);
    assert.equal(seen.length, 1, "one write, one save");
    assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, null), true);
    assert.equal(seen.length, 2, "the removal schedules a save too, so it reaches the node");
  } finally {
    safeStorage.onWrite = prev;
    safeStorage.removeItem(k);
  }
});

// ---------------------------------------------------------------- storage rules

test("fedlink claim marker: durable in the shared package, not sensitive, not hash-safe; the cache and settings are not durable", () => {
  const marker = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  assert.equal(isDurableStorageKey(marker), true);
  assert.equal(isPerDeviceStorageKey(marker), false, "shared package: every client of this node");
  assert.equal(isSensitiveStorageKey(marker), false);
  assert.equal(isHashSafeStorageKey(marker), false);
  for (const k of [fedlinkCacheKey(PERSONA, BRIDGE_KEY), FEDLINK_BRIDGE_KEY, FEDLINK_MEDIA_KEY]) {
    assert.equal(isDurableStorageKey(k), false, k);
    assert.equal(isSensitiveStorageKey(k), false, k);
    assert.equal(isHashSafeStorageKey(k), false, k);
  }
  // the prefix family: the marker is one of the fedlink caches for clean-up purposes
  assert.equal(isFedlinkCacheKey(marker), true);
  assert.equal(isFedlinkCacheKey(marker, PERSONA), true);
  assert.equal(isFedlinkCacheKey(marker, OTHER_PERSONA), false);
  assert.equal(isFedlinkCacheKey(fedlinkClaimKey(OTHER_PERSONA, BRIDGE_KEY), PERSONA), false);
});

// ---------------------------------------------------------------- removal

test("fedlink claim marker: sign-out drops this persona's cache and marker, another persona's stay", () => {
  const mine = [fedlinkCacheKey(PERSONA, BRIDGE_KEY), fedlinkClaimKey(PERSONA, BRIDGE_KEY), fedlinkClaimKey(PERSONA, OTHER_BRIDGE_KEY)];
  const theirs = [fedlinkCacheKey(OTHER_PERSONA, BRIDGE_KEY), fedlinkClaimKey(OTHER_PERSONA, BRIDGE_KEY)];
  for (const k of [...mine, ...theirs]) safeStorage.setItem(k, k.includes("claimed") ? fedlinkClaimValue(HANDLE) : "{}");
  try {
    assert.equal(dropFedlinkCache(PERSONA), mine.length);
    for (const k of mine) assert.equal(safeStorage.getItem(k), null, k);
    for (const k of theirs) assert.ok(safeStorage.getItem(k), k);
    assert.deepEqual(readFedlinkClaim(OTHER_PERSONA, BRIDGE_KEY), { handle: HANDLE });
  } finally {
    for (const k of [...mine, ...theirs]) safeStorage.removeItem(k);
  }
});

test("fedlink claim marker: another bridge key drops every marker on this client, the settings stay", () => {
  safeStorage.removeItem(FEDLINK_BRIDGE_KEY);
  const markers = [fedlinkClaimKey(PERSONA, BRIDGE_KEY), fedlinkClaimKey(OTHER_PERSONA, BRIDGE_KEY)];
  try {
    // same key (the default), only the domain changes: markers kept
    const def = saveFedlinkBridge({ domain: "freenet-fedlink.com", key: DEFAULT_KEY });
    assert.equal(def.ok, true);
    for (const k of markers) safeStorage.setItem(k, fedlinkClaimValue(HANDLE));
    assert.equal(saveFedlinkBridge({ domain: "mirror.example", key: DEFAULT_KEY }).ok, true);
    for (const k of markers) assert.ok(safeStorage.getItem(k), `same key keeps ${k}`);
    // another key: all gone
    assert.equal(saveFedlinkBridge({ domain: "other.example", key: BRIDGE_KEY }).changed, true);
    for (const k of markers) assert.equal(safeStorage.getItem(k), null, k);
    // back to the default (reset) is a key change too
    for (const k of markers) safeStorage.setItem(k, fedlinkClaimValue(HANDLE));
    resetFedlinkBridge();
    for (const k of markers) assert.equal(safeStorage.getItem(k), null, `reset drops ${k}`);
    assert.equal(safeStorage.getItem(FEDLINK_BRIDGE_KEY), null);
  } finally {
    for (const k of markers) safeStorage.removeItem(k);
    safeStorage.removeItem(FEDLINK_BRIDGE_KEY);
  }
});

// ---------------------------------------------------------------- readStatus lifecycle

/** A node that only serves GETs: the bridge's responses shard to my app key (all readStatus needs). */
class ReadOnlyNet implements FedlinkNet {
  states = new Map<string, Uint8Array>();
  async get(key: ContractKey): Promise<Uint8Array | null> {
    return this.states.get(key.encode())?.slice() ?? null;
  }
  async put(): Promise<void> {
    throw new Error("readStatus must not write");
  }
  async update(): Promise<void> {
    throw new Error("readStatus must not write");
  }
  /** The bridge writes my responses shard: entries `[id, at, value]` sealed to my app key. */
  async answers(version: number, entries: [string, number, unknown][]): Promise<void> {
    const name = responsesName(appPub);
    const payload = encodeLog(entries.map(([id, at, value]) => ({ id, at, ...seal(value, BRIDGE, appPub) })));
    this.states.set(shardKey(bridgePub, name).encode(), await signShard(BRIDGE, name, version, payload));
  }
}

const personaEntries = (account: unknown): [string, number, unknown][] => [
  ["subdomain", 1, null],
  ["devices", 1, [{ app_key: keys.app.base58, name: "Radica" }]],
  ["ban", 1, null],
  ...(account ? [[`account:${ACCOUNT}`, 1, account] as [string, number, unknown]] : []),
];

function client(store: FedlinkStore) {
  const net = new ReadOnlyNet();
  const c = new FedlinkClient({
    net,
    bridge: { domain: "bridge.example", key: BRIDGE_KEY },
    identity: async () => ({ persona: PERSONA, appSecret: APP, cert: null as any, personaSecret: null }),
    appPath: "/v1/contract/web/x/",
    shardCode: async () => new Uint8Array(),
    store,
    now: () => 1_765_650_000_000,
  });
  return { net, c };
}

test("fedlink readStatus: a claimed account writes the marker once; the bridge saying unclaimed removes it", async () => {
  const store = new CountingStore();
  const { net, c } = client(store);
  const marker = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  await net.answers(1, personaEntries(ALICE));
  const st = await c.readStatus();
  const handle = radicaAccount(st.persona)!.handle;
  assert.equal(handle, HANDLE);
  assert.deepEqual(readFedlinkClaim(PERSONA, BRIDGE_KEY, store), { handle: HANDLE });
  // every poll reads the status again: the marker is not rewritten (a durable write would rewrite the node package)
  const markerSets = { n: 0 };
  const origSet = store.setItem.bind(store);
  store.setItem = (k: string, v: string) => {
    if (k === marker) markerSets.n++;
    origSet(k, v);
  };
  for (let i = 0; i < 3; i++) await c.readStatus();
  assert.equal(markerSets.n, 0, "same handle: no marker write");
  assert.deepEqual(readFedlinkClaim(PERSONA, BRIDGE_KEY, store), { handle: HANDLE });

  // the account entry turns unclaimed: the marker goes
  await net.answers(2, personaEntries({ ...ALICE, claimed: false }));
  const st2 = await c.readStatus();
  assert.ok(st2.persona, "the bridge knows the persona");
  assert.equal(radicaAccount(st2.persona), null);
  assert.equal(store.getItem(marker), null);

  // the account entry is gone altogether (persona known, no accounts): still no marker
  await net.answers(3, personaEntries(ALICE));
  await c.readStatus();
  assert.ok(store.getItem(marker));
  await net.answers(4, personaEntries(null));
  await c.readStatus();
  assert.equal(store.getItem(marker), null);
});

test("fedlink readStatus: a null persona (the bridge has not seen this device yet) leaves the marker alone", async () => {
  const store = new CountingStore();
  const { net, c } = client(store);
  const marker = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  store.m.set(marker, fedlinkClaimValue(HANDLE)); // restored from the node at boot
  await net.answers(1, []); // the bridge has written nothing about this persona
  const st = await c.readStatus();
  assert.equal(st.persona, null);
  assert.equal(store.getItem(marker), fedlinkClaimValue(HANDLE));
  assert.equal(store.removes, 0);
  // and without a marker, a null persona does not create one
  store.m.delete(marker);
  await c.readStatus();
  assert.equal(store.getItem(marker), null);
});

test("fedlink readStatus: the marker is per bridge key (another bridge's marker untouched)", async () => {
  const store = new CountingStore();
  const other = fedlinkClaimKey(PERSONA, OTHER_BRIDGE_KEY);
  store.m.set(other, fedlinkClaimValue("@alice@elsewhere.example"));
  const { net, c } = client(store);
  await net.answers(1, personaEntries({ ...ALICE, claimed: false }));
  await c.readStatus();
  assert.equal(store.getItem(other), fedlinkClaimValue("@alice@elsewhere.example"));
  assert.equal(store.getItem(fedlinkClaimKey(PERSONA, BRIDGE_KEY)), null);
});

// ---------------------------------------------------------------- startup rule

test("fedlinkAutostart: marker, claimed cache or open tab start the bridge; never claimed with the tab closed does not", () => {
  const claimedPersona = { accounts: [{ ...ALICE, claimed: true }] } as unknown as PersonaState;
  const unclaimedPersona = { accounts: [{ ...ALICE, claimed: false }] } as unknown as PersonaState;
  const noAccounts = { accounts: [] } as unknown as PersonaState;
  const marker = { handle: HANDLE };
  const rows: [{ handle: string } | null, PersonaState | null | undefined, boolean, boolean][] = [
    [null, null, false, false], // never claimed, tab closed: today's behaviour, nothing talks to the bridge
    [null, undefined, false, false],
    [null, noAccounts, false, false],
    [null, unclaimedPersona, false, false],
    [null, null, true, true], // the tab is open
    [marker, null, false, true], // clean reload: only the durable marker survived
    [null, claimedPersona, false, true], // the cache survived (a browser with real localStorage)
    [marker, claimedPersona, false, true],
    [marker, unclaimedPersona, false, true], // the marker wins at boot; readStatus removes it if the bridge disagrees
    [marker, claimedPersona, true, true],
    [{ handle: "" }, null, false, true], // the handle is for logs only
  ];
  for (const [m, cached, tabOpen, want] of rows) {
    assert.equal(fedlinkAutostart({ marker: m, cached, tabOpen }), want, JSON.stringify({ m, cached: cached?.accounts?.map((a) => a.claimed), tabOpen }));
  }
});

// ---------------------------------------------------------------- the durable round trip

function memStore(): DurableStore & { map: Map<string, string>; removeItem(k: string): void } {
  const map = new Map<string, string>();
  const store: DurableStore & { map: Map<string, string>; removeItem(k: string): void } = {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
      store.onWrite?.(k);
    },
    removeItem: (k) => {
      map.delete(k);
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

test("durable round trip: the marker reaches the node's shared package; a wiped page gets it back, never the cache", async () => {
  const node = memNode();
  const page = memStore();
  const d1 = createDurable(page, node, 5);
  await d1.start(PERSONA);
  const marker = fedlinkClaimKey(PERSONA, BRIDGE_KEY);
  const cache = fedlinkCacheKey(PERSONA, BRIDGE_KEY);
  page.setItem(cache, JSON.stringify({ appKey: appPub, inbox: "x".repeat(10_000) }));
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE, page), true);
  await d1.flush();
  const shared = JSON.parse(node.entries.get(`durable:${PERSONA}`) ?? "{}");
  assert.deepEqual(Object.keys(shared), [marker]);
  assert.equal(shared[marker], fedlinkClaimValue(HANDLE));
  assert.equal(JSON.stringify(JSON.parse(node.entries.get(`durable:${PERSONA}:device`) ?? "{}")).includes("radica_fedlink"), false);

  // clean reload: the page lost everything; the node and its delegate are kept
  const wiped = memStore();
  const d2 = createDurable(wiped, node, 5);
  await d2.start(PERSONA);
  await d2.ready;
  assert.deepEqual(readFedlinkClaim(PERSONA, BRIDGE_KEY, wiped), { handle: HANDLE });
  assert.equal(wiped.getItem(cache), null, "the inbox cache is not durable");
  // what fediSignedIn decides with what the wiped page has
  assert.equal(fedlinkAutostart({ marker: readFedlinkClaim(PERSONA, BRIDGE_KEY, wiped), cached: null, tabOpen: false }), true);

  // sign-out removes the marker and the flushed save takes it off the node: the next start does not bring it back
  assert.equal(writeFedlinkClaim(PERSONA, BRIDGE_KEY, null, wiped), true);
  await d2.flush();
  assert.equal(marker in JSON.parse(node.entries.get(`durable:${PERSONA}`) ?? "{}"), false);
  const again = memStore();
  await createDurable(again, node, 5).start(PERSONA);
  assert.equal(readFedlinkClaim(PERSONA, BRIDGE_KEY, again), null);
  assert.equal(fedlinkAutostart({ marker: readFedlinkClaim(PERSONA, BRIDGE_KEY, again), cached: null, tabOpen: false }), false);
});

test("durable round trip: another persona's package does not carry this persona's marker", async () => {
  const node = memNode();
  const page = memStore();
  const d = createDurable(page, node, 5);
  await d.start(PERSONA);
  writeFedlinkClaim(PERSONA, BRIDGE_KEY, HANDLE, page);
  await d.flush();
  const other = memStore();
  await createDurable(other, node, 5).start(OTHER_PERSONA);
  assert.equal(readFedlinkClaim(OTHER_PERSONA, BRIDGE_KEY, other), null);
  assert.equal(readFedlinkClaim(PERSONA, BRIDGE_KEY, other), null);
});
