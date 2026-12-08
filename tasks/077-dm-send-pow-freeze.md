# TASK-077: DM and Secret Chat sends freeze the page for seconds

## Context & Goal
User measurement (desktop Messenger): after pressing send the text stays in the composer about 5 s in Secret Chats,
3 s in DMs, near instant in private groups. Suspected root cause: `LogStore.appendMany` grinds the log
proof of work synchronously, and `logMsg2` (`ui/src/crypto.ts`) re-hashes the whole body with BLAKE3 on every one of
the ~4k nonce tries. DM bodies carry one copy per device; Secret Chat copies are much larger (ratchet + ML-KEM).
Orchestrator benchmark of hashing a 0.5 / 2 / 20 KB message per try: about 0.2 / 0.6 / 2.8 s.

## Requirements
1. The body is hashed once per entry, not once per nonce. Signed message bytes unchanged (contract compatibility).
2. Fix in the shared place so every caller that grinds benefits; check `attester/` and `shared/` for the same pattern.
3. The bubble and the cleared composer are painted before the grind, if still noticeable after 1.

## Reality check (2026-12-08)
Confirmed. `LogStore.appendMany` grinds with `n => logMsg2(...)`, and `logMsg2` BLAKE3-hashes the body on every call.
Measured with the real `logMsg2` + `powBits`, 4096 tries (the expected count at 12 bits), Node on the dev desktop:

| body | now | body hashed once |
|---|---|---|
| 0.5 KB | 1.4 s | 0.39 s |
| 2 KB | 2.7 s | 0.43 s |
| 8 KB | 6.0 s | 0.34 s |
| 20 KB | 12.4 s | 0.36 s |

- About 0.4 s per entry remains, so requirement 3 applies. A DM send grinds up to 3 entries (`chatAppend`: message + `dm_ref`s).
- The composer is already cleared and the bubble appended before the send (`chatGlue.ts`); the sync grind starts before the browser paints. No page wiring change needed.
- Same pattern in `attester/src/core.js` (`signLogEntryWithId` re-hashes the body per nonce). `shared/protocol.js` already takes the hash: no change.

## Status
🟢 DONE (2026-12-08)

## Plan
- `ui/src/crypto.ts`: add `logMsg2Of(log, author, id, ts, body): (nonce: number) => string`, which hashes the body once. `logMsg2` becomes `logMsg2Of(...)(nonce)` (verify callers in `logStore.ts`, `stateBackup.ts` unchanged).
- `ui/src/logStore.ts` `appendMany`: build `const msgOf = logMsg2Of(...)` per entry and use it for both grind and sign. Before the loop, once per call and only when the log needs PoW: `await new Promise((r) => setTimeout(r, 30))` so the browser paints. Once per call, not per body: hidden tabs throttle timers to 1 s. `save` already re-reads `entries(name)` after the loop, so the extra await loses nothing.
- `attester/src/core.js` `signLogEntryWithId`: hash the body once, grind and sign with `sharedLogEntryMessage2`.
- Data / wire format: signed bytes are identical, no contract change, old records unaffected.
- Moderation: not applicable, no content created or displayed differently.
- `CONTEXT.md`: no new terms.
- Not doing: Web Worker, speeding up the remaining ~100 us per try, `grindNonce` for feed comments/likes (their contract message carries the text itself, so it cannot be pre-hashed).

## Tasks
- [x] [core] core-1: `logMsg2Of` in `ui/src/crypto.ts`; use it plus the single 30 ms paint yield in `ui/src/logStore.ts` `appendMany`.
- [x] [core] core-2: hash the body once in `attester/src/core.js` `signLogEntryWithId`.
- [x] [ui] ui-1: "Fixed: slow message sending" entry at the top of `ui/src/updates.ts` (no Guide change).
- [x] [test] test-1 (after: core-1, core-2, ui-1): in `ui/tests/logStore.test.ts` or `sharedProtocol.test.ts`, `logMsg2Of(...)(n) === logMsg2(..., n)` for a large non-ASCII body, and an appended entry on a PoW log verifies and meets `LOG_POW_BITS`; run `npm test`, `npm run build`, attester tests; `CHANGELOG.md`; close the spec and `ISSUES.md` row.
