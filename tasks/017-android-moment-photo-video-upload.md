# TASK-017: Fix Android Photo & Video Upload in Moments

## Context & Goal
Uploading photos and videos to Moments fails in the Android APK (`apps/android`) while working from mobile web browsers.
Four interacting issues break Moment uploads on Android:
1. `MainActivity.java` disables `setAllowContentAccess`, omits `Intent.EXTRA_MIME_TYPES` and `Intent.EXTRA_ALLOW_MULTIPLE` on multi-MIME/multi-file inputs, ignores `IMAGE_CAPTURE` for `#media-camera-input`, and drops `ClipData` URIs in `onActivityResult`.
2. Main composer `#post-file-picker` only checks `file.type.startsWith("video/")`, misrouting Android `content://` videos with empty/generic MIME types into image compression and swallowing errors silently.
3. Moments Quick Post (`#media-quick-post`) restricts `#media-file-input` to `image/*`, rejects videos and empty-MIME Android photos, uploads uncompressed multi-MB photos straight to `putMedia` (768 KB limit), and skips fail-closed unverified moderation checks.
4. `prepareVideo` in `ui/src/video.ts` lacks a fallback when WebCodecs (`VideoDecoder`/`VideoEncoder`) fails or is unavailable on Android WebView, and `videoPlan` does not enforce even H.264 dimensions.

## Requirements
1. **Android WebView Picker & Content Access (`core-1`)**:
   - Enable `WebSettings.setAllowContentAccess(true)` in `MainActivity.java` (keeping `setAllowFileAccess(false)` and URL navigation blocking intact).
   - Normalize `FileChooserParams.getAcceptTypes()` into proper MIME types (`Intent.EXTRA_MIME_TYPES`), honor `MODE_OPEN_MULTIPLE` (`Intent.EXTRA_ALLOW_MULTIPLE`), support `ACTION_IMAGE_CAPTURE` via a zero-dependency `CameraCaptureProvider` (scoped to `cacheDir/camera_capture`, authority `${applicationId}.camera`), and parse `ClipData`, `getData()`, `parseResult()`, and camera target URI in `onActivityResult`.
2. **Media Classification & Resilient Video Fallback (`core-2`)**:
   - Export pure `classifyMomentFile` and `canFallbackRawVideo` in `ui/src/video.ts`.
   - Enforce even `height` in `videoPlan`, handle missing Mediabunny duration via `<video>` metadata fallback, and add a `<video>` + `<canvas>` frame-sampling fallback when WebCodecs fails—failing closed (`unverified: true`, no `bytes`) if frames cannot be decoded/scanned or if any frame is blocked.
3. **Moments Quick Post & Main Composer Wiring (`ui-1`, `ui-2`)**:
   - Accept `image/*,video/*` in `#media-file-input`, show a `VIDEO` badge on video previews, and allow both photos and videos in `#media-quick-post` (compressing images with `compressPostImageFile`, scanning & encoding videos with `prepareVideo`/`publishVideo`, failing closed on unverified/blocked scans, and propagating `isNsfw`).
   - Use `classifyMomentFile` in `#post-file-picker` and show explicit error toasts instead of swallowing failures.
   - Extend `isPickingFile` guard for `#media-gallery-btn` and `#media-camera-btn`.
   - Prepend `2026-11-29` entry in `ui/src/updates.ts`.
4. **Tests & Verification (`test-1`, `test-2`)**:
   - Unit tests in `ui/tests/video.test.ts` and `ui/tests/moments.test.ts`.
   - Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `CONTEXT.md`, and close spec.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `apps/android/src/main/java/org/freenet/radica/MainActivity.java:163` sets `s.setAllowContentAccess(false);`; lines `1053-1089` pass `params.createIntent()` without normalizing `EXTRA_MIME_TYPES` or `EXTRA_ALLOW_MULTIPLE` and only handle `wantsVideo && params.isCaptureEnabled()`; lines `1127-1137` ignore `data.getClipData()`. `apps/android/build.gradle.kts` has zero AndroidX dependencies, so a local `CameraCaptureProvider` is needed for `ACTION_IMAGE_CAPTURE` `EXTRA_OUTPUT`.
2. `ui/src/main.ts:5622` checks `f.type.startsWith("video/")` and line `5640` catches image errors without a toast.
3. `ui/index.html:2051` has `accept="image/*"` on `#media-file-input`; `ui/src/main.ts:1621` rejects `!file.type.startsWith("image/")`, skips `compressPostImageFile` at line `1690-1697` (hitting `putMedia`'s 768 KB limit), and does not fail closed on `res.unverified`.
4. `ui/src/video.ts:38-85` has no `<video>` + `<canvas>` fallback when WebCodecs fails in Android WebView, unlike `prepareChatVideoNote` in `ui/src/chatMedia.ts`.

## Plan
1. `[core]` `core-1`: Add `apps/android/src/main/java/org/freenet/radica/CameraCaptureProvider.java`, register it in `apps/android/src/main/AndroidManifest.xml`, and update `apps/android/src/main/java/org/freenet/radica/MainActivity.java` (`setAllowContentAccess(true)`, `normalizeAcceptMimeTypes`, `EXTRA_MIME_TYPES`, `EXTRA_ALLOW_MULTIPLE`, `ACTION_IMAGE_CAPTURE` chooser, `ClipData` + camera fallback parsing).
2. `[core]` `core-2`: Update `ui/src/video.ts` with `classifyMomentFile`, `canFallbackRawVideo`, even-height `videoPlan`, and `<video>` + `<canvas>` fail-closed fallback in `prepareVideo`.
3. `[ui]` `ui-1`: Update `ui/index.html`, `ui/src/style.css`, and `ui/src/main.ts` for `#media-quick-post` photo compression + video support + fail-closed moderation, `#post-file-picker` `classifyMomentFile` + error toast, and `isPickingFile` guard.
4. `[ui]` `ui-2`: Prepend `2026-11-29` entry in `ui/src/updates.ts`.
5. `[test]` `test-1`: Add unit tests in `ui/tests/video.test.ts` and `ui/tests/moments.test.ts`.
6. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `CONTEXT.md`, and mark `TASK-017` `🟢 DONE (2026-11-29)` in spec and `ISSUES.md`.

## Tasks
- [x] [core] core-1: Fix Android WebView `onShowFileChooser`, `setAllowContentAccess(true)`, `ClipData` result handling, and `CameraCaptureProvider` in `apps/android/`
- [x] [core] core-2: Add `classifyMomentFile`, `canFallbackRawVideo`, even-height `videoPlan`, and fail-closed `<video>` + `<canvas>` fallback in `ui/src/video.ts`
- [x] [ui] ui-1: Wire Moment quick-post video/photo compression & moderation and main composer `classifyMomentFile` + error handling in `ui/index.html`, `ui/src/style.css`, and `ui/src/main.ts` (after: core-2)
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` (after: ui-1)
- [x] [test] test-1: Add unit tests in `ui/tests/video.test.ts` and `ui/tests/moments.test.ts` (after: core-1, core-2, ui-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `CONTEXT.md`, and close `TASK-017` in spec & `ISSUES.md` (after: ui-2, test-1)
