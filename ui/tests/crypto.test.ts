import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import {
  formatPostSignatureMessage,
  formatCommentSignatureMessage,
  formatProfileSignatureMessage,
  formatLikeSignatureMessage,
  formatFollowingSignatureMessage,
  formatDeleteSignatureMessage,
  formatChatMessageSignatureMessage,
  formatCommunitySignatureMessage,
  formatModActionSignatureMessage,
  encryptDirectMessage,
  decryptDirectMessage,
  generateRoomKey,
  encryptWithSymmetricKey,
  decryptWithSymmetricKey,
  encryptRoomKeyForPeer,
  decryptRoomKeyFromPeer,
  formatPrivateRoomSignatureMessage,
  verifySignature,
  bytesToHex,
  hexToBytes,
} from "../src/crypto.ts";

test("crypto: message formatters generate deterministic structured strings", () => {
  const postMsg = formatPostSignatureMessage({
    id: "p123",
    author: "author_hex",
    category: "moment",
    caption: "Hello world!",
    media_uri: "data:image/webp;base64,AA",
    location: "Rome",
    timestamp: 1700000000,
  });
  assert.equal(postMsg, "radica/post/v2:p123:author_hex:moment:Hello world!:data:image/webp;base64,AA::Rome::false:1700000000");

  const commentMsg = formatCommentSignatureMessage("c456", "p123", "commenter_hex", "Great post!", 1700000050);
  assert.equal(commentMsg, "radica/comment/v2:c456:p123:commenter_hex:Great post!:1700000050");

  const profileMsg = formatProfileSignatureMessage("owner_hex", "Alice", "Decentralized builder", "avatar.png", "enc_hex", 1700000100);
  assert.equal(profileMsg, "radica/profile/v3:owner_hex:Alice:Decentralized builder:avatar.png:enc_hex:1700000100");

  assert.equal(formatLikeSignatureMessage("o", "p1", "l", true, 5), "radica/like/v2:o:p1:l:true:5");
  assert.equal(formatFollowingSignatureMessage("o", 7, ["bb", "aa"]), "radica/following/v2:o:7:aa,bb");
  assert.equal(formatDeleteSignatureMessage("o", "p1"), "radica/delete/v2:o:p1");

  const chatMsg = formatChatMessageSignatureMessage(
    "m789",
    "general",
    "alice_hex",
    "bob_hex",
    "Secret hello",
    1700000150
  );
  assert.equal(chatMsg, "m789:general:alice_hex:bob_hex:Secret hello:1700000150");

  const commMsg = formatCommunitySignatureMessage(
    "comm-tech",
    "tech",
    "Technology",
    "creator_hex",
    1700000200
  );
  assert.equal(commMsg, "comm-tech:tech:Technology:creator_hex:1700000200");

  const modMsg = formatModActionSignatureMessage(
    "comm-tech",
    "delete_post",
    "post_bad",
    "mod_hex",
    1700000250
  );
  assert.equal(modMsg, "comm-tech:delete_post:post_bad:mod_hex:1700000250");
});

test("crypto: 1-on-1 E2EE encryption & decryption via X25519 ECDH + AES-GCM", async () => {
  // Alice keypair
  const alicePriv = ed.utils.randomPrivateKey();
  const alicePub = await ed.getPublicKeyAsync(alicePriv);
  const alicePubHex = ed.etc.bytesToHex(alicePub);

  // Bob keypair
  const bobPriv = ed.utils.randomPrivateKey();
  const bobPub = await ed.getPublicKeyAsync(bobPriv);
  const bobPubHex = ed.etc.bytesToHex(bobPub);

  const secretMessage = "Confidential P2P transmission over Freenet 🚀🔒";

  // Alice encrypts for Bob
  const encrypted = await encryptDirectMessage(alicePriv, bobPubHex, secretMessage);
  assert.ok(encrypted.startsWith("e2e:"), "Ciphertext must have e2e: prefix");

  const parts = encrypted.split(":");
  assert.equal(parts.length, 3, "Encrypted format must be e2e:<ivHex>:<cipherHex>");
  assert.equal(parts[1].length, 24, "IV must be 12 bytes (24 hex characters)");
  assert.notEqual(parts[2], secretMessage, "Plaintext must not be exposed");

  // Bob decrypts from Alice
  const decryptedByBob = await decryptDirectMessage(bobPriv, alicePubHex, encrypted);
  assert.equal(decryptedByBob, secretMessage);

  // Bob replies to Alice
  const reply = "Received loud and clear, Alice!";
  const encryptedReply = await encryptDirectMessage(bobPriv, alicePubHex, reply);
  const decryptedByAlice = await decryptDirectMessage(alicePriv, bobPubHex, encryptedReply);
  assert.equal(decryptedByAlice, reply);
});

test("crypto: E2EE handles tampered ciphertexts and non-e2e plaintexts gracefully", async () => {
  const alicePriv = ed.utils.randomPrivateKey();
  const bobPriv = ed.utils.randomPrivateKey();
  const alicePubHex = ed.etc.bytesToHex(await ed.getPublicKeyAsync(alicePriv));
  const bobPubHex = ed.etc.bytesToHex(await ed.getPublicKeyAsync(bobPriv));

  const encrypted = await encryptDirectMessage(alicePriv, bobPubHex, "Secret data");

  // Tamper ciphertext
  const tampered = encrypted.slice(0, -4) + "0000";
  const decryptedTampered = await decryptDirectMessage(bobPriv, alicePubHex, tampered);
  assert.equal(decryptedTampered, "[Encrypted message - unable to decrypt]");

  // Plaintext without e2e: prefix passes through untouched
  const plainText = "Standard community chat message without encryption";
  const decryptedPlain = await decryptDirectMessage(bobPriv, alicePubHex, plainText);
  assert.equal(decryptedPlain, plainText);
});

test("crypto: Private Room group encryption (AES-256-GCM + X25519 ECIES)", async () => {
  // 1. Members: Alice (creator), Bob, Charlie, and Eve (intruder)
  const alicePriv = ed.utils.randomPrivateKey();
  const alicePubHex = ed.etc.bytesToHex(await ed.getPublicKeyAsync(alicePriv));

  const bobPriv = ed.utils.randomPrivateKey();
  const bobPubHex = ed.etc.bytesToHex(await ed.getPublicKeyAsync(bobPriv));

  const charliePriv = ed.utils.randomPrivateKey();
  const charliePubHex = ed.etc.bytesToHex(await ed.getPublicKeyAsync(charliePriv));

  const evePriv = ed.utils.randomPrivateKey();

  // 2. Room signature format
  const sigMsg = formatPrivateRoomSignatureMessage("privroom_123", alicePubHex, 1700000000);
  assert.equal(sigMsg, `privroom_123:${alicePubHex}:1700000000`);

  // 3. Alice generates symmetric 256-bit room key
  const roomKey = generateRoomKey();
  assert.equal(roomKey.length, 32);

  // 4. Alice encrypts the room key for Bob and Charlie
  const encryptedKeyForBob = await encryptRoomKeyForPeer(alicePriv, bobPubHex, roomKey);
  const encryptedKeyForCharlie = await encryptRoomKeyForPeer(alicePriv, charliePubHex, roomKey);

  // 5. Bob and Charlie successfully decrypt the room key
  const bobRecoveredKey = await decryptRoomKeyFromPeer(bobPriv, alicePubHex, encryptedKeyForBob);
  assert.ok(bobRecoveredKey !== null);
  assert.deepEqual(bobRecoveredKey, roomKey);

  const charlieRecoveredKey = await decryptRoomKeyFromPeer(charliePriv, alicePubHex, encryptedKeyForCharlie);
  assert.ok(charlieRecoveredKey !== null);
  assert.deepEqual(charlieRecoveredKey, roomKey);

  // 6. Eve cannot decrypt Bob's or Charlie's room key
  const eveAttempt = await decryptRoomKeyFromPeer(evePriv, alicePubHex, encryptedKeyForBob);
  assert.equal(eveAttempt, null);

  // 7. Group messaging with symmetric AES-256-GCM
  const encryptedRoomName = await encryptWithSymmetricKey(roomKey, "Secret Developers Council");
  assert.ok(encryptedRoomName.startsWith("sym:"));

  // Both Bob and Charlie can decrypt the room name
  const bobDecryptedName = await decryptWithSymmetricKey(bobRecoveredKey!, encryptedRoomName);
  assert.equal(bobDecryptedName, "Secret Developers Council");

  const charlieDecryptedName = await decryptWithSymmetricKey(charlieRecoveredKey!, encryptedRoomName);
  assert.equal(charlieDecryptedName, "Secret Developers Council");

  // Charlie broadcasts an encrypted message to the group
  const secretGroupMsg = "Welcome to the private decentralized council room! 🛡️⚡";
  const encryptedGroupMsg = await encryptWithSymmetricKey(charlieRecoveredKey!, secretGroupMsg);

  // Both Alice and Bob can decrypt Charlie's message
  const aliceDecryptedMsg = await decryptWithSymmetricKey(roomKey, encryptedGroupMsg);
  assert.equal(aliceDecryptedMsg, secretGroupMsg);

  const bobDecryptedMsg = await decryptWithSymmetricKey(bobRecoveredKey!, encryptedGroupMsg);
  assert.equal(bobDecryptedMsg, secretGroupMsg);

  // Eve (without the room key) cannot decrypt the group message
  const fakeKey = generateRoomKey();
  const eveDecryptedMsg = await decryptWithSymmetricKey(fakeKey, encryptedGroupMsg);
  assert.equal(eveDecryptedMsg, "[Encrypted room message - unable to decrypt]");
});

test("crypto: private room invite link key serialization and zero-knowledge fragment roundtrip", async () => {
  const roomKey = generateRoomKey();
  const keyHex = bytesToHex(roomKey);
  assert.equal(keyHex.length, 64);

  // Restore key from hex
  const restoredKey = hexToBytes(keyHex);
  assert.deepEqual(restoredKey, roomKey);

  // Test encryption with original, decryption with key recovered from invite fragment
  const secretText = "Top secret conversation via invite link! 🚀🔑";
  const encrypted = await encryptWithSymmetricKey(roomKey, secretText);
  const decrypted = await decryptWithSymmetricKey(restoredKey, encrypted);
  assert.equal(decrypted, secretText);
});


test("crypto: a message sent to an old app key still reads after Viso's shared key replaced it", async () => {
  const { encryptDirectMessage, decryptDirectMessage, addReadKeys, readEncPubs } = await import("../src/crypto.ts");
  const ed = await import("@noble/ed25519");
  const [peer, oldMine, newMine] = [ed.utils.randomPrivateKey(), ed.utils.randomPrivateKey(), ed.utils.randomPrivateKey()];
  const hex = ed.etc.bytesToHex;
  const peerPub = hex(await ed.getPublicKeyAsync(peer));
  const sealed = await encryptDirectMessage(peer, hex(await ed.getPublicKeyAsync(oldMine)), "hello");
  assert.equal(await decryptDirectMessage(newMine, peerPub, sealed), "[Encrypted message - unable to decrypt]");
  addReadKeys([hex(oldMine)]);
  assert.equal(await decryptDirectMessage(newMine, peerPub, sealed), "hello");
  assert.deepEqual(await readEncPubs(), [hex(await ed.getPublicKeyAsync(oldMine))]);
});

test("crypto: verifySignature binds cache key to message content", async () => {
  const sk = ed.utils.randomPrivateKey();
  const pk = bytesToHex(await ed.getPublicKeyAsync(sk));
  const msg1 = "hello message 1";
  const msg2 = "completely different message 2";
  const sig1 = bytesToHex(await ed.signAsync(new TextEncoder().encode(msg1), sk));

  assert.equal(await verifySignature(msg1, sig1, pk), true);
  // Reuse of (sig1, pk) for a different message MUST NOT hit cached true
  assert.equal(await verifySignature(msg2, sig1, pk), false);
});

// Shared vectors with contract/src/lib.rs `v3_vectors_match_the_ui`: change both or neither.
test("v3 feed messages: length-prefixed in UTF-8 bytes, same as the contract", async () => {
  const { lp, postMsg3, commentMsg3, powBits, FEED_POW_BITS } = await import("../src/crypto.ts");
  assert.equal(lp("t", ["a:b", "", "é"]), "t|3:a:b0:2:é");
  assert.equal(
    postMsg3({ id: "p1", author: "ab".repeat(32), category: "thought", caption: "hi: é", media_uri: "", timestamp: 7 }),
    "radica/post/v3|2:p164:" + "ab".repeat(32) + "7:thought6:hi: é0:0:0:0:5:false1:7",
  );
  const c = { id: "c1", post_id: "p1", author: "cd".repeat(32), text: "x", timestamp: 9, nonce: 15254 };
  assert.ok(powBits(commentMsg3("ab".repeat(32), c)) >= FEED_POW_BITS);
});

test("crypto: verifyAuthorSignature verifies direct Ed25519 and Viso delegated certs, rejects forged certs", async () => {
  const { verifyAuthorSignature } = await import("../src/crypto.ts");
  const { connectMessage } = await import("../src/whoiam.ts");
  const personaSk = ed.utils.randomPrivateKey();
  const personaPk = bytesToHex(await ed.getPublicKeyAsync(personaSk));
  const appSk = ed.utils.randomPrivateKey();
  const appPk = bytesToHex(await ed.getPublicKeyAsync(appSk));

  const msg = "radica/log/v2|test";
  const directSig = bytesToHex(await ed.signAsync(new TextEncoder().encode(msg), personaSk));
  assert.equal(await verifyAuthorSignature(msg, directSig, personaPk), true);
  assert.equal(await verifyAuthorSignature(msg + "!", directSig, personaPk), false);

  const base = "http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/";
  const challenge = `wd1.${appPk}.deadbeef`;
  const ts = Date.now();
  const certSig = bytesToHex(await ed.signAsync(connectMessage(await ed.getPublicKeyAsync(personaSk), base, challenge, ts), personaSk));
  const cert = { base, challenge, ts, sig: certSig };
  const delegatedSig = bytesToHex(await ed.signAsync(new TextEncoder().encode(msg), appSk));

  assert.equal(await verifyAuthorSignature(msg, delegatedSig, personaPk, cert), true);
  assert.equal(await verifyAuthorSignature(msg, directSig, personaPk, cert), false); // signed by persona instead of delegated appKey
  const wrongPersonaPk = bytesToHex(await ed.getPublicKeyAsync(ed.utils.randomPrivateKey()));
  assert.equal(await verifyAuthorSignature(msg, delegatedSig, wrongPersonaPk, cert), false);
});

test("crypto: signCommentHigher retries past 64 on owner edit and yields every 32 tries", async () => {
  const { signCommentHigher, COMMENT_SIG_TRIES_OWNER } = await import("../src/crypto.ts");
  const me = "aa".repeat(32);
  const old = { id: "c1", post_id: "p1", author: me, text: "frist", timestamp: 1000, sig: "fe".repeat(64), nonce: 5, v: 3 };
  let calls = 0;
  let yields = 0;
  let grinds = 0;
  const res = await signCommentHigher(
    me,
    old,
    "first",
    {
      sign: async () => (++calls === 100 ? "ff".repeat(64) : "00".repeat(64)),
    },
    "nonce",
    {
      grind: () => (++grinds),
      yieldFn: async () => { yields++; },
    },
  );
  assert.ok(res);
  assert.equal(calls, 100);
  assert.equal(res.text, "first");
  assert.equal(res.timestamp, 1000);
  assert.equal(res.nonce, 5 + 100);
  assert.equal(res.v, 3);
  assert.equal(grinds, 0);
  assert.equal(yields, 3); // tries 32, 64, 96

  // Exhausts COMMENT_SIG_TRIES_OWNER and returns null if no signature beats old.sig
  let exhausted = 0;
  const none = await signCommentHigher(me, old, "first", { sign: async () => (++exhausted, old.sig) }, "nonce", { yieldFn: async () => {} });
  assert.equal(none, null);
  assert.equal(exhausted, COMMENT_SIG_TRIES_OWNER);
});

test("crypto: signCommentHigher handles timestamp delete mode and non-owner PoW cap", async () => {
  const { signCommentHigher, COMMENT_SIG_TRIES_POW } = await import("../src/crypto.ts");
  const owner = "aa".repeat(32);
  const peer = "bb".repeat(32);
  const old = { id: "c1", post_id: "p1", author: peer, text: "bye", timestamp: 5000, sig: "fe".repeat(64), nonce: 2, v: 3 };

  // Delete mode ("timestamp"): advances ts by 1 ms starting at max(now, old.timestamp + 1), resets grind start to 0
  const grindStarts: number[] = [];
  let delCalls = 0;
  let delYields = 0;
  const del = await signCommentHigher(
    owner,
    old,
    "",
    { sign: async () => (++delCalls === 70 ? "ff".repeat(64) : "10".repeat(64)) },
    "timestamp",
    {
      now: 4000,
      grind: (_msgOf, from = 0) => (grindStarts.push(from), from + 10),
      yieldFn: async () => { delYields++; },
    },
  );
  assert.ok(del);
  assert.equal(del.text, "");
  assert.equal(del.timestamp, 5001 + 69);
  assert.equal(del.nonce, 10);
  assert.equal(delYields, 69);
  assert.ok(grindStarts.every((s) => s === 0));

  // Non-owner edit mode ("nonce"): resumes grinding from previous found nonce + 1 and stops at COMMENT_SIG_TRIES_POW
  const editStarts: number[] = [];
  const none = await signCommentHigher(
    owner,
    old,
    "edited",
    { sign: async () => "00".repeat(64) },
    "nonce",
    {
      grind: (_msgOf, from = 0) => (editStarts.push(from), from + 7),
      yieldFn: async () => {},
    },
  );
  assert.equal(none, null);
  assert.equal(editStarts.length, COMMENT_SIG_TRIES_POW);
  assert.equal(editStarts[0], 3);
  assert.equal(editStarts[1], 11); // (3 + 7) + 1
});
