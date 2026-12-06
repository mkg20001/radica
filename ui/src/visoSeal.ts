/** Viso's `key=v1`/`key=v2` sign-in hands the derived app key back sealed, never in the clear (a URL ends up in browser history):
 *  - Hybrid v2 (default when `kek` is sent): `v2.<viso_epk_b64u>.<kem_ct_b64u>.<ct_b64u>`, mixing X25519 + FIPS 203 ML-KEM-768
 *    via HKDF-SHA256(salt = viso_epk || our_epk || sha256(kem_ct), info = "viso connect v2 app secret"), AAD = `${challenge}|${sha256_hex(kek)}`.
 *  - Legacy v1 fallback (older Viso instances): `<viso_epk_hex>.<ciphertext_hex>`, X25519 only.
 *  `priv` packs `v2.<x25519_priv_hex_64>.<mlkem_seed64_b64u>` (154 chars) so delegate KV storage stays tiny while
 *  regenerating the ML-KEM-768 keypair deterministically; legacy 64-hex `priv` is still accepted for v1 replies. */
import { x25519 } from "@noble/curves/ed25519.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const INFO_V1 = new TextEncoder().encode("viso connect v1 app secret");
const INFO_V2 = new TextEncoder().encode("viso connect v2 app secret");
const enc = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const toB64u = (u8: Uint8Array) => {
  let bin = "";
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64u = (s: string) => {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(norm + "=".repeat((4 - (norm.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

function parsePriv(privSpec: string): { xPriv: Uint8Array; kemSeed: Uint8Array | null } {
  if (privSpec.startsWith("v2.")) {
    const [, xHex, seedB64u] = privSpec.split(".");
    if (!/^[0-9a-f]{64}$/i.test(xHex ?? "") || !seedB64u) throw new Error("malformed key from Viso");
    const kemSeed = fromB64u(seedB64u);
    if (kemSeed.length !== 64) throw new Error("malformed key from Viso");
    return { xPriv: unhex(xHex), kemSeed };
  }
  if (!/^[0-9a-f]{64}$/i.test(privSpec)) throw new Error("malformed key from Viso");
  return { xPriv: unhex(privSpec), kemSeed: null };
}

/** A fresh one-time hybrid keypair: send `pub` as `epk` and `kek` as `kek`, keep `priv` until the reply arrives. */
export function newEpk(): { priv: string; pub: string; kek: string } {
  const xPriv = x25519.utils.randomSecretKey();
  const kemSeed = crypto.getRandomValues(new Uint8Array(64));
  const { publicKey } = ml_kem768.keygen(kemSeed);
  return {
    priv: `v2.${hex(xPriv)}.${toB64u(kemSeed)}`,
    pub: hex(x25519.getPublicKey(xPriv)),
    kek: toB64u(publicKey),
  };
}

/** Decrypt Viso's `esk` reply (`v2.` hybrid PQ or legacy `v1`) with the private half of the key we sent. */
export async function openEsk(esk: string, privSpec: string, challenge: string): Promise<string> {
  const { xPriv, kemSeed } = parsePriv(privSpec);
  const ourXPub = x25519.getPublicKey(xPriv);
  if (esk.startsWith("v2.")) {
    const parts = esk.split(".");
    if (parts.length !== 4 || !kemSeed) throw new Error("malformed key from Viso");
    let vEpk: Uint8Array, kemCt: Uint8Array, ct: Uint8Array;
    try {
      vEpk = fromB64u(parts[1]);
      kemCt = fromB64u(parts[2]);
      ct = fromB64u(parts[3]);
    } catch {
      throw new Error("malformed key from Viso");
    }
    if (vEpk.length !== 32 || kemCt.length !== 1088 || ct.length !== 48) {
      throw new Error("malformed key from Viso");
    }
    if (!challenge.endsWith(`.${hex(ourXPub)}`)) throw new Error("Viso answered a different request");
    const { publicKey: kemEk, secretKey: kemDk } = ml_kem768.keygen(kemSeed);
    const ssX = x25519.getSharedSecret(xPriv, vEpk);
    const ssPq = ml_kem768.decapsulate(kemCt, kemDk);
    const kemCtHash = new Uint8Array(await crypto.subtle.digest("SHA-256", kemCt as BufferSource));
    const kekHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", kemEk as BufferSource)));
    const ikm = await crypto.subtle.importKey("raw", new Uint8Array([...ssX, ...ssPq]), "HKDF", false, ["deriveKey"]);
    const salt = new Uint8Array([...vEpk, ...ourXPub, ...kemCtHash]);
    const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: INFO_V2 }, ikm, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const aad = enc.encode(`${challenge}|${kekHash}`);
    return hex(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12), additionalData: aad }, key, ct as BufferSource)));
  }
  const [vEpk, ct] = esk.split(".");
  if (!/^[0-9a-f]{64}$/i.test(vEpk ?? "") || !/^[0-9a-f]{96}$/i.test(ct ?? "")) {
    throw new Error("malformed key from Viso");
  }
  if (!challenge.endsWith(`.${hex(ourXPub)}`)) throw new Error("Viso answered a different request");
  const shared = x25519.getSharedSecret(xPriv, unhex(vEpk));
  const salt = new Uint8Array([...unhex(vEpk), ...ourXPub]);
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: INFO_V1 }, ikm, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return hex(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12), additionalData: enc.encode(challenge) }, key, unhex(ct))));
}
