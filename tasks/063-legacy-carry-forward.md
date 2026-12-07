# TASK-063: private rooms and DMs not carried forward after the TASK-062 re-key

## Context & Goal
Released 2026-12-07; users report missing messages in the web app. Rooms and DMs are never swept by the attester, so only the client carries them (`ui/src/network.ts`). Old contracts are untouched, so the data can still be recovered. Urgent: the network may drop old copies.

Suspected causes (read from the code, not yet reproduced):
1. `fromLegacy` marks a contract probed before `push`; a failed push is never retried.
2. `legacy()` returns the first generation that answers; if a newer one timed out and an older one answers, the newer messages are left behind for good.
3. `LEGACY_TIMEOUT_MS` is 8 s and legacy lookups use the background gate, even for a room or DM the user has open.
4. When the new contract already holds something, old history arrives only in the background; check that it reaches the open view.

## Requirements
- Reproduce with failing tests first; report any other cause found (including local cache, room list, or key material that could hide messages).
- Mark done only after every generation was answered and the push succeeded.
- Merge all generations that hold state.
- A room or DM in use gets a long timeout and priority.
- Users already marked as probed must probe again automatically (new mark name).
- No wasm, contract, delegate or web container change.
- Smallest change. Nothing is published to the network.

## Status
🟢 DONE (2026-12-07)

## Reality check (2026-12-07)
**Root cause, not in the list above: `fromLegacy` deadlocks. Reproduced.**
`getText` (new key not found / timeout) -> `fromLegacy` -> `push` -> `!known` -> `this.get(id)` -> returns the `inflightGet` promise that is waiting for this very `push`. It never settles. Repro (fake api: new key "Contract not found", legacy key answers): `net.get("log:room/privroom_1")` still pending after 2 s, `puts=0`. `inflightGet` came with 25b379be (2026-11-25), so this is the first re-key to run it.
Effects, for every contract that has old data and nothing under the new key:
- The read never returns: room, DM, inbox (so no `room_ref` / `dm_ref`), feed. `syncPrivateRooms` stalls with it.
- The old state is never PUT. The mark was already written (and is `durable` on the node), so a reload reads "not found" and shows nothing.
- Sending also hangs (`push` -> `get` -> same loop). Messages typed in that state exist only in page storage; the sandboxed web app does not persist `freenet_log_*`, so a reload loses them. Not recoverable by this task.

Listed suspects:
1. **Confirmed** (mark written before `push`).
2. **Confirmed** (`legacy()` returns the first answer). `loadDmHistory` uses it too. Also, `legacy()` counts "Contract not found" as a failed lookup.
3. **Confirmed**, and the stdlib caps every request at 30 s (`REQUEST_TIMEOUT_MS`), so 45 s is really 30 s.
4. **Likely** (read, not reproduced): the view depends on the node echoing our own update; otherwise a live contract is not reread for 10 min (`LIVE_RECHECK_MS`).

Also found: merging generations on the client and pushing once could exceed `MAX_ENTRIES` / `MAX_STATE_BYTES` and be refused whole. Push each generation on its own and let the contract merge.

Checked, not causes:
- Room list (`privrooms:`), room keys, read keys, ratchet sessions and Secret Chat plaintext live in the identity delegate, which did not change. The web container address did not change.
- `compactLog` on `room/` and `dm/` only collapses state slots (`chat_read` etc.); messages and room descriptors stay. On `inbox/` it drops DM entries by design (kept as DM history).
- The new log contract keeps old entries (v1 unsigned-PoW included); `update_state` drops only others' future-dated ones.
- Large pushes are chunked by the stdlib.

## Plan
Only `ui/src/network.ts` and the one `legacy()` caller. No wasm, contract, delegate, container or wire change; old records are read as today.

### `network.ts`
- `push`: break the loop and decide PUT/update from `known`:
  `if (!this.known.has(id) && !this.probing.has(id)) await this.get(id, true).catch(() => null);` then `if (!this.known.has(id))` PUT (and add to `known`), else update. The node merges a PUT with existing state.
- `legacy(id, generations)` -> `{ states: T[] (newest first), complete: boolean }`. All generations looked up in parallel; "not found" or empty is an answer, any other error makes `complete` false; never throws for a failed lookup. Interactive ids (`isInteractiveContract`): own `legacyGate = limiter(8)` and `TIMEOUT_MS`; others: `bgGate` and `LEGACY_TIMEOUT_MS`.
- `fromLegacy`: push every state, **oldest first**, each compacted as today, a failure not stopping the others. Mark only when `complete` and every push succeeded. Return the newest state found even if pushes failed (it is shown), or null when none.
- New mark prefix `radica_legacy_probed2` (still matches the durable prefix in `storageKeys.ts`), so everyone probes again.
- After at least one successful push: `setTimeout(() => this.onChange(id))`, once per id per session (`notified` set; without it an incomplete probe would loop). The timer runs after `inflightGet` is cleared, so the reread sees the merged state.
- `// shortcut:` a generation that never answers (or a state the contract refuses) is asked and re-pushed on every read; per-generation marks if the traffic matters.
- Replace the `constructor(private onChange)` parameter property with a field, so a test can import the module under `--experimental-strip-types`.

### `freenet.ts`
`loadDmHistory`: keep the entries of all `states`, mark only when `complete`; new mark `radica_dm_history_v2_<me>`.

### Moderation
No new content surface. Carried entries go through the same folds (blocked authors, reports, AI holds); Report / Hide Author unchanged.

### Terms
`CONTEXT.md`: Carry-forward.

### Release (maintainer)
Publish the web app as soon as the tester passes. Old copies are only on the network until it drops them, and a contract is carried only when someone with the fix opens it.

## Tasks
- [x] [core] core-1: `ui/src/network.ts` changes above.
- [x] [core] core-2 (after: core-1): `ui/src/freenet.ts` `loadDmHistory`.
- [x] [ui] ui-1: `ui/src/updates.ts` entry (missing rooms and messages come back: open the chat or room; a message sent today that never got a double tick may need sending again).
- [x] [test] test-1 (after: core-1): `ui/tests/legacyCarry.test.ts`, fake api on `net.connect`, `fetch` stubbed, `module.register` hook for the `?url` imports. Write first and see it fail on master. Cases: (a) new key not found + old state: `get` resolves, PUT happens; (b) `push` of a new message in that state resolves; (c) failed push: not marked, next read retries; (d) newer generation times out, older answers: pushed, not marked; (e) two generations hold state: both pushed, oldest first; (f) all "not found" or answered: marked; (g) old `radica_legacy_probed` mark does not stop a probe; (h) `onChange` fires once after a background carry.
- [x] [test] test-2 (after: core-2, ui-1): `npm test`, `npm run build`, `npm --prefix ui run cli:build`; `git diff master --stat` shows no wasm, contract or delegate change; `CHANGELOG.md`; close the spec and `ISSUES.md` row.
