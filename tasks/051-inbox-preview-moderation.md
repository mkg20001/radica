# TASK-051: Messenger inbox previews ignore room moderation (layer 2)

## Context & Goal
TASK-050 reality check: the conversation list (inbox) preview line of a group / channel does not apply `isRoomMessageHidden` (hidden / blocked authors, curator-reported `<sender>:<msgId>`, AI-held targets), while the open thread does (`chatGlue.ts` `selectPrivateRoom`, and `deps.isRoomContentHidden`). So a hidden author's last message can still show as a room's preview text. Moderation layer 2 gap (AGENTS.md).

Inbox code: `ui/src/messengerChat.ts` (`buildUnifiedConversations`, `hydrateClosedPreviews`, preview cache `radica_preview_<roomId>`, `storedRoomMeta`). TASK-050 PR 4 (move to `messengerInbox.ts`) has not shipped: fix in place.

## Requirements
- Reproduce first (bug fix = spec): a failing unit test (or e2e) showing a private room whose last message is from a hidden author / reported / AI-held target yields that text as the inbox preview.
- Preview of a private room (group / channel / River) skips messages `isRoomMessageHidden` would hide, the same rule as the thread: shows the previous visible message, or a neutral placeholder when none is known. Reuse `deps.isRoomContentHidden` / `isRoomMessageHidden`; no new policy.
- The reader's own messages stay visible to them (`me`).
- Covers every preview source: cached preview (`radica_preview_*`, also entries cached before an author was hidden), stored raw meta, `hydrateClosedPreviews` (River and non-River paths).
- Hiding / unhiding an author or a new hold refreshes the preview on the next inbox refresh (no stale text).
- Test fails before, passes after. `npm test`, `npm run build`, e2e (`moderation.spec.ts`, `chat-modals.spec.ts` at least), `graphify update .`.
- `updates.ts` + `CHANGELOG.md` fix entry. No guide entry (no new capability).

## Status
🟢 DONE (2026-12-03)

## Reality check (2026-12-03)
Real, reproduced from the code (no prior fix in `git log` / `updates.ts`). All paths in `ui/src/messengerChat.ts` unless noted.

- **Render, cached preview** (priv branch of `buildUnifiedConversations`, 746-791): `getCachedPreview(r.id)` (189-203) is shown whenever `cached.timestamp >= meta.lastTs` (761-764), with sender name, and **no moderation check**. Leaks every cache entry written before the author was hidden / the message reported / held (`radica_preview_<roomId>` persists across reloads).
- **Hydrate, non-River** (`hydrateClosedPreviews` 905-985, branch 953-977): takes `freenet.visibleChat(roomId)` last, decrypts it (`decryptChatMessage` opens `sym:` for native rooms, `freenet.ts` ~2763) and caches it. **No moderation filter at all**: a hidden author's last message becomes the preview. Direct leak.
- **Hydrate, River** (935-952): filters only `deps.isPeerBlocked` (= `isHiddenAuthor`, `main.ts:606`). Curator-reported `<sender>:<msgId>` and AI-held targets leak.
- `shouldHydratePreview` (`messengerLogic.ts:14`) hydrates `dm` and `priv` (skips `comm`, `secret`, the open room, an unchanged stamp), so both branches above run for closed rooms.
- **Open room** (726-740): caches the last of `st.shownMessages`, which for a private room is already filtered (`chatGlue.ts:303`). Correct at write time, but the entry is never re-checked later.
- **Stored meta** (765-770, `storedRoomMeta` 686-694 / `roomMetaOf` `messengerLogic.ts:128`): for native rooms the stored text is `sym:` ciphertext, so it renders "Encrypted message…" with no sender: no leak today. Only legacy plaintext would leak; `RoomMeta` has no message id, so reports/holds cannot be checked there.
- `PreviewItem` (`messengerLogic.ts:4`) has no message id: a cached entry can be checked by author only.
- Second-order bug: `shouldUpdateCachedPreview` refuses an older `next`, so once a hidden newer message is cached, a hydrate that picks the previous visible message cannot replace it. And a preview older than `meta.lastTs` falls to the meta path ("Encrypted message…"). Both need handling.
- **Refresh**: hiding from the thread (`hideChatAuthor`) and reporting (`reportChatMessage`) call `rerenderChat` -> `selectPrivateRoom` -> `refreshInbox` (`chatGlue.ts:197-207, 309`). Unhide (Blocklists, `main.ts:1828`) and new AI holds do not refresh the inbox; they show on the next refresh (opening Messenger, any new message). Since the fix checks the policy at render time, that is enough. `hydratedStamp` (212) is in memory only and must be dropped when a cached preview turns out unusable, otherwise hydrate never re-runs until a new message arrives.

## Plan
Reuse `deps.isRoomContentHidden(room, author, id)` (`messengerChat.ts:149`, wired in `chatGlue.ts:720` to `isRoomMessageHidden`, `bridge.ts:25`; already exempts `me`). No new policy, no wire-format change: `PreviewItem.id` and `RoomMeta.lastId` are optional local fields; old `radica_preview_*` entries without `id` are checked by author (`id ?? ""` never matches a report target), so they stay readable.

`ui/src/messengerLogic.ts` (pure, node-testable):
- `PreviewItem` + `id?: string`; `RoomMeta` + `lastId: string` (`roomMetaOf` fills it from `last.id`, `""` in `none`).
- `lastVisibleMessage<T extends { id: string; sender: string }>(msgs: T[], hidden: (m: T) => boolean): T | undefined` — walks back past hidden ones.
- `cachedPreviewUsable(cached: PreviewItem | undefined, meta: RoomMeta, hidden: (sender: string, id: string) => boolean): boolean` — false if none or `hidden(cached.sender, cached.id ?? "")`; true if `cached.timestamp >= meta.lastTs`; otherwise true only while the stored last is itself hidden (`meta.lastId && hidden(meta.lastSender, meta.lastId)`), i.e. the cache is the previous visible message. An older cache whose newer stored message is now visible (unhide) is stale -> false.
  shortcut: unhiding a message that sits between the cached preview and a still-hidden last one is not detected until reload or a new message; upgrade with a moderation-state stamp if it matters.

`ui/src/messengerChat.ts` (priv rooms only; DM / Secret branches unchanged):
- `const hiddenIn = (r: PrivateRoom) => (sender: string, id: string) => deps.isRoomContentHidden?.(r, sender, id) ?? false;`
- Open-room cache write (729-734): add `id: last.id`.
- Priv render branch: `if (cached && !cachedPreviewUsable(cached, meta, hide))` -> evict (`previewCache.delete`, `safeStorage.removeItem("radica_preview_"+id)`) and `hydratedStamp.delete(r.id)` so the next hydrate re-picks. Use the cache when usable (replaces `cached.timestamp >= meta.lastTs`). Meta path: if `meta.lastId && hide(meta.lastSender, meta.lastId)` -> placeholder **`Hidden message`** (previewMine false), else as today. `lastTs` for sorting unchanged.
- Hydrate River path: replace the `isPeerBlocked` filter's `msgs[msgs.length-1]` with `lastVisibleMessage(msgs, (m) => isPeerBlocked(m.sender) || hide(m.sender, m.id))`.
- Hydrate non-River path: for `c.type === "priv" && c.privateRoom`, `rawLast = lastVisibleMessage(visible, (m) => hide(m.sender, m.id))` (check before decrypting: sender and id are clear); DMs keep `visible[visible.length-1]`.
- Both hydrate paths: none visible -> evict cache if present (`changed = true`), keep `hydratedStamp` set (no loop). Cache writes add `id: last.id`. Because a hidden cache was already evicted at render, `shouldUpdateCachedPreview` no longer blocks the older visible message.

Moderation layers: layer 2 is this fix. Layer 1 unchanged (`formatPreviewLine` masks relay lines). Layer 3 unchanged (Report / Hide Author already in the thread and drawer). No user-generated content added.

`CONTEXT.md`: new term **Inbox preview** (added by the architect).
Docs: `updates.ts` + `CHANGELOG.md` fix entry; no `#guide-modal`, no README (no new capability).
Note: TASK-050 is splitting `messengerChat.ts`; this fix lands in place, the split moves it later.

## Tasks
- [x] [core] core-1: `ui/src/messengerLogic.ts`: `PreviewItem.id?`, `RoomMeta.lastId` in `roomMetaOf`, `lastVisibleMessage`, `cachedPreviewUsable` (JSDoc one line each, shortcut comment as in Plan). Re-export the two helpers from `messengerChat.ts` line 20 only if the tests need it (they import from `messengerLogic.ts`, so no).
- [x] [core] core-2 (after: core-1): `ui/src/messengerChat.ts`: `hiddenIn`, open-room cache `id`, priv render guard + eviction + `hydratedStamp.delete`, `Hidden message` meta placeholder, River and non-River hydrate via `lastVisibleMessage`, evict when none visible, `id` on cache writes.
- [x] [ui] ui-1: `ui/src/updates.ts`: entry at top, date `2026-12-03`: "Messenger: conversation previews now hide what the thread hides (hidden authors, reported or held messages); they show the last message you can see, or Hidden message." No other files.
- [x] [test] test-1 (after: core-1): `ui/tests/inboxPreviewModeration.test.ts` (fails before: helpers and `lastId` do not exist): `roomMetaOf` returns `lastId`; `lastVisibleMessage` skips trailing hidden, returns undefined when all hidden, keeps `me` via a predicate built on `isRoomMessageHidden` (`bridge.ts`) with a fake policy (hidden author, reported `<sender>:<id>`, held set); `cachedPreviewUsable`: hidden author cache -> false, reported/held id -> false, old entry without `id` by hidden author -> false, own message -> true, older cache while stored last hidden -> true, older cache after unhide -> false, newer clean cache -> true.
  > note (builder): `RoomMeta` gained `lastId`, so the existing deepEqual in `ui/tests/messengerChat.test.ts:298` ("roomMetaOf: a cleared chat...") now fails on the extra `lastId: 'msg_opt_2'` (and `lastId: ""` for the none case); update its expected objects. `roomCryptoInterop.test.ts` / `sharedProtocol.test.ts` fail only because `attester/node_modules` is not installed (`@noble/ed25519` missing), unrelated.
  > done (tester): fail-before, with `ui/src/messengerLogic.ts` + `messengerChat.ts` stashed: `SyntaxError: The requested module '../src/messengerLogic.ts' does not provide an export named 'cachedPreviewUsable'` (pass 0, fail 1). After: 6/6 pass; `messengerChat.test.ts` roomMetaOf expectations gain `lastId`.
- [x] [test] test-2 (after: core-2, ui-1): `npm test`, `npm run build`, e2e `moderation.spec.ts`, `chat-modals.spec.ts`, `mobile.spec.ts` (inbox rows), `graphify update .`; `CHANGELOG.md` fix entry; tick tasks, set status, update `ISSUES.md` row.
  > done (tester): `npm test` 773/773 pass (after `npm ci` in `attester/`); `npm run build` OK; e2e moderation + chat-modals + mobile 18/18 pass; `graphify` not installed here, `graphify update .` not run.

> merge (2026-12-03): TASK-050 PR 4 moved the inbox to `ui/src/messengerInbox.ts`; the core-2 changes were re-applied there unchanged (`messengerChat.ts` takes master). `npm test` 776/776, `npm run build` ok, e2e moderation/chat-modals/mobile 18/18.
