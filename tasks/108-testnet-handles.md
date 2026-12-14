# TASK-108: Testnet personas claim their @handles

## Context & Goal
On the testnet, a signed-in persona's handle shows as `@G1Fs7bdv68...` (the shortened persona key): the seed claims
no Radica @handle, so every persona falls back to its key. The seed should claim `@alice`, `@bob`, `@carol`, `@dave`.

## Requirements
1. Phase 1 of each persona claims the handle equal to its id (`{ kind: "handle" }`), after profile and hello; skipped when already held.
2. `validatePersonas` refuses a persona id that is not a claimable handle (format, reserved).
3. The headless sign-in e2e checks that Alice's sidebar shows `@alice`.

## Reality check
Reproduced: maintainer's screenshot (2026-12-14), sidebar `@G1Fs7bdv68...`; `testnet/seedPlan.ts` has no handle action; `freenet.handleOf` → null, so `main.ts` shows `@<shortened persona>`. Unattested claims resolve as tier 2 (`shared/handles.js`), so no attester is needed.

## Tasks
- [x] [core] `seedPlan.ts` handle action + validation; `seedWorker.ts` claims via `freenet.claimHandle`
- [x] [test] `testnetSeed.test.ts` (failing first); `signin-alice.mjs` waits for `@alice`; e2e run
- [x] [ui] none (the sidebar already shows a held handle); `CONTEXT.md` test personas

## Status
DONE (2026-12-14)
