// The mock Viso's half of the sealed app-key handoff (TASK-093): the inverse of `src/visoSeal.ts` `openEsk`, so Radica opens
// what the mock hands back exactly as it opens real Viso's answer. v2 (X25519 + ML-KEM-768, when Radica sent `kek`) or
// v1 (X25519 only). Same HKDF salts and infos, same AAD, zero IV (each seal uses a fresh ephemeral key).
import { x25519 } from "@noble/curves/ed25519.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const INFO_V1 = new TextEncoder().encode("viso connect v1 app secret");
const INFO_V2 = new TextEncoder().encode("viso connect v2 app secret");
const enc = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
export const toB64u = (u8: Uint8Array): string => {
  let bin = "";
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const fromB64u = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(norm + "=".repeat((4 - (norm.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));

async function aesKey(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
}

/** Seal the 32-byte app key `appKeyHex` to Radica's one-time `epkHex` (and ML-KEM key `kekB64u` for v2), bound to the
 *  `challenge` the answer carries (`wd1.<app pub>.<epk>`). Returns the `#esk=` value. */
export async function sealEsk(appKeyHex: string, epkHex: string, kekB64u: string | undefined, challenge: string): Promise<string> {
  if (!/^[0-9a-f]{64}$/i.test(appKeyHex)) throw new Error("app key must be 32 bytes of hex");
  if (!/^[0-9a-f]{64}$/i.test(epkHex)) throw new Error("epk must be 32 bytes of hex");
  const appKey = unhex(appKeyHex);
  const ourEpk = unhex(epkHex);
  const vPriv = x25519.utils.randomSecretKey();
  const vEpk = x25519.getPublicKey(vPriv);
  const ssX = x25519.getSharedSecret(vPriv, ourEpk);
  const iv = new Uint8Array(12);
  if (kekB64u) {
    const kek = fromB64u(kekB64u);
    const { cipherText: kemCt, sharedSecret: ssPq } = ml_kem768.encapsulate(kek);
    const salt = new Uint8Array([...vEpk, ...ourEpk, ...(await sha256(kemCt))]);
    const key = await aesKey(new Uint8Array([...ssX, ...ssPq]), salt, INFO_V2);
    const aad = enc.encode(`${challenge}|${hex(await sha256(kek))}`);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, appKey as BufferSource));
    return `v2.${toB64u(vEpk)}.${toB64u(kemCt)}.${toB64u(ct)}`;
  }
  const key = await aesKey(ssX, new Uint8Array([...vEpk, ...ourEpk]), INFO_V1);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(challenge) }, key, appKey as BufferSource));
  return `${hex(vEpk)}.${hex(ct)}`;
}
