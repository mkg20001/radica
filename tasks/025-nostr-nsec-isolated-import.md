# TASK-025: Nostr (`nsec1…`) Isolated Key Derivation for Local Identity Import

## Context & Goal
Radica local identities use a 64-hex Ed25519 seed (`radica_ed25519_seed`), whereas Nostr users hold a secp256k1 private key encoded in BIP-173 Bech32 (`nsec1…`). Importing a raw Nostr key directly is insecure (cross-protocol key reuse) and incompatible (secp256k1 vs. Ed25519). Supporting isolated, domain-separated derivation from `nsec1…` in RAM via HKDF-SHA256 lets Nostr users recover a deterministic Radica identity from their existing Nostr backup without ever storing or transmitting the `nsec`, and without linking their Radica public key to their Nostr `npub`.

## Requirements
1. **Isolated Nostr Derivation (`core-1`: `ui/src/nostrImport.ts`)**:
   - Zero-dependency BIP-173 Bech32 decoder (`decodeBech32`, `convert5To8`), rejecting mixed case, Bech32m, bad checksums, and non-32-byte payloads.
   - `decodeNsec`: requires `hrp === "nsec"` (rejects `npub1…` with a clear error) and validates the 32-byte scalar `1 <= k < SECP256K1_N`.
   - `deriveRadicaSeedFromNostr`: derives a 64-hex Ed25519 seed using `hkdf(sha256, raw, "radica-nostr-import-v1", "radica:identity:ed25519-seed:v1", 32)` and zeroes raw/derived byte buffers in RAM (`fill(0)`).
   - `resolveLocalSeedInput`: accepts both 64-hex seeds (`source: "hex"`) and `nsec1…` keys (`source: "nostr"`).
2. **Client & CLI Integration (`core-2`: `ui/src/whoiam.ts`, `ui/cli/chat.ts`)**:
   - `createLocalIdentity` accepts either a 64-hex seed or `nsec1…` via `resolveLocalSeedInput`.
   - Terminal chat `/import <seed|nsec>` uses `resolveLocalSeedInput` and notifies the user when deriving from Nostr `nsec`.
3. **UI, Guide & Updates (`ui-1`, `ui-2`: `ui/index.html`, `ui/src/main.ts`, `ui/src/updates.ts`)**:
   - Update `#identity-modal` import field label/placeholder/hint and `importKeyBtn` handler (confirmation when replacing an active local identity, clearing the input field immediately, Nostr derivation status feedback).
   - Document `nsec1…` isolated derivation in `#guide-modal` (`🔑 Your identity`) while preserving `#guide-modal` HTML hygiene.
   - Prepend `2026-11-29` release note in `ui/src/updates.ts`.
4. **Tests & Verification (`test-1`, `test-2`)**:
   - Add `ui/tests/nostrImport.test.ts` covering the official NIP-19 test vector, golden HKDF-SHA256 vector, domain separation, case sensitivity, `npub` / bad checksum / Bech32m / invalid scalar rejection, and `resolveLocalSeedInput`.
   - Run `npm test`, `npm run build` in `ui/`, `graphify update .` at repo root, update `CHANGELOG.md` and `README.md`, and close `TASK-025` in spec & `ISSUES.md`.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `ui/src/whoiam.ts:289-293` (`createLocalIdentity`) and `ui/cli/chat.ts:317-324` (`/import`) currently reject anything other than `^[0-9a-f]{64}$`.
2. `ui/index.html:1230-1231` and `ui/src/main.ts:15151-15164` (`#import-key-input` / `importKeyBtn`) accept only 64 hex characters and do not clear the input or warn before overwriting an active local keypair.
3. `@noble/hashes` (`hkdf.js`, `sha2.js`) is already installed in `ui/package.json` (`^2.4.0`), so no new npm dependency is required.

## Plan
1. `[core]` `core-1`: Create `ui/src/nostrImport.ts` with BIP-173 Bech32 decoding, secp256k1 scalar validation, HKDF-SHA256 isolated seed derivation, and `resolveLocalSeedInput`.
2. `[core]` `core-2`: Wire `resolveLocalSeedInput` into `createLocalIdentity` (`ui/src/whoiam.ts`) and `/import` (`ui/cli/chat.ts`).
3. `[ui]` `ui-1`: Update `#identity-modal`, `#guide-modal` in `ui/index.html`, and `importKeyBtn` in `ui/src/main.ts`.
4. `[ui]` `ui-2`: Prepend `2026-11-29` entry in `ui/src/updates.ts`.
5. `[test]` `test-1`: Create `ui/tests/nostrImport.test.ts`.
6. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `README.md`, and mark `TASK-025` `🟢 DONE (2026-11-29)` in spec & `ISSUES.md`.

## Tasks
- [x] [core] core-1: Implement BIP-173 `nsec1…` decoder and HKDF-SHA256 isolated derivation in `ui/src/nostrImport.ts`
- [x] [core] core-2: Wire `resolveLocalSeedInput` into `ui/src/whoiam.ts` and `ui/cli/chat.ts` (after: core-1)
- [x] [ui] ui-1: Update `#identity-modal`, `#guide-modal` in `ui/index.html` and `importKeyBtn` in `ui/src/main.ts` (after: core-2)
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` (after: ui-1)
- [x] [test] test-1: Create `ui/tests/nostrImport.test.ts` (after: core-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` & `README.md`, and close `TASK-025` (after: ui-2, test-1)
