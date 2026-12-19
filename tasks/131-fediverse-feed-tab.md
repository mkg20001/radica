# TASK-131: "Fediverse" tab in the home feed scope bar

## Context & Goal
The home feed's scope bar (`ui/index.html` `.feed-scope-nav`: Explore Network / Following / My Posts / Saved) has no
place to read only fediverse posts: fedlink cards (TASK-105, `ui/src/fediFeed.ts` `fediInView`/`mergeTimeline`) are
mixed into Explore and Following. Goal: a **Fediverse** tab that shows only the fediverse cards from accounts the user
follows through the bridge, and, when there are none, a placeholder that explains how to set it up and follow people,
with a button that opens **Identity → Fediverse** (`openIdentityModal("fediverse")`, as `settings-to-fediverse-btn`
in `ui/src/identity.ts` does).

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

## Status
⚪ TODO
