# TASK-099: Founder creates and links a community chat from the banner

## Context & Goal
Maintainer: when an admin is on a community they created and it has no private chat linked, show a button that
creates one and links it.

## Requirements
1. Community banner (`ui/index.html`, `selectCommunity` in `ui/src/communities.ts`): button **Create community chat**,
   shown only to the creator when `extractLinkedRoomIds(description)` is empty.
2. Click: confirm (say that the invite link goes in the public description, so anyone who reads it can join), then
   `freenet.createPrivateRoom` (a group, named after the community), `inviteLinkOf`,
   `upsertLinkedRoomInDescription`, `freenet.updateCommunity` (keep `require_trusted_to_post`). Reuse the existing
   flows; busy state on the button, no double creation; if linking fails, say the group exists and can be linked from Edit.
3. Guide, updates entry, CHANGELOG, README if it describes community chat linking.
4. No new test framework; unit test only if pure logic is added.

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
- Not shipped; nothing it rests on is removed. All helpers exist (`createPrivateRoom`, `inviteLinkOf`, `extractLinkedRoomIds`, `upsertLinkedRoomInDescription`, `updateCommunity`, `confirmDialog`).
- **Truncation is real.** `logfold.ts` cuts descriptions with `.slice(0, 2000)`; `createCommunity` / `updateCommunity` do not check, and the textarea `maxlength="2000"` does not apply to values set by code. A link is ~330 chars (much longer with a non-Latin community name), so it can be cut and leave a broken key. The Edit dialog has the same bug today.
- **Stale community is real.** The user can switch community (or identity) during the awaits, and another mod can edit the description meanwhile.

## Plan
- `ui/src/logfold.ts`: export `COMMUNITY_DESC_MAX = 2000` and `assertCommunityDesc(desc)` (throws a readable error past the limit), use the constant in the fold's two `slice` calls. Fold behaviour unchanged, old records stay readable, no wire change.
- `ui/src/freenet.ts`: `createCommunity` and `updateCommunity` call `assertCommunityDesc(description.trim())` before appending. This also fixes the Edit dialog (its catch already shows `err.message`).
- `ui/index.html`: `#comm-chat-btn` in `.comm-banner-actions`, hidden by default.
- `ui/src/communities.ts`:
  - `selectCommunity`: show only if `isOwner` and `extractLinkedRoomIds(description)` is empty and no chat was already created for this id this session; disabled with "Creating..." while in flight.
  - Click: capture `identity` and `comm` before the first await. Before `confirmDialog`, check the length will fit: run `upsertLinkedRoomInDescription` with `buildPrivateRoomInviteLink` on a placeholder room (`privroom_<Date.now()>_<32 zeros>`, `creator: identity.pubkey`, 32 zero bytes, `comm.name`); if over `COMMUNITY_DESC_MAX`, toast "shorten the description first" and create nothing.
  - Then `createPrivateRoom(identity, comm.name, [])`, mark the id as done, `inviteLinkOf`. Abort linking if `S.currentIdentity.pubkey` changed.
  - Re-read with `freenet.getCommunity(comm.id)` right before writing; upsert into that fresh description, keep its name and `require_trusted_to_post`. If it gained a link meanwhile, do not add another.
  - Afterwards reload `S.allCommunities`; update `S.activeCommunity` / `S.selectedRedditCommunity` and call `selectCommunity(updated, true)` only if the id still matches what is on screen.
  - Any failure after the group exists (including a null link): toast that the group was created and can be linked from Edit.
- Moderation: no new user content (the group takes the already published community name); existing report / hide / moderation paths apply. Nothing to add in the 3 layers.
- `CONTEXT.md`: no new terms.

## Tasks
- [x] [core] core-1: `COMMUNITY_DESC_MAX` + `assertCommunityDesc` in `logfold.ts`, call it in `createCommunity` / `updateCommunity` (`freenet.ts`).
- [x] [ui] ui-1: banner button and click flow per Plan (`index.html`, `communities.ts`). after: core-1
- [x] [ui] ui-2: `#guide-modal` "Communities and moderators" (say the public link lets any reader join), `updates.ts` entry, one clause in README "Linked Private Groups" bullet, CHANGELOG. after: ui-1
- [x] [test] test-1: `tests/logfold.test.ts`: 2000 passes, 2001 throws. after: core-1
- [x] [test] test-2: `npm test`, `npm run build`; check button visibility (founder only, gone once linked), banner unchanged after switching community mid-creation (browser only on port 5199). after: ui-2

> test (2026-12-13): `npm run build` ok. `npm test` 1220/1230 on Windows; the 10 failures are outside this task (`testnetHarness.test.ts` 4 and `testnetLib.test.ts` 1, path tests; untracked `cardRedraw.test.ts` 5). Temporary Playwright check on port 5199 passed, then removed: founder only, hidden once linked (also after reload), banner unchanged when switching community mid-creation, one room created. Not checked: identity switch mid-creation, desktop harness (Linux only).
