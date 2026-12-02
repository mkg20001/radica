# TASK-045: Avatar uploads skip the on-device NSFW scan

## Context & Goal
Found during TASK-042 (2026-12-02): private room avatar uploads use `compressAvatarFile` without `analyzeImageFile` (moderation layer 1, AGENTS.md). The orchestrator found two more places with the same gap:
- `ui/src/roomModals.ts` ~118: avatar chosen when creating a group / channel;
- `ui/src/messengerChat.ts` ~2969: group image changed from the room info drawer (`freenet.setRoomAvatar`);
- `ui/src/main.ts` ~5708: the user's own profile avatar (`modalAvatarFileInput`).
Every other image upload (feed, Moments, r/slug composer, chat media, video frames) runs `analyzeImageFile` and blocks at `NSFW_BLOCK`.

## Requirements
- Scan each avatar file with `analyzeImageFile` before compressing / uploading; block at the same threshold the feed uses (`NSFW_BLOCK`) with a clear toast ("Image flagged for adult content"), and keep the current avatar. Same rule in all upload paths.
- Architect: find any other avatar / banner / cover image upload that skips the scan (community avatar or banner, channel cover, etc.) and include it.
- Prefer one small shared helper over three copies if it fits the codebase (e.g. in `moderation.ts` or `avatar.ts`), so future upload paths can reuse it.
- Tests: a unit test for the helper (blocked file rejected, clean file passes, with `analyzeImageFile` stubbed) that fails before the fix; e2e or source-level check that the three paths call it.
- `updates.ts` (fix: avatars and group images are now checked on your device like other pictures), `CHANGELOG.md`.

## Status
🟢 DONE (2026-12-02)

## Reality check (2026-12-02)
Bug reproduced by reading the code: the three named paths compress and use the file with no scan.
- `ui/src/roomModals.ts:115-118` `privroomAvatarInput` change: `compressAvatarFile(file, 96, 0.6)` only.
- `ui/src/messengerChat.ts:2965-2970` `#rm-drawer-avatar-file-input`: `compressAvatarFile` then `freenet.setRoomAvatar`, no scan.
- `ui/src/main.ts:5704-5708` `modalAvatarFileInput`: `compressAvatarFile(file)` only.

`analyzeImageFile` (`ui/src/moderation.ts:56`) never throws: it returns `{ isNSFW, score (0..1, 2 decimals), label, unverified? }`; `unverified: true` when the model is missing or errors. The feed/Moments composer (`showScanResult`, main.ts:5139) uses `NSFW_BLOCK = 0.8` (block publish), `NSFW_SENSITIVE = 0.5` (posted blurred, author may untick), and **fails closed** when `unverified` (`blockPublishBtnForUnverified`; the guide says "If the scanner can't run, media can't be posted"). Both constants live as local `const`s in `main.ts:265-266` and reach `communitiesRail.ts` through deps.

Every image upload path in `ui/src` (file inputs in `index.html` and template strings, drop, paste):

Scanned:
- Feed composer `#post-file-picker` (main.ts:5162-5189) and pasted image URL (main.ts:5244-5252): `showScanResult`, blocks at 0.8, fails closed.
- Feed composer video frames (`prepareVideo(..., analyzeImageFile, NSFW_BLOCK)`, main.ts:5214).
- Moments quick post `#media-file-input` / `#media-camera-input` -> `stageMediaFile` (main.ts:1467, 1502): blocks at 0.8, fails closed.
- r/slug composer `#reddit-post-file` (communitiesRail.ts:828): blocks at `NSFW_BLOCK` (unverified is not handled: passes; out of scope here, noted).
- Chat circular video notes (`prepareChatVideoNote`, messengerChat.ts:4275, `stopAt: 0.8` literal).
- Article cover `#article-compose-cover-input` (articlesPage.ts:778): scanned but **only flags** (`mod.isNSFW` -> `is_nsfw`), never blocks, and `.catch(() => safe)` fails open.

NOT scanned (the spec's claim that chat media is scanned is wrong for still images):
1. Profile avatar `#modal-avatar-file-input` (main.ts:5704).
2. New group / channel avatar `#privroom-avatar-input` (roomModals.ts:115).
3. Group image from the room info drawer `#rm-drawer-avatar-file-input` (messengerChat.ts:2965).
4. Chat photos: `#rm-file-image` picker (messengerChat.ts:4400), composer drop (`handleDropFiles`, 4466) and paste (4501): all go through `prepareChatImageFile` (chatMedia.ts:827), which only compresses.
5. Comment images: `.comment-file-input` picker, paste and drop (main.ts:4842-4910) -> `stageCommentFile` (main.ts:2813) -> uploaded by `postActions.ts:407-415` (GIFs as raw bytes), never scanned.
6. Article cover (above): scanned but not blocked, fails open.

Not uploads, out of scope: `#rm-scan-qr-input` (decoded locally, never published); the avatar URL text field `modalAvatarInput` (a typed URL / data URL, not a file). There is no upload for community avatar/banner (they use `generateDefaultAvatar`), channel cover (= private room avatar, path 2), music cover or profile banner.

Decision taken here (not a product change, follows the existing rule and the guide): all paths use the feed's rule, block at `NSFW_BLOCK` and fail closed when the scanner cannot run. Paths 4-6 are included because the spec's intent is "same rule in all upload paths" and AGENTS.md layer 1 requires it; chat video notes are already scanned before encryption, so scanning chat photos is not a new policy. Orchestrator: if failing closed on avatars when the model is missing is not wanted, say so before core-2.

Decision (maintainer, 2026-12-02): confirmed. Fix ALL listed paths (3 avatars, chat photos via `prepareChatImageFile`, comment images via `stageCommentFile`, article cover now blocks instead of only flagging), and fail closed when the scanner can't run, reusing the existing "scanner unavailable" message.

## Plan
Reuse: `analyzeImageFile` (moderation.ts), the existing toast `showToast` / `deps.showToast`, the existing unverified string from main.ts:1506. No new module.

**Helper** in `ui/src/moderation.ts` (layer 1 lives there, `moderation.test.ts` already imports it under Node):
```ts
export const NSFW_SENSITIVE = 0.5;
export const NSFW_BLOCK = 0.8;
/** null = the image may be uploaded; otherwise the toast text explaining why not. Fails closed. */
export async function checkUploadImage(file: Blob, scan = analyzeImageFile): Promise<{ block: string | null; score: number }>
```
- `res.unverified` or `scan` throws -> `{ block: "The on-device scanner is unavailable, so this image cannot be verified.", score: 0 }`
- `res.score >= NSFW_BLOCK` -> `{ block: "Image flagged for adult content.", score }`
- else `{ block: null, score }`.
`main.ts` drops its local `NSFW_SENSITIVE` / `NSFW_BLOCK` consts and imports them from `moderation.ts` (the deps passed to `communitiesRail.ts` stay as they are).

**Call sites** (scan before compressing; on block: toast with `block` as `"error"`, clear the file input `input.value = ""`, return without touching the current avatar / preview / staged media / `privroomAvatarData`):
- main.ts `modalAvatarFileInput` change handler.
- roomModals.ts `privroomAvatarInput` change handler.
- messengerChat.ts drawer `avatarFileInput` change handler (before the "Compressing…" toast and `setRoomAvatar`).
- chatMedia.ts `prepareChatImageFile(file, scan = analyzeImageFile)`: run `checkUploadImage(file, scan)` first and `throw new Error(block)`; its three callers already toast `err.message` and leave staged media unchanged, so messengerChat.ts needs no edit for picker/drop/paste.
- main.ts `stageCommentFile`: gate before `removeStagedCommentMedia` / staging (covers picker, paste, drop).
- articlesPage.ts cover: replace the fail-open `analyzeImageFile(...).catch(...)` with `checkUploadImage`; on block toast + clear input + keep the previous cover; else `composeIsNsfw = score >= NSFW_SENSITIVE`, `composeNsfwScore = score` (same flag-as-sensitive behaviour as the feed).

**Data / signed messages**: none. No wire or contract change, nothing for `legacy.ts`; avatars and images already published are not re-scanned.

**Moderation, 3 layers**: layer 1 is this fix. Layers 2/3 unchanged: avatars and group images are shown inside profiles / rooms that already have Report / Hide Author / room moderation; chat photos and comment images keep the existing media report paths (`reportedMediaBy`).

**CONTEXT.md**: new term **Upload image gate** (`checkUploadImage`), added by the architect.

Ownership: `[core]` owns every `.ts` call site, including the page-wiring handlers in main.ts / roomModals.ts / messengerChat.ts / articlesPage.ts, so no file is shared with `[ui]`. `[ui]` owns only `updates.ts` and `index.html`.

## Tasks
- [x] [core] core-1: `ui/src/moderation.ts`: export `NSFW_SENSITIVE`, `NSFW_BLOCK`, `checkUploadImage` as in Plan; `ui/src/main.ts`: delete the local consts (265-266), import them from `./moderation`.
- [x] [core] core-2 (after: core-1): gate the 3 avatar paths with `checkUploadImage` (main.ts `modalAvatarFileInput`, roomModals.ts `privroomAvatarInput`, messengerChat.ts `#rm-drawer-avatar-file-input`); on block toast, clear input, keep current avatar.
- [x] [core] core-3 (after: core-1): `ui/src/chatMedia.ts` `prepareChatImageFile(file, scan = analyzeImageFile)` throws `Error(block)` before compressing (covers chat picker, drop, paste).
- [x] [core] core-4 (after: core-1): main.ts `stageCommentFile` gate before staging; articlesPage.ts cover uses `checkUploadImage` (block at `NSFW_BLOCK`, fail closed, `composeIsNsfw = score >= NSFW_SENSITIVE`).
- [x] [ui] ui-1: `ui/src/updates.ts` entry 2026-12-02: "Fixed: profile pictures, group and channel images, chat photos, comment photos and article covers are now checked on your device like other pictures; an explicit image is refused and your current picture stays."
- [x] [ui] ui-2: `ui/index.html` `#guide-modal` "Checks on your device" first `<li>` (line ~1577): say the scan also covers profile pictures, group images, chat photos, comment photos and article covers, and that an explicit one is refused.
- [x] [test] test-1 (write first, fails before core-1): `ui/tests/moderation.test.ts`: `checkUploadImage` with a stubbed `scan`: score 0.9 -> blocked with "Image flagged for adult content."; 0.8 -> blocked; 0.3 -> `block: null`, score kept; `unverified: true` -> blocked; scan throws -> blocked.
- [x] [test] test-2 (after: core-3): `ui/tests/chatMedia.test.ts`: `prepareChatImageFile(pngBlob, stub score 0.95)` rejects with the block message (before any canvas work).
- [x] [test] test-3 (after: core-2, core-4): source check `ui/tests/uploadScan.test.ts`: each handler (main.ts modalAvatarFileInput + stageCommentFile, roomModals.ts privroomAvatarInput, messengerChat.ts drawer avatar, articlesPage.ts cover, chatMedia.ts prepareChatImageFile) calls `checkUploadImage(` before its `compressAvatarFile(` / `compressPostImageFile(` / staging; every file in `ui/src` that calls `compressAvatarFile(` also calls `checkUploadImage(`.
- [x] [test] test-4 (after: all): `npm test`, `npm run build`, `npm run e2e`, `graphify update .`; `CHANGELOG.md` entry; close the spec.

Not in scope (noted): r/slug composer passes when the scanner is unverified; chat video note uses a `0.8` literal instead of `NSFW_BLOCK`.

## Test results (2026-12-02)
- Before the fix (src stashed): moderation.test.ts fails to load (`does not provide an export named 'NSFW_BLOCK'`), prepareChatImageFile + 2 uploadScan tests fail. After: all pass.
- `npm test` 752/754 (only known roomCryptoInterop + sharedProtocol, @noble/ed25519); `npm run build` ok; e2e 53/53.
- Browser (scanner stubbed by rewriting the served `moderation.ts`): profile avatar at 0.95 -> "Image flagged for adult content." toast, preview unchanged, input cleared; at 0.1 -> new data: avatar. Temporary spec, not kept.
- `graphify` not installed: `graphify update .` not run.
