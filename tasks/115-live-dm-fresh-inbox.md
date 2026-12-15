# TASK-115: a first direct message to someone with no inbox yet does not arrive live

## Reality check (2026-12-15)
Confirmed in code; the suspicion holds, with one correction: no subscription is made at sign-in at all.
- `FreenetClient.connect()` (`ui/src/freenet.ts`) reads `inbox/<me>` once (`refreshLog(..., true)`). For a persona
  nobody has written to the contract does not exist: `Network.getText` (`ui/src/network.ts`) gets "missing contract" (or a
  timeout) and returns null, and sends **no** Subscribe ("nothing published yet: nothing to subscribe to",
  `if (r.state.length) this.subscribe(...)`). `liveAge("log:inbox/<me>")` stays null. This is by design and already
  pinned by `ui/tests/networkSubscribe.test.ts` "a missing contract: no Subscribe, not live": a missing contract cannot
  be subscribed to.
- When Alice's first DM PUTs `inbox/<Carol>` (`logAppend` of a `dm_ref`, `network.push` -> PutRequest with subscribe), only
  Alice's node subscribes. Carol's app is never told.
- Nothing re-reads it on a schedule. The only later reads are unforced `refreshLog("inbox/<me>")` calls inside
  `getChatPeers` / `getNotifications` / `getChatMessages`, which run when something re-renders, throttled by
  `shouldFetch` to once per `REFRESH_EVERY_MS` (60 s). With the chat on screen feeds are paused, so on a quiet testnet
  nothing re-renders: the message appears only when Carol reopens a conversation, and a first contact has none to open.
- Why replies work: Alice's own inbox exists, because sending writes a `dm_ref` to her own inbox too (`freenet.ts`
  ~2090), and her own PUT made her node subscribe. Carol writing her first message does the same for Carol, so after that
  everything is live.
- Why calls hid it: with calls on, `callGlue.ts` forces `refreshLog("inbox/<me>", true, true)` every 10 s
  (`inboxPollMs`, TASK-088). The first such read after the contract exists answers with state, which subscribes. With
  calls off there is no poll.
- Second, smaller gap: an empty inbox at sign-in never reaches `applyLog` (`LogStore.take` returns early on "same"), so
  `dmRefSeeded` stays false. The first `dm_ref` that arrives later is then treated as the sign-in seed and its `dm/`
  read is unforced (`refreshLog(dm/<id>, false, false)`). That is skipped if this `dm/` log was read in the last 60 s
  (Carol opened the empty conversation with Alice first).

Reproduction: `npm run app:testnet-headless -- --fresh --b --no-fedlink` with your own `RADICA_HARNESS_PORT`, A signs in
as Alice, B as Dave (seeded, nobody writes to him, calls off by default), A opens a DM to Dave and writes 5 s after B's
sign-in, and B's chat list stays without the message for 60 s (`waitForDm` returns "after reopening the chat" or
throws). test-3 below is that script; run on the code before the fix, it is the failing reproduction. Not run by the
architect (the cause is read from code; `call-first-contact.mjs` lines 84-87 record the same observation by
TASK-113's tester).

## Context & Goal
Seen by TASK-113's tester (2026-12-15, headless harness, pre-fix and fixed code alike): Alice's first DM to Carol
(seeded persona, nobody had written to her) never shows on Carol's side while her app runs; Carol -> Alice arrives
live. Carol only sees it after reopening the conversation, which a first contact has no way to do. Suspected, not
confirmed in code: `inbox/<Carol>` does not exist until the first write, and the subscription made at her sign-in
never fires for a contract created later. Call invites use the same inbox; with calls on, the callee re-reads it every
10 s (TASK-088), which hides it for calls (TASK-113's e2e turns calls on before the first DM for that reason).

Goal: a first DM to a fresh inbox shows live on the recipient's side.

## Requirements
- Architect's reality check reproduces it (steps or a failing e2e) and confirms the cause.
- Fix, unit tests, harness e2e (first DM to a persona nobody wrote to, calls off, arrives live).

## Status
🟢 DONE (2026-12-15)

## Plan
Smallest fix: re-read my own inbox, forced, every 10 s while it is not live (no Subscribe went out for it on this
socket), and stop once it is. The first read that finds the contract answers with state, which sends the Subscribe
(existing `Network.getText` path), so `liveAge` becomes non-null and the poll ends. After a socket drop `live` is
cleared and the poll restarts until `resubscribe()` has subscribed again. Cost: one GET per 10 s only for a persona
whose inbox does not exist yet (or for a moment after a reconnect), zero otherwise. No wire format, contract or stored
data changes; nothing for `legacy.ts`.

Reuse:
- `ui/src/refresh.ts` (`shouldFetch`, `REFRESH_EVERY_MS`): add the pure poll rule next to them.
- `Network.liveAge` (`network.ts`) as the "is it live" signal; `LogStore.refresh` (`logStore.ts`) for the forced read.
- The TASK-088 call poll (`inboxPollMs` in `calls.ts`, timer in `callGlue.ts`) stays as is. With calls on and the
  inbox not live both may read within one 10 s window, only until the inbox exists.
- The timer pattern of `helloTimer` in `freenet.ts` (one interval, cleared and restarted).

Files touched:
- `ui/src/refresh.ts` [core]: `OWN_INBOX_POLL_MS = 10_000`, `OWN_INBOX_HIDDEN_POLL_MS = REFRESH_EVERY_MS`, and
  `ownInboxPollDue(s: { now: number; lastPoll: number; liveAge: number | null; visible: boolean }): boolean`. False
  while `liveAge !== null`; otherwise `now - lastPoll >= (visible ? OWN_INBOX_POLL_MS : OWN_INBOX_HIDDEN_POLL_MS) - 1000`
  (the same 1 s slack as `callGlue.ts`).
- `ui/src/freenet.ts` [core]: a private `ownInboxTimer` (2 s tick), started once in `connect()` (idempotent, also for
  `chatOnly`, the terminal chat needs it as much). Each tick: if `this.me && this.isConnected && ownInboxPollDue({ now,
  lastPoll, liveAge: this.net.liveAge(`log:inbox/${this.me}`), visible: !globalThis.document?.hidden })` then
  `lastPoll = now` and `void this.refreshLog(`inbox/${this.me}`, true, true)`. `lastPoll` reset to 0 in `setIdentity` when
  the persona changes. `document` read through `globalThis` (Node has none). Second fix: in the `LogStore` `onLoaded`
  hook, `if (name === `inbox/${this.me}`) this.dmRefSeeded = true`, so an inbox that loaded empty counts as seeded and a
  later first `dm_ref` forces its `dm/` read.
- `ui/src/updates.ts` [ui]: entry for the fix.
- Tests and e2e [test]: `ui/tests/refresh.test.ts`, `ui/tests/networkSubscribe.test.ts`,
  `ui/testnet/e2e/dm-first-contact.mjs` (new), `ui/testnet/e2e/call-first-contact.mjs`, `ui/scripts/ci-e2e-lib.mjs`,
  `ui/tests/ciE2e.test.ts`, `CHANGELOG.md`.
- `CONTEXT.md` (architect, done): **Own inbox poll** under "Network reads".

Moderation (3 layers): no new content type and no new display path. The message reaches the same `applyLog` /
`applyDm` / chat list as every DM: blocked senders are dropped there, the chat list and preview keep their existing
hidden-author, AI hold, `maskProfanity` filtering and Report / Hide Author actions. Nothing to add; the tester checks
that the e2e message shows through the normal chat list.

Docs: `updates.ts` entry (user-visible fix). `#guide-modal`: none (no new capability). `README.md`: none.
`CHANGELOG.md`: a Fixed line (tester).

## Tasks
- [x] [core] core-1: `ui/src/refresh.ts`: `OWN_INBOX_POLL_MS`, `OWN_INBOX_HIDDEN_POLL_MS`, pure `ownInboxPollDue(...)` as
  in the Plan, with a doc comment (why: a missing contract cannot be subscribed to).
- [x] [core] core-2 (after: core-1): `ui/src/freenet.ts`: the own-inbox poll timer started in `connect()` (once,
  `chatOnly` too), `lastPoll` reset on a persona change in `setIdentity`; `onLoaded` marks `dmRefSeeded` for
  `inbox/<me>`. No other file.
- [x] [ui] ui-1 (after: core-2, for the wording): `ui/src/updates.ts`: entry 2026-12-15 at the top, e.g. "**Fixed: first
  messages arrive right away**: a direct message to someone nobody had written to before now shows up on their side
  within seconds, without reopening the app or turning calls on. Nothing to do." No `#guide-modal` change.
- [x] [test] test-1 (after: core-1): `ui/tests/refresh.test.ts`: `ownInboxPollDue`: live (any `liveAge` number) never
  due; not live and visible: not due at 8 s, due at 9 s / 10 s; hidden: not due at 30 s, due at 60 s; `lastPoll` 0 due at
  once; live -> null again (socket drop) due again.
- [x] [test] test-2: `ui/tests/networkSubscribe.test.ts`: "a contract missing at the first read and created later: the
  next read subscribes and goes live" with the existing fake socket: first `getText` -> missing, no Subscribe,
  `liveAge` null; the fake now holds state; second `getText` -> state, exactly one Subscribe, `liveAge` non-null. (This
  is the network half the poll relies on.)
- [x] [test] test-3 (after: core-2): `ui/testnet/e2e/dm-first-contact.mjs`: A Alice, B Dave (seeded, follows Alice,
  nobody writes to him). Skip if A's chat list already has Dave (pair used, like `call-first-contact.mjs`). Assert B's
  calls are off (`callSwitches`; `setCallSwitches(h, "B", { webrtc: false, libp2p: false })` if not). A `ensureDm` Dave,
  first DM at least 5 s after B's sign-in, `waitForDm(h, "B", "Alice (testnet)", text, { liveMs: 45_000 })` must return
  "live" (the 10 s poll plus a margin); also check the unread/notification shows on B. No digit runs in the text. Run it
  on master first: it must fail there (the reproduction), and pass with core-2.
- [x] [test] test-4 (after: test-3): `ui/scripts/ci-e2e-lib.mjs`: step `e2e-dm-first-contact` ("E2E: first DM to someone
  nobody wrote to arrives live", `--b`, no fedlink, `kind: "required"`, `timeoutMin: 10`, needs build/tools/desktop-build,
  `harness: true`) right after `e2e-fedi-nobridge`, before `e2e-call` (which signs B back in as Bob). `ui/tests/ciE2e.test.ts`:
  add it to `IDS` and the harness list, assert its script and position.
- [x] [test] test-5 (after: core-2): `ui/testnet/e2e/call-first-contact.mjs`: remove the workaround: move
  `await libp2pCallsReady(h)` after Carol got Alice's first message live (calls are still needed for the call part), drop
  the comment at lines 84-87 and the header's mention if any.
- [x] [test] test-6 (after: all): `npm test`, `npm run build`; e2e in the harness (`env -u DISPLAY -u WAYLAND_DISPLAY`, own
  `RADICA_HARNESS_PORT`, never 7509/7510 or `.testnet/`): `dm-first-contact.mjs` and `call-first-contact.mjs` with
  `--fresh --b --no-fedlink`, then `npm run ci:e2e -- --only e2e-signin,e2e-dm-first-contact,e2e-call-first-contact`
  (or `nix run .#ci-e2e`). `CHANGELOG.md` Fixed entry; check the `updates.ts` entry; set Status to done and the
  `ISSUES.md` row.

## Test results (2026-12-15, tester)
- Unit: `npm test` 1688/1688 pass (new: `refresh.test.ts` 6 `ownInboxPollDue` tests; `networkSubscribe.test.ts` "a contract
  missing at the first read and created later"; `ciE2e.test.ts` step `e2e-dm-first-contact`). `npm run build`: OK.
- Reproduction, `dm-first-contact.mjs` (`--fresh --b --no-fedlink`, port 7740) with master's `freenet.ts`/`refresh.ts`:
  FAIL twice: `B: "hello Dave, …" (not live within 45 s, nor after reopening the chat)`.
- Branch: PASS, live 4.0 s after sending (3 runs), unread 1 on Alice's row with the preview, Activity badge 1 -> 2.
- `call-first-contact.mjs` (calls turned on only after the first DM): PASS, Carol got Alice's first DM live.
- `RADICA_E2E_CALL_REQUIRED=1 npm run ci:e2e -- --only e2e-signin,e2e-dm-first-contact,e2e-call-first-contact`: 3/3 passed
  (53.5 s, 37.5 s, 2 min 10 s).
- Rules: `updates.ts` entry on top (2026-12-15); no `#guide-modal` change needed (fix); moderation unchanged (the message
  shows through the normal chat list); `CHANGELOG.md` FIX line; `README.md` ci:e2e step list.
