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
🟡 IN_PROGRESS

## Reality check (2026-12-18, architect)

### CI runs checked (`gh api`; runner/node artifact logs unreachable)
- Failing `e2e-two-users`: PR #567 jobs `155085694861`, `155095234004` (both failed ~63 s after send: 1.5 s `showChats` + 60 s `liveMs` + ~1.5 s `openConversation`).
- Passing `e2e-two-users`: `154702761377`, `master` `50286174928` (`155104600698`), `master` `50289320386` (`155115187505`), and PR run `50312365255` (`155193619363`, head `c031721c`) — all live in 1.7 s.
- `e2e-dm-first-contact` (Alice→Dave): passed 6/6, live in 5.0 s every time (the 10 s `ownInboxPoll` firing ~4 s after send at t=6 s).
- `e2e-call-first-contact` (Alice→Carol): **failed 6/6** with `did not arrive live (only after reopening the chat)` (~63 s after send), including `155193619363`.
- Recent commits (since 2026-12-15): TASK-126 (`feedStore.ts`, `feedlight.ts`), TASK-127 (`feedStore.ts`), TASK-128 (`index.html`/docs), and TASK-123/124 (`network.ts` custom-domain/heavy socket) do not touch the DM/inbox/subscription path. TASK-115 (`f8d49d2f`, `f479fd35`, `976a7849`, 2026-12-15) added `ownInboxPollDue`, `onLoaded` `dmRefSeeded`, and moved `libp2pCallsReady` after the first DM in `call-first-contact.mjs` (earlier runs skipped before the DM step, so whether this is new is unknown).

### Ranked candidate causes

1. **[Proven by code — primary candidate] Sender `chatAppend` races `dm_ref` ahead of `dm/<roomId>` PUT, and receiver consumes `dmRefHandled` before `dm/` exists.**
   - `ui/src/freenet.ts:2119-2127` (`chatAppend`): `await this.logAppend(this.logOfRoom(roomId), body)` omits `{ flush: true }`, so `LogStore.appendMany` (`ui/src/logStore.ts:164-166`) fires `void this.push(...)` and returns immediately; line 2123 fires `void this.logAppend(\`inbox/${peer}\`, { type: "dm_ref", room: roomId })` concurrently.
   - `ui/src/network.ts:605-618` (`push`): for an unknown contract, `push` first runs `await this.get(id, true)`. For a brand-new `dm/<roomId>`, `get` returns NotFound (plus `fromLegacy` if unprobed) and then sends `PutRequest` (`log.wasm`). For an existing `inbox/<peer>` (Bob in `two-users.mjs`), `get` returns state immediately and sends `UpdateRequest`, which can land **before** `PutRequest` on `dm/<roomId>`.
   - Receiver `applyLog("inbox/<me>")` (`ui/src/freenet.ts:1963-1970`) sets `this.dmRefHandled.set(dmId, ts)` **synchronously** before `refreshLog(\`dm/${dmId}\`, true, true)` finishes. If that GET hits the node before `PUT dm/<roomId>` lands, `getText` returns `null`, `network.ts:418` skips `this.subscribe(...)` (`liveAge` stays `null`), and `logStore.ts:208` sets `lastRefresh = now`. When `PUT dm/<roomId>` lands moments later, B has no subscription, `dmRefHandled` already consumed `ts`, and `dm/` has no poll. Any unforced `refreshLog(\`dm/${dmId}\`)` (from `getChatMessages`) is skipped by `shouldFetch` (`ui/src/refresh.ts:12`) for `REFRESH_EVERY_MS` (60 s). After `waitForDm`'s 60 s `liveMs` expires, `openConversation` clicks the row → `selectChatPeer` → `getChatMessages` → `sinceLast >= 60 s` → `shouldFetch` returns `true` → message appears (`only after reopening the chat`).

2. **[Proven by code — secondary candidate] `dmRefSeeded` stays `false` if the initial `inbox/<me>` read throws/fails or has not finished before the first `dm_ref`, while `#open-chat-btn` already read `dm/<roomId>`.**
   - `ui/src/freenet.ts:235-237` sets `dmRefSeeded = true` in `onLoaded`, which `LogStore.refresh` (`ui/src/logStore.ts:209-218`) skips on `catch`, and runs **after** `take` → `onChanged` → `applyLog` (`logStore.ts:211-213`).
   - If `dmRefSeeded` is still `false` when the first `dm_ref` arrives in `applyLog` (`freenet.ts:1966`), `newer` is `false`, so `refreshLog(\`dm/${dmId}\`, false, false)` is unforced.
   - In both `two-users.mjs` and `call-first-contact.mjs`, `waitForDm` calls `showChats` → clicks `#open-chat-btn` (`ui/src/chatGlue.ts:595`) → `openChatWithPeer(validFollowed[0])` = Alice → `selectChatPeer(ALICE)` → `getChatMessages` (`freenet.ts:3006`) → `refreshLog("dm/<alice:peer>")`, setting `lastRefresh` ~6 s after sign-in. The unforced `dm/` read from `dm_ref` is then skipped by `shouldFetch` for 60 s until `openConversation` runs after `liveMs` expires.

3. **[Proven by code — tertiary candidate] Rejected `SubscribeRequest` leaves `this.live` populated for 10 min.**
   - `ui/src/network.ts:394-398` sets `this.live.set(id, Date.now())` as soon as `SubscribeRequest` goes out; `network.ts:122-126` calls `forget()` on a non-timeout rejection to allow re-subscribing, but never deletes `id` from `this.live`. `liveAge(id)` stays non-null for `LIVE_RECHECK_MS` (10 min), stopping `ownInboxPollDue` (`refresh.ts:30`) and skipping unforced reads (`refresh.ts:13`).

4. **[Inference — unverified without runner/node logs] Setup differences between the three tests.**
   - `two-users.mjs` (Bob): `inbox/bob` exists in seed (`ui/testnet/personas.ts:90,99,105`), calls off, B stays on feed until `waitForDm` calls `showChats` right after send (opening Alice via `#open-chat-btn` at t=5.8 s).
   - `dm-first-contact.mjs` (Dave, 6/6 pass): `inbox/dave` absent in seed, calls explicitly off, B opens **Notes** (`openConversation(B, "Notes")`) at t≈0.2 s before send (so Alice is closed and `showChats` does not click `#open-chat-btn` right after send).
   - `call-first-contact.mjs` (Carol, 6/6 fail): `inbox/carol` absent in seed, `libp2p` calls still ON from `e2e-call-hangup` (`callGlue.ts:197-207` polls `inbox/carol` every 10 s alongside `ownInboxPoll`), B stays on feed until `waitForDm` calls `showChats` right after send (opening Alice via `#open-chat-btn` at t=6.0 s).
   - Why `e2e-call-first-contact` failed 6/6 while `e2e-dm-first-contact` passed 6/6 cannot be proven from code alone without `runner-b.log` / `node/logs/`. A diagnostic log in `waitForDm` on live-timeout is therefore included in the plan so any remaining failure prints the exact layer that stalled.

## Plan
Smallest fix in the shared code path (addresses all three code-proven races) + CI diagnostic:
- `ui/src/logStore.ts` `[core]`: make `push` return `Promise<boolean>` (`true` when `net.push` succeeds, `false` on catch); add optional `onPushed?: () => void` to `append` / `appendMany` options so a caller can sequence a follow-up write strictly after `net.push` succeeds without blocking optimistic UI resolution.
- `ui/src/freenet.ts` `[core]`:
  1. In `chatAppend` (`freenet.ts:2119-2128`): send `dm_ref` to `inbox/<peer>` (and `inbox/<me>`) only after the `dm/<roomId>` push succeeds (`onPushed`, and via `onSynced` if the first push failed/was offline and later synced), so `dm_ref` never arrives before `dm/<roomId>` exists on the node.
  2. In `applyLog` `dm_ref` handling (`freenet.ts:1963-1970`): keep `newer = this.dmRefSeeded && ts > prev` and synchronous `dmRefHandled` recording (preserving TASK-093 invariants), and roll `dmRefHandled` back to `prev` if a forced `refreshLog(\`dm/${dmId}\`, true, true)` settles with `liveAge === null && logEntries(\`dm/${dmId}\`).length === 0`.
- `ui/src/network.ts` `[core]`: in `subscribeOnce` / `FreenetNetwork.subscribe`, pass an `onFailed` callback invoked beside `forget()` on non-timeout `SubscribeRequest` rejection that deletes `id` from `this.live` (only when `this.sock === api`).
- `ui/testnet/e2e/lib.mjs` `[test]`: in `waitForDm`, if the `liveMs` wait times out (before calling `openConversation`), log one diagnostic line from B's page (active header title, `.rm-conv-item` count/names, `freenet_log_inbox/<me>` entry count, `freenet_chat_<room>` count, and `liveAge`/seed state if exposed) so any future CI failure names the exact layer without needing blocked artifacts.
- Moderation (3 layers): no new content type or display path; existing DM moderation (`applyDm`, `messengerInbox`, `messengerChat`) is unchanged.
- Docs (`AGENTS.md`): `ui/src/updates.ts` `[ui]` short user-facing fix entry; `CHANGELOG.md` `[test]` Fixed entry; `CONTEXT.md` `[core]` one-sentence update to **Conversation wake-up** (sender pushes `dm/` before `dm_ref`; receiver rolls back `dmRefHandled` if a forced wake-up finds `dm/` still unlive and empty). No `#guide-modal` or `README.md` change (no new capability).

## Tasks
- [x] [core] core-1: `ui/src/logStore.ts`: `push` returns `Promise<boolean>`; `append`/`appendMany` accept optional `onPushed?: () => void` fired only when `net.push` succeeds.
- [x] [core] core-2 (after: core-1): `ui/src/freenet.ts`: sequence `dm_ref` in `chatAppend` after `dm/<roomId>` pushes (with `pendingDmRefs` flushed in `onSynced` on retry/offline recovery); in `applyLog`, roll back `dmRefHandled` when a forced `dm/` read settles unlive and empty. Update `CONTEXT.md` (**Conversation wake-up**).
- [x] [core] core-3: `ui/src/network.ts`: clear `this.live.delete(id)` when `subscribeOnce` rejects with a non-timeout error (`forget()`).
- [x] [ui] ui-1 (after: core-2): `ui/src/updates.ts`: add dated entry at top of `UPDATES` noting first direct messages arrive live reliably without reopening the chat.
- [x] [test] test-1 (after: core-1, core-2, core-3): unit tests in `ui/tests/` covering (a) `LogStore` `onPushed` fires only after `net.push` succeeds (`logStore.test.ts`), (b) forced `dm_ref` whose `dm/` read settles unlive and empty rolls back `dmRefHandled` (`dmWakeup.test.ts`), (c) `FreenetNetwork` clears `liveAge` on non-timeout Subscribe rejection (`networkSubscribe.test.ts`).
- [x] [test] test-2: `ui/testnet/e2e/lib.mjs`: add one-line diagnostic log on `waitForDm` live-timeout (before `openConversation`) without changing timeouts or adding retries.
- [ ] [test] test-3 (after: core-2, core-3, ui-1, test-1, test-2): run `npm test`, `npm run build`, and repeated headless harness runs of `e2e-two-users` and `e2e-call-first-contact` (where nix/harness is available / CI); update `CHANGELOG.md` and close spec + `ISSUES.md`.
