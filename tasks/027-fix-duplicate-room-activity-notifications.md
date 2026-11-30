# TASK-027: Fix Duplicate Activity Notifications for Private Room & Channel Messages

## Reality check (2026-11-30)

Verified against commit `b4028511` (which includes TASK-026 / `ui/src/bridge.ts`):

1. **Duplicate room notification paths confirmed**:
   - `PrivateRoomManager.sendPrivateRoomChatMessage` (`ui/src/privateRooms.ts:859-910`, lines `873`, `904-908`) iterates `room.members` (`member !== identity.pubkey`) and calls `this.deps.addNotification(member, { type: "chat", from: identity.pubkey, text: notifMsg, linkRoomId: room.id })`, which appends `{ type: "notif", ... }` to `inbox/<member>` (`ui/src/freenet.ts:3094-3100`), ingested by `FreenetClient.applyLog("inbox/<me>")` (`ui/src/freenet.ts:1744-1746`) under `id: "n_<author>:<entryId>"`.
   - `FreenetClient.syncPrivateRooms` (`ui/src/freenet.ts:2549-2585`, lines `2562-2578`) refreshes `room/<room.id>` and, when `room.id !== activeRoomId`, stores `id: "prmsg_<m.id>"` for every `m.sender && m.sender !== identity.pubkey && m.timestamp > lastSeen`.
   - `FreenetClient.storeNotification` (`ui/src/freenet.ts:3138-3148`, line `3145`) only deduplicates on `n.id === item.id` or `n.linkPostId`, so both `n_<author>:<entryId>` and `prmsg_<m.id>` are stored whenever `room.id !== activeRoomId`.
   - `PrivateRoomManager.inviteMemberToPrivateRoom` (`ui/src/privateRooms.ts:420-453`, lines `445-450`) sends `{ type: "chat", from: identity.pubkey, text: "invited you to an encrypted Private Room", linkRoomId: room.id }`; this invite notification must stay.

2. **Related defects confirmed**:
   - **Legacy inbox room notifications & stored pairs**: `applyLog("inbox/<me>")` (`ui/src/freenet.ts:1744-1746`) only checks `this.isBlocked(e.author)`, storing legacy room chat `notif` entries from un-updated peers; `getNotifications` (`ui/src/freenet.ts:3083-3092`) does not dedupe existing `n_...` + `prmsg_...` pairs or apply full Layer-2 hidden-author filtering.
   - **Synthetic join events**: `PrivateRoomManager.getPrivateRoomChatMessages` (`ui/src/privateRooms.ts:912-937`, lines `916`, `936`) appends `computeLogJoins(room.id, entries)` (`ui/src/messengerLogic.ts:76-105`, `system_event: "join"`, `id: "join_<author>_<ts>"`, `text: ""`), which `syncPrivateRooms` (`ui/src/freenet.ts:2563`) does not exclude.
   - **Left rooms, channel copy, Layer-2 moderation, and read marks in `syncPrivateRooms` (`ui/src/freenet.ts:2549-2585`)**:
     - Line `2550` (`eligible`) checks `!r.river && !!r.members?.includes(identity.pubkey)` without excluding `freenet_room_left_${identity.pubkey}_${r.id}` (unlike `PrivateRoomManager.getPrivateRooms` at `ui/src/privateRooms.ts:362`).
     - Line `2571` hardcodes `"sent a message in an encrypted Private Room"` even when `room.is_channel === true`.
     - Line `2563` omits Layer-2 filtering, even though `isRoomMessageHidden` already exists in `ui/src/bridge.ts:25-33` (used by `ui/src/main.ts:9705`).
     - Lines `2558-2562` read only `localReadMarks(localStorage)[room.id]` without merging `foldChatRead` or `freenet_chat_cleared_${room.id}` via `Math.max`, and do not advance `radica_chat_read` (`READ_MARKS_KEY` in `ui/src/conversationState.ts:117`) when `room.id === activeRoomId` (note: `seedReadMark` at `ui/src/conversationState.ts:132-135` is a no-op once a mark exists, so active-room advancement must update `READ_MARKS_KEY` with `Math.max`).
     - Similarly, `applyLog` (`ui/src/freenet.ts:1705`) and `applyDm` (`ui/src/freenet.ts:1919`) use object spread `{ ...localReadMarks(localStorage), ...foldChatRead(...) }` instead of `Math.max`.
   - **Active-room suppression in `scheduleBackgroundRoomSync` (`ui/src/main.ts:15619-15636`, line `15625`)**: `const activeRoom = chatModal.style.display !== "none" ? openRoomId() : null;` ignores `document.hidden` and mobile Messenger's inbox view (`currentChatLayout() !== "messenger" || messengerChat.isThreadVisible()`, compare `markOpenRead` at `ui/src/main.ts:9106-9109` and `messengerChat.isThreadVisible` at `ui/src/messengerChat.ts:1945`).
   - **Comment PoW dedupe & moderation**: `NotificationItem` (`ui/src/types.ts:177-193`) lacks `linkCommentId?: string`; `addComment` (`ui/src/freenet.ts:2272-2289`) and `syncCommentedPosts` (`ui/src/freenet.ts:2526-2535`) omit it, so PoW delays > 5 s bypass `storeNotification` line `3145`. `syncCommentedPosts` (`ui/src/freenet.ts:2521`) also does not filter `policy.isCommentHidden(c)`.
   - **Guide & Updates**: `ui/tests/guide.test.ts:29-37` forbids `<input`, `**bold**`, and `` `backtick` `` in `#guide-modal` (`ui/index.html:1603-1909`); `ui/src/updates.ts:1-5` is currently topped by `2026-11-30` (TASK-026).

## Context & Goal
Users reported receiving **2 notifications in the Activity tab** for every message sent in an encrypted Private Room, except when the recipient already had that room open (`"Didn't happen for this message strangely"`), whereas another participant checking Activity right afterward still got 2 notifications per message (`"Got 2 notifications from 69's message just then"`).

Two independent paths create Activity notifications for room messages with different IDs:
1. `PrivateRoomManager.sendPrivateRoomChatMessage` (`ui/src/privateRooms.ts`) appends a `{ type: "notif", notif: { type: "chat", ... } }` entry into every member's public `inbox/<member>` log, which `FreenetClient.applyLog("inbox/<me>")` stores under `id: "n_<author>:<entryId>"`.
2. `FreenetClient.syncPrivateRooms` (`ui/src/freenet.ts`) refreshes `room/<roomId>` and, whenever `room.id !== activeRoomId`, stores a notification per message `m.timestamp > lastSeen` under `id: "prmsg_<m.id>"`.

Because `n_<author>:<entryId>` and `prmsg_<m.id>` differ and `linkPostId` is `undefined`, `storeNotification` stores both. When the recipient actively has the room open, `syncPrivateRooms` skips `prmsg_<m.id>`, leaving only the single `inbox/<me>` notification.

Additionally, this area has several related bugs to fix in the same pass:
- Legacy/un-updated peers will still push per-message room chat `notif` entries to `inbox/<me>`, and existing clients may already have duplicate `n_...` + `prmsg_...` pairs in local storage.
- `getPrivateRoomChatMessages` returns `computeLogJoins` synthetic entries (`system_event: "join"`) that trigger false message notifications in `syncPrivateRooms`.
- `syncPrivateRooms` hardcodes `"sent a message in an encrypted Private Room"` even for `room.is_channel === true`, does not filter out left rooms or Layer-2 hidden/reported/AI-held room messages, and does not advance the read mark while viewing `activeRoomId` or merge cross-device `foldChatRead` / `freenet_chat_cleared_*` marks with `Math.max`.
- `scheduleBackgroundRoomSync` in `ui/src/main.ts` treats a room as `activeRoom` even when `document.hidden === true` (suppressing background-tab alerts) or on mobile Messenger when the conversation list is shown instead of the thread.
- `syncCommentedPosts` / `addComment` lack `linkCommentId` deduplication when PoW grinding delays posting past 5 seconds, and `syncCommentedPosts` / `getNotifications` should enforce Layer 2 moderation filtering cleanly (keeping `n.type === "mail"` exempt from Ed25519 persona `isAuthorHidden`).

`room/<roomId>` (`syncPrivateRooms`) should be the single authoritative source for Private Room and Broadcast Channel message notifications (while `inviteMemberToPrivateRoom` keeps its `"invited you to an encrypted Private Room"` inbox notification).

## Requirements
1. **Pure Notification & Read-Mark Helpers (`core-1`: `ui/src/types.ts`, `ui/src/notifTrust.ts`)**:
   - Add `linkCommentId?: string` to `NotificationItem`.
   - Export pure helpers from `ui/src/notifTrust.ts`: `roomChatNotifText(isChannel?)`, `isLegacyRoomMessageNotif(item)`, `mergeReadMarks(...sources)`, `shouldStoreNotification(existing, candidate)`, `dedupeNotifications(list)`, and `filterRoomMessagesForNotifs(...)`.
2. **Core Notification Routing, Read Marks & Layer-2 Filtering (`core-2`: `ui/src/privateRooms.ts`, `ui/src/freenet.ts`)**:
   - Remove the per-member `addNotification` loop from `PrivateRoomManager.sendPrivateRoomChatMessage` while preserving `inviteMemberToPrivateRoom`'s invite notification.
   - Ignore `isLegacyRoomMessageNotif` and hidden authors in `applyLog("inbox/<me>")` and `storeNotification`.
   - Merge read marks using `mergeReadMarks` (`Math.max`) in `applyLog("inbox/...")`, `applyDm`, and `syncPrivateRooms`.
   - Update `syncPrivateRooms` to skip left rooms, skip `system_event` join rows, filter via `isRoomMessageHidden` (Layer 2 hidden/blocked/reported/AI-held), advance the local read mark when `room.id === activeRoomId`, and emit `roomChatNotifText(room.is_channel)`.
   - Pass `linkCommentId` in `addComment` and `syncCommentedPosts`, filter hidden/reported/AI-held replies in `syncCommentedPosts`, and apply `dedupeNotifications` + `policy.isAuthorHidden` (exempting `mail`) in `getNotifications`.
3. **UI Active-Room Sync, Guide & Updates (`ui-1`: `ui/src/main.ts`, `ui/index.html`, `ui/src/updates.ts`)**:
   - In `scheduleBackgroundRoomSync`, only suppress `activeRoom` notifications when the chat modal is open, `!document.hidden`, and (outside Messenger or when the thread is visible).
   - Document room/channel Activity notifications in `#guide-modal` (`ui/index.html`, using `<b>`/`<code>` HTML tags only) and prepend a `2026-11-30` entry in `ui/src/updates.ts`.
4. **Tests & Verification (`test-1`, `test-2`)**:
   - Add unit tests in `ui/tests/notifTrust.test.ts` and `ui/tests/privateRooms.test.ts`.
   - Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, verify `AGENTS.md` rules, and close `TASK-027`.

## Status
🟢 DONE (2026-11-30)

## Plan

### Wire / data compatibility
- **No contract or signed-log wire changes**: `room/<roomId>` remains the single authoritative source for Private Room & Broadcast Channel message notifications (`prmsg_<m.id>`). Old clients that still write per-message `{ type: "notif" }` entries to `inbox/<member>` are safely ignored in `applyLog("inbox/<me>")` and `storeNotification`, and pre-existing `n_...` + `prmsg_...` pairs in local storage are collapsed by `dedupeNotifications`.
- **`NotificationItem` (`ui/src/types.ts`)**: add optional `linkCommentId?: string`. Older notifications lacking `linkCommentId` remain readable and still deduplicate via the existing 5-second `(linkPostId, from)` fallback when either item omits `linkCommentId`.

### Files touched & reuse
- **Reuse existing modules**:
  - `ui/src/bridge.ts`: reuse `isRoomMessageHidden` for Layer-2 room message filtering (`hiddenAuthors`, `reportedTargets`, `aiHeldTargets`, author self-visibility).
  - `ui/src/moderationPolicy.ts`: reuse `buildModerationPolicy` (`isAuthorHidden`, `isCommentHidden`, `isTargetReported`) inside `FreenetClient`.
  - `ui/src/conversationState.ts`: reuse `READ_MARKS_KEY`, `localReadMarks`, `seedReadMark` (advancing active-room marks with `Math.max` via `READ_MARKS_KEY`).
  - `ui/src/logfold.ts`: reuse `foldChatRead`, `hasLeftRoom`, `keepNewest`.
  - `ui/src/notifTrust.ts`: extend with pure, DOM-free notification and read-mark helpers.
- **`core-1` (`ui/src/types.ts`, `ui/src/notifTrust.ts`)**:
  - Add `linkCommentId?: string` to `NotificationItem`.
  - Export pure helpers from `ui/src/notifTrust.ts`:
    - `roomChatNotifText(isChannel?: boolean): string` — returns `"posted an update in a Broadcast Channel"` when `isChannel` is true, else `"sent a message in an encrypted Private Room"`.
    - `isLegacyRoomMessageNotif(item)`: true when `item.type === "chat"`, `Boolean(item.linkRoomId)`, `!item.id?.startsWith("prmsg_")`, and `item.text` is either room/channel chat notification phrase (never matches `"invited you to an encrypted Private Room"`).
    - `mergeReadMarks(...sources)`: merges `Record<string, number>` maps using `Math.max` per room key, ignoring non-finite/non-positive values.
    - `shouldStoreNotification(existing, candidate)`: rejects `isLegacyRoomMessageNotif(candidate)`; rejects duplicates by `id`, exact `(linkPostId, from, linkCommentId)` match (regardless of PoW delay), or 5 s `(linkPostId, from)` window when either side lacks `linkCommentId` (so two distinct comments with different `linkCommentId`s within 5 s are kept).
    - `dedupeNotifications(list)`: collapses duplicate IDs, duplicate comment notifications, and legacy `n_...` room message notifications that pair with a `prmsg_...` entry for the same `(linkRoomId, from)` within 60 s (preserving `read: a.read || b.read`).
    - `filterRoomMessagesForNotifs(messages, opts)`: excludes `m.system_event` (e.g. `computeLogJoins` `"join"` rows), own/empty-sender messages (`!m.sender || m.sender === opts.me`), messages `m.timestamp <= opts.lastSeen`, and Layer-2 hidden messages via `isRoomMessageHidden(m, opts.room, { policy: opts.policy, held: opts.held, me: opts.me })`.
- **`core-2` (`ui/src/privateRooms.ts`, `ui/src/freenet.ts`)** *(after `core-1`)*:
  - `ui/src/privateRooms.ts`: remove the `room.members` `addNotification` loop from `sendPrivateRoomChatMessage` (`lines 873, 904-908`) while keeping `inviteMemberToPrivateRoom`'s invite notification (`lines 445-450`).
  - `ui/src/freenet.ts`:
    - Add private `moderationPolicy()` helper using `buildModerationPolicy({ me: this.me, store: localStorage, logs: this, defaultCurator: RADICA_MAINTAINER })`.
    - In `applyLog("inbox/<me>")`: merge read marks with `mergeReadMarks(localReadMarks(localStorage), foldChatRead(entries, this.me))`; for `b.type === "notif"`, drop entries where `policy.isAuthorHidden(e.author)` or `isLegacyRoomMessageNotif(item)`.
    - In `applyDm`: merge read marks with `mergeReadMarks(localReadMarks(localStorage), foldChatRead(inbox, this.me))`.
    - In `storeNotification`: drop `isLegacyRoomMessageNotif(item)` and replace inline `list.some(...)` check with `shouldStoreNotification(list, item)`.
    - In `syncPrivateRooms`: exclude rooms marked left (`localStorage.getItem(\`freenet_room_left_${identity.pubkey}_${r.id}\`)` or `hasLeftRoom(inboxEntries, identity.pubkey, r.id)`); compute `lastSeen` by merging `localReadMarks(localStorage)`, `foldChatRead(inboxEntries, identity.pubkey)`, and `freenet_chat_cleared_${room.id}` via `mergeReadMarks`; seed unseen rooms with max message timestamp (excluding `system_event` joins) or `Date.now()`; when `room.id === activeRoomId`, advance `READ_MARKS_KEY` to `Math.max(lastSeen, maxVisibleTs)`; otherwise filter via `filterRoomMessagesForNotifs` and store `prmsg_<m.id>` notifications with `roomChatNotifText(room.is_channel)`.
    - In `addComment` and `syncCommentedPosts`: pass `linkCommentId`; filter `syncCommentedPosts` `replies` via `!policy.isCommentHidden(c)`.
    - In `getNotifications`: run `dedupeNotifications` (cleaning stored duplicates if length changed) and drop items where `n.type !== "mail" && policy.isAuthorHidden(n.from)` (`mail` remains exempt).
- **`ui-1` (`ui/src/main.ts`, `ui/index.html`, `ui/src/updates.ts`)**:
  - `ui/src/main.ts` (`scheduleBackgroundRoomSync`, line `15625`): only pass `openRoomId()` as `activeRoom` when `chatModal.style.display !== "none" && !document.hidden && (currentChatLayout() !== "messenger" || messengerChat.isThreadVisible())`.
  - `ui/index.html` (`#guide-modal`): add/update concise `<details>` documentation for Activity & Private Room / Broadcast Channel notifications using `<b>`/`<code>` HTML tags only (no `<input>`, `**bold**`, or backticks, per `ui/tests/guide.test.ts`).
  - `ui/src/updates.ts`: prepend a `2026-11-30` user-facing entry at the top of `UPDATES`.

### Content moderation (all 3 layers)
1. **Layer 1 (on-device)**: unchanged; existing image/video/profanity checks (`moderation.ts`, `maskedRelay` in `bridge.ts`) apply at send/render.
2. **Layer 2 (AI helper + trusted curators + WoT)**: `filterRoomMessagesForNotifs` calls `isRoomMessageHidden` (`hiddenAuthors`, `reportedTargets`, `aiHeldTargets`, author self-visibility) before creating room Activity notifications; `syncCommentedPosts` filters via `policy.isCommentHidden`; `applyLog("inbox/<me>")` and `getNotifications` enforce `policy.isAuthorHidden` with `n.type === "mail"` exempt.
3. **Layer 3 (manual)**: existing **Report** (`freenet.reportPost`) and **Hide Author** / **Hide bridge** actions remain in post/comment cards and Classic/Messenger room message menus.

### CONTEXT.md updates
- Document the **Single-source room Activity notifications** architectural decision (`2026-11-30`, TASK-027) and terms (`roomChatNotifText`, `isLegacyRoomMessageNotif`, `mergeReadMarks`, `filterRoomMessagesForNotifs`, `linkCommentId`).

## Tasks

- [x] `core-1` [core] (`ui/src/types.ts`, `ui/src/notifTrust.ts`): Add `linkCommentId?: string` to `NotificationItem` and implement pure helpers `roomChatNotifText`, `isLegacyRoomMessageNotif`, `mergeReadMarks`, `shouldStoreNotification`, `dedupeNotifications`, and `filterRoomMessagesForNotifs` (reusing `isRoomMessageHidden` from `ui/src/bridge.ts`).
- [x] `core-2` [core] (`ui/src/privateRooms.ts`, `ui/src/freenet.ts`, after: `core-1`): Remove per-member `addNotification` loop from `sendPrivateRoomChatMessage` (keeping `inviteMemberToPrivateRoom`); update `applyLog`, `applyDm`, `storeNotification`, `syncPrivateRooms`, `addComment`, `syncCommentedPosts`, and `getNotifications` to route room notifications solely from `room/<roomId>`, merge read marks with `Math.max`, advance active-room read marks, skip left rooms and join events, apply Layer-2 moderation (`isRoomMessageHidden`, `isCommentHidden`, `isAuthorHidden` with `mail` exemption), and dedupe on `linkCommentId` and legacy `n_...` pairs.
- [x] `ui-1` [ui] (`ui/src/main.ts`, `ui/index.html`, `ui/src/updates.ts`): Gate `activeRoom` in `scheduleBackgroundRoomSync` on `chatModal.style.display !== "none" && !document.hidden && (currentChatLayout() !== "messenger" || messengerChat.isThreadVisible())`; document Activity & room/channel notifications in `#guide-modal` (`<b>`/`<code>` HTML only); prepend a `2026-11-30` entry to `UPDATES` in `ui/src/updates.ts`.
- [x] `test-1` [test] (`ui/tests/notifTrust.test.ts`, `ui/tests/privateRooms.test.ts`, after: `core-1`, `core-2`): Add unit tests covering `roomChatNotifText`, `isLegacyRoomMessageNotif`, `mergeReadMarks`, `shouldStoreNotification` (`linkCommentId` PoW delay + distinct comments within 5 s), `dedupeNotifications` (existing `n_...` + `prmsg_...` pairs), `filterRoomMessagesForNotifs` (`system_event: "join"` exclusion + `isRoomMessageHidden` Layer-2 filtering), and `PrivateRoomManager.sendPrivateRoomChatMessage` emitting zero per-member inbox notifications while `inviteMemberToPrivateRoom` preserves its invite notification.
- [x] `test-2` [test] (`CHANGELOG.md`, `tasks/027-fix-duplicate-room-activity-notifications.md`, `ISSUES.md`, after: `core-1`, `core-2`, `ui-1`, `test-1`): Run `npm test`, `npm run build`, and `graphify update .`; verify all `AGENTS.md` checklist items (`updates.ts`, `#guide-modal`, `CONTEXT.md`, moderation layers, `README.md` applicability); add the TASK-027 entry to `CHANGELOG.md`; mark tasks `[x]` and set TASK-027 status to `🟢 DONE` in `tasks/027-fix-duplicate-room-activity-notifications.md` and `ISSUES.md`.
