# TASK-061: Secret Chat Double Ratchet session recovery, reset UI & multi-chunk durable persistence

## Context & Goal
Peers in a Secret Chat (`secret:v2:`, Double Ratchet + ML-KEM-768) can become permanently deadlocked showing `[Secret message - unable to decrypt or forward secrecy key expired]` (`UNREADABLE`) in both directions when one side's `DrSession` (`radica_secret_sessions_v2`) desynchronizes or rolls back:
1. Two tabs (or shared-key instances) read stale `SafeStorage.mem` caches and race without cross-tab locking, forking the ratchet state.
2. `durable.ts` debounces saves by 1500 ms and silently drops the entire `durable:<persona>` package when it exceeds 256 KB, losing recent ratchet advances on refresh in Freenet's sandboxed shell.
3. `clearDrSessions` is unused dead code; Clear, Remove from recent chats, and New Secret Chat leave the broken session active, and there is no UI reset button or automatic session retirement on undecryptable peer messages.

Goal: Make Secret Chat Double Ratchet sessions resilient across tabs and >256 KB durable stores, automatically retire broken sessions on undecryptable incoming messages so replying heals both peers, and expose explicit session reset controls in Messenger and Terminal Chat.

## Requirements
- Retire (`retired?: boolean`) rather than delete sessions on reset/auto-heal so late in-flight messages on old sessions can still decrypt, while `drEncrypt` and `drLevel` ignore retired sessions and start a fresh `h.d === h.b` session on the next send.
- Add cross-tab Web Locks fallback in `secretChatTransport.ts` (`serial`) without failing in opaque-origin sandboxes (`SecurityError`), add `resetSecretChatSession`, retire sessions on `removeSecretChatPeer` / Secret Chat `clearChatRoom` and on fresh undecryptable incoming messages (`readSecretChat`, excluding `OTHER_DEVICE` and already-opened errors).
- Sync `SafeStorage` across tabs via `"storage"` events and direct `window.localStorage` reads for `radica_secret_*` keys; split `durable.ts` payloads >256 KB across `durable:<persona>:<n>` chunks (keeping small/critical keys in chunk 0 with `_more`) and flush `radica_secret_sessions*` / `radica_secret_plain_*` quickly (100 ms).
- Expose **Reset session** / **Reset Secret session** in Messenger (unreadable-message banner, header `⋮` menu, Contact Info drawer) and `/reset` in Terminal Chat (`ui/cli/chat.ts`).
- Update `ui/src/updates.ts`, `ui/index.html` (`#guide-modal`), `CONTEXT.md`, `CHANGELOG.md`, `README.md`, and add unit tests in `ui/tests/{secretRatchet,secretChatTransport,durable,storage}.test.ts`.

## Status
🟢 DONE (2026-12-07)

## Reality check (2026-12-06)
- `ui/src/secretRatchet.ts`: `DrSession` has no `retired?: boolean` flag; `clearDrSessions` (line 148) deletes `all[pairKey(me, peer)]` and has **zero callers** across `ui/src/*.ts` and `ui/cli/*.ts`. `drEncrypt` (`x.peerEnc === peerEncPub && x.cks`) and `drLevel` (`drSessions(...)[0]`) do not filter retired sessions.
- `ui/src/secretChatTransport.ts`: `serial()` (lines 98-103) uses only a per-page `queues` `Map` (`// shortcut: per page only; two tabs of one identity can still race, add a lock (Web Locks API) if that is ever seen`). `removeSecretChatPeer` (lines 118-123) only updates `removedKey` and `peersKey` without retiring sessions; `readSecretChat` (lines 275-292) logs `drDecrypt` errors and never retires broken sessions; there is no `resetSecretChatSession` helper.
- `ui/src/freenet.ts`: `clearChatRoom` (lines 3074-3082) only sets `freenet_chat_cleared_${roomId}`, appends `chat_clear`, and broadcasts `chat_clear`; no `resetSecretChatSession` method exists. `ui/src/messengerNewChat.ts` opens `deps.onSelectPeer(pk, true)` without resetting/retiring sessions.
- `ui/src/storage.ts`: `SafeStorage.mem` (`getItem`, lines 478-491) serves cached entries from `this.mem` without ever re-reading `window.localStorage` for `radica_secret_*` keys, and `SafeStorage` registers only `pagehide` and `visibilitychange` listeners (no `"storage"` event listener).
- `ui/src/durable.ts`: `SAVE_DELAY_MS = 1500` applies uniformly to every durable write, and `save()` (lines 41-44) drops the entire `durable:<persona>` package when `json.length > MAX_PACKAGE` (`256 * 1024`).
- `delegate/src/lib.rs` & `ui/src/delegate.ts`: Verified `kv_name` (`delegate/src/lib.rs:34-39`) accepts non-empty keys up to 128 bytes composed strictly of ASCII alphanumeric, `:`, or `-` (`MAX_VALUE = 256 * 1024` UTF-8 bytes on `Req::Put`). `ui/src/delegate.ts:168` (`kvKey`) maps `_` to `-`. Therefore `durable:<persona>:<n>` (<= ~77 chars, `[0-9a-f:]` only) is accepted directly with zero Rust delegate or WASM changes.
- Messenger & CLI UI: `ui/src/messengerShell.ts` `#rm-header-menu` lacks `#rm-btn-reset-secret`; `ui/src/messengerChat.ts` `.rm-secret-banner` only shows the `OTHER_DEVICE` notice (no `UNREADABLE` banner or `Reset session` button); `ui/src/messengerDrawer.ts:318` hardcodes `X25519 + AES-256-GCM` in Secret Chat Contact Info instead of `Double Ratchet + ML-KEM-768` and has no reset button; `ui/cli/chat.ts` has no `/reset` command.

## Plan
### Reuse & compatibility
- Extend existing `secretRatchet.ts`, `secretChatTransport.ts`, `storage.ts`, `storageKeys.ts`, `durable.ts`, `freenet.ts`, `chatGlue.ts`, `messengerShell.ts`, `messengerChat.ts`, `messengerDrawer.ts`, and `ui/cli/chat.ts`.
- **No contract, delegate WASM, or wire-format changes**: `secret:v2:` header/AEAD format, `log-contract`, `contract`, and `delegate/src/lib.rs` remain unchanged. `durable:<persona>` stays single-entry JSON when `<= 256 KB` (backward compatible with existing nodes and tests).
- **Content moderation (all 3 layers, `AGENTS.md`)**: No new UGC surface is introduced. Secret Chats retain Layer 1 (`okToPublish` in `chatGlue.ts`, `analyzeImageFile`/`checkUploadImage` in `chatMedia.ts`, `maskProfanity` in `messengerChat.ts` and `ui/cli/chat.ts`), Layer 2 (`blockedBy` / `isHiddenAuthor` / `isPeerBlocked` across `freenet.ts`, `secretChatTransport.ts`, `messengerChat.ts`, `ui/cli/chat.ts`), and Layer 3 (**Block contact** / **Unblock**, **Clear**, **Remove from recent chats**, `/block`, `/clear`, `/delete`).
- **New/updated `CONTEXT.md` terms**: Updated **Secret Chat session (v2)** (`retired?: boolean`, `radica_secret_failed_<me>`, `withCrossTabLock`, `SafeStorage` cross-tab sync) and **Durable key** (`durable:<persona>:<n>`, `_more`, 100 ms fast debounce).

### File & design changes by role
1. **`[core-1]` `ui/src/secretRatchet.ts`, `ui/src/secretChatTransport.ts`**:
   - `secretRatchet.ts`:
     - Add `retired?: boolean` to `DrSession`.
     - Add `retireDrSessions(store, me, peer): boolean` (marks all existing sessions for `(me, peer)` `retired: true` and saves when changed) and `peekDrHeaderBase(ciphertext): string | null` (safely extracts `h.b` if valid v2 header). Keep `clearDrSessions` exported for compatibility.
     - Update `drLevel` (`find(x => !x.retired)`) and `drEncrypt` (`find(x => !x.retired && x.peerEnc === peerEncPub && x.cks)`) so retired sessions are ignored and the next send starts a fresh `h.d === h.b` session.
     - Update `saveSession` ordering to keep active (`!retired`) sessions ahead of retired ones before `slice(0, MAX_SESSIONS)`, while `drDecrypt` preserves `found.retired` when decrypting late in-flight packets on a retired session.
   - `secretChatTransport.ts`:
     - Wrap `serial(key, fn)` around `withCrossTabLock(key, fn)` using `navigator.locks.request("radica_dr_" + key, ...)` with a `ran` guard so `SecurityError` (e.g. opaque-origin sandboxed iframes) or missing `navigator.locks` falls back to `fn()` only when `!ran`, while errors thrown inside `fn()` propagate once.
     - Export `resetSecretChatSession(t, me, peer): Promise<void>` running `retireDrSessions(t.store, me, peer)` inside `serial(me + "|" + peer, ...)`.
     - Update `removeSecretChatPeer` to call `retireDrSessions(t.store, me, peer)`.
     - Track seen undecryptable ciphertext tags in `radica_secret_failed_<me>` (capped at 200 entries, keyed by `msg.id -> tagOf(msg.text)` so edits still decrypt). In `readSecretChat`, when an incoming (`msg.sender !== me`) non-`sealedElsewhere` `secret:v2:` message fails `drDecrypt` (excluding `"Secret Chat message already opened"` and messages whose header `base` matches an already-retired session or whose id/tag is already in `radica_secret_failed_<me>`), record the failure and call `retireDrSessions(t.store, me, peer)` immediately inside the chronological loop so any newer `h.d === h.b` message in the same sync establishes a healthy session and a subsequent reply heals both peers.

2. **`[core-2]` `ui/src/storageKeys.ts`, `ui/src/storage.ts`, `ui/src/durable.ts`, `ui/src/freenet.ts`**:
   - `storageKeys.ts`: add `{ prefix: "radica_secret_failed_", sensitive: true, durable: true }`.
   - `storage.ts`:
     - Export `SafeStorage` class (alongside `safeStorage` singleton) and add `handleStorageEvent(e)` wired via `globalThis.addEventListener?.("storage", ...)` to synchronize `this.mem` when another tab mutates or deletes/clears keys (ignoring `FORBIDDEN_PROTO_KEYS`).
     - In `SafeStorage.getItem(key)`, when `key.startsWith("radica_secret_")` and `this.isLocalStorageAvailable()`, read directly from `window.localStorage.getItem(key)` and mirror into `this.mem` (deleting from `this.mem` when `null`) so cross-tab locked ratchet updates are never masked by stale `mem`.
   - `durable.ts`:
     - Export `FAST_SAVE_DELAY_MS = 100` (clamped with `Math.min(delayMs, FAST_SAVE_DELAY_MS)` so unit tests with smaller `delayMs` remain fast) and apply it whenever `radica_secret_sessions*` or `radica_secret_plain_*` changes, without letting later normal writes push an earlier timer outward.
     - Measure chunk size in UTF-8 bytes (`TextEncoder`) against `MAX_PACKAGE` (`256 * 1024`), reserving headroom for `_more`. Prioritize critical security/Secret Chat keys (`radica_secret_sessions*`, `radica_secret_active_ttl_`, `radica_secret_peers_`, `radica_secret_removed_`, `radica_secret_burned_`, `radica_secret_failed_`, `radica_hidden_users`, `radica_trusted_blocklists`, `freenet_room_key_`, `radica_pinned_chats_`) then smallest entries first into chunk 0 (`durable:<persona>`). Spill remaining entries across `durable:<persona>:<n>` (`n >= 1`), write extra chunks before chunk 0 with `_more: extraCount` (omitted when `extraCount === 0`), clear shrunk tail chunks if count decreased, serialize `save()` runs cleanly, and skip any single key exceeding `MAX_PACKAGE` on its own with a warning. On `start(who)`, restore chunk 0 and fetch chunks `1.._more` when `_more > 0`.
   - `freenet.ts`:
     - Import `resetSecretChatSession` from `./secretChatTransport.ts` (drop unused `clearSecretChatSession` import if unused or keep v1 untouched).
     - Add `public async resetSecretChatSession(peerPubkey: string): Promise<void>` (awaits `this.secretReady`, calls `resetSecretChatSession(this.secretTransport, this.me, peerPubkey)`, flushes `durable`, calls `this.notifyListeners()`).
     - Update `clearChatRoom(roomId)` so when `this.me && isSecretRoomId(roomId)` it awaits `this.secretReady` and `resetSecretChatSession(this.secretTransport, this.me, peer)` (and flushes `durable`).
     - Update `removeSecretChatPeer` to flush `durable` and notify listeners; listen for cross-tab `"storage"` events on `radica_secret_` / `freenet_chat_` when `typeof window !== "undefined"` to invalidate `visibleChatCache` and notify listeners.

3. **`[ui-1]` `ui/src/chatGlue.ts`, `ui/src/messengerShell.ts`, `ui/src/messengerChat.ts`, `ui/src/messengerDrawer.ts`, `ui/cli/chat.ts`**:
   - `chatGlue.ts`: add `resetSecretSession(peer)` (confirmation dialog via `confirmDialog`, `await freenet.resetSecretChatSession(peer)`, toast, reselect/refresh thread/drawer/inbox) and pass `onResetSecretSession` in `MessengerDeps`.
   - `messengerShell.ts`: add `#rm-btn-reset-secret` (`Reset Secret session`) to `#rm-header-menu` (`hidden`/display none by default, using `renderIcon("repeat")`).
   - `messengerChat.ts`: import `UNREADABLE`; add `onResetSecretSession?: (peerPubkey: string) => Promise<void>` to `MessengerDeps`; toggle `#rm-btn-reset-secret` visibility in `renderHeader()` for active non-blocked Secret Chats (`pk !== me`); show an unreadable-message recovery section with **Reset session** (`[data-reset-secret-session]`) inside `.rm-secret-banner` (preserving single root element for `reconcileRows`) when `UNREADABLE` messages exist; handle `[data-reset-secret-session]` clicks in `messagesTrackEl`.
   - `messengerDrawer.ts`: display `Double Ratchet + ML-KEM-768` in Secret Chat Contact Info drawer (`st.isSecret`), render **Reset Secret session** (`[data-reset-secret-session]`) when `st.isSecret && pk !== me`, and handle clicks via `deps.onResetSecretSession`.
   - `ui/cli/chat.ts`: document and implement `/reset` for open Secret Chats (`await freenet.resetSecretChatSession(open.peer)`), and mention `/reset` in `UNREAD_TEXT`.

4. **`[ui-2]` `ui/src/updates.ts`, `ui/index.html`**:
   - `updates.ts`: prepend `2026-12-06` entry explaining cross-tab Secret Chat safety, >256 KB multi-chunk node backup, automatic session recovery on undecryptable messages, and **Reset Secret session** / `/reset`.
   - `index.html`: update `#guide-modal` (`👀 Who sees what` / `🔐 "Sealed for another of your devices"`) with clean HTML (no raw `<input>`, `**`, or backticks per `guide.test.ts`) describing session recovery and **Reset Secret session** / `/reset`.

5. **`[test-1]` `ui/tests/{secretRatchet,secretChatTransport,durable,storage}.test.ts`, `CHANGELOG.md`, `README.md`**:
   - Add unit tests for `retireDrSessions` & late in-flight decrypts, `resetSecretChatSession`, `removeSecretChatPeer` retirement, auto-retire on fresh undecryptable incoming messages (and exclusions for `OTHER_DEVICE`, `"Secret Chat message already opened"`, and already-failed messages), cross-tab `navigator.locks` & `SecurityError` (`!ran`) fallback, multi-chunk `durable:<persona>:<n>` >256 KB & 100 ms fast debounce, and `SafeStorage` `"storage"` event + direct `localStorage` read for `radica_secret_*`.
   - Run `npm test`, `npm run build`, `npm run cli:build` in `ui/`, update `CHANGELOG.md` and `README.md`, and mark task + `ISSUES.md` `🟢 DONE`.

## Tasks
- [x] [core-1] Add `DrSession.retired`, `retireDrSessions`, `peekDrHeaderBase`, and active-session filtering/sorting in `ui/src/secretRatchet.ts`; add `withCrossTabLock`, `resetSecretChatSession`, retirement on `removeSecretChatPeer`, and auto-retire on fresh undecryptable incoming messages (excluding `OTHER_DEVICE`, already-opened, and seen-failed tags) in `ui/src/secretChatTransport.ts`.
- [x] [core-2] (after: core-1) Register `radica_secret_failed_` in `ui/src/storageKeys.ts`; add cross-tab `"storage"` sync and direct `localStorage` reads for `radica_secret_*` in `ui/src/storage.ts`; implement >256 KB multi-chunk `durable:<persona>:<n>` (`_more`) and 100 ms fast debounce in `ui/src/durable.ts`; wire `resetSecretChatSession`, Secret Chat `clearChatRoom` reset, `durable.flush()`, and cross-tab cache invalidation in `ui/src/freenet.ts`.
- [x] [ui-1] (after: core-2) Add `onResetSecretSession` in `ui/src/chatGlue.ts`, `#rm-btn-reset-secret` in `ui/src/messengerShell.ts`, unreadable-banner `Reset session` button and header action in `ui/src/messengerChat.ts`, `Double Ratchet + ML-KEM-768` label and `Reset Secret session` button in `ui/src/messengerDrawer.ts`, and `/reset` in `ui/cli/chat.ts`.
- [x] [ui-2] Prepend `2026-12-06` Secret Chat recovery & durability update in `ui/src/updates.ts` and document session recovery/reset in `ui/index.html` (`#guide-modal`).
- [x] [test-1] (after: core-1, core-2, ui-1, ui-2) Add unit tests in `ui/tests/secretRatchet.test.ts`, `ui/tests/secretChatTransport.test.ts`, `ui/tests/durable.test.ts`, and `ui/tests/storage.test.ts`; run `npm test`, `npm run build`, and `npm run cli:build`; update `CHANGELOG.md` and `README.md`; close spec and `ISSUES.md`.
