# TASK-091: UX and accessibility quick fixes

## Reality check (2026-12-12)
All 6 requirements still hold on `fix/ux-a11y-quick` (v1.3.1); nothing already shipped, no removed feature involved, no
product decision needed. Corrections and additions:
- **IME**: three Enter handlers are missing from the list: `communities.ts:498` (community search), the `promptDialog`
  keydown in `dialogs.ts:127`, and Ctrl/Cmd+Enter publish in `shortcuts.ts:652`. `main.ts:4759` checks `isComposing` but
  not Safari's `keyCode === 229`, so it is not fully right. All four join the fix.
- **Tablists**: `.apps-filter-row` (`index.html:1919`) has the same defect. `#events-view-tabs` and `#uview-tabs` have
  `role="tab"` buttons but no arrow keys. `#identity-tabs` and `#greenhouse-tabs` are real tabs and stay.
- **Contrast**: the worst accent is cyan, not green (3.63 on `--primary-soft`, 3.64 on `--light`). With an accent, muted
  text on count pills is about 4.1. `#rm-header-trust-badge` also has `.secret` (2.07) and `.channel` (4.10) variants.
  `.identity-badge.viso` is 3.46 or less in light; `.identity-badge.pq` and the mail values next to it use dark-theme
  colours in light too (2.34 down to 1.53).
- **Empty feed**: the state is `freenet.isNodeOnline` (getter, `freenet.ts:819`, over private `isConnected`). It is set only
  by `connect()` at start, like the "Your node is online" label: a node lost later in the session still reads online.
  Existing limit, not changed here. `init()` calls `reloadPosts()` after `connect()`, so the text is redrawn.
- **Existing tests**: no unit or e2e test asserts the old empty-feed text, the changed roles, the toast container or the
  colour tokens. Must stay green: `identityTabsMarkup.test.ts:61-69` (identity tabs keep `role="tab"`),
  `likeHistory.test.ts:53` and `e2e/app.spec.ts:283,286` (locate `#uview-tabs [data-tab=...]`, not the role),
  `e2e/moderation.spec.ts:99` (`.sort-btn[data-sort]`), `e2e/app.spec.ts:166` ("Nothing saved yet"),
  `templateNesting.test.ts:340-350` (order and text of the `.sort-btn` / `.feed-tree-chip` rules),
  `e2e/chat-modals.spec.ts:27` (`#rm-inline-verify-btn`), `dialogs.test.ts`, `messengerChat.test.ts` (`enterSends`).

Seen, left out (same kind of defect, not in the requirements): hard-coded `#fff` on `.articles-filter-btn.active` and
`.rm-mini-act.primary` in dark; `.rm-ttl-btn` green text in light; no `aria-pressed` on `.sort-btn` / `.cat-btn` / Communities
sort and flair buttons.

## Context & Goal
A UX check against Modern Web Guidance (real browser, desktop and Pixel 7, axe-core, no Freenet node, 2026-12-12) found
small, low-risk defects. This task fixes them. Out of scope, left to TASK-092: focus containment and `role="dialog"` on
the `.modal-overlay` popups, and page title / focus on page change.

## Requirements
1. **Toasts are announced.** `showToast` (`ui/src/dialogs.ts`) creates its container on first use with no role, so screen
   readers stay silent. Info and warning toasts are announced politely (`role="status"`), errors as `role="alert"`. The
   live region must be in the page before text is added to it. No visual change.
2. **Contrast, light theme, every accent.** Text reaches 4.5:1:
   - `--primary` text on `--primary-soft` backgrounds is about 4:1 (`#3e7a20` on `#e0e3cf`): rail active item, active
     category pill, count pills, Identity badges, active community/flair/sort pills, mail Inbox (4.25), tree kicker (4.46).
   - `--rm-text-muted` in chat is 3.4 to 4:1 (`#847968` on `#fbf8f2` / `#e2e8d7`), `ui/src/messengerChat.css:37`. Check
     the other three theme blocks (lines 108, 151, 179) too; `#rm-header-trust-badge` is 4.17.
   - The focus ring (`--focus-ring`, `ui/src/styles/01-base.css:47`, 42% primary) reaches 3:1 against the page in both
     themes, and stays visible in forced-colors mode (today `outline: none` plus a box-shadow, `03-posts.css:98`).
   Prefer changing the shared tokens over per-component overrides.
3. **Enter during IME composition never submits.** Missing `isComposing` / `keyCode === 229` check:
   `communitiesRail.ts:1045`, `messengerNewChat.ts:362`, `main.ts:1626` and `:1629`, `gifPicker.ts:389`,
   `mentionPicker.ts:86`, `messengerMentions.ts:106`. Check each one; the composers (`messengerLogic.ts:296`,
   `main.ts:4759`) are already right. Reuse one helper.
4. **Targets at least 24x24 CSS px**: `.sort-btn` (20 high), `#feed-open-tree-btn` (16 to 18), `.draft-translate` (23),
   `.reddit-dir-join` (22), `#sidebar-stat-myposts` (20), `#rm-inline-verify-btn` (15). Inline footer links
   (`.eco-link`) are text links and stay.
5. **Filter bars have correct roles.** `#rm-filter-bar`, `#comm-page-pills`, `#articles-filter-tabs` and
   `#music-filter-tabs` are `role="tablist"` with plain buttons inside. They filter a list, so either a labelled
   `role="group"` with `aria-pressed` buttons, or real tabs with arrow keys; pick the smaller correct one. Check the
   other tablists in `index.html` for the same defect. `#trending-tags` has an `aria-label` on a role-less div.
6. **The empty feed says why it is empty** (`main.ts:3560`). "No posts match the current filter. Be the first to
   publish" shows with no filter set and while offline. Distinguish: not connected to a node; no posts yet; a search or
   filter with no result.

## Status
🟢 DONE (2026-12-12)

## Plan
No data shape, signed message, contract or wire change; no new dependency; old records unaffected.
**Moderation (3 layers)**: no user content is created or newly displayed. The empty-feed text is static copy; what
`renderTimeline` filters is unchanged.

### File ownership (both agents work in the same tree: one owner per file)
| Owner | Files |
|---|---|
| core | `ui/src/messengerLogic.ts`, `ui/src/feedEmpty.ts` (new), `ui/src/dialogs.ts`, `ui/src/shortcuts.ts`, `ui/src/communities.ts`, `ui/src/communitiesRail.ts`, `ui/src/gifPicker.ts`, `ui/src/mentionPicker.ts`, `ui/src/messengerMentions.ts`, `ui/src/messengerNewChat.ts`, `ui/src/messengerShell.ts`, `ui/src/messengerInbox.ts`, `ui/src/articlesPage.ts`, `ui/src/musicPage.ts` |
| ui | `ui/index.html`, `ui/src/main.ts` (all of it, IME and empty feed included), `ui/src/messengerChat.css`, `ui/src/styles/{01-base,02-shell,03-posts,04-pages,08-social,10-greenhouse-settings,11-reposts-linfa,12-communities,13-tree}.css`, `ui/src/updates.ts` |
| test | `ui/tests/a11yQuickFixes.test.ts` (new), `ui/tests/messengerChat.test.ts`, `CHANGELOG.md` |

### Contracts between the two (fixed, so neither waits for the other)
```ts
// messengerLogic.ts; enterSends() uses it too
export function imeComposing(e: { isComposing: boolean; keyCode?: number }): boolean // isComposing || keyCode === 229
// feedEmpty.ts (pure, no DOM)
export function feedEmptyText(o: { online: boolean; hasPosts: boolean; hasFilter: boolean }): { title: string; hint: string }
```
`index.html`, direct child of `<body>`, before the app script can call it:
```html
<div id="toast-container">
  <div id="toast-status" class="toast-region" role="status" aria-atomic="false"></div>
  <div id="toast-alert" class="toast-region" role="alert" aria-atomic="false"></div>
</div>
```

### 1. Toasts
`showToast` appends the toast to `#toast-alert` for `error`, else to `#toast-status`, and no longer creates the
container. `aria-atomic="false"`: only the new toast is read, not the whole stack. CSS: `.toast-region` takes over the
column flex and the 8px gap; `#toast-container` gets `gap: 0`, and
`.toast-region:not(:empty) + .toast-region:not(:empty) { margin-top: 8px; }`. Never `display: none` an empty region (it
would leave the accessibility tree). No whitespace inside the regions, or `:empty` fails. Only visible effect: with both
kinds on screen, errors sit under the others.

### 2. Contrast: final values
**`01-base.css`**
| Token | Now | New |
|---|---|---|
| light `--primary`, `--accent` | `#3e7a20` | `#366c1b` |
| light `--primary-hover` | `#346a1a` | `#2d5c16` |
| light `--primary-soft` | `rgba(62, 122, 32, 0.12)` | `rgba(54, 108, 27, 0.12)` |
| light `--text-muted` | `#6b6152` | `#5f5648` |
| dark `--text-muted` | `#a39a8a` | `#aaa191` |
| `[data-accent]` `--primary-soft` mix (both themes) | 14% | 12% |
| ocean light primary / hover | `#1f6392` / `#1a547c` | `#1b5a85` / `#174d72` |
| plum light primary / hover | `#7a3d8f` / `#69337b` | `#743a88` / `#633174` |
| cyan light primary / hover | `#0e7490` / `#0b5f77` | `#095d74` / `#084e61` |
| slate light, every dark primary, dark `--primary-soft` (no accent) | | unchanged |
| `--focus-ring` | `0 0 0 2px` 42% primary | `0 0 0 1px var(--bg), 0 0 0 3px var(--primary)` |

Leave `--gh-planned`.

Also the state colours in `04-pages.css` (line 1178 and lines 1299-1326). The base rule gets the light value, and a
`[data-theme="dark"]` rule keeps today's value (Viso already has one):
| Selector | Light | Dark | Lowest light ratio |
|---|---|---|---|
| `.identity-badge.viso` | `#075985` | `#38bdf8` (unchanged) | 5.52 |
| `.identity-badge.pq` | `#4338ca` | `#818cf8` | 5.33 |
| `.identity-code-box.fmail-val`, `.identity-meta-pq` | `#4338ca` | `#a5b4fc`, `#818cf8` | 6.32 |
| `.identity-code-box.fmail-val.inbox`, `.identity-meta-ok` | `#065f46` | `#34d399`, `#10b981` | 6.14 |
| `.identity-meta-warn` | `#92400e` | `#fbbf24` | 5.67 |

`.identity-badge.ok` and `.local` pass through `--primary` alone (4.83 or more on the card).

Computed ratios (WCAG 2.x, rounded down, accent tint of the surfaces included). "soft" = `--primary` text on
`--primary-soft` over that surface; "muted" = `--text-muted`; "mail" = active mail folder on the card.
| Theme, accent | soft on bg | soft on card | soft on footer | plain on footer | plain on `--light` | mail | muted on bg | muted on `--light` | muted on soft | `--on-primary` on primary | ring on bg, before -> after |
|---|---|---|---|---|---|---|---|---|---|---|---|
| light, none | 4.76 | 5.04 | 4.58 | 5.39 | 5.01 | 5.15 | 6.40 | 5.71 | 5.42 | 6.32 | 1.76 -> 5.62 |
| light, ocean | 4.97 | 5.48 | 4.65 | 5.50 | 4.91 | 5.68 | 5.78 | 4.80 | 4.86 | 7.37 | 1.84 -> 5.91 |
| light, plum | 5.21 | 5.74 | 4.87 | 5.78 | 5.15 | 5.98 | 5.76 | 4.79 | 4.83 | 7.76 | 1.91 -> 6.21 |
| light, cyan | 4.98 | 5.49 | 4.66 | 5.52 | 4.92 | 5.71 | 5.77 | 4.79 | 4.84 | 7.42 | 1.76 -> 5.93 |
| light, slate | 5.48 | 6.04 | 5.13 | 6.07 | 5.41 | 6.26 | 5.78 | 4.80 | 4.86 | 8.13 | 1.93 -> 6.51 |
| dark, none | 7.89 | 7.18 | 7.54 | 10.37 | 10.01 | 8.93 | 7.53 | 7.06 | 5.56 | 9.39 | 2.75 -> 10.68 |
| dark, ocean | 6.99 | 6.38 | 6.84 | 8.64 | 8.12 | 7.18 | 6.81 | 6.28 | 5.40 | 8.93 | 2.61 -> 8.82 |
| dark, plum | 6.38 | 5.83 | 6.23 | 7.75 | 7.29 | 6.45 | 6.85 | 6.32 | 5.53 | 8.20 | 2.45 -> 7.91 |
| dark, cyan | 7.92 | 7.23 | 7.77 | 10.00 | 9.39 | 8.31 | 6.78 | 6.24 | 5.27 | 9.92 | 2.84 -> 10.19 |
| dark, slate | 7.97 | 7.24 | 7.80 | 10.20 | 9.55 | 8.46 | 6.71 | 6.17 | 5.15 | 10.88 | 2.91 -> 10.39 |

"muted on soft" above is over `--bg`. Over `--card-bg` (selected Communities directory row), dark: none 5.06, ocean 4.93,
plum 5.05, cyan 4.81, slate 4.68.

**Forced colors** (`03-posts.css`, right after the ring rule; `!important` because many rules below set `outline: none`
with higher specificity, the chat ones included):
```css
@media (forced-colors: active) {
  :focus-visible { outline: 2px solid Highlight !important; outline-offset: 2px; }
}
```

**`messengerChat.css`** (line numbers before the edit)
| Block | Token | Now | New |
|---|---|---|---|
| default light (line 37) | `--rm-text-muted` | `#847968` | `#5f5648` |
| | `--rm-accent` / `--rm-accent-hover` | `#3e7a20` / `#336619` | `#366c1b` / `#2d5c16` |
| | `--rm-accent-soft`, `--rm-bg-active` | `rgba(62, 122, 32, 0.13)` | `rgba(54, 108, 27, 0.12)` |
| | `--rm-bubble-theirs-meta` | `#7d7262` | `#6b6152` |
| | `--rm-amber-comm` / `--rm-amber-soft` | `#9a5b13` / `rgba(154, 91, 19, 0.12)` | `#7f4a0e` / `rgba(127, 74, 14, 0.12)` |
| | `--rm-danger` / `--rm-danger-soft` | `#c2410c` / `rgba(194, 65, 12, 0.1)` | `#a33408` / `rgba(163, 52, 8, 0.1)` |
| default dark (line 108) | `--rm-text-muted` | `#857b6b` | `#a39a8a` |
| Signal light (line 151) | `--rm-text-muted`, `--rm-bubble-theirs-meta` | `#768194`, `#727d90` | `#5a6474` (both) |
| | `--rm-accent`, `--rm-bubble-mine` | `#2c6bed` | `#2059cf` |
| | `--rm-accent-hover` | `#1f5ad3` | `#1a49ab` |
| | `--rm-bubble-mine-meta` | alpha 0.78 | alpha 0.85 |
| Signal dark (line 179) | `--rm-text-muted` | `#78849b` | `#919db3` |
| | `--rm-accent-soft` | alpha 0.16 | alpha 0.12 |
| | `--rm-bubble-mine-meta` | alpha 0.75 | alpha 0.85 |
| `[data-accent]` surfaces (line 3540) | `--rm-bg-subtle` / `--rm-bg-hover` / `--rm-bg-active` mix | 12 / 17 / 14% | 7 / 8 / 12% |
| dark `[data-accent]` surfaces (line 3552) | `--rm-bg-subtle` / `--rm-bg-hover` / `--rm-bg-active` mix | 11 / 16 / 18% | 8 / 7 / 12% |
| badge `.rm-trust-pill.channel` | text | `#2563eb` | light `#1e40af`; add a `[data-theme="dark"]` rule `#60a5fa` |
| badge `.rm-trust-pill.secret` | text (`!important`) | `#10b981` | light `#065f46`; add a `[data-theme="dark"]` rule `#10b981 !important` |

Chat ratios with those values. First columns: `--rm-text-muted` on each surface; then the trust badge variants.
| Theme, accent | inbox | canvas | elevated | subtle | hover row | active row | badge E2EE | secret | channel | bridged | blocked |
|---|---|---|---|---|---|---|---|---|---|---|---|
| light, none | 6.80 | 6.29 | 7.21 | 5.71 | 5.30 | 5.74 | 5.00 | 6.28 | 6.93 | 5.68 | 5.51 |
| light, ocean | 6.41 | 5.59 | 7.21 | 5.17 | 4.74 | 5.36 | 5.41 | 5.93 | 6.52 | 5.34 | 5.17 |
| light, plum | 6.40 | 5.58 | 7.21 | 5.16 | 4.73 | 5.33 | 5.67 | 5.91 | 6.51 | 5.34 | 5.17 |
| light, cyan | 6.40 | 5.58 | 7.21 | 5.16 | 4.73 | 5.34 | 5.42 | 5.92 | 6.52 | 5.34 | 5.17 |
| light, slate | 6.41 | 5.59 | 7.21 | 5.17 | 4.74 | 5.36 | 5.96 | 5.93 | 6.52 | 5.35 | 5.17 |
| dark, none | 6.76 | 6.97 | 6.28 | 6.01 | 5.45 | 5.05 | 7.31 | 6.01 | 6.79 | 6.88 | 5.64 |
| dark, ocean | 6.07 | 6.42 | 5.44 | 5.18 | 4.76 | 4.79 | 6.79 | 5.27 | 6.04 | 6.04 | 4.99 |
| dark, plum | 6.10 | 6.45 | 5.49 | 5.22 | 4.79 | 4.90 | 6.20 | 5.35 | 6.09 | 6.06 | 4.99 |
| dark, cyan | 6.04 | 6.40 | 5.41 | 5.15 | 4.74 | 4.67 | 7.70 | 5.21 | 6.00 | 6.03 | 5.00 |
| dark, slate | 5.97 | 6.34 | 5.33 | 5.06 | 4.66 | 4.55 | 7.73 | 5.20 | 5.96 | 5.92 | 4.89 |
| Signal light (any accent) | 5.98 | 5.48 | 5.98 | 5.27 | 4.94 | 5.17 | 5.24 | 6.62 | 7.33 | 6.01 | 5.82 |
| Signal dark, none | 6.37 | 6.73 | 5.68 | 5.25 | 4.62 | 5.00 | 4.95 | 5.44 | 6.20 | 6.28 | 5.18 |
| Signal dark, ocean | 6.17 | 6.53 | 5.54 | 5.27 | 4.84 | 4.87 | 4.74 | 5.19 | 5.96 | 5.96 | 4.93 |
| Signal dark, plum | 6.21 | 6.56 | 5.58 | 5.31 | 4.88 | 4.98 | 4.79 | 5.29 | 6.02 | 5.98 | 4.93 |
| Signal dark, cyan | 6.14 | 6.51 | 5.50 | 5.24 | 4.82 | 4.75 | 4.70 | 5.13 | 5.92 | 5.95 | 4.94 |
| Signal dark, slate | 6.07 | 6.45 | 5.42 | 5.15 | 4.74 | 4.63 | 4.66 | 5.12 | 5.88 | 5.83 | 4.82 |

Bubble meta: theirs light 6.07 (5.21 on a quote); theirs Signal light 5.98 (5.42); mine Signal light 4.94, dark 4.71.

### 3. Enter during composition
`imeComposing(e)` returns early at: `communitiesRail.ts:1042`, `communities.ts:496`, `messengerNewChat.ts:361`,
`gifPicker.ts:388`, `dialogs.ts:127` (whole handler, before Tab and Escape), `shortcuts.ts:652` (condition), `mentionPicker.ts:82` and
`messengerMentions.ts:94` (whole handler: while composing, arrows, Tab and Escape belong to the IME too),
`main.ts:1625`, `:1628`, and `:4759` in place of its `e.isComposing`.

### 4. Targets
`min-height: 24px` on `.sort-btn` (the later rule, `10-greenhouse-settings.css:597`), `.feed-tree-chip`,
`.draft-translate`, `.reddit-dir-join`, `.profile-stat-btn`, `#chat-modal .rm-e2ee-banner button`. No width change needed.

### 5. Roles
Smallest correct form: `role="group"` + `aria-label` + `aria-pressed` on the buttons, kept in step wherever `.active`
(or `aria-selected`) is toggled today. No key handling.
| Element | Markup | State |
|---|---|---|
| `#rm-filter-bar` ("Filter conversations") | `messengerShell.ts` (core) | `messengerInbox.ts:664` (core) |
| `#comm-page-pills` (keeps its label) | `index.html` (ui) | `pillsHtml` in `communitiesRail.ts` (core); not on the Create pill |
| `#articles-filter-tabs` ("Filter articles") | `index.html` (ui) | `articlesPage.ts:725` (core) |
| `#music-filter-tabs` ("Filter releases") | `index.html` (ui) | `musicPage.ts:806` (core) |
| `.apps-filter-row` (keeps its label) | `index.html` (ui) | `main.ts:862` (ui) |
| `#events-view-tabs` (drop `role="tab"`, `aria-selected`; keep `aria-controls`) | `index.html` (ui) | `main.ts:3421` (ui) |
| `#uview-tabs` (drop `role="tab"`, `aria-selected`) | `index.html` (ui) | `main.ts:6515`, selector in `11-reposts-linfa.css:101` (ui) |
| `#trending-tags`: add `role="group"` | `index.html` (ui) | chips in `renderTrending`, `main.ts` (ui) |

### 6. Empty feed
`feedEmptyText`, first match wins:
1. `hasFilter && hasPosts`: title "No posts match your search or filter.", hint "Try other words, or clear the filter."
2. `!online`: title "Not connected to a Freenet node.", hint "Only posts stored on this device can show here. Start your node, then reload the page."
3. `hasFilter`: same text as 1.
4. otherwise: title "No posts here yet.", hint "New posts appear as your node receives them. You can also publish the first one."

In `renderTimeline`, only the last `else` (`main.ts:3557`) changes; the saved, my posts and media texts stay. Inputs:
`online: freenet.isNodeOnline`, `hasPosts: timelinePosts.length > 0`,
`hasFilter: Boolean(searchQuery || activeTagFilter) || currentCategory !== "all" || currentFeedSort !== "recent"`.
A community, a person's wall and the Following scope are places, not filters: they read "No posts here yet." Markup: the two
`<p>` of the "You haven't published any posts yet" block just above it.

### Docs
`updates.ts` entry (2026-12-12). No Guide or README change: no new capability. `CONTEXT.md` terms are added by this plan.

## Tasks
- [x] [core] core-1: `imeComposing` in `messengerLogic.ts` (used by `enterSends`) and at every core call site of Plan 3: `communitiesRail.ts`, `communities.ts`, `messengerNewChat.ts`, `gifPicker.ts`, `dialogs.ts`, `shortcuts.ts`, `mentionPicker.ts`, `messengerMentions.ts`
- [x] [core] core-2: `feedEmpty.ts` with `feedEmptyText`, exact copy and order of Plan 6
- [x] [core] core-3: `showToast` in `dialogs.ts` writes into `#toast-status` / `#toast-alert` (Plan 1); no container creation (after: core-1, same file)
- [x] [core] core-4: group role, label and `aria-pressed` in `messengerShell.ts`, `messengerInbox.ts`, `communitiesRail.ts`, `articlesPage.ts`, `musicPage.ts` (Plan 5) (after: core-1, same file)
- [x] [ui] ui-1: `index.html`: static toast regions and the role changes of Plan 5; toast region CSS in `08-social.css`
- [x] [ui] ui-2: app tokens, focus ring, forced-colors rule and identity state colours (`01-base.css`, `03-posts.css`, `04-pages.css`), exact values of Plan 2
  > fail: `contrast, app tokens: dark, cyan` / `dark, slate`: "--text-muted on --primary-soft over --card-bg: 4.42 < 4.5" / "4.30 < 4.5". Visible on the selected row of the Communities directory (`.reddit-dir-item.active .reddit-dir-meta`, axe 4.39 / 4.28). Better than master (4.21 / 4.09); the plan's "muted on soft" column was computed over `--bg` only.
  > fixed: dark `--text-muted` is now `#aaa191`; on that row cyan 4.81, slate 4.68.
- [x] [ui] ui-3: chat tokens, accent surfaces and trust badge variants in `messengerChat.css`, exact values of Plan 2
  > fail: `contrast, chat tokens: Signal palette, dark, <accent>`: "trust badge: 4.44 / 4.49 / 4.40 / 4.37 < 4.5" (ocean / plum / cyan / slate; axe agrees on ocean, cyan and slate). Same as master. The plan's "Signal dark (any accent)" 4.63 holds only without an accent: `[data-theme="dark"][data-accent] #chat-modal .rm-messenger-card` comes later with the same specificity and tints the Signal surfaces.
  > fixed: Signal dark `--rm-accent-soft` alpha 0.12; badge ocean 4.74, plum 4.79, cyan 4.70, slate 4.66.
- [x] [ui] ui-4: 24px targets of Plan 4 (`02-shell.css`, `10-greenhouse-settings.css`, `12-communities.css`, `13-tree.css`, `messengerChat.css`) (after: ui-3, same file)
- [x] [ui] ui-5: `main.ts`: `imeComposing` at the 3 sites, `feedEmptyText` in `renderTimeline`, `aria-pressed` for apps, events, profile tabs and trending chips; selector in `11-reposts-linfa.css` (imports need core-1 and core-2 to type-check; signatures are fixed above)
- [x] [ui] ui-6: `updates.ts` entry (after: ui-1 to ui-5)
- [x] [test] test-1: `ui/tests/a11yQuickFixes.test.ts`: `imeComposing` (composing, 229, plain Enter) and source checks that every site of Plan 3 calls it; `feedEmptyText` (4 cases and their order); `index.html` has both toast regions, empty, with their roles; no `role="tablist"` left except `#identity-tabs` and `#greenhouse-tabs`; contrast of the token values parsed from the CSS, 4.5:1 for soft and muted and 3:1 for the ring, in every accent and theme. Add a 229 case for `enterSends` in `messengerChat.test.ts` if missing (after: core, ui)
  > note (core): `ui/tests/calls.test.ts` fails since core-3: `showToast` no longer creates its container and the fake `document` (lines 811 and 880) returns null for every id. Use `getElementById: (id: string) => (id.startsWith("toast-") ? el() : null)` in both; checked on a copy.
- [x] [test] test-2: `npm test`, `npm run build`, e2e specs listed in the reality check when a browser is available; in the browser: an info and an error toast land in their regions, target heights at least 24px, forced-colors focus outline, empty feed offline / filtered / empty, light and dark, desktop and phone width (after: test-1)
  > note (test, 2026-12-12): `npm test` 1047 passed, 0 failed, and the build passes, after the ui-2 and ui-3 fixes. All 58 e2e tests passed before those two colour changes (12 of them on a rerun) and were not run again. axe color-contrast in dark, every accent: 0 on feed, Communities and chat (default and Signal palette, a conversation open).
- [x] [test] test-3: `CHANGELOG.md` entry, spec status and `ISSUES.md` row closed (after: test-2)
