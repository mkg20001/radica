import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

export const NOSTR_IMPORT_SALT = "radica-nostr-import-v1";
export const NOSTR_IMPORT_INFO = "radica:identity:ed25519-seed:v1";
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_CHAR_MAP: Record<string, number> = Object.fromEntries(
  [...BECH32_ALPHABET].map((ch, idx) => [ch, idx]),
);
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const enc = new TextEncoder();

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= BECH32_GEN[i];
    }
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

/** Decode a BIP-173 Bech32 string (rejects Bech32m, mixed case, and invalid checksums). */
export function decodeBech32(str: string): { hrp: string; words: number[] } {
  if (!str || str.length < 8 || str.length > 90) {
    throw new Error("Invalid Bech32 key length.");
  }
  let hasLower = false;
  let hasUpper = false;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 33 || c > 126) throw new Error("Invalid character in Bech32 key.");
    if (c >= 97 && c <= 122) hasLower = true;
    if (c >= 65 && c <= 90) hasUpper = true;
  }
  if (hasLower && hasUpper) {
    throw new Error("Mixed-case Bech32 key is invalid.");
  }

  const lower = str.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || sep + 7 > lower.length) {
    throw new Error("Invalid Bech32 separator.");
  }

  const hrp = lower.slice(0, sep);
  const dataPart = lower.slice(sep + 1);
  const data: number[] = [];
  for (let i = 0; i < dataPart.length; i++) {
    const v = BECH32_CHAR_MAP[dataPart[i]];
    if (v === undefined) throw new Error("Invalid Bech32 character.");
    data.push(v);
  }

  if (polymod([...hrpExpand(hrp), ...data]) !== 1) {
    throw new Error("Invalid Bech32 checksum.");
  }
  return { hrp, words: data.slice(0, -6) };
}

function convert5To8(words: number[]): Uint8Array {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const v of words) {
    if (v < 0 || v >> 5) throw new Error("Invalid 5-bit Bech32 word.");
    acc = (acc << 5) | v;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  if (bits >= 5 || ((acc << (8 - bits)) & 0xff) !== 0) {
    throw new Error("Invalid Bech32 padding.");
  }
  return new Uint8Array(out);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** Decode a Nostr `nsec1…` private key and validate its secp256k1 scalar (`1 <= k < n`). */
export function decodeNsec(input: string): Uint8Array {
  const trimmed = input.trim();
  if (/^npub1/i.test(trimmed)) {
    throw new Error("That is a public Nostr key (npub). Paste your private nsec1… key or a 64-character hex seed.");
  }
  const { hrp, words } = decodeBech32(trimmed);
  if (hrp !== "nsec") {
    throw new Error("Unsupported Bech32 prefix; expected a Nostr nsec1… key.");
  }
  const bytes = convert5To8(words);
  if (bytes.length !== 32) {
    bytes.fill(0);
    throw new Error("Nostr nsec key must decode to 32 bytes.");
  }

  let scalar = 0n;
  for (let i = 0; i < bytes.length; i++) {
    scalar = (scalar << 8n) | BigInt(bytes[i]);
  }
  if (scalar < 1n || scalar >= SECP256K1_N) {
    bytes.fill(0);
    throw new Error("Invalid Nostr private key scalar.");
  }
  return bytes;
}

/**
 * Derive an isolated 64-hex Radica Ed25519 seed from a Nostr `nsec1…` key in RAM.
 * Uses HKDF-SHA256 with a Radica-specific salt/info and zeroes intermediate buffers immediately.
 */
export function deriveRadicaSeedFromNostr(nsecInput: string): string {
  const raw = decodeNsec(nsecInput);
  let derived: Uint8Array | null = null;
  try {
    derived = hkdf(sha256, raw, enc.encode(NOSTR_IMPORT_SALT), enc.encode(NOSTR_IMPORT_INFO), 32);
    return bytesToHex(derived);
  } finally {
    raw.fill(0);
    derived?.fill(0);
  }
}

/** Resolve either a 64-hex Radica seed or a Nostr `nsec1…` key into a normalized 64-hex Ed25519 seed. */
export function resolveLocalSeedInput(raw: string): { seedHex: string; source: "hex" | "nostr" } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Enter a 64-character hex key or a Nostr nsec1… key.");
  }
  if (/^npub1/i.test(trimmed)) {
    throw new Error("That is a public Nostr key (npub). Paste your private nsec1… key or a 64-character hex seed.");
  }
  if (/^nsec1/i.test(trimmed)) {
    return { seedHex: deriveRadicaSeedFromNostr(trimmed), source: "nostr" };
  }
  const hex = trimmed.replace(/\s/g, "").toLowerCase();
  if (/^[0-9a-f]{64}$/.test(hex)) {
    return { seedHex: hex, source: "hex" };
  }
  throw new Error("Enter a 64-character hex key or a Nostr nsec1… key.");
}
