# TASK-040: Move the Living Tree block out of main.ts

## Context & Goal
Next step of the big-file split (`CONTEXT.md`, "Splitting main.ts"; done so far: TASK-037 preferences, TASK-038 communities, TASK-039 post-card actions; `main.ts` 15734 → 13402). Maintainer asked for the Living Tree next (2026-12-02).
Block: `ui/src/main.ts` from `// ---- Living Tree (Albero di Radica): Interactive Botanical Network Graph ----` (7506) to just before `// ---- Activity / Notifications Modal ----` (10262), about 2,750 lines. `ui/src/treeGraph.ts` (1330 lines) already holds part of the tree; check how the two split today.

## Requirements
- Same approach as TASK-037/038/039: pure move, explicit `deps` / `S.` state, init where the block's top-level code runs today, no import-time side effects, no new globals. Prefer a new module (e.g. `ui/src/livingTree.ts`) unless merging into `treeGraph.ts` is clearly cleaner; the architect decides and says why.
- If the block is too entangled for one PR (dep count well above ~40), split it in two and say where.
- Zero behaviour change: same element ids, storage keys, render timing, animations.
- `npm test`, `npm run build`, full e2e green; tests that grep `main.ts` follow the code. Browser smoke on the Tree page: open it, boughs (Thoughts, Moments, Articles, Music), zoom/pan, click a node, open a post from the tree, profile plant (Linfa) if reachable.
- No `updates.ts`/guide entry.

## Status
🟢 DONE (2026-12-02)

Closed by the tester: moved lines identical to `HEAD:ui/src/main.ts` 7507/7509-7580/7596-7662 apart from the Plan's allowed changes; `npm test` 748/750 (2 pre-existing: roomCryptoInterop, sharedProtocol), build green with a separate `treePage-*.js` chunk, e2e 53/53, Tree smoke old vs new identical. **Still open:** the ~2,600-line chat/navigation cluster (rail pages, Back, mobile viewport, Classic chat, private rooms; now under `// ---- Rail pages, Back, Classic chat, private rooms ----` in main.ts) needs its own spec.

## Reality check (2026-12-02)
Checked against `ui/src/main.ts` at `df3c393` (13402 lines, after TASK-038 part 2), TypeScript AST scan of the top-level statements. Nothing has shipped; nothing rests on removed features.

**The "about 2,750 lines" is wrong: the Living Tree section is 7506-7662 (157 lines).** The `// ---- Living Tree ...` header was never followed by another header, so everything up to `// ---- Activity / Notifications Modal ----` sits under it. What 7663-10260 really is (not tree code, out of scope here):
- 7663-7716 rail page navigation (`feedScrollY`, `.rail` capture click, the `railPages` `MutationObserver` loop);
- 7719-8199 Classic chat view + Messenger wiring (`clearActiveChat`, `reconcile*`, `paintChat`, classic react picker, `conversation`, `messengerChat`, `hideChatAuthor`, `reportChatMessage`);
- 8201-8322 Android Back / step-back (`canStepBackInRadica`, `performStepBack`, `syncBackBridge`, `popstate`, `radica_native_back`);
- 8325-8433 mobile viewport (`syncMobileViewport`, `visualViewport` listeners);
- 8436-9930 chat sidebar, participants, `selectPrivateRoom`, `selectChatPeer`, `sendActiveChatText`, classic media / voice / vnote / attach / drop / paste / search / submit;
- 9933-10260 private room / channel create, invite, join modals.
That ~2,600-line chat/navigation cluster needs its own spec (it is not in the "Splitting main.ts" order and `templateNesting.test.ts` 63/94 and `moments.test.ts` 48 grep `main.ts` for `syncMobileViewport`, `mail-open`, `radica_native_back` inside it). This task moves only the tree.

How the tree is already split: `treeGraph.ts` (DOM-free layout, SVG, inspector; Node-tested by `treeGraph.test.ts`), `treeSim.ts` (physics), `treePage.ts` (DOM controller, **lazy chunk**, `initTreePage(TreePageDeps)` / `openTreePage` / `refreshTreePageIfOpen`). What is left in main.ts is the glue that feeds `treePage.ts` its deps and lazy-loads it.

Block 7506-7662, in order:
- `treeModal` (7507, `getElementById` at import), `treeExplorePosts` (7508), `treeReleases` (7510);
- `collectTreePosts` 7512-7522, `collectTreePeers` 7524-7580;
- `pagesLoading` / `withPageLoading` 7582-7593: **not tree**, generic lazy-page loading bar also used by Articles (10897) and Music (11011): stays in main.ts;
- `treePageModP` 7595, `loadTreePage` 7596-7645 (`import("./treePage.ts")` + `initTreePage({...})`);
- 4 top-level listeners 7647-7662: `#open-tree-btn`, `#tree-close-btn`, `#feed-open-tree-btn`, `#milestones-open-tree-btn`.

Used from outside the block: `treeExplorePosts` written at 2925 and `treePageModP` read at 2926 (both in the timeline loader), `withPageLoading` at 10897 / 11011. `treeModal` is not used elsewhere (`railPages` 7483 and `shortcuts.ts` look `#tree-modal` up themselves). No other module or test references any block identifier; `shortcuts.test.ts` / `templateNesting.test.ts` only use the element ids. e2e: no tree spec.

Read from the rest of main.ts (18): lets `currentIdentity`, `timelinePosts`, `allCommunities`, `followingKeys`, `supporterKeys`, `ghostkeyKeys` (all reassigned elsewhere: must be live `S.`); functions `closeRailPages` 7495, `getAuthorDisplayName` 2572, `getWebOfTrust` 633, `openUserProfile` 6569, `showMyPost` 10430, `showProfilePage` 11194, `renderMilestones` 1968; const arrows `hiddenCommunityIds` 766, `isHiddenAuthor` 773, `networkCounts` 1966; elements `milestonesModal` 1964, `openMusicBtn` 472. Imports: `freenet`, `Post` / `RADICA_MAINTAINER` (`types.ts`), `FtReleaseItem` / `releaseTreePosts` / `FT_TREE_PREFIX` (`freetunes.ts`), `TreePeerInput` (`treeGraph.ts`, type), `linfaOf`, `guestPreferKeys`, `selectCommunity` (`communities.ts`), `growRoots`. Written: none of main.ts's lets except the tree's own `treeExplorePosts` / `treePageModP` (if they stay in main.ts).

Side effects / timing: one `getElementById` (7507) and 4 `addEventListener` (7647-7662); nothing else runs at evaluation (`loadTreePage` only runs from clicks). TDZ: every `const` dep is declared above 7506 and every function dep is a hoisted `function` declaration, so **no lazy wrappers needed**.

Module choice: **new `ui/src/livingTree.ts`**, not `treeGraph.ts` and not `treePage.ts`. `treeGraph.ts` is DOM-free and Node-tested (CONTEXT, 2026-11-14); this glue imports `freenet` and touches the DOM, and would pull the 1330-line layout into the main bundle. `treePage.ts` is the lazy chunk this glue loads, so the glue cannot live inside it. **One PR**: 21 deps, far under ~40.

## Plan
Same pattern as TASK-037/038/039 (`preferences.ts`, `communities.ts`, `postActions.ts`, `communitiesRail.ts`): pure move, no import-time side effects, `initLivingTree(deps)` where the block's top-level code ran, main.ts lets as `S.<name>` via `deps.state`, injected functions/consts copied into same-named module `let`s so moved lines stay textually identical. No new globals.

- `ui/src/livingTree.ts` (new), verbatim and in order: `treeReleases` (module `let`), `collectTreePosts`, `collectTreePeers`, `loadTreePage`; inside `initLivingTree`: copy deps, `treeModal = document.getElementById("tree-modal") as HTMLElement` (module `let`, assigned at init), then the 4 listeners. Exports: `initLivingTree`, `type LivingTreeDeps`. Nothing else is called from outside.
- Stay in main.ts: `withPageLoading` / `pagesLoading` (generic), `let treeExplorePosts` and `let treePageModP` (lines 2925-2926 keep working unchanged; the module reaches them as `S.`). Lines 2925-2926 untouched.
- `LivingTreeDeps`, **21 deps**:
  - `state` (8, live getters; setters only where written): `currentIdentity`, `timelinePosts`, `allCommunities`, `followingKeys`, `supporterKeys`, `ghostkeyKeys`, `treeExplorePosts` (get/set), `treePageModP` (get/set, typed `Promise<typeof import("./treePage.ts")> | null`).
  - functions (11): `closeRailPages`, `getAuthorDisplayName`, `getWebOfTrust`, `hiddenCommunityIds`, `isHiddenAuthor`, `networkCounts`, `openUserProfile`, `renderMilestones`, `showMyPost`, `showProfilePage`, `withPageLoading`.
  - elements (2): `milestonesModal`, `openMusicBtn`.
  - Imported directly, as main.ts does: the import list in the Reality check.
- Only textual changes allowed in moved lines: `S.` prefix on the 8 state names, `export`, `treeModal` `const` -> init assignment, listeners indented into init.
- `ui/src/main.ts`: at 7506 keep a one-line pointer (`// ---- Living Tree: see livingTree.ts ----`), then the unchanged `withPageLoading` block, `let treeExplorePosts` / `let treePageModP` (with their types; `treeReleases`'s doc comment moves with it), then `initLivingTree({...})` (same spot the 4 listeners ran). Add `// ---- Rail pages, Back, Classic chat, private rooms ----` above 7663 (comment only) so the next split finds its block. Drop imports left unused: `releaseTreePosts`, `FT_TREE_PREFIX`, `FtReleaseItem`, `TreePeerInput` (each used only in the block); keep `linfaOf`, `guestPreferKeys`, `growRoots`, `RADICA_MAINTAINER`, `selectCommunity` (used elsewhere).
- Timing: `treeModal` lookup and listeners run at the init spot, before the next statement as today; `import("./treePage.ts")` stays dynamic (Vite keeps the lazy chunk; check the build output still lists a `treePage-*.js` chunk). No cycle: `livingTree.ts` imports `communities.ts`, which does not import it.
- Wire format, contracts, signed messages, storage keys, element ids, CSS: unchanged. No `legacy.ts` work.
- Moderation, 3 layers: unchanged. Layer 2 `isHiddenAuthor` filters posts, peers, FreeTunes release owners; `hiddenCommunityIds` filters communities; both moved verbatim. Layer 1/3 are not in the block (the tree shows no new content; Report / Hide Author live in the post views it opens).
- No `updates.ts`, `#guide-modal`, `README.md`, `CHANGELOG.md` entry.
- `CONTEXT.md`: "Splitting main.ts" extended with `livingTree.ts` and the note that the old tree header covered the chat/navigation cluster (done by the architect).

## Tasks
- [x] [core] core-1: create `ui/src/livingTree.ts` and edit `ui/src/main.ts` per Plan (move 7509-7580 (`treeReleases` + doc comment, `collectTreePosts`, `collectTreePeers`) and 7596-7662 (`loadTreePage`, 4 listeners) plus the `treeModal` lookup into init; keep `withPageLoading`, `treeExplorePosts`, `treePageModP` in main.ts; `initLivingTree({...})` after them; new section comment above `feedScrollY`; drop the 4 unused imports). `npm run build` must pass. Owns both files.
- [x] [test] test-1 (after: core-1): moved-lines check: extract 7507, 7509-7580 and 7596-7662 from `git show HEAD:ui/src/main.ts`, strip leading whitespace and `export `, map `S.` -> `` in `livingTree.ts`, `diff`; only the Plan's allowed changes may show. `collectTreePosts`, `collectTreePeers`, `loadTreePage`, `treeReleases` declared in `livingTree.ts` and not in `main.ts`; `withPageLoading`, `treeExplorePosts`, `treePageModP` still in `main.ts`, lines 2925-2926 unchanged; build output still has a separate `treePage` chunk.
- [x] [test] test-2 (after: test-1): `npm test`, `npm run build`, `npm run e2e` (full suite), `graphify update .` (skip if not installed, say so).
- [x] [test] test-3 (after: test-2): browser smoke vs the pre-change build: open the Tree from the rail, from the feed button and from Milestones; close button; boughs (Thoughts, Moments, Articles, Music); zoom/pan; click a node (inspector); open a post from the tree; a Music-bough release opens Music; open a profile and a community from the inspector; Linfa / profile plant if reachable; Milestones from the tree; the page-loading bar on first open. No new console errors.
- [x] [test] test-4 (after: test-3): close this spec, set the `ISSUES.md` row to DONE; note in the close that the chat/navigation cluster (7663-10260) still needs its own spec.
