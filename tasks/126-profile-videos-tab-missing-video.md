# TASK-126: Profile Videos tab shows 0 right after posting a video

## Reality check (2026-12-17)
The cause is none of the candidates below as written. It is the reader-side canonical check, and it also hides every
video post from every other reader.

- `isCanonicalPost` (`ui/src/feedlight.ts:26`, copied as a string into `WORKER_SRC` at :62) accepts a post's media URIs
  only as `radica-media:<hex64>`, `http(s)://…` or `data:…;base64,…`. TASK-121's `radica-video:<hash>:<key>[:<poster>]`
  was never added. Every check of someone else's feed (`sanitizeFeedState` / `sanitizeFeedDelta` with
  `checkCanonical: true`, and `lightFeed`, which filters on it) drops a video post as non-canonical.
- **Own profile.** `FeedStore.peerPosts(pubkey)` always verifies with `checkCanonical: true`, even for my own key, and
  when that drops records `ensureVerifiedStored` **writes the cleaned feed back to storage** (`feedStore.ts:144`).
  `getExploreTimeline` calls `peerPosts` for every key of `explorePeerKeys(following, prefer, …)`. `prefer` is
  `main.ts:2747` / `livingTree.ts:153`: WoT tier2 + `supporterKeys` + `ghostkeyKeys`, and none of them leaves me out. So
  when my key is on the supporters wall or has a GhostKey (the maintainer's key), every Explore reload rewrites
  `freenet_feed_<me>` without my video posts. `getFeed(me)` then lacks them. The profile shows Videos (0). Posts, Moments
  and the sidebar count all leave the video out, and they agree with each other (92 = 85 + 7). The next own `takeFeed`
  (not canonical) brings the post back from the network, and the next Explore reload removes it again. Explore reloads
  run on every sync pass, so the profile almost always shows 0.
- The feed card and Tube still show the video because `publishPost`'s `cachePeerPost` puts it in `peerCache`, which is
  in memory. `getExploreTimeline` and Tube's `knownPosts` both merge `peerCache` in.
- **Other readers** (not reported, same cause, worse). Their `getFeed(author)`, `peerPosts(author)` and worker
  `lightFeed` drop every video post. So since TASK-121, nobody but the author sees a video post in Explore, Following,
  Tube, Moments Reels, a profile or a `#post=` permalink. The Archive (`archive/src/store.js:155`, `checkCanonical: true`)
  drops them as well. The post did reach the network: the feed contract does no media check (`contract/src/lib.rs`).

Repro: scratch `FeedStore` unit tests with real ed25519-signed v3 posts. They were run, failed, then removed.
1. Own feed. Store `freenet_feed_<me>` = `{p1 (radica-media), pv}`, where pv is a v3 `moment` with `community_id: "art"`,
   `is_nsfw: true` and `media_uri: radica-video:<a64>:<b64>:<d64>`. `getFeed(me)` has pv. Run
   `await store.peerPosts(me)`. Now `getFeed(me)` has no pv. **Fails today.**
2. Reader. Store the same feed under the author, with `me()` set to another key. Neither `peerPosts(author)` nor
   `getFeed(author)` has pv. **Fails today.**

The candidates from the Context:
- (a) Profile opened before `publishPost`'s `saveFeed`: **refuted.** `publishPost` waits on nothing from the network
  before `saveFeed`'s `setItem`. `mediaRefOf` passes `radica-video:` through, signing is a local ed25519 call, and the
  verify is cached. So the post is stored milliseconds after the optimistic card. A rejected `publishPost` shows a toast
  and removes the card. Also, the profile is not alone: the sidebar count (redrawn on each sync pass by
  `updateMyPostsAndScopeCounts`) agrees with it at 92.
- (b) The refresh/`takeFeed` race: **real on its own, not this report.** Reproduced with a fake net in two ways. (i) A
  GET of `feed:<me>` that was in flight before the post's push is shared by the post's refresh, as
  `FreenetNetwork.getText`'s `inflightGet` does. It answers without the post after `pushPending` has emptied `pending`.
  (ii) Any read after the push that does not show the post yet. In both, `takeFeed` writes a state without the post.
  But this needs a stale read, it heals at the next forced read of my feed (a change notification, my next own save, or
  the 10-minute live recheck), and it does not explain other readers. It needs its own spec (recipe: `saveFeed` of
  `{p1, p2}` while `getText` returns, or shares, a `{p1}` answer; assert `getFeed(me).posts.p2`), possibly the
  `LogStore.take` pattern (keep verified local own records the network does not show yet). It is not fixed here.
- Also checked: the video post passes `verifyFeedPost` (sizes and `postMsg3` fields). `isPostHidden` never hides my own
  posts. No contract change is involved.

**Course vs Requirements.** "No change to … what other readers see": the fix makes readers see video posts. TASK-121
and TASK-122 (Tube, Reels) meant them to. There is no change to signatures, the contract or the wire format, and the
whitelist only gets wider, so everything that verified before still verifies. I am flagging this, not stopping: it is
not a product decision.

**Profile: no re-render, no merge of in-memory posts.** The profile reported the stored feed correctly. The stored feed
itself was wrong. Merging `timelinePosts` / `peerCache` would bring in the optimistic copy (`sig: ""`, temporary id)
and would hide store bugs like this one, which is exactly how Tube hid it. Re-rendering on own-feed change would not
have helped either, because the store kept going back to the wrong state. Fixing the store also fixes the sidebar
count, My Posts, the feed-size panel and State backup, which read the same `getFeed(me)`.

## Context & Goal
Reported by the maintainer on 2026-12-17, right after TASK-125 shipped: they posted a video (in `r/art`, caption
"LIGHT OF SALVATION / old video art piece by me. #video #art"). The feed card plays it (poster + **Play video**) and the
**Tube** page lists it ("1 video", "1m ago"), but their own profile (user profile modal, `openUserProfile`) shows
**Videos (0)** and "No videos published on this channel yet." Same screen: Posts (85), Reposts (7), Moments (31); the
sidebar says 92 Posts (= 85 + 7, the own feed's post count). Whether the profile was opened before or after the post
reached the stored feed is not known.

Where each view reads from (orchestrator, from reading the code; the architect must confirm or refute):
- Profile tabs (`ui/src/main.ts` ~6642-6755): `freenet.getFeed(pubkey)` (stored feed, `feedStore.ts`), then
  `videoPosts = authorPosts.filter(isVideoReelPost)`. Own posts are never hidden by `isPostHidden`.
- Tube and the feed card: `timelinePosts` + `freenet.peerCache` (`knownPosts`), which get the post at once (optimistic
  insert in the composer, then `publishPost`'s `cachePeerPost`), before or regardless of the stored feed.
- `publishPost` (`freenet.ts` ~2254) runs in the background after the optimistic insert: `getFeed` → sign →
  `saveFeed` (`feedStore.ts` 343: full `sanitizeFeedState`, then `setItem`, then a pending delta and `refresh(owner, true)`).
- `refresh` pushes pending deltas, then GETs the network feed; `takeFeed` overlays only deltas still pending. A refresh
  already in flight, or a stale GET after the push emptied `pending`, could write a network state without the new post
  over the local one.
- Checked and refuted so far: `safeStorage` keeps an in-memory copy (a failing `localStorage.setItem` does not lose the
  post); `community_id` and `media_uri` are within `verifyFeedPost` limits; `isPostHidden` returns null for own posts.

Goal: a video I post shows in my profile's Videos tab (and the post in Posts/Moments) as soon as it shows in the feed
and Tube, and stays there.

## Requirements
- Reality check: reproduce (steps or a failing test) and name the real cause, among: profile opened before
  `publishPost` saved the feed (profile never refreshes its tabs afterwards), the feed refresh race above, or another.
- Fix the root cause once. If the profile should simply also see posts known in memory (`timelinePosts` /
  `peerCache`) for the shown author, or re-render when the own feed changes, say which and why.
- No change to signatures, contracts or what other readers see, unless the reality check shows the post did not reach
  the network.
- Moderation unchanged (profile keeps `isPostHidden` for others' posts, authors see their own).
- Unit test reproducing the bug in `ui/tests/`. `CHANGELOG.md` FIX entry.

## Plan
Files touched:
1. `ui/src/feedlight.ts` ([core]). Add `radica-video:[0-9a-f]{64}:[0-9a-f]{64}(?::[0-9a-f]{64})?` to the media
   alternation of `isCanonicalPost` and to its escaped copy in `WORKER_SRC`. The two copies stay identical. The form
   is strict lowercase hex, as in `videoRef` (`videoRefs.ts`). The risk is the same class as the `radica-media:` form
   already accepted for legacy `:`-joined signatures, and video posts are v3 (`lp`), where fields cannot be re-split.
   This also fixes readers, Tube, Reels, permalinks and the Archive, which all import this check.
2. `ui/src/feedStore.ts` `peerPosts` ([core]). Check my own feed the way every other own path does:
   `const canonical = pubkey !== this.deps.me()`, used in the cache hit (`vHit.canonical === canonical`) and passed to
   `ensureVerifiedStored`. A reader-only filter then never rewrites my stored feed, for whatever media kind comes next.
   Display does not change: `lightFeed` still filters, and my own posts reach Explore through `myFeed.posts`.
3. `ui/src/main.ts`, profile Videos tab, **▶ Watch** handler at about lines 6907-6918 ([ui]). With fix 1, readers see
   other people's videos in this tab for the first time, and `playVideoFullscreen(uri)` plays them at once, skipping
   the sensitive overlay that the feed card and the watch view use. Make Watch open the watch view the way Tube's
   `openWatch` does: `openSinglePostModal(postId, pubkey, { watch: true })`. That view gives the sensitive gate (no
   autoplay for `is_nsfw`, main.ts:3510), Report, Hide Author and comments. Keep the profile behind it if the single
   post view stacks above it, as it does over Tube; otherwise hide the profile first, as the old `else` branch did. The
   `else` branch is dead code (every card passes `isVideoReelPost`) and can go.
4. `ui/src/updates.ts` ([ui]). One entry saying that videos now reach other people (they were dropped by readers since
   long videos shipped) and that my own profile's Videos tab lists them.

Data shape, signed messages and wire format: unchanged. Old records stay readable because the whitelist only widens;
no `legacy.ts` change.

Moderation, all three layers (unchanged; fix 3 sends the newly visible videos through them):
1. Local: frames are scanned at publish (TASK-125 gate). Readers get `is_nsfw`: the feed card overlay, Tube's shield,
   no autoplay in the watch view, and now the profile Watch through the watch view.
2. Policy: `isPostHidden` (hidden authors, reports, reported media through `postMediaHash` → `videoRef` hash, AI holds)
   in the feed and the profile; `filterVideoReels` in Tube and Reels. Authors see their own posts.
3. Manual: Report and Hide Author on the feed card, the Tube card and the watch view; Hide on the profile header.

Docs: `CHANGELOG.md` **FIX** ([test]) and `updates.ts` ([ui]). No `#guide-modal` or README change.
`CONTEXT.md`: new term **Canonical post** with its two invariants (added by the architect).

Skipped: the (b) race (its own spec, recipe above); dropping my key from `explorePeerKeys` (fetching my own feed there
is redundant, but harmless after fix 2); a Sensitive label on the profile video card (the watch view gates it); a
harness e2e for a second persona.

## Tasks
- [x] [core] core-1: `ui/src/feedlight.ts`: add `radica-video:[0-9a-f]{64}:[0-9a-f]{64}(?::[0-9a-f]{64})?` to the
  media regex of `isCanonicalPost` (:30) and to the same regex in `WORKER_SRC` (:62, escaped as its neighbours are).
  Update the doc comment's list of forms. Nothing else in the file.
- [x] [core] core-2: `ui/src/feedStore.ts` `peerPosts`: `const canonical = pubkey !== this.deps.me();`; the cache hit
  becomes `vHit?.raw === raw && vHit.canonical === canonical`; call `ensureVerifiedStored(pubkey, raw, canonical)`. Add
  a one-line why: my own feed is never checked canonically, or a reader-only filter rewrites my stored feed. Do not
  touch `takeFeed`, `refresh` or `saveFeed`.
- [x] [ui] ui-1: `ui/src/main.ts` profile Videos tab (`.uview-watch-btn` handler, about lines 6907-6918): Watch calls
  `void openSinglePostModal(btn.dataset.postId, pubkey, { watch: true })` instead of `playVideoFullscreen` / `showMyPost`.
  Check that the single post view opens above the profile (otherwise set `userProfileModal.style.display = "none"`
  first). Remove the dead `else` branch.
- [x] [ui] ui-2: `ui/src/updates.ts`: a new top entry dated 2026-12-17, user-facing, 1 or 2 sentences. Videos you post
  now reach other people's feeds, Tube and profiles (their app was leaving them out), and your profile's Videos tab
  lists them. Watch from a profile opens the video page with its sensitive-content gate.
- [x] [test] test-1 (after: core-1): `ui/tests/feedlight.test.ts`, in the "re-split" test or a new one: a post with
  `radica-video:<64>:<64>` and one with `radica-video:<64>:<64>:<64>` are kept. These are dropped:
  `radica-video:<63hex>:<64>`, uppercase hex, `radica-video:<64>` alone, four segments. In
  `ui/tests/feedStore.test.ts` "feedlight WORKER_SRC …", add a video post to `raw` and assert that the worker output
  (equal to `lightFeedOf(raw)`) contains it.
- [x] [test] test-2 (after: core-1): `ui/tests/feedStore.test.ts` "a reader keeps a signed v3 video post (TASK-126)":
  store the author's feed with a signed v3 `moment` (`community_id: "art"`, `is_nsfw: true`,
  `media_uri: radica-video:<a64>:<b64>:<d64>`), with `me()` set to another key. Both `peerPosts(author)` and
  `getFeed(author).posts` contain it. Show that it fails before the fix, against
  `git show HEAD:ui/src/feedlight.ts`.
- [x] [test] test-3 (after: core-2): `ui/tests/feedStore.test.ts` "peerPosts(me) never rewrites my stored feed
  (TASK-126)": store my own feed with a canonical post plus a signed v3 post whose media the whitelist still rejects
  (for example `ipfs://x`), then `await store.peerPosts(me.pubkey)`. The stored string is unchanged and
  `getFeed(me).posts` still has both. Show that it fails before the fix, against `git show HEAD:ui/src/feedStore.ts`.
- [x] [test] test-4 (after: test-1, test-2, test-3, ui-1, ui-2): run `npm test` and `npm run build` (zero errors).
  grep that the two regex copies in `feedlight.ts` list the same forms. Add a `CHANGELOG.md` **FIX** entry under the
  current release heading: video posts were dropped by every reader, and by the author's own profile when their key was
  among Explore's preferred keys, because `isCanonicalPost` did not know `radica-video:`; profile Watch now opens the
  watch view. List the files: `ui/src/{feedlight,feedStore,main,updates}.ts`, `ui/tests/{feedlight,feedStore}.test.ts`,
  `CONTEXT.md`. Close the spec (Status 🟢 DONE and the `ISSUES.md` row). No harness e2e. Optional manual check for the
  maintainer: reopen your profile and see Videos (1); from a second persona, Tube and your profile list the video.

## Status
🟢 DONE (2026-12-17)
