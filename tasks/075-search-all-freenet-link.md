# TASK-075: "Search all of Freenet" link under the feed search

## Context & Goal
`#feed-search-input` searches Radica posts only. Offer the same query on Clover Search (`CLOVER_SEARCH_SITE`,
`ui/src/ecosystem.ts`) with a plain link opening a new tab. Do NOT embed clover's script: it would run with
Radica's node connection and delegates.

## Requirements
1. With a non-empty feed search, show a link "Search all of Freenet" to
   `/v1/contract/web/<CLOVER_SEARCH_SITE>/#q=<encodeURIComponent(query)>` (format used by clover's `search.js`).
   Hidden when the search is empty. Open it the way Radica opens other Freenet app links.
2. No third-party code loaded, nothing sent until the user clicks.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
- Not shipped: no feed link to Clover. `CLOVER_SEARCH_SITE` is used only by the ecosystem list (TASK-055).
- Fragment survives: the node shell appends `location.hash` to the app iframe's src (first 8192 chars, checked in the served shell page); the sandbox has `allow-popups allow-popups-to-escape-sandbox`.
- Existing app links are `<a target="_blank" rel="noopener noreferrer">` on `nodeOrigin()`; in native apps the document click handler in `main.ts` passes the full URL, fragment included, to `openExternalUrl`. Nothing new needed.

## Plan
- `ui/index.html`: hidden `<a id="feed-search-freenet" target="_blank" rel="noopener noreferrer" hidden>Search all of Freenet</a>` just below `.feed-head`; short mention in `#guide-modal`.
- `ui/src/main.ts`: where the feed render reads `searchQuery` (`qLower`), set `hidden = !searchQuery` and `href = ${nodeOrigin()}/v1/contract/web/${CLOVER_SEARCH_SITE}/#q=${encodeURIComponent(searchQuery)}`. Do it there, not in the `input` listener: other code clears the search programmatically. Check each of those paths re-renders the feed.
- If a CSS class sets `display` on the link, make sure `[hidden]` still hides it.
- No data or wire-format change, no `[core]` work, no new `CONTEXT.md` term. Moderation layers: not applicable (no user content shown or published; results are on Clover's page).

## Tasks
- [x] [ui] ui-1: link in `index.html`, wiring in `main.ts`, `#guide-modal` line, `updates.ts` entry.
- [x] [test] test-1 (after: ui-1): `npm test`, `npm run build`; by hand: link hidden when empty or cleared, new tab opens Clover with the query (include a query with spaces, `#` and `&`); `CHANGELOG.md`, `README.md`; close the spec. No unit test (no new logic).
