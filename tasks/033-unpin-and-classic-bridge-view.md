# TASK-033: Unpin does not stick; classic layout shows raw bridge relay lines

## Context & Goal
Two bugs reported by the maintainer on 2026-11-30, with screenshots, in the bridged group "Radica" (classic chat layout, `rv-*`, desktop):
1. **Unpin does not stick.** The pinned-message bar shows the bridge's announcement. The maintainer unpins it and it stays pinned (or comes back). The architect must reproduce and find the cause. Pin state is a signed `room_pin` event in `room/<id>`, handled in `shared/roomFold.js`: creator/mods only, and an empty `messageId` clears it. Check:
   - what the X in the pinned bar and the message-menu "Unpin" actually do: a local hide, or a `room_pin` with an empty id;
   - whether the merge with broadcast or descriptor state brings `pinned_message_id` back;
   - whether the pinned bar ignores the cleared state;
   - whether local pins (desktop native storage, TASK on pins) clash with room pins.
2. **Classic layout bridge view.** Relay messages appear raw (`[Matrix] scobru: Hello…`) with the bridge's avatar, the bridge member appears as `@BZWoyB…btSX5h` in "joined" lines and in the pinned bar, and the system announcement has no proper sender. The Messenger layout already uses `bridgedView` / `bridgeDisplayName` (TASK-026/030). The classic layout must match: sender name from the relay, a "via Matrix" label, and "Matrix bridge" for the bridge key in joined lines and pinned bar. Masking and Report already exist in classic per TASK-026; keep them.

## Reality check (2026-11-30)

### Bug 1: unpin does not stick (reproduced by reading the code)
Both the pinned-bar X (`#rm-pinned-unpin-btn`, `messengerChat.ts`) and the message "Unpin" (`data-pin-msg`, `data-pinned="1"`) call `deps.onPinMessage(roomId, null)` -> `freenet.setRoomPinnedMessage` -> `PrivateRoomManager.setRoomPinnedMessage`. Neither is a local hide: both append a signed `room_pin {messageId: ""}` to `room/<id>`. The fold (`shared/roomFold.js`) clears the pin correctly on that entry (`logfold.test.ts` already covers it). The pin comes back for two reasons:

1. **Local unpin is a no-op (`ui/src/privateRooms.ts`).** `setRoomPinnedMessage` sets `room.pinned_message_id = undefined` and writes it through `mergeRemotePrivateRooms`, which reads `undefined` as "field absent" and keeps `existing.pinned_message_id`. `mergeFoldedRoom` has the same rule, so when the fold says "no pin" (`undefined`), the stale local pin is kept too. Nothing can ever clear the local pin. The bar reads `getRoomPinnedMessageId`, so it stays.
2. **Stale descriptors and broadcasts re-pin.** `pinned_message_id` rides inside the `PrivateRoom` object. The descriptor branch of `foldRoom` (`private_room` / `room_invite` by the creator) does `room = structuredClone(b.room)`, so every descriptor the creator republishes (add bridge, add member, kick, rename, avatar) carries the creator's local pin. After cause 1, that local pin is always stale, so the next descriptor after an unpin re-pins the room for everyone. `mergeRemotePrivateRooms` (live `private_room` broadcasts, `room_invite` entries replayed from `inbox/<me>`) does `{...existing, ...room}` and also restores the pin from any stale copy.

Steps: creator pins message M (bar shows M) -> X in the bar -> toast "Message unpinned", but `getRoomPinnedMessageId` still returns M, so the bar stays. Even if a fresh device folds the log, the next creator descriptor (for example `addBridgeToPrivateRoom`, which republishes `private_room` with the room object) brings M back.

Failing test sketch (privateRooms harness, `ui/tests/privateRooms.test.ts`):
```ts
const alice = makeIdentity(2); const h = makeRoomHarness(alice);
const room = { id: "privroom_p", creator: alice.pubkey, name_encrypted: "n", members: [alice.pubkey], encrypted_keys: {}, created_at: 1, sig: "", pinned_message_id: "m1" };
h.mgr.mergeFoldedRoom("privroom_p", room);
await h.mgr.setRoomPinnedMessage(alice, "privroom_p", null);
assert.equal(h.mgr.getRoomPinnedMessageId("privroom_p"), null);           // today: "m1"
h.mgr.mergeFoldedRoom("privroom_p", { ...room, pinned_message_id: undefined });
assert.equal(h.mgr.getRoomPinnedMessageId("privroom_p"), null);           // today: "m1"
// fold: room_pin "" then a creator descriptor that still has the old pin
foldRoom([desc(room), pin("m1"), pin(""), desc(room /* pinned_message_id: "m1" */)], "privroom_p").pinned_message_id; // today: "m1", want undefined
```
Local pins do not clash: the conversation pin (`radica_pinned_chats_<me>`) is a different feature, and `freenet_pin_<roomId>` is written only for non-`privroom_` rooms. However `getRoomPinnedMessageId` falls back to `freenet_pin_<id>` for a `privroom_` room with no pin. That is harmless today, but it should not happen.
Side finding: the pinned-bar X is shown to everyone, but only the creator and moderators may unpin. A plain member gets the error toast "Could not pin message: Only the room creator...".
Legacy: `room_pin` and `pinned_message_id` shipped in the same commit (392978f), and every pin was always logged as `room_pin`. So a fold that ignores the descriptor's `pinned_message_id` loses no real pin. No `legacy.ts` change.

### Bug 2: "classic layout" bridge view: the Classic view is retired
- `currentChatLayout()` (`ui/src/main.ts`) always returns `"messenger"` ("the Classic view is retired ... its code goes next"). `updates.ts` says the same (2026-11-10: "Chat: the Classic view is retired"). The Classic `renderChatMessage` (`rv-*`) is dead code. It also already parses relays ("via Matrix", masked name, Report / Hide bridge, TASK-026 ui-2). Building Classic parity therefore changes nothing the maintainer can see. `CONTEXT.md` "Both chat views stay" is stale. This plan corrects it and plans no Classic work.
- **Real gaps, in Messenger (`ui/src/messengerChat.ts`):**
  - The join system row builds its names with `deps.getAuthorDisplayName(pk)`, so the bridge's own `room_join` shows as `@BZWoyB…`.
  - The pinned-bar author uses `deps.getAuthorDisplayName(pMsg.sender)` for a non-relay line. The bridge announcement is not a relay line, so it also shows `@…`.
  - Both must go through `bridgeDisplayName`.
- **Raw relay lines in Messenger:** not reproduced. Messenger already parses a relay line when `room.bridges` holds the sender (`relayOf` -> `maskedRelay` -> `bridgedView`), and I found no fold path that drops `bridges` (descriptor republish, the bridge's own `room_join` and kicks all keep it). The screenshot looks like a device whose local room has no `bridges`: raw text, bridge avatar, `@…` sender, all at once. That points to an older published build (before TASK-026 ui), or a local room that was never folded. **Question for the maintainer:** which build was it, and does the group's Info show the `🌉 Bridged` badge or the "Matrix bridge" member row? If the badge is missing, `room.bridges` is empty on that device, which would be a separate bug. test-2 below pins down the fold sequence the bridge produces, to rule out a fold cause.
- **Schedule:** TASK-032 is still in flight on the same files. Its core work (`shared/roomFold.js`, `ui/src/privateRooms.ts`, `ui/src/types.ts`, `ui/src/freenet.ts`) is uncommitted, and its ui-1/ui-2 (`messengerChat.ts`, `main.ts`) are taken. Every TASK-033 code task starts only after TASK-032 has merged.

## Requirements
1. Reproduce bug 1, with steps or a failing test, then fix the root cause in shared code.
2. Classic layout parity with Messenger for bridged groups:
   - relay text parsed;
   - the Matrix sender's name, plus a "via Matrix" label;
   - no profile link for bridge senders (TASK-031 rule);
   - "Matrix bridge" for the bridge key in system/joined lines and the pinned-bar author, in both layouts.
3. No change for non-bridged groups.
4. Tests: fold or helper tests for the unpin fix in `ui/tests/`; `npm test`, `npm run build`; CHANGELOG fix entry.

## Status
🟢 DONE (2026-11-30)

## Plan

### Data / signed messages
No new message and no wire change. `room_pin {roomId, messageId}` (`""` clears) stays the only source of a group's pin. What changes is who may set `pinned_message_id`:
- `shared/roomFold.js` `foldRoom`: keep a separate `let pin` (like `info` for TASK-032). The descriptor branch deletes `room.pinned_message_id` from the clone. `room_pin` by the creator or a moderator sets `pin` (`""` -> undefined). At the end: `if (pin) room.pinned_message_id = pin; else delete room.pinned_message_id`. The attester and the bridge share this fold and do not read the pin, so they are unaffected.
- `shared/roomFold.d.ts`: no change (the field is already on `PrivateRoom`).

### Manager (`ui/src/privateRooms.ts`)
- `mergeFoldedRoom`: `pinned_message_id: room.pinned_message_id` (the fold is authoritative, like `bridges` and TASK-032's `description`).
- `mergeRemotePrivateRooms`: keep `existing.pinned_message_id` and ignore the incoming one (broadcasts and invites are untrusted copies, like `bridges`). A new room enters without a pin (`const { bridges, pinned_message_id, ...rest }`). Its fold follows (`roomsToRefresh`).
- `setRoomPinnedMessage` (privroom branch): keep the creator/mod check, then write the pin straight onto the stored room: `writeRooms(list.map(r => r.id === roomId ? { ...r, pinned_message_id: cleanId } : r))` + `saveRoomsToNode()`. Drop the `private_room` broadcast, which receivers now ignore for pins. Keep the `room_pin` log append.
- `getRoomPinnedMessageId`: for `privroom_` return `room?.pinned_message_id ?? null`, with no `freenet_pin_` fallback.
- `ui/src/freenet.ts` and `ui/src/types.ts`: no change.

### UI (`ui/src/messengerChat.ts`)
- The join row names go through `bridgeDisplayName(st.privateRoom, pk, deps.getAuthorDisplayName(pk))`. Use the same mapping in the join branch of Classic `renderChatMessage` in `main.ts` only if that is a one-token change. Otherwise leave the dead code alone.
- Pinned-bar author: `pMsg.sender === me ? "You" : pRelay ? pRelay.name : bridgeDisplayName(st.privateRoom, pMsg.sender, deps.getAuthorDisplayName(pMsg.sender))`.
- Show the pinned-bar X only when `canPin` (already computed in the same render): `pinnedUnpinBtn.style.display = canPin ? "" : "none"`.
- No change for non-bridged groups: `bridgeDisplayName` returns the fallback when `room.bridges` is empty.

### Moderation (3 layers)
No new user content. The relay name in the pinned bar is already masked (`relayOf` -> `maskedRelay`). Layer 2 filtering and Report / Hide bridge on bridged bubbles stay as in TASK-026. The pinned bar and join rows only change a label.

### Docs
- `CONTEXT.md`: the term **Room pin**; correct the stale "Both chat views stay" decision.
- `updates.ts`: one fix entry (unpin sticks; bridge named "Matrix bridge" in join lines and the pinned bar).
- `CHANGELOG.md`: fix entry (tester).
- No `#guide-modal` change, no README change.

## Tasks
- [x] [core] core-1 `shared/roomFold.js`: separate `pin` state in `foldRoom`; the descriptor never sets it, the clone drops `pinned_message_id`, `room_pin` by the creator or a moderator sets it, `""` clears it, and it is applied at the end. (after: TASK-032 merged)
- [x] [core] core-2 `ui/src/privateRooms.ts`: `mergeFoldedRoom` takes the pin from the fold; `mergeRemotePrivateRooms` keeps the existing pin and drops the incoming one (a new room too); `setRoomPinnedMessage` writes the pin directly, without the `private_room` broadcast; `getRoomPinnedMessageId` has no `freenet_pin_` fallback for `privroom_`. (after: core-1, TASK-032 merged)
- [x] [ui] ui-1 `ui/src/messengerChat.ts`: `bridgeDisplayName` for the join row names and the pinned-bar author; show the pinned-bar X only when `canPin`. (after: TASK-032 ui-1 merged; does not depend on core)
- [x] [ui] ui-2 `ui/src/updates.ts`: 2026-11-30 fix entry (unpin sticks for everyone; the bridge shows as "Matrix bridge" in join lines and the pinned bar). (after: ui-1)
- [x] [test] test-1 `ui/tests/roomPin.test.ts`:
  - fold: `room_pin ""` after a pin clears it;
  - a later creator descriptor carrying the old `pinned_message_id` does not re-pin;
  - a descriptor alone never pins;
  - a stranger's `room_pin` is ignored;
  - manager (privateRooms harness): pin -> unpin gives `null`;
  - `mergeFoldedRoom` with no pin clears a stale local pin;
  - `mergeRemotePrivateRooms` with a stale pin does not restore it;
  - a `freenet_pin_<privroom>` key is ignored.
  (after: core-2)
- [x] [test] test-2 `ui/tests/roomBridge.test.ts`: fold the exact sequence the bridge produces. Creator descriptor with the bridge, then `room_bridge`, then the bridge's own `room_join` (key_proof), then the announcement, then a later creator republish without `bridges`, then a kick of another member. `room.bridges` must still hold the bridge key, and `bridgedView` must parse `[Matrix] scobru: Hello` from it. (after: TASK-032 merged)
- [x] [test] test-3 `npm test`, `npm run build`, `graphify update .`. Check the 3 moderation layers are unchanged, the `CONTEXT.md` term, the `CHANGELOG.md` fix entry and the `updates.ts` entry. Then close the spec and its `ISSUES.md` row. (after: all)
  > tester 2026-11-30: ui `npm test` 752/752, `npm run build` ok, attester `start.test` 9/9, bridge-matrix 50/50. `graphify` is not installed here, so it was not run. The 3 moderation layers are unchanged: no new content, only labels.
