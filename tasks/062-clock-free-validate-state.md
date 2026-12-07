# TASK-062: validate_state must not depend on the node clock

## Reality check (2026-12-07)
- **Bug confirmed.** `contract/src/lib.rs` `validate_state` sets `Owner.now = now_ms()`; `log-contract/src/lib.rs` `validate_state` calls `merge_at(.., now_ms())`. `merge` skips others' records dated past `now + MAX_SKEW_MS`, so `canon != state` -> `Invalid` on a slow node.
- **First PUT runs `validate_state` only** (freenet-core v0.2.173, `contract/executor/runtime/contract_ops.rs`). `perform_contract_put`: contract not local -> `verify_and_store_contract` -> `validate_state`, bytes stored as sent. Contract already local -> `update_state` merge. An incoming full state on the merge path is validated, then merged.
- **Pending changes beyond the source.** Since the committed wasm: `contract/src` only gained a test; `log-contract/src` is unchanged; both `Cargo.lock` files moved (599965aa: blake3 1.8.7 -> 1.8.9, serde_with 3.24 -> 3.25, others).
- **Not reproducible.** Committed wasm was built on Linux (`/root/.cargo`, rustc `0ef1bc38`). Local is Windows rustc 1.99.0 (`b940084d`). Unmodified source builds `--locked` here to 377171 B (feed, committed 375911) and 268504 B (log, committed 265743). A plain local build also **embeds `C:\Users\<name>` in the wasm**: remap paths.
- **Web container address** `Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw` = BLAKE3(BLAKE3(`website_contract.wasm` bundled inside `fdev`) || verifying key of `website-keys/radica.toml` in the user config dir). `fdev website list` (fdev 0.3.335) prints exactly that for `radica`. Neither input is in the repo; no root cargo workspace; `contract/` and `log-contract/` are standalone crates. Nothing here touches it. A different `fdev` at publish time could.
- **Hash places:** `ui/src/legacy.ts`; `ui/index.html` guide (`guide.test.ts`). Attester and bridge-matrix hash the wasm files at start (Dockerfiles copy them): redeploy. `ui/dist-cli` embeds the wasm: rebuild. Android, desktop, `shared/` hold no contract hash (they hold the web address, unchanged).
- **The existing migration is not complete.** Four gaps:
  1. `canHaveLegacy` skips `log:handles` and `log:mailbox/*` ("born after v2"). After this re-key their data sits under `1435c72b`, so clients would never read it. All handles and mail sync logs lost.
  2. `OWNED_LOGS` in `attester/src/main.js` lacks `mailbox`.
  3. `sweep` and `fromLegacy` skip a contract that already holds anything under the new code (client exception: `inbox/`, `dm/`). One early write (attester receipt, bridge message, a client whose legacy lookup timed out) hides the whole old log or feed.
  4. `handlesPass` could attest over a partly carried `handles` log and give a taken handle to a new claimant.

## Requirements
- State validity is a pure function of parameters and state bytes, in both contracts.
- Keep the change minimal. Decide, with reasons, whether `update_state` keeps holding back future-dated entries by others.
- Rust tests: the same state is valid whatever the clock.
- Rebuild `contract.wasm` and `log.wasm`, roll `ui/src/legacy.ts` (CURRENT / LEGACY), and confirm the migration (client + `attester/src/sweep.js`) carries every feed and log, shared and per-user, to the new keys. List anything it would lose.
- `media.wasm` and the delegate must not change.
- **The Radica web container address must NOT change** (maintainer, hard requirement): no change to the web container wasm, its parameters or the publishing key.
- Nothing is published to the network in this task.

## Status
🟢 DONE (2026-12-07)

## Plan

### Contracts
- Feed `validate_state`: use `Owner::from_params(..)` as is (`now = u64::MAX / 2`). Log `validate_state`: call `merge(..)` instead of `merge_at(.., now_ms())`. Fix the doc comments. No state, delta or signature change; old records stay readable.
- `update_state` **keeps** holding back future-dated records: it protects the newest-first eviction rank and is not a validity rule.
- **What a first PUT can then do:** any node that does not hold the contract yet (first PUT, or first copy fetched) stores others' future-dated records. A node that already holds it drops them on merge. So replicas can differ until the records' time comes, and the early holders never drop them. They outrank real records in eviction: with about 10,000 cheap-PoW entries a racer can crowd a new chat or owned log on those nodes, or fill a shared log so it refuses writes. The re-key makes every key new, so the window is open once for all of them. Accepted: the same flood works today with present-dated entries.

### Build
- `RUSTFLAGS="--remap-path-prefix $USERPROFILE=/root"`, `cargo build --locked --release --target wasm32-unknown-unknown` for `contract/` and `log-contract/` only. Copy those two files to `ui/src/wasm/`. Do not run `build:contract` and copy the rest.
- Toolchain: local rustc 1.99.0 with the current lockfiles. Wasm differs by more than the two lines (toolchain, dependency patches); the re-key happens either way. Record the rustc version in the `legacy.ts` comment.

### Migration
- `legacy.ts`: old `e2809fda..` and `1435c72b..` to the front of `LEGACY`. Replace `canHaveLegacy(id)` with `legacyFor(id): string[]`: `LEGACY[kind]`, except `handles` and `mailbox/*`, which get the log list only down to and including `1435c72b..`.
- `network.ts`: `legacy()` iterates `legacyFor(id)`; `getText` calls `fromLegacy` for every contract that already has state, not only inbox and DM (once per contract per generation; merge is a union).
- `sweep.js`: drop the "already under current code" check; PUT the old state regardless (the node merges it). Remove the now unused current-code lookup in `main.js`.
- `main.js`: add `mailbox` to `OWNED_LOGS`; skip `handlesPass` while sweeping is on and `log:handles` is not yet settled.

### Would still be lost (once the network drops the old copy)
- `dm/`, `room/`, `community-chat/` logs that no member opens after the update (never swept).
- Feeds and owned logs of personas not in `directory` that nobody opens.
- Writes to old keys by stale tabs, old CLI builds or not-yet-redeployed attester / bridge, after that contract was already carried.
- Contracts whose old copy times out three times in the sweep and that nobody opens.

### Release (maintainer, not part of this task)
Redeploy attester and bridge-matrix together with the web publish. Before publishing, `fdev website list` must show `radica  Ex88TLL4...`; use `freenet:update`, never `fdev website init` or `--contract-wasm`.

### Moderation
No new user content surface; the three layers are untouched.

### Terms
`CONTEXT.md`: Clock-free validity, Contract generation.

## Tasks
- [x] [core] core-1: `contract/src/lib.rs`, `log-contract/src/lib.rs`: clock-free `validate_state` plus one Rust test each: others' record dated `1 << 60` is `Valid` through `validate_state`, and `merge` with a real `now` still drops it.
- [x] [core] core-2 (after: core-1): build as in Plan, replace `ui/src/wasm/{contract,log}.wasm`, check neither contains the user home path.
- [x] [core] core-3 (after: core-2): `ui/src/legacy.ts` roll and `legacyFor`; `ui/src/network.ts` changes; update `ui/tests/legacy.test.ts` for `legacyFor`.
- [x] [core] core-4: `attester/src/sweep.js`, `attester/src/main.js` changes; `attester/src/sweep.test.js` case: an id with state under both codes is still PUT.
- [x] [ui] ui-1 (after: core-2): `ui/index.html` guide hashes (Social, Log); `ui/src/updates.ts` entry (contracts re-keyed; open your chats and rooms once so they carry over).
  > note (builder): feed `1de9075bc1c26691d00dccfc15bccb11a8a6aea13424d2eab1de835b6a581bce`, log `8fcda219199793fe05925782cd973175af513834eb5b7d18f39dfe81b5508458`. `guide.test.ts` fails until the guide has them.
- [x] [test] test-1 (after: core-1..4, ui-1): `cargo test` for both contracts; `npm test` and attester tests; `npm run build`; `npm --prefix ui run cli:build`.
- [x] [test] test-2: `ui/tests/legacy.test.ts` asserts `legacyFor` for `log:handles`, `log:mailbox/x` (includes `1435c72b..`) and a feed.
- [x] [test] test-3 (web address unchanged): `fdev website list` prints `radica  Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw`, equal to `RADICA_APP_PATH` in `ui/src/whoiam.ts`; `git diff master --stat` shows no change to `package.json` publish scripts, `ui/scripts/`, `whoiam.ts`, `media.wasm`, `delegate/` or other wasm. Read-only: do not publish and do not open the key file.
- [x] [test] test-4: `CHANGELOG.md` entry, rules check, close the spec.
  > note (tester): cargo 16 + 10 pass, ui 838/838, build and cli:build pass, attester 45/55. The 10 are local environment, in files this task does not change: 9 `start.test.js` (CRLF checkout of `start.sh`), 1 needs `donate-app/node_modules/ethers`.
