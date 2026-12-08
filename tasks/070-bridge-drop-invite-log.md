# TASK-070: Matrix bridge stops logging invites

## Context & Goal
The bridge prints `[bridge] invited to privroom_… by …` from `inbox/<bridge key>`. Invites stay in the inbox after the bridge is removed from a group, so the log keeps listing stale groups. Maintainer asked to remove the notification (partly reverses TASK-030).

## Requirements
1. No `invited to …` lines and no `bridge inbox: …` summary.
2. Remove the code that only served them (inbox scan, 60 s rescan, helpers, tests). Bridging of `BRIDGE_ROOMS` groups is unchanged.
3. `bridge-matrix/README.md` setup steps: take the Group ID from the group's Info page. `CHANGELOG.md` entry.
4. No `updates.ts` / guide entry unless the guide mentions the invite line.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
Spec holds. `scanInvites` (`bridge-matrix/src/main.js`) is called from `startup` and `tick`; `R.invitedRooms` (`relay.js`) has no other caller. Reproduce: any `room_invite` left in `inbox/<bridge key>` is logged as `invited to …` after every restart. `ui/index.html` does not mention the invite line, so no guide or `updates.ts` entry (the 2026-11-30 update is history, leave it).

## Plan
Deletion only; bridging and consent (`room_bridge` + `BRIDGE_ROOMS`) read `room/<id>` and are untouched.
- `main.js`: remove `INVITE_SCAN_MS`, `seenInvites`, `lastScan`, `lastScanErr`, `scanned`, `scanInvites`, and its calls in `startup` and `tick`. Keep `warnedOwn`, the `matrixHint` handling, and the key / app path lines in `main()`.
- `relay.js`: remove `invitedRooms` (`orderedEntries` and `norm` stay, used by `selectOutbound`).
- Comments that promise invite logging: `config.js` lines 60 and 63, `.env.example` line 9.
- `bridge-matrix/README.md`: step 4 "the invite lands in a contract the bridge never reads" reworded (the bridge no longer reads invites; a wrong path means it never finds the group). Step 5: drop the inbox scan text; say the Group ID is in **Info -> Group ID** (creator and moderators, **Copy**).
- No data or wire change (the UI still writes `room_invite` to the bridge inbox; nothing reads it here). No user content, so no moderation work.
- `CONTEXT.md`: "Invite rescan" replaced by "Bridge app path" (done by architect).

## Tasks
- [x] [core] Delete the inbox scan from `bridge-matrix/src/main.js` and `invitedRooms` from `relay.js`; fix the comments in `config.js`.
- [x] [ui] Update `bridge-matrix/README.md` steps 4-5 and `bridge-matrix/.env.example` line 9.
- [x] [test] (after: core-1, ui-1) `relay.test.js`: delete `describe("invitedRooms")`. `main.test.js`: delete the two inbox tests; keep the whoami hint / loop-guard warning-once and 401 tests (drop their invite, `reads` and summary asserts, rename the `describe` to "startup"), and assert that startup + tick never read `inbox/<me>` or log `invited to` / `bridge inbox`. Run the `bridge-matrix` tests and `npm run build`; add the `CHANGELOG.md` entry; close the spec and `ISSUES.md` row.
