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
⚪ TODO (queued after TASK-100)
