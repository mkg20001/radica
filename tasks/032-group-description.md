# TASK-032: Group description ("info") in the group Info page

## Context & Goal
Maintainer request (2026-11-30, screenshot of group "Radica" Info page): "non c'è la possibilità di inserire delle info del gruppo?" Today a native group (`privroom_…`) has a name, an avatar (`room_avatar` signed event in `room/<id>`, creator/moderators only, see `shared/roomFold.js`), pinned message, members, Group ID — but no description. Use case: say what the group is about and, for a bridged group, where it is reachable (e.g. "Also on Matrix: #radica-bridge:gitter.im"), instead of posting it as a chat message that scrolls away.

Goal: creator and moderators can set/edit/clear a short group description; every member sees it at the top of the Info page.

## Reality check (2026-11-30)
- Not shipped: no `room_info` / `description` in `shared/`, `ui/src/` (grep), no entry in `ui/src/updates.ts`.
- `room/<id>` is a public log. What is sealed today: the group **name** (`name_encrypted`, sealed with the room key in `ui/src/nativeRooms.ts:30`, re-sealed with the new key on every kick in `kickMemberFromPrivateRoom` `ui/src/privateRooms.ts:630` and carried by `room_kick.name_encrypted`) and chat text (`sym:` in `sendPrivateRoomMessage`). What is in clear: `room_avatar.avatar_url` (`privateRooms.ts:274`) and the descriptor's `avatar_url`.
- **Decision (req 2): sealed.** The description is text like the name, so it follows the name, not the avatar: `sym:` ciphertext with the room key, members-only. Consequence the plan must handle: a kick rotates the key, so the kicker re-seals the current description into `room_kick` exactly like `name_encrypted`; a kick without it (old client) drops the description (it could no longer be opened anyway).
- Req 4 layer 2 fallback: "previous valid description **or none**" -> **none** (no history kept in the fold). Only creator/moderators can write it, so a hidden/reported one is rare.
- Req 5 (header tooltip / list preview): **skipped**, it needs an async decrypt per list row; not trivial.

## Requirements
1. New signed room event (pattern of `room_avatar`): e.g. `{type:"room_info", roomId, description}`; only creator/moderators; last valid one wins; empty clears. Length cap (e.g. 500 chars) enforced on fold and in the UI. Old clients ignore the unknown type (backward compatible).
2. Privacy: other room metadata/messages are E2EE with the room key; the architect checks whether `room_avatar` is stored in clear in the room log and decides whether the description must be sealed with the room key (preferred: members-only, like messages). No plaintext group description on the public log unless the architect shows group names already are.
3. UI (Info page, pages not modals): description shown under the group name/meta; "Edit" for creator/moderators opens an inline editor (textarea + Save/Cancel), no new modal, no native prompt. Links in the description are clickable with the app's existing safe link rendering; plain text otherwise (no HTML).
4. Moderation (AGENTS.md, all 3 layers): `analyzeTextContent` / `maskProfanity` on the description respecting the reader's `maskBadWords`; layer 2: if the author of the latest description is hidden/blocked (`isHiddenAuthor`) or the event is curator-reported/AI-held, fall back to the previous valid description or none; layer 3: Report on the description (`freenet.reportPost` pattern used for room content) for non-authors.
5. Optional, only if trivial: show the description in the group's chat header tooltip / list preview — otherwise skip.
6. Docs: `ui/src/updates.ts`, `#guide-modal`, CHANGELOG, CONTEXT.md (new event type).
7. Tests: fold tests in `ui/tests/` (or shared tests) for authorization, cap, clear, last-wins, non-member/non-mod ignored, sealed round-trip if sealed; `npm test`, `npm run build`.

## Status
🟢 DONE (2026-11-30)

## Plan
Reuse: `room_avatar` branch of `foldRoom` (`shared/roomFold.js`), `setRoomAvatar` / `getPrivateRoomDecryptedName` / kick re-seal of `name_encrypted` (`ui/src/privateRooms.ts`), `encryptWithSymmetricKey` / `decryptWithSymmetricKey`, `isRoomMessageHidden` (`ui/src/bridge.ts`) for layer 2, `deps.onReportMessage` (`reportChatMessage` -> `freenet.reportPost`, target `<author>:<id>`) for layer 3, `deps.onHideAuthor`, `maskProfanity` + `deps.maskBadWords`, `renderChatText` (`ui/src/caption.ts`, escaped + safe links) for display.

### Signed event (in `room/<id>`)
```
{ type: "room_info", roomId, id: "rinfo_<ts>_<rand>", description_encrypted: "sym:..." }   // "" clears
room_kick gains: description_encrypted?: "sym:..." (re-sealed with the new key, same as name_encrypted)
```
- Fold (`foldRoom`): a separate `info` variable (NOT on the descriptor; a republished `private_room` never sets or clears it, any `description` inside `b.room` is deleted). `room_info` from creator/moderator: `""` -> `info = null`; string starting `sym:` and `length <= 4096` -> `info = {enc, by: author, id}`; anything else ignored. Ordered fold = last valid wins. `room_kick` (valid one): `info = b.description_encrypted` valid ? `{enc, by: kicker, id: info?.id ?? b.description_id}` : `null`. End: `room.description = info` or deleted.
- `PrivateRoom.description?: { enc: string; by: string; id: string }` (`ui/src/types.ts`; `shared/roomFold.d.ts` uses that type).
- Cap: 500 chars plaintext, checked on write (manager throws) and on read (decrypted text > 500 or `[Encrypted…` -> none); 4096 chars ciphertext in the fold.
- Back compat: old clients ignore the unknown type and the extra `room_kick` field; old logs have no `room_info` -> no description. No `legacy.ts` change.

### Manager (`ui/src/privateRooms.ts`)
- `setRoomDescription(identity, roomId, text)`: creator/mod check (same as `setRoomAvatar`), trim, >500 throws, seal with `getPrivateRoomKey`, `logAppend room_info`, set local `room.description` via `replacePrivateRoom`, `notifyListeners`. No broadcast of the plaintext.
- `getRoomDescription(identity, room): Promise<{text, by, id} | null>`: decrypt `room.description.enc`, apply caps.
- Kick: before rotating, read the current description text, re-seal with `newRoomKey`, put `description_encrypted` (+ keep `room.description` locally) in the `room_kick` body.
- `mergeFoldedRoom`: `description: room.description` (fold authoritative, like `bridges`). `mergeRemotePrivateRooms`: keep `existing.description`, drop the incoming one (broadcasts are not trusted, like `bridges`).
- `ui/src/freenet.ts`: facades `setRoomDescription`, `getRoomDescription`.

### UI (Info drawer, `ui/src/messengerChat.ts` + `messengerChat.css`)
- Under `.rm-drawer-handle`: `<div class="rm-drawer-desc">` filled after async decrypt; text `renderChatText(mask ? maskProfanity(t) : t, deps.getAuthorDisplayName)`; empty + not owner/mod -> nothing.
- Owner/mod: "Edit" / "Add description" link -> inline `<textarea maxlength=500>` + counter + Save/Cancel in place (no modal, no `prompt`). Save: `analyzeTextContent(text)`; if `isToxic` or `containsPII`, `confirmDialog` warn before saving (house pattern, articlesPage/greenhousePage). Then `freenet.setRoomDescription`, rerender.
- Non-author: small Report (-> `deps.onReportMessage(by, id, reason)` via `promptDialog`) and Hide author (`deps.onHideAuthor(by)`).
- Layer 2: new optional dep `isRoomContentHidden?: (room, author, id) => boolean`; when true the description shows as none. Wired in `ui/src/main.ts` with `isRoomMessageHidden({id, sender: by}, room, {policy: getModerationPolicy([]), held: freenet.aiHeldTargets(), me})` (same as line 9705). The author always sees their own (built into `isRoomMessageHidden`).

### Moderation (3 layers)
1. `maskProfanity` on render respecting `maskBadWords`; `analyzeTextContent` warning on save.
2. `isRoomMessageHidden` on `<by>:<id>`: hidden author, curator-reported, AI-held -> no description (author still sees it).
3. Report + Hide author on the description for non-authors.

### CONTEXT.md
- **Group description** (`room_info`): sealed with the room key, creator/moderators only, last valid wins, `""` clears, 500 chars; re-sealed in `room_kick`; a descriptor never carries it.

## Tasks
- [x] [core] core-1 `shared/roomFold.js` + `shared/roomFold.d.ts`: `room_info` branch and `room_kick.description_encrypted` re-seal in `foldRoom` as in Plan (separate `info` state, descriptor never sets it, 4096 cap, `""` clears).
- [x] [core] core-2 `ui/src/types.ts` (`PrivateRoom.description`), `ui/src/privateRooms.ts` (`setRoomDescription`, `getRoomDescription`, kick re-seal, `mergeFoldedRoom` / `mergeRemotePrivateRooms` handling), `ui/src/freenet.ts` facades. (after: core-1)
- [x] [ui] ui-1 `ui/src/messengerChat.ts` + `ui/src/messengerChat.css`: description block in the Info drawer, inline editor (owner/mod), Report / Hide author (non-author), `maskProfanity`, `analyzeTextContent` warning, new dep `isRoomContentHidden`. (after: core-2, uses its facades only)
- [x] [ui] ui-2 `ui/src/main.ts`: wire `isRoomContentHidden` with `isRoomMessageHidden`. (same agent as ui-1)
- [x] [ui] ui-3 `ui/src/updates.ts` entry (2026-11-30) + `ui/index.html` `#guide-modal`: group description in Info, members-only, creator/moderators edit. (after: ui-1)
- [x] [test] test-1 `ui/tests/roomInfo.test.ts`: `foldRoom` with `room_info` - creator and moderator set, plain member / non-member ignored, last wins, `""` clears, >4096 / non-`sym:` ignored, republished descriptor does not set or clear it, valid kick with `description_encrypted` replaces `enc` keeps `id`, kick without it drops it. (after: core-1)
- [x] [test] test-2 extend `ui/tests/privateRooms.test.ts`: `setRoomDescription` -> `getRoomDescription` round trip (sealed: log body holds no plaintext), >500 throws, non-mod throws, description still readable after a kick (re-seal). (after: core-2)
- [x] [test] test-3 `npm test`, `npm run build`, `graphify update .`; check the 3 moderation layers in the UI, `CONTEXT.md` term, `CHANGELOG.md` entry, `README.md` (no change expected), close the spec and its `ISSUES.md` row. (after: all)
  > tester: `ui/tests/roomInfo.test.ts` (10) + `privateRooms.test.ts` round trip; ui `npm test` 740/740 (includes them), `npm run build` ok, attester `start.test.js` 9/9, bridge-matrix 50/50; 3 moderation layers verified in `messengerChat.ts` / `main.ts`; CONTEXT term present; CHANGELOG entry added; README unchanged (per plan); `graphify` not installed, skipped.
