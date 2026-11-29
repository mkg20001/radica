# TASK-020: Desktop Sidebar Stability After Scroll & Instant Chat Send Response

## Context & Goal
Address two open Greenhouse bugs:
1. **`[FEATURE/BUG] Jumping sidebar is still not fixed` (`#453`, holdmylatte)**: Switching between tabs (`Chat`, `Mail`, and the Radica logo / `Feed`) still triggers an 8px vertical sidebar jump after scrolling or clicking the Radica logo.
2. **`[BUG] Send button` (`#455`, Agent.69)**: Pressing Send in chat has a noticeable pause before clearing the composer and sending the message.

## Requirements
1. **Desktop Sidebar Stability (`ui-1`)**:
   - Align desktop sticky `.rail` `top` to `28px` (matching `.container`, `body.chat-open .rail`, and `body.mail-open .rail` `margin-top: 28px`) with `max-height: calc(calc(100dvh / var(--ui-zoom, 1)) - 36px)`.
   - Reset `feedScrollY = 0` inside `showFeed()` before closing rail/chat/mail overlays and scroll immediately (`behavior: "auto"`) when coming from an open page so the `MutationObserver` rAF never fights with `window.scrollTo`.
2. **Instant Chat Send (`core-1`, `ui-1`)**:
   - Create pure `ui/src/chatSend.ts` (`KEYS_FRESH_TTL_MS`, `shouldRefreshKeys`, `CHAT_COOLDOWN_MS`, `shouldBlockRapidSend`).
   - Add per-peer `keysFreshAt` TTL caching in `FreenetClient.keysFresh` and remove duplicate `keysFresh` calls in `sendChatMessage`.
   - Clear the Messenger and Classic chat composers immediately via `onAccepted` right after `withMentionKeys` resolves (before storage writes / thread render) and coalesce/defer `refreshInbox(true)` off the submit critical path.
   - Add `touch-action: manipulation` on `#chat-modal .rm-send-btn` and avoid dropping distinct back-to-back messages via `shouldBlockRapidSend`.
3. **Docs & Tests (`ui-2`, `test-1`, `test-2`)**:
   - Prepend `2026-11-29` entry in `ui/src/updates.ts` and update `CHANGELOG.md`.
   - Add unit tests in `ui/tests/chatSend.test.ts` and extend the desktop `.rail` geometry test in `ui/e2e/app.spec.ts` to cover scrolled Feed → Chat → Mail → Radica logo.
   - Run `npm test`, `npm run build`, `graphify update .`, and close spec.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `#453`: On desktop (`min-width: 769px`), `.container` and `body.chat-open .rail` / `body.mail-open .rail` have `margin-top: 28px` (`ui/src/style.css:1547-1552, 4306-4308`), while sticky `.rail` has `top: 20px` (`ui/src/style.css:4281-4282`). Scrolling Feed ≥8px pins `.rail` to `y = 20px`; opening Chat or Mail resets scroll (`ui/src/main.ts:8129`) and snaps `.rail` down to `y = 28px` (+8px jump). Also clicking `#rail-home-btn` (`showFeed()`, `ui/src/main.ts:12963-12992`) hides Chat/Mail and scrolls to top, racing with the `MutationObserver` (`ui/src/main.ts:8144`) that runs `requestAnimationFrame(() => window.scrollTo({ top: feedScrollY }))`.
2. `#455`: In `ui/src/messengerChat.ts:3985-3991`, `composerInputEl.value = ""` runs only after `await deps.onSendMessage(...)`, which inside `sendActiveChatText` (`ui/src/main.ts:9601-9633, 9752-9908`) synchronously triggers `messengerChat.renderThread(true)` and `void messengerChat.refreshInbox()` (default `skipHydrate = false`). `resolveOptimistic` (`ui/src/main.ts:9794`) and `rejectOptimistic` (`ui/src/main.ts:9805`) also call `refreshInbox()` with `skipHydrate = false`. Additionally, `sendChatMessage` (`ui/src/freenet.ts:2592-2597`) calls `keysFresh` twice per pubkey, `CHAT_COOLDOWN_MS = 300` (`ui/src/main.ts:5585`) blocks distinct rapid messages, and `.rm-send-btn` lacks `touch-action: manipulation`.

## Plan
1. `[core]` `core-1`: Create pure `ui/src/chatSend.ts` (`shouldRefreshKeys`, `shouldBlockRapidSend`); add `keysFreshAt` TTL caching in `ui/src/freenet.ts` and remove duplicate `keysFresh` calls in `sendChatMessage`.
2. `[ui]` `ui-1`: Align desktop `.rail` sticky `top: 28px` in `ui/src/style.css`, add `touch-action: manipulation` on `.rm-send-btn` in `ui/src/messengerChat.css`, add `onAccepted` immediate composer clear in `ui/src/messengerChat.ts`, wire `shouldBlockRapidSend`, `onAccepted` (after `withMentionKeys`), coalesced `scheduleChatInboxRefresh(true)`, and `showFeed()` scroll race fix in `ui/src/main.ts`.
3. `[ui]` `ui-2`: Prepend `2026-11-29` entry in `ui/src/updates.ts`.
4. `[test]` `test-1`: Create `ui/tests/chatSend.test.ts` and extend the desktop sidebar coordinate test in `ui/e2e/app.spec.ts`.
5. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and mark `TASK-020` `🟢 DONE (2026-11-29)`.

## Tasks
- [x] [core] core-1: Create `ui/src/chatSend.ts` and add `keysFreshAt` TTL caching + dedup in `ui/src/freenet.ts`
- [x] [ui] ui-1: Fix desktop `.rail` vertical alignment (`style.css`), `showFeed` scroll race & instant chat send (`messengerChat.css`, `messengerChat.ts`, `main.ts`) (after: core-1)
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` (after: ui-1)
- [x] [test] test-1: Create `ui/tests/chatSend.test.ts` and extend desktop `.rail` E2E test in `ui/e2e/app.spec.ts` (after: core-1, ui-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and close `TASK-020` in spec & `ISSUES.md` (after: ui-2, test-1)
