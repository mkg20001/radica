# TASK-130: First DM sometimes arrives only after reopening the chat

## Context & Goal
In CI's headless e2e, the first direct message between two apps sometimes never shows live on the receiver: it shows
only after the receiver reopens the conversation (the node holds it; a read finds it). Intermittent, on `master` too.
A first DM that does not show until the chat is reopened is the bug users would see as "the message never came".
Goal: find the cause and make the first DM arrive live every time.

## Evidence (2026-12-18, coordinator)
- Error, same text in both tests: `B: "<text>" did not arrive live (only after reopening the chat)`
  (`ui/testnet/e2e/lib.mjs` `waitForDm`: not in B's page within 60 s on the chats list, found after `openConversation`).
- `e2e-call-first-contact` (best-effort, so the job stays green) failed this way on 19db12d0 and 675a5021
  (2026-12-17, PR runs) and on `master` 47123336 twice (workflow_dispatch runs 50286174928, 50289320386).
  Earlier runs (8b2ff36d, 9d98c86c, 8806a07f) skipped it before the DM step (rtc-node not running), so whether
  it is new is unknown.
- `e2e-two-users` (required) failed this way twice on PR scobru/radica#567 (run 50280620748, attempts 1 and 2; that
  PR changes no app code) and passed on `master` in both dispatch runs (live in 1.7 s, as in every earlier run).
- `e2e-dm-first-contact` (first DM to someone nobody wrote to) passed in every run above.
- Not read: the runner and node logs (`runner-a.log`, `runner-b.log`, node `logs/`) are in the run artifacts
  (`e2e-<run>-<attempt>`), which this session's network cannot download; the nix flake inputs cannot be fetched
  here either, so the harness could not be run locally in this session.

## Related
- TASK-093 "Reality check: live DMs" (explicit `SubscribeRequest`, CONTEXT **Live subscription**; `dm_ref` wake-up,
  CONTEXT **Conversation wake-up**), TASK-113 (call to someone who never wrote), TASK-115 (**Own inbox poll**).
- Landed since the last all-green runs: TASK-126 (`feedStore.ts` `peerPosts`), TASK-127 (own feed save race,
  d5629ec5), TASK-128 (link preview).

## Requirements
- Reality check reproduces it (headless harness only: port 7520 or an own `RADICA_HARNESS_PORT`, never 7509/7510 or
  `.testnet/`), or reads the cause from the failing runs' logs, and names it.
- Fix the cause in the shared code path; no longer timeouts, no retry loops in the tests to hide it.
- Proof: `e2e-two-users` and `e2e-call-first-contact` get the first DM live in repeated harness runs; a unit test for
  the fixed logic; `npm test`, `npm run build`.

## Status
🔴 OPEN
