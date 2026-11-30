# TASK-030: Bridge setup visibility — rescan invites, clearer logs, tolerant BRIDGE_ROOMS, Group ID in Info

## Context & Goal
Maintainer's first real deployment of the Matrix bridge (TASK-026/028/029, 2026-11-30, CapRover, homeserver gitter.im) got stuck at setup. Observed:
1. Group owner added the bridge key `9ce92944…68be0` in Radica (Info -> Add Matrix bridge) and restarted the app; the log shows `Radica bridge key …` and `Matrix bot account: @…`, but no `[bridge] invited to privroom_…` line — and nothing else. Impossible to tell whether the inbox was read empty, not reachable (`getEntries` returns `null` on not-found/timeout), or the invite had not propagated yet. Invites are read **only once in `startup()`** (`bridge-matrix/src/main.js`), so a late invite needs another restart.
2. A wrong `BRIDGE_ROOMS` (maintainer put the group *name* `privroom_radica-bridge`) makes `loadConfig` throw, so the bridge never starts and never prints the key or the invites — the very lines needed to fill `BRIDGE_ROOMS` correctly (chicken-and-egg).
3. A wrong `MATRIX_HOMESERVER` (`https://gitter.im`, the website) gives `error, retrying in 30s: Matrix 404 :` — empty, no hint. The bridge key is printed only after Matrix `whoami` succeeds, so with a Matrix problem the owner cannot even add the bridge in Radica yet.
4. The Radica group id (`privroom_<ts>_<hex>`) is not shown anywhere in the UI; the only way to learn it is the bridge log.
5. The maintainer used their own Matrix account as the bot: the bridge ignores its own Matrix account's messages (loop guard), so their messages never reach Radica, silently.

Goal: setup can be done by reading the log once, without guessing or repeated restarts.

## Requirements
1. Print the Radica bridge key right after the key is loaded, before any Matrix or Freenet call (keep the existing wording so docs stay valid).
2. Rescan `inbox/<bridge key>` periodically (about every 60 s, inside the existing loop; not every 5 s poll) and log each **newly seen** invite once (`invited to <roomId> by … -> <matrix room>` / `(not in BRIDGE_ROOMS)`). Startup logs a summary: inbox not reachable yet / N invites. No log spam on every rescan.
3. Invalid `BRIDGE_ROOMS` pairs: log each error as a warning and ignore only that pair; the bridge still starts (key + invites printed). Other config errors (missing/invalid MATRIX_* , FREENET_WS, numbers) still fail fast.
4. Matrix errors: include a hint for 404 on the first call (`is MATRIX_HOMESERVER the client API base URL? check <hs>/_matrix/client/versions or /.well-known/matrix/client`) and 401 (`MATRIX_ACCESS_TOKEN invalid or logged out`). Never print the token.
5. Warn once at startup that messages sent from the bot's own Matrix account are never relayed (use a dedicated account), next to `Matrix bot account:`.
6. UI: group Info page shows the group id (`privroom_…`) with a Copy button, at least for creator/moderators (the people who set up a bridge); reuse existing copy helpers/toasts. No new modal (pages, not modals).
7. Docs: `bridge-matrix/README.md` setup steps (Group ID from Info, rescan = no restart needed, own-account warning, homeserver URL hint incl. `/.well-known/matrix/client`), CHANGELOG, `ui/src/updates.ts` + `#guide-modal` if the UI change is user-facing (it is).
8. Tests: bridge unit tests for config tolerance, invite rescan dedupe/logging, Matrix error hints; ui test if a helper is added. `npm test`, `npm run build`.

## Status
🔵 TODO
