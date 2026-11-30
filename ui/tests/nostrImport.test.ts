import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeNsec,
  deriveRadicaSeedFromNostr,
  resolveLocalSeedInput,
} from "../src/nostrImport.ts";

// Official NIP-19 test vector
const NIP19_NSEC = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
const NIP19_HEX = "67dea2ed018072d675f5415ecfaed7d2597555e202d85b3d65ea4e58d2d92ffa";
const NIP19_NPUB = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const GOLDEN_DERIVED = "6360a1de07f34fec43004c689b5ff972744043d4723b539ac03fca3cbb718e13";

const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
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

function convert8To5(bytes: Uint8Array): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
}

function encodeBech32(hrp: string, bytes: Uint8Array, specConst = 1): string {
  const words = convert8To5(bytes);
  const mod = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ specConst;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((w) => ALPHABET[w]).join("")}`;
}

test("nostrImport: decodes official NIP-19 nsec vector and derives isolated golden seed", () => {
  const raw = decodeNsec(NIP19_NSEC);
  assert.equal(Buffer.from(raw).toString("hex"), NIP19_HEX);

  const derived = deriveRadicaSeedFromNostr(NIP19_NSEC);
  assert.equal(derived, GOLDEN_DERIVED);
  assert.notEqual(derived, NIP19_HEX);
  assert.match(derived, /^[0-9a-f]{64}$/);
  assert.equal(deriveRadicaSeedFromNostr(`  ${NIP19_NSEC.toUpperCase()}  `), GOLDEN_DERIVED);
});

test("nostrImport: distinct nsec keys derive distinct seeds and mixed-case is rejected", () => {
  const secondBytes = new Uint8Array(32).fill(7);
  const secondNsec = encodeBech32("nsec", secondBytes);
  const secondDerived = deriveRadicaSeedFromNostr(secondNsec);
  assert.notEqual(secondDerived, GOLDEN_DERIVED);
  assert.notEqual(secondDerived, Buffer.from(secondBytes).toString("hex"));

  const mixed = NIP19_NSEC.slice(0, 6).toUpperCase() + NIP19_NSEC.slice(6);
  assert.throws(() => decodeNsec(mixed), /Mixed-case/);
});

test("nostrImport: rejects npub, corrupted checksum, Bech32m, wrong length, and out-of-range scalars", () => {
  assert.throws(() => decodeNsec(NIP19_NPUB), /public Nostr key/);

  const badChecksum = `${NIP19_NSEC.slice(0, -1)}${NIP19_NSEC.endsWith("q") ? "p" : "q"}`;
  assert.throws(() => decodeNsec(badChecksum), /checksum/);

  const bech32mNsec = encodeBech32("nsec", Buffer.from(NIP19_HEX, "hex"), 0x2bc830a3);
  assert.throws(() => decodeNsec(bech32mNsec), /checksum/);

  const shortNsec = encodeBech32("nsec", new Uint8Array(31).fill(1));
  assert.throws(() => decodeNsec(shortNsec), /32 bytes/);

  const zeroScalar = encodeBech32("nsec", new Uint8Array(32));
  assert.throws(() => decodeNsec(zeroScalar), /scalar/);

  const curveOrder = Buffer.from("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141", "hex");
  assert.throws(() => decodeNsec(encodeBech32("nsec", curveOrder)), /scalar/);
});

test("nostrImport: resolveLocalSeedInput handles hex, nsec, npub, and malformed inputs", () => {
  const hexRes = resolveLocalSeedInput(`  ${NIP19_HEX.slice(0, 32).toUpperCase()} ${NIP19_HEX.slice(32)} `);
  assert.deepEqual(hexRes, { seedHex: NIP19_HEX, source: "hex" });

  const nostrRes = resolveLocalSeedInput(NIP19_NSEC);
  assert.deepEqual(nostrRes, { seedHex: GOLDEN_DERIVED, source: "nostr" });

  assert.throws(() => resolveLocalSeedInput(""), /64-character hex/);
  assert.throws(() => resolveLocalSeedInput(NIP19_NPUB), /public Nostr key/);
  assert.throws(() => resolveLocalSeedInput("not-a-key"), /64-character hex/);
});
