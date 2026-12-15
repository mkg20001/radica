// TASK-105 test-2: `FedlinkClient` (`src/fedlink.ts`) against a fake Freenet network built from fedlink's fixtures
// (`tests/fixtures/fedlink/`): connect, register, requests and answers, claim (incl. the dormant `claim_author`
// fallback), resend rules on a fake clock, the outbox (follow/unfollow/like/unlike/reply, limits, raw unknown entries),
// the "no meta contract, no writes" rule, the inbox, polling and sign-out. No live bridge.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fx } from "./fedlinkFixtures.ts";
import * as ed from "@noble/ed25519";
import type { ContractKey } from "@freenetorg/freenet-stdlib";
import {
  FedlinkClient,
  FedlinkError,
  INBOX_CACHE_BYTES,
  MAX_REPLY_CHARS,
  POLL_MS,
  POLL_WAITING_MS,
  RESEND_MS,
  DEVICE_NAME,
  claimState,
  limitReason,
  outboxCounts,
  radicaAccount,
  type DeviceOutbox,
  type FedlinkDeps,
  type FedlinkIdentity,
  type FedlinkNet,
  type FedlinkStatus,
  type FedlinkStore,
} from "../src/fedlink.ts";
import {
  FOLLOWS_PER_DAY,
  LIKES_PER_DAY,
  MAX_FOLLOWING,
  REQUESTS,
  certAppKey,
  certPath,
  connectChallenge,
  encodeLog,
  hex,
  inboxName,
  metaKey,
  metaParams,
  openSealed,
  outboxItem,
  parseCredential,
  parseLogEntries,
  portalOutboxName,
  responsesName,
  seal,
  shardCodeOk,
  shardKey,
  signShard,
  unhex,
  verifyRegistration,
  verifyShard,
  type FedlinkCert,
} from "../src/fedlinkWire.ts";
import { pointerKey } from "../src/pointer.ts";
import { fedlinkCacheKey, fedlinkClaimKey, dropFedlinkCache } from "../src/fedlinkConfig.ts";
import { safeStorage } from "../src/storage.ts";
import { verifyProof } from "../src/whoiam.ts";

const keys = fx("keys");
const shardFx = fx("shard");
const meta = fx("meta");
const register = fx("register");
const requestsFx = fx("requests");
const responsesFx = fx("responses");
const outboxFx = fx("outbox");
const inboxFx = fx("inbox");
const WASM = new Uint8Array(readFileSync(new URL("../src/wasm/signed_shard_contract.wasm", import.meta.url)));

const enc = new TextEncoder();
const dec = new TextDecoder();
const APP = unhex(keys.app.seed);
const BRIDGE = unhex(keys.bridge.seed);
const OTHER = unhex(keys.other.seed);
const appPub: string = keys.app.public;
const bridgePub: string = keys.bridge.public;
const otherPub: string = keys.other.public;
const personaPub: string = keys.persona.public;
const CLIENT_PATH: string = meta.client.app_path;
const BRIDGE_CFG = { domain: "bridge.example", key: keys.bridge.base58 as string };
const ACCOUNT = "alice.radica";
const T0 = 1_765_650_000_000;
const CERT: FedlinkCert = { base: register.base, challenge: register.challenge, ts: register.ts, sig: register.sig };
const ALICE = JSON.parse(responsesFx.plain.find((p: { id: string }) => p.id === `account:${ACCOUNT}`).value);
const DEVICES_BOTH = [
  { app_key: keys.app.base58, name: "Radica" },
  { app_key: keys.other.base58, name: null },
];

// ---------------------------------------------------------------- fake network

/** A Freenet node in memory: shards verify like the signed-shard contract (writer signature, rising version), the meta
 *  contract merges registrations like fedlink's (signature checked). `drop` loses the next N writes to a shard. */
class FakeNet implements FedlinkNet {
  states = new Map<string, Uint8Array>();
  params = new Map<string, Uint8Array>();
  labels = new Map<string, string>();
  metaIds = new Set<string>();
  writes: { op: "put" | "update"; label: string }[] = [];
  metaDeltas: string[] = [];
  drop = new Map<string, number>();
  failGet: Error | null = null;
  gets = 0;

  async get(key: ContractKey): Promise<Uint8Array | null> {
    this.gets++;
    if (this.failGet) throw this.failGet;
    const s = this.states.get(key.encode());
    return s ? s.slice() : null;
  }

  private async storeShard(id: string, params: Uint8Array, state: Uint8Array): Promise<void> {
    const writer = hex(params.slice(0, 32));
    const name = dec.decode(params.slice(32));
    const v = await verifyShard(state, writer, name);
    if (!v) throw new Error(`fake: bad shard state for ${name}`);
    const cur = this.states.get(id);
    if (cur) {
      const old = await verifyShard(cur, writer, name);
      if (old && v.version <= old.version) throw new Error(`fake: stale version ${v.version} <= ${old.version} for ${name}`);
    }
    const lost = this.drop.get(name) ?? 0;
    if (lost > 0) {
      this.drop.set(name, lost - 1);
      return;
    }
    this.states.set(id, state.slice());
  }

  async put(key: ContractKey, code: Uint8Array, params: Uint8Array, state: Uint8Array): Promise<void> {
    if (!shardCodeOk(code)) throw new Error("fake: not the shard code");
    const id = key.encode();
    const label = dec.decode(params.slice(32));
    this.writes.push({ op: "put", label });
    this.params.set(id, params);
    this.labels.set(id, label);
    await this.storeShard(id, params, state);
  }

  async update(key: ContractKey, delta: Uint8Array): Promise<void> {
    const id = key.encode();
    const label = this.labels.get(id) ?? "?";
    this.writes.push({ op: "update", label });
    if (this.metaIds.has(id)) return this.mergeMeta(id, delta);
    const params = this.params.get(id);
    if (!params) throw new Error("fake: no such contract");
    await this.storeShard(id, params, delta);
  }

  private async mergeMeta(id: string, delta: Uint8Array): Promise<void> {
    this.metaDeltas.push(dec.decode(delta));
    const d = JSON.parse(dec.decode(delta));
    const st = JSON.parse(dec.decode(this.states.get(id)!));
    const params = this.params.get(id)!;
    for (const r of d.registrations) {
      const c = parseCredential(Uint8Array.from(r.credential))!;
      const app = certAppKey(c.cert)!;
      if (!(await verifyRegistration(r, app, params))) throw new Error("fake: bad registration signature");
      st.registrations = st.registrations.filter((x: { credential: number[] }) => {
        const o = parseCredential(Uint8Array.from(x.credential));
        return !(o && o.persona === c.persona && certAppKey(o.cert) === app);
      });
      st.registrations.push(r);
    }
    this.states.set(id, enc.encode(JSON.stringify(st)));
  }

  /** Puts a shard state signed by `seed` straight into the node (another party wrote it). */
  async seedShard(seed: Uint8Array, name: string, version: number, payload: Uint8Array | string): Promise<void> {
    const writer = hex(await ed.getPublicKeyAsync(seed));
    const key = shardKey(writer, name);
    const state = await signShard(seed, name, version, typeof payload === "string" ? enc.encode(payload) : payload);
    this.seedRaw(key, state, name, new Uint8Array([...unhex(writer), ...enc.encode(name)]));
  }

  seedRaw(key: ContractKey, state: Uint8Array, label: string, params?: Uint8Array): void {
    const id = key.encode();
    this.states.set(id, state.slice());
    this.labels.set(id, label);
    if (params) this.params.set(id, params);
  }

  async seedMeta(appPath: string, stateText: string): Promise<ContractKey> {
    const key = (await metaKey(bridgePub, unhex(meta.pointer.state), appPath))!;
    this.seedRaw(key, enc.encode(stateText), `meta ${appPath}`, metaParams(bridgePub, appPath));
    this.metaIds.add(key.encode());
    return key;
  }

  /** A shard's verified state as it is now on the node. */
  async shard(writerHex: string, name: string): Promise<{ version: number; text: string } | null> {
    const s = this.states.get(shardKey(writerHex, name).encode());
    if (!s) return null;
    const v = await verifyShard(s, writerHex, name);
    return v ? { version: v.version, text: dec.decode(v.payload) } : null;
  }

  get writeCount(): number {
    return this.writes.length;
  }
}

class MemStore implements FedlinkStore {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

interface Env {
  net: FakeNet;
  store: FedlinkStore;
  clock: { now: number };
  who: { id: FedlinkIdentity | null };
  client: FedlinkClient;
  deps: FedlinkDeps;
}

/** A client on a fake network with the bridge's pointer and Radica's meta contract (unless told otherwise). */
async function env(o: {
  pointer?: "ok" | "none" | "foreign";
  meta?: "client" | "none" | "portal-config";
  appPath?: string;
  bridge?: { domain: string; key: string };
  identity?: Partial<FedlinkIdentity> | null;
  store?: FedlinkStore;
  net?: FakeNet;
  clock?: { now: number };
  allowHttp?: boolean;
  shardCode?: () => Promise<Uint8Array>;
} = {}): Promise<Env> {
  const net = o.net ?? new FakeNet();
  if (!o.net) {
    const pointer = o.pointer ?? "ok";
    if (pointer !== "none") net.seedRaw(pointerKey(bridgePub, "fedlink.meta"), unhex(pointer === "ok" ? meta.pointer.state : meta.foreign_pointer.state), "pointer");
    const m = o.meta ?? "client";
    if (m === "client") await net.seedMeta(CLIENT_PATH, meta.state_empty);
    if (m === "portal-config") await net.seedMeta(CLIENT_PATH, JSON.stringify({ config: JSON.parse(meta.portal_config), registrations: [] }));
  }
  const store = o.store ?? new MemStore();
  const clock = o.clock ?? { now: T0 };
  const who = {
    id: o.identity === null ? null : { persona: personaPub, appSecret: APP, cert: CERT, personaSecret: null, ...(o.identity ?? {}) },
  };
  const deps: FedlinkDeps = {
    net,
    bridge: o.bridge ?? BRIDGE_CFG,
    identity: async () => who.id,
    appPath: o.appPath ?? CLIENT_PATH,
    shardCode: o.shardCode ?? (async () => WASM),
    store,
    now: () => clock.now,
    allowHttp: o.allowHttp,
  };
  return { net, store, clock, who, client: new FedlinkClient(deps), deps };
}

/** The bridge writes my responses shard: entries `[id, at, value]` sealed to my app key. */
async function bridgeAnswers(net: FakeNet, version: number, entries: [string, number, unknown][], to = appPub): Promise<void> {
  const payload = encodeLog(entries.map(([id, at, value]) => ({ id, at, ...seal(value, BRIDGE, to) })));
  await net.seedShard(BRIDGE, responsesName(to), version, payload);
}

const personaEntries = (account: unknown = ALICE, devices: unknown = DEVICES_BOTH): [string, number, unknown][] => [
  ["subdomain", 1, null],
  ["devices", 1, devices],
  ["ban", 1, null],
  ...(account ? [[`account:${ACCOUNT}`, 1, account] as [string, number, unknown]] : []),
];

/** A connected, registered client whose persona has claimed `alice.radica` (status read). */
async function claimed(o: Parameters<typeof env>[0] = {}, account: Record<string, unknown> = ALICE): Promise<Env> {
  const e = await env(o);
  assert.equal((await e.client.connect()).state, "connected");
  await e.client.register();
  await bridgeAnswers(e.net, 1, personaEntries(account));
  await e.client.readStatus();
  return e;
}

/** My request log's entries, opened with the bridge's key. */
async function myRequests(net: FakeNet): Promise<{ version: number; entries: { id: string; at: number; request: unknown }[] }> {
  const s = (await net.shard(appPub, REQUESTS))!;
  return {
    version: s.version,
    entries: parseLogEntries(s.text)!.map((e) => ({ id: e.id, at: e.at, request: openSealed({ nonce: e.nonce, data: e.data }, BRIDGE, appPub) })),
  };
}

const rejectsCode = (p: Promise<unknown>, code: FedlinkError["code"]) =>
  assert.rejects(p, (e: unknown) => e instanceof FedlinkError && e.code === code);

// ---------------------------------------------------------------- connect

test("fedlink connect: Radica's meta contract found and its config verified", async () => {
  const { client, net } = await env();
  const c = await client.connect();
  assert.equal(c.state, "connected");
  if (c.state !== "connected") return;
  assert.deepEqual(c.config, { version: 2, domain: "bridge.example", approvals: false });
  assert.equal(c.metaKey.encode(), meta.client.instance_id);
  assert.equal(hex(c.params), meta.client.params);
  assert.equal(client.connection, c);
  assert.equal(net.writeCount, 0); // reading only
});

test("fedlink connect: unsupported without pointer, with a foreign pointer, without Radica's meta contract, with a config for another path", async () => {
  const cases: [Parameters<typeof env>[0], string][] = [
    [{ pointer: "none" }, "no-pointer"],
    [{ pointer: "foreign" }, "bad-pointer"],
    [{ meta: "none" }, "no-meta"],
    [{ meta: "portal-config" }, "bad-config"],
    [{ appPath: "/v1/contract/web/SomeOtherRadica/" }, "no-meta"], // Radica not in the bridge's client_apps
  ];
  for (const [o, reason] of cases) {
    const { client, net } = await env(o);
    assert.deepEqual(await client.connect(), { state: "unsupported", reason }, reason);
    assert.equal(net.writeCount, 0, reason);
  }
});

test("fedlink connect: a config naming another domain is unsupported with the bridge's own domain", async () => {
  const { client } = await env({ bridge: { domain: "other.example", key: keys.bridge.base58 } });
  assert.deepEqual(await client.connect(), { state: "unsupported", reason: "domain", domain: "bridge.example" });
  const ok = await env({ bridge: { domain: "BRIDGE.example", key: keys.bridge.base58 } });
  assert.equal((await ok.client.connect()).state, "connected");
});

test("fedlink connect: a testnet build's own app path finds its own meta contract", async () => {
  const path = "/v1/contract/web/TestnetRadicaWebContractId1111111111111111/";
  const params = metaParams(bridgePub, path);
  const config = { version: 2, domain: "localhost:7721", approvals: false };
  const msg = new Uint8Array([...enc.encode("fedlink-meta/config-v1"), ...params, ...enc.encode(JSON.stringify(config))]);
  const signature = [...(await ed.signAsync(msg, BRIDGE))];
  const net = new FakeNet();
  net.seedRaw(pointerKey(bridgePub, "fedlink.meta"), unhex(meta.pointer.state), "pointer");
  const key = await net.seedMeta(path, JSON.stringify({ config: { config, signature }, registrations: [] }));
  const { client } = await env({ net, appPath: path, bridge: { domain: "localhost:7721", key: keys.bridge.base58 } });
  const c = await client.connect();
  assert.equal(c.state, "connected");
  assert.equal(c.state === "connected" && c.metaKey.encode(), key.encode());
  assert.notEqual(key.encode(), meta.client.instance_id);
});

test("fedlink connect: a network error is `unreachable`, never a throw", async () => {
  const { client, net } = await env();
  net.failGet = new Error("socket closed");
  assert.deepEqual(await client.connect(), { state: "unreachable", error: "socket closed" });
});

// ---------------------------------------------------------------- the "no meta contract, no writes" rule

test("fedlink: nothing is written to a bridge without Radica's meta contract", async () => {
  for (const o of [{ meta: "none" as const }, { pointer: "none" as const }, { bridge: { domain: "other.example", key: keys.bridge.base58 } }]) {
    const { client, net } = await env(o);
    // before connect() and after an unsupported connect()
    await rejectsCode(client.register(), "not-connected");
    await client.connect();
    await rejectsCode(client.register(), "not-connected");
    await rejectsCode(client.send({ op: "claim_own_author" }), "not-connected");
    await rejectsCode(client.resendRequests(), "not-connected");
    await rejectsCode(client.maintain({ persona: null, requests: [], responsesVersion: 0 }), "not-connected");
    await rejectsCode(client.follow("gerda@gts.example"), "not-connected");
    await rejectsCode(client.unfollow("gerda@gts.example"), "not-connected");
    await rejectsCode(client.like("https://gts.example/n/1"), "not-connected");
    await rejectsCode(client.unlike("https://gts.example/n/1"), "not-connected");
    await rejectsCode(client.reply("https://gts.example/n/1", "hi"), "not-connected");
    const snap = await client.refresh();
    assert.equal(snap.connection?.state, "unsupported");
    assert.equal(snap.error, null);
    assert.equal(net.writeCount, 0, JSON.stringify(o));
  }
  // the same holds while unreachable
  const { client, net } = await env();
  net.failGet = new Error("down");
  const snap = await client.refresh();
  assert.equal(snap.connection?.state, "unreachable");
  await rejectsCode(client.like("https://gts.example/n/1"), "not-connected");
  assert.equal(net.writeCount, 0);
});

// ---------------------------------------------------------------- register

test("fedlink register: request log created at v1, then the delta fedlink expects; once per persona and app key", async () => {
  const { client, net, store, deps } = await env();
  await client.connect();
  assert.equal(await client.register(), "sent");
  // the empty request log is fedlink's own fixture state, byte for byte
  assert.equal(hex(net.states.get(shardKey(appPub, REQUESTS).encode())!), shardFx.empty_requests.state);
  assert.deepEqual(net.metaDeltas, [register.delta0]);
  assert.deepEqual(net.writes.map((w) => w.op), ["put", "update"]);
  // again: the meta state has it, nothing sent
  assert.equal(await client.register(), "registered");
  assert.equal(net.writeCount, 2);
  // a new client (another page load) with the same cache: still nothing
  const again = new FedlinkClient(deps);
  await again.connect();
  assert.equal(await again.register(), "registered");
  assert.equal(net.writeCount, 2);
  const cache = JSON.parse(store.getItem(fedlinkCacheKey(personaPub, keys.bridge.base58))!);
  assert.equal(cache.appKey, appPub);
  assert.equal(cache.counter, 0);
  assert.equal(cache.registeredAt, T0);
});

test("fedlink register: `again` raises the counter; a meta state that already has me only records it", async () => {
  const { client, net, clock } = await env();
  await client.connect();
  await client.register();
  clock.now += 1000;
  assert.equal(await client.register(true), "sent");
  assert.equal(net.metaDeltas.length, 2);
  assert.equal(JSON.parse(net.metaDeltas[1]).registrations[0].counter, 1);
  // a fresh device cache, meta already registered (fixture state): no delta
  const e2 = await env();
  e2.net.states.set((await metaKey(bridgePub, unhex(meta.pointer.state), CLIENT_PATH))!.encode(), enc.encode(meta.state_registered));
  await e2.client.connect();
  assert.equal(await e2.client.register(), "registered");
  assert.deepEqual(e2.net.metaDeltas, []);
});

test("fedlink register: shard code that is not the pinned wasm is refused before any PUT", async () => {
  const { client, net } = await env({ shardCode: async () => WASM.slice(1) });
  await client.connect();
  await rejectsCode(client.register(), "bad-state");
  assert.equal(net.writes.filter((w) => w.op === "put").length, 0);
});

test("fedlink certificate: Viso sign-in for another app key or app → sign in again; a local persona mints one, stable", async () => {
  const otherKeyCert = { ...CERT, challenge: connectChallenge(otherPub, "00") };
  const otherPathCert = { ...CERT, base: "http://127.0.0.1:7509/v1/contract/web/Elsewhere/" };
  for (const cert of [otherKeyCert, otherPathCert, null]) {
    const { client, net } = await env({ identity: { cert } });
    await client.connect();
    await rejectsCode(client.certificate(), "signin-needed");
    await rejectsCode(client.register(), "signin-needed");
    assert.equal(net.writeCount, 0);
  }
  const { client, net, store } = await env({ identity: { cert: otherKeyCert, personaSecret: keys.persona.seed } });
  const minted = await client.certificate();
  assert.equal(certAppKey(minted), appPub);
  assert.equal(certPath(minted), CLIENT_PATH);
  assert.equal(minted.ts, T0);
  assert.equal(await verifyProof({ pk: personaPub, ...minted }), true);
  assert.deepEqual(await client.certificate(), minted); // cached, not a new one each time
  assert.deepEqual(JSON.parse(store.getItem(fedlinkCacheKey(personaPub, keys.bridge.base58))!).cert, minted);
  await client.connect();
  assert.equal(await client.register(), "sent");
  const reg = JSON.parse(net.metaDeltas[0]).registrations[0];
  assert.deepEqual(parseCredential(Uint8Array.from(reg.credential))!.cert, minted);
  // the session's own cert wins when it fits
  const viso = await env();
  assert.deepEqual(await viso.client.certificate(), CERT);
});

// ---------------------------------------------------------------- requests and status

test("fedlink send: a sealed request appended at version + 1, readable by the bridge", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  const id = await client.send({ op: "claim_own_author" });
  assert.match(id, /^[0-9a-f]{32}$/);
  const log = await myRequests(net);
  assert.equal(log.version, 2);
  assert.deepEqual(log.entries, [{ id, at: T0 / 1000, request: { op: "claim_own_author" } }]);
  const id2 = await client.nameDevice();
  const log2 = await myRequests(net);
  assert.equal(log2.version, 3);
  assert.deepEqual(log2.entries.map((e) => e.id), [id, id2]);
  assert.deepEqual(log2.entries[1].request, { op: "name_device", name: DEVICE_NAME });
});

test("fedlink send: a lost append is retried once, then `write-failed`", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  net.drop.set(REQUESTS, 1);
  const id = await client.send({ op: "claim_own_author" });
  assert.deepEqual((await myRequests(net)).entries.map((e) => e.id), [id]);
  net.drop.set(REQUESTS, 2);
  await rejectsCode(client.send({ op: "name_device", name: "x" }), "write-failed");
  assert.equal((await myRequests(net)).entries.length, 1);
});

test("fedlink status: answers matched to my requests by entry id, never by the echoed request", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  const claimId = await client.send({ op: "claim_own_author" });
  const nameId = await client.send({ op: "name_device", name: "Radica" });
  let st = await client.readStatus();
  assert.equal(st.persona, null);
  assert.equal(st.responsesVersion, 0);
  assert.deepEqual(st.requests.map((r) => [r.request?.op, r.outcome, r.mine]), [["claim_own_author", null, true], ["name_device", null, true]]);
  // the bridge answers: my claim (echoing nothing it could read), my name request (echoing another request), and a
  // request of another device of the persona
  await bridgeAnswers(net, 1, [
    [claimId, 10, { request: null, outcome: { status: "pending" } }],
    [nameId, 11, { request: { op: "claim_subdomain", name: "x" }, outcome: { status: "done", detail: "named" } }],
    ["elsewhere", 5, { request: { op: "unlink_device", app_key: keys.other.base58 }, outcome: { status: "done", detail: "ok" } }],
    ...personaEntries(null),
  ]);
  st = await client.readStatus();
  assert.equal(st.responsesVersion, 1);
  const by = new Map(st.requests.map((r) => [r.id, r]));
  assert.deepEqual(by.get(claimId), { id: claimId, at: T0 / 1000, request: { op: "claim_own_author" }, outcome: { status: "pending" }, mine: true });
  assert.deepEqual(by.get(nameId)!.request, { op: "name_device", name: "Radica" });
  assert.deepEqual(by.get(nameId)!.outcome, { status: "done", detail: "named" });
  assert.deepEqual(by.get("elsewhere"), { id: "elsewhere", at: 5, request: { op: "unlink_device", app_key: keys.other.base58 }, outcome: { status: "done", detail: "ok" }, mine: false });
  assert.deepEqual(st.requests.map((r) => r.id).at(-1), "elsewhere"); // newest first
  assert.deepEqual(st.persona!.devices, DEVICES_BOTH);
  assert.equal(client.status, st);
  assert.deepEqual(await client.cachedPersona(), st.persona);
});

test("fedlink status: the fixture's responses shard (r1/r2 answers, r3 null request, r9 for another key)", async () => {
  const { client, net } = await env();
  net.seedRaw(shardKey(bridgePub, responsesFx.shard.name), unhex(responsesFx.shard.state), responsesFx.shard.name);
  const st = await client.readStatus();
  assert.equal(st.responsesVersion, 7);
  assert.deepEqual(st.requests.map((r) => [r.id, r.mine]), [["r3", false], ["r1", false], ["r2", false]]);
  assert.equal(st.requests[0].request, null);
  assert.equal(st.requests[0].outcome?.status, "failed");
  assert.equal(radicaAccount(st.persona)!.handle, "@alice@radica.bridge.example");
});

test("fedlink status: responses not signed by the bridge are refused", async () => {
  const { client, net } = await env();
  await net.seedShard(OTHER, responsesName(appPub), 1, encodeLog([]));
  // stored under the bridge's key name, but signed by someone else
  net.states.set(shardKey(bridgePub, responsesName(appPub)).encode(), net.states.get(shardKey(otherPub, responsesName(appPub)).encode())!);
  await rejectsCode(client.readStatus(), "bad-state");
});

// ---------------------------------------------------------------- claim

const statusOf = (requests: FedlinkStatus["requests"], persona: FedlinkStatus["persona"] = null): FedlinkStatus => ({ persona, requests, responsesVersion: 1 });

test("fedlink claimState: none, pending, claimed, refused, needs-handle (only on an unreadable `failed`)", () => {
  const claim = (outcome: unknown, op = "claim_own_author") => ({ id: "c", at: 1, request: op === "claim_author" ? { op, handle: "@a@b" } : { op }, outcome, mine: true }) as any;
  assert.deepEqual(claimState(null), { state: "none" });
  assert.deepEqual(claimState(statusOf([])), { state: "none" });
  assert.deepEqual(claimState(statusOf([claim(null)])), { state: "pending", requestId: "c" });
  assert.deepEqual(claimState(statusOf([claim({ status: "pending" })])), { state: "pending", requestId: "c" });
  assert.deepEqual(claimState(statusOf([claim({ status: "done", detail: "@a@b" })])), { state: "pending", requestId: "c" }); // account entry not in yet
  assert.deepEqual(claimState(statusOf([claim({ status: "rejected", reason: "no account" })])), { state: "none", reason: "no account" });
  assert.deepEqual(claimState(statusOf([claim({ status: "failed", error: "boom" })])), { state: "none", reason: "boom" });
  assert.deepEqual(claimState(statusOf([claim({ status: "failed", error: requestsFx.unreadable_error })])), { state: "needs-handle", error: requestsFx.unreadable_error });
  // an unreadable claim_author (the fallback itself) does not loop back into needs-handle
  assert.equal(claimState(statusOf([claim({ status: "failed", error: requestsFx.unreadable_error }, "claim_author")])).state, "none");
  // the newest claim counts (requests are newest first)
  assert.equal(claimState(statusOf([claim(null), { ...claim({ status: "rejected", reason: "x" }), id: "old" }])).state, "pending");
  const persona = { subdomain: null, accounts: [{ ...ALICE, following: [], error: null }], devices: [], banned: null };
  assert.equal(claimState(statusOf([], persona)).state, "claimed");
  const unclaimed = { ...persona, accounts: [{ ...persona.accounts[0], claimed: false }] };
  assert.equal(claimState(statusOf([], unclaimed)).state, "none");
});

test("fedlink radicaAccount: the claimed Radica mirror first", () => {
  const acc = (name: string, kind: string | null, claimedFlag = true) => ({ ...ALICE, name, kind, claimed: claimedFlag, following: [], error: null });
  const p = (accounts: any[]) => ({ subdomain: null, accounts, devices: [], banned: null });
  assert.equal(radicaAccount(null), null);
  assert.equal(radicaAccount(p([acc("a", "site")]))!.name, "a");
  assert.equal(radicaAccount(p([acc("a", "site"), acc("b", "radica")]))!.name, "b");
  assert.equal(radicaAccount(p([acc("b", "radica", false)])), null);
});

test("fedlink claim: claim_own_author sent once; done + account → claimed with the bridge's handle", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  const id = (await client.claim())!;
  assert.deepEqual((await myRequests(net)).entries.map((e) => e.request), [{ op: "claim_own_author" }]);
  assert.equal(claimState(await client.readStatus()).state, "pending");
  assert.equal(await client.claim(), null); // on its way: no second request
  await bridgeAnswers(net, 1, [[id, 2, JSON.parse(requestsFx.answer_claim_own)]]);
  assert.equal(claimState(await client.readStatus()).state, "pending");
  assert.equal(await client.claim(), null);
  await bridgeAnswers(net, 2, [[id, 2, JSON.parse(requestsFx.answer_claim_own)], ...personaEntries()]);
  const st = claimState(await client.readStatus());
  assert.equal(st.state, "claimed");
  assert.equal(st.state === "claimed" && st.handle, "@alice@radica.bridge.example");
  assert.equal(await client.claim(), null);
  assert.equal((await myRequests(net)).entries.length, 1);
  await rejectsCode(client.claimWithHandle("@alice@radica.bridge.example"), "claim-not-allowed");
});

test("fedlink claim: a refusal shows its reason and allows a new claim, never the handle fallback", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  const id = (await client.claim())!;
  await bridgeAnswers(net, 1, [[id, 2, JSON.parse(requestsFx.answer_claim_own_rejected)]]);
  const st = claimState(await client.readStatus());
  assert.deepEqual(st, { state: "none", reason: "no account of yours is mirrored here yet; try again in a few minutes" });
  await rejectsCode(client.claimWithHandle("@alice@radica.bridge.example"), "claim-not-allowed");
  const id2 = await client.claim();
  assert.ok(id2 && id2 !== id);
  assert.deepEqual((await myRequests(net)).entries.map((e) => e.request), [{ op: "claim_own_author" }, { op: "claim_own_author" }]);
});

test("fedlink claim: the dormant fallback, `claim_author` with the typed handle only after an unreadable-request `failed`", async () => {
  const { client, net, clock } = await env();
  await client.connect();
  await client.register();
  const id = (await client.claim())!;
  await bridgeAnswers(net, 1, [[id, 2, JSON.parse(requestsFx.answer_unreadable)]]);
  const st = claimState(await client.readStatus());
  assert.equal(st.state, "needs-handle");
  clock.now += 15_000; // the answer came a poll round later
  await rejectsCode(client.claim(), "claim-not-allowed");
  await rejectsCode(client.claimWithHandle("not a handle"), "claim-not-allowed");
  await rejectsCode(client.claimWithHandle("@a@b@c"), "claim-not-allowed");
  const fallbackId = await client.claimWithHandle(" alice@radica.bridge.example ");
  const log = await myRequests(net);
  assert.deepEqual(log.entries.map((e) => e.request), [{ op: "claim_own_author" }, { op: "claim_author", handle: "@alice@radica.bridge.example" }]);
  assert.equal(log.entries[1].id, fallbackId);
  // now pending again: no third request
  assert.equal(claimState(await client.readStatus()).state, "pending");
  await rejectsCode(client.claimWithHandle("@alice@radica.bridge.example"), "claim-not-allowed");
});

// ---------------------------------------------------------------- maintain: resend and re-register

test("fedlink maintain: unanswered requests resent and the registration raised after RESEND_MS (fake clock)", async () => {
  const { client, net, clock } = await env();
  await client.connect();
  await client.register();
  const id = (await client.claim())!;
  const v = (await myRequests(net)).version;
  clock.now += RESEND_MS - 1;
  assert.deepEqual(await client.maintain(await client.readStatus()), []);
  assert.equal(net.metaDeltas.length, 1);
  clock.now += 1;
  assert.deepEqual(await client.maintain(await client.readStatus()), ["registered", "resent"]);
  assert.equal(net.metaDeltas.length, 2);
  assert.equal(JSON.parse(net.metaDeltas[1]).registrations[0].counter, 1);
  const log = await myRequests(net);
  assert.equal(log.version, v + 1);
  assert.deepEqual(log.entries.map((e) => e.id), [id]); // same entries, next version
  // right after: nothing again until the next RESEND_MS
  assert.deepEqual(await client.maintain(await client.readStatus()), []);
  clock.now += RESEND_MS;
  assert.deepEqual(await client.maintain(await client.readStatus()), ["registered", "resent"]);
  assert.equal(JSON.parse(net.metaDeltas[2]).registrations[0].counter, 2);
});

test("fedlink maintain: a device the bridge knows is not re-registered; answered requests are not resent; named once", async () => {
  const { client, net, clock } = await env();
  await client.connect();
  await client.register();
  const id = (await client.claim())!;
  await bridgeAnswers(net, 1, [[id, 2, { request: { op: "claim_own_author" }, outcome: { status: "done", detail: "x" } }], ...personaEntries(ALICE, [{ app_key: keys.app.base58, name: null }])]);
  clock.now += 10 * RESEND_MS;
  assert.deepEqual(await client.maintain(await client.readStatus()), ["named"]);
  assert.equal(net.metaDeltas.length, 1);
  const log = await myRequests(net);
  assert.deepEqual(log.entries.at(-1)!.request, { op: "name_device", name: "Radica" });
  // the name request is in my log: not sent again (it waits for an answer and is resent instead)
  const out = await client.maintain(await client.readStatus());
  assert.ok(!out.includes("named"));
  assert.equal((await myRequests(net)).entries.filter((e) => (e.request as { op: string }).op === "name_device").length, 1);
});

// ---------------------------------------------------------------- outbox

test("fedlink outbox: writing before the claim is `not-claimed`", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  await client.readStatus();
  const before = net.writeCount;
  await rejectsCode(client.follow("gerda@gts.example"), "not-claimed");
  await rejectsCode(client.readOutboxes(), "not-claimed");
  await rejectsCode(client.readInbox(), "not-claimed");
  assert.equal(net.writeCount, before);
});

test("fedlink outbox: follow/unfollow/like/unlike appended to my signed outbox in fedlink's entry shape", async () => {
  const { client, net, clock } = await env();
  await client.connect();
  await client.register();
  await bridgeAnswers(net, 1, personaEntries());
  await client.readStatus();
  const name = portalOutboxName(ACCOUNT);
  const f = await client.follow(" @gerda@gts.example ");
  let s = (await net.shard(appPub, name))!;
  assert.equal(s.version, 1);
  assert.equal(s.text, `{"entries":[{"id":"${f}","at":${T0 / 1000},"type":"follow","actor":"@gerda@gts.example"}]}`);
  assert.equal(net.writes.at(-1)!.op, "put"); // a new shard: PUT with the code
  clock.now += 1000;
  const u = await client.unfollow("https://mastodon.example/users/bob");
  const l = await client.like("https://mastodon.example/users/bob/statuses/1");
  const ul = await client.unlike("https://mastodon.example/users/bob/statuses/1");
  s = (await net.shard(appPub, name))!;
  assert.equal(s.version, 4);
  assert.deepEqual(JSON.parse(s.text).entries.slice(1), [
    { id: u, at: T0 / 1000 + 1, type: "unfollow", actor: "https://mastodon.example/users/bob" },
    { id: l, at: T0 / 1000 + 1, type: "like", object: "https://mastodon.example/users/bob/statuses/1" },
    { id: ul, at: T0 / 1000 + 1, type: "unlike", object: "https://mastodon.example/users/bob/statuses/1" },
  ]);
  assert.equal(net.writes.at(-1)!.op, "update"); // existing shard: UPDATE with the whole state
  assert.equal(client.outboxes![0].mine, true);
  assert.deepEqual(client.outboxes![0].items.map((i) => i.id), [f, u, l, ul]);
});

test("fedlink outbox: entries this version cannot read are written back unchanged", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  await bridgeAnswers(net, 1, personaEntries());
  await client.readStatus();
  const name = portalOutboxName(ACCOUNT);
  await net.seedShard(APP, name, 3, outboxFx.with_unknown);
  const id = await client.like("https://x.example/n/2");
  const s = (await net.shard(appPub, name))!;
  assert.equal(s.version, 4);
  assert.equal(s.text, `${outboxFx.with_unknown.slice(0, -2)},{"id":"${id}","at":${T0 / 1000},"type":"like","object":"https://x.example/n/2"}]}`);
});

test("fedlink outbox: reply = <p> + escaped text with <br>, no mention; never a top-level post", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  await bridgeAnswers(net, 1, personaEntries());
  await client.readStatus();
  const name = portalOutboxName(ACCOUNT);
  const parent = "https://mastodon.example/users/bob/statuses/1";
  const id = await client.reply(parent, "  a < b & c\nsecond line ");
  const e6 = JSON.parse(outboxFx.entries.find((e: { id: string }) => e.id === "e6").text);
  const entry = JSON.parse((await net.shard(appPub, name))!.text).entries[0];
  assert.deepEqual(entry, { id, at: T0 / 1000, type: "post", content: e6.content, in_reply_to: parent });
  const plain = JSON.parse((await net.shard(appPub, name))!.text).entries[0].content as string;
  assert.doesNotMatch(plain, /h-card|@bob|<a /);
  const writes = net.writeCount;
  await rejectsCode(client.write({ type: "post", content: "<p>top level</p>" }), "invalid");
  await rejectsCode(client.reply(parent, "   "), "invalid");
  await rejectsCode(client.reply(parent, "x".repeat(MAX_REPLY_CHARS + 1)), "invalid");
  await rejectsCode(client.reply("https://radica.bridge.example/notes/1", "hi"), "invalid"); // the bridge's own
  await rejectsCode(client.reply("http://mastodon.example/n/1", "hi"), "invalid"); // http only on a testnet
  await rejectsCode(client.reply("not a url", "hi"), "invalid");
  assert.equal(net.writeCount, writes);
  // exactly MAX_REPLY_CHARS (in code points) is fine
  await client.reply(parent, "é".repeat(MAX_REPLY_CHARS));
  assert.equal(JSON.parse((await net.shard(appPub, name))!.text).entries.length, 2);
});

test("fedlink aliases: set_aliases for the claimed handle, checked and deduplicated before any write", async () => {
  const pre = await env();
  await pre.client.connect();
  await pre.client.register();
  await pre.client.readStatus();
  await rejectsCode(pre.client.setAliases(["old@m.example"]), "not-claimed");
  const { client, net } = await claimed();
  const writes = net.writeCount;
  for (const bad of [["gerda"], ["alice@radica.bridge.example"], ["https://bridge.example/users/a"], Array.from({ length: 11 }, (_, i) => `u${i}@m.example`)]) {
    await rejectsCode(client.setAliases(bad), "invalid");
  }
  assert.equal(net.writeCount, writes);
  const id = await client.setAliases([" old@m.example ", "", "old@m.example", "https://n.example/users/old"]);
  const sent = (await myRequests(net)).entries.find((e) => e.id === id)!;
  assert.deepEqual(sent.request, { op: "set_aliases", handle: ALICE.handle, aliases: ["old@m.example", "https://n.example/users/old"] });
  const cleared = await client.setAliases([]);
  assert.deepEqual((await myRequests(net)).entries.find((e) => e.id === cleared)!.request, { op: "set_aliases", handle: ALICE.handle, aliases: [] });
});

test("fedlink outbox: targets the bridge refuses are `invalid` before any write; http only with allowHttp", async () => {
  const { client, net } = await env();
  await client.connect();
  await client.register();
  await bridgeAnswers(net, 1, personaEntries());
  await client.readStatus();
  const writes = net.writeCount;
  for (const bad of ["", "gerda", "alice@radica.bridge.example", "http://gts.example/users/gerda", "https://bridge.example/users/a"]) {
    await rejectsCode(client.follow(bad), "invalid");
  }
  await rejectsCode(client.like("http://gts.example/n/1"), "invalid");
  await rejectsCode(client.unlike("javascript:alert(1)"), "invalid");
  assert.equal(net.writeCount, writes);
  // a testnet build (bridge in debug mode) takes http
  const t = await claimed({ allowHttp: true, bridge: BRIDGE_CFG });
  await t.client.follow("http://localhost:7723/users/gerda");
  await t.client.like("http://localhost:7723/users/gerda/statuses/1");
  assert.equal(JSON.parse((await t.net.shard(appPub, portalOutboxName(ACCOUNT)))!.text).entries.length, 2);
});

test("fedlink outbox: a lost append is retried once and kept; twice lost is `write-failed`", async () => {
  const { client, net } = await claimed();
  const name = portalOutboxName(ACCOUNT);
  await client.follow("gerda@gts.example");
  net.drop.set(name, 1);
  const id = await client.like("https://gts.example/n/1");
  const s = (await net.shard(appPub, name))!;
  assert.equal(s.version, 2);
  assert.deepEqual(JSON.parse(s.text).entries.map((e: { id: string }) => e.id).at(-1), id);
  net.drop.set(name, 2);
  await rejectsCode(client.like("https://gts.example/n/2"), "write-failed");
  assert.equal(JSON.parse((await net.shard(appPub, name))!.text).entries.length, 2);
});

test("fedlink outbox: other devices' outboxes read (mine first), a forged one left out", async () => {
  const { client, net } = await claimed();
  const name = portalOutboxName(ACCOUNT);
  await net.seedShard(OTHER, name, 5, encodeLog([outboxItem("o1", T0 / 1000, { type: "follow", actor: "erin@mastodon.example" }).raw as object]));
  await client.follow("gerda@gts.example");
  const boxes = await client.readOutboxes();
  assert.deepEqual(boxes.map((b) => [b.appKey, b.mine, b.version, b.exists]), [[appPub, true, 1, true], [otherPub, false, 5, true]]);
  assert.deepEqual(boxes[1].items.map((i) => i.command), [{ type: "follow", actor: "erin@mastodon.example" }]);
  // the other device's outbox replaced by one I signed: not that device's, left out
  net.states.set(shardKey(otherPub, name).encode(), net.states.get(shardKey(appPub, name).encode())!);
  assert.deepEqual((await client.readOutboxes()).map((b) => b.appKey), [appPub]);
});

const follows = (n: number, at: number, type: "follow" | "unfollow" = "follow") =>
  Array.from({ length: n }, (_, i) => outboxItem(`f${type}${at}-${i}`, at, { type, actor: `u${i}@x.example` }).raw as object);
const likes = (n: number, at: number) => Array.from({ length: n }, (_, i) => outboxItem(`l${at}-${i}`, at, { type: "like", object: `https://x.example/n/${i}` }).raw as object);

test("fedlink limits: 100 follows+unfollows a day over all my outboxes, refused without a write", async () => {
  const { client, net, clock } = await claimed();
  const now = T0 / 1000;
  const name = portalOutboxName(ACCOUNT);
  await net.seedShard(OTHER, name, 1, encodeLog([...follows(60, now - 3600), ...follows(39, now - 60, "unfollow")]));
  await net.seedShard(APP, name, 1, encodeLog(follows(200, now - 86_400))); // older than 24 h: not counted
  await client.follow("gerda@gts.example"); // the 100th
  const writes = net.writeCount;
  await assert.rejects(client.follow("bob@mastodon.example"), (e: unknown) => e instanceof FedlinkError && e.code === "limit" && /100 follows/.test(e.message));
  await rejectsCode(client.unfollow("gerda@gts.example"), "limit");
  assert.equal(net.writeCount, writes);
  await client.like("https://x.example/n/1"); // likes are counted apart
  // a day later the old ones age out
  clock.now += 86_400_000;
  await client.follow("bob@mastodon.example");
});

test("fedlink limits: 2000 followed accounts stop follows, not unfollows", async () => {
  const following = Array.from({ length: MAX_FOLLOWING }, (_, i) => ({ actor: `https://x.example/u/${i}`, handle: null, accepted: true }));
  const { client, net } = await claimed({}, { ...ALICE, following });
  const writes = net.writeCount;
  await assert.rejects(client.follow("gerda@gts.example"), (e: unknown) => e instanceof FedlinkError && e.code === "limit" && /2000/.test(e.message));
  assert.equal(net.writeCount, writes);
  await client.unfollow("https://x.example/u/1");
});

test("fedlink limits: 500 likes+unlikes a day over all my outboxes", async () => {
  const { client, net } = await claimed();
  const now = T0 / 1000;
  const name = portalOutboxName(ACCOUNT);
  await net.seedShard(OTHER, name, 1, encodeLog(likes(300, now - 10)));
  await net.seedShard(APP, name, 1, encodeLog(likes(199, now - 10)));
  await client.unlike("https://x.example/n/1"); // the 500th
  const writes = net.writeCount;
  await assert.rejects(client.like("https://x.example/n/2"), (e: unknown) => e instanceof FedlinkError && e.code === "limit" && /500 likes/.test(e.message));
  await rejectsCode(client.unlike("https://x.example/n/2"), "limit");
  assert.equal(net.writeCount, writes);
  await client.follow("gerda@gts.example"); // follows are counted apart
  await client.reply("https://x.example/n/2", "replies are not limited here");
});

test("fedlink outboxCounts / limitReason (pure)", () => {
  const now = 1_000_000;
  const items = [...follows(3, now - 10), ...follows(2, now - 86_400), ...likes(4, now - 86_399), { id: "r", at: now, type: "react" }];
  const parsed: DeviceOutbox = { appKey: appPub, mine: true, version: 1, exists: true, items: items.map((raw: any) => ({ id: raw.id, at: raw.at, command: raw.type === "react" ? null : (raw.type === "like" ? { type: "like", object: raw.object } : { type: raw.type, actor: raw.actor }), raw })) };
  assert.deepEqual(outboxCounts([parsed, { ...parsed, appKey: otherPub, mine: false }], now, 7), { follows: 6, likes: 8, following: 7 });
  assert.deepEqual(outboxCounts([], now, 0), { follows: 0, likes: 0, following: 0 });
  const at = (follows: number, likes: number, following: number) => ({ follows, likes, following });
  assert.equal(limitReason({ type: "follow", actor: "a@b" }, at(FOLLOWS_PER_DAY - 1, 0, MAX_FOLLOWING - 1)), null);
  assert.match(limitReason({ type: "follow", actor: "a@b" }, at(FOLLOWS_PER_DAY, 0, 0))!, /100 follows/);
  assert.match(limitReason({ type: "unfollow", actor: "a@b" }, at(FOLLOWS_PER_DAY, 0, 0))!, /100 follows/);
  assert.match(limitReason({ type: "follow", actor: "a@b" }, at(0, 0, MAX_FOLLOWING))!, /2000/);
  assert.equal(limitReason({ type: "unfollow", actor: "a@b" }, at(0, 0, MAX_FOLLOWING)), null);
  assert.match(limitReason({ type: "like", object: "x" }, at(0, LIKES_PER_DAY, 0))!, /500 likes/);
  assert.match(limitReason({ type: "unlike", object: "x" }, at(0, LIKES_PER_DAY, 0))!, /500 likes/);
  assert.equal(limitReason({ type: "like", object: "x" }, at(1000, LIKES_PER_DAY - 1, 9999)), null);
  assert.equal(limitReason({ type: "post", content: "x", in_reply_to: "y" }, at(1000, 1000, 9999)), null);
});

// ---------------------------------------------------------------- inbox

const inboxKey = () => shardKey(bridgePub, inboxName(ACCOUNT));

test("fedlink inbox: the bridge-signed fixture inbox, parsed once per version", async () => {
  const { client, net } = await claimed();
  net.seedRaw(inboxKey(), unhex(inboxFx.shard.state), inboxFx.shard.name);
  const a = await client.readInbox();
  assert.equal(a.version, 12);
  assert.equal(a.changed, true);
  assert.deepEqual(a.entries.map((e) => e.id), inboxFx.read_ids); // the unknown `poll` entry skipped
  const b = await client.readInbox();
  assert.equal(b.changed, false);
  assert.equal(b.entries, a.entries); // not parsed again
  assert.deepEqual(client.inbox, { account: ACCOUNT, version: 12, entries: a.entries });
});

test("fedlink inbox: an edit or delete between versions rebuilds the entries from the whole log", async () => {
  const { client, net } = await claimed();
  net.seedRaw(inboxKey(), unhex(inboxFx.shard.state), inboxFx.shard.name);
  await client.readInbox();
  const log = JSON.parse(inboxFx.log);
  log.entries = log.entries.filter((e: { id: string }) => e.id !== "i3"); // deleted remotely
  log.entries.find((e: { id: string }) => e.id === "i2").content = "<p>edited</p>"; // Update replaces in place
  await net.seedShard(BRIDGE, inboxName(ACCOUNT), 13, JSON.stringify(log));
  const r = await client.readInbox();
  assert.equal(r.version, 13);
  assert.equal(r.changed, true);
  assert.deepEqual(r.entries.map((e) => e.id), ["i1", "i2", "i4", "i5", "i6"]);
  const i2 = r.entries.find((e) => e.id === "i2")!.item;
  assert.equal(i2.type === "note" && i2.content, "<p>edited</p>");
  // and back to fewer entries: nothing merged from the old version
  await net.seedShard(BRIDGE, inboxName(ACCOUNT), 14, encodeLog([]));
  assert.deepEqual((await client.readInbox()).entries, []);
});

test("fedlink inbox: an inbox not signed by the bridge is refused", async () => {
  const { client, net } = await claimed();
  const fake = await signShard(APP, inboxName(ACCOUNT), 99, enc.encode(JSON.parse(JSON.stringify(inboxFx.shard.payload))));
  net.seedRaw(inboxKey(), fake, "forged inbox");
  await rejectsCode(client.readInbox(), "bad-state");
  // missing inbox: version 0, empty
  const e2 = await claimed();
  assert.deepEqual(await e2.client.readInbox(), { version: 0, entries: [], changed: true });
});

test("fedlink inbox: a new client reuses the cached inbox of the same version; huge inboxes are not cached", async () => {
  const e = await claimed();
  e.net.seedRaw(inboxKey(), unhex(inboxFx.shard.state), inboxFx.shard.name);
  const first = await e.client.readInbox();
  const next = new FedlinkClient(e.deps);
  await next.connect();
  await next.readStatus();
  const again = await next.readInbox();
  assert.equal(again.changed, false);
  assert.deepEqual(again.entries, first.entries);
  // over INBOX_CACHE_BYTES: parsed, but not kept in storage
  const big = Array.from({ length: 600 }, (_, i) => ({ id: `n${i}`, at: 1, type: "note", object: `https://x.example/n/${i}`, actor: { id: "https://x.example/u", handle: "@u@x.example" }, content: "x".repeat(1000) }));
  await e.net.seedShard(BRIDGE, inboxName(ACCOUNT), 20, JSON.stringify({ entries: big }));
  const r = await e.client.readInbox();
  assert.equal(r.entries.length, 600);
  assert.ok(JSON.stringify(r.entries).length > INBOX_CACHE_BYTES);
  const cache = JSON.parse(e.store.getItem(fedlinkCacheKey(personaPub, keys.bridge.base58))!);
  assert.equal(cache.inbox, undefined);
});

// ---------------------------------------------------------------- refresh and polling

test("fedlink refresh: connect, register once, status, then outboxes and inbox once claimed", async () => {
  const { client, net } = await env();
  let snap = await client.refresh();
  assert.equal(snap.connection?.state, "connected");
  assert.equal(snap.error, null);
  assert.deepEqual(snap.claim, { state: "none" });
  assert.equal(snap.inbox, null);
  assert.equal(net.metaDeltas.length, 1);
  await bridgeAnswers(net, 1, personaEntries());
  net.seedRaw(inboxKey(), unhex(inboxFx.shard.state), inboxFx.shard.name);
  snap = await client.refresh();
  assert.equal(snap.claim.state, "claimed");
  assert.equal(snap.account?.name, ACCOUNT);
  // every device of the persona, mine first; neither has written an outbox yet
  assert.deepEqual(snap.outboxes.map((o) => [o.appKey, o.mine, o.version, o.exists]), [[appPub, true, 0, false], [otherPub, false, 0, false]]);
  assert.equal(snap.inbox?.version, 12);
  assert.equal(snap.inbox?.changed, true);
  assert.equal(net.metaDeltas.length, 1); // registered once
  snap = await client.refresh();
  assert.equal(snap.inbox?.changed, false);
  // two calls at once share one round
  const [x, y] = [client.refresh(), client.refresh()];
  assert.equal(x, y);
  assert.equal(await x, await y);
});

test("fedlink refresh: errors become the snapshot's error, never a throw", async () => {
  const { client, net } = await claimed();
  await net.seedShard(OTHER, "x", 1, "{}");
  net.states.set(shardKey(bridgePub, responsesName(appPub)).encode(), net.states.get(shardKey(otherPub, "x").encode())!);
  const snap = await client.refresh();
  assert.equal(snap.errorCode, "bad-state");
  assert.match(snap.error!, /not signed by the bridge/);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait until `cond()` holds (rounds sign and verify, so they take a while on a busy machine). */
async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

test("fedlink polling: rounds start at once and repeat; stop ends them; constants", async () => {
  assert.deepEqual([POLL_MS, POLL_WAITING_MS, RESEND_MS], [60_000, 15_000, 120_000]);
  const { client } = await claimed();
  const seen: number[] = [];
  const stop = client.startPolling((s) => seen.push(s.status?.responsesVersion ?? -1), { intervalMs: 10, waitingMs: 10 });
  assert.equal(client.polling, true);
  await until(() => seen.length >= 3, "three rounds");
  assert.deepEqual(seen.slice(0, 3), [1, 1, 1]);
  stop();
  assert.equal(client.polling, false);
  const n = seen.length;
  await sleep(150);
  assert.equal(seen.length, n);
  // a second startPolling replaces the first: the first never reports again
  const a: number[] = [];
  const b: number[] = [];
  client.startPolling(() => a.push(1), { intervalMs: 10 });
  client.startPolling(() => b.push(1), { intervalMs: 10 });
  await until(() => b.length >= 2, "two rounds of the second poller");
  client.stopPolling();
  assert.equal(a.length, 0);
  assert.equal(client.polling, false);
});

test("fedlink polling: skipped while hidden; waits less while a request is unanswered", async () => {
  const { client } = await claimed();
  let visible = false;
  let asked = 0;
  const seen: number[] = [];
  client.startPolling(() => seen.push(1), { visible: () => (asked++, visible), intervalMs: 10, waitingMs: 10 });
  await until(() => asked >= 3, "visibility checks");
  assert.equal(seen.length, 0); // hidden: no round
  visible = true;
  await until(() => seen.length >= 1, "a round once visible");
  client.stopPolling();
  // a pending claim: the waiting interval applies, not the long one
  const e = await env();
  await e.client.connect();
  await e.client.register();
  await e.client.claim();
  const rounds: string[] = [];
  e.client.startPolling((s) => rounds.push(s.claim.state), { intervalMs: 3_600_000, waitingMs: 10 });
  await until(() => rounds.length >= 2, "a second round within the waiting interval");
  e.client.stopPolling();
  assert.ok(rounds.every((r) => r === "pending"));
  // nothing waiting: the long interval applies (no second round soon)
  const c = await claimed();
  const quiet: number[] = [];
  c.client.startPolling(() => quiet.push(1), { intervalMs: 3_600_000, waitingMs: 10 });
  await until(() => quiet.length >= 1, "the first round");
  await sleep(150);
  c.client.stopPolling();
  assert.equal(quiet.length, 1);
});

// ---------------------------------------------------------------- sign-out and the cache

test("fedlink sign-out: calls fail with `signed-out`, polling stops itself, the persona's cache is dropped", async () => {
  const { client, who, store } = await claimed({ store: safeStorage });
  const key = fedlinkCacheKey(personaPub, keys.bridge.base58);
  assert.ok(store.getItem(key));
  who.id = null;
  await rejectsCode(client.readStatus(), "signed-out");
  await rejectsCode(client.follow("gerda@gts.example"), "signed-out");
  await rejectsCode(client.certificate(), "signed-out");
  assert.equal(await client.cachedPersona(), null);
  const snaps: string[] = [];
  client.startPolling((s) => snaps.push(s.errorCode ?? "ok"), { intervalMs: 10, waitingMs: 10 });
  await until(() => snaps.length >= 1, "the first round");
  await sleep(100);
  assert.deepEqual(snaps, ["signed-out"]);
  assert.equal(client.polling, false);
  // what the UI does on sign-out (ui-3): drop this persona's caches and claim marker (TASK-112)
  assert.ok(safeStorage.getItem(fedlinkClaimKey(personaPub, keys.bridge.base58)));
  assert.equal(dropFedlinkCache(personaPub), 2);
  assert.equal(safeStorage.getItem(key), null);
  assert.equal(safeStorage.getItem(fedlinkClaimKey(personaPub, keys.bridge.base58)), null);
});

test("fedlink cache: per persona and bridge key; another app key starts over", async () => {
  const store = new MemStore();
  const a = await claimed({ store });
  assert.ok(await a.client.cachedPersona());
  // another bridge key: its own cache, empty
  const other = await env({ store, bridge: { domain: "bridge.example", key: keys.other.base58 } });
  assert.equal(await other.client.cachedPersona(), null);
  assert.deepEqual([...store.m.keys()].sort(), [fedlinkCacheKey(personaPub, keys.bridge.base58), fedlinkClaimKey(personaPub, keys.bridge.base58)].sort());
  // another persona: nothing
  const p2 = await env({ store, identity: { persona: otherPub } });
  assert.equal(await p2.client.cachedPersona(), null);
  // the same persona with another app key: the old entries are not used
  const k2 = await env({ store, identity: { appSecret: OTHER } });
  assert.equal(await k2.client.cachedPersona(), null);
  // a damaged cache is a fresh start
  store.setItem(fedlinkCacheKey(personaPub, keys.bridge.base58), "{oops");
  assert.equal(await a.client.cachedPersona(), null);
});
