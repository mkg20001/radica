# TASK-022: Live Camera QR Scanner & Comment Response Threading

## Context & Goal
Address the final two open Greenhouse items:
1. **`[FEATURE] Feature list` (`#396`, Agent.69)**: Comment editing already shipped (`f4143975`), so complete the second part: *"In qr scan give a option to scan using camera instead of photo"*.
2. **`[FEATURE] Comment response threading` (`#454`)**: *"Some comment lists are starting to get long. I think the time to consider proper response threading has come."*

## Requirements
1. **Live Camera QR Scanner (`#396`, `core-2`, `ui-1`)**:
   - Export `canLiveQrScan()` and `startLiveQrScan(videoEl, opts)` in `ui/src/contactCard.ts` using `getUserMedia` (`facingMode: { ideal: "environment" }` with `{ video: true }` fallback), native `BarcodeDetector({ formats: ["qr_code"] })` when available, and lazy `jsqr` canvas frame scanning fallback. Always stop tracks cleanly on match, error, close, or modal dismissal.
   - Add an inline `#rm-qr-scanner` live viewfinder inside `#rm-new-chat-modal` (`ui/src/messengerChat.ts` + `ui/src/messengerChat.css`) with **Use photo instead** (`#rm-qr-use-photo`) and **Close camera** (`#rm-qr-stop`) buttons, falling back seamlessly to `#rm-scan-qr-input` in Freenet's opaque sandbox or when camera permission is denied.
2. **Comment Response Threading (`#454`, `core-1`, `ui-1`)**:
   - Export pure `parseCommentReply`, `withCommentReply`, `buildCommentTree`, `flattenCommentTree`, `MAX_THREAD_DEPTH = 3`, `ThreadedComment`, `FlatThreadItem` in `ui/src/commentThread.ts`.
   - Encode parent comment link as a trailing `radica-reply:<authorHex>:<commentId>` line inside signed `comment.text` (preserving `contract/src/lib.rs` wire compatibility without contract re-keying), and strip it in `renderComment` (`ui/src/caption.ts`) and before `translatableFrom` / comment editing.
   - Render nested replies (`--reply-depth`, capped at 3), **Reply** buttons (`.comment-reply-btn`), active `.comment-reply-banner` in compositors, and collapsible thread toggles (`.comment-thread-toggle`) across Feed, Single Post View, and Communities (`ui/src/main.ts` + `ui/src/style.css`), preserving parent linkage on comment edits and all 3 moderation layers.
3. **Docs & Verification (`ui-2`, `test-1`, `test-2`)**:
   - Update `ui/src/updates.ts` (`2026-11-29`), `ui/index.html` (`#guide-modal`), `CONTEXT.md`, `README.md`, and `CHANGELOG.md`.
   - Add unit tests in `ui/tests/commentThread.test.ts` and `ui/tests/contactCard.test.ts`.
   - Run `npm test`, `npm run build`, `graphify update .`, and mark `TASK-022` `🟢 DONE (2026-11-29)`.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `contract/src/lib.rs:56` defines `pub struct Comment { id, post_id, author, text, timestamp, sig, cert, v, nonce }` without a `reply_to` field; adding a contract field would re-key the feed WASM contract on Freenet. Encoding `radica-reply:<authorHex>:<commentId>` as a trailing metadata line in signed `comment.text` mirrors `radica-event:...` (`ui/src/events.ts`) with full backward compatibility.
2. Comment editing already exists (`editComment` in `ui/src/freenet.ts:2312`, `.comment-edit-btn` in `ui/src/main.ts:5096`), but `submitCommentFromCard` (`ui/src/main.ts:5490`) and both feed (`ui/src/main.ts:3486`) and Communities (`ui/src/main.ts:12240`) render flat chronological comments with no reply action or tree structure.
3. `#rm-modal-scan-qr` (`ui/src/messengerChat.ts:716, 4542`) only clicks `<input type="file" id="rm-scan-qr-input" accept="image/*" capture="environment" hidden />` -> `readQrFromImage(file)`, offering no live `getUserMedia` camera viewfinder with a photo alternative.

## Plan
1. `[core]` `core-1`: Create pure `ui/src/commentThread.ts` (`parseCommentReply`, `withCommentReply`, `buildCommentTree`, `flattenCommentTree`, `MAX_THREAD_DEPTH = 3`) and strip `radica-reply:...` in `renderComment` (`ui/src/caption.ts`).
2. `[core]` `core-2`: Add `canLiveQrScan()` and `startLiveQrScan(videoEl, opts)` (`BarcodeDetector` + `jsqr` fallback, clean track teardown) in `ui/src/contactCard.ts`.
3. `[ui]` `ui-1`: Add live QR scanner UI & controls in `ui/src/messengerChat.ts` & `ui/src/messengerChat.css`; add nested comment threading, Reply banners, edit preservation, and collapse/expand toggles in `ui/src/main.ts` & `ui/src/style.css`.
4. `[ui]` `ui-2`: Update `ui/src/updates.ts`, `#guide-modal` in `ui/index.html`, `CONTEXT.md`, and `README.md`.
5. `[test]` `test-1`: Create `ui/tests/commentThread.test.ts` and `ui/tests/contactCard.test.ts`.
6. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and close `TASK-022` in spec & `ISSUES.md`.

## Tasks
- [x] [core] core-1: Create `ui/src/commentThread.ts` and strip `radica-reply:` in `renderComment` (`ui/src/caption.ts`)
- [x] [core] core-2: Add `canLiveQrScan` & `startLiveQrScan` in `ui/src/contactCard.ts`
- [x] [ui] ui-1: Wire `#rm-qr-scanner` live camera QR UI (`messengerChat.ts`, `messengerChat.css`) and comment response threading (`main.ts`, `style.css`) (after: core-1, core-2)
- [x] [ui] ui-2: Update `ui/src/updates.ts`, `ui/index.html` (`#guide-modal`), `CONTEXT.md`, and `README.md` (after: ui-1)
- [x] [test] test-1: Create `ui/tests/commentThread.test.ts` and `ui/tests/contactCard.test.ts` (after: core-1, core-2, ui-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and close `TASK-022` in spec & `ISSUES.md` (after: ui-2, test-1)
