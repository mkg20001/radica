# TASK-071: Telegram bridge

## Reality check (2026-12-08)
- No Telegram bridge exists (only Telegram-via-mautrix). Nothing shipped.
- **Merge order**: TASK-070 (`origin/fix/bridge-drop-invite-log`, `1687a5a5`) is not in this branch. It rewrites the same `bridge-matrix/src/{main,relay}.js`. Bring it in before `core-2` (PR #510 merged into master, then merged here), or the Telegram bridge inherits invite logging (requirement 9) and the refactor conflicts. `ISSUES.md` / `CONTEXT.md` are locally modified: stash around that merge.
- The UI says "Matrix" everywhere a bridge appears, and cannot know a bridge key's network: `room_bridge.net` is hardcoded `"matrix"` and no fold or reader uses it.
- Only protocol-level items: the `room_bridge` entry and the relay-line plaintext `[Matrix] <name>: <text>`. Consent (`room_bridge` + operator pair) is network-neutral already.

## Context & Goal
Maintainer wants a Telegram bridge like the Matrix one (`bridge-matrix/`), running in the same Docker container (`attester/start.sh`, `attester/Dockerfile.caprover`).

## Requirements
1. `bridge-telegram/`: Telegram Bot API via `getUpdates` long polling and native `fetch`. No webhook, port or new dependency.
2. Config: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ROOMS=privroom_x=-100…` (bad pair = warning, ignored). The token never appears in logs or errors (it is part of the API URL).
3. v1: text only, both ways, sender name shown. No media, edits or deletes; no backfill.
4. Same guarantees as Matrix: two-party consent (group owner adds the bridge key + operator lists the pair), loop guard, rate limit, persisted offset/state, no duplicate on restart.
5. Reuse the Radica-side logic of `bridge-matrix` (move to `shared/` or import) instead of copying it. Matrix bridge behaviour unchanged.
6. Own bridge key and data dir (`$DATA_DIR/telegram`). `start.sh` service name `telegram`, opt-in when `TELEGRAM_BOT_TOKEN` is set; usable in `RADICA_SERVICES`. A crash restarts only that bridge.
7. UI: adding a bridge key must warn truthfully for Telegram too (Telegram reads relayed messages in clear). Content from Telegram goes through the same moderation, Report and Hide as Matrix-bridged messages.
8. Docs: `bridge-telegram/README.md` (BotFather, `/setprivacy` off, finding the chat id, limits), `updates.ts`, `#guide-modal`, `README.md`, `CHANGELOG.md`, `CONTEXT.md`.
9. No invite logging (TASK-070, PR #510, removes it from the Matrix bridge; may not be merged yet).
10. Docs guide users to run their OWN bridge without the attester (Matrix and/or Telegram), CapRover (`RADICA_SERVICES=bridge` / `telegram`) and plain Docker: env vars, persistent `/data` (holds the key), key in the logs, adding it in Radica; linked from `attester/README.md`. Overrides "no standalone Docker" only as far as needed (maintainer, 2026-12-08).

## Status
🟢 DONE (2026-12-08)

## Plan

### Design
The Telegram client implements the five methods `createBridge` already calls (`whoami`, `join`, `isEncrypted`, `sync`, `sendText`) and `sync` answers in Matrix `/sync` shape. Consent, queue, loop guard, rate limits, state and moderation stay one code path, imported from `bridge-matrix/src/` (no move to `shared/`; `Dockerfile.caprover` already copies it).

### `bridge-matrix/src/` (defaults keep Matrix behaviour)
- `main.js`: `createBridge` takes `net = {label, toRadica, announcement, hint, warnOwn}`, default = today's Matrix values. `label` replaces "Matrix" in log lines. `pushRadica` saves after **each** sent message (Telegram has no `txnId`). Export the body of `main()` (key, state file, `openLogs`, loop) as `run({config, client, net, keyHint})`.
- `relay.js`: `planInbound(..., toRadica = matrixToRadica)`.
- `config.js`: export the shared env part (`FREENET_WS`, `RADICA_APP`, `DATA_DIR`, wasm paths, `POLL_MS`, `RADICA_MAX_PER_MIN`) and let the pair parser take env name and right-side regex.

### `bridge-telegram/` (`package.json`, `src/{main,telegram}.js`, `README.md`)
- Config: `TELEGRAM_BOT_TOKEN` (format-checked, never echoed, non-enumerable), `TELEGRAM_ROOMS` (right side `-\d+`; bad pair = warning), `TELEGRAM_MAX_PER_MIN` (default 20, mapped to `matrixMaxPerMin`). Key is always `$DATA_DIR/bridge.key`: ignore `BRIDGE_KEY_FILE`, `BRIDGE_ROOMS` and `MATRIX_*`, which share the container env.
- `whoami`: `getMe` -> `{user_id: String(id)}`; warn if `can_read_all_group_messages` is false (admin bots read all anyway).
- `join`: `getChat`; `isEncrypted`: false.
- `sync`: `getUpdates`, `offset` = `since`, `allowed_updates: ["message","my_chat_member"]`, `timeout` in seconds; `next_batch` = last `update_id` + 1 as string. No `since` (first start): `offset=-1`, no events, `"0"` when empty (no backfill).
  - text message -> `m.room.message` / `m.text`, `event_id` = `chat:message_id`, `origin_server_ts` = `date*1000`; name = `sender_chat.title`, else first + last name, else username (into `names`). Non-text is ignored.
  - bot `left`/`kicked`, or `migrate_to_chat_id` (log the new id) -> `rooms.leave` (existing stop).
- `toRadica`: drop own bot id and empty text, else `relayText(name, text, "[Telegram]")`. No Matrix reply stripping (a leading `>` is real text).
- `sendText`: `sendMessage` with `body` only, no `parse_mode`.
- Errors: own error with method, `status`, `description`; token scrubbed; never pass on a `fetch` error message or URL (only `e.name`). 429: sleep `parameters.retry_after`, then throw (the loop retries). `hint`: 401/404 bad token, 409 another poller or a webhook is set.
- Limit to document: if Telegram accepts a message but the answer is lost (or the process dies before the save), it is posted twice.

### Wire format
- Relay line gains a second tag: `[Telegram] <name>: <text>`. `shared/bridge.js` (+ `.d.ts`): `relayText(name, text, tag = "[Matrix]")`; `parseRelay` accepts both and returns `net: "matrix" | "telegram"`. Existing `[Matrix]` lines parse as before. `legacy.ts` untouched.
- Old Radica builds show a Telegram line raw, from "Matrix bridge", under the Matrix badge; the Telegram announcement is what tells their users the truth.
- `room_bridge`: the UI stops writing `net: "matrix"` (unread, false for Telegram). Old entries that have it fold unchanged.

### UI
Network-neutral wording: "Bridge" (`BRIDGE_NAME`), "Add bridge", "Bridged" badge. Notice and add-confirm say: copies messages in clear to a Matrix room or a Telegram group; Matrix servers / Telegram can read them. Per message: "via Matrix" or "via Telegram" from the parsed `net`. No network picker, no new field.

### Container
`attester/start.sh`: `run_bridge` takes name, script and data subdir. Matrix stays `[bridge]` / `$DATA_DIR/bridge`; Telegram is `[telegram]` / `$DATA_DIR/telegram`. Unset `RADICA_SERVICES`: Telegram starts when `TELEGRAM_BOT_TOKEN` is set, else `telegram bridge: off (TELEGRAM_BOT_TOKEN not set)`. `telegram` listed without the token: exit 2. `Dockerfile.caprover` copies `bridge-telegram/{package.json,src}`.

### Moderation (3 layers)
No new display path, no media. 1: `maskedRelay` masks name and text. 2: `isRoomMessageHidden` on the bridge key. 3: Report on the message, Hide bridge. All apply once `parseRelay` knows `[Telegram]`.

### CONTEXT.md terms
Telegram bridge; Relay line gains the `[Telegram]` tag. Update "Bridge display name" when the UI ships (`ui-1`).

### Skipped
Standalone Dockerfile/compose, media placeholders, edits, deletes, channels. A room with both bridges does not relay Matrix <-> Telegram (existing loop guard): document it.

## Tasks
- [x] [core] core-1: `shared/bridge.{js,d.ts}` second tag and `net`; `ui/src/bridge.ts` `BRIDGE_NAME = "Bridge"`, `maskedRelay` returns `net`; `ui/src/privateRooms.ts` drop `net: "matrix"` and neutral comment.
- [x] [core] core-2: `bridge-matrix/src/{main,relay,config}.js` seams as in Plan, existing Matrix tests unchanged and green (needs TASK-070 merged).
- [x] [core] core-3: `bridge-telegram/{package.json,src/telegram.js,src/main.js,README.md}` (README: BotFather, `/setprivacy` off then re-add the bot, finding the chat id, privacy, limits, CapRover env); `.gitignore` `bridge-telegram/{.env,data/}` (after: core-1, core-2).
- [x] [core] core-4: `attester/start.sh`, `attester/Dockerfile.caprover`, `attester/README.md` `RADICA_SERVICES` values (after: core-3).
- [x] [ui] ui-1: `ui/src/{messengerFormat,messengerChat,messengerDrawer}.ts` neutral wording, truthful notice/confirm, "via <network>" tag; `CONTEXT.md` Bridge display name (after: core-1).
  > note (core): the bridge READMEs and logs call the button **Add bridge**; use that exact label.
- [x] [ui] ui-2: `ui/index.html` `#guide-modal` bridge section covers Telegram (including the maplesyrup text naming "Add Matrix bridge"); `ui/src/updates.ts` entry (after: ui-1).
- [x] [test] test-1: `ui/tests/bridgeRelay.test.ts`: `[Telegram]` parse, non-bridge sender cannot spoof it, `[Matrix]` unchanged, mask/hide on Telegram lines (after: core-1).
  > note (core): 2 old assertions in this file now fail by design: `BRIDGE_NAME` is "Bridge", `maskedRelay` returns `net` too.
- [x] [test] test-2: `bridge-telegram/src/telegram.test.js` with fake `fetch`: update mapping, first-start offset, leave/migrate, own-bot drop, token absent from every error and log, bad pair warning; one `createBridge` dry run (consent, both ways, restart with saved state = no resend) (after: core-3).
- [x] [test] test-3: `attester/src/start.test.js` telegram opt-in, own data dir, crash restarts only it, updated valid-services list (after: core-4).
  > note (core): valid list is now `attester, bridge, telegram` (existing assertions need it). On Windows all of `start.test.js` fails (exit 127, URL pathname); run it on POSIX. Docker daemon was down: image build and `docker run` from the READMEs are untested.
- [x] [test] test-4: `npm test` in `bridge-matrix`, `bridge-telegram`, `attester`, `ui`; `npm run build`; grep `ui/` for stale "Matrix bridge" strings and assertions; `CHANGELOG.md`, `README.md`; close spec (after: all). Note: `bridge-*` tests are not in CI; key-mode and `start.sh` tests need POSIX.
  > result (2026-12-08): ui 871/871, build ok, bridge-telegram 8/8, attester 67 pass 1 skipped (start.sh run in Git Bash on Windows), bridge-matrix 45/48 (3 known Windows-only: path separators, key mode 600). Docker image build still untested.
