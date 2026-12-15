// fedlink's portal protocol, ported from its Rust (`fedlink-core` `lib.rs`/`portal.rs`, `fedlink-meta-contract`, fedlink
// `b30cb92`) and checked byte for byte against fixtures fedlink's own code made (`tests/fixtures/fedlink/`, TASK-105).
// Pure and DOM-free: no storage, no network. `fedlink.ts` puts it on the wire.
//
// * Signed shards (freenet-shared `signed-shard-contract`): params `writer key ‖ name`, state `version u64 BE ‖ sig 64 ‖
//   payload`, the signature (ed25519, `verify_strict`) over `params ‖ version BE ‖ payload`. Payload: a log as JSON.
// * Logs: `{"entries":[{"id","at",…item fields}]}`; a reader skips entries it cannot read (fedlink `Log<T>`).
// * Sealed entries: crypto_box `ChaChaBox`: X25519 of both ed25519 keys, `HChaCha20(shared, 0¹⁶)` as the key of an
//   XChaCha20-Poly1305 *secretbox* (NaCl layout, not the IETF AEAD: tag first, Poly1305 key from the keystream's first 32 bytes).
// * The meta contract: found through the bridge's freenet-migrate pointer (`fedlink.meta`), params `bridge ‖ app path`.
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { blake3 } from "@noble/hashes/blake3.js";
import { ed25519 as curveEd25519, x25519 } from "@noble/curves/ed25519.js";
import { chacha20orig, hchacha } from "@noble/ciphers/chacha.js";
import { poly1305 } from "@noble/ciphers/_poly1305.js";
import type { ContractKey } from "@freenetorg/freenet-stdlib";
import { instanceOf, keyOf } from "./contractKey.ts";
import { verifyPointer } from "./pointer.ts";
import { fromBase58, toBase58 } from "./base58.ts";
import { connectMessage as sharedConnectMessage } from "../../shared/protocol.js";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));
ed.etc.sha512Async = (...m) => Promise.resolve(sha512(ed.etc.concatBytes(...m)));

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
export const hex = (b: Uint8Array): string => ed.etc.bytesToHex(b);
export const unhex = (h: string): Uint8Array => ed.etc.hexToBytes(h);
const concat = (...parts: Uint8Array[]): Uint8Array => ed.etc.concatBytes(...parts);
const u64be = (n: number): Uint8Array => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n));
  return b;
};
const isHex32 = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

// ---------------------------------------------------------------- names

/** Base58 code hash of freenet-shared's `signed_shard_contract.wasm` (`0a03cbe`), fedlink-core's `SHARD_CODE_HASH`. */
export const SHARD_CODE_HASH = "8ZyomK9qgCFGavjjT45q9oCvb7NVstpQPdKWvFKvMvyv";
/** The same, hex (what `contractKey.ts` takes). */
export const SHARD_CODE_HEX = hex(fromBase58(SHARD_CODE_HASH));
/** Shard names are 1..=64 bytes; payloads at most 4 MiB (the contract refuses more). */
export const MAX_SHARD_NAME = 64;
export const MAX_SHARD_PAYLOAD = 4 * 1024 * 1024;
const STATE_HEADER = 8 + 64;

/** freenet-migrate pointer app id of a bridge's meta contract. */
export const META_APP_ID = "fedlink.meta";
/** An app key's request shard (signed by the app key). */
export const REQUESTS = "fedlink/requests";
export const INBOX_PREFIX = "fedlink/inbox/";
export const OUTBOX_PREFIX = "fedlink/outbox/";

/** The bridge's inbox shard of account `account` (stored name, `OwnedAccount.name`). */
export const inboxName = (account: string): string => `${INBOX_PREFIX}${account}`;
/** A device's outbox shard for account `account` (stored name), signed by its app key. */
export const portalOutboxName = (account: string): string => `${OUTBOX_PREFIX}${account}`;
/** The bridge's answers to one app key: `fedlink/responses/<app key base58>`. */
export const responsesName = (appKeyHex: string): string => `fedlink/responses/${toBase58(unhex(appKeyHex))}`;

/** Whether `wasm` is the shard contract code Radica pins (a mismatch must be an error, never a new key). */
export const shardCodeOk = (wasm: Uint8Array): boolean => hex(blake3(wasm)) === SHARD_CODE_HEX;

// ---------------------------------------------------------------- signed shards

/** Shard parameters: the writer's key, then the name. */
export function shardParams(writerHex: string, name: string): Uint8Array {
  const n = enc.encode(name);
  if (!isHex32(writerHex)) throw new Error("shard writer must be a 32-byte hex key");
  if (n.length < 1 || n.length > MAX_SHARD_NAME) throw new Error(`shard name must be 1..=${MAX_SHARD_NAME} bytes`);
  return concat(unhex(writerHex), n);
}

/** A shard's contract key (code hash kept: updating needs it). */
export const shardKey = (writerHex: string, name: string): ContractKey => keyOf(SHARD_CODE_HEX, shardParams(writerHex, name));

/** A shard's contract instance id, base58 (as fedlink prints `contract_key(..).id()`). */
export const shardInstanceId = (writerHex: string, name: string): string => toBase58(instanceOf(SHARD_CODE_HEX, shardParams(writerHex, name)));

const shardMessage = (params: Uint8Array, version: number, payload: Uint8Array): Uint8Array => concat(params, u64be(version), payload);

/** Sign `payload` as shard `name`'s state at `version` (fedlink's `write` after serializing its log). `secret`: the
 *  writer's 32-byte ed25519 seed. */
export async function signShard(secret: Uint8Array, name: string, version: number, payload: Uint8Array): Promise<Uint8Array> {
  if (!Number.isSafeInteger(version) || version < 0) throw new Error("bad shard version");
  if (payload.length > MAX_SHARD_PAYLOAD) throw new Error("shard payload over 4 MiB");
  const writerHex = hex(await ed.getPublicKeyAsync(secret));
  const sig = await ed.signAsync(shardMessage(shardParams(writerHex, name), version, payload), secret);
  return concat(u64be(version), sig, payload);
}

export interface ShardState {
  version: number;
  payload: Uint8Array;
}

/** Verify a shard state fetched from the network against its writer and name. An empty state (never written) is
 *  version 0 with no payload. Null when it is not a state that writer signed for that shard (or is malformed). */
export async function verifyShard(state: Uint8Array, writerHex: string, name: string): Promise<ShardState | null> {
  if (state.length === 0) return { version: 0, payload: new Uint8Array() };
  if (state.length < STATE_HEADER || state.length - STATE_HEADER > MAX_SHARD_PAYLOAD) return null;
  let params: Uint8Array;
  try {
    params = shardParams(writerHex, name);
  } catch {
    return null;
  }
  const big = new DataView(state.buffer, state.byteOffset, 8).getBigUint64(0);
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const version = Number(big);
  const payload = state.slice(STATE_HEADER);
  const ok = await ed
    .verifyAsync(state.slice(8, STATE_HEADER), shardMessage(params, version, payload), unhex(writerHex), { zip215: false })
    .catch(() => false);
  return ok ? { version, payload } : null;
}

// ---------------------------------------------------------------- logs

/** A log entry as JSON: `id`, `at` (unix seconds) and the item's fields flattened next to them. */
export type RawEntry = { id: string; at: number } & Record<string, unknown>;

/** The entries of a log payload, oldest first. Entries without a string `id` and a whole-number `at` are skipped (as
 *  fedlink's `Log<T>` skips what it cannot read); null when the payload is not a log at all. An empty payload (a shard
 *  never written) is an empty log. */
export function parseLogEntries(payload: Uint8Array | string): RawEntry[] | null {
  if (typeof payload !== "string" && payload.length === 0) return [];
  let v: unknown;
  try {
    v = JSON.parse(typeof payload === "string" ? payload : dec.decode(payload));
  } catch {
    return null;
  }
  const entries = (v as { entries?: unknown } | null)?.entries;
  if (!v || typeof v !== "object" || !Array.isArray(entries)) return null;
  return entries.filter(
    (e): e is RawEntry =>
      !!e && typeof e === "object" && !Array.isArray(e) && typeof (e as RawEntry).id === "string" && Number.isSafeInteger((e as RawEntry).at) && (e as RawEntry).at >= 0,
  );
}

/** A log payload from entries, written as given (build entries with `id`, `at` first, as fedlink's `Entry` does). */
export const encodeLog = (entries: readonly object[]): Uint8Array => enc.encode(JSON.stringify({ entries }));

/** A fresh entry id: 16 random bytes as hex (what the portal uses). */
export const newEntryId = (): string => hex(crypto.getRandomValues(new Uint8Array(16)));

// ---------------------------------------------------------------- sealed entries

const SIGMA = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]); // "expand 32-byte k"
const words = (b: Uint8Array): Uint32Array => {
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  return Uint32Array.from({ length: b.length / 4 }, (_, i) => dv.getUint32(i * 4, true));
};

/** HChaCha20 of a 32-byte key and a 16-byte input. */
function hchacha20(key: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint32Array(8);
  hchacha(SIGMA, words(key), words(input), out);
  const b = new Uint8Array(32);
  const dv = new DataView(b.buffer);
  out.forEach((w, i) => dv.setUint32(i * 4, w, true));
  return b;
}

/** The key two parties share (crypto_box `CryptoBox::new`): X25519 of my ed25519 seed (as a Montgomery secret, the
 *  first half of its SHA-512 like ed25519-dalek's `to_scalar_bytes`) and their ed25519 key (as a Montgomery point),
 *  then HChaCha20 with a zero input. */
export function sealKey(mySecret: Uint8Array, theirPubHex: string): Uint8Array {
  const shared = x25519.getSharedSecret(curveEd25519.utils.toMontgomerySecret(mySecret), curveEd25519.utils.toMontgomery(unhex(theirPubHex)));
  return hchacha20(shared, new Uint8Array(16));
}

/** The secretbox keystream (crypto_secretbox `init_cipher_and_mac`): subkey `HChaCha20(key, nonce[..16])`, ChaCha20
 *  (DJB's, 8-byte nonce `nonce[16..]`), its first 32 bytes the Poly1305 key, the rest xored with the message. */
function secretboxStream(key: Uint8Array, nonce: Uint8Array, body: Uint8Array): { macKey: Uint8Array; body: Uint8Array } {
  const buf = new Uint8Array(32 + body.length);
  buf.set(body, 32);
  const out = chacha20orig(hchacha20(key, nonce.subarray(0, 16)), nonce.slice(16), buf);
  return { macKey: out.slice(0, 32), body: out.slice(32) };
}

function secretboxSeal(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array): Uint8Array {
  const { macKey, body } = secretboxStream(key, nonce, plain);
  return concat(poly1305(body, macKey), body);
}

function secretboxOpen(key: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array | null {
  if (data.length < 16) return null;
  const tag = data.subarray(0, 16);
  const cipher = data.slice(16);
  const { macKey } = secretboxStream(key, nonce, new Uint8Array());
  const want = poly1305(cipher, macKey);
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= want[i] ^ tag[i];
  return diff ? null : secretboxStream(key, nonce, cipher).body;
}

/** A sealed log entry's item as JSON: the nonce and the box (tag first), both as arrays of byte numbers. */
export interface Sealed {
  nonce: number[];
  data: number[];
}

/** Encrypt `value` (as JSON) from me to them. `nonce`: 24 random bytes unless a test pins it. */
export function seal(value: unknown, mySecret: Uint8Array, theirPubHex: string, nonce: Uint8Array = crypto.getRandomValues(new Uint8Array(24))): Sealed {
  if (nonce.length !== 24) throw new Error("a sealed entry's nonce is 24 bytes");
  const data = secretboxSeal(sealKey(mySecret, theirPubHex), nonce, enc.encode(JSON.stringify(value)));
  return { nonce: [...nonce], data: [...data] };
}

const byteArray = (v: unknown, len?: number): Uint8Array | null =>
  Array.isArray(v) && (len === undefined || v.length === len) && v.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) ? Uint8Array.from(v) : null;

/** Decrypt a sealed item (from them to me, or one I sealed to them: both ends share the key) and parse its JSON.
 *  Undefined when it is not sealed between these two keys, damaged, or not JSON. */
export function openSealed(item: unknown, mySecret: Uint8Array, theirPubHex: string): unknown {
  const s = item as Partial<Sealed> | null;
  const nonce = byteArray(s?.nonce, 24);
  const data = byteArray(s?.data);
  if (!nonce || !data || data.length < 16) return undefined;
  try {
    const plain = secretboxOpen(sealKey(mySecret, theirPubHex), nonce, data);
    return plain ? JSON.parse(dec.decode(plain)) : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- meta contract

/** Meta contract parameters: the bridge key, then the app path sign-in certificates are bound to. */
export const metaParams = (bridgeHex: string, appPath: string): Uint8Array => concat(unhex(bridgeHex), enc.encode(appPath));

/** The meta contract's key for `appPath` (the portal's or a client app's, Radica's `appPath()`), its code named by the
 *  bridge's pointer state (fedlink `meta_key`). Null when the pointer is not one the bridge signed. */
export async function metaKey(bridgeHex: string, pointerState: Uint8Array, appPath: string): Promise<ContractKey | null> {
  const floor = await verifyPointer(pointerState, bridgeHex, META_APP_ID);
  return floor ? keyOf(floor.codeHash, metaParams(bridgeHex, appPath)) : null;
}

/** What an app key signs to register with the meta contract of `params` (fedlink `Registration::message`): the domain
 *  tag and the params, then the counter (u64 BE) when it is not 0. */
export const registerMessage = (params: Uint8Array, counter = 0): Uint8Array =>
  concat(enc.encode("fedlink-meta/register-v1"), params, counter ? u64be(counter) : new Uint8Array());

/** The challenge a sign-in certificate names an app key with: `wd1.<app key hex>.<nonce>`. */
export const connectChallenge = (appKeyHex: string, nonce: string): string => `wd1.${appKeyHex}.${nonce}`;

/** whoiam-delegation's `whoiam-connect-v1` message: Radica's own whoiam certificate message, the same as fedlink's
 *  `connect_message` (a fixture proves it). */
export const connectMessage = (personaHex: string, base: string, challenge: string, ts: number): Uint8Array =>
  sharedConnectMessage(unhex(personaHex), base, challenge, ts);

export interface FedlinkCert {
  base: string;
  challenge: string;
  ts: number;
  sig: string;
}

/** The app key a certificate's challenge names (`wd1.<hex>.<nonce>`), or null. */
export function certAppKey(cert: Pick<FedlinkCert, "challenge"> | null | undefined): string | null {
  const m = /^wd1\.([0-9a-f]{64})\.[^.]+$/i.exec(cert?.challenge ?? "");
  return m ? m[1].toLowerCase() : null;
}

/** The path of a certificate's `base` (what the meta contract compares with its app path), or null. */
export function certPath(cert: Pick<FedlinkCert, "base"> | null | undefined): string | null {
  try {
    return new URL(cert?.base ?? "").pathname;
  } catch {
    return null;
  }
}

/** A badge-free registration credential (fedlink `bare_credential`): `{"cert":{base,challenge,sig,ts},"persona":[32]}`,
 *  keys sorted as serde_json writes a `json!` value, so the bytes equal fedlink's. */
export function bareCredential(personaHex: string, cert: FedlinkCert): Uint8Array {
  return enc.encode(JSON.stringify({
    cert: { base: cert.base, challenge: cert.challenge, sig: cert.sig, ts: cert.ts },
    persona: [...unhex(personaHex)],
  }));
}

/** Persona and certificate of a registration credential (bare or badged), or null. */
export function parseCredential(bytes: Uint8Array): { persona: string; cert: FedlinkCert; badged: boolean } | null {
  try {
    const v = JSON.parse(dec.decode(bytes)) as { persona?: unknown; cert?: Partial<FedlinkCert>; badge?: unknown };
    const persona = byteArray(v?.persona, 32);
    const c = v?.cert;
    if (!persona || !c || typeof c.base !== "string" || typeof c.challenge !== "string" || typeof c.sig !== "string" || !Number.isSafeInteger(c.ts)) return null;
    return { persona: hex(persona), cert: { base: c.base, challenge: c.challenge, sig: c.sig, ts: c.ts as number }, badged: v.badge !== undefined };
  } catch {
    return null;
  }
}

/** A registration as fedlink serializes it: the credential JSON's bytes and the signature as arrays of numbers, the
 *  counter left out when 0. */
export interface Registration {
  credential: number[];
  signature: number[];
  counter?: number;
}

/** Sign a registration of my app key (`appSecret`) with `credential` for the meta contract of `params`. */
export async function signRegistration(credential: Uint8Array, appSecret: Uint8Array, params: Uint8Array, counter = 0): Promise<Registration> {
  if (!Number.isSafeInteger(counter) || counter < 0) throw new Error("bad registration counter");
  const signature = await ed.signAsync(registerMessage(params, counter), appSecret);
  return counter ? { credential: [...credential], signature: [...signature], counter } : { credential: [...credential], signature: [...signature] };
}

/** Whether `r` is signed by `appKeyHex` for `params` (fedlink `Registration::verify`). */
export async function verifyRegistration(r: Registration, appKeyHex: string, params: Uint8Array): Promise<boolean> {
  const sig = byteArray(r?.signature, 64);
  if (!sig) return false;
  return ed.verifyAsync(sig, registerMessage(params, r.counter ?? 0), unhex(appKeyHex)).catch(() => false);
}

/** A registration as the struct's JSON (`credential`, `signature`, `counter` when not 0). */
export const registrationText = (r: Registration): string =>
  JSON.stringify(r.counter ? { credential: r.credential, signature: r.signature, counter: r.counter } : { credential: r.credential, signature: r.signature });

/** The meta contract UPDATE delta that adds `r` (fedlink `registration_delta`; keys sorted like its `json!`). */
export function registrationDelta(r: Registration): Uint8Array {
  const reg = r.counter ? { counter: r.counter, credential: r.credential, signature: r.signature } : { credential: r.credential, signature: r.signature };
  return enc.encode(JSON.stringify({ config: null, registrations: [reg] }));
}

export interface BridgeConfig {
  version: number;
  domain: string;
  approvals: boolean;
}

/** `fedlink-meta/config-v1 ‖ params ‖ JSON{version,domain,approvals}` (the struct's order). */
const configMessage = (params: Uint8Array, c: BridgeConfig): Uint8Array =>
  concat(enc.encode("fedlink-meta/config-v1"), params, enc.encode(JSON.stringify({ version: c.version, domain: c.domain, approvals: c.approvals })));

/** The bridge's signed config, checked against the bridge key and the meta contract's params (so a config made for
 *  the portal's meta contract does not pass for Radica's). Null when it does not verify. */
export async function verifySignedConfig(signed: unknown, bridgeHex: string, params: Uint8Array): Promise<BridgeConfig | null> {
  const s = signed as { config?: Partial<BridgeConfig>; signature?: unknown } | null;
  const c = s?.config;
  const sig = byteArray(s?.signature, 64);
  if (!c || !sig || !Number.isSafeInteger(c.version) || typeof c.domain !== "string" || typeof c.approvals !== "boolean") return null;
  const config: BridgeConfig = { version: c.version as number, domain: c.domain, approvals: c.approvals };
  const ok = await ed.verifyAsync(sig, configMessage(params, config), unhex(bridgeHex), { zip215: false }).catch(() => false);
  return ok ? config : null;
}

export interface MetaState {
  /** The signed config as stored (check it with `verifySignedConfig`). */
  config: unknown;
  registrations: Registration[];
}

/** The meta contract's state (`{config, registrations}`), unchecked; registrations that are not well formed are left
 *  out. Null when it is not a meta state. */
export function parseMetaState(bytes: Uint8Array): MetaState | null {
  try {
    const v = JSON.parse(dec.decode(bytes)) as { config?: unknown; registrations?: unknown };
    if (!v || typeof v !== "object" || !v.config || !Array.isArray(v.registrations)) return null;
    const registrations = v.registrations.filter(
      (r): r is Registration =>
        !!byteArray((r as Registration)?.credential) &&
        !!byteArray((r as Registration)?.signature, 64) &&
        ((r as Registration).counter === undefined || Number.isSafeInteger((r as Registration).counter)),
    );
    return { config: v.config, registrations };
  } catch {
    return null;
  }
}

/** My registration in a meta state: the one whose credential names `personaHex` and whose certificate names
 *  `appKeyHex` (bare or badged), or null. */
export function findRegistration(state: MetaState, personaHex: string, appKeyHex: string): Registration | null {
  for (const r of state.registrations) {
    const c = parseCredential(Uint8Array.from(r.credential));
    if (c && c.persona === personaHex && certAppKey(c.cert) === appKeyHex) return r;
  }
  return null;
}

// ================================================================ protocol half (core-4): requests, answers, persona
// state, outbox commands, inbox entries. Parsers are tolerant the way fedlink's `Log<T>` is: an entry that does not
// read is skipped (or, in my own outbox, kept as raw JSON so a rewrite does not lose it); unknown fields are ignored;
// `null` stands for an absent optional field, as serde reads an `Option`.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
/** An optional string field: absent/null → undefined, a string → itself, anything else → the entry does not read. */
const BAD = Symbol("bad");
const optStr = (v: unknown): string | undefined | typeof BAD => (v === undefined || v === null ? undefined : str(v) ? v : BAD);
const optU64 = (v: unknown): number | undefined | typeof BAD =>
  v === undefined || v === null ? undefined : Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : BAD;

// ---------------------------------------------------------------- bridge limits (fedlink-bridge `sync.rs`)

/** Follows and unfollows one account may carry out a day (the bridge counts the last 24 h). */
export const FOLLOWS_PER_DAY = 100;
/** Most accounts one account may follow. */
export const MAX_FOLLOWING = 2000;
/** Likes and unlikes one account may send a day. */
export const LIKES_PER_DAY = 500;
/** The bridge keeps at most this many attachments per note. */
export const MAX_ATTACHMENTS = 8;

// ---------------------------------------------------------------- requests and answers

/** What a signed-in persona asks the bridge (fedlink `portal::Request`, tagged by `op`). Radica sends
 *  `claim_own_author`, `claim_author` (only to a bridge that cannot read the former), `name_device` and `set_aliases`;
 *  the others are read so a request log written by another client still lists. */
export type Request =
  | { op: "claim_own_author" }
  | { op: "claim_author"; handle: string }
  | { op: "name_device"; name: string }
  | { op: "set_aliases"; handle: string; aliases: string[] }
  | { op: "claim_subdomain"; name: string }
  | { op: "unlink_device"; app_key: string }
  | { op: "appeal"; request: string; text: string }
  | { op: "update_profile"; handle: string; display_name: string | null; summary: string | null; enabled: boolean }
  | { op: "delete_account"; handle: string }
  | { op: "create_account"; name: string; display_name: string | null; summary: string | null; sources: unknown };

export const claimOwnAuthor = (): Request => ({ op: "claim_own_author" });
export const claimAuthor = (handle: string): Request => ({ op: "claim_author", handle });
export const nameDevice = (name: string): Request => ({ op: "name_device", name });
export const setAliases = (handle: string, aliases: string[]): Request => ({ op: "set_aliases", handle, aliases });

/** Most aliases an account has (fedlink-bridge `ap::MAX_ALIASES`). */
export const MAX_ALIASES = 10;

/** A request from its JSON, or null (an op this version does not know, a missing field). */
export function parseRequest(v: unknown): Request | null {
  if (!isObj(v) || !str(v.op)) return null;
  const nul = (x: unknown) => (x === undefined || x === null ? null : str(x) ? x : BAD);
  switch (v.op) {
    case "claim_own_author":
      return { op: "claim_own_author" };
    case "claim_author":
    case "delete_account":
      return str(v.handle) ? { op: v.op, handle: v.handle } : null;
    case "name_device":
    case "claim_subdomain":
      return str(v.name) ? { op: v.op, name: v.name } : null;
    case "set_aliases":
      return str(v.handle) && Array.isArray(v.aliases) && v.aliases.every(str)
        ? { op: "set_aliases", handle: v.handle, aliases: v.aliases as string[] }
        : null;
    case "unlink_device":
      return str(v.app_key) ? { op: "unlink_device", app_key: v.app_key } : null;
    case "appeal":
      return str(v.request) && str(v.text) ? { op: "appeal", request: v.request, text: v.text } : null;
    case "update_profile": {
      const d = nul(v.display_name), s = nul(v.summary);
      return str(v.handle) && d !== BAD && s !== BAD && typeof v.enabled === "boolean"
        ? { op: "update_profile", handle: v.handle, display_name: d, summary: s, enabled: v.enabled }
        : null;
    }
    case "create_account": {
      const d = nul(v.display_name), s = nul(v.summary);
      return str(v.name) && d !== BAD && s !== BAD && isObj(v.sources)
        ? { op: "create_account", name: v.name, display_name: d, summary: s, sources: v.sources }
        : null;
    }
    default:
      return null;
  }
}

/** What became of a request (fedlink `portal::Outcome`, tagged by `status`). */
export type Outcome =
  | { status: "pending" }
  | { status: "awaiting_proof"; text: string }
  | { status: "moderated"; reason: string }
  | { status: "appealed"; reason: string; appeal: string; by_system: boolean }
  | { status: "done"; detail: string }
  | { status: "rejected"; reason: string }
  | { status: "failed"; error: string };

export function parseOutcome(v: unknown): Outcome | null {
  if (!isObj(v) || !str(v.status)) return null;
  switch (v.status) {
    case "pending":
      return { status: "pending" };
    case "awaiting_proof":
      return str(v.text) ? { status: "awaiting_proof", text: v.text } : null;
    case "moderated":
    case "rejected":
      return str(v.reason) ? { status: v.status, reason: v.reason } : null;
    case "appealed":
      return str(v.reason) && str(v.appeal) && (v.by_system === undefined || typeof v.by_system === "boolean")
        ? { status: "appealed", reason: v.reason, appeal: v.appeal, by_system: v.by_system === true }
        : null;
    case "done":
      return str(v.detail) ? { status: "done", detail: v.detail } : null;
    case "failed":
      return str(v.error) ? { status: "failed", error: v.error } : null;
    default:
      return null;
  }
}

/** Whether the request is finished (fedlink `Outcome::is_final`): not pending, awaiting a proof or appealed. */
export const isFinal = (o: Outcome): boolean => o.status !== "pending" && o.status !== "awaiting_proof" && o.status !== "appealed";

/** A bridge that could not read the request (an op it does not know): fedlink-bridge answers
 *  `failed {error: "unreadable request: …"}`. The claim falls back to `claim_author` only on this. (Bridges up to
 *  `b30cb92` keep such answers out of the responses shard, so in practice the request just stays unanswered.) */
export const isUnreadableRequest = (o: Outcome | null | undefined): boolean => o?.status === "failed" && /^unreadable request\b/.test(o.error);

/** An answer as the bridge seals it: the request (null when the bridge could not read it, or this version cannot)
 *  and its outcome. */
export interface Answer {
  request: Request | null;
  outcome: Outcome;
}

export function parseAnswer(v: unknown): Answer | null {
  if (!isObj(v)) return null;
  const outcome = parseOutcome(v.outcome);
  return outcome ? { request: v.request === null || v.request === undefined ? null : parseRequest(v.request), outcome } : null;
}

// ---------------------------------------------------------------- persona state

/** A remote account an account follows: `handle` is null until the bridge fetched the actor. */
export interface Following {
  actor: string;
  handle: string | null;
  accepted: boolean;
}

/** An account of the persona as the bridge reports it (fedlink `OwnedAccount`; wire field names). `following` and
 *  `error` are empty/null from bridges before `b30cb92`. */
export interface OwnedAccount {
  handle: string;
  /** Stored name: the account's outbox and inbox shard names. */
  name: string;
  display_name: string | null;
  summary: string | null;
  contract: string | null;
  kind: string | null;
  portal: boolean;
  enabled: boolean;
  claimed: boolean;
  posts: number;
  followers: number;
  following: Following[];
  error: string | null;
  /** Actor ids of the accounts it also is (`alsoKnownAs`): those may move their followers here. Empty from bridges
   *  before `set_aliases`. */
  also_known_as: string[];
}

export interface Device {
  /** Base58 app key. */
  app_key: string;
  name: string | null;
}

export interface PersonaState {
  subdomain: string | null;
  accounts: OwnedAccount[];
  devices: Device[];
  banned: string | null;
}

/** Response entry ids that carry the persona's state (fedlink `SUBDOMAIN`, `DEVICES`, `BAN`, `account_entry`). */
export const SUBDOMAIN = "subdomain";
export const DEVICES = "devices";
export const BAN = "ban";
export const ACCOUNT_PREFIX = "account:";

export function parseFollowing(v: unknown): Following | null {
  if (!isObj(v) || !str(v.actor) || typeof v.accepted !== "boolean") return null;
  const handle = optStr(v.handle);
  return handle === BAD ? null : { actor: v.actor, handle: handle ?? null, accepted: v.accepted };
}

export function parseOwnedAccount(v: unknown): OwnedAccount | null {
  if (!isObj(v) || !str(v.handle) || typeof v.enabled !== "boolean" || typeof v.claimed !== "boolean") return null;
  const name = v.name === undefined ? "" : v.name;
  const opt = [v.display_name, v.summary, v.contract, v.kind, v.error].map(optStr);
  if (!str(name) || opt.includes(BAD)) return null;
  const int = (x: unknown) => (Number.isSafeInteger(x) ? (x as number) : null);
  const posts = int(v.posts), followers = int(v.followers);
  if (posts === null || followers === null) return null;
  if (v.portal !== undefined && typeof v.portal !== "boolean") return null;
  let following: Following[] = [];
  if (v.following !== undefined && v.following !== null) {
    if (!Array.isArray(v.following)) return null;
    const parsed = v.following.map(parseFollowing);
    if (parsed.includes(null)) return null; // serde reads the Vec or nothing
    following = parsed as Following[];
  }
  const aka = v.also_known_as ?? [];
  if (!Array.isArray(aka) || !aka.every(str)) return null; // serde reads the Vec or nothing
  const [display_name, summary, contract, kind, error] = opt as (string | undefined)[];
  return {
    handle: v.handle, name, display_name: display_name ?? null, summary: summary ?? null, contract: contract ?? null, kind: kind ?? null,
    portal: v.portal === true, enabled: v.enabled, claimed: v.claimed, posts, followers, following, error: error ?? null,
    also_known_as: aka as string[],
  };
}

const parseDevices = (v: unknown): Device[] =>
  Array.isArray(v) && v.every((d) => isObj(d) && str(d.app_key) && optStr(d.name) !== BAD)
    ? v.map((d) => ({ app_key: (d as Obj).app_key as string, name: (optStr((d as Obj).name) as string | undefined) ?? null }))
    : [];

/** An answer in my responses shard: the entry id is my request's (from any device of the persona). */
export interface AnswerEntry extends Answer {
  id: string;
  at: number;
}

export interface Responses {
  /** The persona as the bridge sees it; null until the bridge knows this device. */
  persona: PersonaState | null;
  /** Answers, oldest first (by `at`). Unlike fedlink's `read_responses`, answers with `request: null` are kept: Radica
   *  matches answers to its requests by entry id. */
  answers: AnswerEntry[];
}

/** Open a responses log (the bridge's, sealed to my app key) as fedlink's `read_responses` does: entries that do not
 *  open with my key are left out. */
export function readResponses(entries: readonly RawEntry[], appSecret: Uint8Array, bridgeHex: string): Responses {
  let persona: PersonaState | null = null;
  const p = (): PersonaState => (persona ??= { subdomain: null, accounts: [], devices: [], banned: null });
  const answers: AnswerEntry[] = [];
  for (const e of entries) {
    const v = openSealed({ nonce: e.nonce, data: e.data }, appSecret, bridgeHex);
    if (v === undefined) continue;
    if (e.id === SUBDOMAIN) p().subdomain = str(v) ? v : null;
    else if (e.id === DEVICES) p().devices = parseDevices(v);
    else if (e.id === BAN) p().banned = str(v) ? v : null;
    else if (e.id.startsWith(ACCOUNT_PREFIX)) {
      const a = parseOwnedAccount(v);
      if (a) p().accounts.push(a);
    } else {
      const a = parseAnswer(v);
      if (a) answers.push({ id: e.id, at: e.at, ...a });
    }
  }
  answers.sort((a, b) => a.at - b.at);
  return { persona, answers };
}

// ---------------------------------------------------------------- outbox commands

/** What a device writes to its outbox for an account (fedlink `Command`, tagged by `type`). A claimed account takes
 *  `post` only with `in_reply_to`: Radica never writes a top-level post. */
export type Command =
  | { type: "post"; content: string; in_reply_to?: string }
  | { type: "follow"; actor: string }
  | { type: "unfollow"; actor: string }
  | { type: "delete"; post: string }
  | { type: "like"; object: string }
  | { type: "unlike"; object: string };

export function parseCommand(v: unknown): Command | null {
  if (!isObj(v) || !str(v.type)) return null;
  switch (v.type) {
    case "post": {
      const r = optStr(v.in_reply_to);
      if (!str(v.content) || r === BAD) return null;
      return r === undefined ? { type: "post", content: v.content } : { type: "post", content: v.content, in_reply_to: r };
    }
    case "follow":
    case "unfollow":
      return str(v.actor) ? { type: v.type, actor: v.actor } : null;
    case "delete":
      return str(v.post) ? { type: "delete", post: v.post } : null;
    case "like":
    case "unlike":
      return str(v.object) ? { type: v.type, object: v.object } : null;
    default:
      return null;
  }
}

/** One entry of an outbox as read: `command` null when this version cannot read it; `raw` is the entry's JSON exactly
 *  as found, written back unchanged on a rewrite (another device may run a newer Radica). */
export interface OutboxItem {
  id: string | null;
  at: number | null;
  command: Command | null;
  raw: unknown;
}

/** An outbox entry's JSON in fedlink's field order (`id`, `at`, `type`, fields; `in_reply_to` only when set). */
export function commandEntry(id: string, at: number, c: Command): Obj {
  switch (c.type) {
    case "post":
      return c.in_reply_to === undefined ? { id, at, type: "post", content: c.content } : { id, at, type: "post", content: c.content, in_reply_to: c.in_reply_to };
    case "follow":
    case "unfollow":
      return { id, at, type: c.type, actor: c.actor };
    case "delete":
      return { id, at, type: "delete", post: c.post };
    case "like":
    case "unlike":
      return { id, at, type: c.type, object: c.object };
  }
}

/** A new outbox item. */
export const outboxItem = (id: string, at: number, command: Command): OutboxItem => ({ id, at, command, raw: commandEntry(id, at, command) });

/** Every entry of an outbox payload, readable or not (null when it is not a log at all; empty payload: no entries). */
export function parseOutbox(payload: Uint8Array | string): OutboxItem[] | null {
  if (typeof payload !== "string" && payload.length === 0) return [];
  let v: unknown;
  try {
    v = JSON.parse(typeof payload === "string" ? payload : dec.decode(payload));
  } catch {
    return null;
  }
  if (!isObj(v) || !Array.isArray(v.entries)) return null;
  return v.entries.map((raw) => {
    const ok = isObj(raw) && str(raw.id) && Number.isSafeInteger(raw.at) && (raw.at as number) >= 0;
    return {
      id: isObj(raw) && str(raw.id) ? raw.id : null,
      at: ok ? ((raw as Obj).at as number) : null,
      command: ok ? parseCommand(raw) : null,
      raw,
    };
  });
}

/** The outbox payload of `items`, each written from its `raw` JSON (unknown entries unchanged). */
export const encodeOutbox = (items: readonly OutboxItem[]): Uint8Array => encodeLog(items.map((i) => i.raw as object));

/** HTML text of plain text: `&`, `<`, `>` escaped (fedlink `escape_text`). */
export const escapeText = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A reply's content: one paragraph of escaped text, newlines as `<br>`. No mention: the bridge adds the parent
 *  author's (F10). */
export const replyContent = (text: string): string => `<p>${escapeText(text.trim()).replace(/\r\n|\r|\n/g, "<br>")}</p>`;

// ---------------------------------------------------------------- targets (fedlink-bridge `ap.rs`)

/** Host part of a URL or handle, as the bridge compares it with its own domain (`host` or `host:port`). */
const isBridgeHost = (host: string, bridgeDomain: string): boolean => {
  const h = host.toLowerCase(), d = bridgeDomain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
};

/** An https URL of another server (fedlink `remote_url`): like objects and URL follow targets. `allowHttp`: a testnet
 *  bridge in `debug` mode. Null when the bridge would refuse it. */
export function remoteUrl(input: string, bridgeDomain: string, allowHttp = false): string | null {
  const s = input.trim();
  if (s.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!(u.protocol === "https:" || (allowHttp && u.protocol === "http:"))) return null;
  if (!u.hostname || u.username || u.password) return null;
  return isBridgeHost(u.host, bridgeDomain) ? null : s;
}

/** A follow target as the bridge accepts it (fedlink `follow_target`): `user@host`, `@user@host` or an account URL,
 *  not an account of this bridge. Returns the target to write (trimmed), or null. */
export function followTarget(input: string, bridgeDomain: string, allowHttp = false): string | null {
  const s = input.trim();
  if (s.startsWith("https://") || s.startsWith("http://")) return remoteUrl(s, bridgeDomain, allowHttp);
  const m = /^@?([A-Za-z0-9_.-]{1,64})@([A-Za-z0-9.:-]{1,253})$/.exec(s);
  if (!m) return null;
  return isBridgeHost(m[2], bridgeDomain) ? null : s;
}

// ---------------------------------------------------------------- inbox

/** A remote account as the bridge shows it. */
export interface Actor {
  id: string;
  handle: string;
  name?: string;
  avatar?: string;
  url?: string;
}

export interface Attachment {
  url: string;
  media_type?: string;
  /** Alt text, plain (escape before showing). */
  description?: string;
}

/** What the bridge writes to an account's inbox (fedlink `Inbound`, tagged by `type`; wire field names). `content` is
 *  the bridge's sanitized HTML and `summary` tag-free but HTML-escaped: never insert either as HTML. */
export type Inbound =
  | {
      type: "note";
      object: string;
      actor: Actor;
      content: string;
      reply_to?: string;
      url?: string;
      in_reply_to?: string;
      sensitive: boolean;
      summary?: string;
      attachments: Attachment[];
      published?: number;
    }
  | { type: "like"; actor: Actor; post: string }
  | { type: "boost"; actor: Actor; post: string }
  | { type: "followed"; actor: Actor };

export interface InboxEntry {
  id: string;
  at: number;
  item: Inbound;
}

export function parseActor(v: unknown): Actor | null {
  if (!isObj(v) || !str(v.id) || !str(v.handle)) return null;
  const [name, avatar, url] = [v.name, v.avatar, v.url].map(optStr);
  if (name === BAD || avatar === BAD || url === BAD) return null;
  const a: Actor = { id: v.id, handle: v.handle };
  if (name !== undefined) a.name = name;
  if (avatar !== undefined) a.avatar = avatar;
  if (url !== undefined) a.url = url;
  return a;
}

function parseAttachment(v: unknown): Attachment | null {
  if (!isObj(v) || !str(v.url)) return null;
  const mt = optStr(v.media_type), d = optStr(v.description);
  if (mt === BAD || d === BAD) return null;
  const a: Attachment = { url: v.url };
  if (mt !== undefined) a.media_type = mt;
  if (d !== undefined) a.description = d;
  return a;
}

/** An inbox item from its entry JSON, or null (a type this version does not know, a missing or mistyped field). */
export function parseInbound(v: unknown): Inbound | null {
  if (!isObj(v) || !str(v.type)) return null;
  const actor = parseActor(v.actor);
  if (!actor) return null;
  switch (v.type) {
    case "note": {
      if (!str(v.object) || !str(v.content)) return null;
      const [reply_to, url, in_reply_to, summary] = [v.reply_to, v.url, v.in_reply_to, v.summary].map(optStr);
      const published = optU64(v.published);
      if ([reply_to, url, in_reply_to, summary, published].includes(BAD)) return null;
      if (v.sensitive !== undefined && typeof v.sensitive !== "boolean") return null;
      let attachments: Attachment[] = [];
      if (v.attachments !== undefined) {
        if (!Array.isArray(v.attachments)) return null;
        const parsed = v.attachments.map(parseAttachment);
        if (parsed.includes(null)) return null;
        attachments = (parsed as Attachment[]).slice(0, MAX_ATTACHMENTS);
      }
      const n: Inbound = { type: "note", object: v.object, actor, content: v.content, sensitive: v.sensitive === true, attachments };
      if (reply_to !== undefined) n.reply_to = reply_to as string;
      if (url !== undefined) n.url = url as string;
      if (in_reply_to !== undefined) n.in_reply_to = in_reply_to as string;
      if (summary !== undefined) n.summary = summary as string;
      if (published !== undefined) n.published = published as number;
      return n;
    }
    case "like":
    case "boost":
      return str(v.post) ? { type: v.type, actor, post: v.post } : null;
    case "followed":
      return { type: "followed", actor };
    default:
      return null;
  }
}

/** The readable entries of an inbox payload, oldest first; null when it is not a log. */
export function parseInbox(payload: Uint8Array | string): InboxEntry[] | null {
  const entries = parseLogEntries(payload);
  if (!entries) return null;
  const out: InboxEntry[] = [];
  for (const e of entries) {
    const item = parseInbound(e);
    if (item) out.push({ id: e.id, at: e.at, item });
  }
  return out;
}
