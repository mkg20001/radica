# TASK-125: Video post published without its video (sensitive frame)

## Reality check (2026-12-17)
Observed case: the maintainer's clip scored **56%** (0.56) on the on-device scan, inside `NSFW_SENSITIVE`..`NSFW_BLOCK`.

Root cause **confirmed** for the main composer:
- `analyzeImageFile` passes `threshold: 0.5`; per `@desert-ant-labs/moderator` (`index.d.ts`: "Whether `score` meets the
  threshold") `isNSFW` is just `score >= 0.5`. So `isFrameBlocked(r, stopAt)` (`mediaStream.ts:15`) stops every frame
  from 0.5 whatever `stopAt` is: the composers' `stopAt = NSFW_BLOCK` (0.8) is dead above 0.5.
- Reproduced (node 22, `--experimental-strip-types`, current tree):
  `isFrameBlocked({ isNSFW: true, score: 0.56, label: "NSFW (Explicit)" }, 0.8)` → `true`, while the composer policy
  says publishable and sensitive (not unverified, `0.56 < NSFW_BLOCK`, `0.56 >= NSFW_SENSITIVE`).
- `prepareVideo` (`video.ts:240`, and `:184` / `:276` on the no-WebCodecs fallback) returns `{ worst, poster }` without
  `bytes`. `stageVideo` (`main.ts:5356`) sets `stagedVideo = null` and `postMediaUrl.value = ""`, `showScanResult(worst)`
  → `setMediaSensitive(0.56)` enables **Plant post**; the publish handler (`main.ts:~5631`) builds `mediaUri` from the
  empty field, skips `publishVideo` (no `stagedVideo`) and publishes a Moment without `media_uri`. Exactly the report.

Refuted for the quick Moments composer: it cannot publish a broken post. `mediaStagedCompressedDataUrl` is only set for
photos; with `mediaStagedVideo` null, `updatePublishState` (`hasReadyMedia`) keeps Publish disabled and the click
handler returns on its first line, so the raw file is never uploaded as an image. Its symptom of the same root cause is
a silent dead end: poster and video badge shown, Publish disabled, no reason given. The root fix removes it.

Chat and calls do not share the bug: calls pass `stopAt = NSFW_SENSITIVE` (0.5), so `isNSFW` is redundant there;
chat video notes (`messengerChat.ts:2184`, `stopAt: NSFW_BLOCK`) also block from 0.5 in practice, but they throw a
visible "Video message blocked by on-device moderation" error, so nothing is lost silently. Whether chat notes should
post 0.5..0.8 blurred is a product decision: out of scope, left as is. `tests/mediaStream.test.ts` stays as it is.

Failing-test recipe (for `[test]`): the predicate `prepareVideo` uses must not stop the frame
`{ isNSFW: true, score: 0.56, label: "NSFW (Explicit)" }` at `stopAt = NSFW_BLOCK`. Today that predicate is
`isFrameBlocked` and returns `true`. `prepareVideo` itself cannot run under node (Mediabunny `CanvasSink` and the
`<video>` fallback need a DOM), so the fix exposes the predicate as a pure export and the test calls it.

## Context & Goal
Reported by the maintainer on 2026-12-17: posting a video (from Tube, "Post a video", which opens the main composer in
Moment mode) uploads nothing. The post appears in the feed as a Moment (camera icon) with its caption and no video,
no poster and no Play button. The clip was video art ("LIGHT OF SALVATION").

Suspected root cause (orchestrator, from reading the code; the architect must confirm or refute):
- `analyzeImageFile` (`ui/src/moderation.ts`) calls the model with `threshold: 0.5`, so `isNSFW` is true from score 0.5.
- `prepareVideo` (`ui/src/video.ts`) stops at the first frame where `isFrameBlocked(r, stopAt)` holds
  (`ui/src/mediaStream.ts`: `unverified || isNSFW || score >= stopAt`) and returns no `bytes`. The composers pass
  `stopAt = NSFW_BLOCK` (0.8), and `prepareVideo`'s own doc says it stops at "unverified or blocked (>= stopAt)".
- The main composer's `stageVideo` (`ui/src/main.ts`) sets `stagedVideo = bytes ?? null` and calls
  `showScanResult(worst)`, which looks at the score only: a frame at 0.5..0.8 shows "Mark as sensitive" and enables
  **Plant post**. Publishing then finds `stagedVideo` null, `mediaUri` falls back to `postMediaUrl.value` (empty) and a
  Moment without media is published. The video is lost silently.
- The quick Moments composer (`stageMediaFile`, same file) has the same mismatch; there the publish path falls into the
  image branch and would upload the raw video file as an image `media_uri`.

Goal: a video whose frames score below `NSFW_BLOCK` is encoded and posted like a picture with the same score (marked
sensitive and blurred from `NSFW_SENSITIVE`); a blocked or unverified video can never yield a published post without
its media.

## Requirements
- Root cause fixed once, in shared code, without changing chat and call frame moderation (`isFrameBlocked` /
  `frameBlockReason` callers in `chatMedia.ts`, `callGlue.ts` and their tests keep their behaviour) unless the reality
  check shows they share the same bug.
- Post videos: stop and return no bytes only for an unverified frame or a frame at or above `stopAt`, as documented.
  Frames from `NSFW_SENSITIVE` up to `NSFW_BLOCK` give a video that is posted marked sensitive (existing composer flow).
- Both composers (main and quick Moments) never publish a Moment without its media when a video was picked: if staging
  yields no bytes, publishing stays blocked with the reason shown.
- Content moderation layers (AGENTS.md) unchanged: the on-device scan still runs on every sampled frame, NSFW_BLOCK still
  blocks, unverified still fails closed.
- Unit test reproducing the bug (fails before, passes after) in `ui/tests/`.
- `CHANGELOG.md` entry; `updates.ts` entry if the architect judges it user-facing.

## Status
🟢 DONE (2026-12-17)

## Plan
Smallest complete change: post videos get their own stop predicate in `ui/src/video.ts`. `isFrameBlocked` /
`frameBlockReason` (`mediaStream.ts`) and their callers (`chatMedia.ts`, `callGlue.ts`, `messengerChat.ts`) and
`tests/mediaStream.test.ts` are not touched. `main.ts` is not touched: both composers already treat `worst` as the
picture policy does.

Files touched:
- `ui/src/video.ts` (core): new export `postFrameBlocked(res: ImageModerationResult, stopAt: number): boolean`
  = `Boolean(res.unverified || res.score >= stopAt)`, with a one-line why (not `isFrameBlocked`: its `isNSFW` clause
  stops at the model's 0.5 and drops the 0.5..0.8 videos the composers post as sensitive). Used at the three stop
  sites (`sampleAndScanFallbackVideo` ~184, `prepareVideo` ~240 and ~276). The `isFrameBlocked` import goes away.
  `prepareVideo`'s doc states the contract its callers rely on: `bytes` is absent only when `worst.unverified` or
  `worst.score >= stopAt`.
- `ui/tests/video.test.ts` (test): the regression test below.
- `CHANGELOG.md` (test): one **FIX** line.
- `CONTEXT.md`: **Post video frame gate** term (added by the architect).

Why the "never publish a Moment without its media" guard is not added (it would be dead code): after the fix,
`prepareVideo` returns without `bytes` only when (a) a frame is unverified, which becomes `worst`
(`r.unverified || r.score > worst.score`), (b) a frame scores `>= stopAt`, which also becomes `worst` because every
earlier frame passed, so scored below it, or (c) the fallback scanned nothing, which returns its `unverified` result.
Every other failure throws, and both composers catch it, show it and clear the media. Both composers pass
`stopAt = NSFW_BLOCK` and refuse to publish on exactly `unverified || score >= NSFW_BLOCK` (`showScanResult` →
`blockPublishBtnForUnverified` / `blockPublishBtnForNsfw`; the quick composer's `mediaQuickUnverified` /
`currentMediaNsfw`), with the reason shown. The quick composer also already refuses to publish without staged bytes.
So the no-bytes case always comes with a blocked Publish and a shown reason. The unit test pins the predicate that
makes this hold.

Data shape / signed messages: none. Same `radica-video:` token, `is_nsfw` / `nsfw_score` fields already on posts;
no wire, contract or storage change, nothing for `legacy.ts`. The maintainer's empty Moment stays as published (they
can delete it).

Moderation, all 3 layers (AGENTS.md):
1. On-device: unchanged sampling, every sampled frame still scanned; unverified still stops (fail closed); a frame at
   `NSFW_BLOCK` or more still stops before any encoding. What changes: a video whose worst frame is
   `NSFW_SENSITIVE`..`NSFW_BLOCK` is now encoded and posted `is_nsfw` with its `nsfw_score`. In the main composer the
   author can untick "Mark as sensitive", the same as pictures. This is the policy `#guide-modal` already states
   ("Images and videos ... Possibly sensitive: posted blurred until clicked").
2. AI helper / curators / WoT: unchanged. Feed, Tube and communities already filter video posts (`isHiddenAuthor`,
   `reportedBy`, `reportedMediaBy`, `aiHeldTargets`) and blur `is_nsfw` media (`.gram-media.nsfw-shielded`, Tube
   thumbs).
3. Manual: unchanged. **Report** and **Hide author** are already on video cards and the Tube watch view.

User-facing docs: bug fix that restores documented behaviour, so only `CHANGELOG.md`. No `updates.ts` entry, no
`#guide-modal` change (the guide already promises it), no `README.md` change.

New `CONTEXT.md` term: **Post video frame gate** (Moderation section).

## Tasks
- [x] [core] core-1: `ui/src/video.ts`: export `postFrameBlocked(res, stopAt)` = `Boolean(res.unverified || res.score >= stopAt)` with a one-line why; use it at the 3 stop sites (~184, ~240, ~276); drop the `isFrameBlocked` import; `prepareVideo` doc: `bytes` absent only when `worst.unverified` or `worst.score >= stopAt`. Do not touch `mediaStream.ts`, `chatMedia.ts`, `callGlue.ts`, `messengerChat.ts` or `main.ts`.
- (no `[ui]` task: no markup, page wiring, `updates.ts` or `#guide-modal` change)
- [x] [test] test-1 (after: core-1): `ui/tests/video.test.ts`, one test "post video frames stop only when unverified or at/above stopAt (TASK-125)": the maintainer's frame `{ isNSFW: true, score: 0.56, label: "NSFW (Explicit)" }` with `NSFW_BLOCK` → `postFrameBlocked` false; `{ isNSFW: true, score: 0.79 }` → false; `{ isNSFW: true, score: 0.8 }` → true; `{ isNSFW: false, score: 0, label: "Unmoderated", unverified: true }` → true; and `isFrameBlocked(<0.56 frame>, NSFW_BLOCK)` still true (chat notes and calls unchanged). Prove fail-before: run it against the pre-core-1 `ui/src/video.ts` (`git stash` / `git show <base>:ui/src/video.ts`), where it fails and the predicate `prepareVideo` then used, `isFrameBlocked`, returns true for the 0.56 frame. `tests/mediaStream.test.ts` unchanged and green.
- [x] [test] test-2 (after: test-1): `npm test` and `npm run build` (zero errors); grep that `ui/src/video.ts` no longer uses `isFrameBlocked` while `chatMedia.ts` / `callGlue.ts` still do; `CHANGELOG.md` **FIX** entry under the current release heading (video posts the scanner rated 50-80% were published as a Moment without the video; now posted marked sensitive, blocked and unverified still refused; `ui/src/video.ts`, `ui/tests/video.test.ts`, `CONTEXT.md`); close the spec (Status 🟢 DONE + `ISSUES.md` row). No harness e2e needed (no desktop/testnet change). Optional manual check for the maintainer: re-post the 56% clip from Tube's **＋ Post a video**, then from the quick Moments composer; both should show the poster and Play, blurred until clicked.
