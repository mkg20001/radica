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
9. (maintainer, 2026-11-30) The bridge shows in Info -> Members as its bare persona (`@BZWoy…btSX5h`, base58 of the bridge key) next to the `Matrix bridge` badge. Give it a readable name; ideally set when inviting. Architect to pick the smallest option.

## Status
🟢 DONE (2026-11-30)

## Reality check (2026-11-30)
Nothing of this shipped yet (`git log`, `updates.ts`): the key is printed in `startup()` after `matrix.whoami()`; invites are read once in `startup()`; `parseBridgeRooms` errors are thrown by `loadConfig`; `MatrixError` has no hint; the Info drawer (`ui/src/messengerChat.ts`, `rm-quick-tiles`) has no group id. Assumptions of the spec hold (no River / Chat community rooms involved).

**Invite addressing trace (`addBridgeToPrivateRoom` -> bridge `getEntries(inbox/<me>)`): no addressing bug found in the code.**
- Log name: UI writes `inbox/${bridge}` with `bridge = trim().toLowerCase()`; the bridge reads `inbox/${publicKeyOf(sk)}` (`bytesToHex`, lowercase). Same.
- Contract key: UI `partsOf` = `BLAKE3(log.wasm) || "radica/<name>|<appPath()>"`; bridge `freenetLog.js keyOf` = same formula with `config.app` (default `RADICA_APP_PATH` `Ex88…Sw/`) and `ui/src/wasm/log.wasm` (both Dockerfiles copy it; hash `1435c72b…` = `legacy.ts CURRENT.log`). Same, **as long as the owner opens Radica at the published path**. `appPath()` is taken from `location.pathname`: a Radica opened at another key (own publish, `npm run dev` on `localhost` -> `/`) writes the invite into a different contract the bridge never reads. Not a bug, but invisible today: the plan prints the bridge's app path at startup.
- Body: `{type:"room_invite", room}` with `room.id = privroom_…`; `R.invitedRooms` matches `type`, `room.id` string `privroom_` prefix. Same. Author: `norm()` lowercases, used only for the log line. PoW: `inbox/<bridge>` is not the inviter's own log, `logStore.append` grinds the nonce. OK.
- Put when missing: `logStore.append(..., {flush:true})` -> `network.push` puts the contract (`PutRequest`, code + params) when `get` returns null or times out, else updates. Offline or failed push: queued + `retryUnsent`, the UI still says "added". OK, but silent.
- So the likely cause of the missing `invited to` line is reading, not writing: `startup()` reads the inbox **once**; `getEntries` returns `null` on "not found"/timeout (a fresh node often does not find a just-put contract within one call) and `{}`→`invitedRooms` → nothing is logged in both cases. Requirement 2 is the fix.
- Maintainer screenshot: Info -> Members lists the bridge (`@BZWoy…btSX5h` = the logged key) with the `Matrix bridge` badge. That proves `addBridgeToPrivateRoom` ran and the UI applied `room_bridge` locally (Info renders the owner's local fold); it does not prove either log reached the network, and the bridge never reads `room/<id>` until the id is in `BRIDGE_ROOMS`. The difference between the two writes: `room/<id>` already exists on the network, `inbox/<bridge>` is a **brand-new contract** put by the owner's node at that moment (`network.push`: `get` -> legacy probes -> `PutRequest`). A brand-new contract is the one a remote, freshly started node (the CapRover bridge) is least likely to find within one `getEntries` call -> timeout -> `null` -> silent, never retried. Same conclusion: fix by rescan + summary (req. 2), plus the app path line to rule out the path mismatch.
- Risk (unverified, not fixed here): the bridge reads with `GetRequest(key, false, false)` (no subscribe), like the attester. If a node serves a cached copy of a contract it does not subscribe to, a rescan could keep seeing a stale inbox. If rescans never show an invite the UI wrote, subscribe on the inbox read (follow-up).

No product decision needed.

## Plan
Reuse: `R.invitedRooms` (relay.js), `parseBridgeRooms` (config.js), `MatrixError` (matrix.js), the existing `lastWhy`-style "log on change" pattern in `createBridge`, the `data-copy-pk` click handler pattern + `deps.showToast` in `messengerChat.ts`. No new module, no wire format or contract change (no `legacy.ts` impact): the bridge only reads `inbox/<me>` more often.

Files:
- `bridge-matrix/src/config.js`: `loadConfig` turns `parseBridgeRooms` errors into `warnings` (`… , pair ignored`; message for a non-id hints `copy the Group ID from the group's Info page`); the "BRIDGE_ROOMS is empty" warning when no valid pair is left. Other errors still throw.
- `bridge-matrix/src/matrix.js`: export pure `matrixHint(err, homeserver)` -> `""` or a hint: 404 -> `is MATRIX_HOMESERVER the client API base URL? check <hs>/_matrix/client/versions or /.well-known/matrix/client`; 401 -> `MATRIX_ACCESS_TOKEN invalid or logged out`. Never includes the token. `MatrixError` unchanged (`isEncrypted` relies on 404).
- `bridge-matrix/src/main.js`:
  - `main()`: right after `loadKey`, log the existing key line (same wording) via `publicKeyOf(sk)`, plus `[bridge] Radica app path: <config.app> (must match the path you open Radica at)`. Remove the key line from `startup()`.
  - `createBridge`: `scanInvites(api, first)`: `getEntries(inbox/me)`; `seenInvites` Set; logs each new invite once with the existing wording; first call logs a summary (`inbox not reachable yet, rescanning every 60 s` when `null`, else `N invite(s)`); read errors are caught and logged only when the message changes. `INVITE_SCAN_MS = 60_000`, `lastScan` with injected `now`.
  - `startup()`: `scanInvites(api, true)` **before** `whoami`, so invites are printed even if Matrix fails; whoami errors rethrown with `matrixHint`; after `Matrix bot account:`, log once `messages sent from <mxid> itself are never relayed (loop guard): use a dedicated Matrix account for the bot`. Startup may re-run after a failure: the summary and the warning print once (flags).
  - `tick()`: `if (now() - lastScan >= INVITE_SCAN_MS) await scanInvites(api)` (errors never fail the tick).
- `ui/src/messengerChat.ts` (Info drawer): under the quick tiles, for `isOwnerOrMod && !room.river && !isChannel` (same rule as the bridge tile): `Group ID <code>privroom_…</code>` + Copy button `data-copy-room-id`; click branch next to `data-copy-pk`: `navigator.clipboard.writeText` + toast `Group ID copied`, error toast on failure. Inline style like neighbouring sections, no new CSS file, no modal.
- Docs: `bridge-matrix/README.md`, `ui/src/updates.ts`, `ui/index.html` `#guide-modal` (Matrix bridge `<details>`), `CHANGELOG.md`, `CONTEXT.md`.

- Req. 9, bridge name. Options weighed: (a) UI shows a fixed name for bridge keys; (b) optional `name` in the signed `room_bridge` (new field: `foldRoom` would need validation/length cap and a `bridgeNames` map, old clients ignore it, an Add-bridge form field, and names set by any moderator); (c) the bridge publishes its own Radica profile (feed contract put + signed profile from Node: `attester/` has no feed writer, biggest; and a self-chosen profile name could impersonate a member). **Recommended: (a)**: `ui/src/bridge.ts` exports `BRIDGE_NAME = "Matrix bridge"` and `bridgeDisplayName(room, pk, fallback)` (bridge key -> `BRIDGE_NAME`, else `fallback`); `messengerChat.ts` uses it for the member row name and for the sender name of a bridge's non-relay lines (its announcement); relay lines keep the Matrix name. The persona stays in the row's sub-line so two bridges are told apart; the badge already says Matrix. No data change, works for existing rooms. (b) is a follow-up if per-group naming is asked for again.

Data / signed messages: none changed.

Moderation (3 layers): no new user-generated content (the group id is a system id; invites are only logged by the bridge). N/A; existing bridge moderation (TASK-026) unchanged.

`CONTEXT.md` terms (Bridge section): **Group ID** (`privroom_…`, shown in Info for creator/moderators, the left side of a `BRIDGE_ROOMS` pair); **Invite rescan** (bridge re-reads `inbox/<bridge key>` every 60 s and logs each new `room_invite` once; logging only, consent is still `room_bridge` + `BRIDGE_ROOMS`); invariant: bridge `RADICA_APP` must equal the path Radica is opened at, or both sides read different contracts.

## Tasks
- [x] [core] core-1 `bridge-matrix/src/config.js`: invalid `BRIDGE_ROOMS` pairs -> warnings (pair ignored, Group-ID hint), empty warning when no valid pair; other errors still throw.
- [x] [core] core-2 `bridge-matrix/src/matrix.js`: export pure `matrixHint(err, homeserver)` (404 / 401 hints, no token).
- [x] [core] core-3 `bridge-matrix/src/main.js`: key + app path printed in `main()` right after `loadKey`; `scanInvites` (startup summary, dedupe, 60 s rescan in `tick`, errors logged on change); scan before `whoami`; whoami error + `matrixHint`; own-account warning once. (after: core-2)
- [x] [ui] ui-1 `ui/src/messengerChat.ts`: Group ID row + Copy (`data-copy-room-id`, toast) in the Info drawer for creator/moderators of native groups.
- [x] [core] core-4 `ui/src/bridge.ts`: `BRIDGE_NAME` + pure `bridgeDisplayName(room, pk, fallback)` (req. 9).
- [x] [ui] ui-4 `ui/src/messengerChat.ts`: member row name and non-relay bridge sender name via `bridgeDisplayName` (sub-line keeps the persona). (after: core-4, same file as ui-1: one agent)
- [x] [ui] ui-2 `ui/src/updates.ts` entry (2026-11-30) + `ui/index.html` `#guide-modal` Matrix bridge section: Group ID in Info, used in `BRIDGE_ROOMS`; bridge shown as "Matrix bridge". (after: ui-1, ui-4)
- [x] [ui] ui-3 `bridge-matrix/README.md`: setup steps use the Group ID from Info; invites rescanned every 60 s (no restart); bad `BRIDGE_ROOMS` pairs are skipped with a warning; dedicated bot account; homeserver = client API base URL (`/_matrix/client/versions`, `/.well-known/matrix/client`); `RADICA_APP` must match the app path printed at startup. Fix README line 69 ("a bad BRIDGE_ROOMS just repeats"). (after: core-3)
- [x] [test] test-1 `bridge-matrix/src/config.test.js`: update the "every problem" test (BRIDGE_ROOMS no longer throws), add warnings-and-start cases (`privroom_radica-bridge`, valid + invalid pair mix). (after: core-1)
  > note (builder): `config.test.js` "errors list every problem" now fails only on `/BRIDGE_ROOMS/` (pass `BRIDGE_ROOMS: "bad"` moved to `warnings`, ending `, pair ignored`); the empty warning is now also added when every pair was invalid.
- [x] [test] test-2 `bridge-matrix/src/matrix.test.js`: `matrixHint` 404 / 401 / other, token never in output. (after: core-2)
- [x] [test] test-3 `bridge-matrix/src/main.test.js`: fake `getEntries` for `inbox/<me>`: `null` -> "not reachable" summary once; invite added later shows on the tick after 60 s (fake `now`), logged once across rescans; invites printed when `whoami` throws; own-account warning once; key line no longer in `startup`. (after: core-3)
- [x] [test] test-5 `ui/tests/bridgeRelay.test.ts` (extend): `bridgeDisplayName` returns `BRIDGE_NAME` for a bridge key (any case), the fallback otherwise and for a null room. (after: core-4)
- [x] [test] test-4 run bridge tests (`node --test bridge-matrix/src/`), `npm test`, `npm run build` in `ui/`, `graphify update .`; check `CONTEXT.md` terms, add `CHANGELOG.md` entry, close the spec and its `ISSUES.md` row. (after: all other tasks)
  > tester (2026-11-30): `node --test bridge-matrix/src/*.test.js` 50/50; `attester/src/start.test.js` 9/9; `ui` `npm test` 729/729; `npm run build` OK (chunk-size warning only); `graphify` not installed, skipped. README log lines match `main.js`. Moderation: no new user-generated content (N/A). `README.md` unchanged (bridge already listed).
