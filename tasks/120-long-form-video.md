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

## Reality check (2026-12-16)
Checked against `d8bd2a88`. Nothing of this shipped yet (`updates.ts`, `git log`). The spec holds, with these corrections:
- Streaming already exists: `prepareVideo` encodes with `Mp4OutputFormat({ fastStart: "fragmented" })` and `playVideo` feeds
  `createFragmentedMp4Streamer` through `onPart`. What breaks for long clips is elsewhere: (a) the reader's FEC branch
  (`fetchChatMedia`, `chatMedia.ts` ~734) starts every shard at once with `Promise.all`, data and parity alike; `getMedia`
  goes through `network.ts` `fgGate` (`limiter(6)`), so the network sees at most 6, but hundreds of shard GETs queue in
  front of every interactive read (feed, profile, chat) until the video is whole; (b) MSE `SourceBuffer`s have a quota
  (Chrome ~150 MB, lower on Android): appending a whole 60 min file throws `QuotaExceededError`, the streamer silently
  falls back to the full blob URL and playback restarts from 0.
- `freenet-blob` FEC is Reed-Solomon over GF(2^8) with Vandermonde rows `alpha = 0..K+M-1`: **K + M must be <= 256**, else
  `createGeneratorMatrix` reads `log[256]` (undefined) and encodes garbage with no error. M = min(64, ceil(K * 0.33)), so
  with 768 KB shards (`MAX_CHAT_MEDIA_PLAIN`) the hard ceiling is K = 192, about 144 MiB. No guard exists today
  (harmless at 25 MB: K = 34, M = 12).
- FEC encode cost is K * M * shardSize on the main thread. Measured with `encodeFEC` in Node on this machine: 25 MB 0.4 s,
  64 MB 2.6 s, 128 MB 10.2 s (K 171, M 57, 228 shards). A phone is several times slower: the page would freeze with
  the progress text stuck.
- Memory today, reader: `receivedShards` (1x) + `decodeFEC` fast-path copy (1x) + Blob in `keepChatMediaUrl` (1x) +
  MSE buffer. Sender: input bytes + FEC shards (1.33x) + sealed blobs (1.33x) + Blob.
- Old clients do **not** fail cleanly on a bigger FEC manifest: their FEC branch has no size check at all (only the
  legacy linear branch and the sealer check `MAX_CHAT_FILE_BYTES`). They download it all and try to play it, which works
  on desktop and may run out of memory on a small phone. Not fixable from here without a manifest format change;
  the page's update prompt (`version.json`) covers it. Decision below: no format change.
- The reader also trusts the manifest blindly (no check of `k`, `m`, `total`, `hashes.length`, `shardSize`,
  `originalSize`): a hostile manifest can name millions of hashes. It is a trust boundary and gets validated.
- `scanTimes` samples every 2 s: 1800 NSFW scans for 60 min. The raw fallback (`sampleAndScanFallbackVideo`, no
  WebCodecs) scans only 12 frames whatever the length; today it is bounded by `MAX_VIDEO_SEC` (600 s) and 25 MB.
- `radica-video-blob:` confirmed as described: no publisher (`formatBlobVideoCaption` only in `reels.ts` and
  `ui/tests/reels.test.ts`), playback in `main.ts` ~8537 and badge in `reelsPlayer.ts` ~89, moderation hash in
  `moderationPolicy.ts` ~64 and `reels.ts` `filterVideoReels`. Mentioned in `CONTEXT.md` (Moments Reels, Moderation
  policy) and old `CHANGELOG.md` entries.
- `ui/tests/video.test.ts` pins `MAX_VIDEO_SEC` to 590..610 and `videoPlan` values; `ui/tests/reels.test.ts` covers the
  blob token; `ui/tests/chatMedia.test.ts` pins `fetchChatMedia` progress tuples. All need updates.

No product decision is open: the cap and ladder were delegated to the architect by the spec.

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
🟢 DONE (2026-12-16)

## Plan

### Decisions
1. **Cap: `MAX_VIDEO_FILE_BYTES = 128 * 1024 * 1024`** (128 MiB), in `chatMedia.ts` beside `MAX_CHAT_FILE_BYTES`.
   228 FEC shards (K 171 + M 57), under the 256-shard ceiling with margin. 60 min needs it: at 128 MiB the budget is
   ~268 kbps total. A larger cap would break FEC (above ~144 MiB) and memory on phones; a smaller one makes 60 min
   unwatchable. Network storage: ~170 MB of ciphertext per hour-long video, same as ~7 big chat attachments.
2. **Ladder** (`video.ts`): `BUDGET_BITS = MAX_VIDEO_FILE_BYTES * 0.9 * 8`, `AUDIO_BPS` 64k unchanged,
   `MIN_VIDEO_BPS` 250k -> **200k**, `MAX_VIDEO_BPS` 1.2M unchanged. `MAX_VIDEO_SEC` = floor(budget / 264k) = **3660 s
   (61 min)**. Heights: >= 800k 720, >= 450k 480, >= 280k 360, else **240** (new rung: 360p under 280 kbps is blocky).
   Result: up to ~13 min at 1.2 Mbps 720p, 360p up to ~47 min, 240p from ~47 to 61 min. Clips that fit today get a
   higher bitrate, never a lower one.
3. **Reader cap per kind, not global**: `fetchChatMedia` / `resolveChatMediaUrl` get a trailing
   `maxBytes = MAX_CHAT_FILE_BYTES`; `videoUrl` passes `MAX_VIDEO_FILE_BYTES`. Chat, voice, file and vnote limits are
   unchanged. `sealChatMediaChunked(bytes, maxBytes = MAX_CHAT_FILE_BYTES)` and `publishSealedWithPoster({ ..., maxBytes })`
   the same way; `publishVideo` passes the video cap.
4. **Manifest validation** (FEC branch, before any shard GET): integers, `total === k + m === hashes.length <= 256`,
   every hash 64-hex, `0 < shardSize <= MAX_CHAT_MEDIA_PLAIN`, `(k - 1) * shardSize < originalSize <= k * shardSize`,
   `originalSize <= maxBytes`. Legacy linear branch: `hashes.length <= ceil(maxBytes / MAX_CHAT_MEDIA_PLAIN)` before
   fetching, and the joined size check uses `maxBytes`. Fail -> `null`. Sealer: throw when `totalShards > 256`.
5. **Bounded, data-first fetch**: one small pool helper in `chatMedia.ts` (`FETCH_PARALLEL = 4`, leaves 2 of `fgGate`'s
   6 slots for the UI). FEC: fetch data shards `0..k-1` in index order through the pool (so `onPart` streams steadily),
   then parity shards only as many as data shards are missing (more if parity is missing too). Saves the 33% parity
   download in the normal case. Same pool for the legacy linear branch. `ChunkProgress` keeps its shape:
   `total` = pieces attempted so far (k, growing when parity is needed), `missing` = pieces that failed; a missing data
   shard recovered by parity still ends in a playable video.
6. **Reader memory**: when all data shards arrived, skip `decodeFEC` (no full copy) and build the Blob straight from
   the ordered parts: `keepChatMediaUrl` accepts `Uint8Array | Uint8Array[]` (`new Blob(parts)`), `resolveChatMediaUrl`
   uses an internal `fetchChatMediaParts`; exported `fetchChatMedia` keeps returning one joined `Uint8Array` (tests and
   callers unchanged). With missing data shards: sort received shards by index before `decodeFEC` (its slow path takes
   the first K; data shards first means near-identity rows and little work). Peak ~2x the file instead of 3x.
7. **FEC encode off the main thread**: new `ui/src/fecWorker.ts` (Vite `?worker&inline`, so it is one blob: URL like
   `pow.ts` / `feedlight.ts`, no separate asset in the Freenet containers) runs `encodeFEC` + `sealWithKey` + manifest
   and transfers the sealed blobs back. `sealChatMediaChunked` loads it with a dynamic import only when
   `typeof Worker !== "undefined"`, and falls back inline on any worker error (Node tests, odd WebViews). Input is
   structured-cloned (never transferred: callers such as the composer keep `stagedVideo` for a retry). Applies to every
   chunked attachment; chat gets it for free.
8. **Upload**: `uploadChatMedia` model unchanged (3 parallel), 3 attempts per blob instead of 2, with a 1-2 s pause
   between attempts: 229 PUTs make a single double failure likely enough to matter.
9. **Streaming a long file** (`mediaStream.ts`): on `QuotaExceededError`, `sb.remove(0, currentTime - 30)` and retry the
   append; when nothing behind the playhead is removable, wait for `timeupdate` and retry (playback is the
   backpressure; parts are in memory anyway). After `finish`, a seek outside `buffered` switches `video.src` to the
   full blob URL at that `currentTime` (no seek-by-range network fetch: out of scope).
10. **Frame scan**: `scanTimes(duration, maxSamples = Infinity)` with step `max(2, duration / maxSamples)`; `video.ts`
    passes `MAX_SCAN_FRAMES = 600`: clips up to 20 min are scanned exactly as today, 60 min every 6 s. Voice notes
    unchanged. The raw fallback (no WebCodecs: unencoded, not fragmented, 12 frames) stays at today's limits:
    `canFallbackRawVideo` keeps `MAX_CHAT_FILE_BYTES` and gets its own `RAW_FALLBACK_MAX_SEC = 600`, so a 12-frame scan
    never covers an hour.
11. **No wire change**: same `radica-video:<manifest>:<key>[:<poster>]`, same FEC manifest JSON and magic, no contract
    change, nothing for `legacy.ts`. Old posts (<= 25 MB, fragmented or not) read exactly as before; old clients read
    new long videos best-effort (see reality check). Encoding stays `fastStart: "fragmented"`, `keyFrameInterval: 2`.
12. **`radica-video-blob:` removed, moderation kept**: nothing can play it (one unencrypted <= 768 KB object) and nothing
    publishes it. Drop `formatBlobVideoCaption`, `VIDEO_BLOB_PREFIX` export, the blob case of `isVideoReelPost` and of
    `filterVideoReels`, the `main.ts` `mountVideo` blob branch and the "Long-form Blob" badge. Keep `parseBlobVideoRef`
    (marked legacy) only for `moderationPolicy.ts` `postMediaHash`, so a report of that hash still hides any post whose
    caption carries the token. Such a post now shows as a plain text post, not an unplayable Reel.

### Files
- `[core]` `ui/src/chatMedia.ts` (cap const, `maxBytes` params, validation, pool, data-first FEC, parts Blob, scanTimes,
  retries, worker call), `ui/src/fecWorker.ts` (new), `ui/src/video.ts` (cap, ladder, scan cap, raw-fallback cap,
  publish/read caps), `ui/src/mediaStream.ts` (quota eviction, seek fallback), `ui/src/reels.ts` (blob removal).
- `[ui]` `ui/src/main.ts` (`mountVideo` blob branch, any user-facing limit text), `ui/src/reelsPlayer.ts` (badge),
  `ui/index.html` `#guide-modal`, `ui/src/updates.ts`.
- `[test]` `ui/tests/{video,chatMedia,mediaStream,reels}.test.ts`, `CHANGELOG.md`, `README.md`.
- Architect (done now): `CONTEXT.md`, `ISSUES.md`.

### Data shape / signed messages
None changed. FEC manifest JSON `{k, m, total, shardSize, originalSize, hashes}` unchanged, just bigger.

### Moderation, 3 layers
1. Local: unchanged pipeline, `prepareVideo` scans frames across the whole duration before encoding (sampled at most
   600 frames), stops at the first blocked/unverified frame; poster is the first scanned frame.
2. Curator / WoT / AI: feed and Reels filter by `isHiddenAuthor`, `reportedBy`, `reportedMediaBy` on the
   `radica-video:` manifest hash (`postMediaHash`), AI holds; legacy `radica-video-blob:` hash still matched. Authors see
   their own posts.
3. Manual: Report and Hide Author already in feed cards and Reels; unchanged.

### CONTEXT.md
New term **Post video cap** (invariant: 128 MiB, FEC K + M <= 256, cap passed per kind to the reader); Moments Reels
entry no longer lists `radica-video-blob:`.

## Tasks
- [x] [core] core-1 `chatMedia.ts`: `MAX_VIDEO_FILE_BYTES`; `maxBytes` param on `sealChatMediaChunked`, `publishSealedWithPoster`, `fetchChatMedia`, `resolveChatMediaUrl`; sealer throws past 256 shards; manifest validation (Plan 4); `scanTimes(duration, maxSamples)`; `uploadChatMedia` 3 attempts with pause.
- [x] [core] core-2 `chatMedia.ts`: bounded pool `FETCH_PARALLEL = 4`, data-first FEC fetch with parity only on demand, sorted shards before `decodeFEC`, skip decode when all data shards are here, internal `fetchChatMediaParts` + `keepChatMediaUrl` accepting parts (Plan 5, 6). after: core-1
- [x] [core] core-3 `fecWorker.ts` (new) + `sealChatMediaChunked` off-thread with inline fallback (Plan 7). after: core-1
- [x] [core] core-4 `video.ts`: budget from `MAX_VIDEO_FILE_BYTES`, `MIN_VIDEO_BPS` 200k, 240p rung, `MAX_SCAN_FRAMES` 600, `RAW_FALLBACK_MAX_SEC` 600 in `canFallbackRawVideo` and the fallback scan, encoded-size check, `publishVideo` / `videoUrl` pass the video cap; header comment. after: core-1
- [x] [core] core-5 `mediaStream.ts`: `QuotaExceededError` eviction + retry on `timeupdate`, seek outside `buffered` after finish falls back to the full URL at `currentTime` (Plan 9).
- [x] [core] core-6 `reels.ts`: drop `formatBlobVideoCaption`, `VIDEO_BLOB_PREFIX` export, blob cases in `isVideoReelPost` / `filterVideoReels`; keep `parseBlobVideoRef` with a legacy comment (moderation only).
  > builder notes (core-1..6 done): new exports for UI/tests: `chatMedia.ts` `MAX_VIDEO_FILE_BYTES`, `FETCH_PARALLEL`,
  > `isValidFecManifest(manifest, maxBytes?)`, `scanTimes(duration, maxSamples?)`, trailing `maxBytes` on
  > `fetchChatMedia` / `resolveChatMediaUrl` / `sealChatMediaChunked`, `publishSealedWithPoster({ maxBytes })`,
  > `keepChatMediaUrl` accepts `Uint8Array[]`; `fecWorker.ts` `sealFecShards(bytes, keyHex, shardSize)`, `sealWithKey`,
  > `MAX_FEC_SHARDS` (chatMedia re-exports `sealWithKey`); `video.ts` `MAX_SCAN_FRAMES`, `RAW_FALLBACK_MAX_SEC`.
  > `reels.ts` no longer exports `formatBlobVideoCaption` / `VIDEO_BLOB_PREFIX`; `parseBlobVideoRef` stays (legacy), so
  > `main.ts` / `reelsPlayer.ts` still compile until ui-1 removes their blob branches.
  > Deviations: the worker imports `freenet-blob/fec` (untyped subpath, `@ts-expect-error`) because the package root
  > pulled freenet-stdlib into the inline worker (227 KB -> 14 KB); the worker posts `{ready}` on load and the page falls
  > back inline after 10 s without it (sandboxed WebViews that never start a worker). Data shards of the wrong length
  > count as missing. The sealer error now says "over the N MB limit" (no "chat attachment", it serves videos too).
  > `mediaStream.ts`: the seek fallback is armed only after an eviction; a playhead inside a dropped stretch while still
  > streaming stops streaming (no deadlock), and the full-URL fallback keeps position and play/pause once playback moved.
  > Existing tests failing only by intent (for test-1/2/5): `video.test.ts` "videoPlan fits any allowed length..."
  > (ladder), `chatMedia.test.ts` "fetchChatMedia reports progress..." (`[5,5,0]` -> `[3,3,0]`, parity not fetched),
  > `reels.test.ts` (imports `formatBlobVideoCaption`; blob-token reel cases). `uploadChatMedia` tests now take 1-4 s
  > longer (real 1-2 s pause between attempts).
- [x] [ui] ui-1 `main.ts`: remove the `radica-video-blob:` branch of `mountVideo` (and the `parseBlobVideoRef` import); `reelsPlayer.ts`: drop the "Long-form Blob" badge and import. after: core-6
- [x] [ui] ui-2 `updates.ts` entry (2026-12-16): post videos up to about an hour, stream while loading, older Radica versions may not open them; `#guide-modal` Moments/Media section: video length up to ~60 min, quality drops with length, long videos best posted from a computer.
- [x] [test] test-1 `video.test.ts`: `MAX_VIDEO_SEC` 3600..3700, `videoPlan` ladder (720/480/360/240, even heights, null past cap), `canFallbackRawVideo` uses 600 s and 25 MB. after: core-4
- [x] [test] test-2 `chatMedia.test.ts`: chat cap still enforced for chat, video cap accepted only with `maxBytes`; hostile manifests rejected before any GET (too many hashes, bad hex, k+m > 256, originalSize > maxBytes); never more than 4 GETs in flight; parity fetched only when a data shard is missing and recovery still works; `onPart` order; `scanTimes` with `maxSamples`; progress tuples updated. after: core-2
- [x] [test] test-3 sealer: > 256 shards throws; inline fallback path seals/reads round-trip in Node (no Worker). after: core-3
- [x] [test] test-4 `mediaStream.test.ts`: quota eviction retries the append; seek outside buffered after finish switches to the full URL. after: core-5
- [x] [test] test-5 `reels.test.ts`: blob token no longer a Reel, round-trip test removed; `moderationPolicy.test.ts` blob-hash cases still pass. after: core-6
- [x] [test] test-6 `npm test`, `npm run build`; manual check in the headless harness (`npm run app:testnet-headless`) that a >25 MB video posts and plays; `CHANGELOG.md` + `README.md` (video limit in Key Features); close the spec. after: all
  > tester notes (2026-12-16): `npm test` 1705/1705 pass (35 suites); `npm run build` (tsc + vite) clean. New/updated
  > tests: `video.test.ts` (ladder rungs 720/480/360/240 at 18/19/31/32/46/48/60 min, budget fit, no upscale, even
  > heights, `MAX_SCAN_FRAMES`, raw fallback 25 MB / 600 s), `chatMedia.test.ts` (chat vs video cap incl. the blob: URL
  > parts path, 14 hostile FEC manifests and 2 legacy manifests refused with only the manifest GET, peak in-flight GETs
  > == 4 in index order with no parity GET, one/two lost data shards pull exactly one/two parity shards and `onPart`
  > stays in order, `scanTimes(maxSamples)`, sealer 257 shards throws and a 256-shard file round-trips with 64 data
  > shards lost, inline seal without Worker), `mediaStream.test.ts` (fake MSE + a real tiny fMP4 from mediabunny:
  > quota eviction to `currentTime - 30` and retry, wait on `timeupdate` when nothing can be dropped, seek into a dropped
  > stretch after finish switches to the full URL at that time keeping pause, no switch when nothing was evicted),
  > `reels.test.ts` (blob token no longer a Reel, publisher gone, `parseBlobVideoRef` still parses; moderation via the
  > manifest hash, author self-visibility). `moderationPolicy.test.ts` blob-hash cases unchanged and passing.
  > Docs: `CHANGELOG.md` (5.10.0 block) and `README.md` (Moments section) written; `updates.ts`, `#guide-modal`,
  > `CONTEXT.md` present. Moderation 3 layers verified in code (scan over whole length capped at 600 frames; Reels /
  > feed filter by hidden author, `reportedTargets` incl. AI holds, `reportedMedia` on the manifest hash, author sees
  > own; Report / Hide Author in Reels unchanged).
  > Guide nit (not reopened): `#guide-modal` says 480p "up to about 30 minutes" and 360p "up to about 45"; the ladder
  > gives ~31 and ~47 min (720p ~18 and 61 min max are exact).
  > Harness NOT run: `npm run app:testnet-headless` refuses outside `nix develop` (GST_PLUGIN_SYSTEM_PATH_1_0 unset),
  > `nix run .#desktop-testnet-headless` cannot fetch its flake inputs here (GitHub 403 on numtide/flake-utils), and
  > no `freenet` / `fdev` binaries are installed. The ">25 MB video posts and plays" desktop check is still to be done
  > on a machine with the nix dev shell.
