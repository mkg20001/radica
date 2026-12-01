# TASK-037: Move the Preferences block out of main.ts

## Context & Goal
Maintainer decision (2026-12-01): split the big files, one block per PR, pure moves with no behaviour change. First block: the preferences section of `ui/src/main.ts` (from `// ---- Theme Management (Dark / Light Mode) ----` to just before `// ---- Identity & Key Management Modal ----`, about lines 13413-13679): theme, accent, translation language, offensive-word masking, circle-only, text size, interface width, `reapplyDurablePreferences`.
Order after this one: Communities, then the other big sections (Living Tree, Profile, Activity), Identity last.

## Requirements
- New module (e.g. `ui/src/preferences.ts`) holding that block; `main.ts` imports what it still calls. Same pattern as existing extracted modules (`createMessengerChat(deps)`, `ArticlesPageDeps`): state the module needs from `main.ts` comes in explicitly, no new globals.
- Zero behaviour change: same storage keys, same element ids, same event wiring and init order (module-level `addEventListener` calls currently run at import time of main.ts; keep the timing equivalent).
- `npm test`, `npm run build`, existing e2e stay green. Unit tests only if the move exposes pure logic worth a test.
- No `updates.ts`/guide entry (nothing user-facing); `CHANGELOG.md` one line under internal/refactor if that section exists; `CONTEXT.md` note on the split order if useful.

## Status
🟢 DONE (2026-12-01)

## Reality check (2026-12-01)
- Spec holds; nothing shipped (`git log`, `updates.ts`). Block is `ui/src/main.ts` lines 13413-13677 (`// ---- Theme Management` up to, not including, `// ---- Identity & Key Management Modal ----` at 13679). All its element ids are static in `ui/index.html`.
- Also block-only, outside the range: `themeToggleBtn`, `themeIcon`, `widthToggleBtn`, `widthIcon` (main.ts 297-300). Used nowhere else: they move too.
- The block reads from main.ts: `cardCache` (const, 4377), `renderTimeline` (3807), `rerenderChat` (8468), `reloadPosts` (2933), `scopeExploreBtn` / `scopeFollowingBtn` (477-478), `updateScopeBtnActive` (12052), `scheduleSyncMobileViewport` (8988). It **writes** main.ts `let`s: `currentFeedScope` (285, in `applyCircleOnly`), `currentUiZoom`, `lastVvh`, `lastVvt` (8931-8933, in `applyTextSize`). Module imports it uses: `safeStorage`, `renderIcon`, `LANGS` / `READER_LANG_KEY` / `availableLangs` / `readerLang` (translate.ts), `escapeHtml`, `setMaskBadWords` (caption.ts), `CIRCLE_ONLY_KEY`, `freenet`, `durable`, plus dynamic `import("./delegate.ts")` (`nodeGet` / `nodePut`).
- Defined in the block and used by the rest of main.ts: `MASK_BAD_WORDS_KEY` (11 uses: 3409, 3727, 4416, 7421, 8368, 8775, 11508, 12711, 12741, 12793, 15196), `applyFullWidth` (7967, chat open), `setFullWidth` (8760, messenger `onToggleFullWidth`), `initTheme` + `initFullWidth` (15335-15336 in `init()`), `reapplyDurablePreferences` (15557, after `durable.ready`). `applyTextSize` at 8974 is only a comment. No other module imports any of them. `tests/templateNesting.test.ts:81-82` greps main.ts for `radica_fullwidth` and `applyFullWidth`: the first moves out, so that test must follow.
- Side effects at main.ts evaluation, in this order, at position 13413: theme listeners (toggle, mobile button, select); accent apply + listener + node read; lang select fill + listener + node read; `setMaskBadWords(...)` + toggle listener + node read; `applyCircleOnly(true, false)` if stored (must run before `init()` loads the first timeline) + listener + node read; `applyTextSize(...)` + `durable.ready.then(...)` + listener; `initFullWidth()` (also called again in `init()`) + width listeners. A plain ES module with top-level code would run these at import time, before main.ts body and before `cardCache` / the scope state exist: not equivalent.
- No `CHANGELOG.md` internal/refactor section exists: skip it, per spec.

## Plan
Module shape: `ui/src/preferences.ts` with **no top-level side effects** and one `initPreferences(deps)` that main.ts calls at the exact spot the block was (13413), so timing is unchanged. Functions main.ts calls later are plain exports (hoisted imports, no TDZ): they read module-level `let`s for the elements that `initPreferences` fills; before that they are `null`, which the existing `if (el)` guards already handle.

- `ui/src/preferences.ts` (new): the block verbatim, plus the 4 element lookups from main.ts 297-300, all `getElementById` calls moved inside `initPreferences` (same moment as today). Exports: `MASK_BAD_WORDS_KEY`, `initTheme`, `initFullWidth`, `applyFullWidth`, `setFullWidth`, `reapplyDurablePreferences`, `initPreferences`, `type PreferencesDeps`.
- `PreferencesDeps` (smallest set; main.ts state stays in main.ts):
  - `clearCards(): void` (main: `() => cardCache.clear()`)
  - `renderTimeline(): void`, `rerenderChat(): Promise<void>`, `reloadPosts(): Promise<void>`
  - `onCircleOnly(on: boolean): void` — main.ts keeps the 5 lines that touch `scopeExploreBtn.title`, `currentFeedScope`, `updateScopeBtnActive(scopeFollowingBtn)`
  - `onZoom(zoom: number): void` — main.ts keeps `currentUiZoom = zoom` and the `lastVvh` / `lastVvt` reset + `scheduleSyncMobileViewport()`
  Storage keys, node keys (`theme`, `accent`, `lang`, `mask-bad-words`, `circle-only`, `fullwidth`), element ids, listener order and the `delegate.ts` dynamic imports stay byte-identical. The stray 2-space indent before `if (layoutWidthSelect)` may be fixed; nothing else is reformatted.
- `ui/src/main.ts`: delete 13413-13677 and 297-300; insert `initPreferences({...})` at 13413; import the exports above; drop imports that become unused in main.ts (check each: `CIRCLE_ONLY_KEY`, `availableLangs`, `setMaskBadWords`, `renderIcon`, `LANGS`, `READER_LANG_KEY`, `readerLang`, `escapeHtml`, `durable`; most are still used elsewhere).
- Wire format / contracts / `legacy.ts`: none. Stored values unchanged, so old records read as before.
- Moderation (3 layers): not applicable, no user content created or shown. `maskBadWords` (layer 1 reader choice) keeps the same key and default (`!== "0"` = on).
- No `updates.ts`, `#guide-modal`, `README.md` or `CHANGELOG.md` entry (nothing user-facing, no refactor section).
- `CONTEXT.md`: Decisions note "Splitting main.ts (2026-12-01)" with the order and the `initPreferences(deps)` pattern (added by the architect).

## Tasks
- [x] [core] core-1: create `ui/src/preferences.ts` and edit `ui/src/main.ts` per Plan (move block 13413-13677 + element consts 297-300, `initPreferences(deps)` at the old spot, exports + imports, drop unused imports). `npm run build` must pass. Owns both files.
- [x] [test] test-1 (after: core-1): update `ui/tests/templateNesting.test.ts:80-82` so `radica_fullwidth` is asserted in `src/preferences.ts` (keep `applyFullWidth` in main.ts or check both).
- [x] [test] test-2 (after: core-1): lost-identifier check: every top-level name of the old block (`themeSelect` .. `reapplyDurablePreferences`, 24 names) and every storage / node key exists in `preferences.ts`; none still declared in main.ts; `git diff -M` of the moved lines shows only the deps substitutions (`cardCache.clear()`, scope lines, zoom lines, lookups into `initPreferences`).
- [x] [test] test-3 (after: core-1): `npm test`, `npm run build`, `npm run e2e` (existing suite), `graphify update .`; manual smoke if possible: theme/accent/width/text size/circle-only/mask toggles persist across reload. Close the spec, set `ISSUES.md` row to DONE.
