# TASK-074: a group bridged to Matrix and Telegram relays between them

## Context & Goal
A Radica group with both bridges gets Matrix and Telegram messages, but neither bridge forwards what the other one
posted: Matrix users never see Telegram users and vice versa. Cause: `selectOutbound` (`bridge-matrix/src/relay.js`)
skips messages of every bridge in `room.bridges`, not just its own (documented as a v1 limit).

## Requirements
1. A relay line posted by another bridge of the room, from a different network, is forwarded with the original
   sender's name and network (e.g. `alice (Matrix): hi`).
2. No loops: own messages, relay lines of the same network, and bridge messages that are not relay lines
   (announcement) are never forwarded. `parseRelay` is trusted only for senders in `room.bridges`.
3. Both bridges (shared `bridge-matrix/src/`). Update the limit in both READMEs.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
Confirmed. `selectOutbound` (`bridge-matrix/src/relay.js`) skips `sender === me || skipOutbound(sender, room.bridges)`;
`ui/index.html` (`#guide-modal`) and `bridge-telegram/README.md` document the limit. Repro: the existing test
"loop guard: own and other bridges' messages skipped" expects `send: []` for another bridge's message.

Loop risk the requirements miss: if a third-party bridge (e.g. mautrix-telegram) also links the same Matrix room and
Telegram group, a cross-forwarded line is copied back to the other side as a normal user message, relayed into Radica,
and cross-forwarded again, forever (today the echo stops after one hop). Telegram bots do not see other bots, but a
puppet or user-account relay is visible. Hence the echo guard below.

## Plan
- `bridge-matrix/src/relay.js`:
  - `selectOutbound`: skip only `sender === me` among bridges; items from another bridge get `bridged: true`
    (`skipOutbound(sender, room.bridges)`). Member, delete, floor and cursor guards unchanged.
  - New pure `crossRelay(plain, label)` -> `{name, text}` or `null`. Null when `parseRelay(plain)` is null
    (announcement, other bridge chatter), when `net === label.toLowerCase()`, or when `text` matches
    `/\((?:Matrix|Telegram)\): /` (echo of an already cross-forwarded line). `name` = the first 53 code points of the
    parsed name + ` (Matrix)` / ` (Telegram)`, so `cleanName`'s 64 cap in `radicaToMatrix` never cuts the suffix.
- `bridge-matrix/src/main.js` `pushRadica`: after decrypt, for `m.bridged` call `crossRelay(plain, label)`; null ->
  `markSkipped`; else `radicaToMatrix` with its `name` and `text` (no `nameOf` lookup). Rate limit, retry and
  `org.radica.bridge` tag unchanged. Telegram uses the same loop, no change in `bridge-telegram/src`.
- `shared/bridge.js`: only the `skipOutbound` comment (it now identifies bridge authors). The UI also uses it: do not
  change its behavior.
- Data / wire format: none. Skipped ids already sit in `rs.seen`, so upgrading backfills nothing.
- Trust: `parseRelay` runs only for senders in `room.bridges`; a member typing `[Matrix] x: y` is forwarded as their
  own message, as today.
- Moderation (3 layers): no new Radica content or UI surface. Local masking and Report / Hide on relay lines (bridge
  key) unchanged; outbound keeps the member and delete guards.
- Limits to document in both READMEs: do not also link the same two rooms with another bridge (duplicates; the echo
  guard stops the loop); a line containing `(Matrix): ` or `(Telegram): ` is not cross-forwarded; deleting on one
  network removes the Radica copy, not the copy on the other network.
- `CONTEXT.md`: **Loop guard** updated, **Cross relay** added (done by the architect). Both bridges must be updated.

## Tasks
- [x] [core] core-1: `bridge-matrix/src/relay.js` (`selectOutbound` tag, `crossRelay`), `bridge-matrix/src/main.js` `pushRadica`, `skipOutbound` comment in `shared/bridge.js`, as in the Plan.
- [x] [ui] ui-1: `ui/index.html` `#guide-modal` bridge section (replace the "both bridges" sentence), entry at top of `UPDATES` in `ui/src/updates.ts` (say the bridge operator must update the container).
- [x] [test] test-1 (after: core-1): `bridge-matrix/src/relay.test.js` (update the loop guard test; `crossRelay`: other net, same net, announcement, echo marker, 64-char name keeps suffix) and one `main.test.js` tick (other bridge's `[Telegram]` line reaches Matrix as `name (Telegram): text`; a member's fake relay line keeps the member's name). Run `npm test` in `bridge-matrix`, `bridge-telegram`, `ui`; `npm run build` in `ui`.
- [x] [test] test-2 (after: core-1, ui-1): Limits in `bridge-matrix/README.md` and `bridge-telegram/README.md` (remove the old "does not relay" line), `CHANGELOG.md`, `README.md` bridge bullets, close the spec and `ISSUES.md` row.
