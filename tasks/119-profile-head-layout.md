# TASK-119: My profile page header looks disorganised

## Context & Goal
Reported by the maintainer on 2026-12-15 with a screenshot of **My profile** (`#profile-page`, desktop width, dark
theme). The header (`.profile-page-head`, `ui/index.html` ~line 426) is a wrapping flex row with
`align-items: center` (`ui/src/styles/07-radici-structure.css` ~line 360):
- the 96 px avatar floats vertically centred against a tall bio column, far below the name it belongs to;
- the actions (**Share my Wall**, **View public profile**, **Edit profile**) sit in a third column centred in the
  middle of the bio, wrapping onto two uneven rows;
- the info column is squeezed between the two, so a long bio wraps narrow.

Goal: a tidy, conventional profile header: avatar top-aligned beside the name, info column using the full width, the
three actions on one row under the info. Same content, same ids, same behaviour.

## Requirements
- CSS/markup only. Every id and click handler in `.profile-page-head` stays (`pp-avatar`, `pp-name`, `pp-poh-badge`,
  `pp-meta`, `pp-bio`, `pp-wallets`, `pp-posts-count`, `pp-roots-count`, `pp-share-wall-btn`, `pp-view-public-btn`,
  `pp-edit-btn`).
- Desktop: avatar top-aligned with the name; info column takes the rest of the width; actions in one row below the
  info (aligned with the info column), wrapping only when the column is too narrow.
- Narrow screens (≤ 600 px): stacked, nothing overflows horizontally.
- Light and dark themes both fine. Nothing else on the page changes (Linfa, roots, identity panels).
- Moderation rules: not applicable (no new user content; bio rendering unchanged).

## Status
🟢 DONE (2026-12-15)

## Reality check (2026-12-15)
Confirmed in the code, nothing shipped for it yet (`git log`, `ui/src/updates.ts`):
- `ui/index.html` ~426-446: `.profile-page-head` has three children: `img#pp-avatar`, an unnamed info `<div>`
  (name row, `#pp-meta`, `#pp-bio`, `#pp-wallets`, `.pp-counts`) and `div.pp-actions` with an inline
  `style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;"`.
- `ui/src/styles/07-radici-structure.css`: two duplicate `.profile-page-head` rules (~360 and ~366: `display: flex;
  align-items: center; flex-wrap: wrap; gap: 22px; margin-bottom: 26px`), `.profile-page-head > div { flex: 1 }`
  (~458) which also hits `.pp-actions` (a `div`), so info and actions share the row and actions centre on the bio.
  Avatar 96 px (~372, overrides the 42 px composer rule at ~323), `h1` 2.5rem, `.pp-meta`, `.pp-counts`, `.pp-edit`.
- `ui/src/styles/09-integrations.css` ~1204: `.profile-page-head .profile-name-row { justify-content: flex-start }`.
  `ui/src/styles/03-posts.css` ~999 `.pp-bio` (pre-wrap, break-word): untouched.
- No `@media` rule targets `.profile-page-head` or `.pp-actions` (only `body.panel-open #profile-page` in
  `08-social.css`, unrelated). So narrow screens rely on flex-wrap today.
- DOM dependencies: `ui/src/main.ts` ~8653-8723 uses only ids (`pp-avatar`, `pp-view-public-btn`, `pp-share-wall-btn`,
  `pp-edit-btn`), no structural selectors. `ui/tests/templateNesting.test.ts` checks `id="pp-share-wall-btn"`,
  `id="pp-bio"` and `.pp-bio { white-space: pre-wrap }`: all stay true. No test reads the header's structure.
- Moderation: not applicable (no new content; bio rendering unchanged). No `[core]` work.

## Plan
Smallest change: CSS grid, no markup move, only the inline style goes.
- `ui/index.html`: remove the inline `style` on `div.pp-actions` (ids, order and handlers unchanged).
- `ui/src/styles/07-radici-structure.css`:
  - merge the two `.profile-page-head` rules into one: `display: grid; grid-template-columns: auto minmax(0, 1fr);
    align-items: start; gap: 12px 22px; margin-bottom: 26px;` (`minmax(0, 1fr)` so a long bio or wallet chip cannot
    push the column wider than the page).
  - `.profile-page-head > div { flex: 1 }` becomes `.profile-page-head > div { min-width: 0; text-align: left; }`.
  - new `.pp-actions { grid-column: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }`: actions on
    one row under the info, aligned with the info column, wrapping only when narrow.
  - new `@media (max-width: 600px)`: `.profile-page-head { grid-template-columns: minmax(0, 1fr); }` and
    `.pp-actions { grid-column: 1; }`: avatar, info, actions stacked, left aligned.
  - Theme: only layout properties change, colours untouched, so light and dark stay as they are.
- `ui/src/updates.ts`: one entry at the top, 2026-12-15, "**Fixed: tidier My profile header** ...".
- `CHANGELOG.md`: `**FIX**` under `5.10.0 / 2026-12-15`, TASK-119, files listed.
- Not touched: `#guide-modal` (no new capability), `README.md`, `CONTEXT.md` (no new terms), `.pp-bio`, other
  `#profile-page` sections.

## Tasks
- [x] [ui] ui-1: `ui/index.html` drop the inline style on `.pp-actions`; `ui/src/styles/07-radici-structure.css` merge
  the `.profile-page-head` rules into the grid above, replace `> div { flex: 1 }` with `min-width: 0`, add `.pp-actions`
  and the `@media (max-width: 600px)` stacked rule.
  > done: grid header, inline style removed, `.pp-actions` + 600 px stacked rule added.
- [x] [ui] ui-2: `ui/src/updates.ts` new top entry (2026-12-15): My profile header tidied: photo next to your name,
  bio uses the full width, **Share my Wall**, **View public profile** and **Edit profile** on one row below. Nothing to do.
  > done: top entry added in `ui/src/updates.ts`.
- [x] [test] test-1 (after: ui-1): in `ui/tests/templateNesting.test.ts` (next to the `#pp-bio` check) assert
  `.profile-page-head` is `display: grid` with `grid-template-columns`, `.pp-actions` has `grid-column: 2`, a
  `@media (max-width: 600px)` rule sets `.pp-actions { grid-column: 1 }`, `.pp-actions` has no inline `style` in
  `index.html`, and all 11 ids from Requirements are still inside `.profile-page-head`.
- [x] [test] test-2 (after: ui-1, ui-2): `npm test`, `npm run build` zero errors; check the header by eye or screenshot
  at desktop width and at 375 px in light and dark (headless harness only, never the user's display); add the
  `CHANGELOG.md` `**FIX**` entry under 5.10.0 (TASK-119, `ui/index.html`, `ui/src/styles/07-radici-structure.css`,
  `ui/src/updates.ts`, `ui/tests/templateNesting.test.ts`); set Status and the `ISSUES.md` row to 🟢 DONE.
  > done: `templateNesting.test.ts` 5b added; `npm test` 1689/1689, `npm run build` ok; Playwright headless (vite preview) at 1400/375 px, light+dark: avatar top = name top on desktop, actions one row under info, no horizontal overflow (scrollWidth = viewport); CHANGELOG FIX added.
