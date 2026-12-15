# TASK-113: a call to someone who never wrote back says why it cannot ring

## Reality check (2026-12-15)
Nothing of this shipped (`git log` on `calls.ts` / `callGlue.ts`, no "hasn't written" or `heardFrom` in `ui/src`,
latest `updates.ts` entry is TASK-109). The cause is confirmed in code; the invite reaches B and B drops it:
- A's side: `sendInvite` writes the invite through `freenet.sendCallSignal` (`freenet.ts` ~2836), which awaits
  `logAppend("inbox/<B>")`. A failed append runs the controller's `send` failure path (toast "Could not send the call
  signal" + `close()`, the window goes). In the repro A's window stayed on "Calling…" until the ring timeout, so the
  append succeeded: the invite is in B's inbox log.
- B's side: the call inbox poll (`inboxPollMs`, 10 s) re-reads `inbox/<B>`; `deliverCallSignals` decrypts the sealed
  entry and calls the listener -> `calls.ts` `onSignal` -> `incoming` (~735). The other early returns do not apply:
  the invite is fresh (`INVITE_MAX_AGE_MS` 120 s), not handled yet, libp2p is on and `callCaps()` is non-empty (the
  probe's `callAtoB` sets the switches and waits for rtc-node on both). What is left is `!deps.canRing(s.from)` ->
  `freenet.canRingMe(A)`: B's copy of `freenet_chat_<roomId>` holds only Alice's message, no `sender === B`, so
  `incoming` returns before any host op: no call window, no reply. The same setup rings once B has written
  (`e2e-call` after `two-users.mjs`), which the regression e2e's second half repeats on one pair.

Two points the plan settles (no product change, the maintainer's decision stands):
- **"The caller's window says the reason"**: on a ring timeout the page sends `op:"end"` and the call window shows
  "Call ended" and is destroyed within `CLOSE_GRACE` (1 s, TASK-103 window release); the timeout text today is the
  page toast (`deps.notify` -> `showToast`, "No answer from <name>"). The reason goes where that timeout text goes:
  the toast, shown longer (10 s). The call window itself is not changed (no host / Android change: `op:"end"` has no
  text field and the window closes at once anyway).
- **Which pair in CI**: every harness step after `e2e-signin` reuses the testnet (`ciE2e.test.ts`: only the first
  harness step is `--fresh`), and by the call steps Alice and Bob have written to each other. The new step keeps the
  rule: A stays **Alice**, B switches to **Carol (testnet)** (seed: no DMs at all; Carol follows Alice and commented
  on `alice-1`, so each finds the other). Alice and Carol never write to each other in any earlier step. On a reused
  testnet where this step already ran, the pair is used up: the script then `skip`s with the reason (run from
  `e2e-signin` or with `--fresh`). B goes back to Bob through the switch-aware `signInViaMock` of any later step.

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
🟢 DONE (2026-12-15)

## Plan
Reuse: `createCallController` deps and its `text()` wording table and `expire()` (`calls.ts`), `canRingMe` and the
DM room copy `freenet_chat_<getRoomId(me, peer)>` (`freenet.ts`), `startCall` / `enableCalls` and `confirmDialog`
(`callGlue.ts`, `dialogs.ts`: `okLabel`, `cancelLabel`, `[data-dialog-ok]` / `[data-dialog-cancel]`,
`.app-dialog-message`), `showToast(text, "info", duration)`. E2E: `lib.mjs` (`signInViaMock`, `openDm`, `sendDm`,
`waitForDm`, `callAtoB`, `hangUp`, `skip`), `ci-e2e-lib.mjs` `STEPS` / `CALL_STEPS`.

Files:
- `ui/src/calls.ts` [core]
  - `hasMessageFrom(messages: readonly { sender?: string }[], who: string): boolean`, pure: one message with
    `sender === who` (empty `who` -> false). The one rule both sides use.
  - `unheardCallText(name: string): string` = `` `${name} hasn't written to you yet, so the call can't ring. Ask them
    to reply first.` `` (exported: the confirm and the timeout notice say the same).
  - `CallControllerDeps.heardFrom?(peer): boolean` (absent = heard: today's behaviour, existing tests unchanged);
    `notify(text, long?: boolean)`.
  - `Current.unheard: boolean`, set once in `start()` from `!deps.heardFrom(peer)` (a reply arriving mid-ring does
    not change it: the invite was already dropped on the other side).
  - `expire(c, "timeout")` for `role === "caller"` with `c.unheard && !c.setup` -> `deps.notify(unheardCallText(name),
    true)` instead of "No answer from <name>" (a callee that sent `setup` did ring). Everything else as today: the
    `hangup`/`timeout` signal, `close()`, callee side untouched (still a silent drop in `incoming`).
- `ui/src/freenet.ts` [core]: `hasHeardFrom(peer): boolean` (my copy of the DM room has a message from `peer`; false
  without `me`, for `me`, or an empty peer) and `canRingMe` rewritten on `hasMessageFrom` (same result).
- `ui/src/callGlue.ts` [core]: `startCall(peer, media)`: first, when `!freenet.hasHeardFrom(peer)`,
  `confirmDialog(unheardCallText(deps.peerName(peer)), { okLabel: "Call anyway", cancelLabel: "Cancel" })`; Cancel
  -> return, nothing changes. Before the "enable calls" prompt, so a cancel never turns a setting on. Controller deps
  get `heardFrom: (p) => freenet.hasHeardFrom(p)` and `notify: (text, long) => showToast(text, "info", long ?
  10_000 : undefined)`.
- `ui/src/updates.ts`, `ui/index.html` [ui]: Updates entry; Guide "Voice and video calls", paragraph **Who can ring
  you**: add the caller side (the warning, **Call anyway**, the timeout notice).
- `ui/tests/calls.test.ts`, `ui/testnet/e2e/{lib,call-first-contact}.mjs`, `ui/scripts/ci-e2e-lib.mjs`,
  `ui/tests/ciE2e.test.ts`, `CHANGELOG.md`, `README.md` [test].

Data / wire: none. No call signal, signed message, contract, storage key or host message change; nothing for
`legacy.ts`. The check reads only the caller's own local DM copy: nothing about the callee leaks, and an older
callee behaves the same.

Moderation (AGENTS.md): no new user content; the three layers are unchanged. A hidden or blocked peer still cannot
ring me (`canRingMe` keeps those checks); the call window keeps Report and Hide Author. The warning shows the
peer's name through `deps.peerName` (masked as the reader asked).

Known limits (written in the Guide line, not fixed): my copy can miss the peer's message (another device, a
disappearing-message timer that removed it): the warning then shows wrongly, and **Call anyway** covers it. The
same holds for the callee's rule (an expired own message stops ringing); out of scope.

CONTEXT.md terms: **Ring rule**, **Unheard call** (added under Calls).

Risks:
- The persona switch in the harness (Identity sign-out, then the Mock Viso) is new to `lib.mjs`; a later step's
  `signInViaMock(B, "Bob (testnet)")` must switch back, or local `--only` reruns of the call steps hang on the
  guest banner.
- CI time: the step waits out the 60 s ring timeout plus the second call; the workflow's `ci:e2e` bound is 60 min.
  Best-effort like the other call steps (rtc-node is downloaded), `RADICA_E2E_CALL_REQUIRED=1` makes it required.
- Messages in the e2e: no long digit runs (the payment-card moderation confirm), the first DM at least 5 s after
  B's sign-in (`two-users.mjs`).

## Tasks
- [x] [core] core-1: `ui/src/calls.ts`: `hasMessageFrom`, `unheardCallText`, deps `heardFrom?` and `notify(text,
  long?)`, `Current.unheard` set in `start()`, caller ring timeout says `unheardCallText` (long) when unheard and no
  `setup`. Doc comments; no other behaviour change.
- [x] [core] core-2 (after: core-1): `ui/src/freenet.ts`: `hasHeardFrom(peer)`; `canRingMe` on `hasMessageFrom`.
  > note (2026-12-15, builder): `dmCopy(peer)` now returns [] when the stored DM room is corrupt JSON (`readJson` throws), so `hasHeardFrom` / `canRingMe` cannot throw; `readJson` unchanged for other callers.
- [x] [core] core-3 (after: core-1, core-2): `ui/src/callGlue.ts`: the warning confirm in `startCall` before
  `enableCalls` (Call anyway / Cancel); `heardFrom` and the long `notify` (10 s toast) in the controller deps.
- [x] [ui] ui-1 (after: core-1, for the wording): `ui/src/updates.ts`: entry 2026-12-15 at the top: calling someone
  who has not written to you yet now warns first (they can only be rung by people they wrote to), **Call anyway**
  still calls, and an unanswered such call says why instead of "No answer".
- [x] [ui] ui-2: `ui/index.html` `#guide-modal`, calls `<details>`, **Who can ring you**: one or two sentences for the
  caller side, with the text of the warning, **Call anyway**, the timeout notice, and that the check uses only your
  own copy of the conversation (a reply from another device may be missing).
- [x] [test] test-1 (after: core-1): `ui/tests/calls.test.ts`: `hasMessageFrom` (empty, other senders only, peer
  present, empty `who`); `unheardCallText` wording; rig with `heardFrom: () => false`: offer, invite, tick
  `RING_TIMEOUT_MS` -> note is `unheardCallText("Bob")` with `long`, signal `hangup:timeout`; heard (and no
  `heardFrom` dep) -> "No answer from Bob"; unheard but a `setup` signal came -> plain text; unheard callee
  timeout ("Missed call") unchanged; `canRing` false still drops an invite silently.
  > done 2026-12-15: 9 tests "calls 113" in `ui/tests/calls.test.ts` (also `freenet.hasHeardFrom` on the real client
  > and the `startCall` glue: warning text/labels, Cancel starts and enables nothing, Call anyway -> enable prompt ->
  > window, unheard timeout toast stays 10 s, heard / signed out -> no warning). `npm test` 1631/1631, build ok.
- [x] [test] test-2: `ui/testnet/e2e/lib.mjs`: `signOut(h, w)` (Identity -> Viso sign-out, until the guest banner);
  `signInViaMock` signs out first when signed in as another persona; split `callAtoB` into `libp2pCallsReady(h)`
  (switches + rtc-node on both, skip as today) and `ringAndConnect(h, { bPeer, aPeer })` (A calls the peer named
  `bPeer`, B rings, Accept, Connected, hang up), `callAtoB` = both with Bob, unchanged for the other scripts.
  > done 2026-12-15: harness `--fresh --b --no-fedlink`, B Bob -> Carol -> Bob, Bob writes to Alice, `callAtoB`
  > (rings in 0.4 s, Connected, hung up): exit 0. `openIdentityTab(h, p, w, tab)` added (`openFediverseTab` wraps it).
  > blocker for test-3 / test-4 (desktop host bug, not lib.mjs): Sign Out does not stick when the session was
  > restored at app launch. `apps/desktop/src/web.rs` ~822 seeds `__radicaNative.getAll()` with the storage file
  > read once at startup; Sign Out's `restart()` reloads the page in the same process, `getAll()` returns that
  > launch-time blob with the old `radica_session`, B comes back as Bob (`signOut`: "guest banner after signing out
  > Bob (testnet): timed out after 90 s"). Fresh-launch sessions switch fine. Every CI step after `e2e-signin`
  > restarts the app with a stored session, so `e2e-call-first-contact` (Bob -> Carol) and the next step's
  > Carol -> Bob hit it. Needs a [core] fix (e.g. `setAll` keeps `initial` for later reloads of the init script).
  > fixed by TASK-114 (2026-12-15): a page load reads the storage file as it is now (`storage-read` IPC).
- [x] [test] test-3 (after: core-3, test-2): `ui/testnet/e2e/call-first-contact.mjs` as the regression e2e: A Alice,
  B Carol; `skip` if A already lists a conversation with Carol (pair used up); A writes to Carol (>= 5 s after B's
  sign-in), B gets it live and stays silent; `libp2pCallsReady`; A presses Voice call -> the dialog shows
  `unheardCallText("Carol (testnet)")` (fails on today's code: no dialog, the window opens); Cancel -> no A-call
  window within 5 s; again, **Call anyway** -> A-call "Calling…", no B-call window during the ring, then A's
  `#toast-status` shows the reason (poll fast, 10 s toast) and A-call ends or closes; B writes to Alice, A gets it
  live; A calls: no dialog within 3 s, `ringAndConnect` with Carol, A hangs up. Header comment with the command.
  > done 2026-12-15: as planned, with calls turned on (`libp2pCallsReady`) before Alice's first message: without it the
  > first DM never reaches Carol live (found here, not a TASK-113 bug: the seeded Carol has no `inbox/<Carol>` contract
  > until someone writes to it, the inbox subscription made at her sign-in never fires, and `waitForDm` only finds the
  > message after reopening a conversation she does not have yet; Carol -> Alice arrives live, Alice -> Carol only after
  > reopening). With calls on, the 10 s call inbox poll reads it. Needs its own spec (live DMs to a fresh inbox).
  > Window list reads retry xdotool's BadWindow (A's call window closing while listed).
- [x] [test] test-4 (after: test-3): `ui/scripts/ci-e2e-lib.mjs`: step `e2e-call-first-contact` after
  `e2e-call-hangup` (`--b`, `--no-fedlink`, no `--fresh`, best-effort, ~15 min, in `CALL_STEPS` and its doc
  comment); `ui/tests/ciE2e.test.ts` expectations (best-effort list, `CALL_STEPS`, harness order, script path).
- [x] [test] test-5 (after: all): `npm test`, `npm run build`; run the e2e in the harness alone (`--fresh --b
  --no-fedlink`) and in sequence (`npm run ci:e2e -- --only e2e-signin,e2e-two-users,e2e-call,e2e-call-first-contact`
  with your own `RADICA_HARNESS_PORT`), then `e2e-call` again after it (B back to Bob); check the AGENTS.md rules;
  `CHANGELOG.md` FIX entry; `README.md` calls bullet ("only people you have written to can ring you": add that the
  caller is warned); close the spec and its `ISSUES.md` row.
  > done 2026-12-15: `npm test` 1631/1631, `npm run build` ok. E2E alone (`--fresh --b --no-fedlink`, port 7630):
  > pre-fix (`8c340480` calls/freenet/callGlue) fails "A: no warning dialog within 10 s after Voice call to Carol
  > (testnet) (A-call opened ("Calling…"))" (run 20261215-062753); HEAD passes: exact warning, Cancel no window,
  > Call anyway -> toast after 60.2 s, B never rang, after Carol's reply B rings in 0.6 s, Connected, hung up (run
  > 20261215-062455). `ci:e2e --only e2e-signin,e2e-two-users,e2e-call,e2e-call-first-contact` with
  > `RADICA_E2E_CALL_REQUIRED=1`: 4 passed (B Bob -> Carol); `e2e-call` alone after it: passed (B Carol -> Bob, rings
  > 0.4 s). AGENTS.md: updates.ts entry, Guide "Who can ring you", CONTEXT.md terms, no new user content (moderation
  > layers unchanged, call window keeps Report / Hide Author, seen in the screenshots). CHANGELOG FIX, README calls
  > bullet and ci:e2e step lists.
