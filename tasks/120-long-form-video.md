# TASK-120: Long-form video (groundwork for a "Tube" section)

## Context & Goal
Asked by the maintainer on 2026-12-16 ("lavoriamo al punto 2"), as the first step towards a Tube section.
Today a post video (`ui/src/video.ts`) is capped by the chat attachment limit `MAX_CHAT_FILE_BYTES` (25 MB,
`ui/src/chatMedia.ts`): `BUDGET_BITS` / (250 kbps video + 64 kbps audio) gives `MAX_VIDEO_SEC` ≈ 600 s, at 360p.
That is fine for clips, not for long-form video.

A second long-form format, `radica-video-blob:<hash>[|<sec>]` (`ui/src/reels.ts`, TASK-006), is half-built:
- nothing in the app publishes it (`formatBlobVideoCaption` has no caller outside `reels.ts`);
- playback (`ui/src/main.ts` ~8537, `ui/src/reelsPlayer.ts` ~89) does a single `freenet.getMedia(hash)` and plays the
  bytes as `video/mp4`, but `media-contract` holds at most 768 KB per object (`MAX_MEDIA`), and the bytes are
  unencrypted, unlike every other Radica attachment.

Goal: a post can carry a long video (target: up to ~60 min) through the existing sealed FEC chunk path
(`radica-video:` + `sealChatMediaChunked` / manifest), streamed progressively, and the dead `radica-video-blob:` path
stops pretending to work.

## Requirements
- Post videos get their own byte cap, larger than chat attachments (chat, voice and file limits unchanged). The
  architect picks the cap and the bitrate/height ladder in `videoPlan` so ~60 min fits at a watchable minimum.
- Same `radica-video:<manifest>:<key>[:<poster>]` token: old clients that cannot fetch a bigger manifest fail cleanly,
  no format change needed if possible. The reader's size checks accept the bigger video cap for video only.
- Readers stream it: fragmented MP4 through `createFragmentedMp4Streamer`, so playback starts before the whole file is
  here. Chunk fetches stay bounded in parallelism (hundreds of shards must not all be requested at once).
- Upload shows progress and survives the larger number of PUTs (existing `uploadChatMedia` retry/parallel model).
- `radica-video-blob:`: removed or made honest. Moderation (`moderationPolicy.ts` media hash) must keep working for
  any post that still carries the token. No new unencrypted media.
- Moderation, all 3 layers: unchanged pipeline must still apply to long videos (frame scan before encoding across the
  whole duration, `reportedMediaBy` by hash, Report / Hide Author in feed and Reels).
- Docs per AGENTS.md: `updates.ts`, `#guide-modal` (video limits), `CHANGELOG.md`, `README.md`, `CONTEXT.md`.
- Out of scope: Tube page itself, channels, playlists, multi-quality / seek-by-range, metadata (title, tags).

## Status
⚪ TODO
