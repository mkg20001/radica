// Radica's client of a fedlink bridge (TASK-105, Plan §1): find the bridge's meta contract for Radica's app path,
// register this device's app key with the persona's sign-in certificate, send sealed requests (claim the mirrored
// account, name the device) and read the sealed answers. The wire formats are `fedlinkWire.ts`; the network, the
// identity, the clock and the cache come in through `FedlinkDeps` so tests run it against a fake net.
//
// Keys: the request log, the outbox and the sealing use Radica's app key (Viso's handed key is the same on every
// device, so one request log per persona; a local persona has one per device). The certificate is the session's; when
// it names another app key, a local persona mints a fresh one (it holds the seed), a Viso persona must sign in again.
import type { ContractKey } from "@freenetorg/freenet-stdlib";
import * as ed from "@noble/ed25519";
import { pointerKey } from "./pointer.ts";
import { assertFedlinkBridgeAllowed, fedlinkCacheKey, fedlinkDomainMismatch, fedlinkKeyHex, writeFedlinkClaim, type FedlinkBridge } from "./fedlinkConfig.ts";
import { fromBase58 } from "./base58.ts";
import {
  FOLLOWS_PER_DAY,
  LIKES_PER_DAY,
  MAX_FOLLOWING,
  META_APP_ID,
  REQUESTS,
  bareCredential,
  certAppKey,
  certPath,
  claimAuthor,
  claimOwnAuthor,
  connectChallenge,
  connectMessage,
  encodeLog,
  encodeOutbox,
  findRegistration,
  followTarget,
  inboxName,
  hex,
  isFinal,
  isUnreadableRequest,
  metaKey as wireMetaKey,
  metaParams,
  nameDevice as nameDeviceRequest,
  setAliases as setAliasesRequest,
  MAX_ALIASES,
  newEntryId,
  openSealed,
  outboxItem,
  parseInbox,
  parseLogEntries,
  parseOutbox,
  parseMetaState,
  parseRequest,
  portalOutboxName,
  readResponses,
  registrationDelta,
  remoteUrl,
  replyContent,
  responsesName,
  seal,
  shardCodeOk,
  shardKey,
  shardParams,
  signRegistration,
  signShard,
  unhex,
  verifyShard,
  verifySignedConfig,
  type BridgeConfig,
  type Command,
  type FedlinkCert,
  type InboxEntry,
  type MetaState,
  type Outcome,
  type OutboxItem,
  type OwnedAccount,
  type PersonaState,
  type RawEntry,
  type Request,
} from "./fedlinkWire.ts";

/** How long a request or a registration may go unseen by the bridge before it is sent again (as the portal does). */
export const RESEND_MS = 2 * 60 * 1000;
/** What this client calls the device in the bridge's device list. */
export const DEVICE_NAME = "Radica";
/** Poll the bridge every minute while signed in and visible; faster while it has not answered something yet. */
export const POLL_MS = 60 * 1000;
export const POLL_WAITING_MS = 15 * 1000;
/** Longest reply sent to the fediverse (Mastodon's default post length). */
export const MAX_REPLY_CHARS = 500;
/** The parsed inbox is cached in storage only up to this size (a full inbox shard may be 4 MiB). */
export const INBOX_CACHE_BYTES = 512 * 1024;

// ---------------------------------------------------------------- dependencies

/** The few network calls the client makes. `get` returns null when the network has no such contract; `fetchCode`
 *  asks the node to fetch the contract's code too (needed before updating a contract it never ran). */
export interface FedlinkNet {
  get(key: ContractKey, fetchCode?: boolean): Promise<Uint8Array | null>;
  put(key: ContractKey, code: Uint8Array, params: Uint8Array, state: Uint8Array): Promise<void>;
  update(key: ContractKey, delta: Uint8Array): Promise<void>;
}

/** Who talks to the bridge. */
export interface FedlinkIdentity {
  /** Persona key, hex. */
  persona: string;
  /** Radica's app key (32-byte ed25519 seed). */
  appSecret: Uint8Array;
  /** The session's sign-in certificate (whoiam/Viso `Cert`). */
  cert: FedlinkCert | null;
  /** A local persona's seed (hex), to mint a certificate for the current app key; null for Viso personas. */
  personaSecret: string | null;
}

export interface FedlinkStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export interface FedlinkDeps {
  net: FedlinkNet;
  bridge: FedlinkBridge;
  /** The signed-in identity, or null (signed out). */
  identity: () => Promise<FedlinkIdentity | null>;
  /** Radica's app path (`appPath()`): the published one, or a testnet build's own. */
  appPath: string;
  /** The shard contract code (checked against `SHARD_CODE_HASH` before any PUT). */
  shardCode: () => Promise<Uint8Array>;
  /** Cache storage (public data; `safeStorage` in the app). */
  store: FedlinkStore;
  /** Clock, unix ms. */
  now?: () => number;
  /** Random bytes (entry ids come from `newEntryId`, nonces from here). */
  random?: (n: number) => Uint8Array;
  /** Accept `http://` follow targets, like objects and reply parents (a testnet build, whose bridge runs in `debug`). */
  allowHttp?: boolean;
}

/** Errors the UI tells apart by `code`. */
export class FedlinkError extends Error {
  code: "signed-out" | "signin-needed" | "not-connected" | "not-claimed" | "write-failed" | "claim-not-allowed" | "invalid" | "limit" | "bad-state";
  constructor(code: FedlinkError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- results

export type FedlinkConnection =
  | { state: "connected"; config: BridgeConfig; metaKey: ContractKey; params: Uint8Array; meta: MetaState }
  /** No Radica meta contract (an older bridge, or Radica missing from its `client_apps`), no meta pointer, a pointer or
   *  config that does not verify, or a config naming another domain (`domain`: the bridge's own). */
  | { state: "unsupported"; reason: "no-pointer" | "bad-pointer" | "no-meta" | "bad-config" | "domain"; domain?: string }
  | { state: "unreachable"; error: string };

/** One request of the persona, from my request log or answered for another device. */
export interface RequestStatus {
  id: string;
  /** Unix seconds. */
  at: number;
  /** Null when neither side can read it. */
  request: Request | null;
  /** Null while the bridge has not answered. */
  outcome: Outcome | null;
  /** In this device's request log (the others are another device's of the persona). */
  mine: boolean;
}

export interface FedlinkStatus {
  /** The persona as the bridge sees it; null until it has seen this device's registration. */
  persona: PersonaState | null;
  /** Newest first. */
  requests: RequestStatus[];
  /** Version of the responses shard read (0: none yet). */
  responsesVersion: number;
}

export type ClaimState =
  /** Nothing asked yet (or the last claim was refused: `reason`). */
  | { state: "none"; reason?: string }
  /** A claim is on its way (unanswered or pending at the bridge). */
  | { state: "pending"; requestId: string }
  /** Claimed: the account and its handle (from the bridge, never computed). */
  | { state: "claimed"; account: OwnedAccount; handle: string }
  /** The bridge could not read `claim_own_author` (an old bridge): the user types the handle (`claim_author`). */
  | { state: "needs-handle"; error: string };

/** One device's outbox for the claimed account. */
export interface DeviceOutbox {
  /** The device's app key, hex. */
  appKey: string;
  /** This device's own outbox. */
  mine: boolean;
  version: number;
  exists: boolean;
  /** Every entry, readable or not (`command` null): unreadable ones are kept on a rewrite. */
  items: OutboxItem[];
}

export interface InboxCache {
  account: string;
  version: number;
  entries: InboxEntry[];
}

/** What one round (`refresh`) found, for the UI. */
export interface FedlinkSnapshot {
  connection: FedlinkConnection | null;
  status: FedlinkStatus | null;
  claim: ClaimState;
  account: OwnedAccount | null;
  outboxes: DeviceOutbox[];
  /** Null until claimed. `changed`: a new inbox version this round (rebuild the cards). */
  inbox: { version: number; entries: InboxEntry[]; changed: boolean } | null;
  /** What went wrong this round, as text (the rest of the snapshot is what was read before it). */
  error: string | null;
  /** Its `FedlinkError` code, when it was one (`signed-out` stops polling; `signin-needed`: ask for a new sign-in). */
  errorCode?: FedlinkError["code"];
}

/** How many limited commands my outboxes carried out in the last 24 h (by entry time), and how many accounts I follow. */
export interface OutboxCounts {
  follows: number;
  likes: number;
  following: number;
}

/** Count the follows+unfollows and likes+unlikes written in the 24 h before `nowSec` over all outboxes (pure). The
 *  bridge counts what it carried out, so this is a precheck, not the bridge's verdict. */
export function outboxCounts(outboxes: readonly DeviceOutbox[], nowSec: number, following: number): OutboxCounts {
  let follows = 0;
  let likes = 0;
  for (const o of outboxes) {
    for (const i of o.items) {
      if (!i.command || i.at === null || nowSec - i.at >= 86_400) continue;
      if (i.command.type === "follow" || i.command.type === "unfollow") follows++;
      else if (i.command.type === "like" || i.command.type === "unlike") likes++;
    }
  }
  return { follows, likes, following };
}

/** Why `command` would go over a bridge limit now (the text to show), or null (pure). */
export function limitReason(command: Command, c: OutboxCounts): string | null {
  if (command.type === "follow" || command.type === "unfollow") {
    if (c.follows >= FOLLOWS_PER_DAY) return `${FOLLOWS_PER_DAY} follows and unfollows a day at most; try again tomorrow.`;
    if (command.type === "follow" && c.following >= MAX_FOLLOWING) return `${MAX_FOLLOWING} followed accounts at most; unfollow some first.`;
  }
  if ((command.type === "like" || command.type === "unlike") && c.likes >= LIKES_PER_DAY) return `${LIKES_PER_DAY} likes a day at most; try again tomorrow.`;
  return null;
}

const errorText = (e: unknown): string => String((e as Error)?.message ?? e);

/** The account a persona claimed: its Radica mirror (`kind` "radica") first, else any claimed one. */
export function radicaAccount(persona: PersonaState | null | undefined): OwnedAccount | null {
  const claimed = (persona?.accounts ?? []).filter((a) => a.claimed);
  return claimed.find((a) => a.kind === "radica") ?? claimed[0] ?? null;
}

/** Start the bridge at boot (TASK-112, pure): this persona's durable claim marker is set, or the cached persona has a
 *  claimed account, or the Fediverse tab is open. A persona that never claimed waits for the tab. */
export function fedlinkAutostart(o: { marker: { handle: string } | null; cached: PersonaState | null | undefined; tabOpen: boolean }): boolean {
  return !!o.marker || !!radicaAccount(o.cached) || o.tabOpen;
}

const isClaim = (r: Request | null): boolean => r?.op === "claim_own_author" || r?.op === "claim_author";

/** Where the claim stands, from a status (pure). */
export function claimState(status: FedlinkStatus | null): ClaimState {
  const account = radicaAccount(status?.persona);
  if (account) return { state: "claimed", account, handle: account.handle };
  const last = status?.requests.find((r) => isClaim(r.request)); // newest first
  if (!last) return { state: "none" };
  if (!last.outcome || !isFinal(last.outcome)) return { state: "pending", requestId: last.id };
  if (last.request?.op === "claim_own_author" && isUnreadableRequest(last.outcome)) {
    return { state: "needs-handle", error: (last.outcome as { error: string }).error };
  }
  if (last.outcome.status === "done") return { state: "pending", requestId: last.id }; // claimed, state not in yet
  const o = last.outcome as { reason?: string; error?: string };
  return { state: "none", reason: o.reason ?? o.error };
}

// ---------------------------------------------------------------- cache

interface Cache {
  v: 1;
  /** App key (hex) the entries below are for: another key starts over. */
  appKey?: string;
  /** A certificate minted for a local persona and this app key (kept: a new one each time would be ignored). */
  cert?: FedlinkCert;
  /** When this device last sent its registration (ms), and with which counter. */
  registeredAt?: number;
  counter?: number;
  /** When the request log was last written or resent (ms). */
  requestsAt?: number;
  persona?: PersonaState | null;
  responsesVersion?: number;
  /** Used by the outbox/inbox half. */
  [k: string]: unknown;
}

// ---------------------------------------------------------------- the client

export class FedlinkClient {
  readonly deps: FedlinkDeps;
  readonly bridgeHex: string;
  connection: FedlinkConnection | null = null;
  status: FedlinkStatus | null = null;
  /** The persona's devices' outboxes for the claimed account, as last read (mine first). */
  outboxes: DeviceOutbox[] | null = null;
  /** The claimed account's inbox as last parsed. */
  inbox: InboxCache | null = null;
  private code: Promise<Uint8Array> | null = null;
  private round: Promise<FedlinkSnapshot> | null = null;
  private stopper: (() => void) | null = null;

  constructor(deps: FedlinkDeps) {
    this.deps = deps;
    this.bridgeHex = fedlinkKeyHex(deps.bridge.key);
  }

  protected now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  protected random(n: number): Uint8Array {
    return this.deps.random?.(n) ?? crypto.getRandomValues(new Uint8Array(n));
  }

  // ---- identity and cache

  /** The identity, or a `signed-out` error. */
  protected async me(): Promise<FedlinkIdentity & { appKey: string }> {
    const id = await this.deps.identity();
    if (!id) throw new FedlinkError("signed-out", "Sign in to use the fediverse bridge.");
    return { ...id, appKey: hex(await ed.getPublicKeyAsync(id.appSecret)) };
  }

  protected cacheKey(persona: string): string {
    return fedlinkCacheKey(persona, this.deps.bridge.key);
  }

  protected readCache(persona: string, appKey: string): Cache {
    try {
      const c = JSON.parse(this.deps.store.getItem(this.cacheKey(persona)) ?? "") as Cache;
      if (c?.v === 1 && c.appKey === appKey) return c;
    } catch {
      /* none or damaged: start over */
    }
    return { v: 1, appKey };
  }

  protected writeCache(persona: string, c: Cache): void {
    try {
      this.deps.store.setItem(this.cacheKey(persona), JSON.stringify(c));
    } catch {
      /* full storage: the cache is only a cache */
    }
  }

  protected patchCache(persona: string, appKey: string, patch: Partial<Cache>): Cache {
    const c = { ...this.readCache(persona, appKey), ...patch };
    this.writeCache(persona, c);
    return c;
  }

  /** The certificate to register with: the session's when it names this app key for Radica's path; else a local
   *  persona's freshly minted one (kept in the cache); else a `signin-needed` error (a Viso persona). */
  async certificate(): Promise<FedlinkCert> {
    const id = await this.me();
    const fits = (c: FedlinkCert | null | undefined): c is FedlinkCert => !!c && certAppKey(c) === id.appKey && certPath(c) === this.deps.appPath;
    if (fits(id.cert)) return id.cert;
    const cache = this.readCache(id.persona, id.appKey);
    if (fits(cache.cert)) return cache.cert;
    if (!id.personaSecret) {
      throw new FedlinkError("signin-needed", "Your sign-in names another device key. Sign in with Viso again to use the bridge.");
    }
    const base = `http://127.0.0.1:7509${this.deps.appPath}`;
    const challenge = connectChallenge(id.appKey, hex(this.random(16)));
    const ts = this.now();
    const sig = hex(await ed.signAsync(connectMessage(id.persona, base, challenge, ts), unhex(id.personaSecret)));
    const cert: FedlinkCert = { base, challenge, ts, sig };
    this.patchCache(id.persona, id.appKey, { cert });
    return cert;
  }

  // ---- shards

  protected shardCode(): Promise<Uint8Array> {
    return (this.code ??= this.deps.shardCode().then((code) => {
      if (!shardCodeOk(code)) throw new FedlinkError("bad-state", "The shard contract code does not match the pinned hash.");
      return code;
    }).catch((e) => {
      this.code = null;
      throw e;
    }));
  }

  /** A shard's verified state (version 0, empty payload when the network has none). Null when the network holds a
   *  state that writer did not sign. */
  protected async readShard(writerHex: string, name: string, fetchCode = false): Promise<{ version: number; payload: Uint8Array; exists: boolean } | null> {
    const raw = await this.deps.net.get(shardKey(writerHex, name), fetchCode);
    const v = await verifyShard(raw ?? new Uint8Array(), writerHex, name);
    return v ? { ...v, exists: !!raw?.length } : null;
  }

  /** Write a shard I sign: UPDATE with the whole state when it exists, else PUT it with the shard code (also when the
   *  update is refused, e.g. a node that has not got the code). */
  protected async writeShard(secret: Uint8Array, writerHex: string, name: string, version: number, payload: Uint8Array, exists: boolean): Promise<void> {
    const state = await signShard(secret, name, version, payload);
    const key = shardKey(writerHex, name);
    if (exists) {
      try {
        await this.deps.net.update(key, state);
        return;
      } catch {
        /* fall through to a PUT */
      }
    }
    await this.deps.net.put(key, await this.shardCode(), shardParams(writerHex, name), state);
  }

  // ---- connect and register

  /** Find the bridge's meta contract for Radica's app path and check its signed config. Never throws: a network error
   *  is `unreachable`. Writes happen only after this found the contract (`connected`). */
  async connect(): Promise<FedlinkConnection> {
    this.connection = await this.findMeta().catch((e): FedlinkConnection => ({ state: "unreachable", error: String((e as Error)?.message ?? e) }));
    return this.connection;
  }

  private async findMeta(): Promise<FedlinkConnection> {
    const pointer = await this.deps.net.get(pointerKey(this.bridgeHex, META_APP_ID));
    if (!pointer?.length) return { state: "unsupported", reason: "no-pointer" };
    const key = await wireMetaKey(this.bridgeHex, pointer, this.deps.appPath);
    if (!key) return { state: "unsupported", reason: "bad-pointer" };
    const raw = await this.deps.net.get(key, true);
    if (!raw?.length) return { state: "unsupported", reason: "no-meta" };
    const params = metaParams(this.bridgeHex, this.deps.appPath);
    const meta = parseMetaState(raw);
    const config = meta && (await verifySignedConfig(meta.config, this.bridgeHex, params));
    if (!meta || !config) return { state: "unsupported", reason: "bad-config" };
    const other = fedlinkDomainMismatch(this.deps.bridge, config.domain);
    if (other !== null) return { state: "unsupported", reason: "domain", domain: other };
    return { state: "connected", config, metaKey: key, params, meta };
  }

  /** The connection, or a `not-connected` error: nothing is written to a bridge without Radica's meta contract. */
  protected connected(): Extract<FedlinkConnection, { state: "connected" }> {
    const c = this.connection;
    if (c?.state !== "connected") throw new FedlinkError("not-connected", "This bridge does not support Radica (or it was not reached).");
    return c;
  }

  /** Register this device's app key with the meta contract (after making sure its request log exists, so the bridge
   *  can read it at once). Once per bridge, persona and app key: nothing is sent when the meta state has my
   *  registration, unless `again` (the bridge has not seen it): then it goes out with its counter raised. */
  async register(again = false): Promise<"registered" | "sent"> {
    const conn = this.connected();
    const id = await this.me();
    const cert = await this.certificate();
    const requests = await this.readShard(id.appKey, REQUESTS, true);
    if (!requests) throw new FedlinkError("bad-state", "This device's request log on the network is not signed by it.");
    if (!requests.exists) await this.writeShard(id.appSecret, id.appKey, REQUESTS, 1, encodeLog([]), false);
    // The node's copy may be newer than the one connect() saw.
    const fresh = await this.deps.net.get(conn.metaKey, true).catch(() => null);
    const meta = (fresh?.length && parseMetaState(fresh)) || conn.meta;
    const mine = findRegistration(meta, id.persona, id.appKey);
    const cache = this.readCache(id.persona, id.appKey);
    if (mine && !again) {
      if (cache.registeredAt === undefined) this.patchCache(id.persona, id.appKey, { registeredAt: this.now(), counter: mine.counter ?? 0 });
      return "registered";
    }
    const counter = mine ? Math.max(mine.counter ?? 0, cache.counter ?? 0) + 1 : again && cache.counter !== undefined ? cache.counter + 1 : 0;
    const reg = await signRegistration(bareCredential(id.persona, cert), id.appSecret, conn.params, counter);
    await this.deps.net.update(conn.metaKey, registrationDelta(reg));
    this.patchCache(id.persona, id.appKey, { registeredAt: this.now(), counter });
    return "sent";
  }

  // ---- requests

  /** My request log: version, raw entries. */
  protected async requestLog(id: { appKey: string }): Promise<{ version: number; entries: RawEntry[]; exists: boolean }> {
    const s = await this.readShard(id.appKey, REQUESTS, true);
    if (!s) throw new FedlinkError("bad-state", "This device's request log on the network is not signed by it.");
    const entries = parseLogEntries(s.payload);
    if (!entries) throw new FedlinkError("bad-state", "This device's request log is not a log.");
    return { version: s.version, entries, exists: s.exists };
  }

  /** Append a sealed request to my request log (version + 1), read it back and retry once when the append was lost
   *  (another device with the same app key wrote at the same time). Returns the entry id. */
  async send(request: Request): Promise<string> {
    this.connected();
    const id = await this.me();
    const entryId = newEntryId();
    for (let attempt = 0; attempt < 2; attempt++) {
      const log = await this.requestLog(id);
      const sealed = seal(request, id.appSecret, this.bridgeHex, this.random(24));
      const entry = { id: entryId, at: Math.floor(this.now() / 1000), nonce: sealed.nonce, data: sealed.data };
      await this.writeShard(id.appSecret, id.appKey, REQUESTS, log.version + 1, encodeLog([...log.entries, entry]), log.exists);
      const back = await this.requestLog(id).catch(() => null);
      if (!back || back.entries.some((e) => e.id === entryId)) {
        this.patchCache(id.persona, id.appKey, { requestsAt: this.now() });
        return entryId;
      }
    }
    throw new FedlinkError("write-failed", "The request did not stick; try again.");
  }

  /** Write my request log again under the next version (same entries): for requests the bridge's node missed. */
  async resendRequests(): Promise<void> {
    this.connected();
    const id = await this.me();
    const log = await this.requestLog(id);
    if (!log.exists) return;
    await this.writeShard(id.appSecret, id.appKey, REQUESTS, log.version + 1, encodeLog(log.entries), true);
    this.patchCache(id.persona, id.appKey, { requestsAt: this.now() });
  }

  /** The persona's state and every request of it with its outcome, answers matched to my request log by entry id
   *  (never by the echoed request, which may be null). Also kept in `status` and the cache. */
  async readStatus(): Promise<FedlinkStatus> {
    const id = await this.me();
    const name = responsesName(id.appKey);
    const shard = await this.readShard(this.bridgeHex, name);
    if (!shard) throw new FedlinkError("bad-state", "The bridge's answers are not signed by the bridge key.");
    const responses = readResponses(parseLogEntries(shard.payload) ?? [], id.appSecret, this.bridgeHex);
    const answers = new Map(responses.answers.map((a) => [a.id, a]));
    const requests: RequestStatus[] = [];
    const log = await this.requestLog(id).catch(() => ({ entries: [] as RawEntry[] }));
    for (const e of log.entries) {
      const a = answers.get(e.id);
      const request = parseRequest(openSealed({ nonce: e.nonce, data: e.data }, id.appSecret, this.bridgeHex)) ?? a?.request ?? null;
      requests.push({ id: e.id, at: e.at, request, outcome: a?.outcome ?? null, mine: true });
      answers.delete(e.id);
    }
    for (const a of answers.values()) requests.push({ id: a.id, at: a.at, request: a.request, outcome: a.outcome, mine: false });
    requests.sort((a, b) => b.at - a.at);
    const status: FedlinkStatus = { persona: responses.persona, requests, responsesVersion: shard.version };
    this.status = status;
    this.patchCache(id.persona, id.appKey, { persona: status.persona, responsesVersion: shard.version });
    this.keepClaimMarker(id.persona, status.persona);
    return status;
  }

  /** The durable claim marker (TASK-112): set when the bridge shows a claimed account (only written on change), removed
   *  when it shows the persona without one. A null persona (the bridge has not seen this device yet) leaves it alone. */
  protected keepClaimMarker(persona: string, state: PersonaState | null): void {
    if (!state) return;
    const account = radicaAccount(state);
    writeFedlinkClaim(persona, this.deps.bridge.key, account ? account.handle : null, this.deps.store);
  }

  /** The last persona state this device saw (cache), before the network answers. */
  async cachedPersona(): Promise<PersonaState | null> {
    const id = await this.me().catch(() => null);
    return id ? (this.readCache(id.persona, id.appKey).persona ?? null) : null;
  }

  /** Keep things moving, as the portal does (call after `readStatus`): register again (counter + 1) while the bridge
   *  has not seen this device for `RESEND_MS`; rewrite the request log while one of my requests is unanswered for
   *  `RESEND_MS`; name the device once. Returns what it did. */
  async maintain(given?: FedlinkStatus): Promise<("registered" | "resent" | "named")[]> {
    this.connected();
    const status = given ?? this.status ?? (await this.readStatus());
    const id = await this.me();
    const cache = this.readCache(id.persona, id.appKey);
    const done: ("registered" | "resent" | "named")[] = [];
    const now = this.now();
    const appKeyB58 = this.appKeyBase58(id.appKey);
    const seen = !!status.persona && status.persona.devices.some((d) => d.app_key === appKeyB58);
    if (!seen && (cache.registeredAt === undefined || now - cache.registeredAt >= RESEND_MS)) {
      await this.register(cache.registeredAt !== undefined);
      done.push("registered");
    }
    const waiting = status.requests.filter((r) => r.mine && !r.outcome);
    const since = Math.max(cache.requestsAt ?? 0, ...waiting.map((r) => r.at * 1000));
    if (waiting.length && now - since >= RESEND_MS) {
      await this.resendRequests();
      done.push("resent");
    }
    const me = status.persona?.devices.find((d) => d.app_key === appKeyB58);
    if (me && me.name === null && !status.requests.some((r) => r.request?.op === "name_device" && (r.mine || !r.outcome))) {
      await this.send(nameDeviceRequest(DEVICE_NAME));
      done.push("named");
    }
    return done;
  }

  protected appKeyBase58(appKeyHex: string): string {
    return responsesName(appKeyHex).slice("fedlink/responses/".length);
  }

  /** Name this device in the bridge's device list (sent once by `maintain` when it has no name). */
  nameDevice(name = DEVICE_NAME): Promise<string> {
    return this.send(nameDeviceRequest(name));
  }

  // ---- claim

  /** Claim the persona's mirrored account (`claim_own_author`). Does nothing while a claim is on its way or done;
   *  returns the request id sent, or null. */
  async claim(): Promise<string | null> {
    const st = claimState(this.status ?? (await this.readStatus()));
    if (st.state === "claimed" || st.state === "pending") return null;
    if (st.state === "needs-handle") throw new FedlinkError("claim-not-allowed", "This bridge needs the handle typed in.");
    return this.send(claimOwnAuthor());
  }

  /** Claim by handle (`claim_author`): only when the bridge could not read `claim_own_author` (an old bridge). */
  async claimWithHandle(handle: string): Promise<string> {
    const st = claimState(this.status ?? (await this.readStatus()));
    if (st.state !== "needs-handle") throw new FedlinkError("claim-not-allowed", "Claim with the button: this bridge finds your account itself.");
    const h = handle.trim();
    if (!/^@?[^@\s]+@[^@\s]+$/.test(h)) throw new FedlinkError("claim-not-allowed", "A handle looks like @name@radica.bridge.example.");
    return this.send(claimAuthor(h.startsWith("@") ? h : `@${h}`));
  }

  // ---- aliases

  /** Name the accounts the claimed account also is (`set_aliases`): handles or profile addresses, which may then move
   *  their followers here (Mastodon: Move to a different account). Replaces the list; empty clears it. The bridge
   *  resolves them and answers with the actor ids. Returns the request id. */
  async setAliases(aliases: readonly string[]): Promise<string> {
    const a = this.account();
    const list = [...new Set(aliases.map((x) => x.trim()).filter(Boolean))];
    if (list.length > MAX_ALIASES) throw new FedlinkError("invalid", `${MAX_ALIASES} accounts at most.`);
    for (const x of list) {
      if (!followTarget(x, this.deps.bridge.domain, !!this.deps.allowHttp)) {
        throw new FedlinkError("invalid", `${x}: name user@host or an account's address (not an account of this bridge).`);
      }
    }
    return this.send(setAliasesRequest(a.handle, list));
  }

  // ---- outbox (core-7): follow, unfollow, like, unlike, reply

  /** The claimed account to write for, from the last status. */
  protected account(): OwnedAccount {
    const a = radicaAccount(this.status?.persona);
    if (!a || !a.name) throw new FedlinkError("not-claimed", "Claim your fediverse handle first.");
    return a;
  }

  /** One device's outbox for the claimed account, verified against that device's key. */
  protected async readOutbox(appKeyHex: string, account: string, fetchCode = false): Promise<DeviceOutbox | null> {
    const name = portalOutboxName(account);
    const s = await this.readShard(appKeyHex, name, fetchCode);
    if (!s) return null;
    const items = parseOutbox(s.payload);
    return items ? { appKey: appKeyHex, mine: false, version: s.version, exists: s.exists, items } : null;
  }

  /** Every outbox of the persona's devices for the claimed account (mine first): what the bridge reads. A device whose
   *  outbox does not verify or read is left out. */
  async readOutboxes(): Promise<DeviceOutbox[]> {
    const id = await this.me();
    const account = this.account();
    const keys = new Set<string>([id.appKey]);
    for (const d of this.status?.persona?.devices ?? []) {
      try {
        const k = hex(fromBase58(d.app_key));
        if (k.length === 64) keys.add(k);
      } catch {
        /* not a key */
      }
    }
    const read = await Promise.all([...keys].map((k) => this.readOutbox(k, account.name).catch(() => null)));
    const out = read.filter((o): o is DeviceOutbox => !!o).map((o) => ({ ...o, mine: o.appKey === id.appKey }));
    this.outboxes = out;
    this.patchCache(id.persona, id.appKey, { outboxVersions: Object.fromEntries(out.map((o) => [o.appKey, o.version])) });
    return out;
  }

  /** Append `command` to my outbox for the claimed account: checks first (no top-level post, a target the bridge
   *  accepts, the daily limits over all my outboxes), then read-modify-write right before the write, read back, one
   *  retry when the append was lost (two devices with the same Viso app key write the same shard). Entries this
   *  version cannot read are written back unchanged. Returns the entry id. */
  async write(command: Command): Promise<string> {
    this.connected();
    const id = await this.me();
    const account = this.account();
    const checked = this.check(command);
    const outboxes = await this.readOutboxes();
    const why = limitReason(checked, outboxCounts(outboxes, Math.floor(this.now() / 1000), account.following.length));
    if (why) throw new FedlinkError("limit", why);
    const entryId = newEntryId();
    for (let attempt = 0; attempt < 2; attempt++) {
      const mine = await this.readOutbox(id.appKey, account.name, true);
      if (!mine) throw new FedlinkError("bad-state", "This device's outbox on the network is not signed by it (or is not a log).");
      const items = [...mine.items, outboxItem(entryId, Math.floor(this.now() / 1000), checked)];
      await this.writeShard(id.appSecret, id.appKey, portalOutboxName(account.name), mine.version + 1, encodeOutbox(items), mine.exists);
      const back = await this.readOutbox(id.appKey, account.name).catch(() => null);
      if (!back || back.items.some((i) => i.id === entryId)) {
        const others = (this.outboxes ?? []).filter((o) => o.appKey !== id.appKey);
        this.outboxes = [{ ...(back ?? { ...mine, version: mine.version + 1, items }), mine: true }, ...others];
        return entryId;
      }
    }
    throw new FedlinkError("write-failed", "The bridge command did not stick; try again.");
  }

  /** A command as written, or an `invalid` error. */
  protected check(c: Command): Command {
    const domain = this.deps.bridge.domain;
    const http = !!this.deps.allowHttp;
    switch (c.type) {
      case "post": {
        if (!c.in_reply_to) throw new FedlinkError("invalid", "A claimed account only sends replies.");
        const parent = remoteUrl(c.in_reply_to, domain, http);
        if (!parent) throw new FedlinkError("invalid", "That post cannot be answered through this bridge.");
        return { type: "post", content: c.content, in_reply_to: parent };
      }
      case "follow":
      case "unfollow": {
        const t = followTarget(c.actor, domain, http);
        if (!t) throw new FedlinkError("invalid", "Follow user@host, @user@host or an account's address (not an account of this bridge).");
        return { type: c.type, actor: t };
      }
      case "like":
      case "unlike": {
        const o = remoteUrl(c.object, domain, http);
        if (!o) throw new FedlinkError("invalid", "That post cannot be liked through this bridge.");
        return { type: c.type, object: o };
      }
      case "delete":
        return c;
    }
  }

  follow(target: string): Promise<string> {
    return this.write({ type: "follow", actor: target });
  }

  unfollow(target: string): Promise<string> {
    return this.write({ type: "unfollow", actor: target });
  }

  like(object: string): Promise<string> {
    return this.write({ type: "like", object });
  }

  unlike(object: string): Promise<string> {
    return this.write({ type: "unlike", object });
  }

  /** Reply to a remote note (its ActivityPub id): one paragraph of escaped text, no mention (the bridge adds it). The
   *  caller runs the text through moderation (`okToPublish`) first. */
  reply(inReplyTo: string, text: string): Promise<string> {
    const t = text.trim();
    if (!t) return Promise.reject(new FedlinkError("invalid", "Write something first."));
    if ([...t].length > MAX_REPLY_CHARS) return Promise.reject(new FedlinkError("invalid", `Replies are at most ${MAX_REPLY_CHARS} characters.`));
    return this.write({ type: "post", content: replyContent(t), in_reply_to: inReplyTo });
  }

  // ---- inbox (core-7)

  /** The claimed account's inbox (written by the bridge, verified with the bridge key). Parsed once per version: a
   *  remote edit or delete changes the version, and the entries are then rebuilt from the whole log, never merged
   *  into the old ones. `changed`: a new version since the last read. */
  async readInbox(): Promise<{ version: number; entries: InboxEntry[]; changed: boolean }> {
    const id = await this.me();
    const account = this.account();
    const name = inboxName(account.name);
    const s = await this.readShard(this.bridgeHex, name);
    if (!s) throw new FedlinkError("bad-state", "The account's inbox is not signed by the bridge key.");
    const before = this.inbox ?? this.cachedInbox(id, account.name);
    if (before && before.account === account.name && before.version === s.version) {
      this.inbox = before;
      return { version: s.version, entries: before.entries, changed: false };
    }
    const entries = parseInbox(s.payload) ?? [];
    this.inbox = { account: account.name, version: s.version, entries };
    const text = JSON.stringify(entries);
    this.patchCache(id.persona, id.appKey, { inbox: text.length <= INBOX_CACHE_BYTES ? { account: account.name, version: s.version, entries } : undefined });
    return { version: s.version, entries, changed: true };
  }

  protected cachedInbox(id: { persona: string; appKey: string }, account: string): InboxCache | null {
    const c = this.readCache(id.persona, id.appKey).inbox as InboxCache | undefined;
    return c && c.account === account && Number.isSafeInteger(c.version) && Array.isArray(c.entries) ? c : null;
  }

  // ---- one round, and polling hooks for the UI

  /** One round: connect (when not connected), read the status, keep things moving (`maintain`), and once claimed read
   *  the outboxes and the inbox. Rounds never overlap (a second call waits for the first and shares its result). */
  refresh(): Promise<FedlinkSnapshot> {
    return (this.round ??= this.doRefresh().finally(() => {
      this.round = null;
    }));
  }

  private async doRefresh(): Promise<FedlinkSnapshot> {
    const snap: FedlinkSnapshot = { connection: null, status: null, claim: { state: "none" }, account: null, outboxes: [], inbox: null, error: null };
    try {
      if (this.connection?.state !== "connected") await this.connect();
      snap.connection = this.connection;
      if (this.connection?.state !== "connected") return snap;
      const id = await this.me();
      if (this.readCache(id.persona, id.appKey).registeredAt === undefined) await this.register();
      snap.status = await this.readStatus();
      await this.maintain(snap.status).catch((e) => {
        snap.error = errorText(e);
        snap.errorCode = (e as FedlinkError)?.code;
      });
      snap.claim = claimState(snap.status);
      snap.account = radicaAccount(snap.status.persona);
      if (snap.account?.name) {
        snap.outboxes = await this.readOutboxes();
        const inbox = await this.readInbox();
        snap.inbox = { version: inbox.version, entries: inbox.entries, changed: inbox.changed };
      }
    } catch (e) {
      snap.connection = this.connection;
      snap.error = errorText(e);
      snap.errorCode = e instanceof FedlinkError ? e.code : undefined;
    }
    return snap;
  }

  /** Poll: a round now, then every `POLL_MS` (`POLL_WAITING_MS` while a claim or request is waiting for the bridge),
   *  skipping rounds while `visible()` says the page is hidden. `onUpdate` gets every round's snapshot. Returns the
   *  stop function (also stops on sign-out: a `signed-out` error ends polling). */
  startPolling(onUpdate: (s: FedlinkSnapshot) => void, opts: { visible?: () => boolean; intervalMs?: number; waitingMs?: number } = {}): () => void {
    this.stopPolling();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const run = async () => {
      timer = null;
      if (stopped) return;
      let waiting = false;
      if (opts.visible?.() !== false) {
        const snap = await this.refresh();
        if (stopped) return;
        onUpdate(snap);
        if (snap.errorCode === "signed-out") return void this.stopPolling();
        waiting = snap.claim.state === "pending" || !!snap.status?.requests.some((r) => r.mine && (!r.outcome || !isFinal(r.outcome)));
      }
      if (!stopped) timer = setTimeout(run, waiting ? (opts.waitingMs ?? POLL_WAITING_MS) : (opts.intervalMs ?? POLL_MS));
    };
    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (this.stopper === stop) this.stopper = null;
    };
    this.stopper = stop;
    void run();
    return stop;
  }

  stopPolling(): void {
    this.stopper?.();
  }

  get polling(): boolean {
    return !!this.stopper;
  }
}

// ---------------------------------------------------------------- the app's wiring

/** Radica's dependencies: the node through `freenet`, the session from `whoiam.ts`, `safeStorage`, the bundled shard
 *  contract. Imported lazily, so this module loads without a browser (tests build their own deps). A testnet build
 *  never builds a client for the production bridge: throws before anything is imported (TASK-102). */
export async function appFedlinkDeps(bridge: FedlinkBridge): Promise<FedlinkDeps> {
  assertFedlinkBridgeAllowed(bridge);
  const [{ freenet }, whoiam, { safeStorage }, { toBase58 }, { TESTNET }] = await Promise.all([
    import("./freenet.ts"),
    import("./whoiam.ts"),
    import("./storage.ts"),
    import("./base58.ts"),
    import("./testnetConfig.ts"),
  ]);
  return {
    bridge,
    allowHttp: !!TESTNET,
    appPath: whoiam.appPath(),
    store: safeStorage,
    net: {
      get: (key, fetchCode = false) => freenet.appContract(toBase58(key.bytes()), fetchCode),
      put: (key, code, params, state) => freenet.putAppContract(key, code, params, state),
      update: (key, delta) => freenet.updateAppContract(key, delta),
    },
    identity: async () => {
      const s = whoiam.getStoredSession();
      if (!s?.persona || !/^[0-9a-f]{64}$/.test(s.persona)) return null;
      return {
        persona: s.persona,
        appSecret: await whoiam.getAppKeySecret(),
        cert: s.cert ?? null,
        personaSecret: s.type === "local" ? whoiam.localIdentityKey() : null,
      };
    },
    shardCode: () =>
      import("./wasm/signed_shard_contract.wasm?url")
        .then(({ default: url }) => fetch(url))
        .then(async (r) => new Uint8Array(await r.arrayBuffer())),
  };
}
