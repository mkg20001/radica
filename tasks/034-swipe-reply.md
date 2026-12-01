# TASK-034: Swipe on a chat message quotes it; swipe on a feed post no longer @-mentions

## Context & Goal
Maintainer feedback (2026-12-01): two swipe gestures do not make sense.
1. **Feed post swipe-left** (`ui/src/main.ts`, "Phones: swipe a post to the left to mention its author") writes `@author` in that post's comment box. Pointless: a comment already answers that post and its author. Remove the gesture.
2. **Chat message swipe-right** (`ui/src/messengerChat.ts`, touchend handler on `messagesTrackEl`) writes `@sender` in the composer. More useful: swipe to **reply quoting the message**, like the hover/menu "Reply" button (`data-reply-msg` -> `deps.onSetReply(msg)` -> reply banner, `reply_to`).

## Requirements
- Chat: swipe right (same thresholds as today: `resolveMessageSwipeStep`, dx >= 60, not from the 24px edge) sets the swiped message as the reply target exactly as the Reply button does, and focuses the composer. No `@` inserted. Same guards as the Reply button (read-only channel for non-mods, archived room: no reply). Consider own messages too (Reply button allows them) if trivial.
- Feed: remove the post swipe gesture and its now-unused imports. Mentions via the `@` picker stay.
- Docs: `updates.ts`, `#guide-modal` if it describes the swipe, `CHANGELOG.md`, `CONTEXT.md` if it mentions swipe-to-mention.

## Status
🟢 DONE (2026-12-01)

## Reality check (2026-12-01)
Spec still true, nothing shipped (`updates.ts` top entry is 2026-11-30, no swipe entry).
- Feed: `ui/src/main.ts` ~6137-6187, block `// Phones: swipe a post to the left to mention its author...` (document-level touchstart/move/end/cancel on `.gram-card[data-author]`, `resolveMessageSwipeStep({ dir: -1 })`, `insertMention(box, ...)`). No CSS for it.
- Chat: `ui/src/messengerChat.ts` ~3530-3584, swipe on `.rm-msg-row.theirs` only; touchend calls `insertMention(composerInputEl, ...)` when `dx >= 60` and the composer is enabled.
- Reply button: rendered in the hover bar (~2341) only when `!isChannelReadOnly && !archived` (`isChannelReadOnly = isChannel && !isOwnerOrMod`, `archived = !!st.privateRoom?.river`), for own and others' messages; click (~3702) closes `.actions-open`, `deps.onSetReply(msg)`, focuses composer. System rows are `.rm-system-event-row`, never `.rm-msg-row`, so they are not swipeable.
- `STAGE_SWIPE_IGNORED_SELECTOR` already excludes `.rm-msg-row` (mine too) from the Back swipe: swiping own rows cannot trigger Back.
- After the change `insertMention` has no caller in `src/` (only `main.ts:6177` and `messengerChat.ts:3575` use it): both imports go, and the export in `mentionPicker.ts` plus its test (`ui/tests/caption.test.ts:317`) become dead. In `main.ts` the imports `resolveMessageSwipeStep` and `type MessageSwipePhase` (line 103) also become unused; `shouldDeferBackgroundRender`, `attachMentionPicker`, `namesToKeys`, `withMentionKeys`, `getAuthorDisplayName` stay used. `resolveMessageSwipeStep`'s `dir` option has no caller left (only its test `messengerChat.test.ts:351`).
- Docs that describe swipe-to-mention: `ui/index.html:1649` (`#guide-modal`, composer section), `CONTEXT.md:155`, `resolveMessageSwipeStep` doc comment (`messengerLogic.ts:164`), `insertMention` doc (`mentionPicker.ts:14`).
- No product decision needed.

## Plan
Smallest change: reuse the Reply button's own render guards instead of re-deriving them. On a qualifying swipe, take `finished.row.querySelector("[data-reply-msg]")`: present means reply allowed (same `!isChannelReadOnly && !archived`), absent means do nothing. Then run exactly what the Reply click does (`deps.onSetReply(msg)` with the message from `shownMessages`, `composerInputEl.focus()`). Gesture detection, thresholds (`resolveMessageSwipeStep`, `dx >= 60`, 24px left edge) unchanged.

Files:
- `ui/src/messengerChat.ts` [ui]: touchstart selector `.rm-msg-row.theirs` -> `.rm-msg-row` (own messages too, like the Reply button); touchend replaces `insertMention`+`fitInput` with the reply guard above; comment updated; drop `insertMention` import (line 1).
- `ui/src/main.ts` [ui]: delete the post swipe block; drop `insertMention` from the `mentionPicker` import and `resolveMessageSwipeStep, type MessageSwipePhase` from the `messengerLogic` import.
- `ui/src/messengerLogic.ts` [core]: drop the `dir` option of `resolveMessageSwipeStep` (no caller left), doc comment says "swipe-to-reply on chat messages".
- `ui/src/mentionPicker.ts` [core]: delete `insertMention` (no caller left).
- `ui/src/updates.ts`, `ui/index.html` (`#guide-modal` line 1649) [ui]; `CONTEXT.md` line 155 (architect, done here); `CHANGELOG.md` [test].

Data / signed messages: none. Reply uses the existing `reply_to` path; no wire or contract change, no `legacy.ts` work.

Moderation (3 layers): no new user-generated content and no new display surface. The reply banner/quote is the existing Reply path with its existing masking and filters; swipe only reaches messages already rendered (so already filtered by layer 2), and Report / Hide author stay in the message actions. Nothing to add.

CONTEXT.md: line 155 reworded to swipe-to-reply (no new term).

## Tasks
- [x] [ui] ui-1: `ui/src/main.ts`: remove the feed post swipe block (~6137-6187) and the now-unused imports `insertMention`, `resolveMessageSwipeStep`, `type MessageSwipePhase`.
- [x] [ui] ui-2: `ui/src/messengerChat.ts`: swipe-right on any `.rm-msg-row` (mine and theirs) -> if the row has `[data-reply-msg]`, `deps.onSetReply(msg)` + `composerInputEl.focus()`, else nothing; no `@`. Update the comment above the handler; drop the `insertMention` import.
- [x] [ui] ui-3: `ui/src/updates.ts` new top entry 2026-12-01 (swipe a chat message right to reply quoting it; feed post swipe removed, `@` picker unchanged); `ui/index.html:1649` reword the swipe sentence to "Swipe a chat message to the right to reply to it."
- [x] [core] core-1 (after: ui-1, ui-2): `ui/src/messengerLogic.ts` drop `dir` from `resolveMessageSwipeStep` and fix its doc comment; `ui/src/mentionPicker.ts` delete `insertMention`.
- [x] [test] test-1 (after: core-1, ui-1, ui-2, ui-3): in `ui/tests/messengerChat.test.ts` delete the `dir -1` test (line 351); in `ui/tests/caption.test.ts` drop the `insertMention` test and import (it is the only `withMentionKeys` test and picks can no longer be set from outside: replace it with a `withMentionKeys` no-picks test returning the text unchanged; `namesToKeys` keeps the key-substitution coverage). `grep -rn insertMention ui/src ui/tests` returns nothing. `npm test`, `npm run build` (zero errors, no unused-import errors), `graphify update .`. `CHANGELOG.md` entry under 5.8.0. Manual check on a touch viewport: swipe right on someone's and on your own message shows the reply banner and no `@`; in a channel as non-mod and in a River archive swipe does nothing; a feed post no longer moves on swipe-left. Close the spec, `ISSUES.md` row to DONE.
  > tester 2026-12-01: tests fixed, `npm test` 746/748 (2 failures pre-existing and environmental: `roomCryptoInterop`, `sharedProtocol` cannot find `@noble/ed25519` from `attester/`, same on clean HEAD), `npm run build` OK, `grep insertMention` empty. `graphify` not installed: skipped. Manual touch-viewport check not run (no device).
