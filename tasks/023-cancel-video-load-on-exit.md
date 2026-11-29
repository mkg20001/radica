# TASK-023: Cancel In-Flight Video Loading & Playback on Exit or Section Switch

## Context & Goal
Clicking a video in **Moments** (lightbox grid or **Reels**), **Feed**, **Single Post View**, or **Communities** starts downloading chunks from Freenet and mounting an `autoplay` `<video>`. If the user changes their mind and closes the video or navigates to another section of Radica before loading finishes, the background fetch keeps running and the video starts playing (with audio) even after leaving Moments/the post.

## Requirements
1. **Cancellable Video Pipeline (`core-1`: `chatMedia.ts`, `mediaStream.ts`, `video.ts`)**:
   - Support an optional `signal?: AbortSignal` in `fetchPieceWithRetry`, `fetchChatMedia`, `resolveChatMediaUrl`, and `videoUrl` so aborted downloads stop fetching remaining chunks immediately and resolve `null` quietly without poisoning shared `inflightResolves`.
   - Add `cancel(): void` to `FragmentedMp4Streamer` (`ui/src/mediaStream.ts`), halting MediaSource/fallback transitions, never assigning `video.src = fullUrl` after cancellation, setting `video.autoplay = false`, pausing, clearing `src`, and revoking MediaSource URLs.
   - Return `{ video, done, cancel }` from `playVideo(...)` (`ui/src/video.ts`) using an internal `AbortController`, silencing the `<video>` element, and resolving `done` to `false` without invoking `onReady` once cancelled.
2. **UI & Navigation Cleanup (`ui-1`: `reelsPlayer.ts`, `main.ts`, `style.css`)**:
   - Guard `reelsPlayer.ts` with `isShown` + monotonic `renderToken` so stale async callbacks never start an unmounted Reel video; call `playVideo().cancel()` inside `mountVideo.cleanup()`.
   - Track `activeVideoLightboxClose` and `activeInlineVideos` in `ui/src/main.ts` with `stopActiveVideos(...)`, wired into `playVideoFullscreen`, Android/in-app `performStepBack` / `canStepBackInRadica`, inline `.video-load`, `closeSinglePostModal`, `closeRailPages`, the `railPages` `MutationObserver`, and `showFeed`, while adding an explicit `.video-lightbox-close` button (`ui/src/style.css`).
3. **Docs & Verification (`ui-2`, `test-1`, `test-2`)**:
   - Prepend `2026-11-29` entry in `ui/src/updates.ts` and document the cancellation lifecycle in `CONTEXT.md` and `CHANGELOG.md`.
   - Extend `ui/tests/video.test.ts` with cancellation unit tests (`fetchChatMedia` abort, `createFragmentedMp4Streamer.cancel()`, `playVideo.cancel()`).
   - Run `npm test`, `npm run build`, `graphify update .`, and close `TASK-023` in spec & `ISSUES.md`.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `fetchChatMedia` / `resolveChatMediaUrl` (`ui/src/chatMedia.ts:479, 683`) accept no `AbortSignal`, continuing chunk fetches/retries after the UI caller closes.
2. `createFragmentedMp4Streamer` (`ui/src/mediaStream.ts:35`) and `playVideo` (`ui/src/video.ts:314`) expose no `cancel()`, so `streamer.finish(url)` assigns `video.src = fullUrl` on a detached `<video autoplay>` element that begins playing even in the background.
3. `playVideoFullscreen` (`ui/src/main.ts:4028`) only pauses `<video>` tags already inside `.video-lightbox` at close time, has no close button or Android `stepBackInRadica` integration, and cannot abort `playVideo` before `onReady` mounts the `<video>`.
4. `reelsPlayer` (`ui/src/reelsPlayer.ts:128-154`) and `mountVideo` (`ui/src/main.ts:12679-12691`) lack an `isShown` / `renderToken` guard on async callbacks and do not cancel `playVideo`'s download on `hide()`.
5. Inline `.video-load` (`ui/src/main.ts:4787-4824`) and navigation helpers (`closeSinglePostModal`, `closeRailPages`, `showFeed`, `railPages` `MutationObserver`) do not cancel/pause videos belonging to sections the user left.

## Plan
1. `[core]` `core-1`: Add optional `AbortSignal` to `fetchPieceWithRetry`, `fetchChatMedia`, `resolveChatMediaUrl` (`ui/src/chatMedia.ts`), `cancel()` on `FragmentedMp4Streamer` (`ui/src/mediaStream.ts`), and `signal` + `cancel()` on `videoUrl` / `playVideo` (`ui/src/video.ts`).
2. `[ui]` `ui-1`: Guard `reelsPlayer.ts` with `isShown` + `renderToken`; wire `activeVideoLightboxClose`, `.video-lightbox-close`, `activeInlineVideos`, `stopActiveVideos()`, Reels `cancel()`, and Back/section-switch cleanup in `ui/src/main.ts` and `ui/src/style.css`.
3. `[ui]` `ui-2`: Prepend `2026-11-29` entry in `ui/src/updates.ts` and update `CONTEXT.md`.
4. `[test]` `test-1`: Extend `ui/tests/video.test.ts` covering `fetchChatMedia` abort, `FragmentedMp4Streamer.cancel()`, and `playVideo.cancel()`.
5. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and mark `TASK-023` `🟢 DONE (2026-11-29)`.

## Tasks
- [x] [core] core-1: Add `AbortSignal` cancellation to `chatMedia.ts`, `FragmentedMp4Streamer.cancel()` in `mediaStream.ts`, and `playVideo().cancel()` in `video.ts`
- [x] [ui] ui-1: Guard `reelsPlayer.ts`, add `.video-lightbox-close`, cancel lightbox/Reels/inline videos on close, Back, and section transitions in `main.ts` & `style.css` (after: core-1)
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` and add decision in `CONTEXT.md` (after: ui-1)
- [x] [test] test-1: Add video cancellation unit tests in `ui/tests/video.test.ts` (after: core-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and close `TASK-023` in spec & `ISSUES.md` (after: ui-2, test-1)
