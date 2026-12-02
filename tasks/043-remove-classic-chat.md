# TASK-043: Remove the retired Classic chat view

## Context & Goal
Maintainer decision (2026-12-02). The Classic chat view was retired on 2026-11-10 (`updates.ts`): `currentChatLayout()` in `ui/src/main.ts` always returns `"messenger"` ("a stored classic choice is ignored, its code goes next"). TASK-042's reality check found the chat wiring in `main.ts` is ~1,750 lines with ~50 deps, roughly half dead Classic code (`renderChatMessage` `rv-*`, Classic composer / thread / list wiring, layout switch buttons). `CONTEXT.md` line ~153 records the decision and that the code awaits removal.

Goal: delete the dead Classic code so the remaining Messenger glue can later be moved out of `main.ts` with a manageable dep count.

## Requirements
- Remove only code unreachable when the layout is always `"messenger"`: Classic render functions, Classic-only DOM wiring and element lookups, the layout toggle, Classic-only CSS (`rv-*` and similar in `ui/src/style.css` / `index.html` markup) if nothing else uses it. Simplify `currentChatLayout()` call sites (`=== "classic"` branches go, `"messenger"` branches stay) — 21 call sites today.
- Keep everything the Messenger view uses, including shared helpers (Conversation state, `chatVoiceController.ts`, relay/bridge parsing, moderation `isRoomMessageHidden`). If a helper is used by both, it stays.
- A stored `"classic"` preference must keep being ignored (no crash, no migration needed). Check `legacy.ts` / storage keys for a layout key and leave reading it harmless.
- Zero visible change for users (Classic is already unreachable).
- Tests: tests that reference Classic code are updated or removed only if they test deleted code; e2e stays green. `npm test`, `npm run build`, full e2e; browser smoke on Messenger chat (DM, group, channel, Secret Chat, voice/walkie, bridge relay view, reply/swipe, pins).
- `CONTEXT.md`: mark the decision done. `CHANGELOG.md` one line (internal cleanup). No `updates.ts` entry.

## Status
🟢 DONE (2026-12-02)

## Reality check (2026-12-02)
Confirmed: `currentChatLayout()` (`ui/src/main.ts:7294`) returns `"messenger"` unconditionally; nothing reads `radica_chat_layout` (`CHAT_LAYOUT_KEY`, main.ts:7291), it is only *written* (7322, 7810, 12625, 12644). No other storage/backup/legacy list names the key (`legacy.ts` has nothing). A stored `"classic"` is already ignored. The whole Classic view is `#chat-modal > .chat-modal-card` (`index.html` 477-683), hidden by `messengerChat.css:14` (`[data-chat-layout="messenger"] > .chat-modal-card { display:none !important }`).

**Call sites: 16 in main.ts + 5 in mobileNav.ts + 1 layout read in chatMedia.ts (spec said 21).**

| Site | Dead branch | Keep |
|---|---|---|
| main.ts 7336 `showChat` `applyChatLayoutAttr(...)` | whole call (attr is static in HTML) | `syncMiniPlayerSlot()` (already called right after) |
| 7360 `openChatWithPeer` `if (!isMessenger) renderChatSidebar()` | the `if` | rest |
| 7632 `paintChat` `!== "classic" return` | whole function (always returns) | - |
| 7856 `isVisible` in `createMessengerChat` | `&& currentChatLayout()===...` | `chatModal.style.display !== "none"` |
| 7989 `initMobileNav({... currentChatLayout ...})` | the dep | - |
| 8004 burn-countdown `setInterval` | the layout test | `if (!messengerChat.hasBurnCountdowns()) return; tickBurnCountdowns(chatModal)` |
| 8010 top-level `applyChatLayoutAttr(...)` + 8011 `.chat-header` `[data-layout-mode]` listener | both | - |
| 8023 `markOpenRead` `!== "messenger" \|\|` | left operand | `messengerChat.isThreadVisible()` |
| 8037 `renderChatSidebar` `=== "messenger"` | everything after the early return (8041-8252: Classic channel/group/secret/DM lists) | first 8 lines: mark open read, load `allPrivateRooms`, `messengerChat.refreshInbox()` |
| 8307 `renderChatParticipants` `=== "messenger"` | everything after (8312-8515) | becomes `messengerChat.refreshDrawer()`: inline at its 5 callers or keep a 1-line function |
| 8611 / 8865 `selectPrivateRoom` / `selectChatPeer` `isMessenger` | every `!isMessenger` block (sidebar/participants calls, `paintChat`, `renderChatMessage` map, `classicVoice.*`, `lastClassicRoomId`) | load + moderation filter (`isRoomMessageHidden`), `shownMessages`, `markOpenRead`, `sweepBurns`, `setReply(null)` guard, `messengerChat.renderThread/refreshDrawer/refreshInbox`, `warmPeers` |
| 8796 `appendChatMessageToView` `=== "classic"` | the `if` (+ `chatMessagesList.scrollTop`) | `shownMessages.push`, `renderThread(true)`, `scheduleChatInboxRefresh(true)` |
| 9133 `isClassicChatVisible` | whole function (only feeds `classicVoice`) | - |
| 9199 `setVoiceEndedHandler` | `else classicVoice...` | `messengerChat.onVoiceEnded(endedHash)` |
| 12494 background room sync `activeRoom` | `currentChatLayout() !== "messenger" \|\|` | `messengerChat.isThreadVisible()` |
| mobileNav.ts 71/96 | layout test | `messengerChat.*` branch |
| mobileNav.ts 72, 97-99 (`classic` + `chatBody.show-rooms`), 229-230 (observer on `chatBody` class) | all; `chatBody` and `currentChatLayout` leave `MobileNavDeps` | - |
| chatMedia.ts 1906-1908 `syncMiniPlayerSlot` `mode === "classic"` -> `#rm-classic-player-slot` | the branch and the `mode` read | messenger slots |
| messengerChat.ts 84 `ChatLayoutMode`, 133 `onSwitchLayout`, 3161-3166 `[data-layout-mode]` loop | all: Messenger's own markup has no `[data-layout-mode]` button (grep: none in messengerChat.ts templates) | - |

**Classic-only code in main.ts (unreachable: every entry point is a listener on an element inside the hidden `.chat-modal-card`, or a caller listed above as dead):**
- Element lookups 819-891 (`chatBody`, `chatPeerInfo`, `chatSecretList`, `chatPeersList`, `newSecretChatBtn`, `newDirectChatBtn`, `chatTtlBtn`, `chatClassicTyping*`, `chatMessagesList`, `chatSendForm`, `chatMessageInput` + `fitChatInput` + its 2 listeners, `chatReplyBar/Text/Cancel`, `chatCloseBtn`, `chatClearBtn`, `chatParticipants*`, `chatPrivateRoomsList`, `chatChannelsList`, `chatSearchBtn`, `chatSafetyBtn`, `chatThreadSearch*`, `chatMediaStage*`, `chatFile*`, `chatAttachMenu`, `chatBtnAttach`, `chatAttachRoomLink` (already unused), `chatPin*`, `chatWalkie*`, `chatPtt*`, `chatVnoteBtn`), `lastClassicRoomId`, `getActiveChatConvKey`, `updateChatPinBtnUI`, `chatPinBtn` listener (Classic header Pin; Messenger pins through its own menu), `getPinnedSet` (only Classic callers: 920, 931, 8042).
- 7290-7300 `CHAT_LAYOUT_KEY`, `applyChatLayoutAttr`; 7322/12625/12644 key writes; 7413 `classicVoice.cancelVoiceRec()`; 7429 `chatBody` line in the fullscreen listener; 7432 `chatCloseBtn` listener.
- 7563-7573 `chat-rooms-btn`, `.chat-peers-sidebar`, participants-toggle listeners; 7593 `chatClearBtn` listener; 7595-7606 `chatTtlBtn` listener; 7607-7612 `newSecretChatBtn` / `newDirectChatBtn` listeners.
- 7618-7621 `chatRelayOf` (only `setReply`'s Classic bar text and `renderChatMessage`); in `setReply` the `chatReplyBar` / `chatReplyText` lines.
- 7631-7795: `paintChat`, Classic react picker (`classicReactPicker`, `openClassicReactPicker`, its `pointerdown`/`keydown`/`scroll` listeners), `chatReplyCancel` listener, the `chatMessagesList` click delegate (rv-* react/delete/report-bridged/hide-bridge/reply/quote), `attachBubbleDeleteListeners` (empty).
- 7808-7824 `switchChatLayout` and `onSwitchLayout: switchChatLayout` (7935).
- 7993-7999 `conversation.onTypingChange` Classic typing bar (Messenger subscribes on its own).
- 8017-8020 `unreadBadge` (Classic lists only).
- 8263-8266 / 8288-8291 / 8534-8539: `chatPeerInfo` / `chatClearBtn` / `chatInviteBtn.style` / `paintChat` / `chatParticipantsList` lines inside `removePeerFromRecent`, `toggleBlockAuthor`, `leaveActivePrivateRoom` (the functions stay: Messenger calls them).
- 8544-8551 `classicThreadQuery` + `filterClassicMessages`.
- `selectPrivateRoom` 8559-8610 header/composer DOM (`decryptedName`, `gardenerActive`, `badgeHtml`, `linkedBtnHtml`, `chatPeerInfo`, `chatMessageInput`, `chat-send-btn`, `chatBtnAttach`, `chatPtt/Vnote/WalkieBtn`, `chat-send-form`, `chatSafetyBtn`, `chatInviteBtn`, `chatClearBtn`) and 8670-8676 `#chat-linked-comments-btn` (it lives in `chatPeerInfo`). Same in `selectChatPeer` 8826-8863.
- 8688-8692 in `setChatStatus`: `#chat-status-pill` / `#chat-status-text` (Classic sidebar footer). Keep `chatOnlineState` + `messengerChat.updateStatusBanner()`.
- 8694-8697 `chatMessagesList` post-link listener; 8703 `#chat-join-code-btn` listener.
- 8707-8774 `chatTime`, `chatExcerpt`, `renderChatMessage`.
- In `sendActiveChatText`: `resolveOptimistic` / `rejectOptimistic` `chatMessagesList.querySelector(...)` bubble lines (Messenger redraws from `shownMessages`); `appendChatMessageToView` callers pass only `msg`.
- `rerenderChat` 7646-7651: the 2 `chatMessagesList.scrollTop` lines (function stays: Messenger callbacks + `preferences.ts` use it). `onDeleteMessage` 7887: the `chatMessagesList...remove()` line.
- 9096-9487 (~390 lines): `classicStagedMedia` / `setClassicStagedMedia`, `isClassicChatVisible`, `sendClassicPreparedImmediate`, `classicVoice` (`createChatVoiceController` instance #1; Messenger owns instance #2 inside messengerChat.ts), `processClassicVideoNote`, vnote / file-picker / attach-menu / drag-drop / paste listeners, in-thread search, Safety button, `chatSendForm` submit.
- Imports that become unused in main.ts (no `noUnusedLocals` in tsconfig, so find them with `npx tsc --noEmit --noUnusedLocals` and diff against a pre-change run): likely `maskedRelay`, `chatExcerpt` deps, `summarizeChatMediaText`, `chatMediaCardsHtml`, `parseChatMedia`, `renderChatText`, `createChatVoiceController`, `prepareChat*File`, `prepareChatVideoNote`, `sendChatAttachment`, `canRecordVoice`, `canCaptureVideoNote`, `normalizeVideoMime`, `MAX_VNOTE_BYTES`, `checksHtml`, `deliveryOf`, `burnAtOf`, `CHAT_REACTIONS`, the `fill*`/`*Card` app embeds that only `paintChat`/`renderChatMessage` used (`freetunesCard` and `sporeRadioCard` stay: also used at 3324), `formatTtlLabel`/`nextTtl`, `formatMediaDuration`, `ChatLayoutMode`, `reconcile` (only `paintChat`).

**Must stay (Messenger uses them through `createMessengerChat` deps or shared code):** `openRoomId`, `setReply`/`replyingTo`/`shownMessages`, `rerenderChat`, `selectChatPeer`, `selectPrivateRoom`, `sendActiveChatText`, `clearActiveChat`, `removePeerFromRecent`, `toggleBlockAuthor`, `leaveActivePrivateRoom`, `hideChatAuthor`, `reportChatMessage`, `scheduleChatInboxRefresh`, `markOpenRead`, `conversation` (`createConversationState`), `tickBurnCountdowns`, `isRoomMessageHidden` filter, `inviteLinkOf`, `setChatFullscreen`, `showChat`. `chatVoiceController.ts`, `conversationState.ts` (its `"rv"` prefix fallbacks are tiny and tested: leave), `relay.ts`/`maskedRelay` module, `messengerChat.ts` untouched apart from the layout-switch lines.

**Trap: 5 buttons inside the Classic card are still clicked by live code**, so the markup cannot go wholesale:
- `#new-private-room-btn`, `#new-channel-btn`, `#join-private-room-btn`, `#chat-invite-btn`: `roomModals.ts` binds the create/join/invite modals to them; Messenger opens those modals via `newPrivateRoomBtn?.click()` etc. (main.ts 7922-7925).
- `#chat-fullscreen-btn`: its listener (main.ts 7426) is the only fullscreen toggle; Messenger's `onToggleFullscreen` and `modals.ts:33` (Escape) click it; `e2e/app.spec.ts:62` clicks it.
They move into one `hidden` holder inside `#chat-modal` (outside the removed card). `hidden` buttons still fire `.click()`.

**Side findings (zero-change-for-users caveats):**
- `.chat-loader` ("Loading messages..." bar toggled by `showChat` via `.chat-loading`) sits inside the hidden Classic card, so Messenger never shows it. Removing it is no visible change; the `chat-loading` class toggle in `showChat` becomes dead too (drop it). A loader for Messenger is a separate spec if wanted.
- `shortcuts.ts:795`: the `/` shortcut picks `#chat-thread-search-input` first, which exists but is hidden, so `/` in chat does nothing today. Once the Classic input is gone, `/` reaches `#rm-search-input` (Messenger inbox search). That is the only user-visible effect of this task, and it is a fix. `shortcuts.ts:604` `.chat-peer-item` and 807 `#chat-new-btn` (exists nowhere) are dead selectors.
- `getPinnedSet` / `radica_pinned_chats_<me>`: only Classic reads it in main.ts; Messenger does pins itself. Key stays in storage, untouched.

**Tests touching Classic:** `ui/tests/templateNesting.test.ts:446-448` asserts `chat-btn-walkie`, `chat-walkie-bar`, `chat-btn-ptt`, `chat-btn-vnote`, `chat-file-video` exist in `index.html` (Classic ids): drop that loop (the `rm-*` loop above it covers Messenger). `ui/tests/chatMedia.test.ts:357` passes `dataset.chatLayout: "messenger"` to `syncMiniPlayerSlot`: still valid, the field just becomes unused. `ui/tests/conversationState.test.ts:39` tests `checksHtml(..., "rv")`: a shared helper, stays. e2e: only `app.spec.ts:62` (`#chat-fullscreen-btn`, kept). No e2e test opens Classic.

**CSS / markup (Classic-only, after the TS removal nothing references them):**
- `index.html` 477-683: `.chat-modal-card` (header with `rm-mode-switch`, `#rm-classic-player-slot`, `#chat-walkie-bar`, `#chat-body` sidebar/messages/composer/participants). ~205 lines, minus the 5 kept buttons.
- `ui/src/chat.css` (977 lines, "Chat window in the look of River"): almost all Classic (`.chat-modal-card`, `.chat-header`, `.chat-body`, `.rv-*`, `.chat-bubble*`, `#chat-send-form`, `#chat-message-input`, participants, `.chat-secret-item`, `#chat-ttl-btn`, `.rv-checks`, typing dots). Check before deleting: `#chat-modal.fullscreen {...}` (811-824: the fullscreen box itself, likely live for Messenger), the `--rv-*` variable blocks (6 fallback uses in `messengerChat.css` 35-68, all in the dead `.rm-mode-switch` rules), `.peer-origin`/`.peer-from` (used nowhere).
- `ui/src/style.css` ~1677-2121 (`#chat-send-form`, `.chat-modal-card`, `.chat-header`, `.chat-body`, participants, `.chat-peer-item`, `.chat-comm-*` (already dead since 2026-11-20), `.chat-privroom-*`, `.chat-messages-area`, `.chat-loader`, `#chat-messages-list`, `.chat-bubble*`, `.chat-sender-info`, `.chat-security-badge*`), dark-theme 3157-3221 and 3580-3590, `.chat-unread-badge` 3501, phone block 4972-5031, `.chat-loader` in the reduced-motion rule 5120. Keep `body.chat-open` / `body.chat-fullscreen` / `.chat-page` rules and `#uview-bio .chat-quote` (1444).
- `ui/src/messengerChat.css` 13-70 (layout toggle + `.rm-mode-switch`/`.rm-mode-btn`), 254-263, 2346, 2429, 3706 if `rm-mode-*` is confirmed unused in `messengerChat.ts`.

**Size estimate:** TS ~1,350 lines out of main.ts (+~25 in mobileNav/chatMedia/messengerChat/shortcuts); CSS ~1,350 (chat.css ~900, style.css ~550, messengerChat.css ~70); markup ~200. ~2,900 lines total: **2 PRs**. PR 1 = TS (Classic markup stays, hidden and unwired: zero risk of a null lookup). PR 2 = markup + CSS + the template test, after PR 1 is merged (removing markup first would crash main.ts on `chatMessagesList.addEventListener`).

## Plan
Pure deletion, no new module, no wire-format or storage change (no `legacy.ts` work: the layout key is never read, a stored `"classic"` stays harmless; `radica_chat_layout` is simply no longer written).

**PR 1 (TS):**
- `ui/src/main.ts`: delete everything listed above; delete `currentChatLayout`, `CHAT_LAYOUT_KEY`, `applyChatLayoutAttr`, `switchChatLayout`; collapse each call site to its Messenger branch (table). Keep lookups for the 5 trigger buttons (`newPrivateRoomBtn`, `newChannelBtn`, `joinPrivateRoomBtn`, `chatInviteBtn`, `#chat-fullscreen-btn` by id). `appendChatMessageToView(msg)` takes the message only. `renderChatParticipants` callers call `messengerChat.refreshDrawer()`. `showChat` drops `applyChatLayoutAttr` and the `chat-loading` toggle.
- `ui/src/mobileNav.ts`: drop `currentChatLayout` and `chatBody` from `MobileNavDeps` and their uses; the `ChatLayoutMode` import goes.
- `ui/src/messengerChat.ts`: drop `ChatLayoutMode`, `onSwitchLayout`, the `[data-layout-mode]` loop.
- `ui/src/chatMedia.ts`: `syncMiniPlayerSlot` loses the `mode === "classic"` branch (fix its doc comment).
- `ui/src/shortcuts.ts`: drop `#chat-thread-search-input` / `#chat-search-btn` / `#chat-new-btn` fallbacks and `.chat-peer-item` (they would point at removed markup in PR 2).

**PR 2 (markup + CSS):**
- `ui/index.html`: delete `.chat-modal-card` (477-683); add `<div hidden>` inside `#chat-modal` holding the 5 trigger buttons with the same ids (no visible text needed beyond an `aria-label`). Keep `data-chat-layout="messenger"` on `#chat-modal` or drop it (nothing reads it after PR 1; `messengerChat.css` selectors are removed in the same PR).
- `ui/src/chat.css`: delete Classic rules; whatever survives (fullscreen box, if Messenger needs it) moves to `messengerChat.css`; delete the file and its import in main.ts only if empty (that import line is the one shared-file touch: note it for `[core]`, or `[ui]` takes main.ts line 58 alone after PR 1 merged).
- `ui/src/style.css`, `ui/src/messengerChat.css`: delete the Classic selectors listed above, each one checked with a grep in `ui/src`, `ui/index.html`, `ui/e2e`, `ui/tests` first.

**Moderation (3 layers):** unchanged; no new content path. Layer 1 (`maskBadWords` / `maskProfanity`) and Layer 2 (`isRoomMessageHidden` with `aiHeldTargets`, `isHiddenAuthor`, `reportedBy`) stay in the shared `select*`/`messengerChat` path; Layer 3 (Report / Hide Author / Hide bridge) stays in Messenger (`onReportMessage`, `onHideAuthor`). The Classic copies (`rv-report-bridged-btn`, `rv-hide-bridge-btn`) go: the Messenger equivalents are the reference.

**Docs:** no `updates.ts`, no `#guide-modal` (Classic already gone for users). `CHANGELOG.md` one internal line. `CONTEXT.md`: mark line 153 decision done; correct line 192 (`chatVoiceController.ts` now has one user, Messenger) and line 8 ("Both chat views" -> Messenger); line 139: the chat wiring left in main.ts is Messenger glue only. New term: none (the hidden trigger holder is noted in line 153's update: "5 hidden buttons in `#chat-modal` remain the open hooks for room modals and fullscreen").

## Tasks
PR 1 (TS):
- [x] [core] core-1: `ui/src/main.ts` remove Classic code: element lookups, pin button, layout key/attr/switch, react picker + `chatMessagesList` delegate, `renderChatMessage`/`chatTime`/`chatExcerpt`/`chatRelayOf`/`paintChat`/`unreadBadge`/`filterClassicMessages`, Classic lists in `renderChatSidebar`, `renderChatParticipants` body, Classic branches of `select*`/`appendChatMessageToView`/`sendActiveChatText`/`rerenderChat`/`setReply`/`setChatStatus`/`removePeerFromRecent`/`toggleBlockAuthor`/`leaveActivePrivateRoom`, the 9096-9487 composer block, `classicVoice`; collapse all 16 `currentChatLayout()` sites per the table; then drop imports reported unused by `npx tsc --noEmit --noUnusedLocals` (only the ones this change orphaned). Keep the 5 trigger-button lookups.
- [x] [core] core-2: `ui/src/mobileNav.ts` (drop `currentChatLayout`, `chatBody` deps and Classic branches), `ui/src/messengerChat.ts` (drop `ChatLayoutMode`, `onSwitchLayout`, `[data-layout-mode]` loop), `ui/src/chatMedia.ts` (`syncMiniPlayerSlot` classic branch), `ui/src/shortcuts.ts` (dead Classic selectors). after: core-1 (main.ts passes the deps), same PR.
  > fail: `/` in chat still focuses nothing (activeElement BODY, desktop + Pixel 7): `shortcuts.ts:795` `document.getElementById("rm-search-input")` is null, the Messenger inbox search is `id="rm-inbox-search"` (`rm-search-input` is only its class, `messengerChat.ts:471-472`). The Reality check's "`/` reaches `#rm-search-input`" was wrong. Everything else in the smoke matches the pre-change build.
  > fixed: `shortcuts.ts:795` now looks up `#rm-inbox-search` (still inside the `activeView === "chat"` / chat-modal-visible branch).
- [x] [test] test-1: `npm test`, `npm run build` zero errors, `grep -rn "currentChatLayout\|classic\|rv-" ui/src/*.ts` shows only `conversationState.ts` rv fallbacks; full e2e (`ui/e2e`); browser smoke desktop + phone width (390px) on Messenger: DM, group, channel (read-only for subscriber), Secret Chat with TTL burn, voice note + walkie + video note, bridge relay line with Report / Hide bridge, reply + swipe-reply, pin/unpin, create/join/invite room modals open from Messenger, fullscreen button + Escape, mini player docks, `/` focuses Messenger search; `graphify update .`. after: core-1, core-2.
  > pass (2026-12-02): npm test 748/750 (2 known @noble/ed25519 failures), build clean, e2e 53/53, Messenger smoke old vs new identical on desktop + Pixel 7; `/` focuses `#rm-inbox-search` with chat open (feed search when closed). `graphify` not installed here: not run.

PR 2 (markup + CSS), after PR 1 merged:
- [x] [ui] ui-1: `ui/index.html` delete `.chat-modal-card`; add a `hidden` holder in `#chat-modal` with `#new-private-room-btn`, `#new-channel-btn`, `#join-private-room-btn`, `#chat-invite-btn`, `#chat-fullscreen-btn`. after: test-1.
- [x] [ui] ui-2: `ui/src/chat.css`, `ui/src/style.css`, `ui/src/messengerChat.css` delete Classic selectors (grep-verified each); move any live survivor (`#chat-modal.fullscreen` box) into `messengerChat.css`; if `chat.css` ends empty delete it and its import (main.ts line 58: the only main.ts line in PR 2). after: ui-1.
- [x] [test] test-2: `ui/tests/templateNesting.test.ts` drop the Classic-id loop (446-448); `npm test`, `npm run build`, full e2e, same Messenger smoke as test-1 (desktop, phone, dark theme, fullscreen); `graphify update .`; `CHANGELOG.md` internal line; `CONTEXT.md` lines 8, 139, 153, 192 per Plan; close spec + `ISSUES.md` row. after: ui-1, ui-2.
  > pass (2026-12-02): Classic-id loop (and the then-unused `indexHtml`) dropped from templateNesting.test.ts; npm test 748/750 (2 known: roomCryptoInterop, sharedProtocol), build clean, e2e 53/53; screenshots old vs new (30 shots: feed, phone scope nav, inbox, DM, fullscreen, room modal, profile, communities; 1280x800 + Pixel 7; light + dark): 26 identical, 4 differ by <=85 px in the same spots that also differ between two runs of the new build (render noise). `graphify` not installed: not run.
