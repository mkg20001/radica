// The attester's decisions and signatures, with no network: Freenet and the chain are passed in, so tests run offline.
import * as ed from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { stringToHex } from "viem";
import { decodeProofToken, pubkeyOf, SCOPE } from "../../donate-app/src/lib.js";
import {
  LOG_POW_BITS,
  connectMessage,
  leadingZeroBits,
  logEntryMessage as sharedLogEntryMessage,
  logEntryMessage2 as sharedLogEntryMessage2,
  receiptMessageText,
} from "../../shared/protocol.js";

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const enc = new TextEncoder();
export const CLAIMS_LOG = "supporter-claims";
export const RECEIPTS_LOG = "supporter-receipts";
export const HANDLES_LOG = "handles";
/** Semaphore turns a non-numeric string scope into its bytes32 encoding (ethers encodeBytes32String). */
export const SCOPE_FIELD = BigInt(stringToHex(SCOPE, { size: 32 })).toString();

/** Log entry signature: must match log-contract entry_msg and ui/src/crypto.ts formatLogEntryMessage. */
export const logEntryMessage = sharedLogEntryMessage;

/** v2 log entry message: must match log-contract entry_msg2 and ui/src/crypto.ts logMsg2. */
export function logEntryMessage2(log, app, author, id, ts, body, nonce) {
  return sharedLogEntryMessage2(log, app, author, id, ts, bytesToHex(blake3(enc.encode(body))), nonce);
}

const POW_BITS = LOG_POW_BITS; // log-contract POW_BITS: leading zero bits of BLAKE3(message), from everyone but a log's owner
function powBits(msg) {
  return leadingZeroBits(blake3(enc.encode(msg)));
}

const MAX_LOG_BODY = 64 * 1024;
const MAX_LOG_ID = 100;
const HEX64_LOWER_RE = /^[0-9a-f]{64}$/;
const HEX64_ANY_RE = /^[0-9a-f]{64}$/i;
const HEX128_ANY_RE = /^[0-9a-f]{128}$/i;

/** Deterministic state-slot entry id matching `ui/src/logfold.ts` `stateSlot`. */
export function stateSlotId(type, subject) {
  const h = sha256(enc.encode(`${type}|${String(subject ?? "")}`));
  return `${type}:${bytesToHex(h.subarray(0, 12))}`;
}

async function signLogEntryWithId(sk, log, app, id, bodyObj, now = Date.now()) {
  const author = bytesToHex(await ed.getPublicKeyAsync(sk));
  const body = JSON.stringify(bodyObj);
  const bodyHash = bytesToHex(blake3(enc.encode(body)));
  const msgOf = (n) => sharedLogEntryMessage2(log, app, author, id, now, bodyHash, n);
  let nonce = 0;
  if (!log.includes("/") || log.split("/").pop() !== author) {
    while (powBits(msgOf(nonce)) < POW_BITS) nonce++;
  }
  const sig = bytesToHex(await ed.signAsync(enc.encode(msgOf(nonce)), sk));
  return { author, id, ts: now, body, sig, v: 2, nonce };
}

export async function signEntry(sk, log, app, bodyObj, now = Date.now()) {
  const id = now.toString(36) + bytesToHex(crypto.getRandomValues(new Uint8Array(3)));
  return signLogEntryWithId(sk, log, app, id, bodyObj, now);
}

/** Sign a v2 log entry under a deterministic state-slot `id` (with 12-bit BLAKE3 PoW on non-owner logs). */
export function signStateEntry(sk, log, app, id, bodyObj, now = Date.now()) {
  return signLogEntryWithId(sk, log, app, id, bodyObj, now);
}

function certBaseMatchesApp(base, app) {
  if (typeof base !== "string") return false;
  let pathname;
  try {
    pathname = new URL(base).pathname;
  } catch {
    return false;
  }
  return pathname.replace(/\/+$/, "") === String(app ?? "").replace(/\/+$/, "");
}

async function verifyVisoCert(authorHex, cert, app) {
  if (!cert || typeof cert !== "object") return null;
  if (
    typeof cert.base !== "string" ||
    typeof cert.challenge !== "string" ||
    typeof cert.sig !== "string" ||
    typeof cert.ts !== "number" ||
    !Number.isSafeInteger(cert.ts) ||
    cert.ts < 0
  ) {
    return null;
  }
  if (!HEX128_ANY_RE.test(cert.sig)) return null;
  const m = /^wd1\.([0-9a-f]{64})\.[0-9a-f]+$/i.exec(cert.challenge);
  if (!m) return null;
  if (!certBaseMatchesApp(cert.base, app)) return null;

  try {
    const rawPk = hexToBytes(authorHex);
    const rawSig = hexToBytes(cert.sig);
    const candidates = [cert.base];
    const noSlash = cert.base.replace(/\/+$/, "");
    if (noSlash !== cert.base) candidates.push(noSlash);
    const withSlash = cert.base.endsWith("/") ? cert.base : `${cert.base}/`;
    if (withSlash !== cert.base) candidates.push(withSlash);
    for (const base of candidates) {
      if (await ed.verifyAsync(rawSig, connectMessage(rawPk, base, cert.challenge, cert.ts), rawPk)) {
        return m[1].toLowerCase();
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Verify a `log-contract` entry against `log` and `app`, matching `log-contract/src/lib.rs` `check`:
 * key parity (`author:id`), `MAX_ID`/`MAX_BODY`, `v === 2` (lowercase 64-hex author, 12-bit PoW on non-owner logs,
 * `logEntryMessage2`) and legacy v1 (`v == null`, `logEntryMessage`), plus direct Ed25519 or Viso `Cert`.
 */
export async function verifyLogEntry(log, app, entry, key = null) {
  if (typeof log !== "string" || typeof app !== "string" || !entry || typeof entry !== "object") return false;
  if (
    typeof entry.author !== "string" ||
    typeof entry.id !== "string" ||
    typeof entry.body !== "string" ||
    typeof entry.sig !== "string" ||
    typeof entry.ts !== "number" ||
    !Number.isSafeInteger(entry.ts) ||
    entry.ts < 0
  ) {
    return false;
  }
  if (key !== null && key !== undefined && key !== `${entry.author}:${entry.id}`) return false;

  const idLen = enc.encode(entry.id).length;
  if (idLen === 0 || idLen > MAX_LOG_ID) return false;
  if (enc.encode(entry.body).length > MAX_LOG_BODY) return false;
  if (!HEX128_ANY_RE.test(entry.sig)) return false;

  let msg;
  if (entry.v === 2) {
    if (!HEX64_LOWER_RE.test(entry.author)) return false;
    if (entry.nonce !== undefined && (typeof entry.nonce !== "number" || !Number.isSafeInteger(entry.nonce) || entry.nonce < 0)) {
      return false;
    }
    const nonce = entry.nonce ?? 0;
    msg = logEntryMessage2(log, app, entry.author, entry.id, entry.ts, entry.body, nonce);
    const lastSeg = log.includes("/") ? log.split("/").pop() : "";
    const isOwner = HEX64_LOWER_RE.test(lastSeg) && lastSeg === entry.author;
    if (!isOwner && powBits(msg) < POW_BITS) return false;
  } else if (entry.v === undefined || entry.v === null) {
    if (!HEX64_ANY_RE.test(entry.author)) return false;
    msg = logEntryMessage(log, app, entry.author, entry.id, entry.ts, entry.body);
  } else {
    return false;
  }

  let signingPk = entry.author;
  if (entry.cert !== undefined && entry.cert !== null) {
    const delegated = await verifyVisoCert(entry.author, entry.cert, app);
    if (!delegated) return false;
    signingPk = delegated;
  }

  try {
    return await ed.verifyAsync(hexToBytes(entry.sig), enc.encode(msg), hexToBytes(signingPk));
  } catch {
    return false;
  }
}

/** Supporter receipt token: must match ui/src/supporter.ts issueReceipt (no tx hash, day-rounded time). */
export async function issueReceipt(sk, donorPk, tier, now = Date.now()) {
  const ts = Math.floor(now / 864e5) * 864e5;
  const payload = { donor_pk: donorPk.toLowerCase(), tier, chain: "eth", tx_hash: "", ts };
  const msg = receiptMessageText(payload);
  const sig = bytesToHex(await ed.signAsync(enc.encode(msg), sk));
  const json = JSON.stringify({ v: 1, ...payload, sig });
  return `RADICA-RECEIPT-V1:${btoa(String.fromCharCode(...enc.encode(json)))}`;
}

const UINT256_MAX_PLUS_1 = 1n << 256n;

/**
 * Canonical base-10 uint256 field element representation (`"0"` or `[1-9][0-9]*`, `< 2^256`).
 * Rejects padded `"077"`, hex `"0x..."`, whitespace, signs, and out-of-range values so
 * attacker formatting tricks cannot bypass `seen` nullifier deduplication.
 */
export function canonicalFieldStr(v) {
  if (typeof v === "bigint") {
    return v >= 0n && v < UINT256_MAX_PLUS_1 ? v.toString(10) : null;
  }
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v < 0) return null;
    return BigInt(v).toString(10);
  }
  if (typeof v === "string") {
    if (!/^(0|[1-9][0-9]*)$/.test(v)) return null;
    const n = BigInt(v);
    return n < UINT256_MAX_PLUS_1 ? n.toString(10) : null;
  }
  return null;
}

/**
 * Decide on one claim entry. `seen` maps canonical decimal nullifier -> pubkey already attested;
 * `verifyOnChain(groupId, proof)` asks the Semaphore contract. Returns `{ ok: true, donor, tier, nullifier }` or `{ ok: false, reason }`.
 */
export async function judgeClaim(entry, { chainId, contract, groups, seen, verifyOnChain }) {
  let claim;
  try {
    const body = JSON.parse(entry.body);
    if (body.type !== "claim" || typeof body.token !== "string") return { ok: false, reason: "not a claim" };
    claim = decodeProofToken(body.token);
  } catch (e) {
    return { ok: false, reason: `bad token: ${e.message}` };
  }
  const { proof, tier } = claim;
  if (!proof || typeof proof !== "object") return { ok: false, reason: "bad proof format" };
  if (claim.chainId !== chainId || String(claim.contract).toLowerCase() !== contract.toLowerCase()) return { ok: false, reason: "other chain or contract" };
  if (String(claim.groupId) !== String(groups[tier])) return { ok: false, reason: "group does not match tier" };

  const nullifier = canonicalFieldStr(proof.nullifier);
  if (!nullifier) return { ok: false, reason: "bad proof nullifier" };
  const merkleTreeRoot = canonicalFieldStr(proof.merkleTreeRoot);
  const message = canonicalFieldStr(proof.message);
  const scope = canonicalFieldStr(proof.scope);
  if (
    !Number.isInteger(proof.merkleTreeDepth) ||
    proof.merkleTreeDepth < 1 ||
    proof.merkleTreeDepth > 32 ||
    !merkleTreeRoot ||
    !message ||
    !scope ||
    !Array.isArray(proof.points) ||
    proof.points.length !== 8
  ) {
    return { ok: false, reason: "bad proof format" };
  }
  const points = [];
  for (const p of proof.points) {
    const c = canonicalFieldStr(p);
    if (!c) return { ok: false, reason: "bad proof format" };
    points.push(c);
  }

  if (scope !== SCOPE_FIELD) return { ok: false, reason: "wrong scope" };
  let donor;
  try {
    donor = pubkeyOf(message);
  } catch {
    return { ok: false, reason: "bad message" };
  }
  if (donor !== String(entry.author ?? "").toLowerCase()) return { ok: false, reason: "proof is for another Radica key" };
  const prior = seen.get(nullifier);
  if (prior && String(prior).toLowerCase() !== donor) return { ok: false, reason: "donation already attested for another key" };

  const canonicalProof = {
    merkleTreeDepth: proof.merkleTreeDepth,
    merkleTreeRoot,
    nullifier,
    message,
    scope,
    points,
  };
  if (!(await verifyOnChain(BigInt(claim.groupId), canonicalProof))) return { ok: false, reason: "proof rejected on-chain" };
  return { ok: true, donor, tier, nullifier };
}

export { bytesToHex, hexToBytes };
