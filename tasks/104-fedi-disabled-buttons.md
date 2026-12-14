# TASK-104: Fediverse tab's disabled buttons look enabled; gerda hint outdated

## Context & Goal
Found by TASK-102's tester (2026-12-13, screenshot `.testnet-harness/runs/20261213-201801/shots/002-nobridge-1-fediverse-tab.png`):
1. In Identity → Fediverse, disabled buttons (Refresh, Claim my handle, Follow, and any other `fedi-*` control) look
   enabled: `ui/src/styles/19-fediverse.css` only sets `cursor: not-allowed` (since TASK-105 `66f80444`). Users can't
   see they're unavailable (the "No bridge" state, while connecting, over a limit).
2. `ui/scripts/gerda.mjs`'s "not running" hint tells people to start the testnet with `--fedlink`; since TASK-102
   fedlink is the default, so the hint should name the plain commands (and `--no-fedlink` only as the reason it may be off).

## Requirements
- Disabled `fedi-*` buttons/inputs look disabled in light, dark and forced-colors themes (match how the app styles
  other disabled buttons; contrast per TASK-091: disabled text need not meet 4.5:1 but must read as disabled), no
  hover/active effect while disabled. No behaviour change.
- gerda's hint text updated; its test in `ui/tests/testnetGerda.test.ts` follows.
- `npm test`, `npm run build`; a harness screenshot of the no-bridge tab showing the disabled look (port 7530 or free).
- CHANGELOG line.

## Reality check (2026-12-13)
Both points still hold on `feat/multi-backend-calls` (`31ae71ef`); nothing shipped for them yet.
1. **Buttons.** No global disabled style exists for `.btn-primary` / `.btn-secondary` (`styles/03-posts.css:78-96, 1026-1039`,
   `05-flat-panels.css:98-110`). Their `:hover` (background change) and `:active` (`scale(0.98)`) still apply while disabled.
   In `19-fediverse.css:105-111` all `#identity-panel-fediverse` disabled controls get `cursor: not-allowed` only, and just
   `.fedi-follow-row input:disabled` gets `opacity: 0.6`. The app's other disabled buttons use opacity plus a hover guard:
   `#chat-modal .rm-send-btn:disabled` 0.5 / `not-allowed` with `:hover:not(:disabled)` (`messengerChat.css:1817-1825`),
   `.rm-quick-media-btn` / `.rm-ptt-btn` 0.45, `.gap-controls button:disabled` 0.4, `.translate-btn:hover:not(:disabled)`.
   Forced colors: the only rules are focus (`03-posts.css:106`) and borders (`19-fediverse.css:500-508`). Nothing uses `GrayText`.
   Controls that `fediGlue.ts` can disable (all in `index.html:1060-1110`, plus rows it builds itself):
   `#fedi-refresh-btn` (:747), `#fedi-claim-btn` (:759), `#fedi-manual-claim-btn` (:764, :1107), `#fedi-follow-input` (:779),
   `#fedi-follow-btn` (:781), the per-row **Unfollow** `.btn-secondary.btn-sm` in `.fedi-account-list` (:859). Feed cards:
   `.fedi-card .fedi-action:disabled` already has `opacity: 0.6; cursor: progress` (`19-fediverse.css:464`), but
   `.fedi-card .fedi-action:hover` (:347) is not guarded. `#fedi-open-settings-btn`, `#fedi-copy-handle-btn` and the
   `#fedi-manual-handle-input` field are never disabled. `19-fediverse.css` is the last `@import` in `style.css`.
2. **gerda.** `ui/scripts/gerda.mjs:16-18` has:
   `START_HINT` = "start a testnet with fedlink on: `nix run .#desktop-testnet -- --fedlink` (or `npm run testnet -- --fedlink` inside `nix develop .#testnet`)"
   and `START_HINT_HARNESS` = "start the harness testnet with fedlink on: `npm run app:testnet-headless -- run --fedlink --hold`".
   `notRunningText` (:246-257) and `runGerda` (:288-298) capitalise and append them. The 401 message (:308) says
   "restart the testnet with fedlink". Since TASK-102 fedlink is on by default in both the runner and the harness
   (`harness-lib.mjs:88`, `:124-128`), so `--fedlink` is redundant. `ui/tests/testnetGerda.test.ts:252-261` pins
   `^... Start a testnet` and `includes(START_HINT.slice(1))` / `START_HINT_HARNESS.slice(1)`. `:353-379` matches the
   leading phrases only, which stay the same.

No product decision is needed.

## Plan
- **CSS only, `ui/src/styles/19-fediverse.css`** (no markup, no TS, no behaviour change). Replace the rules at :105-111 with:
  - `#identity-panel-fediverse :is(button, input):disabled { opacity: 0.5; cursor: not-allowed; }` (the chat send button's
    values; drop the separate `.fedi-follow-row input:disabled` rule).
  - No hover or active effect while disabled: `#identity-panel-fediverse .btn-primary:disabled:hover { background: var(--primary); }`,
    `#identity-panel-fediverse .btn-secondary:disabled:hover { background: var(--btn-secondary-bg); }`,
    `#identity-panel-fediverse :is(.btn-primary, .btn-secondary):disabled:active { transform: none; }`. The id selector
    beats `03-posts.css` / `05-flat-panels.css`, and the theme tokens keep light, dark and accent correct.
  - Feed cards: change `.fedi-card .fedi-action:hover` to `:hover:not(:disabled)` and keep the existing `:disabled` rule.
  - Forced colors, inside the existing `@media (forced-colors: active)` block:
    `#identity-panel-fediverse :is(button, input):disabled, .fedi-card .fedi-action:disabled { color: GrayText; opacity: 1; }`
    (the system colour for disabled; opacity over a forced Canvas would only look muddy).
  - Scoped to the Fediverse tab and fedi cards on purpose. A global `.btn-*:disabled` rule would restyle every page. That
    is out of scope here and could be a follow-up.
- **gerda strings, `ui/scripts/gerda.mjs`** (wording only; `notRunningText` and its callers stay as they are):
  - `START_HINT` = "start a testnet: `nix run .#desktop-testnet` (or `npm run testnet` inside `nix develop .#testnet`); fedlink is on unless it was started with `--no-fedlink`"
  - `START_HINT_HARNESS` = "start the harness testnet: `npm run app:testnet-headless -- run --hold`; fedlink is on unless it was started with `--no-fedlink`"
  - :308 becomes "... restart the testnet (it signs her in again)."
  - Leave `GERDA_USAGE` "(fedlink on)" alone: it describes the state gerda needs, not a flag.
- No data, contract or wire change, so `legacy.ts` is not affected. Moderation: n/a (no user-generated content touched).
- No new `CONTEXT.md` terms. Docs: one `CHANGELOG.md` **FIX** line. No `updates.ts` / `#guide-modal` entry (a polish fix,
  no new capability). `README.md` unchanged (its gerda mention has no hint text).

## Tasks
- [x] [ui] ui-1: `ui/src/styles/19-fediverse.css`: disabled look for `#identity-panel-fediverse :is(button, input):disabled`
  (opacity 0.5, `not-allowed`), hover and active neutralised for `.btn-primary` / `.btn-secondary` while disabled,
  `.fedi-card .fedi-action:hover:not(:disabled)`, forced-colors `GrayText` + `opacity: 1`, all as in the Plan.
  > ui: done in `ui/src/styles/19-fediverse.css` as planned: the old `cursor`-only rule and `.fedi-follow-row input:disabled` (0.6)
  > are replaced by `#identity-panel-fediverse :is(button, input):disabled { opacity: 0.5; cursor: not-allowed }`; disabled
  > `.btn-primary`/`.btn-secondary` `:hover` reset to `var(--primary)`/`var(--btn-secondary-bg)`, `:active` `transform: none`;
  > `.fedi-card .fedi-action:hover:not(:disabled)` (existing `:disabled` 0.6/`progress` kept); forced-colors block adds
  > `GrayText` + `opacity: 1` for both. No markup/TS change. `npm run build` passes.
- [x] [core] core-1: `ui/scripts/gerda.mjs`: new `START_HINT`, `START_HINT_HARNESS` and 401 message text as in the Plan.
  > core: both hints and the 401 message now use the Plan's wording verbatim. No bare `--fedlink` is left in gerda.mjs, and
  > `--no-fedlink` appears only as the reason fedlink may be off. `notRunningText` and its callers are unchanged. The existing
  > `tests/testnetGerda.test.ts` still passes (18/18) without edits. Note for test-1: the no-token message reads
  > "Restart it, start a testnet: ...; fedlink is on unless ...". That is the unchanged caller at :292 joined with the new hint.
- [x] [test] test-1: `ui/tests/testnetGerda.test.ts`: assert neither hint contains a bare `--fedlink`
  (`/(?<!no-)--fedlink/` does not match). `START_HINT` names `nix run .#desktop-testnet` and `START_HINT_HARNESS` names
  `run --hold`, and both name `--no-fedlink`. Keep the existing `notRunningText` / `runGerda` cases. The 401 case, if one
  exists, no longer expects "with fedlink". Then `node --experimental-strip-types --test tests/testnetGerda.test.ts`. (after: core-1)
  > test: new case "START_HINT / START_HINT_HARNESS (TASK-104)": `/(?<!no-)--fedlink/` matches neither hint nor any
  > `notRunningText` message (both modes); `START_HINT` names `` `nix run .#desktop-testnet` `` and `` `npm run testnet` ``,
  > `START_HINT_HARNESS` `` `npm run app:testnet-headless -- run --hold` ``, both `` `--no-fedlink` `` and "fedlink is on unless".
  > `runGerda` cases: the no-token message is pinned to "Restart it, start a testnet: `nix run .#desktop-testnet` … `--no-fedlink`."
  > and every refusal is checked for no bare `--fedlink`; the 401 case is pinned to ": restart the testnet (it signs her in again)."
  > Existing cases kept. 19/19 pass.
- [x] [test] test-2: new `ui/tests/fediDisabledStyle.test.ts` (source check on `19-fediverse.css`, same style as
  `a11yQuickFixes.test.ts`): a `#identity-panel-fediverse ... :disabled` rule with `opacity` < 1 and `cursor: not-allowed`.
  Disabled `:hover` rules reset the `.btn-primary` / `.btn-secondary` backgrounds to their tokens. `.fedi-card .fedi-action:hover`
  is guarded by `:not(:disabled)`. The forced-colors block sets `GrayText` on disabled fedi controls. (after: ui-1)
  > test: `ui/tests/fediDisabledStyle.test.ts` (6 cases) parses `19-fediverse.css` into rules (selector list, declarations,
  > enclosing `@media`): the disabled rule (opacity 0.5, in (0, 0.6], `not-allowed`; no other tab `:disabled` rule raises
  > opacity; no `.fedi-follow-row input:disabled`), disabled `:hover` backgrounds `var(--primary)` / `var(--btn-secondary-bg)`
  > (both tokens defined for light and dark in `01-base.css`), `:active` `transform: none`, no unguarded `.fedi-action:hover`,
  > the card `:disabled` rule kept, `GrayText` + `opacity: 1` for both selectors in forced colors, and `19-fediverse.css` last
  > in `style.css`. 6/6 pass; against the pre-ui-1 CSS (`e942ebbb^`) 4 of 6 fail, as they should.
- [x] [test] test-3: `ui/testnet/e2e/fedi-nobridge.mjs`: in the tab probe, also read `getComputedStyle` of `#fedi-claim-btn`,
  `#fedi-follow-btn` and `#fedi-follow-input`. Fail unless `opacity` < 1 and `cursor` is `not-allowed`. Run it on a free port,
  never 7509/7510/7718/7719 or the maintainer's fedlink ports 7711-7713. First check that no harness run is active and
  `ss -ltn` shows 7530 free. Then run `nix run .#desktop-testnet-headless -- run --no-fedlink --port 7530 --script ui/testnet/e2e/fedi-nobridge.mjs`
  (no `--fresh`, never touch `.testnet/`). Record the `nobridge-1-fediverse-tab` screenshot path here and check that the disabled
  look shows. (after: ui-1)
  > test: the tab probe reads `getComputedStyle` of `#fedi-claim-btn`, `#fedi-follow-btn`, `#fedi-follow-input` and fails unless
  > opacity < 1 and cursor `not-allowed`. No harness run was active (no `current.json`, no harness process) and 7530 was free.
  > `nix run .#desktop-testnet-headless -- run --no-fedlink --port 7530 --script ui/testnet/e2e/fedi-nobridge.mjs`: passed,
  > exit 0; all three `{"opacity":0.5,"cursor":"not-allowed"}`. Screenshot
  > `.testnet-harness/runs/20261213-204303/shots/002-nobridge-1-fediverse-tab.png`: Refresh, Claim my handle, Follow and
  > the follow box are visibly faded next to the enabled Bridge settings button.
- [x] [test] test-4: `npm test`, `npm run build` (zero errors). Add a `CHANGELOG.md` **FIX** line under the current heading
  (`ui/src/styles/19-fediverse.css`, `ui/scripts/gerda.mjs`, the tests). Mark TASK-104 🟢 DONE in the spec and `ISSUES.md`. (after: test-1..3)
  > test: `npm test` 1548/1548 pass; `npm run build` exit 0, no errors (only Vite's chunk size note). CHANGELOG **FIX** line
  > under 5.8.0. Rules: no user-generated content touched (moderation n/a), no new capability (no `updates.ts` /
  > `#guide-modal` / README entry, as planned), no contract change.

## Status
🟢 DONE (2026-12-13)
