# TASK-039: Move the post-card actions out of main.ts

## Context & Goal
Third step of the big-file split (`CONTEXT.md`, "Splitting main.ts"; TASK-037 preferences, TASK-038 part 1 communities). Maintainer choice (2026-12-01): move the post-card actions next, so TASK-038 part 2 (the r/slug rail page) can import them instead of taking ~13 of its ~47 deps.

Actions named by the TASK-038 reality check, with their current place in `ui/src/main.ts`:
- cluster ~5131-5640: `toggleCommentLikeFromButton` (5131), `deleteCommentFromCard` (5313), `modDeleteFromCard` (5355), `deletePostFromCard` (5374), `toggleLikeFromCard` (5420), `toggleDislikeFromCard` (5461), `submitCommentFromCard` (5578);
- near 4542-4700: `showMedia` (4542), `stageRepost` (4634), `openPostLink` (4689);
- elsewhere: `openSinglePostModal` (3629), `playVideoFullscreen` (4031), `openSharePostModal` (10911).

## Requirements
- Same approach as TASK-037/038: pure move into a new module (e.g. `ui/src/postActions.ts`), explicit `deps`/`S.` state, init where needed, no import-time side effects, no new globals.
- Architect decides the exact scope: at least the 5131-5640 cluster; include the others only when they come along cheaply (few extra deps). Anything left out is named in the plan.
- Zero behaviour change: same signed actions sent to Freenet (likes, dislikes, deletes, mod deletes, comments), same optimistic UI, same moderation (report/hide paths untouched), same element ids.
- `npm test`, `npm run build`, full e2e green; tests that grep `main.ts` follow the code. Browser smoke on the feed: like, dislike, comment, like a comment, delete own comment and post, repost, open single post, share, media viewer.
- Update the TASK-038 plan's part 2 dep count once this lands.
- No `updates.ts`/guide entry.

## Status
🟢 DONE (2026-12-01)

## Reality check (2026-12-01)
Checked against `ui/src/main.ts` at `042e063` (14942 lines, after TASK-038 part 1). Nothing here has shipped; nothing rests on removed features. Line numbers below are today's; core relocates by function name.

The cluster is not one block: it is interleaved with moderation code that must stay put ("report/hide paths untouched").
- **Move**: 5122-5334 (`paintCommentLikeButton`, `toggleCommentLikeFromButton`, the comment-edit/reply/collapse state `editingComments` / `activeCommentReply` / `collapsedCommentThreads`, `editKeyOf`, `editingCommentsOf`, `collapsedKeysForPost`, `commentThreadStateOf`, `commentReplyBannerHtml`, `commentEditBtnHtml`, `commentEditorHtml`, `redrawAfterCommentEdit`, two top-level `document` listeners at 5222 (`input`) and 5270 (`click`, reply / cancel reply / thread toggle) + 5270-5311 (`click`, edit / save / cancel comment; calls signed `freenet.editComment`), `deleteCommentFromCard`); 5355-5496 (`modDeleteFromCard`, `deletePostFromCard`, `paintCardLikeButtons`, `paintCardDislikeButtons`, `toggleLikeFromCard`, `toggleDislikeFromCard`); 5542-5738 (`reactionsByHtml`, `paintReactionsBy`, `submitCommentFromCard`); 5749-5750 (`lastCommentTime`, `COMMENT_COOLDOWN_MS`: only `submitCommentFromCard` uses them).
- **Stays in main.ts** (moderation, layers 2-3): `globalRemove` 5336-5353, and 5498-5540 `hideAuthorWithToast`, `reportContentTarget`, `reportPostFromCard` (with their doc comment). None of the moved code calls them.
- `submitCommentFromCard` cannot move without the comment-thread state (`activeCommentReply`, `collapsedCommentThreads`, `editKeyOf`, `redrawAfterCommentEdit`, `commentEditBtnHtml`), so that state and its two listeners come along; moving them is cheaper than injecting them, and TASK-038 part 2 needs `comment*Html` / `collapsedKeysForPost` too.

Callers (none outside main.ts; no `window.*`, no inline `onclick`, no other module):
- `bindPostCardListeners` (main.ts ~4900-5120): every card action, `openSharePostModal` (4933), `submitCommentFromCard` (5118).
- Feed card render: `reactionsByHtml` 3453, `commentEditorHtml` 3488, `commentEditBtnHtml` 3497, `commentReplyBannerHtml` 3506, `collapsedKeysForPost` 3227, `editingCommentsOf` / `commentThreadStateOf` 3254.
- r/slug rail page (11516+, TASK-038 part 2): `commentReplyBannerHtml` 11905, `collapsedKeysForPost` 11915, `commentEditBtnHtml` 11937, `commentEditorHtml` 11939, actions at 12602-12653 (`toggleCommentLikeFromButton`, `deleteCommentFromCard`, `toggleLikeFromCard`, `toggleDislikeFromCard`, `openSharePostModal`, `deletePostFromCard`, `modDeleteFromCard`, `submitCommentFromCard`).
- Tests: no test greps any moved text (`templateNesting.test.ts` / `moments.test.ts` patterns checked). e2e works on the DOM only.

Signed / network calls in the moved code (unchanged, verbatim): `freenet.toggleCommentLike`, `toggleLike`, `toggleDislike`, `deleteComment`, `deletePost`, `modDeletePost`, `addComment(identity, author, postId, storedText, !vouchedForAll)`, `editComment`, `putMedia` (+ `keepMedia`); reads `getFeed`, `commentLikers`, `postDislikers`, `postEdit`, `getContractUri`.

The "elsewhere" functions:
- `openSharePostModal` 10910-11023 (+ its 15 element lookups 951-966, + 7 listeners on those elements): **cheap, included**. Only 2 deps (`timelinePosts`, `getAuthorDisplayName`), both already needed; the elements are used nowhere else.
- `openSinglePostModal` (3629): **left out**. Part of the single-post view (`activeSinglePost`, `singlePostModal/Body/Context`, `renderSinglePostContent`, `renderSinglePostIfOpen`, `closeSinglePostModal`, `SAFE_ID`, `HEX64`): ~8 extra deps; belongs in a later single-post module. `templateNesting.test.ts:297` keeps matching main.ts.
- `playVideoFullscreen` (4031): **left out**. Shares `activeVideoLightboxClose` with `stopActiveVideos`; belongs with the video player code.
- `showMedia` (4542): **left out**. Needs `mediaObserver` (an `IntersectionObserver` built at import time) and has 12 callers; it becomes a dep instead.
- `stageRepost` (4634): **left out**. Composer state (`stagedRepost` read by publish, `composerRepost`, `postCaption`, `fillReposts`).
- `openPostLink` (4689): **left out**. ~10 deps (FreeNames, invite links, greenhouse, `closeRailPages`, `userProfileModal`...).

TDZ trap: `isOpen` is a `const` arrow declared at main.ts 8049, below the init call site (~5122). Passing it by value throws at evaluation; it must be passed as `isOpen: (el) => isOpen(el)`. Every other dep is a hoisted `function` or a `const` declared above 5122 (`communitiesModal` 476, `stagedCommentMedia` 2967).

## Plan
Same pattern as TASK-037/038 (`ui/src/preferences.ts`, `ui/src/communities.ts`): new module, no DOM work at import, one `initPostActions(deps)` called where the block ran, main.ts state through `S = deps.state`, injected functions/consts copied into same-named module `let`s at init so moved lines stay textually identical. No new globals.

- `ui/src/postActions.ts` (new): the moved ranges above, verbatim, in their current order, plus `openSharePostModal`. Module-level (pure, no DOM): `editingComments`, `activeCommentReply`, `collapsedCommentThreads` (Maps/Set), `editKeyOf`, `editingCommentsOf`, `lastCommentTime`, `COMMENT_COOLDOWN_MS`, the `sharePost*` `let`s. Inside `initPostActions`, in this order: copy deps, the 15 `sharePost*` `getElementById` lookups (same text), the 2 comment `document` listeners (5222, 5270), the share-modal listeners (10978-11022).
- Exports: `toggleCommentLikeFromButton`, `deleteCommentFromCard`, `modDeleteFromCard`, `deletePostFromCard`, `toggleLikeFromCard`, `toggleDislikeFromCard`, `submitCommentFromCard`, `openSharePostModal`, `reactionsByHtml`, `editingCommentsOf`, `collapsedKeysForPost`, `commentThreadStateOf`, `commentReplyBannerHtml`, `commentEditBtnHtml`, `commentEditorHtml`, `initPostActions`, `type PostActionsDeps`. Not exported (module-private): `paintCommentLikeButton`, `paintCardLikeButtons`, `paintCardDislikeButtons`, `paintReactionsBy`, `redrawAfterCommentEdit`, `editKeyOf`, the three Maps.
- `PostActionsDeps`, **20 deps**:
  - `state` (5, live getters; setter only where written): `currentIdentity`, `timelinePosts` (get/set: `deletePostFromCard` reassigns it), `activeCommunity`, `allCommunities`, `vouchedForAll`.
  - functions (13): `formatTimeAgo`, `getAuthorDisplayName`, `getWebOfTrust`, `isOpen` (lazy wrapper, see TDZ), `okToPublish`, `redrawCard`, `removeStagedCommentMedia`, `renderCommunitiesPage`, `renderSinglePostIfOpen`, `renderTimeline`, `requireIdentity`, `showMedia`, `updateNotificationsBadge`.
  - consts / elements (2): `stagedCommentMedia`, `communitiesModal`.
  - Imported directly, as main.ts does: `freenet` (`./freenet`), `Post` / `Comment` / `likers` (`./types.ts`), `compressPostImageFile` (`./avatar`), `confirmDialog` / `showToast` (`./dialogs.ts`), `dataUrlBytes` / `keepMedia` (`./media.ts`), `escapeHtml` / `shortenKey` (`./html.ts`), `namesToKeys` / `withMentionKeys` (`./mentionPicker.ts`), `parseCommentReply` / `withCommentReply` (`./commentThread.ts`), `renderComment` (`./caption.ts`), `renderIcon` (`./icons`), `withBusy` (`./busy.ts`).
- Only textual changes allowed in moved lines: `S.` prefix on the 5 state names (and on `timelinePosts[idx] = ...`), `export` keywords, element `const` -> assignment inside init, listener blocks indented into init, section comments that no longer fit may drop.
- `ui/src/main.ts`: delete the moved ranges (keep `globalRemove`, `hideAuthorWithToast`, `reportContentTarget`, `reportPostFromCard` and their comments where they are); at the old 5122 spot a one-line pointer comment + `initPostActions({...})`; import the exports; drop imports that become unused (check each: `compressPostImageFile`, `dataUrlBytes`, `keepMedia`, `namesToKeys`, `withBusy`, `withCommentReply`, `parseCommentReply`, `renderComment`, `shortenKey`, `confirmDialog`, `likers`, `Comment`; most stay used).
- Timing: the 2 comment `document` listeners register at the same point as today (init sits where the block began; nothing between 5122 and 5222 registers a `document` listener; core confirms). The share-modal listeners register earlier (5122 instead of ~10978): safe, nobody else listens on those 7 elements. The share element lookups run later (5122 instead of 951): safe, nothing between uses them. No moved function runs during main.ts evaluation before init (all callers are event handlers or async renders); core confirms by grep.
- Order of landing: before TASK-038 PR 2 (that PR then imports from `postActions.ts`). `communitiesRail.ts` importing `postActions.ts` is cycle-free: `postActions.ts` gets `renderCommunitiesPage` through deps.
- Wire format, contracts, signed messages, storage / node keys, element ids, CSS classes: unchanged. No `legacy.ts` work: nothing stored changes.
- Moderation, 3 layers: unchanged. Layer 1: `okToPublish` (text) on new and edited comments, comment images still analysed in `stageCommentFile` (stays in main.ts). Layer 2: feed filtering untouched; `addComment(..., !vouchedForAll)` flag kept. Layer 3: Report / Hide Author / global remove stay in main.ts, untouched.
- No `updates.ts`, `#guide-modal`, `README.md`, `CHANGELOG.md` entry (nothing user-facing).
- `CONTEXT.md`: "Splitting main.ts" extended with `postActions.ts` and the TDZ rule for deps (done by the architect).
- TASK-038 PR 2 dep count after this lands: ~47 -> ~35 (12 fewer: the 7 cluster actions, `openSharePostModal`, `commentReplyBannerHtml`, `collapsedKeysForPost`, `commentEditBtnHtml`, `commentEditorHtml` become imports). Still deps there: `openSinglePostModal`, `stageRepost`, `openPostLink`, `playVideoFullscreen`, `showMedia`.

## Tasks
- [x] [core] core-1: create `ui/src/postActions.ts` and edit `ui/src/main.ts` per Plan (move the ranges + share modal + its 15 lookups, `initPostActions({...})` at the old 5122 spot with `isOpen` as a lazy wrapper, exports + imports, drop unused imports, moderation functions stay). `npm run build` must pass. Owns both files.
- [x] [test] test-1 (after: core-1): moved-lines check: extract the old ranges from `git show HEAD:ui/src/main.ts` (5122-5334, 5355-5496, 5542-5738, 5749-5750, 951-966, 10910-11023), strip leading whitespace and `export `, map `S.` -> `` in the new module, `diff` against `postActions.ts`; only the Plan's allowed changes may show. All 39 top-level names exist in `postActions.ts` and none is still declared in `main.ts`; `globalRemove`, `hideAuthorWithToast`, `reportContentTarget`, `reportPostFromCard` still declared in `main.ts` and unchanged.
- [x] [test] test-2 (after: test-1): `npm test`, `npm run build`, `npm run e2e` (full suite), `graphify update .` (skip if not installed, say so).
- [x] [test] test-3 (after: test-2): browser smoke on the feed (and the same buttons in the r/slug rail page): like, dislike (like/dislike exclusivity), "Liked by" line, comment with text and with an image, reply to a comment + cancel reply + collapse thread, edit own comment, like a comment, delete own comment, delete own post, moderator delete in a community, share (modal fields, copy buttons, close), repost, open single post, media viewer / video. Compare with the pre-change build; no new console errors.
- [x] [test] test-4 (after: test-3): update the TASK-038 PR 2 dep count in `tasks/038-extract-communities.md` (Reality check and Plan PR 2: ~47 -> ~35, the 12 names now imported from `postActions.ts`). Close this spec, set the `ISSUES.md` row to DONE.
> Verified 2026-12-01: moved-lines diff clean (only `const`->init assignment for the 15 share lookups, listener blocks moved into init, 7 `!` in share-modal listener callbacks, `S.` prefixes incl. `[...S.timelinePosts]`, one section-comment tweak, imports/deps/init); all 41 top-level names in `postActions.ts`, none left in main.ts; `globalRemove`, `hideAuthorWithToast`, `reportContentTarget`, `reportPostFromCard` unchanged in main.ts. `npm test` 747/749 (2 known @noble/ed25519 failures: roomCryptoInterop, sharedProtocol), `npm run build` ok, e2e 50/50. Browser smoke (offline) identical to old main.ts: like/dislike exclusivity + dislike shield, Liked by, undislike, comment, reply + cancel, collapse thread, edit comment, delete comment, share modal fields/copy/close, single post, repost, delete post. Not reachable offline on either build: comment like (no like button on own comment), media viewer (image upload stops at NSFW `delegate timeout`), r/slug threads (published thread does not render offline), mod delete. `graphify` not installed, skipped.
