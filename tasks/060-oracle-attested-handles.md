# TASK-060: Oracle-attested `@handle` claims against back-dating (`ts = 1`)

## Context & Goal
`log-contract` (`MAX_SKEW_MS = 10 min`) rejects entries dated in the future relative to the node clock, but accepts arbitrarily old timestamps in the past. Because `foldHandles` (`ui/src/handles.ts`) currently folds `"handles"` entries purely by self-reported ascending `e.ts` (first-come, first-served), any attacker can publish a `handle_claim` entry with `ts = 1` and hijack an already-registered `@handle` without changing or re-keying `log.wasm`.

Goal: protect `@handle` ownership against `ts = 1` back-dating attacks with zero WASM contract changes by making the always-on `attester/` act as a trusted observation-order oracle that publishes replaceable `handle_attest` state slots in `"handles"`, while keeping instant claiming and offline/unattested fallback intact in `foldHandles`.

## Requirements
- Centralize `RECEIPT_ISSUERS`, `HANDLE_ISSUERS`, and `MAX_LOG_SKEW_MS` in zero-dependency `shared/protocol.js` (re-exporting `RECEIPT_ISSUERS` from `ui/src/supporter.ts`).
- Implement zero-dependency `shared/handles.js` (re-exported by `ui/src/handles.ts`) containing `RESERVED_HANDLES`, `normalizeHandle`, `isValidHandle`, `formatHandle`, two-tier `foldHandles(entries, issuers)` (Tier 1 oracle-attested live claims bound by `claim_sig`, Tier 2 chronological unattested fallback that never displaces Tier 1, immediate release/rename invalidation and replay protection), and `planHandleAttestations`.
- Register `handle_attest: (b) => norm(b.owner)` in `STATE_SUBJECT` (`ui/src/logfold.ts`) so `stateSlotFor` and `compactLog` keep one slot per owner.
- In `attester/src/core.js` and `attester/src/main.js`, add `HANDLES_LOG`, `stateSlotId`, `signStateEntry`, `verifyLogEntry`, `handlesPass` in the main poll loop, `"handles"` in `SHARED_LOGS`, persisted bounded `handles` bootstrap/`firstSeen` state in `attested.json`, and document it in `attester/README.md`.
- Update `ui/src/updates.ts`, `#guide-modal` (`ui/index.html`, HTML-only), `CONTEXT.md`, `CHANGELOG.md`, `README.md`, `ui/tests/handles.test.ts`, and `attester/src/core.test.js`.
- Verify `npm --prefix attester test`, `npm --prefix ui test`, and `npm --prefix ui run build` pass with zero errors and zero `.wasm` modifications.

## Status
🟢 DONE (2026-12-06)

## Reality check (2026-12-06)
Verified against the current codebase:
- `ui/src/handles.ts` (`foldHandles`, line 66) sorts `"handles"` entries purely by self-reported ascending `a.ts - b.ts || (a.author + a.id < b.author + b.id ? -1 : 1)` with first-come, first-served resolution; `RESERVED_HANDLES`, `normalizeHandle`, `isValidHandle`, `formatHandle`, and `foldHandles` live only in `ui/src/handles.ts` (not `shared/`).
- `log-contract/src/lib.rs` (`MAX_SKEW_MS = 10 * 60 * 1000` on line 62; `merge_at` on line 164) only skips future entries (`e.ts > now.saturating_add(MAX_SKEW_MS)`), imposing no past timestamp floor; an attacker can publish a valid PoW-backed `handle_claim` at `ts = 1` and displace a real-time claimant.
- `RECEIPT_ISSUERS` exists only in `ui/src/supporter.ts` (lines 45-48); `shared/protocol.js` does not yet export `RECEIPT_ISSUERS`, `HANDLE_ISSUERS`, or `MAX_LOG_SKEW_MS`.
- `ui/src/logfold.ts` `STATE_SUBJECT` (lines 709-724) defines `handle_claim: () => ""` and `handle_release: () => ""` (and re-exports handle helpers on line 726), but does not include `handle_attest`.
- `ui/src/freenet.ts` (`getHandlesFold`, `resolveHandle`, `handleOf`, `allHandles`, `claimHandle`, lines 858-906) reads `{ byHandle, byPubkey }` from `this.logs.memo("handles", "handles", foldHandles)`, and `ui/src/legacy.ts` lists `"log:handles"` in `BORN_AFTER_V2` (`log.wasm` v2 only).
- `attester/src/core.js` exports `CLAIMS_LOG`, `RECEIPTS_LOG`, `signEntry`, `logEntryMessage`, `logEntryMessage2`, `issueReceipt`, `judgeClaim`; it does not yet export `HANDLES_LOG`, `stateSlotId`, `signStateEntry`, or `verifyLogEntry`.
- `attester/src/main.js` `SHARED_LOGS` (line 115) omits `"handles"`, `loadState`/`saveState` (lines 87-108) persist only `{ done, seen, tiers }` in `attested.json`, and the poll loop (lines 620-636) has no handles attestation pass; both `attester/Dockerfile` and `attester/Dockerfile.caprover` already `COPY shared/ shared/`.
- `attester/README.md` documents only supporter claims/receipts, AI moderation, FreeTunes check, and contract sweep.
- `ui/index.html` (`#guide-modal`, lines 1427-1431) has `<details><summary>🏷️ Radica Handles (@handle) &amp; Contacts</summary>` without oracle attestation wording, and `ui/src/updates.ts` top entry is `2026-12-05`.

## Plan

### 1. Shared protocol constants (`shared/protocol.js`, `shared/protocol.d.ts`, `ui/src/supporter.ts`)
- Export zero-dependency ES2022 constants in `shared/protocol.js` (and declare in `shared/protocol.d.ts`):
  - `RECEIPT_ISSUERS`: frozen array `[RADICA_MAINTAINER, "f1701795fa6b4a2e367ce09980a82c8f896a7a00a413f863502838789acb0830"]` (identical to existing `ui/src/supporter.ts` keys).
  - `HANDLE_ISSUERS`: `RECEIPT_ISSUERS` (trusted handle observation oracle keys).
  - `MAX_LOG_SKEW_MS = 10 * 60 * 1000` (matching `log-contract/src/lib.rs` `MAX_SKEW_MS`).
- Update `ui/src/supporter.ts` to import and re-export `RECEIPT_ISSUERS` from `../../shared/protocol.js` (drop unused `RADICA_MAINTAINER` import).

### 2. Zero-dependency shared handle folding & oracle planner (`shared/handles.js`, `shared/handles.d.ts`, `ui/src/handles.ts`)
- Create strictly stdlib-free ES2022 `shared/handles.js` (importing only `HANDLE_ISSUERS`, `MAX_LOG_SKEW_MS` from `./protocol.js`) + `shared/handles.d.ts` (matching `shared/roomFold.d.ts` style with `import type { LogEntry } from "../ui/src/logfold.ts"`):
  - Keep `RESERVED_HANDLES`, `normalizeHandle`, `isValidHandle`, `formatHandle`, and re-export `HANDLE_ISSUERS`.
  - **Signed entry & wire shape (`handle_attest`)**:
    `{ type: "handle_attest", owner: string, handle: string, claim_ts: number, claim_sig: string, observed_at: number }`
    where `handle` is the normalized handle (or `""` when clearing a prior attestation after release/displacement). Stored under `stateSlot("handle_attest", owner)` so each `(issuer, owner)` occupies one slot in `"handles"`.
  - **Two-tier `foldHandles(entries, issuers = HANDLE_ISSUERS)`** returning `{ byHandle: Map<string, string>, byPubkey: Map<string, string>, attested: Set<string> }` (`attested` holds normalized handles currently resolved by Tier 1):
    1. Sort valid entries deterministically (`a.ts - b.ts || cmp(a.author + a.id, b.author + b.id) || cmp(a.sig, b.sig)` with proper `-1/0/1` comparator).
    2. Compute each 64-hex author's `latestSelf` action (`claim` when `handle_claim` has valid `normalizeHandle(b.handle)`, or `release` on `handle_release` / empty or invalid `handle_claim`), plus each `(trustedIssuer, owner)`'s newest `handle_attest` entry.
    3. **Tier 1 (live oracle attestations)**: an attestation is live iff `trusted.has(issuer)`, valid 64-hex `owner`, non-empty `handle`, non-empty `claim_sig`, finite `observed_at`, and `latestSelf.get(owner)` is a `claim` whose `handle === att.handle` and `sig === att.claim_sig`. Why this prevents replay and frees immediately:
       - `claim_sig` binds the attestation to that exact signed `handle_claim` entry; re-claiming later generates a new `(ts, sig)` so a stale `handle_attest` from an earlier tenure cannot be replayed to jump ahead of a current owner.
       - Checking `latestSelf.get(owner)` immediately invalidates the old attestation the moment an author publishes a rename (`handle_claim` to another name) or `handle_release`, freeing the old handle at once without waiting for the attester to overwrite its slot.
       Sort live attestations by `(observed_at asc, claim_ts asc, owner asc, issuer asc, entryId asc, entrySig asc)`. Assign first unclaimed `(handle, owner)` pair to `byHandle`, `byPubkey`, and `attested` (never overwriting an already-assigned handle or owner).
    4. **Tier 2 (unattested chronological fallback)**: replay `handle_claim` / `handle_release` entries chronologically (preserving exact existing first-come, first-served + release + rename semantics for all existing tests and offline/unattested claims), while never assigning a handle already in `attested`, never reassigning an owner already holding a Tier 1 handle, and never letting Tier 2 displace Tier 1.
  - **`planHandleAttestations({ entries, attesterPk, issuers = HANDLE_ISSUERS, state, now = Date.now() })`** returning `{ toPublish, nextState }`:
    - `state` shape: `{ bootstrapped: boolean, firstSeen: Record<string, number> }`, keyed by `${owner}:${claimSig}` for each live `latestSelf` claim (ignoring future entries with `ts > now + MAX_LOG_SKEW_MS`).
    - **Bootstrap** (`!state?.bootstrapped`): set `firstSeen[seenKey] = Math.min(claim.ts, now)` for pre-existing live claims to preserve historical claim ordering; set `nextState.bootstrapped = true`.
    - **Post-bootstrap**: preserve existing `firstSeen[seenKey]` or assign `now` (never trusting back-dated `claim.ts = 1` for `observed_at`).
    - **Pruning**: `nextState.firstSeen` retains only currently live `latestSelf` claims, keeping `attested.json` bounded to active claimants.
    - **Winner selection & anti-backdate**: keep all Tier 1 winners from `foldHandles(entries, [...issuers, attesterPk])`; for unattested handles/owners, replay Tier 2 ordered by `effectiveTs` (`firstSeen` for claims) so an earlier-observed legitimate claim beats a newly injected `ts = 1` claim even before either is attested, while an unclaimed handle claimed with `ts = 1` (`late-unclaimed`) still gets attested with `observed_at = now`.
    - Emit `handle_attest` for every winning `(owner, handle, claim_ts, claim_sig, observed_at)` whose latest `handle_attest` from `attesterPk` does not already match `(handle, claim_sig)`.
    - Emit clearing `handle_attest` (`{ type: "handle_attest", owner, handle: "", claim_ts: 0, claim_sig: "", observed_at: now }`) for any `owner` whose latest `handle_attest` from `attesterPk` has a non-empty `handle` and who no longer wins any handle (release or lost rename), keeping the operation idempotent on subsequent polls.
- Update `ui/src/handles.ts` to re-export `RESERVED_HANDLES`, `HANDLE_ISSUERS`, `normalizeHandle`, `isValidHandle`, `formatHandle`, `foldHandles`, `planHandleAttestations` (plus TypeScript interfaces) from `../../shared/handles.js`.
- Check callers in `ui/src/freenet.ts`: `getHandlesFold()` returns `{ byHandle, byPubkey }` which remains structurally compatible with `{ byHandle, byPubkey, attested }` without requiring changes to `ui/src/freenet.ts`. Existing records (`handle_claim`, `handle_release` without `handle_attest`) stay readable via Tier 2 fallback (`legacy.ts` unchanged; `"log:handles"` remains in `BORN_AFTER_V2`).

### 3. Log fold slot registration (`ui/src/logfold.ts`)
- Add `handle_attest: (b) => norm(b.owner)` to `STATE_SUBJECT` (`ui/src/logfold.ts`), so `stateSlotFor` and `compactLog` retain one slot per `(issuer, owner)` in `"handles"`.
- Re-export `HANDLE_ISSUERS` (and `planHandleAttestations` if useful) from `./handles.ts`.

### 4. Attester oracle & verification (`attester/src/core.js`, `attester/src/main.js`, `attester/README.md`)
- In `attester/src/core.js`:
  - Export `HANDLES_LOG = "handles"`.
  - Export `stateSlotId(type, subject)` using `sha256` (`@noble/hashes/sha2.js`) returning `${type}:${bytesToHex(h.subarray(0, 12))}`, matching `ui/src/logfold.ts` `stateSlot`.
  - Export `signStateEntry(sk, log, app, id, bodyObj, now = Date.now())`: signs a `v: 2` entry under deterministic `id` with 12-bit BLAKE3 PoW when `!log.includes("/") || log.split("/").pop() !== author`.
  - Export `verifyLogEntry(log, app, entry, key = null)`: validates entry field types, key parity (`${author}:${id}`), `MAX_ID` (100), `MAX_BODY` (64 KiB), `v: 2` (lowercase 64-hex author + `LOG_POW_BITS = 12` BLAKE3 PoW for non-owner logs + `logEntryMessage2`) and legacy `v1` (`entry.v == null` + `logEntryMessage`), direct Ed25519 signature, or Viso `Cert` (`wd1.<appPk>.<nonce>`, `connectMessage` across base/no-slash/with-slash variants, and `cert.base` pathname matching `app`).
- In `attester/src/main.js`:
  - Add `"handles"` to `SHARED_LOGS`.
  - Extend `loadState()` / `saveState()` for backward-compatible `attested.json`: default `handles: { bootstrapped: false, firstSeen: {} }` when absent.
  - Implement `handlesPass(api, sk, attesterPk, st)`:
    - Fetch `getEntries(api, HANDLES_LOG)`; if `=== null`, return early so fetch timeouts or missing-contract states do not flip `bootstrapped = true`.
    - Filter entries through `verifyLogEntry(HANDLES_LOG, APP, entry, k)`.
    - Compute `{ toPublish, nextState } = planHandleAttestations(...)`, publish each body via `append(api, HANDLES_LOG, await signStateEntry(sk, HANDLES_LOG, APP, stateSlotId("handle_attest", body.owner), body))`, and persist `st.handles = nextState` when dirty.
  - Invoke `handlesPass(api, sk, attesterPk, st)` in the main poll loop alongside `pass`.
- Update `attester/README.md` to document handle attestation, `HANDLE_ISSUERS` (`shared/protocol.js`), `attested.json` persistence, and `"handles"` sweep coverage.

### 5. User-facing docs & release notes (`ui/src/updates.ts`, `ui/index.html`)
- `ui/src/updates.ts`: add a new entry at top of `UPDATES` dated `2026-12-06` explaining oracle-attested `@handle` protection against back-dated `ts = 1` hijacks, instant fallback when offline/new, and immediate release on rename/release.
- `ui/index.html` (`#guide-modal`): update `<details><summary>🏷️ Radica Handles (@handle) &amp; Contacts</summary>` (pure HTML, no `<input>`, `**bold**`, or backticks so `guide.test.ts` passes) describing observation-time oracle attestation (`handle_attest`) alongside instant claiming and immediate release.

### 6. Content moderation (all 3 layers)
- No new user-generated content creation, publishing, or display surface is introduced: `@handle` claim UI, `RESERVED_HANDLES` / syntax checks, and handle rendering in profiles/Messenger already exist. `handle_attest` entries are system oracle records from `HANDLE_ISSUERS` that only order `@handle` ownership inside `foldHandles` without exposing new UGC or altering existing Layer 1 (`moderation.ts`), Layer 2 (`moderationPolicy.ts` / `isHiddenAuthor` / `reportedBy` / `aiHeldTargets`), or Layer 3 (Report / Hide Author) behavior.

### 7. New `CONTEXT.md` term & verification tests
- Add **Handle attestation** under `## Supporters` in `CONTEXT.md`.
- `ui/tests/handles.test.ts`: preserve all 7 existing tests and add coverage for Tier 1 vs back-dated `ts = 1`, multiple attestations `observed_at` / tie-break ordering, untrusted issuer ignored, rename and `handle_release` immediately freeing handles without waiting for oracle update, replay defense on re-claim (`claim_sig` mismatch), and `planHandleAttestations` (`bootstrap`, `anti-backdate`, `late-unclaimed`, `release`, `pruning`).
- `attester/src/core.test.js`: add coverage for `stateSlotId` parity with `ui/src/logfold.ts` `stateSlot`, `signStateEntry` + `verifyLogEntry` (v2 + PoW, legacy v1, Viso `Cert`, wrong `app` path, tampered body/sig, insufficient PoW, key mismatch), and `foldHandles` round-trip with signed entries.
- Final verification: `npm --prefix attester test`, `npm --prefix ui test` (including `guide.test.ts`), `npm --prefix ui run build`, verify zero `.wasm` diffs, update `CHANGELOG.md` and `README.md`, and close spec + `ISSUES.md`.

## Tasks
- [x] [core] core-1: Centralize `RECEIPT_ISSUERS`, `HANDLE_ISSUERS`, and `MAX_LOG_SKEW_MS` in `shared/protocol.js` (+ `shared/protocol.d.ts`, re-export in `ui/src/supporter.ts`), implement zero-dependency `shared/handles.js` (+ `shared/handles.d.ts`) with two-tier `foldHandles` and `planHandleAttestations`, re-export from `ui/src/handles.ts`, and add `handle_attest: (b) => norm(b.owner)` to `STATE_SUBJECT` in `ui/src/logfold.ts`.
- [x] [core] core-2 (after: core-1): Export `HANDLES_LOG`, `stateSlotId`, `signStateEntry`, and `verifyLogEntry` in `attester/src/core.js`; add `"handles"` to `SHARED_LOGS`, backward-compatible `handles` state persistence in `attested.json`, and `handlesPass` in `attester/src/main.js`; document in `attester/README.md`.
- [x] [ui] ui-1: Add `2026-12-06` release entry in `ui/src/updates.ts` and update `🏷️ Radica Handles (@handle) &amp; Contacts` in `ui/index.html` (`#guide-modal`, HTML-only).
- [x] [test] test-1 (after: core-1): Expand `ui/tests/handles.test.ts` keeping all 7 existing tests and adding Tier 1 vs `ts=1`, multiple attestations tie-break, untrusted issuer ignored, immediate free on rename/release, re-claim replay defense, and `planHandleAttestations` (`bootstrap`, `anti-backdate`, `late-unclaimed`, `release`, `pruning`).
- [x] [test] test-2 (after: core-2): Expand `attester/src/core.test.js` testing `stateSlotId` parity with `logfold.ts`, `signStateEntry` + `verifyLogEntry` (v2/PoW, legacy v1, Viso `Cert`, rejections), and end-to-end signed `foldHandles` round-trip.
- [x] [test] test-3 (after: core-2, ui-1, test-1, test-2): Run `npm --prefix attester test`, `npm --prefix ui test` (verifying `guide.test.ts`), and `npm --prefix ui run build`; verify zero `.wasm` changes; update `CHANGELOG.md` and `README.md`; mark spec and `ISSUES.md` `TASK-060` as `🟢 DONE`.
