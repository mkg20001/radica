# TASK-113: a call to someone who never wrote back says why it cannot ring

## Context & Goal
Report: calls from one testnet app to the other (A and B on one testnet) never ring. A's call window stays on
"Calling…" until the ring timeout; B shows nothing.

Reproduced (2026-12-15, headless harness, fresh testnet, `ui/testnet/e2e/call-first-contact.mjs`): A writes to B,
B never writes to A, A calls B over libp2p. Both rtc-nodes run, A's window shows "Calling…", B gets no call window
within 90 s. The existing call e2e steps pass because `two-users.mjs` had B write to A earlier.

Cause: by design (TASK-084 "May ring me"): the callee drops an invite silently unless the callee has sent at least one
message in that DM (`freenet.canRingMe`, `calls.ts` `incoming`). Nothing tells the caller, so it looks broken.

Decision (maintainer, 2026-12-15): keep the rule, explain it on the caller's side only, from the caller's own DM
history (no information leaks from the callee).

## Requirements
- Caller side: when the peer has never written to me in our DM (no message with `sender === peer` in my copy of the
  room), pressing a call button warns first: "<name> hasn't written to you yet, so the call can't ring. Ask them to
  reply first." The user can still call anyway (my copy may be incomplete: the peer may have written from another
  device), or cancel.
- When such a call reaches the ring timeout, the caller's window says the same reason instead of a plain timeout.
- Callee side unchanged: still dropped silently.
- Unit tests for the "peer has written to me" check and the warning/timeout wording decision.
- E2E in the headless harness, a new CI step: fresh pair, A writes to B, B silent: A's call shows the warning, and
  calling anyway ends with the reason (B never rings). Then B writes to A, A calls again: B rings, Accept connects
  both, A hangs up. Must fail on the current code (no warning).
- Updates entry, Guide (calls section) mentions the rule, CHANGELOG.

## Status
⚪ TODO
