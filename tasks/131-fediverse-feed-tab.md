# TASK-131: "Fediverse" tab in the home feed scope bar

## Context & Goal
The home feed's scope bar (`ui/index.html` `.feed-scope-nav`: Explore Network / Following / My Posts / Saved) has no
place to read only fediverse posts: fedlink cards (TASK-105, `ui/src/fediFeed.ts` `fediInView`/`mergeTimeline`) are
mixed into Explore and Following. Goal: a **Fediverse** tab that shows only the fediverse cards from accounts the user
follows through the bridge, and, when there are none, a placeholder that explains how to set it up and follow people,
with a button that opens **Identity → Fediverse** (`openIdentityModal("fediverse")`, as `settings-to-fediverse-btn`
in `ui/src/identity.ts` does).

## Reality check (2026-12-19)
- Nothing shipped yet: no `fediverse` scope in `ui/index.html` `.feed-scope-nav`, `FeedScope` (`ui/src/guestMode.ts`),
  `currentFeedScope` (`ui/src/main.ts` ~263) or `fediInView` (`ui/src/fediFeed.ts` ~765, Explore/Following only); no
  entry in `ui/src/updates.ts` or `git log`.
- Everything the spec rests on exists: `fediItems()` + `visibleFediItems(…, policy)` + `mergeTimeline` in
  `renderTimeline` (~3753), `fediFeedEntry`/`fediBeforeRender`/`fillFediCards` draw the cards, `fediGlue` calls
  `deps.renderTimeline()` when new cards arrive, `openIdentityModal("fediverse")` (`identity.ts` ~507).
- Guests: `identityTabs.ts` shows the Fediverse tab signed out in Radica (it only explains), and `resolveIdentityTab`
  falls back to the sign-in tab otherwise, so the same button works for guests and signed-in users.
- Decision (architect, not a product change): guests may open the Fediverse scope (`resolveFeedScope` keeps it); it
  holds nothing private and the placeholder tells them to sign in first. No `requireIdentity` on the button.
- Explore/Following keep their mixed-in cards (unchanged; the spec does not ask to remove them).

## Requirements
- New scope button `data-scope="fediverse"` after Following, label "Fediverse", same look as the others.
- In that scope the timeline shows only fediverse cards (no Radica posts), with the same moderation as today
  (`visibleFediItems`: hidden authors, reports, AI holds), search/tag filters, newest first.
- Empty state (no cards, or not signed in / bridge not set up / no follows): placeholder explaining the steps
  (sign in, claim your fediverse handle in Identity → Fediverse, follow `user@mastodon.social`, their public posts
  then show here) with a button that opens the Identity modal on the Fediverse tab.
- Signed-out guests may open the tab (placeholder tells them to sign in first) or are handled like other
  identity-only scopes — architect decides, keep it consistent with `resolveFeedScope`.
- Docs per AGENTS.md: `updates.ts`, `#guide-modal` fediverse section, `CHANGELOG.md`, `README.md` if relevant.
- Unit test for the pure part (scope filter / `fediInView` for the new scope).

## Plan
Smallest diff, no new module, no wire/contract change (pure view over the existing Fediverse inbox; nothing to keep
readable in `legacy.ts`).

Files:
- `ui/src/guestMode.ts` [core]: `FeedScope` gains `"fediverse"`; `resolveFeedScope` returns it for guests too.
- `ui/src/fediFeed.ts` [core]: `fediInView` is `true` for `scope === "fediverse"` whatever the category, sort or
  community (cards have no category nor Radica likes; the scope button closes any open community).
  `mergeTimeline` in that scope returns the cards alone (posts dropped even if some are passed). `filterFediItems`
  search/tag unchanged. Doc comments updated.
- `ui/index.html` [ui]: new `<button class="scope-btn btn-icon-text" id="scope-fediverse-btn" data-scope="fediverse">`
  right after `#scope-following-btn`, an inline SVG icon like the others, label "Fediverse" (no count).
  `#guide-modal` section "Follow Mastodon accounts (fediverse)" (~1906): one sentence about the Fediverse tab.
- `ui/src/main.ts` [ui]:
  - `currentFeedScope` typed `FeedScope` (import from `guestMode.ts`); `scopeFediverseBtn` element;
    `updateScopeBtnActive` also clears it.
  - listener like `scopeSavedBtn` but without `requireIdentity`: set scope, clear `activeCommunity` and its banner
    (as `switchToMyPostsScope` does), `reloadPosts()`.
  - `reloadPosts`: `scope === "fediverse"` → `timelinePosts = []` (explicit branch, no network fetch).
  - `renderTimeline`: hoist `const fediVisible = visibleFediItems(fediItems(), policy)` and pass it to `mergeTimeline`.
    Empty timeline in scope `fediverse`: if `fediVisible.length === 0` → setup placeholder in the existing
    `.empty-state` markup (title "No fediverse posts yet", ordered steps: sign in or create a key (only shown when
    signed out), claim your fediverse handle in Identity → Fediverse, follow someone such as `user@mastodon.social`
    there, their public posts then show here; button `.btn-primary` `#feed-fedi-setup-btn` "Set up Fediverse").
    Otherwise (cards exist but search/tag hides them) → `feedEmptyText({ …, hasFilter: true })` as today.
  - `#feed-fedi-setup-btn` click (delegated on `postsContainer`, as innerHTML is rebuilt) →
    `openIdentityModal("fediverse")` (guests land on the explaining tab, see reality check).
- CSS: none expected (`.scope-btn`, `.empty-state` reused); if the steps list needs spacing, add a rule in the existing
  feed stylesheet, [ui] owns it.
- `ui/src/updates.ts` [ui], `CHANGELOG.md` / `README.md` (Fediverse line) [test, per role rules].

Moderation (AGENTS.md, no new user content, only a new view on fediverse cards):
1. Local: cards keep `fediHtmlToText` (text only, `maskBadWords` via `fediItemOf` mask) and the Remote picture gate
   (`fediMediaVerdict`) — unchanged.
2. Filtering: the scope uses the same `visibleFediItems(fediItems(), policy)` (hidden/blocked remote authors, curator
   reports, AI holds); the placeholder decision uses the filtered list, so hidden cards never count.
3. Manual: the cards are the same `fediCard` markup with Report / Hide Author (Remove for moderators).

CONTEXT.md: new term **Fediverse scope** (added under "Fediverse (TASK-105)").

## Tasks
- [x] [core] core-1: `ui/src/guestMode.ts`: add `"fediverse"` to `FeedScope`; `resolveFeedScope` keeps `"fediverse"` for guests.
- [x] [core] core-2: `ui/src/fediFeed.ts`: `fediInView` true for scope `"fediverse"` (ignores category/sort/community); `mergeTimeline` returns cards only in that scope; update doc comments.
- [x] [ui] ui-1: `ui/index.html`: `#scope-fediverse-btn` (`data-scope="fediverse"`, icon + "Fediverse") after Following; one sentence on the Fediverse tab in the `#guide-modal` fediverse `<details>`.
- [x] [ui] ui-2: `ui/src/main.ts`: `FeedScope` type, `scopeFediverseBtn` + `updateScopeBtnActive`, click listener (no `requireIdentity`, closes community), explicit `reloadPosts` branch. (after: core-1)
- [x] [ui] ui-3: `ui/src/main.ts` `renderTimeline`: hoist `fediVisible`, setup placeholder vs `feedEmptyText(hasFilter)` in scope `fediverse`, delegated `#feed-fedi-setup-btn` → `openIdentityModal("fediverse")`. (after: core-2, ui-2)
- [x] [ui] ui-4: `ui/src/updates.ts`: entry dated the ship day (Fediverse tab in the feed: what it shows, the setup button, guests see the steps).
  > ui note: `npm run build` on this branch alone fails with TS2367/TS2322 until core-1 (`"fediverse"` in `FeedScope`) merges; with that type in place the build passes.
- [x] [test] test-1: `ui/tests/fediFeed.test.ts`: `fediInView`/`mergeTimeline` with `scope: "fediverse"` (cards only, posts dropped, newest first, true under Top / photo category / community; search and tag still filter). (after: core-2)
- [x] [test] test-2: `ui/tests/guestMode.test.ts`: `resolveFeedScope("fediverse", false)` and `(…, true)` stay `"fediverse"`. (after: core-1)
- [x] [test] test-3: `npm test`, `npm run build`; check moderation layers above, `updates.ts` + `#guide-modal`; add `CHANGELOG.md` entry and the README Fediverse line; close the spec and its `ISSUES.md` row. (after: ui-3, ui-4, test-1, test-2)
  > tester: `npm test` 1804/1804 pass (5 new tests in `fediFeed.test.ts`/`guestMode.test.ts`); `npm run build` passes. Headless harness (run 20261219-173957): the Fediverse tab hides Alice's 2 posts and shows the setup placeholder (signed in: 3 steps); **Set up Fediverse** opens Identity → Fediverse. Moderation: `visibleFediItems` before `mergeTimeline`, placeholder decided on the filtered list, cards keep Report/Hide author. `updates.ts`, `#guide-modal`, `CHANGELOG.md`, `README.md`, `CONTEXT.md` present.

## Status
🟢 DONE (2026-12-19)
