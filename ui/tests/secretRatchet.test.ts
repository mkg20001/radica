import { test } from "node:test";
import assert from "node:assert/strict";
import { ed25519 as curveEd25519 } from "@noble/curves/ed25519.js";
import * as ed from "@noble/ed25519";
import { drDecrypt, drEncrypt, drLevel, drSessions, peekDrHeaderBase, PREFIX_V2, retireDrSessions, type DrStore } from "../src/secretRatchet.ts";

function memStore(): DrStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

function party() {
  const sk = crypto.getRandomValues(new Uint8Array(32));
  const pk = ed.etc.bytesToHex(curveEd25519.getPublicKey(sk));
  return { sk, pk, store: memStore() };
}

type P = ReturnType<typeof party>;
const send = (from: P, to: P, text: string) => drEncrypt(from.store, from.sk, from.pk, to.pk, to.pk, { text });
const open = async (to: P, from: P, c: string) => ((await drDecrypt(to.store, to.sk, to.pk, from.pk, from.pk, c)) as { text: string }).text;

test("secretRatchet: messages both ways, the ratchet key changes on each turn", async () => {
  const [a, b] = [party(), party()];
  const a1 = await send(a, b, "hi");
  assert.ok(a1.startsWith(PREFIX_V2));
  assert.equal(await open(b, a, a1), "hi");
  const b1 = await send(b, a, "hey");
  assert.equal(await open(a, b, b1), "hey");
  const a2 = await send(a, b, "how are you");
  assert.equal(await open(b, a, a2), "how are you");
  const head = (c: string) => JSON.parse(atob(c.slice(PREFIX_V2.length).split(":")[0].replace(/-/g, "+").replace(/_/g, "/")));
  assert.notEqual(head(a1).d, head(a2).d, "a new turn sends from a new ratchet key");
  assert.equal(drSessions(a.store, a.pk, b.pk).length, 1);
});

test("secretRatchet: out-of-order messages open, a message opens once", async () => {
  const [a, b] = [party(), party()];
  const m = [await send(a, b, "0"), await send(a, b, "1"), await send(a, b, "2")];
  assert.equal(await open(b, a, m[2]), "2");
  assert.equal(await open(b, a, m[0]), "0");
  assert.equal(await open(b, a, m[1]), "1");
  await assert.rejects(open(b, a, m[1]), "replaying an opened message fails: its key is gone");
});

test("secretRatchet: the identity key alone no longer opens messages after a turn (forward secrecy)", async () => {
  const [a, b] = [party(), party()];
  assert.equal(await open(b, a, await send(a, b, "first")), "first");
  assert.equal(await open(a, b, await send(b, a, "reply")), "reply");
  const later = await send(a, b, "after a turn");
  // someone with Bob's identity key but not his ratchet state
  const thief = { ...b, store: memStore() };
  await assert.rejects(open(thief, a, later));
  // Bob's own state still opens it
  assert.equal(await open(b, a, later), "after a turn");
});

test("secretRatchet: two people who write first at the same time both read each other, then talk", async () => {
  const [a, b] = [party(), party()];
  const fromA = await send(a, b, "A first");
  const fromB = await send(b, a, "B first");
  assert.equal(await open(b, a, fromA), "A first");
  assert.equal(await open(a, b, fromB), "B first");
  for (let i = 0; i < 3; i++) {
    assert.equal(await open(b, a, await send(a, b, `a${i}`)), `a${i}`);
    assert.equal(await open(a, b, await send(b, a, `b${i}`)), `b${i}`);
  }
});

test("secretRatchet: a changed header or another reader fails, and leaves the session as it was", async () => {
  const [a, b, c] = [party(), party(), party()];
  const msg = await send(a, b, "secret");
  const [headerB64, iv, body] = msg.slice(PREFIX_V2.length).split(":");
  const h = JSON.parse(atob(headerB64.replace(/-/g, "+").replace(/_/g, "/")));
  const forged = `${PREFIX_V2}${btoa(JSON.stringify({ ...h, n: 1 })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}:${iv}:${body}`;
  await assert.rejects(open(b, a, forged));
  assert.equal(drSessions(b.store, b.pk, a.pk).length, 0, "a failed message stores nothing");
  await assert.rejects(open(c, a, msg));
  assert.equal(await open(b, a, msg), "secret");
});

test("secretRatchet: hybrid PQ — ML-KEM keys travel until used, then every new chain carries an ML-KEM ciphertext", async () => {
  const [a, b] = [party(), party()];
  const head = (c: string) => JSON.parse(atob(c.slice(PREFIX_V2.length).split(":")[0].replace(/-/g, "+").replace(/_/g, "/")));

  const a1 = await send(a, b, "a1");
  assert.ok(head(a1).e, "the starter sends its ML-KEM key");
  assert.equal(head(a1).k, undefined, "the first chain is X25519 only: the starter has no ML-KEM key of the peer yet");
  assert.equal(await open(b, a, a1), "a1");

  const b1 = await send(b, a, "b1");
  assert.ok(head(b1).k, "the reply's chain mixes ML-KEM, encapsulated to the starter's key");
  assert.ok(head(b1).e, "and carries the replier's key, not yet used");
  assert.equal(await open(a, b, b1), "b1");

  const a2 = await send(a, b, "a2");
  assert.ok(head(a2).k);
  assert.equal(head(a2).e, undefined, "the peer used my key: it is not sent again");
  assert.equal(await open(b, a, a2), "a2");

  // turns and reordering across mixed chains: both sides must mix alike or AES-GCM would fail
  const b2 = await send(b, a, "b2");
  const b3 = await send(b, a, "b3");
  assert.equal(head(b2).e, undefined);
  assert.equal(await open(a, b, b3), "b3");
  assert.equal(await open(a, b, b2), "b2");
  for (let i = 0; i < 3; i++) {
    assert.equal(await open(b, a, await send(a, b, `x${i}`)), `x${i}`);
    assert.equal(await open(a, b, await send(b, a, `y${i}`)), `y${i}`);
  }
});

test("secretRatchet: a malformed ML-KEM field is refused before anything is touched", async () => {
  const [a, b] = [party(), party()];
  const msg = await send(a, b, "x");
  const [headerB64, iv, body] = msg.slice(PREFIX_V2.length).split(":");
  const h = JSON.parse(atob(headerB64.replace(/-/g, "+").replace(/_/g, "/")));
  const bad = `${PREFIX_V2}${btoa(JSON.stringify({ ...h, e: "00" })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}:${iv}:${body}`;
  await assert.rejects(open(b, a, bad));
  assert.equal(drSessions(b.store, b.pk, a.pk).length, 0);
});

test("secretRatchet: drLevel — none, then Double Ratchet, then post-quantum from the first reply", async () => {
  const [a, b] = [party(), party()];
  assert.equal(drLevel(a.store, a.pk, b.pk), null);
  const a1 = await send(a, b, "a1");
  assert.equal(drLevel(a.store, a.pk, b.pk), "dr");
  await open(b, a, a1);
  assert.equal(drLevel(b.store, b.pk, a.pk), "pq", "the replier mixes ML-KEM into its first chain");
  await open(a, b, await send(b, a, "b1"));
  assert.equal(drLevel(a.store, a.pk, b.pk), "pq");
});

test("secretRatchet: peekDrHeaderBase returns h.b for valid v2 packets and null for invalid or v1 strings", async () => {
  const [a, b] = [party(), party()];
  const msg = await send(a, b, "hello");
  const head = JSON.parse(atob(msg.slice(PREFIX_V2.length).split(":")[0].replace(/-/g, "+").replace(/_/g, "/")));
  assert.equal(peekDrHeaderBase(msg), head.b);

  assert.equal(peekDrHeaderBase(""), null);
  assert.equal(peekDrHeaderBase("hello"), null);
  assert.equal(peekDrHeaderBase("secret:v1:deadbeef:iv:body"), null);
  assert.equal(peekDrHeaderBase(PREFIX_V2), null);
  assert.equal(peekDrHeaderBase(`${PREFIX_V2}!!!invalid-base64!!!:aa:bb`), null);
  const badBase = btoa(JSON.stringify({ b: "short" })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(peekDrHeaderBase(`${PREFIX_V2}${badBase}:aa:bb`), null);
  const missingBase = btoa(JSON.stringify({ d: "a".repeat(64) })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(peekDrHeaderBase(`${PREFIX_V2}${missingBase}:aa:bb`), null);
});

test("secretRatchet: retireDrSessions drops drLevel, heals peers to pq on next send, and still opens late in-flight packets", async () => {
  const [a, b] = [party(), party()];
  assert.equal(retireDrSessions(b.store, b.pk, a.pk), false, "no sessions yet");
  assert.equal(retireDrSessions(b.store, "", a.pk), false);

  const a1 = await send(a, b, "a1");
  assert.equal(await open(b, a, a1), "a1");
  const b1 = await send(b, a, "b1");
  assert.equal(await open(a, b, b1), "b1");
  assert.equal(drLevel(a.store, a.pk, b.pk), "pq");
  assert.equal(drLevel(b.store, b.pk, a.pk), "pq");

  // Alice sends two messages; the second is delayed in flight while Bob retires his session
  const a2 = await send(a, b, "a2");
  const inFlight = await send(a, b, "late in-flight");
  assert.equal(await open(b, a, a2), "a2");

  assert.equal(retireDrSessions(b.store, b.pk, a.pk), true);
  assert.equal(retireDrSessions(b.store, b.pk, a.pk), false, "already retired");
  assert.equal(drLevel(b.store, b.pk, a.pk), null);
  assert.ok(drSessions(b.store, b.pk, a.pk).every((s) => s.retired === true));

  // Bob's next send creates a fresh h.d === h.b session and heals both sides back to "pq"
  const bFresh = await send(b, a, "fresh start");
  const head = (c: string) => JSON.parse(atob(c.slice(PREFIX_V2.length).split(":")[0].replace(/-/g, "+").replace(/_/g, "/")));
  assert.equal(head(bFresh).d, head(bFresh).b, "new send starts a fresh session");
  assert.notEqual(head(bFresh).b, head(a1).b);
  assert.equal(drLevel(b.store, b.pk, a.pk), "dr");

  assert.equal(await open(a, b, bFresh), "fresh start");
  assert.equal(drLevel(a.store, a.pk, b.pk), "pq");

  const aFresh = await send(a, b, "healed reply");
  assert.equal(head(aFresh).b, head(bFresh).b, "peer replies on the fresh session");
  assert.equal(await open(b, a, aFresh), "healed reply");
  assert.equal(drLevel(b.store, b.pk, a.pk), "pq");

  // Late in-flight packet sealed to the retired session still decrypts and keeps retired: true
  assert.equal(await open(b, a, inFlight), "late in-flight");
  const sessionsAfterLate = drSessions(b.store, b.pk, a.pk);
  const oldSession = sessionsAfterLate.find((s) => s.base === head(a1).b);
  assert.equal(oldSession?.retired, true, "retired flag preserved on late decrypt");
  assert.equal(sessionsAfterLate[0].base, head(bFresh).b, "active fresh session remains ahead of retired session");
  assert.equal(sessionsAfterLate[0].retired, undefined);
  assert.equal(drLevel(b.store, b.pk, a.pk), "pq");

  // Ongoing conversation stays healthy in both directions
  assert.equal(await open(a, b, await send(b, a, "b-next")), "b-next");
  assert.equal(await open(b, a, await send(a, b, "a-next")), "a-next");
});

test("secretRatchet: saveSession keeps active sessions ahead of retired ones up to MAX_SESSIONS", async () => {
  const [a, b] = [party(), party()];
  const realNow = Date.now;
  let clock = 10_000;
  Date.now = () => ++clock;
  try {
    let lateOnRetired = "";
    let lateRetiredBase = "";
    for (let i = 0; i < 8; i++) {
      const freshAStore = memStore();
      const m1 = await drEncrypt(freshAStore, a.sk, a.pk, b.pk, b.pk, { text: `r${i}` });
      const m2 = await drEncrypt(freshAStore, a.sk, a.pk, b.pk, b.pk, { text: `late${i}` });
      assert.equal(await open(b, a, m1), `r${i}`);
      if (i === 7) {
        lateOnRetired = m2;
        lateRetiredBase = peekDrHeaderBase(m2)!;
      }
      assert.equal(retireDrSessions(b.store, b.pk, a.pk), true);
    }
    assert.equal(drSessions(b.store, b.pk, a.pk).length, 8);
    assert.equal(drLevel(b.store, b.pk, a.pk), null);

    // Creating a new active session evicts the oldest retired one and stays at index 0
    const activeMsg = await send(b, a, "active");
    const activeBase = peekDrHeaderBase(activeMsg)!;
    const afterActive = drSessions(b.store, b.pk, a.pk);
    assert.equal(afterActive.length, 8);
    assert.equal(afterActive[0].base, activeBase);
    assert.ok(!afterActive[0].retired);
    assert.ok(afterActive.slice(1).every((s) => s.retired === true));

    // Decrypting a late packet on a retired session gives it a newer `used` timestamp, yet active stays at index 0
    assert.equal(await open(b, a, lateOnRetired), "late7");
    const afterLate = drSessions(b.store, b.pk, a.pk);
    assert.equal(afterLate.length, 8);
    assert.equal(afterLate[0].base, activeBase, "active session stays ahead of retired ones even with older used time");
    assert.equal(afterLate.find((s) => s.base === lateRetiredBase)?.retired, true);
  } finally {
    Date.now = realNow;
  }
});
