# TASK-046: r/slug composer lets an image through when the scanner can't run; video-note threshold literal

## Context & Goal
Left over from TASK-045 (2026-12-02):
1. `ui/src/communitiesRail.ts`: the r/slug thread composer scans the staged image with `analyzeImageFile` (around lines 800-830) but, unlike every other upload path since TASK-045, lets the image through when the scan is `unverified` or throws. Maintainer decision (TASK-045): uploads fail closed when the scanner can't run.
2. Chat video notes pass a literal `stopAt: 0.8` (`ui/src/messengerChat.ts` ~4278; default `?? 0.8` in `ui/src/chatMedia.ts` ~1635) instead of `NSFW_BLOCK` from `moderation.ts`. Same value today; the literal can drift.

## Requirements
- r/slug composer uses the shared `checkUploadImage` gate (TASK-045) like the feed / comments / chat: refuse at `NSFW_BLOCK` and when the scanner can't run, with the same messages; keep the existing `NSFW_SENSITIVE` blur flag for images that pass. Current staged image cleared on refusal.
- Video-note threshold: use `NSFW_BLOCK` in both places. No behaviour change.
- Extend `ui/tests/uploadScan.test.ts` so the r/slug composer is covered (fails before the fix).
- `updates.ts` only if user-visible (it is: community thread images now refused when the check can't run) — one line; `CHANGELOG.md`.

## Status
🟢 DONE (2026-12-02)

## Reality check (2026-12-02)
Reproduced by reading the code (HEAD `5fa1e71`, TASK-045 merged); nothing of this spec has shipped.
- `ui/src/communitiesRail.ts` imports `analyzeImageFile` (l.29), not `checkUploadImage`. The `redditPostFile` `change` handler (l.809-834) **stages first** (`redditStagedFile = file`, preview shown, l.817-823) and scans after, so:
  - `unverified` result: `res.score` is 0, so `redditStagedNsfwScore = 0` and the image publishes as clean (fail open).
  - scan throws: only `console.warn`, image stays staged, publishes (fail open).
  - `score >= NSFW_BLOCK`: sets `redditStagedNsfw = true` and toasts, but the image **stays staged** (preview visible); only the publish guard refuses.
  - publish pressed while the scan is still running: `redditStagedNsfw` false, score 0, publishes unscanned.
- Publish guard (l.856): `if (redditStagedNsfw || redditStagedNsfwScore >= NSFW_BLOCK)` -> "Publishing prohibited...". Blur flag at l.906: `redditStagedNsfwScore >= NSFW_SENSITIVE`. `NSFW_BLOCK` / `NSFW_SENSITIVE` reach the module via deps (l.88-89, 127-128, 694).
- Video note: `ui/src/messengerChat.ts:4278` `stopAt: 0.8`; `ui/src/chatMedia.ts:1635` `opts?.stopAt ?? 0.8`. Both files already import from `./moderation.ts` (l.66 / l.11). `NSFW_BLOCK` is `0.8` (`moderation.ts:105`): no behaviour change.
- `ui/tests/uploadScan.test.ts` `gatedBefore(...)` has no communitiesRail entry; adding one fails today (no `checkUploadImage(` in the file).
- No product decision needed: fail closed is the TASK-045 maintainer decision.

## Plan
Reuse: `checkUploadImage` (`moderation.ts`), the gate-before-staging pattern of `stageCommentFile` (`main.ts:2819`), `clearRedditStagedImage()`, `gatedBefore` in `uploadScan.test.ts`. No new module, no new term.

- `ui/src/communitiesRail.ts`
  - import `checkUploadImage` instead of `analyzeImageFile`.
  - `change` handler: after the `image/` type check, `const { block, score } = await checkUploadImage(file)`; on `block`: `showToast(block, "error")`, `clearRedditStagedImage()` (clears the previous staged image and the input, as the spec asks), return. Only then stage (`redditStagedFile = file`, blob URL, preview), set `redditStagedNsfwScore = score`, flair switch. The scan-after-staging `try/catch` goes away. Gating before staging also closes the publish-while-scanning hole.
  - `redditStagedNsfw` becomes dead: delete the variable and its 3 writes; publish guard keeps `redditStagedNsfwScore >= NSFW_BLOCK` as a belt-and-braces check (message unchanged). Blur flag line unchanged.
- `ui/src/messengerChat.ts`: add `NSFW_BLOCK` to the `./moderation.ts` import, `stopAt: NSFW_BLOCK`.
- `ui/src/chatMedia.ts`: add `NSFW_BLOCK` to the import, `opts?.stopAt ?? NSFW_BLOCK`.
- Data / signed messages / contracts: none. `isNsfw` / `nsfwScore` on published posts keep the same meaning; old records untouched, no `legacy.ts` work.
- Moderation, 3 layers: (1) local: this fix, r/slug images now go through the shared fail-closed gate; (2) curator / WoT / AI filtering of rail cards unchanged (TASK-041); (3) Report / Hide on rail cards unchanged (TASK-041).
- `CONTEXT.md`: no new term; the **Upload image gate** entry's "Used by" list gains community (r/slug) thread images (done by the architect).
- User-visible: yes (image refused when the check cannot run) -> one `updates.ts` line, `CHANGELOG.md` entry. No `#guide-modal` change.
- Risk: `ui/e2e/communities.spec.ts` "a thread with an image ..." now needs the scanner to really run in e2e (unverified = refused, so publish has no image or the test stalls). If the model is not available in the e2e build, the tester stubs the scan in that test (e2e file only), never by loosening the gate.

## Tasks
- [x] [core] core-1: `ui/src/communitiesRail.ts`: gate the `redditPostFile` change handler with `checkUploadImage` before staging (toast + `clearRedditStagedImage()` on block, store `score`), drop `analyzeImageFile` import and `redditStagedNsfw`; `ui/src/messengerChat.ts` + `ui/src/chatMedia.ts`: `0.8` -> `NSFW_BLOCK` (import it). `npm run build` clean.
- [x] [ui] ui-1: `ui/src/updates.ts`: one entry at top, 2026-12-02: images in a **community** (r/...) thread are now checked like the others: an adult image is refused and removed from the box, and if the on-device check cannot run the image is refused too.
- [x] [test] test-1 (after: core-1, ui-1): `ui/tests/uploadScan.test.ts`: add `gatedBefore("communitiesRail.ts", 'redditPostFile.addEventListener("change"', "redditStagedFile = file")` (run it on the pre-fix tree first: must fail) and an assert that `messengerChat.ts` / `chatMedia.ts` no longer contain `stopAt: 0.8` / `?? 0.8`; `npm test`, `npm run build`, `npx playwright test e2e/communities.spec.ts` (see Plan risk), `graphify update .`; `CHANGELOG.md` **FIX** entry under 5.8.0; spec status `🟢 DONE`, `ISSUES.md` row.
  > done: uploadScan.test.ts fails on the pre-fix tree (2 of 3), passes after; npm test 753/755 (pre-existing roomCryptoInterop + sharedProtocol); build clean; e2e 54/54 with the scan stubbed in communities.spec.ts; `graphify` not installed in this environment, not run.
