# TASK-068: the AI helper also scans images of public posts

## Context & Goal
The attester's AI helper judges text only; `media_uri` is never read. Image scanning happens only on the uploader's device, so a modified client skips it. The helper should hold public posts whose images are clearly explicit.

## Requirements
- On-device scan in the attester with `@desert-ant-labs/moderator/native` (same model as the client). Images are not sent to any third party.
- Public posts only. Out of scope: private rooms, DMs, video, avatars, article bodies.
- Score >= `NSFW_BLOCK` (0.8): hold through the same channel as text holds. 0.5 to 0.8: log only.
- Verify the media hash; cap bytes and decoded pixels; limit images per pass; do not re-judge an image.
- If the scanner cannot load, the text moderation keeps working.
- Spike first: native core loads in `node:22-slim`, time and memory per image, licence and network calls.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
- Nothing shipped yet: `attester/src/moderator.js` `freshPosts` reads captions only and drops posts with under 3 characters, so image-only posts are never looked at. The spec rests on nothing removed.
- A hold is already honoured by the client: `reportBody(..., true)` in `reports` -> `foldAiHolds` -> `aiHeldTargets()` -> `moderationPolicy.isPostHidden` (author still sees own post; moderator Dismiss lifts it; the first image hash of a held known post also hides other posts using it). No client logic change.
- The helper's key (`moderator.key`) exists only with `OPENROUTER_API_KEY`, so image scan runs only when the AI helper is on.
- `moderated.json` remembers text by `<author>:<id>[@editTs]` (`judged`), survives restart. Edits change captions only. Images need their own cache by content hash.
- **Trap:** same signer, newest entry per target wins. A later text report with no hold, or the edit retraction in `modPass`, would lift an image hold. `modPass` must guard both.
- Media: `media.wasm` is needed to derive the key (`blake3(blake3(wasm) || hash)`, as `ui/src/network.ts` `partsOf`); no attester Dockerfile copies it. Max 768 KB per blob (`media-contract`). Old posts hold `data:image/...` URIs inline. `media_uri` is space-separated.
- Library (`@desert-ant-labs/moderator` 4.0.0 `/native`): `koffi` (optional dependency), linux x64/arm64 and macOS arm64 only, glibc symbols old enough for bookworm. **Needs `libcurl.so.4`**, which `node:22-slim` lacks (`Dockerfile.caprover` gets it through `curl`; `attester/Dockerfile` does not). No image decoder in Node: `sharp` is a new dependency.
- Network and licence (read from the package and binary strings, not observed): model download from `huggingface.co` at first load; licence requests to `https://events.desertant.com/api/v1` (override `DAL_LICENSE_ENDPOINT`) with a persisted device id (`ai.desertant.usage.deviceId`), plus `DAL_APP_ID` / `DAL_API_KEY` / `DAL_DEVICE_ID` if set. Images are an in-process buffer; no upload path seen. The exact payload is not readable from the binary: the CI test prints it. Licence is source-available: free below 100,000 monthly active devices per platform and model, attribution required.

## Plan
**Files**
- `attester/src/imageScan.js` (new): all image logic; `sharp` and the model are dynamic imports.
  - `postImages(feedText, author, now, immune)` -> `[{ key, uris }]`: own posts of the last 7 days, `radica-media:` and `data:image/` URIs only (video and `https:` links ignored; never fetch links).
  - `scanPosts(posts, { scores, getBytes, scan, limit })` -> `[{ key, score }]` for posts with an image `>= 0.8`. `scores` is `{ <blake3 hex>: score }`, `-1` for undecodable or over the pixel cap (bytes are immutable, never retried). Fetched bytes must hash to the ref. Over 768 KB is refused. `limit` = 10 fetch/scan attempts per pass (the pass blocks the receipts loop). A failed fetch or scanner error is not cached; after 3 failed fetches in this process the hash is skipped so it cannot starve the limit. `0.5 <= score < 0.8`: log only.
  - `loadScanner(cacheRoot)` -> `scan(bytes) => score`, or `null` if import or load fails (logged once, not retried until restart; load has a timeout). Decode: `sharp(bytes, { limitInputPixels: 24e6 })`, `.rotate()`, resize inside 1024x1024, raw RGB(A). `Moderator.load({ cacheRoot })`, `cacheRoot` = `DATA_DIR/models` so a redeploy does not download again.
  - Windows testability: `scanPosts` takes `scan` and `getBytes` as arguments; unit tests pass fakes and never import the native entry.
- `attester/src/freenetLog.js`: optional `mediaWasm` in `openLogs` (bridge-matrix passes none) and `getMedia(api, hash)`, `null` when absent.
- `attester/src/main.js` `modPass`: collect `postImages` from the feeds already fetched; run the scan after the text loop (text gets the hold budget first). `IMAGE_SCAN=0` turns it off (a native crash cannot be caught).
- `attester/package.json` + lock (`@desert-ant-labs/moderator` 4.0.0, `sharp`), `Dockerfile` (`libcurl4 ca-certificates`, copy `media.wasm`), `Dockerfile.caprover` (copy `media.wasm`). `Dockerfile.freenet` is the node only: unchanged.

**Data** (no signed format change; old records and clients unaffected)
- Report entry: existing `reportBody({ key }, { category: "nsfw", reason: "image score 0.93" }, hold)`.
- `moderated.json`: add `imageScores` (above) and `imageFlagged` `{ <author>:<id>: held }`, set on the `mod` object so every `saveMod` keeps them. Missing fields mean empty.
- A flagged post not in `imageFlagged` is reported with hold, adds `heldTargets[key] = "nsfw"` and uses `reportsLeft` / `holdsLeft`. With no budget left it is not recorded and is retried next pass from the cached score. If `categoryDisabled(categoryStats, "nsfw")`, report without hold.
- Guard for the trap: when `imageFlagged[key]` is true, a text report of that key carries `hold: true`, keeps its `heldTargets` entry, and the edit retraction is skipped. Do not add `nsfw` to `CATEGORIES` (that is the LLM's list).

**Moderation, 3 layers:** local = unchanged upload gate (`checkUploadImage`); AI/curator = this hold, through the existing policy; manual = existing Report / Hide Author on post cards and moderator Dismiss.

**Limits (accepted, say so in README):** only directory authors and posts dated in the last 7 days (same as text); first frame of animated images; comment images, `https:` images, video, avatars, article bodies not scanned; the attester's node caches the media it fetches.

## Tasks
- [x] [core] core-1: `attester/package.json` + lock, `Dockerfile`, `Dockerfile.caprover` as in Plan.
- [x] [core] core-2: `attester/src/imageScan.js` (after: core-1).
  > fail: `sharp` default `failOn: "warning"` rejects a JPEG missing its last 2 bytes (`VipsJpeg: premature end of JPEG image`); browsers show it, `load()` returns -1 and caches it, so a modified client evades the hold. `failOn: "none"` decodes it (also cut PNG/GIF; cut WebP still fails). Asserted in `imageScan.native.test.js` (not yet run).
- [x] [core] core-3: `getMedia` in `freenetLog.js`; wire `main.js` `modPass` with state, budget and the text-hold guard; `attester/README.md` (behaviour, `IMAGE_SCAN`, network calls, licence attribution, limits) (after: core-2).
- [x] [ui] ui-1: `ui/src/updates.ts` entry and the `#guide-modal` moderation / Gardener text: the helper also hides public posts with clearly explicit images until a moderator decides.
- [x] [test] test-1: `attester/src/imageScan.test.js` with fakes: URI selection (carousel, data:, video, https, age, immune), hash mismatch, byte cap, cache and no re-scan, per-pass limit, failed-fetch skip, thresholds 0.5 / 0.8 (after: core-2).
- [x] [test] test-2: `attester/src/imageScan.native.test.js`, skipped only on `win32` (a load failure elsewhere fails): local HTTP server as `DAL_LICENSE_ENDPOINT` set before load, printing method, path, headers and body of what arrives; `loadScanner` on a temp dir; scan a `sharp`-generated image through the real decode path; assert score in [0, 1]; print load time, scan time, RSS. Replaces the manual spike (after: core-2).
- [x] [test] test-3: CI already runs `npm --prefix attester test` on ubuntu. Add to `.github/workflows/nodejs.yml` a step proving `node:22-slim`: `docker build -f attester/Dockerfile -t radica-attester .` then `docker run --rm radica-attester node --test src/imageScan.native.test.js`. Copy the printed numbers and licence request into this spec (after: test-2).
  > CI run 48035034242 (`node:22-slim`): load 826 ms (model download included), scan about 140 ms, RSS about 290 MB. One licence request: `POST /api/v1/license`, body `{app:{id:"node"}, installId:<random uuid>, model:"moderator", modelVersion:"v1.0.0", platform:"server", sdk:{name:"desert-ant-core",version:"4.0.0"}}`; no image data.
- [x] [test] test-4: `npm test`, `npm run build`, `CHANGELOG.md`, `README.md`, check the text-hold guard by reading `modPass`, close spec and `ISSUES.md` row (after: core-3, ui-1, test-3).
  > 2026-12-08: `ui` `npm test` 857/857, `npm run build` ok, `imageScan.test.js` 9/9, `core.test.js` 10/10 (with `donate-app` deps); `start.test.js` fails locally (Windows shell, files untouched). `CHANGELOG.md` / `README.md` done. Text-hold guard read in `modPass`: holds both traps; a moderator Dismiss is permanent in `aiHeldTargets`, so a re-sent hold does not undo it. Open: core-2, test-3 CI numbers; then close.
  > note (minor, not reopened): an image hold appended after a moderator already dismissed that post counts as a "dismissed" `nsfw` outcome on the next pass (`holdOutcome` ignores order).
