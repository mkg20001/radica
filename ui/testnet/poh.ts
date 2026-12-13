// The testnet's proof-of-personhood attestations (TASK-093): `PohAttestationV1` CBOR as Viso's issuers make them, signed by
// a per-testnet RSA key instead of a real issuer. `viso.ts` `verifyVisoPoh` checks them like real ones when the testnet
// build trusts that key (`POH_ISSUERS`). The issuer signs `msg_randomizer || pohMsg(keyId, pk)` with RSA-PSS SHA-384,
// salt 48: the same check as RFC 9474's blind signature, without the blinding (no one here needs to stay unlinkable).
import { constants, createPrivateKey, sign } from "node:crypto";
import { cborEncode } from "../src/cbor.ts";
import { pohMsg } from "../src/viso.ts";

/** The testnet issuer's key id: Google's provider and tier (badges show as for real ones), its own epoch. */
export const TESTNET_POH_KEY_ID = "google:verified:testnet";

const cat = (a: Uint8Array, b: Uint8Array) => {
  const o = new Uint8Array(a.length + b.length);
  o.set(a);
  o.set(b, a.length);
  return o;
};

/** CBOR `{ version: 1, key_id, msg_randomizer, sig }` for persona `pkHex`; `signFn` signs the message bytes. */
export function pohAttestation(keyId: string, pkHex: string, randomizer32: Uint8Array, signFn: (msg: Uint8Array) => Uint8Array): Uint8Array {
  if (randomizer32.length !== 32) throw new Error("msg_randomizer must be 32 bytes");
  const sig = signFn(cat(randomizer32, pohMsg(keyId, pkHex)));
  return cborEncode({ version: 1, key_id: keyId, msg_randomizer: randomizer32, sig });
}

/** RSA-PSS SHA-384 / salt 48 signer for a PKCS#8 PEM private key (node:crypto). */
export function nodeRsaPssSigner(pkcs8Pem: string): (msg: Uint8Array) => Uint8Array {
  const key = createPrivateKey(pkcs8Pem);
  return (msg) => new Uint8Array(sign("sha384", msg, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 }));
}
