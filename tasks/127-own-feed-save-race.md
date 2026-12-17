# TASK-127: A new own post lost from the stored feed by a stale feed read

## Context & Goal
Found by the architect during TASK-126 (PR #564, `tasks/126-profile-videos-tab-missing-video.md`, Reality check,
candidate (b)). Not fixed there.

- `FeedStore.saveFeed` (`ui/src/feedStore.ts`) stores the new post, queues a pending delta and calls
  `refresh(owner, true)`.
- `refresh` runs `pushPending` (which empties `pending` on success), then `net.getText("feed:<owner>")`. `takeFeed`
  overlays only the deltas still pending.
- (i) A GET of `feed:<me>` already in flight before the push is shared by the post's refresh
  (`FreenetNetwork.getText`'s `inflightGet`) and answers without the post after `pending` was emptied.
  (ii) Any later read that does not show the post yet does the same.
  In both, `takeFeed` writes a state without the new post over the local one. The post vanishes from my profile,
  My Posts, the sidebar count and State backup until the next forced read of my feed (a change notification, my next
  own save, the 10-minute live recheck).

Goal: a post I saved stays in my stored feed while the network has not shown it yet.

## Requirements
- Reality check: reproduce with a failing unit test. Recipe: with a fake net, `saveFeed` of `{p1, p2}` while `getText`
  returns (or shares) a `{p1}` answer; assert `getFeed(me).posts.p2` still exists after the refresh.
- Fix the root cause once, in `FeedStore`. Direction to weigh: the `LogStore.take` pattern (keep verified local own
  records the network does not show yet), or the existing `requeueLostDeletions` pattern for posts.
- Must not resurrect a post I deleted (here or on another device), nor fight a legitimate removal by the network
  (contract limits / eviction, if any). Say which applies.
- No change to signatures, contracts, wire format, or what other readers see.
- Unit test in `ui/tests/`. `npm test` and `npm run build` in `ui/` clean. `CHANGELOG.md` FIX entry.

## Reality check (2026-12-17)
Reproduced, root cause confirmed. Scratch test (copy kept at
`/tmp/claude-0/s/257319247116/scratchpad/scratch127.test.ts`, removed from `ui/tests/`) against the real `FeedStore`,
signed posts, fake net, `schedule` captured:
- (ii) `getText` always answers `{p1}`; `saveFeed({p1, p2}, delta {p2})`: after the refresh the stored
  `freenet_feed_<me>` has no `p2`. **Fails** on `main` (`b78db516`).
- (i) a `refresh(me, true)` starts a GET; `saveFeed` runs while it is in flight; the fake `getText` shares the
  in-flight promise (as `FreenetNetwork.getText`'s `inflightGet`), which then answers `{p1}`: `p2` lost. **Fails**.

Path: `saveFeed` (feedStore.ts:343) -> `refresh` (150) -> `pushPending` (365) empties `pending` on success -> `getText`
-> `takeFeed` (207) overlays only `pending` -> `requeueLostDeletions` (249) re-adds lost local *deletions* only -> the
network text without `p2` is written over storage (241-243).

Answers to the open questions:
- **Legitimate removal by the network**: none applies to posts. `contract/src/lib.rs` never evicts a post: `evict()`
  drops only others' comments and likes ("the owner's are never dropped"); a post leaves the state only through a
  signed tombstone (`deleted`, never pruned, and a post under a tombstoned id is skipped). `MAX_POSTS` (4000) and
  `MAX_STATE_BYTES` reject the whole update: `push` throws, the delta stays in `pending` as today, and since
  `takeFeed` overlays `pending` before the lost-record check, a rejected post is never queued twice. The app's
  `FEED_BUDGET` (16 MB) frees space with signed deletions, so it is the tombstone case.
- **Resurrection**: a post deleted here has left local `posts` and has a local tombstone; one deleted on another device
  has a tombstone in the network's `deleted`. Both are skipped. Even if a stale read misses both the post and another
  device's tombstone, the contract merge is commutative and the tombstone wins wherever it lands.
- **Same id, other content**: post bodies are immutable per id. The contract keeps the first body it got
  (`if !state.posts.contains_key(&id)`), edits live in the `post-edits` log (`FreenetClient.editPost`), and
  `overlayFeed` keeps the body already in `f` (`??=`). Only ids absent from the network read are kept, so the network
  version always wins for an id it has (e.g. a legacy body vs. my `migrateOwnFeed` re-sign).
- Not covered (same race, other records, out of scope): my like/comment saved on my own or someone else's feed can
  vanish locally until the next read the same way (`takeFeed` overlays only `pending`, and the peer path does not
  even compare with storage). Follow-up only if it shows up.

## Plan
Fix: extend the existing **lost own record** pass. `FeedStore.requeueLostDeletions` already reads my stored feed,
re-adds verified local tombstones the network read lacks, and queues them for a re-push. Give posts the same treatment
in the same pass and the same delta (the `LogStore.take` idea: keep and re-push verified local own records the network
does not show yet). Re-pushing is a no-op on a node that already has the post, and it repairs a push the network
really lost. Chosen over keep-only-locally (it would hide a lost push until the next start's `syncOwnFeed`) and over
"keep sent deltas until a read shows them" (it needs a containment check per record type, and it misses (ii) and reloads).

Files:
- `ui/src/feedStore.ts`, `requeueLostDeletions` only (not `peerPosts`, which PR #564 edits). Keep the name (CONTEXT.md
  and the tests refer to it; renaming would collide with PR #564's CONTEXT.md line). After the deletion loop: for each
  `[id, p]` of the local stored `posts` (guard a plain object, like `rawDeleted`), skip it if `feed.posts[id]`,
  `feed.deleted?.[id]` or `rawDeleted[id]`, else keep it if `verifyFeedPost(feed.owner, id, p, this.verify)` (import
  from `feedVerify.ts`) as a bare header `{ ...p, comments: {}, likes: {} }` (unverified local comments must not make
  the contract reject the whole delta). Return early only when no deletion and no post is lost; put the posts in
  `d.posts`. The rest is unchanged: `overlayFeed(feed, d)`, append to `pending`, `lastRefresh.delete`,
  `schedule(refresh(owner, true), 0)`. Update the doc comment. About 8 lines.
- Known limit (same as lost deletions and `LogStore.take` today): while the network keeps answering without the post
  after a successful push, each forced refresh re-pushes once (one UPDATE and one GET per round trip, no CPU spin).
  No new throttle.

Data / wire: no change. Same signed post (v3 or legacy, both pass `verifyFeedPost`), same delta shape, same contract.
Old stored feeds need no migration and `legacy.ts` is untouched. Other readers see nothing new.

Moderation (3 layers): no new content surface. The kept post is my own already-signed post on my own feed; authors
always see their own posts, and Layers 1-3 for other readers are unchanged.

Docs: `CONTEXT.md` term **Lost own record** (added by the architect, in "Network reads", away from PR #564's Feed
line). No `updates.ts` / `#guide-modal` / README change: pure bug fix, like TASK-125. `CHANGELOG.md` FIX entry
under `5.10.0` (owned by `[test]`).

## Tasks
- [x] [core] core-1: `ui/src/feedStore.ts` `requeueLostDeletions`: also keep and re-queue verified local own posts the
  network read lacks and has no tombstone for, as bare headers, in the same delta (see Plan). Import `verifyFeedPost`.
  Do not touch `peerPosts`. Done when the scratch test above passes and `ui/tests/feedStore.test.ts` still passes.
- [x] [test] test-1 (after: core-1): new file `ui/tests/feedStoreOwnSave.test.ts` (not `feedStore.test.ts`: PR #564
  appends there), own small helpers (identity, `signPost`), `schedule` captured into an array, never `setTimeout`
  (a fake net that always answers stale would loop). Start from the scratch test above. Cases: (ii) stale read keeps
  `p2` in storage and in `getFeed(me).posts`, one refresh scheduled, and running it pushes a delta with
  `posts.p2` bare (`comments` and `likes` empty); (i) shared in-flight GET keeps `p2`; network `{p1}` with a valid
  tombstone for `p2` drops `p2` and schedules nothing; local `p2` with a bad signature or another author is
  neither kept nor pushed; network holds `p1` under the same id with another body (legacy-signed): stored `p1` is the
  network's, nothing scheduled.
- [x] [test] test-2 (after: test-1): `npm test` and `npm run build` in `ui/` clean; `CHANGELOG.md` **FIX** entry under
  `5.10.0` (files: `ui/src/feedStore.ts`, `ui/tests/feedStoreOwnSave.test.ts`, `CONTEXT.md`); spec Status and
  `ISSUES.md` row to 🟢 DONE.

## Status
🟢 DONE (2026-12-17)
