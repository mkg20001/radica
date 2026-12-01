# TASK-036: Chat list scrollbar jumps while scrolling (desktop)

## Context & Goal
Maintainer report (2026-12-01, screenshot of the Messages list on desktop): the conversation list scrollbar "va a scatti" (jumps) while scrolling.

Cause found by the orchestrator: `#chat-modal .rm-conv-item` has `content-visibility: auto; contain-intrinsic-size: auto 64px` (`ui/src/messengerChat.css`). Offscreen rows count as 64px, rendered rows are taller, so `scrollHeight` grows while scrolling and the thumb shrinks and jumps. Repro (Playwright, 40 DMs, 1100x800): scrolling the list in steps of 25px, `scrollHeight` went 2080, 2126, … 2724; with `content-visibility: visible` it stays 2724. The mobile/touch media query already turns it off for the same reason ("drop content-visibility jitter").

## Requirements
- The conversation list keeps a stable `scrollHeight` while scrolling on desktop.
- Smallest fix: drop `content-visibility`/`contain-intrinsic-size` from the conversation rows (the list is small; mobile already runs without it), and the now-redundant mobile override lines.
- `updates.ts` entry (fix); `CHANGELOG.md`.

## Status
🟢 DONE (2026-12-01)

## Reality check (2026-12-01)
- Confirmed: `ui/src/messengerChat.css` ~565-566, `#chat-modal .rm-conv-item { content-visibility: auto; contain-intrinsic-size: auto 64px; }`; mobile/touch override ~3677-3681 (`@media (max-width: 768px), (pointer: coarse)`) sets `content-visibility: visible; contain-intrinsic-size: none; transition: none;`. Not yet fixed (no `updates.ts` entry, no CHANGELOG line).
- Repro stays the one in Context (40 DMs, 1100x800, scroll in 25px steps: `scrollHeight` 2080 -> 2724 instead of a steady 2724).
- No other `content-visibility` in `messengerChat.css`; message rows do not use it. The only other use is `ui/src/style.css` ~3780-3786 (feed/gram/article/music/community/moment cards, `auto 320px`), with its own mobile override ~11033-11041. It is a different list and does not touch the conversation list: out of scope (same thumb drift may exist on desktop feed; file a separate spec if reported).
- No product decision needed; no wire, contract or moderation impact (pure CSS).

## Plan
- `ui/src/messengerChat.css`: delete the two `content-visibility` / `contain-intrinsic-size` lines from `#chat-modal .rm-conv-item`; in the mobile/touch block delete the same two now-redundant lines and keep `transition: none;`.
- `ui/src/updates.ts`: one fix entry dated 2026-12-01 at the top ("Fixed the scrollbar of the chat list jumping while scrolling on a computer").
- `CHANGELOG.md`: `**FIX**` line under the current release block (tester).
- `#guide-modal`, `README.md`: no change (no new capability). Moderation: not applicable (no user content created or shown differently). `CONTEXT.md`: no new terms.
- Data / signed messages / `legacy.ts`: none.
- Test: one Playwright e2e in `ui/e2e/chat-modals.spec.ts` reusing its `signIn` and the `handlePeerEvent` seeding pattern already in that file; no new helper.

## Tasks
- [x] [ui] ui-1: `ui/src/messengerChat.css` remove `content-visibility`/`contain-intrinsic-size` from `#chat-modal .rm-conv-item` (~565) and from the mobile/touch override (~3679-3680, keep `transition: none`); add the fix entry at the top of `ui/src/updates.ts`.
- [x] [test] test-1 (after: ui-1): in `ui/e2e/chat-modals.spec.ts` add a test: viewport 1100x800, `signIn`, seed 40 DMs from distinct random senders via `freenet.handlePeerEvent` (as the first test does), open `#open-chat-btn`, find the scrolling ancestor of `.rm-conv-item`, step `scrollTop` by 25px to the bottom and assert `scrollHeight` never changes. Confirm it fails with the old CSS (or note the Context repro numbers) and passes now.
- [x] [test] test-2 (after: ui-1): `npm test`, `npm run build`, `npx playwright test e2e/chat-modals.spec.ts`, `graphify update .`; add the `**FIX**` CHANGELOG line (TASK-036, `ui/src/{messengerChat.css,updates.ts}`, `ui/e2e/chat-modals.spec.ts`); close the spec and the `ISSUES.md` row.
