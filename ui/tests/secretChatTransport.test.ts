import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import type { ChatMessage, UserIdentity } from "../src/types.ts";
import { getSecretRoomId } from "../src/secretChat.ts";
import { createDurable, type DurableStore } from "../src/durable.ts";
import {
  OTHER_DEVICE,
  UNREADABLE,
  addSecretChatPeer,
  removeSecretChatPeer,
  resetSecretChatSession,
  burnSecretMessage,
  editSecretMessage,
  readBurnedSecretIds,
  readSecretChat,
  secretChatPeers,
  secretDeviceKey,
  sendSecretChatMessage,
  withCrossTabLock,
  type SecretChatTransport,
} from "../src/secretChatTransport.ts";
import { DR_SESSIONS_KEY, PREFIX_V2, drLevel, drSessions, peekDrHeaderBase } from "../src/secretRatchet.ts";

/** Published encryption keys (profiles): persona -> key. */
const encPubs = new Map<string, string>();

/** A local identity, or a Viso one: a persona key with a different app key that signs and decrypts. */
async function person(viso = false): Promise<UserIdentity> {
  const secretKey = crypto.getRandomValues(new Uint8Array(32));
  const encPub = ed.etc.bytesToHex(await ed.getPublicKeyAsync(secretKey));
  const pubkey = viso ? ed.etc.bytesToHex(await ed.getPublicKeyAsync(crypto.getRandomValues(new Uint8Array(32)))) : encPub;
  encPubs.set(pubkey, encPub);
  return { pubkey, secretKey, encPub, sign: async () => "sig" };
}

/** One device: its own page storage; `deliver` writes into the devices whose inbox is named. */
function device(network: Map<string, SecretChatTransport>, blocked: string[] = [], wire: object[] = []): SecretChatTransport {
  const map = new Map<string, string>();
  const t: SecretChatTransport = {
    store: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) },
    blockedBy: () => new Set(blocked),
    visibleChat: (roomId) => JSON.parse(map.get(`freenet_chat_${roomId}`) || "[]"),
    encPubOf: async (k) => encPubs.get(k) ?? k,
    encPubsOf: async (k) => [encPubs.get(k) ?? k],
    deliver: async (entry: any, inboxes) => {
      wire.push(entry); // what a public inbox log would hold
      for (const who of inboxes) {
        const other = network.get(who);
        if (!other || other === t) continue;
        if (entry.type === "chat_edit") {
          const key = `freenet_chat_${entry.roomId}`;
          const list: ChatMessage[] = JSON.parse(other.store.getItem(key) || "[]");
          const m = list.find((x) => x.id === entry.messageId);
          if (m) m.text = entry.text;
          other.store.setItem(key, JSON.stringify(list));
          continue;
        }
        if (entry.type !== "chat") continue;
        const key = `freenet_chat_${entry.message.room_id}`;
        other.store.setItem(key, JSON.stringify([...JSON.parse(other.store.getItem(key) || "[]"), entry.message]));
      }
    },
  };
  return t;
}

test("secretChatTransport: Alice sends, Bob reads it, and Alice still reads her own message", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "ciao Bob", 0);
  assert.equal(sent.text, "ciao Bob");
  assert.ok(JSON.parse(ta.store.getItem(`freenet_chat_${sent.room_id}`)!)[0].text.startsWith("secret:v2:"), "stored sealed");

  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["ciao Bob"]);
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["ciao Bob"]);
  assert.deepEqual(secretChatPeers(ta, alice.pubkey), [bob.pubkey]);
});

test("secretChatTransport: Viso users (app key, not persona key) read and are read", async () => {
  // one sender per pair: Secret Chat sessions live in the one global page storage, which the two test devices share
  for (const visoSends of [true, false]) {
    const [from, to] = visoSends ? [await person(true), await person()] : [await person(), await person(true)];
    const network = new Map<string, SecretChatTransport>();
    const [tf, tt] = [device(network), device(network)];
    network.set(from.pubkey, tf);
    network.set(to.pubkey, tt);

    await sendSecretChatMessage(tf, from, to.pubkey, "ciao", 0);
    assert.deepEqual((await readSecretChat(tt, to, from.pubkey)).map((m) => m.text), ["ciao"]);
    assert.deepEqual((await readSecretChat(tf, from, to.pubkey)).map((m) => m.text), ["ciao"]);
  }
});

test("secretChatTransport: expired and burned messages are gone; blocked people are not added", async () => {
  const [alice, bob] = [await person(), await person()];
  const ta = device(new Map());
  const roomKey = `freenet_chat_secret_${[alice.pubkey, bob.pubkey].sort().join("_")}`;
  const old: ChatMessage = { id: "old", room_id: "r", sender: bob.pubkey, text: "x", timestamp: 1, sig: "", burn_at: Date.now() - 1 };
  const keep: ChatMessage = { id: "keep", room_id: "r", sender: bob.pubkey, text: "plain", timestamp: 2, sig: "" };
  ta.store.setItem(roomKey, JSON.stringify([old, keep]));
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.id), ["keep"]);
  assert.deepEqual(JSON.parse(ta.store.getItem(roomKey)!).map((m: ChatMessage) => m.id), ["keep"]);

  burnSecretMessage(ta, roomKey.slice("freenet_chat_".length), "keep", alice.pubkey, bob.pubkey);
  assert.deepEqual(JSON.parse(ta.store.getItem(roomKey)!), []);

  const tBlocking = device(new Map(), [bob.pubkey]);
  addSecretChatPeer(tBlocking, alice.pubkey, bob.pubkey);
  assert.deepEqual(secretChatPeers(tBlocking, alice.pubkey), []);
});

test("secretChatTransport: a removed Secret Chat stays removed until a newer message", async () => {
  const [alice, bob] = [await person(), await person()];
  const ta = device(new Map());
  addSecretChatPeer(ta, alice.pubkey, bob.pubkey, 1000);
  removeSecretChatPeer(ta, alice.pubkey, bob.pubkey);
  addSecretChatPeer(ta, alice.pubkey, bob.pubkey, 1000); // the old inbox entry, replayed by a refresh
  assert.deepEqual(secretChatPeers(ta, alice.pubkey), []);
  addSecretChatPeer(ta, alice.pubkey, bob.pubkey, Date.now() + 1000); // a message sent after the removal
  assert.deepEqual(secretChatPeers(ta, alice.pubkey), [bob.pubkey]);
});

test("secretChatTransport: a timed message sent with the placeholder's id replaces it instead of showing twice", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);
  const id = "scmsg_placeholder_1";
  const roomKey = `freenet_chat_${(await sendSecretChatMessage(ta, alice, bob.pubkey, "first", 3600)).room_id}`;
  // the screen's placeholder, as main.ts stores it before sending
  ta.store.setItem(roomKey, JSON.stringify([...JSON.parse(ta.store.getItem(roomKey)!), { id, text: "ciao", sender: alice.pubkey }]));
  await sendSecretChatMessage(ta, alice, bob.pubkey, "ciao", 3600, undefined, id);
  const stored = JSON.parse(ta.store.getItem(roomKey)!);
  assert.equal(stored.filter((m: { id: string }) => m.id === id).length, 1);
  assert.ok(stored.find((m: { id: string }) => m.id === id).text.startsWith("secret:v2:"), "the placeholder's plain text is gone");
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["first", "ciao"]);
});

test("secretChatTransport: an edit reaches the peer sealed, and nothing readable goes onto the wire", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const wire: object[] = [];
  const [ta, tb] = [device(network, [], wire), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "ciao Bob", 0);
  await editSecretMessage(ta, alice, bob.pubkey, sent.id, "ciao Bob, anzi arrivederci");

  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["ciao Bob, anzi arrivederci"], "the peer sees the edit");
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["ciao Bob, anzi arrivederci"], "so do I");
  assert.ok((await readSecretChat(ta, alice, bob.pubkey))[0].edited_at, "marked as edited");
  const edit = wire.find((e: any) => e.type === "chat_edit") as any;
  assert.ok(edit.text.startsWith("secret:v2:"), "sealed");
  assert.ok(!JSON.stringify(wire).includes("arrivederci"), "the new text never leaves in the clear");
});

test("secretChatTransport: only my own message can be edited", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);
  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "ciao Bob", 0);
  await assert.rejects(() => editSecretMessage(tb, bob, alice.pubkey, sent.id, "forged"), /own message/);
});

test("secretChatTransport: a v2 message opens once, then reads from the kept plain text, and a burn forgets it", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "once", 0);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["once"]);
  // the message key is used up: a second read comes from the plain text Bob kept
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["once"]);
  assert.match(tb.store.getItem(`radica_secret_plain_${bob.pubkey}`) ?? "", /once/);

  burnSecretMessage(tb, sent.room_id, sent.id, bob.pubkey, alice.pubkey);
  assert.doesNotMatch(tb.store.getItem(`radica_secret_plain_${bob.pubkey}`) ?? "", /once/);
});

test("secretChatTransport: overlapping reads across a ratchet turn keep the session in step", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "a1", 0);
  await Promise.all([readSecretChat(tb, bob, alice.pubkey), readSecretChat(tb, bob, alice.pubkey)]);
  await sendSecretChatMessage(tb, bob, alice.pubkey, "b1", 0);
  await Promise.all([readSecretChat(ta, alice, bob.pubkey), readSecretChat(ta, alice, bob.pubkey)]);
  await sendSecretChatMessage(ta, alice, bob.pubkey, "a2", 0);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["a1", "b1", "a2"]);
});

test("secretChatTransport: a read before the room is back from the network keeps the plain texts (reload)", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "dopo il reload", 0);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["dopo il reload"]);

  // reload: the room's message list is page storage and comes back from the network later; the plain texts are durable
  const roomKey = `freenet_chat_${sent.room_id}`;
  const [inA, inB] = [ta.store.getItem(roomKey)!, tb.store.getItem(roomKey)!];
  ta.store.setItem(roomKey, "[]");
  tb.store.setItem(roomKey, "[]");
  await readSecretChat(ta, alice, bob.pubkey);
  await readSecretChat(tb, bob, alice.pubkey);
  ta.store.setItem(roomKey, inA);
  tb.store.setItem(roomKey, inB);

  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["dopo il reload"]);
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["dopo il reload"]);
});

test("secretChatTransport: a timed message's plain text is forgotten once its time is up", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "brucia", 1);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["brucia"]);
  const realNow = Date.now;
  Date.now = () => realNow() + 2000;
  try {
    await readSecretChat(tb, bob, alice.pubkey);
  } finally {
    Date.now = realNow;
  }
  assert.doesNotMatch(tb.store.getItem(`radica_secret_plain_${bob.pubkey}`) ?? "", /brucia/);
});

test("secretChatTransport: an expired message stays gone when the room comes back from the network", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "brucia", 1);
  const roomKey = `freenet_chat_${getSecretRoomId(alice.pubkey, bob.pubkey)}`;
  const sealed = tb.store.getItem(roomKey)!; // what the conversation's log will hand back on every resync
  assert.equal((await readSecretChat(tb, bob, alice.pubkey)).length, 1);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 2000;
    assert.equal((await readSecretChat(tb, bob, alice.pubkey)).length, 0); // its time is up
    tb.store.setItem(roomKey, sealed); // the room comes back from the network with the sealed message in it
    Date.now = () => realNow() + 4000;
    assert.deepEqual(await readSecretChat(tb, bob, alice.pubkey), []); // not shown again, not even as unreadable
  } finally {
    Date.now = realNow;
  }
});

test("secretChatTransport: a message burned before the fix (no plain text, no mark) is dropped instead of flashing", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "vecchio", 1);
  await readSecretChat(tb, bob, alice.pubkey); // opened once: its key is spent
  tb.store.setItem(`radica_secret_plain_${bob.pubkey}`, "{}"); // what an older build left: the text forgotten, no burned mark
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5000;
    assert.deepEqual(await readSecretChat(tb, bob, alice.pubkey), []);
    assert.match(tb.store.getItem(`radica_secret_burned_${bob.pubkey}`) ?? "", new RegExp(sent.id));
  } finally {
    Date.now = realNow;
  }
});

test("secretChatTransport: recipient gets full disappearing countdown on open even after transit delay and burns locally", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const wire: object[] = [];
  const [ta, tb] = [device(network, [], wire), device(network, [], wire)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  const sent = await sendSecretChatMessage(ta, alice, bob.pubkey, "delayed hello", 10);
  const realNow = Date.now;
  let bobOpenTime = realNow() + 15_000; // 15s later (> 10s sender TTL!)
  Date.now = () => bobOpenTime;
  try {
    const msgs = await readSecretChat(tb, bob, alice.pubkey);
    assert.equal(msgs.length, 1, "unopened message must not pre-burn before recipient decrypts it");
    assert.equal(msgs[0].text, "delayed hello");
    assert.equal(msgs[0].ttl_seconds, 10);
    assert.equal(msgs[0].burn_started, true);
    assert.ok(msgs[0].burn_at && msgs[0].burn_at >= bobOpenTime + 9_000, "burn_at starts from recipient open time");

    // 5s after opening: still visible with ~5s left
    bobOpenTime += 5_000;
    const mid = await readSecretChat(tb, bob, alice.pubkey);
    assert.equal(mid.length, 1);
    assert.equal(mid[0].burn_at, msgs[0].burn_at);

    // After full 10s on recipient side: expires cleanly
    bobOpenTime += 6_000;
    const expired = await readSecretChat(tb, bob, alice.pubkey);
    assert.equal(expired.length, 0);
  } finally {
    Date.now = realNow;
  }

  // Auto-burn (localOnly) removes locally & records burned id without emitting chat_burn to peer
  const sent2 = await sendSecretChatMessage(ta, alice, bob.pubkey, "second msg", 10);
  wire.length = 0;
  burnSecretMessage(ta, sent.room_id, sent2.id, alice.pubkey, bob.pubkey, { localOnly: true });
  assert.equal(wire.some((w: any) => w.type === "chat_burn"), false, "auto-burn stays local");
  assert.ok(readBurnedSecretIds(ta.store, alice.pubkey).has(sent2.id));
  assert.equal((await readSecretChat(ta, alice, bob.pubkey)).some((m) => m.id === sent2.id), false);

  // Manual delete on either side still emits chat_burn to peer
  burnSecretMessage(tb, sent.room_id, sent2.id, bob.pubkey, alice.pubkey);
  assert.ok(wire.some((w: any) => w.type === "chat_burn"), "manual delete informs peer");
});

test("secretChatTransport: a message and its edit are sealed to each device of the recipient, each reading on its own session", async () => {
  const alice = await person();
  const bob1 = await person(true);
  // bob's second device: same persona, another app key
  const sk2 = crypto.getRandomValues(new Uint8Array(32));
  const enc2 = ed.etc.bytesToHex(await ed.getPublicKeyAsync(sk2));
  const bob2: UserIdentity = { pubkey: bob1.pubkey, secretKey: sk2, encPub: enc2, sign: async () => "sig" };
  const network = new Map<string, SecretChatTransport>();
  const wire: any[] = [];
  const [ta, tb1, tb2] = [device(network, [], wire), device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob1.pubkey, tb1);
  ta.encPubsOf = async (k) => (k === bob1.pubkey ? [bob1.encPub, enc2] : [encPubs.get(k) ?? k]);

  const sent = await sendSecretChatMessage(ta, alice, bob1.pubkey, "ciao", 0);
  const msg = wire.find((e) => e.type === "chat").message as ChatMessage;
  assert.deepEqual(Object.keys(msg.copies ?? {}), [enc2], "one extra copy, for the second device");
  tb2.store.setItem(`freenet_chat_${msg.room_id}`, JSON.stringify([msg])); // the same inbox entry reaches the other device

  assert.deepEqual((await readSecretChat(tb1, bob1, alice.pubkey)).map((m) => m.text), ["ciao"]);
  assert.deepEqual((await readSecretChat(tb2, bob2, alice.pubkey)).map((m) => m.text), ["ciao"], "the other device is not blocked by the first one's read");

  await editSecretMessage(ta, alice, bob1.pubkey, sent.id, "ciao ciao");
  const edit = wire.find((e) => e.type === "chat_edit");
  assert.deepEqual(Object.keys(edit.copies), [enc2]);
  for (const t of [tb1, tb2]) {
    const key = `freenet_chat_${msg.room_id}`;
    const list: ChatMessage[] = JSON.parse(t.store.getItem(key)!);
    list[0].text = edit.text;
    list[0].copies = edit.copies;
    t.store.setItem(key, JSON.stringify(list));
  }
  assert.deepEqual((await readSecretChat(tb1, bob1, alice.pubkey)).map((m) => m.text), ["ciao ciao"]);
  assert.deepEqual((await readSecretChat(tb2, bob2, alice.pubkey)).map((m) => m.text), ["ciao ciao"]);
});

test("secretChatTransport: a message sealed only for my other device says so, instead of 'unable to decrypt'", async () => {
  const alice = await person();
  const bob1 = await person(true);
  const sk2 = crypto.getRandomValues(new Uint8Array(32));
  const bob2: UserIdentity = { pubkey: bob1.pubkey, secretKey: sk2, encPub: ed.etc.bytesToHex(await ed.getPublicKeyAsync(sk2)), sign: async () => "sig" };
  const network = new Map<string, SecretChatTransport>();
  const wire: any[] = [];
  const [ta, tb2] = [device(network, [], wire), device(network)];
  network.set(alice.pubkey, ta);
  // Alice knows only bob's first device (the chat was started there): no copy for the second one
  await sendSecretChatMessage(ta, alice, bob1.pubkey, "solo desktop", 0);
  const msg = wire.find((e) => e.type === "chat").message as ChatMessage;
  tb2.store.setItem(`freenet_chat_${msg.room_id}`, JSON.stringify([msg]));
  assert.deepEqual((await readSecretChat(tb2, bob2, alice.pubkey)).map((m) => m.text), [OTHER_DEVICE]);
});

test("secretChatTransport: what Alice sends from one device reads on her other device, as a message and as an edit", async () => {
  const alice1 = await person(true);
  const sk2 = crypto.getRandomValues(new Uint8Array(32));
  const enc2 = ed.etc.bytesToHex(await ed.getPublicKeyAsync(sk2));
  const alice2: UserIdentity = { pubkey: alice1.pubkey, secretKey: sk2, encPub: enc2, sign: async () => "sig" };
  const bob = await person();
  const network = new Map<string, SecretChatTransport>();
  const wire: any[] = [];
  const [ta1, ta2, tb] = [device(network, [], wire), device(network), device(network)];
  network.set(bob.pubkey, tb);
  ta1.encPubsOf = async (k) => (k === alice1.pubkey ? [alice1.encPub, enc2] : [encPubs.get(k) ?? k]);

  const sent = await sendSecretChatMessage(ta1, alice1, bob.pubkey, "da un dispositivo", 0);
  const msg = wire.find((e) => e.type === "chat").message as ChatMessage;
  assert.deepEqual(Object.keys(msg.copies ?? {}), [enc2], "a copy for Alice's other device, none for Bob (one key)");
  ta2.store.setItem(`freenet_chat_${msg.room_id}`, JSON.stringify([msg])); // the entry also lands in her own inbox

  assert.deepEqual((await readSecretChat(ta2, alice2, bob.pubkey)).map((m) => m.text), ["da un dispositivo"]);
  assert.deepEqual((await readSecretChat(tb, bob, alice1.pubkey)).map((m) => m.text), ["da un dispositivo"]);
  assert.deepEqual((await readSecretChat(ta1, alice1, bob.pubkey)).map((m) => m.text), ["da un dispositivo"]);

  await editSecretMessage(ta1, alice1, bob.pubkey, sent.id, "modificato");
  const edit = wire.find((e) => e.type === "chat_edit");
  const key = `freenet_chat_${msg.room_id}`;
  const list: ChatMessage[] = JSON.parse(ta2.store.getItem(key)!);
  list[0].text = edit.text;
  list[0].copies = edit.copies;
  ta2.store.setItem(key, JSON.stringify(list));
  assert.deepEqual((await readSecretChat(ta2, alice2, bob.pubkey)).map((m) => m.text), ["modificato"]);
});

test("secretChatTransport: an old key this device still reads with, announced as a device, does not hide the copy for this key", async () => {
  // Bob signs in with Viso on a device that used a local key before: it stays among this device's read keys and in
  // his devices log, so senders (and Bob himself) seal an extra copy to it. That copy is not for this device's session.
  const { addReadKeys } = await import("../src/crypto.ts");
  const alice = await person();
  const bob = await person(true);
  const oldSk = crypto.getRandomValues(new Uint8Array(32));
  const oldEnc = ed.etc.bytesToHex(await ed.getPublicKeyAsync(oldSk));
  addReadKeys([ed.etc.bytesToHex(oldSk)]);
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);
  const bobKeys = async (k: string) => (k === bob.pubkey ? [bob.encPub, oldEnc] : [encPubs.get(k) ?? k]);
  ta.encPubsOf = bobKeys;
  tb.encPubsOf = bobKeys;

  await sendSecretChatMessage(ta, alice, bob.pubkey, "ciao Bob", 0);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["ciao Bob"], "Bob reads Alice");
  await sendSecretChatMessage(tb, bob, alice.pubkey, "ciao Alice", 0);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["ciao Bob", "ciao Alice"], "Bob reads his own reply");
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["ciao Bob", "ciao Alice"]);
});

test("secretChatTransport: rollback deadlock auto-retires on unreadable message and heals both peers on reply", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const wire: any[] = [];
  const [ta, tb] = [device(network, [], wire), device(network, [], wire)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "a1", 0);
  await readSecretChat(tb, bob, alice.pubkey);
  await sendSecretChatMessage(tb, bob, alice.pubkey, "b1", 0);
  await readSecretChat(ta, alice, bob.pubkey);
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), "pq");
  assert.equal(drLevel(tb.store, bob.pubkey, alice.pubkey), "pq");

  // Snapshot Bob's session before advancing two more turns
  const bobSnap = tb.store.getItem(DR_SESSIONS_KEY)!;
  const oldBase = drSessions(tb.store, bob.pubkey, alice.pubkey)[0].base;

  await sendSecretChatMessage(ta, alice, bob.pubkey, "a2", 0);
  await readSecretChat(tb, bob, alice.pubkey);
  await sendSecretChatMessage(tb, bob, alice.pubkey, "b2", 0);
  await readSecretChat(ta, alice, bob.pubkey);

  // Alice sends a3 using Bob's newer DH key; Bob loses those ratchet steps
  const a3 = await sendSecretChatMessage(ta, alice, bob.pubkey, "a3", 0);
  tb.store.setItem(DR_SESSIONS_KEY, bobSnap);

  const bobRead = await readSecretChat(tb, bob, alice.pubkey);
  assert.equal(bobRead.find((m) => m.id === a3.id)?.text, UNREADABLE);
  assert.equal(bobRead.find((m) => m.text === "a1")?.text, "a1", "already-opened plaintexts remain readable");
  const failed = JSON.parse(tb.store.getItem(`radica_secret_failed_${bob.pubkey}`) || "{}");
  assert.ok(typeof failed[a3.id] === "string" && failed[a3.id].length > 0, "failed ciphertext tag recorded");
  assert.equal(drLevel(tb.store, bob.pubkey, alice.pubkey), null, "broken session auto-retired");
  assert.ok(drSessions(tb.store, bob.pubkey, alice.pubkey).every((s) => s.retired === true));

  // Bob's reply starts a fresh session (h.d === h.b) and Alice opens it cleanly
  wire.length = 0;
  await sendSecretChatMessage(tb, bob, alice.pubkey, "bob heals", 0);
  const healWire = wire.find((e) => e.type === "chat")?.message as ChatMessage;
  const healHead = JSON.parse(atob(healWire.text.slice(PREFIX_V2.length).split(":")[0].replace(/-/g, "+").replace(/_/g, "/")));
  assert.equal(healHead.d, healHead.b, "reply creates a fresh session");
  assert.notEqual(healHead.b, oldBase);

  const aliceAfterHeal = await readSecretChat(ta, alice, bob.pubkey);
  assert.equal(aliceAfterHeal.at(-1)?.text, "bob heals");

  // Alice's follow-up opens cleanly on Bob's side too, restoring PQ on both sides
  await sendSecretChatMessage(ta, alice, bob.pubkey, "alice follow-up", 0);
  const bobAfterHeal = await readSecretChat(tb, bob, alice.pubkey);
  assert.equal(bobAfterHeal.at(-1)?.text, "alice follow-up");
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), "pq");
  assert.equal(drLevel(tb.store, bob.pubkey, alice.pubkey), "pq");
});

test("secretChatTransport: resetSecretChatSession and removeSecretChatPeer retire sessions without erasing plaintexts", async () => {
  const [alice, bob] = [await person(), await person()];
  const network = new Map<string, SecretChatTransport>();
  const [ta, tb] = [device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob.pubkey, tb);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "before reset", 0);
  await readSecretChat(tb, bob, alice.pubkey);
  await sendSecretChatMessage(tb, bob, alice.pubkey, "reply before reset", 0);
  await readSecretChat(ta, alice, bob.pubkey);
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), "pq");

  // Explicit resetSecretChatSession
  await resetSecretChatSession(ta, alice.pubkey, bob.pubkey);
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), null);
  assert.ok(drSessions(ta.store, alice.pubkey, bob.pubkey).every((s) => s.retired === true));
  assert.match(ta.store.getItem(`radica_secret_plain_${alice.pubkey}`) ?? "", /before reset/);
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["before reset", "reply before reset"]);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "after reset", 0);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["before reset", "reply before reset", "after reset"]);
  await sendSecretChatMessage(tb, bob, alice.pubkey, "reply after reset", 0);
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["before reset", "reply before reset", "after reset", "reply after reset"]);
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), "pq");

  // removeSecretChatPeer also retires active sessions while keeping previously opened plaintexts readable
  removeSecretChatPeer(ta, alice.pubkey, bob.pubkey);
  assert.deepEqual(secretChatPeers(ta, alice.pubkey), []);
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), null);
  assert.ok(drSessions(ta.store, alice.pubkey, bob.pubkey).every((s) => s.retired === true));
  assert.match(ta.store.getItem(`radica_secret_plain_${alice.pubkey}`) ?? "", /after reset/);
  assert.equal((await readSecretChat(ta, alice, bob.pubkey)).length, 4);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "after remove", 0);
  assert.equal((await readSecretChat(tb, bob, alice.pubkey)).at(-1)?.text, "after remove");
  await sendSecretChatMessage(tb, bob, alice.pubkey, "healed after remove", 0);
  assert.equal((await readSecretChat(ta, alice, bob.pubkey)).at(-1)?.text, "healed after remove");
  assert.equal(drLevel(ta.store, alice.pubkey, bob.pubkey), "pq");
});

test("secretChatTransport: auto-retire excludes OTHER_DEVICE, already-opened, retired-base, and already-failed messages", async () => {
  // 1. OTHER_DEVICE does not retire a healthy session
  const alice = await person();
  const bob1 = await person(true);
  const sk2 = crypto.getRandomValues(new Uint8Array(32));
  const enc2 = ed.etc.bytesToHex(await ed.getPublicKeyAsync(sk2));
  const bob2: UserIdentity = { pubkey: bob1.pubkey, secretKey: sk2, encPub: enc2, sign: async () => "sig" };
  const network = new Map<string, SecretChatTransport>();
  const wire: any[] = [];
  const [ta, tb1, tb2] = [device(network, [], wire), device(network), device(network)];
  network.set(alice.pubkey, ta);
  network.set(bob1.pubkey, tb1);
  ta.encPubsOf = async (k) => (k === bob1.pubkey ? [bob1.encPub, enc2] : [encPubs.get(k) ?? k]);
  tb2.encPubsOf = async (k) => [encPubs.get(k) ?? k];

  await sendSecretChatMessage(ta, alice, bob1.pubkey, "both", 0);
  const msgBoth = wire.at(-1).message as ChatMessage;
  tb2.store.setItem(`freenet_chat_${msgBoth.room_id}`, JSON.stringify([msgBoth]));
  assert.deepEqual((await readSecretChat(tb2, bob2, alice.pubkey)).map((m) => m.text), ["both"]);
  await sendSecretChatMessage(tb2, bob2, alice.pubkey, "from bob2", 0);
  assert.equal(drLevel(tb2.store, bob2.pubkey, alice.pubkey), "pq");

  // Alice sends a message sealed only to bob1.encPub
  ta.encPubsOf = async (k) => (k === bob1.pubkey ? [bob1.encPub] : [encPubs.get(k) ?? k]);
  await sendSecretChatMessage(ta, alice, bob1.pubkey, "only bob1", 0);
  const msgOnly1 = wire.at(-1).message as ChatMessage;
  const bob2RoomKey = `freenet_chat_${msgBoth.room_id}`;
  tb2.store.setItem(bob2RoomKey, JSON.stringify([...JSON.parse(tb2.store.getItem(bob2RoomKey)!), msgOnly1]));
  const bob2Msgs = await readSecretChat(tb2, bob2, alice.pubkey);
  assert.equal(bob2Msgs.at(-1)?.text, OTHER_DEVICE);
  assert.equal(tb2.store.getItem(`radica_secret_failed_${bob2.pubkey}`), null);
  assert.equal(drLevel(tb2.store, bob2.pubkey, alice.pubkey), "pq", "OTHER_DEVICE must not retire healthy session");

  // 2. "Secret Chat message already opened" does not retire a healthy session
  const [a2, b2] = [await person(), await person()];
  const net2 = new Map<string, SecretChatTransport>();
  const [ta2, tb] = [device(net2), device(net2)];
  net2.set(a2.pubkey, ta2);
  net2.set(b2.pubkey, tb);
  await sendSecretChatMessage(ta2, a2, b2.pubkey, "m1", 0);
  await readSecretChat(tb, b2, a2.pubkey);
  await sendSecretChatMessage(tb, b2, a2.pubkey, "r1", 0);
  await readSecretChat(ta2, a2, b2.pubkey);
  const m2 = await sendSecretChatMessage(ta2, a2, b2.pubkey, "m2", 0);
  await readSecretChat(tb, b2, a2.pubkey);
  assert.equal(drLevel(tb.store, b2.pubkey, a2.pubkey), "pq");

  const rKey = `freenet_chat_${m2.room_id}`;
  const storedList: ChatMessage[] = JSON.parse(tb.store.getItem(rKey)!);
  const sealedM2 = storedList.find((m) => m.id === m2.id)!;
  tb.store.setItem(rKey, JSON.stringify([...storedList, { ...sealedM2, id: "dup_already_opened", timestamp: sealedM2.timestamp + 1 }]));
  const afterDup = await readSecretChat(tb, b2, a2.pubkey);
  assert.equal(afterDup.find((m) => m.id === "dup_already_opened")?.text, UNREADABLE);
  assert.equal(tb.store.getItem(`radica_secret_failed_${b2.pubkey}`), null);
  assert.equal(drLevel(tb.store, b2.pubkey, a2.pubkey), "pq", "already-opened error must not retire healthy session");

  // 3. Message matching an already-retired session base does not retire the newer healthy session
  const retiredBase = peekDrHeaderBase(sealedM2.text)!;
  await resetSecretChatSession(ta2, a2.pubkey, b2.pubkey);
  await resetSecretChatSession(tb, b2.pubkey, a2.pubkey);
  await sendSecretChatMessage(ta2, a2, b2.pubkey, "fresh1", 0);
  await readSecretChat(tb, b2, a2.pubkey);
  await sendSecretChatMessage(tb, b2, a2.pubkey, "fresh2", 0);
  await readSecretChat(ta2, a2, b2.pubkey);
  assert.equal(drLevel(tb.store, b2.pubkey, a2.pubkey), "pq");

  const b64u = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const retiredBadCipher = `${PREFIX_V2}${b64u({ b: retiredBase, d: "ff".repeat(32), pn: 0, n: 0 })}:${"00".repeat(12)}:${"11".repeat(20)}`;
  tb.store.setItem(
    rKey,
    JSON.stringify([
      ...JSON.parse(tb.store.getItem(rKey)!),
      { id: "stale_retired_msg", room_id: m2.room_id, sender: a2.pubkey, recipient: b2.pubkey, text: retiredBadCipher, timestamp: Date.now() + 10, sig: "sig", is_secret: true, enc_pub: a2.encPub, to_enc_pub: b2.encPub },
    ])
  );
  const afterRetiredBase = await readSecretChat(tb, b2, a2.pubkey);
  assert.equal(afterRetiredBase.find((m) => m.id === "stale_retired_msg")?.text, UNREADABLE);
  assert.equal(tb.store.getItem(`radica_secret_failed_${b2.pubkey}`), null);
  assert.equal(drLevel(tb.store, b2.pubkey, a2.pubkey), "pq", "retired-base failure must not retire newer active session");

  // 4. Previously seen failed (id, tag) in radica_secret_failed_<me> does not retire a new healthy session
  const unknownBaseCipher = `${PREFIX_V2}${b64u({ b: "aa".repeat(32), d: "aa".repeat(32), pn: 0, n: 0 })}:${"00".repeat(12)}:${"22".repeat(20)}`;
  tb.store.setItem(
    rKey,
    JSON.stringify([
      ...JSON.parse(tb.store.getItem(rKey)!),
      { id: "bad_once", room_id: m2.room_id, sender: a2.pubkey, recipient: b2.pubkey, text: unknownBaseCipher, timestamp: Date.now() + 20, sig: "sig", is_secret: true, enc_pub: a2.encPub, to_enc_pub: b2.encPub },
    ])
  );
  await readSecretChat(tb, b2, a2.pubkey);
  assert.equal(drLevel(tb.store, b2.pubkey, a2.pubkey), null, "first failure records tag and retires");
  assert.equal(JSON.parse(tb.store.getItem(`radica_secret_failed_${b2.pubkey}`)!).bad_once, unknownBaseCipher.slice(-32));

  // Re-establish healthy PQ session while bad_once remains in room storage
  await sendSecretChatMessage(tb, b2, a2.pubkey, "heal1", 0);
  await readSecretChat(ta2, a2, b2.pubkey);
  await sendSecretChatMessage(ta2, a2, b2.pubkey, "heal2", 0);
  await readSecretChat(tb, b2, a2.pubkey);
  assert.equal(drLevel(tb.store, b2.pubkey, a2.pubkey), "pq", "already-failed (id, tag) must not re-retire healthy session");
});

test("secretChatTransport: withCrossTabLock uses navigator.locks, falls back on SecurityError before fn, and propagates fn errors once", async () => {
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    // 1. Acquires navigator.locks.request when available
    const requested: string[] = [];
    Object.defineProperty(globalThis, "navigator", {
      value: {
        locks: {
          request: async <R>(name: string, cb: () => Promise<R>): Promise<R> => {
            requested.push(name);
            return await cb();
          },
        },
      },
      configurable: true,
      writable: true,
    });
    const res1 = await withCrossTabLock("peerA", async () => "locked-ok");
    assert.equal(res1, "locked-ok");
    assert.deepEqual(requested, ["radica_dr_peerA"]);

    // 2. Falls back cleanly when navigator.locks.request rejects with SecurityError before running fn (!ran)
    let fallbackCalls = 0;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        locks: {
          request: async () => {
            throw new DOMException("Opaque origin locks disabled", "SecurityError");
          },
        },
      },
      configurable: true,
      writable: true,
    });
    const res2 = await withCrossTabLock("peerB", async () => {
      fallbackCalls++;
      return "fallback-ok";
    });
    assert.equal(res2, "fallback-ok");
    assert.equal(fallbackCalls, 1);

    // 3. Propagates errors thrown inside fn() once without double-executing fn()
    let throwCalls = 0;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        locks: {
          request: async <R>(_name: string, cb: () => Promise<R>): Promise<R> => await cb(),
        },
      },
      configurable: true,
      writable: true,
    });
    await assert.rejects(
      () =>
        withCrossTabLock("peerC", async () => {
          throwCalls++;
          throw new Error("boom inside lock");
        }),
      /boom inside lock/
    );
    assert.equal(throwCalls, 1, "fn must not re-run when fn itself throws");
  } finally {
    if (origNavDesc) Object.defineProperty(globalThis, "navigator", origNavDesc);
    else delete (globalThis as any).navigator;
  }
});

// TASK-079: one persona on two devices. `announced` stands for the `devices/<persona>` log (`secret_device` entries).
const hexPub = async (sk: Uint8Array) => ed.etc.bytesToHex(await ed.getPublicKeyAsync(sk));
const lost = (ms: ChatMessage[]) => ms.filter((m) => m.text === UNREADABLE || m.text === OTHER_DEVICE).map((m) => m.id);

function mapStore(): SecretChatTransport["store"] {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

/** A device on a network where an entry reaches every device of each named inbox. `newClient`: it has `secretPubsOf`. */
function multiDevice(net: Map<string, SecretChatTransport[]>, keysOf: (k: string) => string[], announced: Map<string, string[]>, newClient: boolean, wire: any[] = [], store: SecretChatTransport["store"] = mapStore()): SecretChatTransport {
  const t: SecretChatTransport = {
    store,
    blockedBy: () => new Set(),
    visibleChat: (r) => JSON.parse(store.getItem(`freenet_chat_${r}`) || "[]"),
    encPubOf: async (k) => keysOf(k)[0],
    encPubsOf: async (k) => keysOf(k),
    deliver: async (entry: any, inboxes) => {
      wire.push(entry);
      for (const who of inboxes)
        for (const o of net.get(who) ?? []) {
          if (o === t) continue;
          const key = `freenet_chat_${entry.type === "chat" ? entry.message.room_id : entry.roomId}`;
          const l: ChatMessage[] = JSON.parse(o.store.getItem(key) || "[]");
          if (entry.type === "chat" && !l.some((m) => m.id === entry.message.id)) l.push(entry.message);
          if (entry.type === "chat_edit") {
            const m = l.find((x) => x.id === entry.messageId);
            if (m) Object.assign(m, { text: entry.text, copies: entry.copies, edited_at: 1 });
          }
          o.store.setItem(key, JSON.stringify(l));
        }
    },
  };
  if (newClient) upgrade(t, announced);
  return t;
}
/** The client update: the transport learns `secretPubsOf` (newest first, like `deviceKeys(...).reverse()`). */
function upgrade(t: SecretChatTransport, announced: Map<string, string[]>): void {
  t.secretPubsOf = async (k) => [...(announced.get(k) ?? [])].reverse();
}
/** `announceDevice`: this device's Secret Chat key goes into `devices/<persona>`. */
function announce(t: SecretChatTransport, persona: string, announced: Map<string, string[]>): string {
  const pub = secretDeviceKey(t.store, persona).pub;
  announced.set(persona, [...(announced.get(persona) ?? []), pub]);
  return pub;
}

/** The orchestrator's repro: Bob, Alice's web and Alice's android take turns (7 messages), every device reading as soon
 *  as a message lands. Returns the ids each device could not read at the end, and what each one shows. */
async function twoDevices(aliceWeb: UserIdentity, aliceAndroid: UserIdentity, keysOf: (k: string) => string[], bob: UserIdentity, opts: { aliceNew: boolean; bobNew: boolean }) {
  const net = new Map<string, SecretChatTransport[]>();
  const announced = new Map<string, string[]>();
  const wire: any[] = [];
  const [w, a] = [multiDevice(net, keysOf, announced, opts.aliceNew, wire), multiDevice(net, keysOf, announced, opts.aliceNew, wire)];
  const b = multiDevice(net, keysOf, announced, opts.bobNew, wire);
  net.set(aliceWeb.pubkey, [w, a]);
  net.set(bob.pubkey, [b]);
  if (opts.aliceNew) for (const t of [w, a]) announce(t, aliceWeb.pubkey, announced);
  if (opts.bobNew) announce(b, bob.pubkey, announced);
  const warn = console.warn;
  console.warn = () => {}; // the old-client runs log every message they cannot open
  try {
    let n = 0;
    const readAll = async () => {
      await readSecretChat(w, aliceWeb, bob.pubkey);
      await readSecretChat(a, aliceAndroid, bob.pubkey);
      await readSecretChat(b, bob, aliceWeb.pubkey);
    };
    const say = async (t: SecretChatTransport, who: UserIdentity, to: string, txt: string) => {
      await sendSecretChatMessage(t, who, to, txt, 0, undefined, `m${++n}`);
      await readAll();
    };
    await say(b, bob, aliceWeb.pubkey, "b1");
    await say(w, aliceWeb, bob.pubkey, "w1");
    await say(b, bob, aliceWeb.pubkey, "b2");
    await say(a, aliceAndroid, bob.pubkey, "a1");
    await say(b, bob, aliceWeb.pubkey, "b3");
    await say(w, aliceWeb, bob.pubkey, "w2");
    await say(b, bob, aliceWeb.pubkey, "b4");
    const [rw, ra, rb] = [await readSecretChat(w, aliceWeb, bob.pubkey), await readSecretChat(a, aliceAndroid, bob.pubkey), await readSecretChat(b, bob, aliceWeb.pubkey)];
    return { web: lost(rw), android: lost(ra), bob: lost(rb), texts: { web: rw.map((m) => m.text), android: ra.map((m) => m.text), bob: rb.map((m) => m.text) }, wire };
  } finally {
    console.warn = warn;
  }
}
const ALL = ["b1", "w1", "b2", "a1", "b3", "w2", "b4"];

test("secretChatTransport (TASK-079 a): a local identity on two devices, the same key: every device reads every message", async () => {
  const sk = crypto.getRandomValues(new Uint8Array(32));
  const alice = { pubkey: await hexPub(sk), secretKey: sk, encPub: await hexPub(sk), sign: async () => "sig" };
  const bob = await person();
  const r = await twoDevices(alice, { ...alice }, (k) => [k], bob, { aliceNew: true, bobNew: true });
  assert.deepEqual({ web: r.web, android: r.android, bob: r.bob }, { web: [], android: [], bob: [] });
  assert.deepEqual(r.texts, { web: ALL, android: ALL, bob: ALL });
  const sent = r.wire.filter((e) => e.type === "chat").map((e) => e.message as ChatMessage);
  assert.ok(sent.every((m) => m.enc_pub !== alice.encPub && m.enc_pub !== bob.encPub), "device mode: sealed with device keys, never the identity key");
});

test("secretChatTransport (TASK-079 b): current Viso (one shared app key on both devices): every device reads every message", async () => {
  const persona = await hexPub(crypto.getRandomValues(new Uint8Array(32)));
  const app = crypto.getRandomValues(new Uint8Array(32));
  const appPub = await hexPub(app);
  const alice: UserIdentity = { pubkey: persona, secretKey: app, encPub: appPub, sign: async () => "sig" };
  const bob = await person();
  const r = await twoDevices(alice, { ...alice }, (k) => (k === persona ? [appPub] : [k]), bob, { aliceNew: true, bobNew: true });
  assert.deepEqual({ web: r.web, android: r.android, bob: r.bob }, { web: [], android: [], bob: [] });
  assert.deepEqual(r.texts, { web: ALL, android: ALL, bob: ALL });
});

test("secretChatTransport (TASK-079 c): Bob on an old client (no secretPubsOf) and an updated Alice: today's behaviour", async () => {
  const bob = await person();
  // one Alice device: everything flows both ways, in legacy mode
  const one = await person();
  const net = new Map<string, SecretChatTransport[]>();
  const announced = new Map<string, string[]>();
  const wire: any[] = [];
  const [ta, tb] = [multiDevice(net, (k) => [k], announced, true, wire), multiDevice(net, (k) => [k], announced, false, wire)];
  net.set(one.pubkey, [ta]);
  net.set(bob.pubkey, [tb]);
  announce(ta, one.pubkey, announced); // Alice announces; Bob, an old client, never looks
  await sendSecretChatMessage(ta, one, bob.pubkey, "da Alice", 0);
  assert.deepEqual((await readSecretChat(tb, bob, one.pubkey)).map((m) => m.text), ["da Alice"]);
  await sendSecretChatMessage(tb, bob, one.pubkey, "da Bob", 0);
  assert.deepEqual((await readSecretChat(ta, one, bob.pubkey)).map((m) => m.text), ["da Alice", "da Bob"]);
  assert.deepEqual((await readSecretChat(tb, bob, one.pubkey)).map((m) => m.text), ["da Alice", "da Bob"]);
  const msgs = wire.filter((e) => e.type === "chat").map((e) => e.message as ChatMessage);
  assert.deepEqual(msgs.map((m) => [m.enc_pub, m.to_enc_pub]), [[one.encPub, bob.encPub], [bob.encPub, one.encPub]], "legacy mode both ways");

  // old Viso (one app key per device, both announced as message keys): every device reads everything, as before
  const persona = await hexPub(crypto.getRandomValues(new Uint8Array(32)));
  const [k1, k2] = [crypto.getRandomValues(new Uint8Array(32)), crypto.getRandomValues(new Uint8Array(32))];
  const [p1, p2] = [await hexPub(k1), await hexPub(k2)];
  const perDevice = await twoDevices(
    { pubkey: persona, secretKey: k1, encPub: p1, sign: async () => "sig" },
    { pubkey: persona, secretKey: k2, encPub: p2, sign: async () => "sig" },
    (k) => (k === persona ? [p1, p2] : [k]),
    bob,
    { aliceNew: true, bobNew: false }
  );
  assert.deepEqual({ web: perDevice.web, android: perDevice.android, bob: perDevice.bob }, { web: [], android: [], bob: [] });

  // known limit (spec Risks): one key on two devices with an old-client peer keeps the old bug on Alice's side
  const sk = crypto.getRandomValues(new Uint8Array(32));
  const same = { pubkey: await hexPub(sk), secretKey: sk, encPub: await hexPub(sk), sign: async () => "sig" };
  const r = await twoDevices(same, { ...same }, (k) => [k], bob, { aliceNew: true, bobNew: false });
  assert.deepEqual(r.bob, [], "Bob still reads everything");
  assert.ok(r.web.length && r.android.length, "each Alice device loses some messages, as before the fix");
});

test("secretChatTransport (TASK-079): regression proof, the same run with both clients old still loses messages on both Alice devices", async () => {
  const sk = crypto.getRandomValues(new Uint8Array(32));
  const alice = { pubkey: await hexPub(sk), secretKey: sk, encPub: await hexPub(sk), sign: async () => "sig" };
  const r = await twoDevices(alice, { ...alice }, (k) => [k], await person(), { aliceNew: false, bobNew: false });
  assert.deepEqual(r.bob, []);
  assert.ok(r.web.length && r.android.length, "the bug TASK-079 fixes, still there without secretPubsOf");
});

test("secretChatTransport (TASK-079 d): a message sealed to the identity key before the upgrade still opens after it", async () => {
  const [alice, bob] = [await person(), await person()];
  const net = new Map<string, SecretChatTransport[]>();
  const announced = new Map<string, string[]>();
  const wire: any[] = [];
  const [ta, tb] = [multiDevice(net, (k) => [k], announced, true, wire), multiDevice(net, (k) => [k], announced, false, wire)];
  net.set(alice.pubkey, [ta]);
  net.set(bob.pubkey, [tb]);
  announce(ta, alice.pubkey, announced);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "prima", 0); // Bob still old: legacy mode
  upgrade(tb, announced); // Bob updates before reading it
  const bobDev = announce(tb, bob.pubkey, announced);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["prima"]);

  await sendSecretChatMessage(ta, alice, bob.pubkey, "dopo", 0);
  const msgs = wire.filter((e) => e.type === "chat").map((e) => e.message as ChatMessage);
  assert.deepEqual(msgs.map((m) => m.to_enc_pub), [bob.encPub, bobDev], "legacy, then device mode");
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["prima", "dopo"]);
  await sendSecretChatMessage(tb, bob, alice.pubkey, "risposta", 0);
  assert.deepEqual((await readSecretChat(ta, alice, bob.pubkey)).map((m) => m.text), ["prima", "dopo", "risposta"]);
  assert.deepEqual((await readSecretChat(tb, bob, alice.pubkey)).map((m) => m.text), ["prima", "dopo", "risposta"]);
});

test("secretChatTransport (TASK-079 e): edits open in both modes, on the peer and on my other device", async () => {
  // a device-mode message, Alice on two devices with the same key
  const sk = crypto.getRandomValues(new Uint8Array(32));
  const alice = { pubkey: await hexPub(sk), secretKey: sk, encPub: await hexPub(sk), sign: async () => "sig" };
  const bob = await person();
  const net = new Map<string, SecretChatTransport[]>();
  const announced = new Map<string, string[]>();
  const wire: any[] = [];
  const [w, a, b] = [0, 1, 2].map(() => multiDevice(net, (k) => [k], announced, true, wire));
  net.set(alice.pubkey, [w, a]);
  net.set(bob.pubkey, [b]);
  announce(w, alice.pubkey, announced);
  announce(a, alice.pubkey, announced);
  announce(b, bob.pubkey, announced);
  const sent = await sendSecretChatMessage(w, alice, bob.pubkey, "ciao", 0);
  for (const [t, me, peer] of [[b, bob, alice.pubkey], [a, alice, bob.pubkey]] as const) assert.deepEqual((await readSecretChat(t, me, peer)).map((m) => m.text), ["ciao"]);
  await editSecretMessage(w, alice, bob.pubkey, sent.id, "ciao ciao");
  for (const [t, me, peer] of [[b, bob, alice.pubkey], [a, alice, bob.pubkey], [w, alice, bob.pubkey]] as const)
    assert.deepEqual((await readSecretChat(t, me, peer)).map((m) => m.text), ["ciao ciao"]);
  assert.ok(!JSON.stringify(wire).includes("ciao ciao"), "the edit is sealed");

  // a legacy message, edited after Bob updated: still sealed in legacy mode, and it opens
  const [alice2, bob2] = [await person(), await person()];
  const net2 = new Map<string, SecretChatTransport[]>();
  const ann2 = new Map<string, string[]>();
  const [ta, tb] = [multiDevice(net2, (k) => [k], ann2, true), multiDevice(net2, (k) => [k], ann2, false)];
  net2.set(alice2.pubkey, [ta]);
  net2.set(bob2.pubkey, [tb]);
  announce(ta, alice2.pubkey, ann2);
  const old = await sendSecretChatMessage(ta, alice2, bob2.pubkey, "vecchio", 0);
  assert.deepEqual((await readSecretChat(tb, bob2, alice2.pubkey)).map((m) => m.text), ["vecchio"]);
  upgrade(tb, ann2);
  announce(tb, bob2.pubkey, ann2);
  await editSecretMessage(ta, alice2, bob2.pubkey, old.id, "vecchio, modificato");
  assert.deepEqual((await readSecretChat(tb, bob2, alice2.pubkey)).map((m) => m.text), ["vecchio, modificato"]);
  assert.deepEqual((await readSecretChat(ta, alice2, bob2.pubkey)).map((m) => m.text), ["vecchio, modificato"]);
});

test("secretChatTransport (TASK-079 f): secretDeviceKey is stable per persona, distinct across personas and devices, the same object", async () => {
  const map = new Map<string, string>();
  const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  const k1 = secretDeviceKey(store, "p1");
  assert.equal(secretDeviceKey(store, "p1"), k1, "the same object, so the ML-KEM cache keeps hitting");
  assert.match(map.get("radica_secret_device_p1") ?? "", /^[0-9a-f]{64}$/);
  assert.equal(k1.pub, await hexPub(k1.secretKey));
  assert.notEqual(secretDeviceKey(store, "p2").pub, k1.pub, "two personas on one device never share (or link) a key");
  const other = new Map<string, string>();
  assert.notEqual(secretDeviceKey({ getItem: (k) => other.get(k) ?? null, setItem: (k, v) => void other.set(k, v) }, "p1").pub, k1.pub, "another device, another key");
  // a damaged value is replaced, not used
  map.set("radica_secret_device_p3", "zz");
  assert.match(secretDeviceKey(store, "p3").pub, /^[0-9a-f]{64}$/);
  assert.match(map.get("radica_secret_device_p3")!, /^[0-9a-f]{64}$/);
});

// TASK-108: the web page and Desktop on one node, holding one copied device key, after the update.
/** A client's page storage as `durable` sees it. `own`: it keeps it itself (Desktop). */
function pageStore(own: boolean) {
  const map = new Map<string, string>();
  const store: DurableStore & { map: Map<string, string> } = {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
      store.onWrite?.(k);
    },
    keys: () => [...map.keys()],
    ...(own ? { persistent: () => true } : {}),
  };
  return store;
}

for (const deskFirst of [false, true])
  test(`secretChatTransport (TASK-108): web and Desktop with one copied key read and answer for each other, ${deskFirst ? "Desktop" : "web"} starting first`, async () => {
    const [alice, bob] = [await person(), await person()];
    const me = alice.pubkey;
    const net = new Map<string, SecretChatTransport[]>();
    const announced = new Map<string, string[]>();
    const nodeMap = new Map<string, string>();
    const node = { get: async (k: string) => nodeMap.get(k) ?? null, put: async (k: string, v: string) => void nodeMap.set(k, v) };
    const at = (store: SecretChatTransport["store"]) => multiDevice(net, (k) => [k], announced, true, [], store);
    const read = async (t: SecretChatTransport, who = alice) => (await readSecretChat(t, who, who === alice ? bob.pubkey : me)).map((m) => m.text);
    const say = (t: SecretChatTransport, who: UserIdentity, text: string, id: string) =>
      sendSecretChatMessage(t, who, who === alice ? bob.pubkey : me, text, 0, undefined, id);

    // before the update: Desktop restored the web page's device key and sessions
    const oldStore = pageStore(false);
    const deskStore = pageStore(true);
    const [oldWeb, desk, b] = [at(oldStore), at(deskStore), at(mapStore())];
    net.set(me, [oldWeb, desk]);
    net.set(bob.pubkey, [b]);
    const oldKey = announce(oldWeb, me, announced);
    announce(b, bob.pubkey, announced);
    await say(b, bob, "vecchio", "m1");
    assert.deepEqual(await read(oldWeb), ["vecchio"]);
    await say(oldWeb, alice, "mio", "m2");
    assert.deepEqual(await read(b, bob), ["vecchio", "mio"]);
    const roomKey = `freenet_chat_${getSecretRoomId(me, bob.pubkey)}`;
    const durableState = [...oldStore.map].filter(([k]) => k.startsWith("radica_secret_"));
    for (const [k, v] of durableState) deskStore.map.set(k, v);
    nodeMap.set(`durable:${me}`, JSON.stringify(Object.fromEntries(durableState)));
    await say(b, bob, "non letto", "m3"); // sealed to the old key, opened by nobody yet

    // the update: the web page reloads empty (the room log comes back from the network), Desktop keeps its storage
    const webStore = pageStore(false);
    webStore.map.set(roomKey, oldStore.map.get(roomKey)!);
    const web = at(webStore);
    net.set(me, [web, desk]);
    const dWeb = createDurable(webStore, node, 5);
    const dDesk = createDurable(deskStore, node, 5);
    for (const d of deskFirst ? [dDesk, dWeb] : [dWeb, dDesk]) {
      await d.start(me);
      await d.flush();
    }
    assert.equal(secretDeviceKey(web.store, me).pub, oldKey, "the browser keeps the key");
    const deskKey = announce(desk, me, announced);
    assert.notEqual(deskKey, oldKey, "Desktop got its own");

    const history = ["vecchio", "mio", "non letto"];
    assert.deepEqual(await read(desk), history, "old plain text stays, the unread one opens");
    assert.deepEqual(await read(web), history);

    // read on the web, answer from Desktop; then the other way round
    await say(b, bob, "b2", "m4");
    assert.equal((await read(web)).at(-1), "b2");
    await say(desk, alice, "da desktop", "m5");
    assert.equal((await read(web)).at(-1), "da desktop");
    assert.equal((await read(b, bob)).at(-1), "da desktop");
    await say(b, bob, "b3", "m6");
    assert.equal((await read(desk)).at(-1), "b3");
    await say(web, alice, "dal web", "m7");
    assert.equal((await read(desk)).at(-1), "dal web");
    assert.equal((await read(b, bob)).at(-1), "dal web");

    const all = [...history, "b2", "da desktop", "b3", "dal web"];
    assert.deepEqual(await read(web), all);
    assert.deepEqual(await read(desk), all);
    assert.deepEqual(await read(b, bob), all);

    await assert.rejects(() => editSecretMessage(desk, alice, bob.pubkey, "m2", "cambiato"), /old key/);
    await editSecretMessage(desk, alice, bob.pubkey, "m5", "da desktop, modificato");
    assert.equal((await read(web))[4], "da desktop, modificato");
    assert.equal((await read(b, bob))[4], "da desktop, modificato");
    await Promise.all([dWeb.flush(), dDesk.flush()]);
  });
