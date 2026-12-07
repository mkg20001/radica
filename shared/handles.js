// Radica Handles (@handle): unique, human-readable identifiers registered in the shared Freenet "handles" log.
// Zero-dependency ES2022 module shared between `ui/` and `attester/`.
// Two-tier deterministic resolution:
//   Tier 1: live oracle-attested claims (`handle_attest` from HANDLE_ISSUERS), ordered by observation time.
//   Tier 2: unattested chronological fallback (first-come, first-served), never displacing Tier 1.

import { HANDLE_ISSUERS, MAX_LOG_SKEW_MS } from "./protocol.js";

export { HANDLE_ISSUERS };

export const RESERVED_HANDLES = new Set([
  "radica",
  "admin",
  "administrator",
  "root",
  "system",
  "moderator",
  "official",
  "support",
  "help",
  "security",
  "null",
  "undefined",
  "anonymous",
  "freenet",
  "viso",
]);

const HEX64_RE = /^[0-9a-f]{64}$/;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Normalizes and validates a handle string.
 * Strips leading '@', trims, lowercases, and checks length (3..20) and character set (a-z, 0-9, _).
 * Returns the normalized handle without '@', or null if invalid or reserved.
 */
export function normalizeHandle(input) {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (s.startsWith("@")) s = s.slice(1);
  s = s.toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(s)) return null;
  if (RESERVED_HANDLES.has(s)) return null;
  return s;
}

/** Whether a handle is valid and available for claiming (syntax and reserved keywords check). */
export function isValidHandle(input) {
  return normalizeHandle(input) !== null;
}

/** Formats a normalized handle with '@' prefix, or empty string if invalid. */
export function formatHandle(handle) {
  const norm = normalizeHandle(handle);
  return norm ? `@${norm}` : "";
}

function normalizeIssuers(issuers) {
  const list = typeof issuers === "string" ? [issuers] : issuers ?? [];
  const out = new Set();
  for (const k of list) {
    const low = String(k ?? "").toLowerCase();
    if (HEX64_RE.test(low)) out.add(low);
  }
  return out;
}

function prepareEntries(entries, maxTs) {
  const list = Array.isArray(entries) ? entries : Object.values(entries ?? {});
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    if (typeof e.ts !== "number" || !Number.isFinite(e.ts) || e.ts < 0) continue;
    if (maxTs !== undefined && e.ts > maxTs) continue;
    const author = typeof e.author === "string" ? e.author.toLowerCase() : "";
    if (!HEX64_RE.test(author) || typeof e.body !== "string") continue;
    let b;
    try {
      b = JSON.parse(e.body);
    } catch {
      continue;
    }
    if (!b || typeof b !== "object") continue;
    out.push({
      author,
      id: typeof e.id === "string" ? e.id : "",
      sig: typeof e.sig === "string" ? e.sig : "",
      ts: e.ts,
      b,
    });
  }
  out.sort((a, b) => a.ts - b.ts || cmp(a.author + a.id, b.author + b.id) || cmp(a.sig, b.sig));
  return out;
}

function analyzeEntries(sorted, trusted) {
  const latestSelf = new Map();
  const latestAttest = new Map();

  for (const { author, id, sig, ts, b } of sorted) {
    if (b.type === "handle_claim") {
      const target = typeof b.handle === "string" ? normalizeHandle(b.handle) : null;
      latestSelf.set(
        author,
        target ? { kind: "claim", handle: target, ts, id, sig } : { kind: "release", ts },
      );
    } else if (b.type === "handle_release") {
      latestSelf.set(author, { kind: "release", ts });
    } else if (b.type === "handle_attest" && trusted.has(author)) {
      const owner = typeof b.owner === "string" ? b.owner.toLowerCase() : "";
      if (!HEX64_RE.test(owner) || typeof b.handle !== "string") continue;
      if (typeof b.observed_at !== "number" || !Number.isFinite(b.observed_at)) continue;
      if (b.handle !== "" && normalizeHandle(b.handle) !== b.handle) continue;
      const claimSig = typeof b.claim_sig === "string" ? b.claim_sig : "";
      const claimTs = typeof b.claim_ts === "number" && Number.isFinite(b.claim_ts) ? b.claim_ts : ts;
      latestAttest.set(`${author}:${owner}`, {
        issuer: author,
        owner,
        handle: b.handle,
        claim_ts: claimTs,
        claim_sig: claimSig,
        observed_at: b.observed_at,
        entryTs: ts,
        entryId: id,
        entrySig: sig,
      });
    }
  }

  return { latestSelf, latestAttest };
}

function foldFromAnalyzed(sorted, latestSelf, latestAttest) {
  const byHandle = new Map();
  const byPubkey = new Map();
  const attested = new Set();
  const tier1Owners = new Set();

  // Tier 1: live oracle attestations bound by each owner's latest self action and claim signature.
  const liveAttests = [];
  for (const att of latestAttest.values()) {
    if (!att.handle || !att.claim_sig) continue;
    const self = latestSelf.get(att.owner);
    if (!self || self.kind !== "claim" || self.handle !== att.handle || !self.sig || self.sig !== att.claim_sig) {
      continue;
    }
    liveAttests.push(att);
  }

  liveAttests.sort(
    (a, b) =>
      a.observed_at - b.observed_at ||
      a.claim_ts - b.claim_ts ||
      cmp(a.owner, b.owner) ||
      cmp(a.issuer, b.issuer) ||
      cmp(a.entryId, b.entryId) ||
      cmp(a.entrySig, b.entrySig),
  );

  for (const att of liveAttests) {
    if (byHandle.has(att.handle) || byPubkey.has(att.owner)) continue;
    byHandle.set(att.handle, att.owner);
    byPubkey.set(att.owner, att.handle);
    attested.add(att.handle);
    tier1Owners.add(att.owner);
  }

  // Tier 2: chronological fallback for unattested claims, preserving FCFS + release + rename without displacing Tier 1.
  for (const { author, b } of sorted) {
    if (tier1Owners.has(author)) continue;
    if (b.type === "handle_claim") {
      const target = typeof b.handle === "string" ? normalizeHandle(b.handle) : null;
      const currentHandle = byPubkey.get(author);

      if (!target) {
        if (currentHandle) {
          byPubkey.delete(author);
          if (byHandle.get(currentHandle) === author) byHandle.delete(currentHandle);
        }
        continue;
      }

      if (attested.has(target)) continue;
      const existingOwner = byHandle.get(target);
      if (existingOwner && existingOwner !== author) continue;

      if (currentHandle && currentHandle !== target) {
        if (byHandle.get(currentHandle) === author) byHandle.delete(currentHandle);
      }

      byHandle.set(target, author);
      byPubkey.set(author, target);
    } else if (b.type === "handle_release") {
      const currentHandle = byPubkey.get(author);
      if (currentHandle) {
        byPubkey.delete(author);
        if (byHandle.get(currentHandle) === author) byHandle.delete(currentHandle);
      }
    }
  }

  return { byHandle, byPubkey, attested };
}

/**
 * Deterministically folds the shared "handles" log into bidirectional maps and the Tier 1 attested handle set.
 * Tier 1 uses live `handle_attest` entries from `issuers` bound to each owner's latest `handle_claim` signature.
 * Tier 2 replays unattested `handle_claim` / `handle_release` entries chronologically without displacing Tier 1.
 */
export function foldHandles(entries, issuers = HANDLE_ISSUERS) {
  const sorted = prepareEntries(entries);
  const { latestSelf, latestAttest } = analyzeEntries(sorted, normalizeIssuers(issuers));
  return foldFromAnalyzed(sorted, latestSelf, latestAttest);
}

/**
 * Plans oracle `handle_attest` publications and updated observation state for the attester bot.
 * Tracks bounded `firstSeen` per live `${owner}:${claimSig}` claim, resists back-dated `ts = 1` hijacks,
 * preserves Tier 1 winners, and emits clearing `handle_attest` slots (`handle: ""`) when an attested owner releases.
 */
export function planHandleAttestations({
  entries,
  attesterPk,
  issuers = HANDLE_ISSUERS,
  state,
  now = Date.now(),
}) {
  const attesterNorm = String(attesterPk ?? "").toLowerCase();
  const allIssuers = normalizeIssuers(issuers);
  if (HEX64_RE.test(attesterNorm)) allIssuers.add(attesterNorm);

  const maxTs = Number.isFinite(now) ? now + MAX_LOG_SKEW_MS : undefined;
  const sorted = prepareEntries(entries, maxTs);
  const { latestSelf, latestAttest } = analyzeEntries(sorted, allIssuers);

  const bootstrapped = Boolean(state?.bootstrapped);
  const prevFirstSeen = state?.firstSeen && typeof state.firstSeen === "object" ? state.firstSeen : {};
  const nextFirstSeen = {};

  for (const [owner, action] of latestSelf) {
    if (action.kind !== "claim" || !action.sig) continue;
    const seenKey = `${owner}:${action.sig}`;
    const prev = prevFirstSeen[seenKey];
    nextFirstSeen[seenKey] =
      typeof prev === "number" && Number.isFinite(prev)
        ? prev
        : !bootstrapped
          ? Math.min(action.ts, now)
          : now;
  }

  const folded = foldFromAnalyzed(sorted, latestSelf, latestAttest);
  const winners = new Map();
  const takenHandles = new Set(folded.attested);
  const takenOwners = new Set();

  for (const handle of folded.attested) {
    const owner = folded.byHandle.get(handle);
    if (!owner) continue;
    takenOwners.add(owner);
    const claim = latestSelf.get(owner);
    if (!claim || claim.kind !== "claim" || !claim.sig) continue;
    winners.set(owner, {
      owner,
      handle,
      claim_ts: claim.ts,
      claim_sig: claim.sig,
      observed_at: nextFirstSeen[`${owner}:${claim.sig}`],
    });
  }

  const unattested = [];
  for (const [owner, action] of latestSelf) {
    if (action.kind !== "claim" || !action.sig) continue;
    if (takenOwners.has(owner) || takenHandles.has(action.handle)) continue;
    const seenAt = nextFirstSeen[`${owner}:${action.sig}`];
    // Post-bootstrap back-dated claims (< seenAt - MAX_LOG_SKEW_MS) are clamped to seenAt so an in-window claim
    // arriving in the same poll beats a ts=1 hijack while an unclaimed handle still receives observed_at = seenAt.
    const effectiveTs =
      action.ts >= seenAt - MAX_LOG_SKEW_MS && action.ts <= seenAt + MAX_LOG_SKEW_MS
        ? action.ts
        : seenAt;
    unattested.push({
      owner,
      handle: action.handle,
      claim_ts: action.ts,
      claim_sig: action.sig,
      id: action.id,
      seenAt,
      effectiveTs,
    });
  }

  unattested.sort(
    (a, b) =>
      a.effectiveTs - b.effectiveTs ||
      cmp(a.owner + a.id, b.owner + b.id) ||
      cmp(a.claim_sig, b.claim_sig),
  );

  for (const c of unattested) {
    if (takenHandles.has(c.handle) || takenOwners.has(c.owner)) continue;
    takenHandles.add(c.handle);
    takenOwners.add(c.owner);
    winners.set(c.owner, {
      owner: c.owner,
      handle: c.handle,
      claim_ts: c.claim_ts,
      claim_sig: c.claim_sig,
      observed_at: c.seenAt,
    });
  }

  const toPublish = [];
  const sortedWinners = [...winners.values()].sort((a, b) => cmp(a.owner, b.owner));
  for (const w of sortedWinners) {
    const prev = HEX64_RE.test(attesterNorm) ? latestAttest.get(`${attesterNorm}:${w.owner}`) : undefined;
    if (prev && prev.handle === w.handle && prev.claim_sig === w.claim_sig) continue;
    toPublish.push({
      type: "handle_attest",
      owner: w.owner,
      handle: w.handle,
      claim_ts: w.claim_ts,
      claim_sig: w.claim_sig,
      observed_at: w.observed_at,
    });
  }

  if (HEX64_RE.test(attesterNorm)) {
    const toClear = [];
    for (const att of latestAttest.values()) {
      if (att.issuer !== attesterNorm) continue;
      if (att.handle && !winners.has(att.owner)) toClear.push(att.owner);
    }
    toClear.sort(cmp);
    for (const owner of toClear) {
      toPublish.push({
        type: "handle_attest",
        owner,
        handle: "",
        claim_ts: 0,
        claim_sig: "",
        observed_at: now,
      });
    }
  }

  return {
    toPublish,
    nextState: {
      bootstrapped: true,
      firstSeen: nextFirstSeen,
    },
  };
}
