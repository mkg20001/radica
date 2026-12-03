# TASK-054: Support page lists Viso PoH

## Context & Goal
The maintainer also runs Viso PoH, which makes the anonymous zero-knowledge proofs behind the Verified GitHub / Verified Google badges. The Support page cost list (TASK-052, `supportPageHtml()` in `ui/src/ecosystem.ts`) did not mention it.

## Requirements
- Add Viso PoH to "Where the money goes", plain words, no amounts.
- `ui/tests/ecosystem.test.ts` checks it. `npm test`, `npm run build`.

## Status
🟢 DONE (2026-12-03)
