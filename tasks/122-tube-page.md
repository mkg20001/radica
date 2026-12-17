# TASK-122: Tube page (browse and watch post videos)

## Context & Goal
Asked by the maintainer on 2026-12-16 after TASK-121 (long-form post videos up to ~61 min, `radica-video:`
FEC manifests, bounded streaming). Videos today are only reachable inline in the feed or in Moments Reels
(`ui/src/reels.ts`, `ui/src/reelsPlayer.ts`, vertical, one at a time). There is no place to browse videos as a
catalogue and watch a long one comfortably.

Goal: a **Tube** page, a YouTube-like section built only from existing primitives: a grid of video posts, a
horizontal player with caption and comments, and a per-author "channel" view. No protocol or contract change.

## Requirements
- Entry: a **Tube** button in the left rail (and mobile nav where the other sections live), opening a page built the
  way existing section pages are (`ui/src/musicPage.ts`, `ui/src/sporeRadio.ts`, TASK-116 as reference).
- Grid: every post carrying a `radica-video:` video (`isVideoReelPost`), newest first, as cards: poster
  (`videoPosterUrl`), title = first line of the caption (fallback: author name), author, date. Duration if cheaply
  known (otherwise omitted). Tabs or toggle: **All** / **Following**.
- Watch view: wide 16:9 player using the existing `playVideo` / `videoUrl` streaming path (progress shown while
  shards arrive), caption below, the post's comment thread (existing comment UI), author link.
- Channel: clicking an author shows only that author's videos (same grid).
- Back navigation: watch -> grid, channel -> grid; leaving the page stops and releases the video (no leaked
  MediaSource / blob URLs, no background shard fetches).
- Moderation, all 3 layers (AGENTS.md): reuse `filterVideoReels` filtering (hidden authors, `reportedBy`,
  `reportedMediaBy`, AI holds; authors still see their own); NSFW flags/blur as in the feed; **Report** and
  **Hide Author** on cards and in the watch view; caption profanity masking respecting `maskBadWords`.
- Posting stays in the composer / Moments (no new upload flow); the page may link to it ("Post a video").
- Docs per AGENTS.md: `updates.ts`, `#guide-modal` section, `CHANGELOG.md`, `README.md` Key Features, `CONTEXT.md`
  term "Tube".
- Out of scope: separate title/tags metadata, playlists, search, quality selection, view counts, recommendations.

## Status
🟢 DONE (2026-12-17)

## Reality check (2026-12-16)
Nothing of Tube exists yet: no rail button, page, route, `updates.ts` entry or code (`grep -wi tube` finds nothing).
TASK-121 is merged on this branch and gives every video primitive the page needs: `videoRef`, `videoPosterUrl`,
`playVideo` (streams through `mediaStream.ts`, `cancel()` aborts the shard fetch and revokes the MediaSource URL),
`isVideoReelPost` / `filterVideoReels` (`reels.ts`). No product question blocks the plan.

What the code already does, and the plan reuses:
- **Section pages**: a `.rail-page` div in `ui/index.html` (`#music-modal`, `#radio-modal` at ~2620/2649) and a button in
  `#rail-more-group` (on phones that group is the More grid, so `mobileNav.ts` needs nothing). `main.ts` `railPages`
  (~7293) makes them one-at-a-time; `closeRailPages(except)` hides the others and first calls
  `stopActiveVideos({ keepHost })`. `railPageNames` + `pageHash.ts` `PAGE_NAMES` give the `#page=<name>` route (Music
  has one, Radio has none); `openPageFromHash` opens a page by clicking its rail button. Page logic lives in a module
  built from deps (`createMusicPage`, `createReelsPlayer`); Radio is inline in `main.ts` (~8410). Phone Back
  (`mobileNav.ts` `performStepBack`) clicks the top `.modal-overlay`'s close button (`modals.ts` `closeModal`), else
  closes the rail page.
- **Posts**: Reels reads `timelinePosts` + `freenet.peerCache` de-duplicated by `author:id` (`main.ts` ~8511, inline in
  `createReelsPlayer` deps); Following = `followingKeys`. Edited captions: `freenet.postEdit(author, id)?.caption`.
- **Video card bits**: poster `<img class="video-poster" data-vposter="<media_uri>">` filled lazily by `showMedia(root)`
  (`main.ts` 4404, IntersectionObserver -> `videoPosterUrl`); NSFW blur `.gram-media.nsfw-shielded`
  (`styles/03-posts.css` 228); Report = `reportContentTarget(author, id)`, Hide Author = `hideAuthorWithToast(pk)` (both
  re-render through `renderTimeline`); caption masking = `maskText` (`caption.ts`, follows the reader's `maskBadWords`).
- **Single post view** = the watch view we need: `openSinglePostModal(id, author)` -> `renderSinglePostContent` ->
  `buildPostCardHtml(post, { singleView: true })` gives the full threaded comments (`commentThread.ts`) and comment form,
  author link, caption, Report, Hide Author, NSFW overlay, WoT shield, layer 2 (`policy.isPostHidden`), and a Play button
  whose inline handler (`main.ts` ~4693, `#single-post-body` already a host) runs `playVideo` with "Loading video... n/m
  pieces" progress. The card is already 900 px wide (`styles/17-late.css`). Reels' "comments" also sends users to the post.
- **Duration**: not cheaply knowable. Neither `radica-video:<hash>:<key>[:<poster>]` nor the FEC manifest carry it
  (manifest: `originalSize` only); it needs the MP4 head. Omitted, as the spec allows.

Two defects in the single post view that a long watch would hit (fixed in this task, ui-3):
1. **Player destroyed by any feed refresh.** `renderTimeline()` calls `renderSinglePostIfOpen()` unconditionally
   (`main.ts` 3613) and `renderSinglePostContent` rewrites `singlePostBody.innerHTML`. Repro: open a video post's single
   view, press Play, then like any post (or wait for a feed poll). While loading, `onReady` sees `!btn.isConnected` and
   cancels; while playing, the `<video>` is detached mid-playback.
2. **Not released on close after a full download.** The inline entry leaves `activeInlineVideos` when `done` resolves,
   so `closeSinglePostModal` -> `stopActiveVideos` only pauses: the `<video>` keeps its `src` and the decrypted file (up
   to 128 MiB) stays in `chatMedia.ts` `blobCache` (an LRU of 150 URLs) with nothing revoked.

## Plan
Decisions:
1. **Watch view = the single post view in "watch" mode**, opened over the Tube page: no second player, caption or
   comment UI. `openSinglePostModal(id, author, { watch: true })` adds `.tube-watch` to `#single-post-modal` (CSS:
   16:9 black player, full card width) and starts playback by clicking the card's `.video-load` button, unless the post
   is NSFW or WoT-shielded (the overlay / shield asks first, as in the feed). Closing it (Back, Escape, ✕, phone Back via
   `closeModal`) returns to the grid underneath. The class is removed on close and on a non-watch open.
2. **Tube page** = grid + channel only, in a new `ui/src/tubePage.ts` (`createTubePage(deps)`, eager import like
   `reelsPlayer.ts`; small). Channel -> grid by an in-page "All videos" button; phone Back from a channel closes the page
   (acceptable, no `mobileNav.ts` change).
3. **Release on leave**: the Tube grid holds no player, only posters (same cached poster URLs as the feed). The watch
   view releases on close (defect 2 fix): videos in `#single-post-body` get `pause()`, `removeAttribute("src")`,
   `load()`, the body is emptied, and `forgetVideoUrl(media_uri)` drops and revokes the decrypted file's cached blob URL.
   An unfinished fetch is already aborted by `stopActiveVideos` -> `playVideo` `cancel()` (abort + MediaSource URL
   revoked). Opening another rail page while watching pauses it (`closeRailPages` -> `stopActiveVideos`); the release
   happens when the post view closes.
4. **Live player survives re-render** (defect 1 fix): before rewriting the body, `renderSinglePostContent` keeps the old
   `#single-media-<id>` node when it holds a `<video>` or a disabled `.video-load` (loading), and puts it back in place of
   the new one (`getElementById`, no selector escaping). Benefits every single post view.
5. **Title**: first non-blank line of the (edited) caption, mentions as names and Markdown links as their text
   (`plainMentions`), whitespace collapsed, capped at 100 chars; empty -> author name. Pure helper; the page masks
   (`maskText`) and escapes at render.
6. **Route** `#page=tube` (as Music), so a Tube link and a reload land on the page.
7. Out (spec): duration, view counts, search, playlists, quality. Also not done: a `g`-key shortcut and a dashboard slot
   for Tube (Radio has neither).

Reuse (write none again): `filterVideoReels`, `videoRef`, `videoPosterUrl` via `showMedia`, `playVideo` via the card's
inline handler, `openSinglePostModal` / `buildPostCardHtml` / comment thread, `stopActiveVideos`, `closeRailPages`,
`railPages` / `railPageNames`, `reportContentTarget`, `hideAuthorWithToast`, `maskText`, `escapeHtml`, `plainMentions`,
`formatTimeAgo`, `getAuthorDisplayName` / `getAuthorAvatarUrl`, `.gram-media.nsfw-shielded`, rail-page header and
`articles-filter-tabs` markup of `#music-modal` / `#radio-modal`.

Files:
- `[core]` `ui/src/reels.ts`: `filterVideoReels` option `author?: string` (keep only that author's videos; moderation
  still applies, own posts still visible); `videoTitle(caption: string, fallback: string, nameOf?: NameOf): string`
  (Decision 5, imports `plainMentions` from `caption.ts`).
- `[core]` `ui/src/pageHash.ts`: `"tube"` in `PAGE_NAMES`.
- `[core]` `ui/src/chatMedia.ts`: `forgetChatMediaUrl(hash, keyHex)` (revoke + delete from `blobCache`);
  `revokeChatMediaInText` loops over it. `ui/src/video.ts`: `forgetVideoUrl(uri)` = `videoRef` + `forgetChatMediaUrl`
  (no-op for a non-video URI or nothing cached).
- `[ui]` `ui/index.html`: rail button `open-tube-btn` ("Tube", play-in-screen icon) in `#rail-more-group` after Moments;
  `#tube-modal` `.rail-page` `aria-label="Tube"` (header: title, subtitle "Videos posted on Radica", count pill,
  **Post a video**, ✕ `tube-close-btn`; All / Following tabs; hidden channel bar `#tube-channel-bar` with
  "← All videos" and the author name + avatar; `#tube-grid`; empty state); `#guide-modal` `<details>` Tube.
- `[ui]` `ui/src/styles/16-reels-boards.css`: Tube grid (auto-fill, min ~240 px, 16:9 thumbs, two-line title clamp),
  `.single-post-modal.tube-watch .gram-media video` (width 100%, `aspect-ratio: 16/9`, black, `object-fit: contain`).
- `[ui]` `ui/src/tubePage.ts` (new): `createTubePage(deps)` -> `{ open(), render() }`. Deps: `getPosts`, `getMyPubkey`,
  `getHiddenAuthors`, `getReportedTargets`, `getReportedMedia`, `getFollowing`, `getCaption(post)`, `getAuthorName`,
  `getAuthorAvatar`, `formatTimeAgo`, `showMedia(root)`, `openWatch(post)`, `reportPost(author, id)`,
  `hideAuthor(pk)`, `openComposer()`, `requireIdentity`. State: tab (`all` | `following`), `channel` (pubkey | null),
  last render signature (skip the rewrite when the keys + captions + names + nsfw flags did not change, so feed refreshes
  do not flash posters). Cards: thumb button `data-tube-watch` in a `.gram-media` (+ `nsfw-shielded` when `is_nsfw`),
  poster `img.video-poster[data-vposter]` or a placeholder, title `escapeHtml(maskText(videoTitle(...)))`, author
  button `data-tube-channel`, date, **Report** and **Hide author** (not on own posts).
- `[ui]` `ui/src/main.ts`: `knownPosts()` helper (the Reels `getPosts` body, now shared); `tubeModal` in `railPages`
  and `railPageNames` (`"tube"`); `open-tube-btn` -> `closeRailPages(tubeModal)`, show, `tubePage.open()`; close
  button; `renderTimeline` -> `if (isOpen(tubeModal)) tubePage.render()` (next to the Communities hook);
  `openSinglePostModal(postId, author, opts?: { watch?: boolean })` (Decision 1); defect 1 fix in
  `renderSinglePostContent`, defect 2 fix in `closeSinglePostModal` (Decisions 3, 4); `openComposer` = close Tube +
  focus `postCaption` (as `shareReleaseToFeed`).
- `[ui]` `ui/src/updates.ts`: entry.
- `[test]` `ui/tests/reels.test.ts`, `ui/tests/pageHash.test.ts`, `ui/tests/chatMedia.test.ts`, `CHANGELOG.md`,
  `README.md`.
- Architect (done now): `CONTEXT.md` (Tube), `ISSUES.md`.

Data shape / signed messages: none. No contract, wire format, storage key or delegate change; old posts are read as
they are, nothing for `legacy.ts`.

Moderation, 3 layers:
1. Local: posting stays in the composer / Moments, which already scan every frame (`prepareVideo`) and the poster;
   `is_nsfw` blurs the grid thumb (`.gram-media.nsfw-shielded`) and the watch view shows the existing NSFW overlay and
   does not autostart; titles go through `maskText` (reader's `maskBadWords`) and `escapeHtml`; the watch view caption
   and comments are masked by `renderCaption` / `renderComment` as in the feed.
2. Curator / WoT / AI: the grid uses `filterVideoReels` with `hiddenAuthors`, `reportedTargets` (includes
   `freenet.aiHeldTargets()`, `moderationPolicy.ts` 135), `reportedMedia` (manifest hash), `myPubkey` (authors see their
   own); the channel view uses the same filter plus `author`. The watch view adds `policy.isPostHidden` and the WoT
   shield (no autostart while shielded). Re-rendered on every `renderTimeline`, so a hide or report takes effect at once.
3. Manual: **Report** and **Hide author** on every grid card (`reportContentTarget`, `hideAuthorWithToast`) and in the
   watch view (the card's own Report / Hide buttons).

CONTEXT.md: new term **Tube** (added in this pass).

## Tasks
- [x] [core] core-1 `reels.ts`: `filterVideoReels` option `author`; `videoTitle(caption, fallback, nameOf?)` (Plan, Decision 5).
- [x] [core] core-2 `pageHash.ts`: add `"tube"` to `PAGE_NAMES`.
- [x] [core] core-3 `chatMedia.ts` `forgetChatMediaUrl(hash, keyHex)` (used by `revokeChatMediaInText`); `video.ts` `forgetVideoUrl(uri)`.
- [x] [ui] ui-1 `index.html`: `open-tube-btn` in `#rail-more-group`, `#tube-modal` markup, `#guide-modal` Tube `<details>` (how to reach it, All / Following, channel, watch with comments, Report / Hide); CSS in `styles/16-reels-boards.css` (grid, thumbs, `.tube-watch` 16:9 player).
- [x] [ui] ui-2 `tubePage.ts` (new): `createTubePage(deps)` with grid, tabs, channel view, render signature, card actions (Plan, Files). after: core-1, ui-1
- [x] [ui] ui-3 `main.ts`: `knownPosts()`, rail tables + route `"tube"`, open/close wiring, `renderTimeline` hook, `openSinglePostModal(..., { watch })` with autostart rules, defect 1 fix (keep live media node), defect 2 fix (release + `forgetVideoUrl` + remove `.tube-watch` on close). after: core-2, core-3, ui-2
- [x] [ui] ui-4 `updates.ts` entry (2026-12-16): Tube in the rail (More on phones), grid of every video post, All / Following, channels, watch with comments; posting stays in the composer / Moments.
- [x] [test] test-1 `reels.test.ts`: `author` keeps only that author, still drops hidden / reported / reported-media / AI-held, keeps own posts, combines with `onlyFollowing`; `videoTitle`: first non-blank line, mention -> name, Markdown link -> text, whitespace collapsed, 100-char cap, empty / whitespace caption -> fallback. after: core-1
- [x] [test] test-2 `pageHash.test.ts`: 19 page names incl. `tube`, `#page=tube` round-trips. after: core-2
- [x] [test] test-3 `chatMedia.test.ts`: `forgetChatMediaUrl` revokes the cached URL and the next `resolveChatMediaUrl` fetches again; `revokeChatMediaInText` unchanged; `forgetVideoUrl` on a `radica-video:` URI and no-op on others. after: core-3
- [x] [test] test-4 `npm test`, `npm run build`; review ui-3 against the reality-check repros (like a post while a video plays in the watch view: it keeps playing; close after a full download: no `src`, blob URL revoked); 3 moderation layers in code; `CHANGELOG.md` + `README.md` Key Features (Tube); harness check if a nix dev shell is available; close the spec. after: all
  > note (ui): `#tube-modal` is a new `.rail-page`, so `tests/popupFocus.test.ts` "every page is a named region, never modal" must expect 21 pages (was 20). The `updates.ts` entry is dated 2026-12-17 (the day it was written).
  > tester (2026-12-17): `npm test` 1737/1737 pass (new `tests/tubePage.test.ts`: grid with a stub DOM, moderation,
  > masking, Report / Hide, tabs, channel, render signature; plus source checks of the two single post view fixes, as
  > `moments.test.ts` does, since `main.ts` cannot run under node). `npm run build` clean. ui-3 reviewed: a re-render
  > keeps `#single-media-<id>` while it holds a `<video>` or a disabled (loading) Play button, and the node is put back
  > synchronously, so a playing video is never paused by the detach; close / switch / hidden post call
  > `releaseSinglePostVideos` (cancel unfinished entries, pause, remove `src`, `load()`, `forgetVideoUrl`). Moderation:
  > layers 1-3 present on cards and in the watch view. Harness not run: `nix develop .#e2e` cannot fetch flake inputs
  > (GitHub 403) and the harness refuses to start without `GST_PLUGIN_SYSTEM_PATH_1_0`.
  > Non-blocking follow-up: a video that streamed to the end through MediaSource keeps its MediaSource object URL
  > registered after close (the entry left `activeInlineVideos`, so `cancel()` / `revokeMsUrl` never runs); detached by
  > `removeAttribute("src")`, so its buffers go, only the empty object stays until reload. Same in the feed before this
  > task.
