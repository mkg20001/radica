# TASK-032: Group description ("info") in the group Info page

## Context & Goal
Maintainer request (2026-11-30, screenshot of group "Radica" Info page): "non c'è la possibilità di inserire delle info del gruppo?" Today a native group (`privroom_…`) has a name, an avatar (`room_avatar` signed event in `room/<id>`, creator/moderators only, see `shared/roomFold.js`), pinned message, members, Group ID — but no description. Use case: say what the group is about and, for a bridged group, where it is reachable (e.g. "Also on Matrix: #radica-bridge:gitter.im"), instead of posting it as a chat message that scrolls away.

Goal: creator and moderators can set/edit/clear a short group description; every member sees it at the top of the Info page.

## Requirements
1. New signed room event (pattern of `room_avatar`): e.g. `{type:"room_info", roomId, description}`; only creator/moderators; last valid one wins; empty clears. Length cap (e.g. 500 chars) enforced on fold and in the UI. Old clients ignore the unknown type (backward compatible).
2. Privacy: other room metadata/messages are E2EE with the room key; the architect checks whether `room_avatar` is stored in clear in the room log and decides whether the description must be sealed with the room key (preferred: members-only, like messages). No plaintext group description on the public log unless the architect shows group names already are.
3. UI (Info page, pages not modals): description shown under the group name/meta; "Edit" for creator/moderators opens an inline editor (textarea + Save/Cancel), no new modal, no native prompt. Links in the description are clickable with the app's existing safe link rendering; plain text otherwise (no HTML).
4. Moderation (AGENTS.md, all 3 layers): `analyzeTextContent` / `maskProfanity` on the description respecting the reader's `maskBadWords`; layer 2: if the author of the latest description is hidden/blocked (`isHiddenAuthor`) or the event is curator-reported/AI-held, fall back to the previous valid description or none; layer 3: Report on the description (`freenet.reportPost` pattern used for room content) for non-authors.
5. Optional, only if trivial: show the description in the group's chat header tooltip / list preview — otherwise skip.
6. Docs: `ui/src/updates.ts`, `#guide-modal`, CHANGELOG, CONTEXT.md (new event type).
7. Tests: fold tests in `ui/tests/` (or shared tests) for authorization, cap, clear, last-wins, non-member/non-mod ignored, sealed round-trip if sealed; `npm test`, `npm run build`.

## Status
🔵 TODO
