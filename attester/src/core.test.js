import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import { blake3 } from "@noble/hashes/blake3.js";
import { encodeProofToken } from "../../donate-app/src/lib.js";
import { LOG_POW_BITS, connectMessage, leadingZeroBits } from "../../shared/protocol.js";
import { foldHandles, planHandleAttestations } from "../../shared/handles.js";
import {
  HANDLES_LOG,
  judgeClaim,
  issueReceipt,
  signEntry,
  signStateEntry,
  stateSlotId,
  verifyLogEntry,
  logEntryMessage,
  logEntryMessage2,
  SCOPE_FIELD,
  bytesToHex,
  hexToBytes,
} from "./core.js";

const CFG = { chainId: 84532, contract: "0xAbC", groups: { sprout: 7n, root: 8n, oak: 9n } };
const donor = "ab".repeat(32);
const proof = (over = {}) => ({ merkleTreeDepth: 1, merkleTreeRoot: "1", nullifier: "77", message: BigInt("0x" + donor).toString(), scope: SCOPE_FIELD, points: Array(8).fill("0"), ...over });
const entry = (token, author = donor) => ({ author, id: "x", ts: 1, sig: "", body: JSON.stringify({ type: "claim", token }) });
const tok = (o = {}) => encodeProofToken({ chainId: 84532, contract: "0xabc", tier: "root", groupId: 8n, proof: proof(), ...o });
const deps = (ok = true, seen = new Map()) => ({ ...CFG, seen, verifyOnChain: async () => ok });
const enc = new TextEncoder();

test("accepts a valid claim for the proof's own key", async () => {
  assert.deepEqual(await judgeClaim(entry(tok()), deps()), { ok: true, donor, tier: "root", nullifier: "77" });
});

test("rejects claims the attester must not sign", async () => {
  const cases = [
    [entry(tok(), "cd".repeat(32)), deps(), /another Radica key/],
    [entry(tok({ groupId: 9n })), deps(), /group does not match/],
    [entry(tok({ chainId: 8453 })), deps(), /other chain/],
    [entry(tok({ proof: proof({ scope: "5" }) })), deps(), /wrong scope/],
    [entry(tok()), deps(false), /rejected on-chain/],
    [entry(tok()), deps(true, new Map([["77", "ee".repeat(32)]])), /another key/],
    [entry(tok({ proof: proof({ nullifier: "077" }) })), deps(), /bad proof nullifier/],
    [entry(tok({ proof: proof({ nullifier: "0x4d" }) })), deps(), /bad proof nullifier/],
    [entry(tok({ proof: proof({ nullifier: " 77 " }) })), deps(), /bad proof nullifier/],
    [entry(tok({ proof: proof({ points: Array(7).fill("0") }) })), deps(), /bad proof format/],
    [entry("garbage"), deps(), /bad token/],
  ];
  for (const [e, d, re] of cases) assert.match((await judgeClaim(e, d)).reason, re);
});

test("same donation can be attested again for the same key", async () => {
  assert.equal((await judgeClaim(entry(tok()), deps(true, new Map([["77", donor]])))).ok, true);
});

test("scope matches Semaphore's bytes32 string encoding", async () => {
  const { encodeBytes32String } = await import("../../donate-app/node_modules/ethers/lib.esm/index.js");
  assert.equal(SCOPE_FIELD, BigInt(encodeBytes32String("radica-supporter-v1")).toString());
});

test("receipts verify in Radica, log entries verify with the log contract's message", async () => {
  const { verifyReceipt } = await import("../../ui/src/supporter.ts");
  const sk = ed.utils.randomPrivateKey();
  const pk = bytesToHex(await ed.getPublicKeyAsync(sk));
  const r = await verifyReceipt(await issueReceipt(sk, donor, "oak"), donor, [pk]);
  assert.equal(r.tier, "oak");

  const e = await signEntry(sk, "supporter-receipts", "/app/", { a: 1 }, 1000);
  const msg = enc.encode(logEntryMessage2("supporter-receipts", "/app/", e.author, e.id, e.ts, e.body, e.nonce));
  assert.equal(e.v, 2);
  assert.equal(await ed.verifyAsync(e.sig, msg, e.author), true);
});

test("log entry message matches Radica's formatLogEntryMessage", async () => {
  const { formatLogEntryMessage } = await import("../../ui/src/crypto.ts");
  const { RADICA_APP_PATH } = await import("../../ui/src/whoiam.ts");
  // outside a browser Radica's appPath() is the published app's path, the attester's default APP
  assert.equal(logEntryMessage("supporter-claims", RADICA_APP_PATH, "aa", "id1", 5, "{}"), formatLogEntryMessage("supporter-claims", "aa", "id1", 5, "{}"));
});

test("v2 log entry message matches Radica's logMsg2 and log-contract entry_msg2", async () => {
  const { logMsg2 } = await import("../../ui/src/crypto.ts");
  const { RADICA_APP_PATH } = await import("../../ui/src/whoiam.ts");
  assert.equal(logEntryMessage2("supporter-claims", RADICA_APP_PATH, "aa", "id1", 5, "{}", 7), logMsg2("supporter-claims", "aa", "id1", 5, "{}", 7));
  // log-contract v2_vector_matches_the_ui, with params "7a"
  const m = logEntryMessage2("x", "", "ab".repeat(32), "x:1", 5, "{}", 7);
  assert.match(m, /^radica\/log\/v2\|\d+:[0-9a-f]+64:(ab){32}3:x:11:564:[0-9a-f]{64}1:7$/);
});

test("stateSlotId matches ui/src/logfold.ts stateSlot byte-for-byte", async () => {
  const { stateSlot, stateSlotFor } = await import("../../ui/src/logfold.ts");
  const owner = "cd".repeat(32);
  assert.equal(stateSlotId("handle_attest", owner), stateSlot("handle_attest", owner));
  assert.equal(stateSlotId("handle_attest", owner), stateSlotFor({ type: "handle_attest", owner }));
  assert.equal(stateSlotId("handle_claim", ""), stateSlot("handle_claim", ""));
  assert.equal(stateSlotId("dm_ref", undefined), stateSlot("dm_ref", undefined));
});

test("signStateEntry and verifyLogEntry validate v2 PoW, legacy v1, Viso Cert, and reject invalid entries", async () => {
  const { RADICA_APP_PATH } = await import("../../ui/src/whoiam.ts");
  const sk = ed.utils.randomPrivateKey();
  const pk = bytesToHex(await ed.getPublicKeyAsync(sk));
  const owner = "ef".repeat(32);
  const slotId = stateSlotId("handle_attest", owner);
  const bodyObj = { type: "handle_attest", owner, handle: "alice", claim_ts: 1000, claim_sig: "s1", observed_at: 2000 };

  // 1) Valid v2 state entry with 12-bit BLAKE3 PoW on shared "handles" log
  const v2 = await signStateEntry(sk, HANDLES_LOG, RADICA_APP_PATH, slotId, bodyObj, 2500);
  assert.equal(v2.v, 2);
  assert.equal(v2.id, slotId);
  assert.equal(v2.author, pk);
  assert.ok(leadingZeroBits(blake3(enc.encode(logEntryMessage2(HANDLES_LOG, RADICA_APP_PATH, v2.author, v2.id, v2.ts, v2.body, v2.nonce)))) >= LOG_POW_BITS);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, v2), true);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, v2, `${pk}:${slotId}`), true);

  // Owner log skips PoW requirement (nonce = 0)
  const ownLog = `inbox/${pk}`;
  const ownEntry = await signStateEntry(sk, ownLog, RADICA_APP_PATH, "slot1", { type: "notif_clear", upto: 10 }, 3000);
  assert.equal(ownEntry.nonce, 0);
  assert.equal(await verifyLogEntry(ownLog, RADICA_APP_PATH, ownEntry, `${pk}:slot1`), true);

  // 2) Valid legacy v1 entry (v omitted)
  const v1Body = JSON.stringify({ type: "handle_claim", handle: "legacy_alice" });
  const v1Msg = logEntryMessage(HANDLES_LOG, RADICA_APP_PATH, pk, "legacy_1", 5000, v1Body);
  const v1Sig = bytesToHex(await ed.signAsync(enc.encode(v1Msg), sk));
  const v1 = { author: pk, id: "legacy_1", ts: 5000, body: v1Body, sig: v1Sig };
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, v1, `${pk}:legacy_1`), true);

  // 3) Valid Viso Cert entry (wd1.<appPk>.<nonce> + connectMessage, trailing-slash base tolerance)
  const personaSk = ed.utils.randomPrivateKey();
  const personaPk = bytesToHex(await ed.getPublicKeyAsync(personaSk));
  const appSk = ed.utils.randomPrivateKey();
  const appPk = bytesToHex(await ed.getPublicKeyAsync(appSk));
  const challenge = `wd1.${appPk}.00112233aabbccdd`;
  const baseNoSlash = `http://127.0.0.1:7509${RADICA_APP_PATH.replace(/\/+$/, "")}`;
  const certSig = bytesToHex(
    await ed.signAsync(connectMessage(hexToBytes(personaPk), `${baseNoSlash}/`, challenge, 9000), personaSk),
  );
  const cert = { base: baseNoSlash, challenge, ts: 9000, sig: certSig };
  const certBody = JSON.stringify({ type: "handle_claim", handle: "viso_user" });
  const certId = stateSlotId("handle_claim", "");
  let certNonce = 0;
  while (leadingZeroBits(blake3(enc.encode(logEntryMessage2(HANDLES_LOG, RADICA_APP_PATH, personaPk, certId, 10_000, certBody, certNonce)))) < LOG_POW_BITS) {
    certNonce++;
  }
  const certEntrySig = bytesToHex(
    await ed.signAsync(enc.encode(logEntryMessage2(HANDLES_LOG, RADICA_APP_PATH, personaPk, certId, 10_000, certBody, certNonce)), appSk),
  );
  const certEntry = { author: personaPk, id: certId, ts: 10_000, body: certBody, sig: certEntrySig, v: 2, nonce: certNonce, cert };
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, certEntry, `${personaPk}:${certId}`), true);

  // 4) Rejections: wrong app path, wrong cert app path, tampered body, bad sig, insufficient PoW, key mismatch, unknown v
  assert.equal(await verifyLogEntry(HANDLES_LOG, "/v1/contract/web/WrongApp/", v2), false);

  const wrongAppBase = "http://127.0.0.1:7509/v1/contract/web/WrongApp/";
  const wrongAppCertSig = bytesToHex(
    await ed.signAsync(connectMessage(hexToBytes(personaPk), wrongAppBase, challenge, 9000), personaSk),
  );
  assert.equal(
    await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...certEntry, cert: { ...cert, base: wrongAppBase, sig: wrongAppCertSig } }),
    false,
  );

  assert.equal(
    await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...v2, body: JSON.stringify({ ...bodyObj, handle: "mallory" }) }),
    false,
  );

  const badSig = (v2.sig.startsWith("00") ? "ff" : "00") + v2.sig.slice(2);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...v2, sig: badSig }), false);

  // Valid signature on a nonce that fails 12-bit PoW on shared log
  let lowNonce = 0;
  while (leadingZeroBits(blake3(enc.encode(logEntryMessage2(HANDLES_LOG, RADICA_APP_PATH, pk, slotId, 2500, v2.body, lowNonce)))) >= LOG_POW_BITS) {
    lowNonce++;
  }
  const lowPowSig = bytesToHex(
    await ed.signAsync(enc.encode(logEntryMessage2(HANDLES_LOG, RADICA_APP_PATH, pk, slotId, 2500, v2.body, lowNonce)), sk),
  );
  assert.equal(
    await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...v2, nonce: lowNonce, sig: lowPowSig }),
    false,
  );

  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, v2, `${pk}:wrong_id`), false);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, v2, `${owner}:${slotId}`), false);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...v2, v: 3 }), false);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...v2, v: 1 }), false);
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, { ...v2, author: v2.author.toUpperCase() }), false);
});

test("end-to-end signed planHandleAttestations -> signStateEntry -> verifyLogEntry -> foldHandles defeats ts=1 hijack", async () => {
  const { RADICA_APP_PATH } = await import("../../ui/src/whoiam.ts");
  const oracleSk = ed.utils.randomPrivateKey();
  const oraclePk = bytesToHex(await ed.getPublicKeyAsync(oracleSk));
  const honestSk = ed.utils.randomPrivateKey();
  const honestPk = bytesToHex(await ed.getPublicKeyAsync(honestSk));
  const attackerSk = ed.utils.randomPrivateKey();
  const attackerPk = bytesToHex(await ed.getPublicKeyAsync(attackerSk));

  const t0 = 1_700_000_000_000;
  const claimId = stateSlotId("handle_claim", "");
  const honestClaim = await signStateEntry(
    honestSk,
    HANDLES_LOG,
    RADICA_APP_PATH,
    claimId,
    { type: "handle_claim", handle: "alice" },
    t0,
  );

  const logEntries = { [`${honestPk}:${honestClaim.id}`]: honestClaim };
  const verified1 = [];
  for (const [k, e] of Object.entries(logEntries)) {
    if (await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, e, k)) verified1.push(e);
  }
  assert.equal(verified1.length, 1);

  const plan1 = planHandleAttestations({
    entries: verified1,
    attesterPk: oraclePk,
    issuers: [oraclePk],
    state: { bootstrapped: true, firstSeen: {} },
    now: t0 + 500,
  });
  assert.equal(plan1.toPublish.length, 1);

  const attestBody = plan1.toPublish[0];
  const attestEntry = await signStateEntry(
    oracleSk,
    HANDLES_LOG,
    RADICA_APP_PATH,
    stateSlotId("handle_attest", attestBody.owner),
    attestBody,
    t0 + 600,
  );
  logEntries[`${oraclePk}:${attestEntry.id}`] = attestEntry;

  // Attacker signs a valid PoW-backed ts = 1 back-dated claim (passes verifyLogEntry just like log-contract)
  const hijackClaim = await signStateEntry(
    attackerSk,
    HANDLES_LOG,
    RADICA_APP_PATH,
    claimId,
    { type: "handle_claim", handle: "alice" },
    1,
  );
  assert.equal(await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, hijackClaim, `${attackerPk}:${hijackClaim.id}`), true);
  logEntries[`${attackerPk}:${hijackClaim.id}`] = hijackClaim;

  const verified2 = [];
  for (const [k, e] of Object.entries(logEntries)) {
    if (await verifyLogEntry(HANDLES_LOG, RADICA_APP_PATH, e, k)) verified2.push(e);
  }
  assert.equal(verified2.length, 3);

  const plan2 = planHandleAttestations({
    entries: verified2,
    attesterPk: oraclePk,
    issuers: [oraclePk],
    state: plan1.nextState,
    now: t0 + 2000,
  });
  assert.deepEqual(plan2.toPublish, []);

  const folded = foldHandles(verified2, [oraclePk]);
  assert.equal(folded.byHandle.get("alice"), honestPk);
  assert.equal(folded.byPubkey.get(honestPk), "alice");
  assert.equal(folded.byPubkey.get(attackerPk), undefined);
  assert.equal(folded.attested.has("alice"), true);
});
