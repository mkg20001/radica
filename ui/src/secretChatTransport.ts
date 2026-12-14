// Secret Chat transport (see CONTEXT.md): storing, sending, reading and burning Secret Chat messages. The crypto is in
// secretChat.ts; this module only needs page storage, the blocklist, a room's stored messages and a way to deliver an
// entry to inbox logs, so FreenetClient plugs in the network and a test plugs in memory.

import type { ChatMessage, UserIdentity } from "./types.ts";
import { cancelMessageBurn, clearSecretChatSession, decryptSecretMessage, getActiveSecretChatTTL, getSecretChatSession, getSecretRoomId } from "./secretChat.ts";
import { drDecrypt, drEncrypt, drSessions, peekDrHeaderBase, PREFIX_V2, retireAllDrSessions, retireDrSessions } from "./secretRatchet.ts";
import { burnAtOf } from "./conversationState.ts";
import { bytesToHex, formatChatMessageSignatureMessage, hexToBytes } from "./crypto.ts";
import { ed25519 as curveEd25519 } from "@noble/curves/ed25519.js";

export interface SecretChatTransport {
  /** Page storage (messages, peers). */
  store: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  /** People `me` has blocked. */
  blockedBy(me: string): Set<string>;
  /** A room's stored messages, without those before the last time I cleared it. */
  visibleChat(roomId: string): ChatMessage[];
  /** Deliver `entry` live to open tabs and peers, and into each of these inbox logs. */
  deliver(entry: object, inboxes: string[]): Promise<void>;
  /** The key `pubkey` decrypts with (Viso: their app key). */
  encPubOf(pubkey: string): Promise<string>;
  /** Every key `pubkey`'s devices decrypt with, the main one (`encPubOf`) first: each gets its own sealed copy. */
  encPubsOf(pubkey: string): Promise<string[]>;
  /** `pubkey`'s Secret Chat device keys (`secret_device` in `devices/<pubkey>`), newest first. Absent: an old client. */
  secretPubsOf?(pubkey: string): Promise<string[]>;
}

/** Keys one message is sealed to at most: every copy carries a post-quantum key and ciphertext (~4.5 KB), and a log entry holds 64 KB. */
export const MAX_SECRET_KEYS = 4;

/** The scratchpad keeps the newest messages of a Secret Chat only. */
const MAX_STORED = 25;
export const UNREADABLE = "[Secret message - unable to decrypt or forward secrecy key expired]";
/** Sealed for another of my devices only (its key, not this one): it opens there, never here. */
export const OTHER_DEVICE = "[Secret message - sealed for another of your devices: it opens only there]";

const peersKey = (me: string) => `radica_secret_peers_${me}`;
const removedKey = (me: string, peer: string) => `radica_secret_removed_${me}_${peer}`;
const burnedKey = (me: string) => `radica_secret_burned_${me}`;
const failedKey = (me: string) => `radica_secret_failed_${me}`;
const roomKey = (roomId: string) => `freenet_chat_${roomId}`;
const MAX_BURNED_IDS = 500;
const MAX_FAILED_TAGS = 200;
const readList = <T>(t: SecretChatTransport, key: string): T[] => JSON.parse(t.store.getItem(key) || "[]");

function readFailedTags(t: SecretChatTransport, me: string): Record<string, string> {
  if (!me) return {};
  try {
    const raw = JSON.parse(t.store.getItem(failedKey(me)) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeFailedTags(t: SecretChatTransport, me: string, failed: Record<string, string>): void {
  if (!me) return;
  const entries = Object.entries(failed);
  const capped = entries.length > MAX_FAILED_TAGS ? entries.slice(-MAX_FAILED_TAGS) : entries;
  t.store.setItem(failedKey(me), JSON.stringify(Object.fromEntries(capped)));
}

/** IDs of Secret Chat messages already expired/burned on this device, so a room resync never resurrects them. */
export function readBurnedSecretIds(store: { getItem(key: string): string | null }, me: string): Set<string> {
  if (!me) return new Set();
  try {
    const raw = JSON.parse(store.getItem(burnedKey(me)) || "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function markBurnedSecretId(t: SecretChatTransport, me: string, id: string): void {
  if (!me || !id) return;
  let list: string[] = [];
  try {
    const raw = JSON.parse(t.store.getItem(burnedKey(me)) || "[]");
    if (Array.isArray(raw)) list = raw.filter((x): x is string => typeof x === "string" && x !== id);
  } catch {}
  list.push(id);
  if (list.length > MAX_BURNED_IDS) list = list.slice(-MAX_BURNED_IDS);
  t.store.setItem(burnedKey(me), JSON.stringify(list));
}

// A v2 message key is deleted once used, so a message opens once: its plain text is kept here, on this device only.
interface Plain {
  /** The room, to drop entries whose message is gone. */
  r: string;
  /** The ciphertext's tail: an edit is a new ciphertext under the same id. */
  c: string;
  text: string;
  ttl: number;
  sentAt: number;
  /** Recipient-local (or sender) expiration epoch ms anchored when the timer started on this device. */
  burnAt?: number;
}
const plainKey = (me: string) => `radica_secret_plain_${me}`;
// shortcut: the newest plain texts within 64 KB, so the durable package (256 KB cap) is never refused; older ones read as unreadable after a reload
const PLAIN_MAX_BYTES = 64 * 1024;
const tagOf = (ciphertext: string) => ciphertext.slice(-32);
const readPlain = (t: SecretChatTransport, me: string): Record<string, Plain> => JSON.parse(t.store.getItem(plainKey(me)) || "{}");
function writePlain(t: SecretChatTransport, me: string, plain: Record<string, Plain>): void {
  const entries = Object.entries(plain).sort((a, z) => z[1].sentAt - a[1].sentAt);
  let json = JSON.stringify(Object.fromEntries(entries));
  while (json.length > PLAIN_MAX_BYTES && entries.length) {
    entries.pop();
    json = JSON.stringify(Object.fromEntries(entries));
  }
  t.store.setItem(plainKey(me), json);
}
function keepPlain(t: SecretChatTransport, me: string, id: string, p: Plain): void {
  writePlain(t, me, { ...readPlain(t, me), [id]: p });
}

/** Serialize cross-tab ratchet steps with Web Locks when available, falling back cleanly on SecurityError (opaque origins) without double-running `fn`. */
export async function withCrossTabLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let ran = false;
  try {
    const locks = (globalThis as { navigator?: { locks?: { request?: <R>(name: string, cb: () => Promise<R>) => Promise<R> } } }).navigator?.locks;
    if (typeof locks?.request === "function") {
      return await locks.request(`radica_dr_${key}`, () => {
        ran = true;
        return fn();
      });
    }
  } catch (err) {
    if (ran) throw err;
  }
  return fn();
}

// One ratchet step at a time per (me, peer), both within this page and across tabs: two overlapping reads/sends
// would otherwise draw independent ratchet keys and fork the session from the peer's.
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const task = () => withCrossTabLock(key, fn);
  const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
  queues.set(key, run.catch(() => {}));
  return run;
}

/** Retire every v2 Double Ratchet session (and clear any legacy v1 session) with `peer` so the next message starts fresh. */
export function resetSecretChatSession(t: SecretChatTransport, me: string, peer: string): Promise<void> {
  if (!me || !peer) return Promise.resolve();
  return serial(`${me}|${peer}`, async () => {
    retireDrSessions(t.store, me, peer);
    clearSecretChatSession(me, peer);
  });
}

export function secretChatPeers(t: SecretChatTransport, me: string): string[] {
  const blocked = t.blockedBy(me);
  return readList<string>(t, peersKey(me)).filter((p) => !blocked.has(p));
}

/** `ts`: when the message that adds the peer was sent; a chat I removed comes back only with a newer message. */
export function addSecretChatPeer(t: SecretChatTransport, me: string, peer: string, ts = Date.now()): void {
  if (!me || !peer || me === peer || t.blockedBy(me).has(peer)) return;
  if (ts <= Number(t.store.getItem(removedKey(me, peer)) || 0)) return;
  const peers = readList<string>(t, peersKey(me));
  if (!peers.includes(peer)) t.store.setItem(peersKey(me), JSON.stringify([...peers, peer]));
}

export function removeSecretChatPeer(t: SecretChatTransport, me: string, peer: string): void {
  if (!me || !peer) return;
  // the inbox log still holds the old messages: remember when, or the next refresh brings the chat back
  t.store.setItem(removedKey(me, peer), String(Date.now()));
  t.store.setItem(peersKey(me), JSON.stringify(readList<string>(t, peersKey(me)).filter((p) => p !== peer)));
  retireDrSessions(t.store, me, peer);
  clearSecretChatSession(me, peer);
}

type DeviceKey = { secretKey: Uint8Array; pub: string };
const deviceKeys = new Map<string, DeviceKey>();
const deviceSlot = (me: string) => `radica_secret_device_${me}`;
const prevDeviceSlot = (me: string) => `radica_secret_device_prev_${me}`;
const isKeyHex = (h: string | null): h is string => !!h && /^[0-9a-f]{64}$/.test(h);
function deviceKeyOf(h: string): DeviceKey {
  let k = deviceKeys.get(h);
  if (!k) {
    const secretKey = hexToBytes(h);
    k = { secretKey, pub: bytesToHex(curveEd25519.getPublicKey(secretKey)) };
    deviceKeys.set(h, k);
  }
  return k;
}
/** This device's Secret Chat key for persona `me` (CONTEXT.md "Secret Chat device key"): random, made here on first use,
 *  never in a backup. The same object per hex value, so the ratchet's ML-KEM cache (a WeakMap on the key) keeps hitting.
 *  Call it only once the durable package is restored, or a fresh key orphans the restored sessions. */
export function secretDeviceKey(store: SecretChatTransport["store"], me: string): DeviceKey {
  let h = store.getItem(deviceSlot(me));
  if (!isKeyHex(h)) {
    h = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    store.setItem(deviceSlot(me), h);
  }
  return deviceKeyOf(h);
}

/** The device key this client shared with another before it got its own (`rotateSharedDeviceKey`): read only. */
function previousDeviceKey(store: SecretChatTransport["store"], me: string): DeviceKey | undefined {
  const h = store.getItem(prevDeviceSlot(me));
  return isKeyHex(h) ? deviceKeyOf(h) : undefined;
}

/** This client's device key was copied from another: keep it as the previous one, leave the slot empty (a new key is made
 *  on next use) and retire the sessions both clients hold. Plain texts stay. */
export function rotateSharedDeviceKey(store: SecretChatTransport["store"], me: string): void {
  const h = store.getItem(deviceSlot(me));
  if (!isKeyHex(h)) return;
  store.setItem(prevDeviceSlot(me), h);
  retireAllDrSessions(store, me);
  store.setItem(deviceSlot(me), ""); // last: an interrupted rotation runs again
}

/** The sealing mode for `peer` (CONTEXT.md): device mode (their Secret Chat keys, sealed with my device key) once they
 *  announce any, legacy mode (today's keys, sealed with the identity key) otherwise. An edit keeps the mode of the
 *  original, since receivers keep its `enc_pub`. `ownKeys`: my other devices' keys of the same mode. */
async function sealingMode(t: SecretChatTransport, identity: UserIdentity, peer: string, original?: ChatMessage): Promise<{ who: UserIdentity; keys: string[]; ownKeys: string[] }> {
  const dev = secretDeviceKey(t.store, identity.pubkey);
  const peerSecret = (await t.secretPubsOf?.(peer)) ?? [];
  const device = original ? original.enc_pub === dev.pub : peerSecret.length > 0;
  if (!device) {
    const keys = (await t.encPubsOf(peer)).slice(0, MAX_SECRET_KEYS);
    const own = (await t.encPubsOf(identity.pubkey)).filter((k) => k !== identity.encPub && !keys.includes(k));
    return { who: identity, keys, ownKeys: own.slice(0, MAX_SECRET_KEYS - 1) };
  }
  if (!peerSecret.length) throw new Error("Their devices no longer announce a Secret Chat key");
  const keys = peerSecret.slice(0, MAX_SECRET_KEYS);
  const own = ((await t.secretPubsOf?.(identity.pubkey)) ?? []).filter((k) => k !== dev.pub && !keys.includes(k));
  return { who: { ...identity, secretKey: dev.secretKey, encPub: dev.pub }, keys, ownKeys: own.slice(0, MAX_SECRET_KEYS - 1) };
}

/** The same payload sealed to each key, in order (one ratchet step each, so one at a time). */
function sealToKeys(t: SecretChatTransport, identity: UserIdentity, peer: string, keys: string[], payload: object): Promise<string[]> {
  return serial(`${identity.pubkey}|${peer}`, async () => {
    const out: string[] = [];
    for (const k of keys) out.push(await drEncrypt(t.store, identity.secretKey, identity.pubkey, peer, k, payload));
    return out;
  });
}
/** Every copy but the first (the main text), by the key it is sealed to. */
const copiesOf = (keys: string[], sealed: string[]): Record<string, string> => Object.fromEntries(keys.slice(1).map((k, i) => [k, sealed[i + 1]]));

/** The copies for my other devices, by key (sessions live under the pair (me, me)): what I send from one device must
 *  read on the others. Empty when I have no other device key. */
async function ownCopies(t: SecretChatTransport, who: UserIdentity, keys: string[], payload: object): Promise<Record<string, string>> {
  const sealed = await sealToKeys(t, who, who.pubkey, keys, payload);
  return Object.fromEntries(keys.map((k, i) => [k, sealed[i]]));
}

/** Seal `text` with a fresh ratchet key, keep the ciphertext, and deliver it to both inboxes. Returns the message with
 *  its plain text, for the sender's own screen. */
export async function sendSecretChatMessage(
  t: SecretChatTransport,
  identity: UserIdentity,
  recipient: string,
  text: string,
  ttlSeconds?: number,
  replyTo?: string,
  /** The id of the placeholder already on screen, so the real message replaces it instead of showing beside it. */
  id = `scmsg_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`
): Promise<ChatMessage> {
  const roomId = getSecretRoomId(identity.pubkey, recipient);
  const timestamp = Date.now();
  const ttl = ttlSeconds ?? getActiveSecretChatTTL(roomId);

  // one copy per key of the peer's devices, each on its own ratchet session: a device reads only its own copy
  const { who, keys, ownKeys } = await sealingMode(t, identity, recipient);
  const toEncPub = keys[0];
  const sealed = await sealToKeys(t, who, recipient, keys, { text, ttl, sentAt: timestamp });
  const ciphertext = sealed[0];
  const copies = { ...copiesOf(keys, sealed), ...(await ownCopies(t, who, ownKeys, { text, ttl, sentAt: timestamp })) };
  const burnAt = ttl > 0 ? timestamp + ttl * 1000 : undefined;
  keepPlain(t, identity.pubkey, id, { r: roomId, c: tagOf(ciphertext), text, ttl, sentAt: timestamp, ...(burnAt ? { burnAt } : {}) });
  const sig = await identity.sign(formatChatMessageSignatureMessage(id, roomId, identity.pubkey, recipient, ciphertext, timestamp));

  const message: ChatMessage = {
    id,
    room_id: roomId,
    sender: identity.pubkey,
    recipient,
    text: ciphertext,
    timestamp,
    sig,
    is_secret: true,
    enc_pub: who.encPub,
    to_enc_pub: toEncPub,
    ...(Object.keys(copies).length ? { copies } : {}),
    ttl_seconds: ttl,
    burn_at: burnAt,
    ...(replyTo ? { reply_to: replyTo } : {}),
  };

  const stored = [...readList<ChatMessage>(t, roomKey(roomId)).filter((m) => m.id !== id), message].slice(-MAX_STORED);
  t.store.setItem(roomKey(roomId), JSON.stringify(stored)); // ciphertext at rest

  addSecretChatPeer(t, identity.pubkey, recipient);
  addSecretChatPeer(t, recipient, identity.pubkey);
  await t.deliver({ type: "chat", message }, [recipient, identity.pubkey]);
  return { ...message, text };
}

/** Replace the text of my own Secret Chat message: sealed anew like a message (never as plain text, an inbox log is public)
 *  and delivered to both inboxes, where it takes the old ciphertext's place. */
export async function editSecretMessage(t: SecretChatTransport, identity: UserIdentity, peer: string, messageId: string, newText: string): Promise<void> {
  const roomId = getSecretRoomId(identity.pubkey, peer);
  const list = readList<ChatMessage>(t, roomKey(roomId));
  const msg = list.find((m) => m.id === messageId);
  if (!msg || msg.sender !== identity.pubkey) throw new Error("Only my own message can be edited");
  // shortcut: only messages sent before the key rotation; re-sealing one would need the old key for writing
  const prev = previousDeviceKey(t.store, identity.pubkey);
  if (prev && msg.enc_pub === prev.pub) throw new Error("This message was sent with an old key of this device: delete it and send it again");
  const ttl = msg.ttl_seconds ?? 0; // the message keeps its burn time
  const mode = await sealingMode(t, identity, peer, msg);
  const { who, ownKeys } = mode;
  // receivers keep the original's to_enc_pub, so its key gets the main text again (device keys reorder each heartbeat).
  // shortcut: if that key has since expired or been revoked, its device misses the edit; carry to_enc_pub in chat_edit if that matters
  const to = msg.to_enc_pub;
  const keys = to && mode.keys.includes(to) ? [to, ...mode.keys.filter((k) => k !== to)] : mode.keys;
  const sealed = await sealToKeys(t, who, peer, keys, { text: newText, ttl, sentAt: msg.timestamp });
  const ciphertext = sealed[0];
  const all = { ...copiesOf(keys, sealed), ...(await ownCopies(t, who, ownKeys, { text: newText, ttl, sentAt: msg.timestamp })) };
  const copies = Object.keys(all).length ? all : undefined;
  keepPlain(t, identity.pubkey, messageId, { r: roomId, c: tagOf(ciphertext), text: newText, ttl, sentAt: msg.timestamp });
  msg.text = ciphertext;
  msg.copies = copies;
  msg.edited_at = Date.now();
  t.store.setItem(roomKey(roomId), JSON.stringify(list));
  await t.deliver({ type: "chat_edit", roomId, messageId, text: ciphertext, copies: copies ?? {} }, [peer, identity.pubkey]);
}

const secretPlainCache = new Map<string, { text: string; ttl: number }>();

const isSealedSecret = (m: Pick<ChatMessage, "text">): boolean =>
  !!m.text && (m.text.startsWith(PREFIX_V2) || m.text.startsWith("secret:v1:"));

/** The Secret Chat with `peer`, decrypted; messages past their burn time are dropped from storage. */
export async function readSecretChat(t: SecretChatTransport, identity: UserIdentity, peer: string): Promise<ChatMessage[]> {
  const me = identity.pubkey;
  const roomId = getSecretRoomId(me, peer);
  // a message sealed to several devices: this device reads the copy sealed to its key. First its Secret Chat device key
  // (device mode), else its current identity key (legacy mode). Not an older key of this device (radica_read_keys, from
  // before Viso): it may still be announced as a device, so a copy sealed to it would replace the one this device can open.
  const dev = secretDeviceKey(t.store, me);
  // the key shared before this client got its own still opens what waited unread, and finds the plain text kept by it
  const prev = previousDeviceKey(t.store, me);
  const devKeys = new Map<string, DeviceKey>(); // message id -> the device key (current or previous) its copy is for
  const ownCopyIds = new Set<string>(); // my messages sent from another device of mine
  const messages = t.visibleChat(roomId).map((m) => {
    const key = [dev, prev].find((k): k is DeviceKey => !!k && (k === dev || m.sender !== me) && (!!m.copies?.[k.pub] || m.to_enc_pub === k.pub));
    if (key) devKeys.set(m.id, key);
    const copy = m.copies?.[key?.pub ?? identity.encPub];
    if (copy && m.sender === me && !(prev && key === prev)) ownCopyIds.add(m.id);
    return copy ? { ...m, text: copy } : m;
  });
  const now = Date.now();
  const burned = readBurnedSecretIds(t.store, me);
  const existingPlain = readPlain(t, me);
  const expired = (m: ChatMessage): boolean => {
    // Incoming sealed messages start their burn countdown on the recipient's device once decrypted,
    // never on the sender's clock while waiting in the log across transit latency or clock skew.
    if (m.sender !== me && isSealedSecret(m)) {
      const p = existingPlain[m.id];
      if (p?.burnAt !== undefined) return p.burnAt <= now;
      if (p && p.ttl > 0 && p.sentAt + p.ttl * 1000 <= now) return true;
      return !!(m.burn_started && m.burn_at && m.burn_at <= now);
    }
    return !!m.burn_at && m.burn_at <= now;
  };
  const live = messages.filter((m) => {
    if (burned.has(m.id)) return false;
    if (!expired(m)) return true;
    markBurnedSecretId(t, me, m.id); // a resync of the room must not bring it back
    return false;
  });

  // no copy for this device's keys: mine sent from another device of mine without one, or theirs sealed to another key of mine
  const isMine = (k: string) => k === identity.encPub || k === dev.pub;
  const sealedElsewhere = (m: ChatMessage): boolean =>
    m.sender === me
      ? !ownCopyIds.has(m.id) && !!m.enc_pub && !isMine(m.enc_pub)
      : !devKeys.has(m.id) && !m.copies?.[identity.encPub] && !!m.to_enc_pub && !isMine(m.to_enc_pub);

  // v2: one at a time and oldest first, since each message moves the ratchet
  const plain = await serial(`${me}|${peer}`, async () => {
    const plain = readPlain(t, me);
    const failedMap = readFailedTags(t, me);
    let plainChanged = false;
    // forgotten when its own timer is up, never for missing from the room: after a reload the room comes back from
    // the network later, and a key that opened a message once cannot open it again.
    // shortcut: a message the peer deleted keeps its plain text here until PLAIN_MAX_BYTES evicts it; drop it in the
    // chat_delete handler if that matters.
    for (const [id, p] of Object.entries(plain))
      if (p.r === roomId && p.ttl > 0 && (p.burnAt ?? p.sentAt + p.ttl * 1000) <= now) {
        delete plain[id];
        plainChanged = true;
        // its key is spent and its text gone: without this mark the next resync brings it back, unreadable, to burn again
        markBurnedSecretId(t, me, id);
      }
    for (const msg of [...live].sort((a, z) => a.timestamp - z.timestamp)) {
      if (!msg.text?.startsWith(PREFIX_V2) || plain[msg.id]?.c === tagOf(msg.text)) continue;
      if (msg.sender === me && !ownCopyIds.has(msg.id)) continue; // mine from another device, sent without a copy for this one
      if (sealedElsewhere(msg)) continue; // sealed only for another of my device keys: never decrypt or retire here
      const from = msg.sender === me ? me : peer; // a copy from my other device: its sessions are under (me, me)
      const devKey = devKeys.get(msg.id);
      const myKey = devKey ?? { secretKey: identity.secretKey, pub: identity.encPub };
      try {
        const d = (await drDecrypt(t.store, myKey.secretKey, me, from, msg.enc_pub || from, msg.text)) as Partial<Plain>;
        const ttl = typeof d.ttl === "number" ? d.ttl : (msg.ttl_seconds ?? 0);
        const readNow = Date.now();
        const burnAt = ttl > 0 ? (plain[msg.id]?.burnAt ?? (readNow + ttl * 1000)) : undefined;
        plain[msg.id] = {
          r: roomId,
          c: tagOf(msg.text),
          text: typeof d.text === "string" ? d.text : "",
          ttl,
          sentAt: typeof d.sentAt === "number" ? d.sentAt : msg.timestamp,
          ...(burnAt ? { burnAt } : {}),
        };
        plainChanged = true;
        if (failedMap[msg.id]) {
          delete failedMap[msg.id];
          writeFailedTags(t, me, failedMap);
        }
      } catch (e) {
        // not ours, damaged, or its key already used: shown as unreadable below; the reason goes to the log
        console.warn("[secret] cannot open", msg.id, "from", peer.slice(0, 8), "sealed by", (msg.enc_pub || peer).slice(0, 8), "to", (msg.to_enc_pub ?? "?").slice(0, 8), "me", myKey.pub.slice(0, 8), devKey ? "(device key)" : "(identity key)", "-", (e as Error)?.message ?? e);
        const tag = tagOf(msg.text);
        const base = peekDrHeaderBase(msg.text);
        const isRetiredBase = !!base && drSessions(t.store, me, peer).some((s) => s.base === base && !!s.retired);
        if (
          msg.sender !== me &&
          !(prev && devKey === prev) && // the other client moved that session on: not a reason to reset mine
          (e as Error)?.message !== "Secret Chat message already opened" &&
          !isRetiredBase &&
          failedMap[msg.id] !== tag
        ) {
          delete failedMap[msg.id];
          failedMap[msg.id] = tag;
          writeFailedTags(t, me, failedMap);
          retireDrSessions(t.store, me, peer);
        }
      }
    }
    if (plainChanged) writePlain(t, me, plain);
    return plain;
  });

  // sealed, not openable here and past its timer: its key is spent after it burned (a device that lost the mark before
  // the fix). Shown, it would only flash as unreadable and burn again on every visit: gone for good instead.
  const kept = live.filter((m) => {
    if (!m.text?.startsWith(PREFIX_V2) || plain[m.id]?.c === tagOf(m.text) || !m.burn_at || m.burn_at > now) return true;
    markBurnedSecretId(t, me, m.id);
    return false;
  });

  const sessionEphem = getSecretChatSession(me, peer)?.ephemeralPub ?? "";
  const v1Anchors: { id: string; c: string; text: string; ttl: number; sentAt: number; burnAt: number }[] = [];

  const result = await Promise.all(
    kept.map(async (msg) => {
      if (msg.text?.startsWith(PREFIX_V2)) {
        const p = plain[msg.id];
        if (!p || p.c !== tagOf(msg.text)) return { ...msg, text: sealedElsewhere(msg) ? OTHER_DEVICE : UNREADABLE };
        const burnAt = p.ttl > 0 ? (p.burnAt ?? burnAtOf({ ...msg, ttl_seconds: p.ttl })) : undefined;
        const burnStarted = msg.sender !== me && !!burnAt;
        return {
          ...msg,
          text: p.text,
          ttl_seconds: p.ttl,
          burn_at: burnAt,
          ...(burnStarted ? { burn_started: true } : {}),
        };
      }
      if (!msg.text?.startsWith("secret:v1:")) return { ...msg, text: UNREADABLE };
      // v1, before the Double Ratchet: still opened from the identity key, for the messages sent with it
      const outgoing = msg.sender === me;
      const cacheKey = `${me}|${peer}|${outgoing ? sessionEphem : "in"}|${msg.text}`;
      const hit = secretPlainCache.get(cacheKey);
      const resolveV1 = (text: string, ttl: number, sentAt: number): ChatMessage => {
        if (ttl <= 0) return { ...msg, text, ttl_seconds: ttl, burn_at: undefined };
        if (!outgoing) {
          const existing = plain[msg.id];
          const burnAt = existing?.burnAt ?? (msg.burn_started && msg.burn_at ? msg.burn_at : Date.now() + ttl * 1000);
          if (!existing?.burnAt) {
            v1Anchors.push({ id: msg.id, c: tagOf(msg.text), text, ttl, sentAt, burnAt });
          }
          return { ...msg, text, ttl_seconds: ttl, burn_at: burnAt, burn_started: true };
        }
        return { ...msg, text, ttl_seconds: ttl, burn_at: burnAtOf({ ...msg, ttl_seconds: ttl }) };
      };
      if (hit) {
        return resolveV1(hit.text, hit.ttl, msg.timestamp);
      }
      try {
        const peerEnc = (outgoing ? msg.to_enc_pub : msg.enc_pub) || peer;
        const dec = await decryptSecretMessage(identity.secretKey, me, peer, msg.text, outgoing, peerEnc);
        if (secretPlainCache.size >= 1024) secretPlainCache.clear();
        secretPlainCache.set(cacheKey, { text: dec.text, ttl: dec.ttl });
        return resolveV1(dec.text, dec.ttl, dec.sentAt);
      } catch {
        return { ...msg, text: UNREADABLE };
      }
    })
  );

  if (v1Anchors.length > 0) {
    await serial(`${me}|${peer}`, async () => {
      const latestPlain = readPlain(t, me);
      for (const a of v1Anchors) {
        if (!latestPlain[a.id]?.burnAt) {
          latestPlain[a.id] = { r: roomId, c: a.c, text: a.text, ttl: a.ttl, sentAt: a.sentAt, burnAt: a.burnAt };
        }
      }
      writePlain(t, me, latestPlain);
    });
  }

  let burnMetaChanged = false;
  const byId = new Map(result.map((m) => [m.id, m]));
  const updatedStored = kept.map((m) => {
    const dec = byId.get(m.id);
    if (dec && dec.sender !== me && dec.burn_started && dec.burn_at) {
      if (!m.burn_started || m.burn_at !== dec.burn_at || m.ttl_seconds !== dec.ttl_seconds) {
        burnMetaChanged = true;
        return { ...m, ttl_seconds: dec.ttl_seconds, burn_at: dec.burn_at, burn_started: true };
      }
    }
    return m;
  });
  if (kept.length !== messages.length || burnMetaChanged) {
    t.store.setItem(roomKey(roomId), JSON.stringify(updatedStored));
  }

  return result;
}

/** Remove a message locally (recording its burned id so resyncs keep it gone) and optionally tell the peer.
 *  Automatic TTL expiry passes `localOnly: true` so the sender's clock never burns the recipient's unread copy. */
export function burnSecretMessage(
  t: SecretChatTransport,
  roomId: string,
  messageId: string,
  me?: string,
  peer?: string,
  opts?: { localOnly?: boolean }
): void {
  cancelMessageBurn(messageId);
  t.store.setItem(roomKey(roomId), JSON.stringify(readList<ChatMessage>(t, roomKey(roomId)).filter((m) => m.id !== messageId)));
  if (me) {
    markBurnedSecretId(t, me, messageId);
    const plain = readPlain(t, me);
    if (plain[messageId]) {
      delete plain[messageId];
      writePlain(t, me, plain);
    }
  }
  if (opts?.localOnly) return;
  const inboxes = [me, peer].filter((k): k is string => !!k);
  void t.deliver({ type: "chat_burn", roomId, messageId }, inboxes).catch(() => {});
}
