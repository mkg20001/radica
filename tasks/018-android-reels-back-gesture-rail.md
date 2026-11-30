# TASK-018: Fix Android Back Gesture Losing Bottom Tab Bar in Reels

## Context & Goal
On Android, when viewing a Reel inside **Moments → Reels**, tapping the in-player `← Moments` button keeps the bottom tab bar (`.rail`) visible, whereas using the Android Back gesture causes the bottom tab bar to disappear (or leaves Reels/fullscreen state inconsistent).

## Requirements
1. **Android Predictive Back & Direct Back Bridge (`core-1`)**:
   - Register `OnBackInvokedCallback` on Android 13+ (`Build.VERSION_CODES.TIRAMISU`, `targetSdk = 35`) and route `onBackPressed()` through a unified `handleBackNavigation()`.
   - Expose `setCanStepBack(boolean)` on `NativeStorage` (including the sandboxed iframe relay) and dispatch `{"type":"radica_native_back"}` directly when the page can step back, avoiding `web.goBack()` drift inside opaque-origin iframes or `radica://status` history.
2. **Typed Bridge & Pure Reels Back-Action Resolver (`core-2`)**:
   - Add `setCanStepBack` and `syncNativeCanStepBack` in `ui/src/platformBridge.ts`.
   - Export pure `MomentsBackAction` and `resolveMomentsBackAction` in `ui/src/reels.ts`.
3. **Reels History Step, Sync & Cleanup (`ui-1`, `ui-2`)**:
   - Push a `"reels"` history back step when switching to the `reels` filter in `#moments-toolbar` (and reconcile with `replaceState` when leaving `reels` via UI).
   - Wire `radica_native_back` message handling and `syncBackBridge()` across rail pages, overlays, chat threads/drawers, and startup.
   - Synchronize Reels cleanup (`exitReelsToMoments`) across `closeRailPages`, `reelsPlayer.openComments`, `reelsPlayer.onExit`, and `stepBackInRadica` (including stale `body.reels-fullscreen-mobile` cleanup).
   - Prepend `2026-11-29` entry in `ui/src/updates.ts`.
4. **Tests & Verification (`test-1`, `test-2`)**:
   - Unit tests in `ui/tests/reels.test.ts` and `ui/tests/moments.test.ts`; mobile Playwright spec update in `ui/e2e/mobile.spec.ts`.
   - Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `CONTEXT.md`, and close spec.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `ui/src/main.ts:1480-1490` switches `currentMomentsFilter = "reels"` and calls `renderMediaGrid()` -> `reelsPlayer.show()` (adding `body.reels-fullscreen-mobile`) without calling `pushBackStep("reels")`.
2. `ui/src/main.ts:7854` (`closeRailPages`), `12479` (`reelsPlayer.openComments`), `12494` (`reelsPlayer.onExit`), and `8527` (`stepBackInRadica`) leave `currentMomentsFilter` / `body.reels-fullscreen-mobile` / history state out of sync on several transition paths.
3. `apps/android/src/main/java/org/freenet/radica/MainActivity.java:215` overrides only deprecated `onBackPressed()` without `OnBackInvokedCallback` (API 33+, `targetSdk = 35`) and relies only on `web.canGoBack()` / `web.goBack()`, which fails to reliably step back inside Freenet's sandboxed iframe.

## Plan
1. `[core]` `core-1`: Update `apps/android/src/main/java/org/freenet/radica/MainActivity.java` with `OnBackInvokedCallback` (API 33+), `setCanStepBack(boolean)` on `NativeStorage`, iframe relay, and `radica_native_back` dispatch.
2. `[core]` `core-2`: Update `ui/src/platformBridge.ts` (`setCanStepBack`, `syncNativeCanStepBack`) and `ui/src/reels.ts` (`MomentsBackAction`, `resolveMomentsBackAction`).
3. `[ui]` `ui-1`: Update `ui/src/main.ts` to push `"reels"` history step, handle `radica_native_back`, sync `syncBackBridge()`, and unify `exitReelsToMoments` cleanup across `closeRailPages`, `openComments`, `onExit`, and `stepBackInRadica`.
4. `[ui]` `ui-2`: Prepend `2026-11-29` entry in `ui/src/updates.ts`.
5. `[test]` `test-1`: Add unit tests in `ui/tests/reels.test.ts` and `ui/tests/moments.test.ts`, and extend `ui/e2e/mobile.spec.ts`.
6. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `CONTEXT.md`, and mark `TASK-018` `🟢 DONE (2026-11-29)` in spec & `ISSUES.md`.

## Tasks
- [x] [core] core-1: Add `OnBackInvokedCallback` (API 33+), `setCanStepBack`, iframe relay, and `radica_native_back` dispatch in `apps/android/src/main/java/org/freenet/radica/MainActivity.java`
- [x] [core] core-2: Add `syncNativeCanStepBack` in `ui/src/platformBridge.ts` and `resolveMomentsBackAction` in `ui/src/reels.ts`
- [x] [ui] ui-1: Wire Reels `"reels"` back step, `radica_native_back`, `syncBackBridge()`, and unified `exitReelsToMoments` cleanup in `ui/src/main.ts` (after: core-2)
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` (after: ui-1)
- [x] [test] test-1: Add unit tests in `ui/tests/reels.test.ts` & `ui/tests/moments.test.ts` and extend `ui/e2e/mobile.spec.ts` (after: core-1, core-2, ui-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` & `CONTEXT.md`, and close `TASK-018` in spec & `ISSUES.md` (after: ui-2, test-1)
