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
⚪ TODO
