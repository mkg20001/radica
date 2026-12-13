// Run with: npm test
// TASK-093 test-3: the testnet's PoH attestations (ui/testnet/poh.ts) verify with Radica's own verifier
// (viso.ts verifyVisoPoh) for the attested persona and the testnet issuer only.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { nodeRsaPssSigner, pohAttestation, TESTNET_POH_KEY_ID } from "../testnet/poh.ts";
import { personaPubkey, personaSeed } from "../testnet/personas.ts";
import { POH_ISSUERS, verifyVisoPoh, type PohIssuer } from "../src/viso.ts";
import { cborDecode } from "../src/cbor.ts";
import { newPohIssuer, TESTNET_POH_KEY_ID as LIB_KEY_ID } from "../scripts/testnet-lib.mjs";

const rsa = () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const issuer: PohIssuer = {
    keyId: TESTNET_POH_KEY_ID,
    provider: "google",
    tier: "verified",
    epoch: "testnet",
    spkiDerHex: publicKey.export({ type: "spki", format: "der" }).toString("hex"),
  };
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }) as string, issuer };
};

const A = rsa();
const B = rsa();
const alice = personaPubkey(personaSeed("alice"));
const bob = personaPubkey(personaSeed("bob"));

test("pohAttestation: CBOR PohAttestationV1 shape", () => {
  const r = new Uint8Array(randomBytes(32));
  const att = pohAttestation(TESTNET_POH_KEY_ID, alice, r, nodeRsaPssSigner(A.pem));
  const m = cborDecode(att) as Map<string, unknown>;
  assert.equal(m.get("version"), 1);
  assert.equal(m.get("key_id"), "google:verified:testnet");
  assert.deepEqual(new Uint8Array(m.get("msg_randomizer") as Uint8Array), r);
  assert.equal((m.get("sig") as Uint8Array).length, 256); // RSA-2048
  assert.equal(TESTNET_POH_KEY_ID, LIB_KEY_ID); // runner and seed agree on the key id
});

test("pohAttestation: verifies with verifyVisoPoh for the persona and the testnet issuer", async () => {
  const att = pohAttestation(TESTNET_POH_KEY_ID, alice, new Uint8Array(randomBytes(32)), nodeRsaPssSigner(A.pem));
  assert.deepEqual(await verifyVisoPoh(att, alice, [A.issuer]), { provider: "google", tier: "verified", epoch: "testnet", keyId: TESTNET_POH_KEY_ID });
});

test("pohAttestation: refused for another persona, another issuer key, or without the issuer", async () => {
  const att = pohAttestation(TESTNET_POH_KEY_ID, alice, new Uint8Array(randomBytes(32)), nodeRsaPssSigner(A.pem));
  assert.equal(await verifyVisoPoh(att, bob, [A.issuer]), null, "another pk");
  assert.equal(await verifyVisoPoh(att, alice, [B.issuer]), null, "another issuer key under the same key id");
  assert.equal(await verifyVisoPoh(att, alice, []), null, "issuer not trusted");
  // the default issuers (a normal build / node --test) do not trust the testnet issuer
  assert.equal(await verifyVisoPoh(att, alice), null, "default POH_ISSUERS");
  assert.ok(!POH_ISSUERS.some((i) => i.keyId === TESTNET_POH_KEY_ID));
});

test("pohAttestation: a tampered randomizer or signature does not verify", async () => {
  const r = new Uint8Array(randomBytes(32));
  const att = pohAttestation(TESTNET_POH_KEY_ID, alice, r, nodeRsaPssSigner(A.pem));
  const r2 = r.slice();
  r2[0] ^= 1;
  const sig = (cborDecode(att) as Map<string, unknown>).get("sig") as Uint8Array;
  const swapped = pohAttestation(TESTNET_POH_KEY_ID, alice, r2, () => sig); // old sig over a new randomizer
  assert.equal(await verifyVisoPoh(swapped, alice, [A.issuer]), null);
  const badSig = sig.slice();
  badSig[10] ^= 0xff;
  assert.equal(await verifyVisoPoh(pohAttestation(TESTNET_POH_KEY_ID, alice, r, () => badSig), alice, [A.issuer]), null);
});

test("pohAttestation: a key id the issuer list does not know does not verify", async () => {
  const att = pohAttestation("google:verified:other", alice, new Uint8Array(randomBytes(32)), nodeRsaPssSigner(A.pem));
  assert.equal(await verifyVisoPoh(att, alice, [A.issuer]), null);
});

test("pohAttestation: randomizer must be 32 bytes; pk must be 32 bytes of hex", () => {
  const signer = nodeRsaPssSigner(A.pem);
  assert.throws(() => pohAttestation(TESTNET_POH_KEY_ID, alice, new Uint8Array(31), signer), /msg_randomizer must be 32 bytes/);
  assert.throws(() => pohAttestation(TESTNET_POH_KEY_ID, alice, new Uint8Array(33), signer), /msg_randomizer must be 32 bytes/);
  assert.throws(() => pohAttestation(TESTNET_POH_KEY_ID, "abcd", new Uint8Array(32), signer), /32-byte/);
});

test("newPohIssuer (runner): its key pair round-trips through pohAttestation and verifyVisoPoh", async () => {
  const { pkcs8Pem, issuer } = newPohIssuer();
  assert.deepEqual({ ...issuer, spkiDerHex: "" }, { keyId: TESTNET_POH_KEY_ID, provider: "google", tier: "verified", epoch: "testnet", spkiDerHex: "" });
  assert.match(issuer.spkiDerHex, /^(?:[0-9a-f]{2})+$/);
  const att = pohAttestation(issuer.keyId, bob, new Uint8Array(randomBytes(32)), nodeRsaPssSigner(pkcs8Pem));
  assert.ok(await verifyVisoPoh(att, bob, [issuer]));
});
