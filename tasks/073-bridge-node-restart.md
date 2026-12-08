# TASK-073: bridges survive a Freenet node restart

## Context & Goal
CapRover logs (2026-12-08): on every redeploy the node starts as 0.2.169, exits 42 about 20 s later,
updates to 0.2.174 and restarts. While it is down `logs.getEntries` returns `null` (timeout), both bridges
log `room not found` and treat the room as `off`: inbound messages are ignored and queued ones dropped.

## Requirements
1. A room log that cannot be read (`null`) must not be `off`: the queue is kept and no inbound Matrix/Telegram
   message is lost; relaying resumes when the room reads again. Real `off` reasons (not a member, no
   `room_bridge`, not a native group) keep their behaviour. Covers both bridges (shared `bridge-matrix/src/main.js`).
2. The CapRover image (`attester/Dockerfile.caprover`, `attester/start.sh`) runs `freenet update` before
   starting any service, so there is no restart 20 s after boot. A failed or no-op update must not stop startup.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
Both requirements are still open.

- Req 1 reproduced against the current `createBridge` (persisted room state, one queued item, `getEntries` -> `null`,
  one tick): `room not found`, `status: "off"`, `no longer bridged, dropped a queued Matrix message`, queue 0.
  Cause: `refreshRooms` folds `null` into `room = null`, and `inactiveReason` answers `room not found`.
  `getEntries` returns `null` on timeout and on "not found", so neither proves the room is gone.
  The next `pullMatrix` then also discards inbound events (`ctxs` is `off`) while advancing `state.since`.
- Failing test (`bridge-matrix/src/main.test.js`): bridge a room (tick -> `on`), make the fake `getEntries` return
  `null`, push one inbound event, tick, push another, tick. Expect `status: "wait"` and 2 queued. Restore, tick:
  both appended, queue empty. Today: `off`, queue 0.
- Telegram: no separate change. `getUpdates` offset = `state.since`, saved in the same write as the queue, so with
  `wait` + room state the updates are queued before they are confirmed.
- No room state (first boot, room log not there yet, `wait`): `pullMatrix` skips on `!rs`. Correct, keep it:
  `rs.floor` is set at the first `on`, and nothing before it is relayed (no backfill).
- Req 2: `start.sh` runs no update at boot. `freenet update` exits **2** when already up to date
  (`EXIT_CODE_ALREADY_UP_TO_DATE`, freenet-core `bin/commands/update.rs`; also used when its update budget is spent).
  So the existing exit-42 branch, `freenet update || return 1`, stops the container on a no-op update. Fix it too.

## Plan
- `bridge-matrix/src/main.js`, `refreshRooms`: `entries === null` -> `{ status: "wait", why: "cannot read the room log yet" }`,
  before folding. Nothing else changes: `wait` already queues inbound, keeps the queue and pauses both directions.
  A log that reads but yields no room (`{}`) and the other `inactiveReason` results stay `off`.
  `relay.js` and `freenetLog.js` are not touched (the attester shares `getEntries`).
  - A mistyped room id in `BRIDGE_ROOMS` now logs "cannot read the room log yet" instead of "room not found";
    it still has no room state, so nothing is queued.
- `attester/start.sh`:
  - after service validation, before `run_freenet &`: `timeout 300 freenet update || echo "freenet update: exit $?, starting the installed version"`
    (`timeout` so a hung download cannot block startup; the message also covers the normal exit 2).
  - exit-42 branch: `freenet update || [ $? -eq 2 ] || return 1`.
  - `Dockerfile.caprover` unchanged.
- Data / wire format: none. `bridge.json` unchanged. Messages already dropped are not recoverable.
- Moderation (3 layers): not affected, no new content is created or displayed.
- `CONTEXT.md`: invariant added under `## Bridge` (done by the architect).

## Tasks
- [x] [core] core-1: `bridge-matrix/src/main.js` `refreshRooms`: `null` entries -> `wait`, not `off`.
- [x] [core] core-2: `attester/start.sh`: bounded, non-fatal `freenet update` at boot; exit 2 not fatal in the exit-42 branch; update the header comment.
- [x] [ui] ui-1: `ui/src/updates.ts`: short entry (self-hosted bridges no longer lose messages while the node restarts). No guide change.
- [x] [test] test-1 (after: core-1): `bridge-matrix/src/main.test.js`: the failing test above, plus: no room state + `null` -> `wait`, inbound not queued, no announcement.
- [x] [test] test-2 (after: core-2): `attester/src/start.test.js`: the `freenet` stub must handle `update` first (today every call sleeps 30 s, so all tests would hang); cases: update runs before services, boot exit 1 and 2 still start them, exit 42 then update exit 2 restarts the node.
- [x] [test] test-3 (after: core-1, core-2, ui-1): run the bridge-matrix, bridge-telegram and attester tests, `cd ui && npm test && npm run build`; `CHANGELOG.md`; close the spec and `ISSUES.md` row.
