# TASK-101: the Matrix bridge rejects room version 12 room ids

## Context & Goal
Found by TASK-100's e2e (2026-12-13): continuwuity's default room version 12 creates room ids without a `:server`
part (room v12 / MSC4291: the room id is derived from the create event, `!<hash>`). The bridge's `BRIDGE_ROOMS` check
(`MATRIX_ROOM` in `bridge-matrix/src/config.js`) requires `!id:server`, so such a pair is rejected ("pair ignored")
and the room is never bridged. Any v12 room on any up-to-date homeserver hits this. TASK-100's e2e works around it by
creating v11 rooms (`MATRIX_ROOM_VERSION` in `ui/scripts/matrix-e2e-lib.mjs`).

Goal (maintainer, 2026-12-13): the bridge accepts v12 room ids (and keeps accepting older ids and `#alias:server`).

## Requirements
- `bridge-matrix/src/config.js` (and any other place that parses or compares room ids, e.g. `matrix.js`, `relay.js`,
  `shared/bridge.js`) accepts `!<id>` without a server part as well as `!<id>:server`; aliases unchanged.
- Bug-fix rule: a failing test first (`bridge-matrix/src/config.test.js` and wherever else parsing lives), then the fix.
- TASK-100's e2e drops the v11 workaround (default room version, no `MATRIX_ROOM_VERSION` pin) and stays green in
  `ci:e2e`.
- `bridge-matrix/README.md` (room id format), `CHANGELOG.md`; no `updates.ts` entry unless user-visible in Radica.

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
**Reproduced, still true.** Nothing of it has shipped (`git log -- bridge-matrix/src/config.js`: last change TASK-071;
`ui/src/updates.ts`: no entry).
- Unit level: `parseBridgeRooms("privroom_a=!s4BrRqnc-F-dvnEYJTyHq_iKxU2bZ1CI92-kuZq3a5l")` (a 43-character v12 id) →
  `rooms: {}`, error `… is not a Matrix room id (!id:server) or alias (#alias:server)`; `loadConfig` turns it into
  `…, pair ignored` + `BRIDGE_ROOMS is empty: nothing is bridged`.
- Live (scratch continuwuity 26.11.0 on 127.0.0.1:7697, the e2e lib's `continuwuityConfig`, stopped and wiped after):
  `createRoom` without `room_version` → room version **12**, id `!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE`
  (43 characters, URL-safe base64, no `:`). With the bot invited, `bridge-matrix/src/matrix.js` works on that id
  unchanged: `join("!…")` returns the same id, `isEncrypted` → false, `sendText` → `$…`, joining by an alias pointing at
  it works too. `loadConfig` with that id → `pair ignored`. **The only failing piece is the `BRIDGE_ROOMS` check.**
- Existing tests pin the bug: `bridge-matrix/src/config.test.js` "rejects bad ids" asserts `!x` (no server) is an error
  (stays an error under the fix: not 43 characters); `ui/tests/matrixE2e.test.ts` asserts `MATRIX_ROOM_VERSION === "11"`
  and "room version pin: loadConfig still rejects v12 room ids" (its sample `!s4BrOpaqueRoomIdV12` is 19 characters, not
  a real v12 shape: the flipped test needs a 43-character id).

**Matrix spec (primary source: spec.matrix.org `latest` = v1.16+, Appendices → Room IDs; Room version 12; Room version 4
→ Event IDs).**
- Room IDs (`[Changed in v1.16]`): `!opaque_id`; for room versions that need a domain, `!opaque_id:domain` (localpart:
  any non-surrogate code point except `:` and NUL, whole id ≤ 255 bytes). "When a room version requires the
  domain-less format, room IDs are simply the event ID of the `m.room.create` event using `!` as the sigil instead of
  `$`. The grammar is otherwise inherited verbatim." Clients must treat room ids as opaque, case-sensitive strings.
- Room v12 auth rules: the create event has no `room_id`; "the room ID is the event ID of the event with sigil `!`
  instead of `$`".
- Event IDs since room v4: "the reference hash of the event encoded using URL-safe unpadded Base64" (SHA-256, 32 bytes →
  exactly **43** characters of `A-Z a-z 0-9 - _`). So a v12 room id is `^![A-Za-z0-9_-]{43}$`.
- Aliases unchanged: `#localpart:domain` (domain required).

**Every place that parses, validates or compares a Matrix room id** (grep of `bridge-matrix/`, `bridge-telegram/`,
`shared/`, `ui/src/`, `ui/scripts/`):
- `bridge-matrix/src/config.js` `MATRIX_ROOM` (used by `parseBridgeRooms` default `right`): **the bug**. Its error text
  `(!id:server)` also needs the new form.
- `bridge-matrix/src/main.js` `joinRooms`: passes the configured value to `matrix.join` and keys `mxOf`/`radOf` by the
  **returned** room id; `/sync` view and the sync filter use the server's ids. Opaque, no parsing: unchanged.
- `bridge-matrix/src/matrix.js`: `encodeURIComponent` on the id in `/join`, `/rooms/{id}/state`, `/rooms/{id}/send`;
  URL-safe base64 needs no escaping. Unchanged (live-checked above).
- `bridge-matrix/src/relay.js`, `shared/bridge.js`: only Radica room ids (`privroom_…`; `org.radica.bridge.room` is the
  Radica room). Untouched.
- `bridge-telegram/src/telegram.js`: calls `parseBridgeRooms` with its own `CHAT_ID` regex and text: unaffected.
- `ui/src/`: no Matrix room id handling (only bridge display/relay lines). `ui/scripts/matrix-e2e-lib.mjs`
  `bridgeLog` (`joined Matrix room (\S+) for …`) and `bridgeRoomsValue` are already id-agnostic.
- `ui/scripts/matrix-bridge-e2e.mjs`: `room_version: MATRIX_ROOM_VERSION` in `createRoom` (the TASK-100 workaround).
- Docs: `bridge-matrix/README.md` step 2, step 6 example, CapRover step 7, Testing note "creates room version 11 rooms";
  `bridge-matrix/.env.example` comment. `CHANGELOG.md` 5.8.0 TASK-100 entry says the pin exists (history: leave it).

**Side note (no code change, README only):** a v12 id carries no server name, so a homeserver can only join it through an
invite or when it is already in the room (the bridge's `join` sends no `via`/`server_name`). The README already says to
invite the bot; it will say to invite it (or use the alias) for a v12 room on another server. Room upgrades (v11 → v12)
give a new room id: the operator updates `BRIDGE_ROOMS` (the bridge does not follow `m.room.tombstone`; unchanged).

No product decision: accepting a spec-conformant id format is the maintainer's stated goal. `[ui]` is empty: nothing in
the Radica app shows or validates Matrix room ids.

## Plan
**Grammar choice.** Accept exactly three forms on the right of a `BRIDGE_ROOMS` pair:
1. `!localpart:server` (room v1–11), unchanged: `/^![^:\s,=]+:[^\s,=]+$/` part of today's regex.
2. `#alias:server`, unchanged.
3. **New:** `!` + 43 characters `[A-Za-z0-9_-]` (room v12+, MSC4291), no `:`.
Strict 43 rather than "any `!…` without a colon": the spec fixes the shape, and a v11 id pasted without its `:server`
(the likely typo, e.g. `!roomid`) keeps getting the clear "pair ignored" warning at startup instead of a join error retried
every 5 min. Comparison stays plain string equality (ids are case-sensitive, never normalized); the bridge never derives a
server from a room id.

**Files**
- `bridge-matrix/src/config.js` [core]: split the regex into `MATRIX_ROOM_ID_V12 = /^![A-Za-z0-9_-]{43}$/` (exported)
  and the legacy `!id:server` / `#alias:server` pattern; `MATRIX_ROOM` = either (keep it a `RegExp` so
  `parseBridgeRooms(value, name, right, what)` and `bridge-telegram` are unchanged). Comment cites spec v1.16 Room IDs +
  room v4 event ids. Error text: `a Matrix room id (!id:server, or !id for room version 12+) or alias (#alias:server)`.
- `ui/scripts/matrix-e2e-lib.mjs` [core]: drop `MATRIX_ROOM_VERSION` and its comment; fix the `bridgeRoomsValue` doc
  example to show both id shapes.
- `ui/scripts/matrix-bridge-e2e.mjs` [core]: `createRoom` without `room_version` (homeserver default) and without the
  workaround comment; new check `matrix-room-v12` right after room creation: every created id matches
  `MATRIX_ROOM_ID_V12` (imported from `bridge-matrix/src/config.js`, as the script already imports `matrix.js`), so the
  e2e proves this fix instead of passing silently if a homeserver default changes; new check `bridge-config` after the
  bridge log is read: no `pair ignored` in `bridgeLog(...).warnings` (the check that would have caught this bug).
- Tests [test]: `bridge-matrix/src/config.test.js`, `bridge-matrix/src/matrix.test.js`, `bridge-matrix/src/main.test.js`,
  `ui/tests/matrixE2e.test.ts`.
- Docs [test]: `bridge-matrix/README.md`, `bridge-matrix/.env.example`, `CHANGELOG.md` (FIX under 5.8.0).
- `CONTEXT.md`: **Matrix room id** term (done by the architect, below).

**Data shape / wire format:** none. No signed message, contract, log entry or bridge state change: `state.json` rooms are
keyed by the Radica room id, `BRIDGE_ROOMS` is env only. Old configs (`!id:server`, `#alias:server`) parse exactly as
before (`legacy.ts` not involved: no stored record changes).

**Moderation (3 layers):** not applicable, no new content surface. The relayed text keeps going through the existing
paths (Radica side: `isRoomMessageHidden`, Report / Hide Author on bridged lines, TASK-026/074).

**updates.ts / #guide-modal:** none, per the spec (operator-side fix, nothing changes in the Radica app). Precedent to
weigh if the maintainer wants one: TASK-073 (bridge fix) had an entry, TASK-070 did not.

**New CONTEXT.md term:** **Matrix room id** (right side of a `BRIDGE_ROOMS` pair): `!localpart:server` (room v1–11),
`!<43 URL-safe base64>` (room v12+, no server) or `#alias:server`; opaque after parsing.

## Tasks
- [x] [test] test-1: failing tests first in `bridge-matrix/src/config.test.js`: `parseBridgeRooms` accepts a real v12 id
  (`!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE`) alone and mixed with `!x:hs` / `#y:hs:8448`; still rejects `!x`, a
  42- and a 44-character `!…`, `!` + 43 chars containing `+` or `/` (standard base64), and `#alias` without server;
  duplicate detection works on v12 ids; `loadConfig` with a v12 pair → `rooms` has it, `warnings` empty; the error text
  names the v12 form. Run `npm --prefix bridge-matrix test`: the new cases fail, the old ones pass.
  > test: 2026-12-13, 9 new cases in `bridge-matrix/src/config.test.js` (suites "parseBridgeRooms: room version 12
  > ids (TASK-101)", "loadConfig: room version 12 ids (TASK-101)"). `npm --prefix bridge-matrix test`: 64 tests, 56 pass,
  > 8 fail (before: 55/55). Failing as expected: "accepts a 43-character v12 id alone", "accepts v12 ids mixed with
  > !id:server and #alias:server", "catches duplicates on v12 ids", "ids are case-sensitive: a v12 id differing only in
  > case is a different room", "the error text names both id forms and the alias" (asserts `/room version 12/`),
  > "takes a v12 pair with no warnings", "takes v12 next to older ids and aliases with no warnings", "a too-short opaque
  > id is still a pair-ignored warning that names the v12 form". Passing now and must stay so: "still rejects ids that
  > are neither !id:server nor a 43-character v12 id" (`!x`, 42/44 chars, `+`, `/`, `=`, `.`, `#<43>`, `#alias`, bare
  > or `$`-prefixed 43 chars), plus all 55 old cases ("rejects bad ids" unchanged).
- [x] [core] core-1 (after: test-1): `bridge-matrix/src/config.js`: export `MATRIX_ROOM_ID_V12`, accept it in
  `MATRIX_ROOM`, new error text, spec-citing comment (Plan above). `npm --prefix bridge-matrix test` green (incl.
  test-1), `bridge-telegram` tests unchanged.
  > core: 2026-12-13, `bridge-matrix/src/config.js`: exported `MATRIX_ROOM_ID_V12 = /^![A-Za-z0-9_-]{43}$/`, the old
  > pattern kept as `MATRIX_ROOM_SERVER` (`!id:server` / `#alias:server`), `MATRIX_ROOM` = `new RegExp` of both sources
  > joined by `|` (each anchored), still a `RegExp` so `parseBridgeRooms(value, name, right, what)` and `bridge-telegram`
  > are unchanged. Default error text: "a Matrix room id (!id:server, or !id for room version 12+) or alias
  > (#alias:server)". Comment cites spec v1.16+ Room IDs, MSC4291 and room v4 event ids. `npm --prefix bridge-matrix
  > test`: 64/64 pass (8 test-1 cases now green); `npm --prefix bridge-telegram test`: 8/8, no diff in `bridge-telegram/`.
- [x] [core] core-2 (after: core-1): `ui/scripts/matrix-e2e-lib.mjs` drop `MATRIX_ROOM_VERSION` (+ comment, doc example);
  `ui/scripts/matrix-bridge-e2e.mjs` default room version in `createRoom`, drop the workaround comment, add checks
  `matrix-room-v12` and `bridge-config` (Plan above).
  > core: 2026-12-13, `ui/scripts/matrix-e2e-lib.mjs`: `MATRIX_ROOM_VERSION` and its comment gone, `bridgeRoomsValue`
  > doc shows both id shapes. `ui/scripts/matrix-bridge-e2e.mjs`: `createRoom` sends no `room_version` (homeserver
  > default); check `matrix-room-v12` right after the 4 rooms exist (each matches `MATRIX_ROOM_ID_V12`, imported from
  > `bridge-matrix/src/config.js`; detail lists any non-v12 id); check `bridge-config` right after `bridge-bot` (no
  > `pair ignored` in `bridgeLog(...).warnings`; detail lists them). Run `RADICA_HARNESS_PORT=7690 RADICA_MATRIX_PORT=7695
  > nix develop .#e2e --command npm run e2e:matrix`: exit 0, 17 checks ok in 36.1 s, run dir
  > `.testnet-harness/matrix/runs/20261213-172443`, continuwuity 26.11.0 default rooms all `!<43 chars>` (e.g. R1
  > `!Reuw_oooKyhZHeXnB83X58H4SYFon_MhxWaSywWBBS8`), `bridge-config: 0 config warnings`; afterwards 7690/7695 free, no
  > conduwuit/driver/bridge process left. `npx tsc --noEmit` in `ui/` clean.
  > For test-3: `ui/tests/matrixE2e.test.ts` now fails at load (`does not provide an export named
  > 'MATRIX_ROOM_VERSION'`, line 18 import + line 69 assert). With those two lines removed (scratch copy) the rest pass;
  > "room version pin: loadConfig still rejects v12 room ids…" (line 332) still passes (its 19-char id stays rejected)
  > but its name/comment pin the old behaviour and need the flip the task describes. Not edited (tester's file).
- [x] [test] test-2 (after: core-1): `bridge-matrix/src/matrix.test.js` one case: `join`, `isEncrypted`, `sendText` on a
  v12 id hit `/join/%21<id>` and `/rooms/%21<id>/…` (no other escaping); `bridge-matrix/src/main.test.js` one dry run
  with a v12 id in `config.rooms` and `matrix.join` returning it: joined, announcement sent to that id, an inbound
  event in that room reaches Radica.
  > test: 2026-12-13, `bridge-matrix/src/matrix.test.js` suite "room version 12 ids (TASK-101)": `join`, `isEncrypted`,
  > `sendText` on `!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE`. Correction to the task text: the path is
  > `/join/!<id>` and `/rooms/!<id>/…`, **not** `%21`: `encodeURIComponent` keeps `!` (as the existing `/rooms/!r%3Ahs/`
  > cases show), so a v12 id goes into the URL verbatim. `bridge-matrix/src/main.test.js` suite "room version 12 ids
  > (TASK-101)" (the dry-run `world` got an `mx` option and records `join` args and sync filters): the v12 id is passed
  > to `matrix.join` unchanged, `joined Matrix room <v12> for privroom_t1` logged, announcement appended in Radica,
  > outbound chat sent to the v12 room, an inbound `m.room.message` in the v12 room relayed as `[Matrix] alice: from v12`
  > (`mx2rad` set), the sync filter names the v12 room. `npm --prefix bridge-matrix test` 66/66,
  > `npm --prefix bridge-telegram test` 8/8.
- [x] [test] test-3 (after: core-2): `ui/tests/matrixE2e.test.ts`: remove the `MATRIX_ROOM_VERSION` import and assert;
  flip "room version pin…" into "loadConfig accepts v12 room ids": `bridgeEnv` with a 43-char v12 id → in
  `config.rooms`, no warning; plus a 19-char `!s4BrOpaqueRoomIdV12` still ignored. `npm test` in `ui/`.
  > test: 2026-12-13, `ui/tests/matrixE2e.test.ts`: `MATRIX_ROOM_VERSION` import and assert gone (constants test renamed),
  > "room version pin…" replaced by "loadConfig accepts v12 room ids (TASK-101)…": the 43-char v12 id (matches the
  > imported `MATRIX_ROOM_ID_V12`) next to an `!id:server` → both in `config.rooms`, `warnings` empty; the 19-char
  > `!s4BrOpaqueRoomIdV12` → `rooms` empty, `pair ignored`. File 34/34; `npm test` in `ui/` 1317/1317 (34 suites).
- [x] [test] test-4 (after: core-2): run the e2e on default room versions: `nix develop .#e2e` then
  `npm run e2e:matrix` (or `npm run ci:e2e`): all checks incl. `matrix-room-v12` and `bridge-config` pass; note the
  run dir. `npm run build` in `ui/` zero errors.
  > test: 2026-12-13, from the repo root (`e2e:matrix` is a root `package.json` script) `RADICA_HARNESS_PORT=7690
  > RADICA_MATRIX_PORT=7695 nix develop .#e2e --command npm run e2e:matrix`: exit 0, 17 checks ok in 43.4 s, run dir
  > `.testnet-harness/matrix/runs/20261213-172804`; `matrix-room-v12: 4 rooms, all !<43 chars>`, `bridge-config: 0
  > config warnings, no pair ignored`. 7690/7695 free afterwards, no homeserver/bridge/driver process left.
  > `npm run build` in `ui/`: built, zero errors (only the usual chunk-size notice).
  > Recorded gap (accepted): the e2e now only creates v12 rooms, so the `!id:server` form is exercised by unit tests
  > only (`config.test.js`, `matrixE2e.test.ts` bridgeEnv cases, `matrix.test.js`/`main.test.js` with `!r:hs`/`!m:hs`).
- [x] [test] test-5 (after: core-1): docs: `bridge-matrix/README.md` step 2 + step 6 + CapRover step 7 show both id
  forms (`!id:server`, or `!<43 chars>` for room version 12+), step 2 notes a v12 room on another server needs the bot
  invited (or the alias); Testing section drops the "room version 11" bullet; `bridge-matrix/.env.example` comment;
  `CHANGELOG.md` **FIX** under 5.8.0 (TASK-101, files, what changed); check `CONTEXT.md` **Matrix room id** matches the
  code; close the spec (status, `ISSUES.md` row).
  > test: 2026-12-13, `bridge-matrix/README.md`: step 2 names both id forms with a real v12 example, where Element shows
  > it, and that a v12 room on another homeserver needs the bot invited (or the alias); step 6 and CapRover step 7 show
  > `!<43 chars>` and the alias next to `!id:server`; the Testing "room version 11" bullet now says the rooms use the
  > default version, proven by `matrix-room-v12` / `bridge-config`, `!id:server` unit-tested only.
  > `bridge-matrix/.env.example` comment lists the three forms. `CHANGELOG.md` **FIX** at the top of 5.8.0. `CONTEXT.md`
  > **Matrix room id** matches `config.js` (`MATRIX_ROOM_SERVER` `!`/`#` with `:server`, `MATRIX_ROOM_ID_V12`).
  > Root `README.md`: no change (not a new capability, no stale mention). Rules check: no `updates.ts` / `#guide-modal`
  > entry (operator-side, per spec); moderation not applicable (no new content surface). Spec closed, `ISSUES.md` row 🟢.
