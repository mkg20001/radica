// Radica contracts on the Freenet network:
// - feed (contract/): one per persona, parameters = the persona's 32-byte pubkey || app path;
// - log (log-contract/): named append-only logs of signed entries (inbox, communities, chats), params `radica/<name>|<app path>`.
// The node merges every update with the contract, so a whole state can be pushed: only what is new changes.
import {
  ContractContainer,
  ContractKey,
  ContractType,
  DeltaUpdate,
  FreenetWsApi,
  GetRequest,
  PutRequest,
  RelatedStateAndDeltaUpdate,
  SubscribeRequest,
  UpdateData,
  UpdateDataType,
  UpdateRequest,
  WasmContractV1,
} from "@freenetorg/freenet-stdlib";
import { ContractCodeT, ContractInstanceIdT } from "@freenetorg/freenet-stdlib/common";
import { RelatedContractsT } from "@freenetorg/freenet-stdlib/client-request";
import { blake3 } from "@noble/hashes/blake3.js";
import feedWasmUrl from "./wasm/contract.wasm?url";
import logWasmUrl from "./wasm/log.wasm?url";
import mediaWasmUrl from "./wasm/media.wasm?url";
import { hexToBytes } from "./crypto.ts";
import { contractKeyFromGetResponse } from "./contractKey.ts";
import { mediaHashOf } from "./media.ts";
import { appPath } from "./whoiam.ts";
import { nodeHost } from "./nodeAddress.ts";
import { VISO_IDENTITY_CODE_HASH, visoIdentityInstance } from "./viso.ts";
import { limiter } from "./limit.ts";
import { CURRENT, legacyFor } from "./legacy.ts";
import { compactLog, type LogEntry } from "./logfold.ts";
import { safeStorage } from "./storage.ts"; // the sandboxed web container has no localStorage
import { nextDelay, resubscribeDelayMs, watchdog, STABLE_MS, WATCHDOG_TICK_MS } from "./reconnect.ts";
export { resubscribeDelayMs };
import { changeOf, isInteractiveContract, type Change } from "./refresh.ts";
import { isProfileExtraLog } from "./profileExtras.ts";
import { crossRejected, isMissing, namedContract } from "./getErrors.ts";

const PROBED = "radica_legacy_probed2"; // contracts carried from every earlier generation (2: the first mark was written too early)
const TIMEOUT_MS = 45000; // a get/put for a contract the node has not got goes looking on the network
const LEGACY_TIMEOUT_MS = 8000; // legacy contract fallback must never stall bgGate for 45s
const OPTIONAL_LOG_TIMEOUT_MS = 10_000; // optional personal extra logs (wallets, delta, etc.) must not starve bgGate for 45s

const timeoutFor = (id: ContractId): number =>
  id.startsWith("log:") && isProfileExtraLog(id.slice(4)) ? OPTIONAL_LOG_TIMEOUT_MS : TIMEOUT_MS;

const enc = new TextEncoder();
const dec = new TextDecoder();
const asBytes = (b: Uint8Array): number[] => b as unknown as number[];
const toU8 = (s: Uint8Array | number[]): Uint8Array => (s instanceof Uint8Array ? s : new Uint8Array(s));

/** The node's WebSocket: same host when served by the node (web container or custom domain), else the default local node. */
export function wsUrl(): URL {
  // Node: RADICA_WEB_URL's node (the testnet), else 127.0.0.1:7509
  return new URL(`${globalThis.location?.protocol === "https:" ? "wss" : "ws"}://${nodeHost()}/v1/contract/command`);
}

/** The node's client token given to this page (hosted nodes need it on every socket); "" not undefined: the stdlib would
 * read document.cookie, which throws in the sandboxed iframe. */
export const pageAuthToken = (): string => new URLSearchParams(globalThis.location?.search ?? "").get("authToken") ?? "";

// Separate foreground (media, active chat, user actions) vs background (Explore feeds, comment logs) queues
// so slow/missing peer feeds never starve user clicks or media downloads for 45s.
const fgGate = limiter(6);
const bgGate = limiter(8);
const legacyGate = limiter(8); // earlier generations of what the user has open never wait behind background work

const withTimeout = <T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("Freenet request timeout")), ms))]);

type GetResult = Awaited<ReturnType<FreenetWsApi["get"]>>;
type Gate = <T>(fn: () => Promise<T>) => Promise<T>;
/** A GET sent on a socket and not answered yet. `sent` settles when the stdlib settles it (its own 30 s timeout at the
 *  latest), not when a caller gives up: until then a second GET of the same contract would be a duplicate on the wire. */
interface Outstanding { sent: Promise<GetResult>; subscribe: boolean; fetchCode: boolean }
/** Per socket: instance id -> its outstanding GET. Invariant: never two outstanding GETs of one contract on one socket
 *  (two Error replies for one key make freenet-stdlib reject every request in flight, see getErrors.ts). */
const outstanding = new WeakMap<FreenetWsApi, Map<string, Outstanding>>();

/** Per socket: contract -> settles once its explicit Subscribe went out (rejects if it could not be sent). Once per
 *  contract per socket; a new socket starts empty, so a reconnect subscribes again. */
const subscribed = new WeakMap<FreenetWsApi, Map<string, Promise<void>>>();
/** Per socket: contracts whose Subscribe the stdlib still holds pending (no answer yet: the node sends none today, so
 *  until its 30 s timeout). An Error reply naming such a key settles the Subscribe and any GET of that key together. */
const subscribing = new WeakMap<FreenetWsApi, Set<string>>();
/** Errors that also rejected one of our pending Subscribes: a GET they rejected was not necessarily the one at fault. */
const subscribeErrors = new WeakSet<object>();
let subscribeLogged = false;

/** The GET failed with an error naming its own contract that also hit (or may yet hit) a pending Subscribe of that
 *  contract: the Error reply may have been the Subscribe's, so the GET is asked once more. */
const bySubscribe = (api: FreenetWsApi, inst: string, e: unknown): boolean =>
  namedContract(e) !== null &&
  ((typeof e === "object" && e !== null && subscribeErrors.has(e)) || !!subscribing.get(api)?.has(inst));

/** Subscribe to `key` on `api` with an explicit SubscribeRequest, once per contract per socket: a GET with `subscribe`
 *  alone registers no notification channel on the node. Fire and forget: the node never answers it today (the stdlib
 *  times out after 30 s), so nobody waits on it and its rejection is swallowed. It is kept pending in the stdlib on
 *  purpose: an Error reply naming the key then settles it instead of rejecting every request in flight. Sent only when
 *  no GET of the same key is outstanding on the socket (an Error reply settles every pending request of a key).
 *  `onSent` runs once it went out (at once if it already had on this socket), never if it could not be sent. */
function subscribeOnce(api: FreenetWsApi, key: ContractKey, onSent: () => void, onFailed?: () => void): void {
  const inst = key.encode();
  let mine = subscribed.get(api);
  if (!mine) subscribed.set(api, (mine = new Map()));
  const done = mine;
  let wentOut = done.get(inst);
  if (!wentOut) {
    wentOut = (async () => {
      for (let o = outstanding.get(api)?.get(inst); o; o = outstanding.get(api)?.get(inst)) await o.sent.catch(() => {});
      let pend = subscribing.get(api);
      if (!pend) subscribing.set(api, (pend = new Set()));
      const pending = pend;
      const p = api.subscribe(new SubscribeRequest(key)); // sends synchronously (a throw rejects `wentOut`), then waits
      pending.add(inst);
      const forget = () => done.get(inst) === wentOut && done.delete(inst);
      p.then(
        () => pending.delete(inst),
        (e: unknown) => {
          if (typeof e === "object" && e !== null) subscribeErrors.add(e);
          pending.delete(inst);
          // no answer is today's normal; anything else may mean no subscription: the next read on this socket sends another
          if (!/request timeout/i.test(String(e))) {
            forget();
            onFailed?.();
          }
          if (!subscribeLogged) {
            subscribeLogged = true;
            console.debug("[Freenet] Subscribe not confirmed (the node sends no answer today):", e);
          }
        }
      );
    })();
    done.set(inst, wentOut);
    const w = wentOut;
    w.catch((e) => {
      if (done.get(inst) === w) done.delete(inst); // never went out: the next read tries again
      console.debug("[Freenet] Subscribe not sent:", e);
    });
  }
  wentOut.then(onSent, () => {});
}

/** Error for a GET that another contract's error rejected twice: names no contract, so it reads as neither missing nor ours. */
const crossFailure = (e: unknown): Error =>
  new Error("Freenet request rejected by another contract's error", { cause: e });

/** GET `key` on `api`, at most one outstanding per contract: a GET already on the wire that covers this one (subscribes
 *  and fetches code at least as much) is shared, any other is waited out first. Each caller keeps its own timeout `ms`
 *  (from when its turn in `gate` comes). A rejection caused by another contract's error is re-sent once. */
async function sendGet(
  api: FreenetWsApi,
  key: ContractKey,
  subscribe: boolean,
  fetchCode: boolean,
  gate?: Gate,
  ms = TIMEOUT_MS,
  retried = false
): Promise<GetResult> {
  const inst = key.encode();
  let mine = outstanding.get(api);
  if (!mine) outstanding.set(api, (mine = new Map()));
  const map = mine;
  const shareOrSend = async (): Promise<{ sent: Promise<GetResult> }> => { // wrapped: an async function would await it
    for (;;) {
      const o = map.get(inst);
      if (!o) break;
      if ((o.subscribe || !subscribe) && (o.fetchCode || !fetchCode)) return { sent: o.sent };
      await o.sent.catch(() => {});
    }
    const sent = api.get(new GetRequest(key, fetchCode, subscribe));
    const entry: Outstanding = { sent, subscribe, fetchCode };
    map.set(inst, entry);
    const clear = () => {
      if (map.get(inst) === entry) map.delete(inst);
    };
    sent.then(clear, clear);
    return { sent };
  };
  // the slot is held until the answer or the timeout, which starts when this caller's turn comes, not while it queues
  const run = async () => withTimeout((await shareOrSend()).sent, ms);
  try {
    return gate ? await gate(run) : await run();
  } catch (e) {
    if (!crossRejected(e, inst)) {
      if (retried || !bySubscribe(api, inst, e)) throw e;
      return sendGet(api, key, subscribe, fetchCode, gate, ms, true);
    }
    if (retried) throw crossFailure(e);
    return sendGet(api, key, subscribe, fetchCode, gate, ms, true);
  }
}

/** A contract on the network: the feed of a persona (`feed:<pubkey>`), a named log (`log:<name>`), a media blob or a
 *  Freenet Mail inbox. */
/** `mail:<inbox instance>`: a Freenet Mail inbox, watched by instance id (its key is not derived from a name). */
export type ContractId = `feed:${string}` | `log:${string}` | `media:${string}` | `mail:${string}`;

const codes = new Map<string, Promise<{ code: Uint8Array; hash: Uint8Array }>>();
function contractCode(url: string) {
  if (!codes.has(url))
    codes.set(url, fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Cannot load ${url}: HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((b) => {
        const code = new Uint8Array(b);
        return { code, hash: blake3(code) };
      }));
  return codes.get(url)!;
}

/** Code and parameters: a feed is keyed by the owner's pubkey, a log by its name, an image by its hash. */
function partsOf(id: ContractId): { url: string; params: Uint8Array } {
  if (id.startsWith("media:")) return { url: mediaWasmUrl, params: hexToBytes(id.slice(6)) };
  const app = appPath(); // contracts accept Viso delegations made for this app only
  if (id.startsWith("feed:")) {
    const pk = hexToBytes(id.slice(5));
    const appBytes = enc.encode(app);
    const params = new Uint8Array(pk.length + appBytes.length);
    params.set(pk, 0);
    params.set(appBytes, pk.length);
    return { url: feedWasmUrl, params };
  }
  return { url: logWasmUrl, params: enc.encode(`radica/${id.slice(4)}|${app}`) };
}

const keyCache = new Map<ContractId, Promise<ContractKey>>();
export function contractKey(id: ContractId): Promise<ContractKey> {
  let p = keyCache.get(id);
  if (!p) {
    p = (async () => {
      const { url, params } = partsOf(id);
      const { hash } = await contractCode(url);
      const buf = new Uint8Array(hash.length + params.length);
      buf.set(hash, 0);
      buf.set(params, hash.length);
      return new ContractKey(blake3(buf), hash);
    })();
    if (keyCache.size >= 2048) keyCache.clear();
    keyCache.set(id, p);
  }
  return p;
}

export class FreenetNetwork {
  private apiP?: Promise<FreenetWsApi>;
  private sock?: FreenetWsApi; // the socket `apiP` stands for
  private fails = 0; // reconnect attempts since the last connection that stayed up
  private lastMsg = 0; // when the node last sent us anything
  private probeAt = 0; // when the outstanding liveness probe was sent, 0 if none
  private dog?: ReturnType<typeof setInterval>;
  private resumeTickTimer?: ReturnType<typeof setTimeout>;
  private ids = new Map<string, ContractId>(); // encoded contract key -> id
  private known = new Set<ContractId>(); // contracts that exist on the network
  private probing = new Set<ContractId>(); // legacy lookups under way
  private notified = new Set<ContractId>(); // carried contracts already announced: once, or an incomplete probe loops
  private onChange: (id: ContractId, change?: Change) => void;
  private inflightGet = new Map<ContractId, Promise<string | null>>(); // deduplicate concurrent getText calls for the same contract

  /** When each contract was last fetched on this connection, for those an explicit Subscribe went out for on it (the
   *  node pushes their changes to us); cleared when the socket drops. */
  private live = new Map<ContractId, number>();

  /** The contracts this node is subscribed to for us right now: it keeps a copy of each and passes its changes on. */
  liveIds(): ContractId[] {
    return [...this.live.keys()];
  }

  /** Ms since `id` was fetched on this connection, or null when no Subscribe for it went out on this socket: while
   *  not null the node pushes its changes to us. */
  liveAge(id: ContractId): number | null {
    const t = this.live.get(id);
    return t === undefined ? null : Date.now() - t;
  }

  /** `onChange(id, change)` runs when a subscribed contract changes on the network; `change` is what the node sent
   *  (new state or delta), absent when we must fetch it again (after a reconnect). */
  constructor(onChange: (id: ContractId, change?: Change) => void) {
    this.onChange = onChange; // not a parameter property: tests import this file with Node's type stripping
    // a sleeping tab or a network change can leave the socket half-open: check it shortly after we are back
    globalThis.document?.addEventListener("visibilitychange", () => {
      clearTimeout(this.resumeTickTimer);
      this.resumeTickTimer = undefined;
      if (!document.hidden) {
        this.resumeTickTimer = setTimeout(() => {
          this.resumeTickTimer = undefined;
          if (!document.hidden) this.tick(true);
        }, 250);
      }
    });
    globalThis.addEventListener?.("online", () => this.tick(true));
  }

  private seen = () => {
    this.lastMsg = Date.now();
  };

  /** Forget a dead socket. Close it too: a half-open one never says so itself. */
  private drop(api: FreenetWsApi, resub: boolean): void {
    if (this.sock !== api) return; // an abandoned socket must not tear down the current connection
    this.sock = this.apiP = undefined;
    clearInterval(this.dog);
    this.probeAt = 0;
    this.live.clear(); // the node drops our subscriptions with the socket
    (api as unknown as { ws?: WebSocket }).ws?.close();
    if (resub) this.resubscribe();
  }

  /** Watch an open socket: when it has been silent, ask the node something it answers from its own copy; no answer means dead. */
  private tick(force = false): void {
    const api = this.sock;
    if (!api) return;
    const now = Date.now();
    switch (watchdog(now, this.lastMsg, this.probeAt, force)) {
      case "dead": return this.drop(api, true);
      case "answered": this.probeAt = 0; return;
      case "probe": {
        const id = [...this.live.keys()][0]; // nothing subscribed: silence proves nothing
        if (!id) return;
        this.probeAt = now;
        contractKey(id).then((k) => sendGet(api, k, false, false)).then(this.seen, this.seen); // an error reply is a reply too
      }
    }
  }

  connect(): Promise<FreenetWsApi> {
    if (globalThis.location?.port === "5199") return Promise.reject(new Error("offline"));
    let opened = false;
    let attempt: FreenetWsApi | undefined;
    return (this.apiP ??= withTimeout(
      new Promise<FreenetWsApi>((resolve, reject) => {
        const api: FreenetWsApi = (attempt = new FreenetWsApi(wsUrl(), {
          onContractPut: this.seen,
          onContractGet: this.seen,
          onContractUpdate: this.seen,
          onContractUpdateNotification: (n) => {
            this.seen();
            const id = this.ids.get(n.key.encode());
            if (id) this.onChange(id, changeOf(n.update as Parameters<typeof changeOf>[0]));
          },
          onContractNotFound: this.seen,
          onDelegateResponse() {},
          onErr: (e) => {
            this.seen();
            console.warn("[Freenet]", e?.cause ?? e);
          },
          onOpen: () => {
            opened = true;
            resolve(api);
            if (this.sock !== api) return;
            this.seen();
            this.dog = setInterval(() => this.tick(), WATCHDOG_TICK_MS);
            setTimeout(() => this.sock === api && (this.fails = 0), STABLE_MS); // only a connection that lasts resets the backoff
          },
          onClose: () => {
            reject(new Error("Freenet WebSocket closed"));
            this.drop(api, opened);
          },
        }, pageAuthToken()));
        // no node to connect to: a browser follows the error with a close, Node's WebSocket (the terminal chat) does not
        (api as unknown as { ws?: WebSocket }).ws?.addEventListener("error", () => opened || reject(new Error("Freenet WebSocket error")));
        this.sock = api;
      })
    ).catch((e) => {
      this.apiP = undefined;
      if (this.sock === attempt) this.sock = undefined;
      // timed out or refused: close the half-open socket, or it stays connected and delivers duplicate notifications
      (attempt as unknown as { ws?: WebSocket } | undefined)?.ws?.close();
      throw e;
    }));
  }

  /** Reconnect, then fetch again (and so subscribe again to) every contract we follow, prioritizing interactive ones first. */
  private resubscribe(): void {
    setTimeout(
      () =>
        this.connect().then(
          () => {
            const all = [...new Set(this.ids.values())].sort((a, b) => Number(isInteractiveContract(b)) - Number(isInteractiveContract(a)));
            let interactiveCount = 0;
            while (interactiveCount < all.length && isInteractiveContract(all[interactiveCount])) interactiveCount++;
            all.forEach((id, i) => setTimeout(() => this.onChange(id), resubscribeDelayMs(i, interactiveCount)));
          },
          () => this.resubscribe()
        ),
      nextDelay(this.fails++)
    );
  }

  /** After a read of `id` on `api` returned state: subscribe (once per socket) and count it live once that went out
   *  on the current socket. */
  private subscribe(api: FreenetWsApi, key: ContractKey, id: ContractId): void {
    subscribeOnce(
      api,
      key,
      () => {
        if (this.sock === api) this.live.set(id, Date.now());
      },
      () => {
        if (this.sock === api) this.live.delete(id);
      },
    );
  }

  /** The state on the network (and subscribe to its changes), or null when nobody published it yet. */
  async get<T>(id: ContractId, urgent = false): Promise<T | null> {
    const text = await this.getText(id, urgent);
    return text === null ? null : (JSON.parse(text) as T);
  }

  /** Same as `get`, as the JSON text: a caller that only stores it or parses it in a worker keeps the page responsive. */
  async getText(id: ContractId, urgent = false): Promise<string | null> {
    const existing = this.inflightGet.get(id);
    if (existing) return existing;
    const p = (async () => {
      const api = await this.connect();
      const key = await contractKey(id);
      this.ids.set(key.encode(), id);
      const gate = urgent || isInteractiveContract(id) ? fgGate : bgGate;
      try {
        const r = await sendGet(api, key, true, false, gate, timeoutFor(id)); // the timeout starts when the lookup is sent, not while it waits
        if (r.state.length) this.known.add(id); // an empty answer: the first push still PUTs
        if (r.state.length) this.subscribe(api, key, id); // nothing published yet: nothing to subscribe to
        // someone may have written here under this generation before the older state was carried: the merge is a union,
        // so carrying it in later loses nothing (once per contract, see fromLegacy)
        if (r.state.length) void this.fromLegacy(id).catch(() => {});
        return r.state.length ? dec.decode(toU8(r.state)) : null;
      } catch (e) {
        // a contract nobody has PUT under this build yet often times out instead of "not found": look in earlier builds either way
        const missing = isMissing(e);
        if (missing || /timeout/i.test(String(e))) {
          const v = await this.fromLegacy(id);
          if (v !== null) return JSON.stringify(v);
          if (missing) return null;
        }
        throw e;
      }
    })().finally(() => {
      this.inflightGet.delete(id);
    });
    this.inflightGet.set(id, p);
    return p;
  }

  /** Raw state and resolved `ContractKey` (including `codePart` when available) of any contract key, or null when it
   *  is not on the network. With `watch`, subscribe to it: its changes come back through `onChange(watch)`. With
   *  `fetchCode`, also ask the node to fetch and cache the contract's WASM: required before an `updateRaw` on a
   *  contract this node never ran before (plain state reads don't need the code, but applying a delta does). `ms`: how
   *  long to wait for the answer. */
  async getRawWithKey(
    key: ContractKey,
    watch?: ContractId,
    urgent = true,
    fetchCode = false,
    ms = TIMEOUT_MS
  ): Promise<{ state: Uint8Array; key: ContractKey } | null> {
    const api = await this.connect();
    if (watch) this.ids.set(key.encode(), watch);
    const gate = urgent ? fgGate : bgGate;
    try {
      const r = await sendGet(api, key, !!watch, fetchCode, gate, ms);
      if (watch && r.state.length) this.subscribe(api, key, watch);
      return r.state.length ? { state: toU8(r.state), key: contractKeyFromGetResponse(r, key) } : null;
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  /** Raw state of any contract key (another app's), or null when it is not on the network. With `watch`,
   *  subscribe to it: its changes come back through `onChange(watch)`. With `fetchCode`, also ask the node to fetch
   *  and cache the contract's WASM: required before an `updateRaw` on a contract this node never ran before
   *  (plain state reads don't need the code, but applying a delta does). */
  async getRaw(key: ContractKey, watch?: ContractId, urgent = true, fetchCode = false): Promise<Uint8Array | null> {
    return (await this.getRawWithKey(key, watch, urgent, fetchCode))?.state ?? null;
  }

  /** A Viso persona's identity contract state (CBOR, see viso.ts), or null when the persona has published none.
   *  Optional data most personas lack (a miss times out on the network): background queue, short timeout. */
  async visoIdentity(pkHex: string): Promise<Uint8Array | null> {
    const key = new ContractKey(visoIdentityInstance(pkHex), hexToBytes(VISO_IDENTITY_CODE_HASH));
    return (await this.getRawWithKey(key, undefined, false, false, OPTIONAL_LOG_TIMEOUT_MS))?.state ?? null;
  }

  /** Raw state and resolved `ContractKey` (including `codePart` when available) of another app's contract known only
   *  by its instance id. Pass `fetchCode` before updating a contract this node has never held (see `getRaw`). */
  getByInstanceWithKey(instance: string, fetchCode = false): Promise<{ state: Uint8Array; key: ContractKey } | null> {
    return this.getRawWithKey(ContractKey.fromInstanceId(instance), undefined, true, fetchCode);
  }

  /** Raw state of another app's contract known only by its instance id (FreeTunes releases and audio chunks). Pass
   *  `fetchCode` before updating a contract this node has never held (see `getRaw`). */
  getByInstance(instance: string, fetchCode = false): Promise<Uint8Array | null> {
    return this.getRaw(ContractKey.fromInstanceId(instance), undefined, true, fetchCode);
  }

  /** Subscribe to a contract known only by its instance id: its changes come back through `onChange(watch)`. */
  watchByInstance(instance: string, watch: ContractId): Promise<Uint8Array | null> {
    return this.getRaw(ContractKey.fromInstanceId(instance), watch, false);
  }

  /** Publish a contract with its first state (code and params given: media blobs, Freenet Mail inboxes). */
  async putRaw(key: ContractKey, code: Uint8Array, params: Uint8Array, state: Uint8Array): Promise<void> {
    const api = await this.connect();
    const contract = new WasmContractV1(new ContractCodeT(asBytes(code), asBytes(key.codePart() ?? new Uint8Array())), asBytes(params), key);
    await withTimeout(api.put(new PutRequest(new ContractContainer(ContractType.WasmContractV1, contract), asBytes(state), new RelatedContractsT(), true)));
  }

  /** Publish an image to its own contract (keyed by its hash, see media-contract/); returns the hash. */
  async putMedia(bytes: Uint8Array): Promise<string> {
    const hash = mediaHashOf(bytes);
    const { url, params } = partsOf(`media:${hash}`);
    await this.putRaw(await contractKey(`media:${hash}`), (await contractCode(url)).code, params, bytes);
    return hash;
  }

  /** The image `hash` names, or null when the network has none; bytes that do not hash to it are dropped. */
  async getMedia(hash: string): Promise<Uint8Array | null> {
    const bytes = await this.getRaw(await contractKey(`media:${hash}`), undefined, true);
    return bytes && mediaHashOf(bytes) === hash ? bytes : null;
  }

  /** Send a raw delta to a contract the node holds; the contract applies it or refuses it. */
  async updateRaw(key: ContractKey, delta: Uint8Array): Promise<void> {
    const api = await this.connect();
    await withTimeout(api.update(new UpdateRequest(key, new UpdateData(UpdateDataType.DeltaUpdate, new DeltaUpdate(asBytes(delta))))));
  }

  /** Send a related contract's state inline alongside a delta update (e.g., AFT TokenAllocationRecord + AddMessages). */
  async updateRawRelatedStateAndDelta(
    key: ContractKey,
    relatedToInstance: Uint8Array,
    relatedState: Uint8Array,
    delta: Uint8Array
  ): Promise<void> {
    const api = await this.connect();
    const relatedId = new ContractInstanceIdT(Array.from(relatedToInstance));
    const upd = new RelatedStateAndDeltaUpdate(relatedId, asBytes(relatedState), asBytes(delta));
    await withTimeout(api.update(new UpdateRequest(key, new UpdateData(UpdateDataType.RelatedStateAndDeltaUpdate, upd))));
  }

  /** What a contract holds under each earlier generation (newest first), without carrying it anywhere. `complete` is
   *  false when a lookup failed (timeout, socket, another contract's error), so a miss is never mistaken for "not there". */
  async legacy<T>(id: ContractId, generations = legacyFor(id)): Promise<{ states: T[]; complete: boolean }> {
    const api = await this.connect();
    const { params } = partsOf(id);
    const [gate, ms] = isInteractiveContract(id) ? [legacyGate, TIMEOUT_MS] : [bgGate, LEGACY_TIMEOUT_MS];
    let complete = true;
    const found = await Promise.all(generations.map(async (hex) => {
      const hash = hexToBytes(hex);
      const buf = new Uint8Array(hash.length + params.length);
      buf.set(hash, 0);
      buf.set(params, hash.length);
      const key = new ContractKey(blake3(buf), hash);
      try {
        const r = await sendGet(api, key, false, false, gate, ms);
        return r.state.length ? (JSON.parse(dec.decode(toU8(r.state))) as T) : null;
      } catch (e) {
        if (!isMissing(e)) complete = false; // a missing contract is absent: all missing is complete
        return null;
      }
    }));
    return { states: found.filter((s) => s !== null) as T[], complete };
  }

  /** Look under earlier generations and carry what is found forward; marked done only once nothing is left behind.
   *  shortcut: a generation that never answers (or a state the contract refuses) is asked and re-pushed on every read;
   *  per-generation marks if the traffic matters. */
  private async fromLegacy<T>(id: ContractId): Promise<T | null> {
    const kind = id.startsWith("feed:") ? "feed" : "log";
    const mark = `${PROBED}:${CURRENT[kind]}`; // a new generation probes everything again
    const done: string[] = JSON.parse(safeStorage.getItem(mark) || "[]");
    if (done.includes(id) || this.probing.has(id)) return null;
    this.probing.add(id);
    try {
      const old = await this.legacy<T>(id).catch(() => null);
      if (!old) return null;
      let { complete } = old;
      let newest: T | null = null;
      let carried = false;
      // each generation on its own, oldest first: one merged state could exceed the contract's limits and be refused whole
      for (let state of old.states.reverse()) {
        // a log moves without what no longer counts (superseded state, an inbox's conversations): it stays small
        const log = state as { entries?: Record<string, LogEntry> };
        if (kind === "log" && log.entries) state = { ...log, entries: compactLog(id.slice("log:".length), log.entries) } as T;
        newest = state; // shown even if the push fails
        try {
          await this.push(id, state); // the current contract checks every record: a state it no longer accepts stays behind
          carried = true;
        } catch (e) {
          complete = false;
          console.warn("[Freenet] Could not carry", id, "forward from an earlier contract", e);
        }
      }
      if (complete) {
        const cur: string[] = JSON.parse(safeStorage.getItem(mark) || "[]");
        if (!cur.includes(id)) safeStorage.setItem(mark, JSON.stringify([...cur, id]));
      }
      if (carried && !this.notified.has(id)) {
        this.notified.add(id);
        setTimeout(() => this.onChange(id)); // after this get settles, so the reread sees the merged state
      }
      return newest;
    } finally {
      this.probing.delete(id);
    }
  }

  /** Send `value` (put the first time, then update); the contract merges it and rejects it whole if anything is forged. */
  async push(id: ContractId, value: unknown): Promise<void> {
    const api = await this.connect();
    const key = await contractKey(id);
    const bytes = asBytes(enc.encode(JSON.stringify(value)));
    // while carrying `id` forward, its own get is what waits for this push: asking it again would never settle
    if (!this.known.has(id) && !this.probing.has(id)) await this.get(id, true).catch(() => null);
    if (!this.known.has(id)) { // not there, or the lookup timed out: put anyway, the node merges it with any existing state
      const { url, params } = partsOf(id);
      const { code, hash } = await contractCode(url);
      const contract = new WasmContractV1(new ContractCodeT(asBytes(code), asBytes(hash)), asBytes(params), key);
      await withTimeout(api.put(new PutRequest(new ContractContainer(ContractType.WasmContractV1, contract), bytes, new RelatedContractsT(), true)));
      this.known.add(id);
      return;
    }
    await withTimeout(api.update(new UpdateRequest(key, new UpdateData(UpdateDataType.DeltaUpdate, new DeltaUpdate(bytes)))));
  }
}
