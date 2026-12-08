# TASK-065: FreePolls inline voting fails with `originator missing contract code/params`

## Context & Goal
Clicking **Vote** on an embedded FreePolls poll card in Radica fails with:
`client error: error while executing operation in the network: originator missing contract code/params for <key>; auto-fetch triggered from ..., client should retry after the local store is primed...`

Two bugs in Radica cause this:
1. `pollNet.get` (`ui/src/main.ts` -> `freenet.appContract(id)`) fetches poll state with `fetchCode = false`, so the local node never caches the contract's WASM code and params before `vote()` sends `UpdateRequest`.
2. In `ui/src/freepolls.ts`, `vote()` computes `key = await pollKey(params)` using Radica's bundled `ui/src/wasm/freepolls.wasm` and passes that `key` to `net.update(key, ...)` even when `key.encode() !== id` (a poll created with another build of FreePolls, e.g. link `#/f/8tUQn72X9jmGAEjp...` while `pollKey(params)` hashes to `BiuUajcrck4C4Z1ELEw1br9xaEHNeiHjhXRAZz1RHPgE`). Updating the wrong instance fails with `originator missing contract code/params` and never reaches the actual poll contract.

## Requirements
- Ensure voting fetches the actual poll contract `id` with `fetchCode = true` before sending the update, so the local node has the contract code and parameters cached.
- Send the vote `UpdateRequest` to the poll's actual `ContractKey` for `id` (with `codePart` extracted from the fetched contract when available), never to a mismatched locally-computed `pollKey(params)` instance.
- Preserve `ante` proof handling for polls created with Radica's `freepolls.wasm`, legacy ante-free polls, and polls created with other FreePolls builds that use `ante` (existing responses carry `ante` or contract rejects for missing `ante`).
- Keep passive feed polling (`fillFreepolls` / `refreshLive`) using `fetchCode = false` so scrolling or background refresh does not download contract WASM on every card.
- Update `ui/src/updates.ts` and `CHANGELOG.md`; add unit tests in `ui/tests/freepolls.test.ts`.

## Status
🟢 DONE (2026-12-07)

## Reality check (2026-12-07)
Confirmed against the current codebase (`ui/src/updates.ts` and `git log` show PRs #501–#504 touched Secret Chat, clock-free `validate_state`, legacy carry-forward, and sidebar slots; nothing for FreePolls voting has shipped):
1. `ui/src/main.ts:5147-5151` defines `pollNet.get = (id) => freenet.appContract(id)`, leaving `fetchCode = false` (default in `ui/src/freenet.ts:779` and `ui/src/network.ts:329`). `PollNet.get` in `ui/src/freepolls.ts:76` does not accept `fetchCode`.
2. `FreenetNetwork.getRaw` (`ui/src/network.ts:308-320`) discards `GetResponse.key` and `GetResponse.contract` and returns only `r.state` (`Uint8Array | null`). Per `@freenetorg/freenet-stdlib` (`dist/src/websocket-interface.d.ts` & `.js`), `GetResponse` exposes `key: ContractKey` (`codePart()` may be 32 bytes or empty `Uint8Array(0)`) and `contract: ContractContainer` (`WasmContractV1T` with `key?.code`, `data?.codeHash`, and `data?.data`).
3. `vote()` (`ui/src/freepolls.ts:157-173`) computes `key = await pollKey(params)` from Radica's bundled `ui/src/wasm/freepolls.wasm` and unconditionally calls `net.update(key, ...)`, even when `key.encode() !== id` — targeting a non-existent or uncached contract instance instead of `id`.
4. `ui/src/freepolls.ts:168` skips `voteProof` whenever `key.encode() !== id`. That breaks polls built with another `freepolls.wasm` version that also enforces `ante` (both existing-`ante` polls and 0-response polls that reject for missing `ante`), whereas legacy ante-free polls must still succeed without `ante`.
5. `ui/src/communitiesRail.ts`, `ui/src/chatGlue.ts`, and `ui/src/messengerChat.ts` only pass `pollNet: PollNet` through to `fillFreepolls` / `createPoll` and need no edits.

Repro (manual & deterministic test):
- Manual: embed or open a FreePolls poll whose instance `id` differs from `pollKey(params)` (or whose contract code is not yet cached on the local node), select an option, and click **Vote** -> `net.get` runs with `fetchCode = false` and `net.update` targets `pollKey(params)` instead of `id`, failing with `originator missing contract code/params`.
- Deterministic unit repro: calling `vote()` (extracted as `submitPollVote`) against a mock `PollNet` where `pollKey(params).encode() !== id` invokes `net.get(id)` without `fetchCode = true` and calls `net.update(mismatchedLocalKey, ...)` instead of `id` (and omits `ante` even when `poll.byKey` has `ante` or `net.update` rejects with missing `ante`).

## Plan
Reuse existing `ui/src/contractKey.ts` (`ContractKey`, Node-testable without Vite `?url` asset imports), `FreenetNetwork.getRaw` / `fetchCode`, `FreenetClient.appContract`, `freepolls.ts` (`PollNet`, `pollKey`, `voteProof`, `parsePoll`), and `main.ts` (`pollNet`).

Files touched (disjoint between `[core]` and `[ui]`):
- `ui/src/contractKey.ts` (`[core]`): add `contractKeyFromGetResponse(r: GetResponse, fallback: ContractKey): ContractKey` checking `r.key.codePart()` (32 bytes), `r.contract?.contract?.key?.code` (32 bytes), `r.contract?.contract?.data?.codeHash` (32 bytes), and `blake3(Uint8Array.from(r.contract.contract.data.data))`, falling back to `r.key` (if 32-byte instance) or `fallback`.
- `ui/src/network.ts` (`[core]`): add `getRawWithKey(key, watch?, urgent?, fetchCode?)` using `contractKeyFromGetResponse`, have `getRaw` delegate to it, and add `getByInstanceWithKey(instance, fetchCode?)`.
- `ui/src/freenet.ts` (`[core]`): add `appContractWithKey(instance, fetchCode = false)` delegating to `this.net.getByInstanceWithKey(instance, fetchCode)`.
- `ui/src/freepolls.ts` (`[core]`):
  - Extend `PollNet`: `get(instance: string, fetchCode?: boolean): Promise<Uint8Array | null>` and optional `getWithKey?(instance: string, fetchCode?: boolean): Promise<{ state: Uint8Array; key: ContractKey } | null>`.
  - Keep `fillFreepolls` and `refreshLive` calling `net.get(id)` (`fetchCode = false`).
  - Export a testable `submitPollVote(...)` (used by `vote()` with injectable `voter` / `localPollKey` / `proof` defaults) that:
    1. Fetches `id` with `fetchCode = true` (`net.getWithKey?.(id, true)` or `net.get(id, true)` fallback) before updating; throws `"Poll not found on the network."` if missing, and parses `latestPoll = parsePoll(fetched.state) ?? poll`.
    2. Selects `targetKey`: prefers `fetched.key` when `fetched.key.encode() === id` and has 32-byte `codePart()`, else `localKey` only when `localKey.encode() === id`, else `fetched.key` (when `encode() === id`) or `ContractKey.fromInstanceId(id)` — never a mismatched `localKey`.
    3. Handles `ante` for all 3 poll kinds:
       - Radica build (`localKey.encode() === id`) or any existing response in `latestPoll.byKey` carries `ante`: use `latestPoll.byKey[me.pk]?.ante || await proof(params, me.pk, step)`.
       - Other build with no `ante` seen in `latestPoll.byKey`: send first without `ante` (preserving legacy ante-free polls); if `net.update` rejects with an ante-required error (`/ante/i`), compute `await proof(params, me.pk, step)` once and retry `net.update` with the same `ts`, `answers_json`, `sig`, and `ante`.
- `ui/src/main.ts` (`[ui]`): update `pollNet` (`get: (id, fetchCode = false) => freenet.appContract(id, fetchCode)` and `getWithKey: (id, fetchCode = false) => freenet.appContractWithKey(id, fetchCode)`).
- `ui/src/updates.ts` (`[ui]`): add `2026-12-07` entry at top of `UPDATES`. (`#guide-modal` in `ui/index.html` already covers FreePolls and needs no new section.)
- `ui/tests/freepolls.test.ts`, `CHANGELOG.md`, `tasks/065-freepolls-vote-missing-code.md`, `ISSUES.md` (`[test]`): unit tests, build/test verification, changelog, and closing status.

Data shape / signed messages: no wire format or signed message changes (`fpr1|...` vote schema unchanged).
Moderation (all 3 layers, `AGENTS.md`): no new UGC surface; polls remain embedded inside feed posts, community threads, and chat messages where Layer 1 (`moderation.ts`), Layer 2 (`isHiddenAuthor`, `reportedBy`, `reportedMediaBy`, `aiHeldTargets`), and Layer 3 (`Report` / `Hide Author`) already apply.
`CONTEXT.md`: no new domain terms needed.

## Tasks
- [x] [core] `ui/src/contractKey.ts`, `ui/src/network.ts`, `ui/src/freenet.ts`, `ui/src/freepolls.ts`: extract full `ContractKey` (including `codePart`) from `GetResponse`, expose `getRawWithKey` / `getByInstanceWithKey` / `appContractWithKey`, fetch poll `id` with `fetchCode = true` in `submitPollVote` (keeping `fillFreepolls` / `refreshLive` at `fetchCode = false`), target `id`'s `ContractKey`, and support Radica-build, legacy ante-free, and other-build `ante` polls.
- [x] [ui] (after: core) `ui/src/main.ts`, `ui/src/updates.ts`: wire `fetchCode` and `getWithKey` in `pollNet`, and add a `2026-12-07` user-facing fix entry at the top of `UPDATES` in `ui/src/updates.ts`.
- [x] [test] (after: core, ui) `ui/tests/freepolls.test.ts`, `CHANGELOG.md`: add unit tests for `contractKeyFromGetResponse`, `fetchCode` separation (vote vs passive polling), targeting `id` over mismatched `pollKey(params)`, and all 3 `ante` flows; run `npm test` and `npm run build`; update `CHANGELOG.md` and close the spec and `ISSUES.md` row.
