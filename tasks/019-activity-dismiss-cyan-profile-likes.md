# TASK-019: Persistent Activity Notification Deletions, Cyan Colour Theme & Public Profile Likes Tab

## Context & Goal
Address three open Greenhouse items:
1. **`[BUG] Activity` (`#452`, Agent.69)**: Individually deleted notifications reappear after reopening the app and restarting the Freenet node.
2. **`[FEATURE] Colour theme` (`#451`, Agent.69)**: Add a `Cyan` accent option to Settings → Colour Theme.
3. **`[FEATURE] Likes` (`#434`, Agent.69)**: Add a public `♥ Likes` tab on user profiles (`#uview-tabs`) showing posts that persona liked.

## Requirements
1. **Persistent Notification Deletions (`core-1`, `ui-1`)**:
   - Store individual dismissals durably in the signed `inbox/<me>` log (`{ type: "notif_dismiss", id }`, `STATE_SUBJECT.notif_dismiss`), fold them via `foldDismissedNotifs`, and prune dismissed `notif` entries in `compactLog`.
   - Sync inbox dismissals into `freenet_notifs_dismissed_<me>` and prune `freenet_notifs_<me>` in `applyLog`, `storeNotification`, and `getNotifications`; flush `safeStorage` and `durable` on delete.
2. **Public Profile Likes Tab (`core-2`, `ui-1`)**:
   - Create pure `ui/src/likeHistory.ts` (`likesBy`) returning `{ post, ts }` sorted newest-like-first with deduplication and Layer 2 post filtering.
   - Add `♥ Likes` tab in `#uview-tabs` (`ui/index.html` + `ui/src/main.ts`) displaying liked posts with Layer 1 (`maskProfanity` respecting `maskBadWords`), Layer 2 (`isPostHidden`), and Layer 3 (**Report** and **Hide author** buttons on others' posts).
3. **Cyan Colour Theme (`ui-1`)**:
   - Add `<option value="cyan">Cyan</option>` to `#accent-select` (`ui/index.html`) and accessible light/dark CSS variables under `[data-accent="cyan"]` (`ui/src/style.css`).
4. **Docs & Tests (`ui-2`, `test-1`, `test-2`)**:
   - Prepend `2026-11-29` entry in `ui/src/updates.ts` and update `#guide-modal` in `ui/index.html`.
   - Add unit tests in `ui/tests/likeHistory.test.ts` and `ui/tests/logfold.test.ts`.
   - Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` and `CONTEXT.md`, and close spec.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `FreenetClient.dismissNotification` (`ui/src/freenet.ts:3125-3131`) only writes `freenet_notifs_dismissed_<owner>` to `localStorage` without flushing `safeStorage`/`durable` or writing a signed `notif_dismiss` entry to `inbox/<me>`, whereas `clearNotifications` writes `notif_clear` and `markNotificationsAsRead` writes `notif_read`.
2. `#accent-select` (`ui/index.html:1471-1476`) currently only offers `""` (Radici), `ocean`, `plum`, and `slate` (`ui/src/style.css:98-103`).
3. `#uview-tabs` (`ui/index.html:724-733`) has `posts`, `reposts`, `moments`, `videos`, `boards`, `articles`, `comments`, and `connections`, but no `likes` tab yet; `ui/src/commentHistory.ts` provides the exact pure-module pattern for profile history tabs.

## Plan
1. `[core]` `core-1`: Add `foldDismissedNotifs`, `STATE_SUBJECT.notif_dismiss`, and `compactLog` pruning in `ui/src/logfold.ts`; wire `notif_dismiss` + `safeStorage.flush()` in `ui/src/freenet.ts`.
2. `[core]` `core-2`: Create `ui/src/likeHistory.ts` exporting `likesBy`, `LikeEntry`, `LikeFilters`.
3. `[ui]` `ui-1`: Add Cyan theme in `ui/index.html` & `ui/src/style.css`; wire `♥ Likes` tab (all 3 moderation layers) and `durable.flush()` on notification delete in `ui/index.html` & `ui/src/main.ts`.
4. `[ui]` `ui-2`: Prepend `2026-11-29` entry in `ui/src/updates.ts` and update `#guide-modal` in `ui/index.html`.
5. `[test]` `test-1`: Add `ui/tests/likeHistory.test.ts` and extend `ui/tests/logfold.test.ts`.
6. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` & `CONTEXT.md`, and mark `TASK-019` `🟢 DONE (2026-11-29)`.

## Tasks
- [x] [core] core-1: Add `foldDismissedNotifs` & `compactLog` pruning in `ui/src/logfold.ts` and signed `notif_dismiss` persistence in `ui/src/freenet.ts`
- [x] [core] core-2: Create pure `ui/src/likeHistory.ts` (`likesBy`) mirroring `commentHistory.ts`
- [x] [ui] ui-1: Add Cyan colour theme, `♥ Likes` profile tab (with 3-layer moderation), and `durable.flush()` on notification delete in `ui/index.html`, `ui/src/style.css`, and `ui/src/main.ts` (after: core-1, core-2)
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` and update `#guide-modal` in `ui/index.html` (after: ui-1)
- [x] [test] test-1: Create `ui/tests/likeHistory.test.ts` and extend `ui/tests/logfold.test.ts` (after: core-1, core-2, ui-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md` & `CONTEXT.md`, and close `TASK-019` in spec & `ISSUES.md` (after: ui-2, test-1)
