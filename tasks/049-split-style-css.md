# TASK-049: Split ui/src/style.css by area

## Context & Goal
Maintainer request (2026-12-02): after the `main.ts` split, the next big files are `ui/src/style.css` (10,565 lines) and `ui/src/messengerChat.ts` (~5,100). This spec covers `style.css`; `messengerChat.ts` gets its own spec next.

`style.css` is loaded by `<link rel="stylesheet" href="/src/style.css">` in `ui/index.html`; `messengerChat.css`, `mail.css`, `dialogs.css` are imported from `main.ts`.

## Requirements
- Pure move: cut `style.css` into area files (e.g. base/tokens, layout/rail, feed/cards, communities, profile, modals, moments/reels, tree, articles, music, settings…) following its existing section comments; no rule edited, merged, reordered within its area, or deleted.
- **Cascade order must not change.** CSS order matters for equal-specificity rules: the concatenation of the new files, in load order, must equal the original file (byte-identical apart from file boundaries). Prefer keeping one entry `style.css` that `@import`s the parts in order (Vite inlines them in the production build), or list them in `index.html` in order — architect decides, checking how Vite handles `@import` in the dev server and the production bundle.
- Rules for dark theme / media queries that sit far from their area may stay in a shared file rather than be moved out of order.
- Verification: concatenation check (byte-identical), `npm run build` (compare built CSS size / hash of the concatenated rules), screenshot comparison old vs new (same set as TASK-043: feed, chat, profile, communities, modals; desktop + phone; light + dark), `npm test`, full e2e.
- Tests that read `style.css` text follow the moved rules.
- No `updates.ts` entry.

## Status
🟢 DONE (2026-12-02)

## Reality check (2026-12-02)
- Still true: `ui/src/style.css` is 10,565 lines / 220,419 bytes, ends with `}\n`, loaded only by `<link rel="stylesheet" href="/src/style.css" />` (`ui/index.html:8`). `messengerChat.css`, `mail.css`, `dialogs.css` are imported from `main.ts:56-58` and are out of scope. No `@import`, `@charset`, `@font-face` or relative `url(...)` in the file, so nothing gets rebased when rules move into a subfolder.
- ~143 top-level section comments, every one at brace depth 0 (checked), so the file can be cut at any of them.
- **Area split is interleaved; a clean per-area split is impossible without reordering.** Examples: 41 `[data-theme="dark"]` rules spread over lines 56-7126 (dark hashtags at 2702, dark tweaks inside the supporters, greenhouse and Linfa sections); about 50 `@media` blocks sit after the rule they patch, sometimes far away (phone rail at 3802, mobile scroll smoothness at 10458); the layout is written three times as successive overrides ("River look" 2726, "Radici layout" 3151, "Radici structure" 3738, "no top bar" 3874); profile rules appear at 1696, 4096, 4722, 9899; communities at 1799, 4644, 7199; events at 5404 and 10510; Greenhouse at 6110 and 10416. Decision (per the spec's own rule): split into **contiguous** line ranges only, each named after the areas it mostly holds; nothing moves between ranges. "River look" is a visual style name (flat bordered panels), not the removed River feature, so it stays as is.
- Vite 6.4.4, no `postcss.config.*`, no CSS options in `vite.config.ts`. Vite inlines relative `@import` with its built-in postcss-import both in the dev server (the linked `/src/style.css` is served as one transformed sheet, imported files watched for HMR) and in the build, in the order written. e2e runs on the dev server (`npx vite --port 5199`), so it exercises the dev path.
- Tests reading `style.css` text: `ui/tests/templateNesting.test.ts` (11 reads), `ui/tests/likeHistory.test.ts:48`, `ui/tests/communitiesPage.test.ts:136`. No e2e spec or script reads it. Comment mentions in `plant.ts:133`, `preferences.ts:129`, `messengerChat.css:3539`, `updates.ts` (history) stay valid (style.css still exists) and are not edited.

## Plan
Reuse: Vite's built-in `@import` inlining; no new dependency, no config change, `index.html` untouched.

Files:
- `ui/src/style.css` becomes 17 `@import "./styles/NN-name.css";` lines and nothing else (a one-line comment above them may say "order = cascade order, see TASK-049").
- New `ui/src/styles/`, each file an exact contiguous slice of the original (line ranges of the original file, inclusive; each cut sits just before a top-level section comment):

| file | lines | bytes | holds |
|---|---|---|---|
| `01-base.css` | 1-212 | 6,918 | tokens, accent themes, headings, icons |
| `02-shell.css` | 213-434 | 3,598 | navbar, layout, sidebar, feed column |
| `03-posts.css` | 435-1473 | 19,269 | composer, gram cards, comments |
| `04-pages.css` | 1474-2725 | 25,817 | modal, chat/mail page frame, pages, gallery, notifications, hashtags, communities header, scope switcher, Moments, feed order, theme toggle, identity, dark hashtags |
| `05-flat-panels.css` | 2726-3150 | 8,741 | "River look", old accent leftovers, dialog fields, room type cards, lightbox |
| `06-radici-rows.css` | 3151-3737 | 10,873 | Radici layout, post menu, link cards, roots |
| `07-radici-structure.css` | 3738-4465 | 13,617 | rail / feed / right panel, no top bar, full width, feed head, composer, my profile page |
| `08-social.css` | 4466-4907 | 11,192 | toasts, boot screen, milestones, comment likes, mentions, communities card, profile layout, wrapping |
| `09-integrations.css` | 4908-6075 | 29,850 | roots fx, FreeTunes, FH, Wormhole, Freetree, Asocial, FreePolls, events, Delta, FreeNames, blog/Spore cards, ecosystem footer, WoT, supporters, post edit |
| `10-greenhouse-settings.css` | 6076-6837 | 18,947 | guide, first steps, trending, md headings, Greenhouse, translate menu, More/secondary places, settings hub, activity, focus ring, photo carousel, shortcuts |
| `11-reposts-linfa.css` | 6838-7198 | 8,914 | reposts, Linfa plant and panel |
| `12-communities.css` | 7199-8083 | 15,672 | Communities rail page |
| `13-tree.css` | 8084-8808 | 12,777 | Living Tree |
| `14-articles.css` | 8809-9349 | 9,921 | articles, reader, composer, newsletter |
| `15-music.css` | 9350-9649 | 4,942 | FreeTunes stream, mini-player |
| `16-reels-boards.css` | 9650-10119 | 8,237 | reels, profile video channel and boards |
| `17-late.css` | 10120-10565 | 11,112 | post detail, apps launcher, greenhouse comments, wallets, page loading bar, mobile scroll smoothness, busy button, comment edit, event cards, guest mode |

Sum = 220,419 bytes. Cut with `sed -n 'A,Bp'` (or `head`/`tail`) from `git show HEAD:ui/src/style.css`, never by hand-editing.

Verification (defined here, run by test-1):
1. Concatenation: `cat ui/src/styles/*.css | cmp - <(git show HEAD:ui/src/style.css)` prints nothing; and the `@import` list in `style.css` equals `ls ui/src/styles/*.css` in the same order (numeric prefixes make glob order = import order).
2. Build: `npm run build` on HEAD and on the branch; the CSS asset(s) in `ui/dist/assets/*.css` are byte-identical (same hashed name expected). If the minifier differs only at file boundaries, a diff of the prettified CSS must be empty.
3. Screenshots old vs new, TASK-043 set: feed, chat, profile, communities, modals; 1280x800 + Pixel 7; light + dark. Differences only where two runs of the same build also differ.
4. `npm test`, full `npm run e2e`.

Tests that read `style.css`: a tiny `ui/tests/readStyleCss.ts` helper returns the concatenation of `ui/src/styles/*.css` in name order (shortcut: no `@import` parsing, the concat check guards the order); the 3 tests call it instead of reading `style.css`. Their assertions stay unchanged.

Not touched: data shapes, signed messages, contracts (none involved). Moderation: no user content created or shown, 3 layers not affected. No `updates.ts`, `#guide-modal`, `README.md` entry (internal refactor); `CHANGELOG.md` gets one line from the tester. New CONTEXT.md decision: where CSS goes now (added under Decisions).

## Tasks
- [x] [ui] ui-1: create `ui/src/styles/01..17-*.css` as exact slices of `git show HEAD:ui/src/style.css` per the Plan table, replace `ui/src/style.css` with the 17 ordered `@import` lines; no rule edited; `index.html` untouched. Run the concatenation check (Plan step 1) before handing over. Owns `ui/src/style.css`, `ui/src/styles/*`.
- [x] [test] test-1 (after: ui-1): add `ui/tests/readStyleCss.ts`, switch `templateNesting.test.ts`, `likeHistory.test.ts`, `communitiesPage.test.ts` to it; run Plan verification 1-4 (concat cmp, build CSS compare HEAD vs branch, screenshot diff TASK-043 set, `npm test`, `npm run e2e`); `graphify update .`; CHANGELOG line; close the spec and its `ISSUES.md` row.
  > pass (2026-12-02): `ui/tests/readStyleCss.ts` added, 3 tests switched (assertions unchanged; helper output cmp-identical to HEAD style.css). (1) `cat styles/*.css` cmp HEAD style.css: identical; @import order == ls order. (2) `npm run build` HEAD (worktree) vs branch: `index-_nwSjt7d.css` byte-identical, same hash. (3) dev server: served style.css has no @import left, equals HEAD's apart from the header comment and 16 dropped blank lines at file joins; in Chromium 1544 cssRules, all equal to HEAD's in order; computed styles of every element equal in all 28 views; probes from 01/03/07/17 equal. (4) 28 screenshots (feed, chat inbox, DM, fullscreen, room modal, profile, communities; 1280x800 + Pixel 7; light + dark), same page with branch vs HEAD sheet swapped: 25 identical, 3 differ by 12-38 px, the same count as two branch shots of the same page (render noise). (5) npm test 753/755 (2 known: roomCryptoInterop, sharedProtocol), build clean, e2e 54/54. `graphify` not installed: not run.
