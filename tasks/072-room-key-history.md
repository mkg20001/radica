# TASK-072: Group history unreadable after a kick or bridge removal

## Context & Goal
Bug (2026-12-08). In a native group, after **Remove bridge** (also kicking a member, or turning the Gardener off) every message sent before it shows `[Encrypted room message - unable to decrypt]`. The kick rotates the room key (`kickMemberFromPrivateRoom`, `ui/src/privateRooms.ts`), and messages are decrypted only with the current key (`ui/src/freenet.ts` `sym:` branch, `getPrivateRoomKey`). Earlier sealed copies of the key (in earlier `private_room` / `room_kick` / `room_join` / `room_bridge` entries of `room/<id>`) are never tried.

## Requirements
1. A member reads messages sent under any earlier room key they held: when the current key fails, try the past keys recovered from the room log copies sealed for them (each with the sealer that entry used). Recovered keys are cached; no repeated work per message.
2. A kicked member still gains nothing new: only keys that were sealed to the reader are used; messages after their kick stay unreadable to them.
3. Applies to existing groups with no migration or new entry (the old copies are already in the log). Other places using the room key (name, description, media, mentions, `main.ts:8407`) are fixed if they show the same failure on old content.
4. Regression test: rotate the key via kick, old message decrypts with the past key, a kicked member cannot read post-kick messages.
5. `updates.ts`, `CHANGELOG.md`.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
Spec holds. Reproduced with a throwaway test on the `privateRooms.test.ts` harness: Alice creates a room with Bob and Carol, sends "before kick", kicks Bob; `getPrivateRoomChatMessages(carol, room)` returns `[ '[Encrypted room message - unable to decrypt]' ]` (same for Alice). Cause as stated: `getPrivateRoomKey` opens only the copy in the current `encrypted_keys`, and both readers (`PrivateRoomManager.getPrivateRoomChatMessages`, `FreenetClient.decryptChatMessage` `sym:` branch, used by inbox previews) try only that key.

Other room-key users:
- Name, description: re-sealed with the new key by every kick (`room_kick.name_encrypted` / `description_encrypted`). Not affected.
- Media, mentions: no separate room-key ciphertext; mentions/notifications go through `getPrivateRoomChatMessages`. Fixed by the same change.
- `main.ts:8407` (`inviteLinkOf`) and `editChatMessage` (`freenet.ts:3107`) must use the current key. Not affected.
- `kickMemberFromPrivateRoom` `legacyProvenJoiners`: proves a legacy joiner by decrypting their old `sym:` messages with the current key only, so after a first rotation a legacy joiner whose messages predate it is dropped at the next kick. Same failure: fixed here.
- Out of scope: the Gardener bot (`attester/src/roomCrypto.js`) reads only new messages; the bridges read only new messages.

**How much history is recoverable.** The `log-contract` never compacts `room/<id>`: key-carrying entries (`private_room`, `room_join`, `room_kick`, `room_bridge`, `room_gardener`) are not state-slotted (`STATE_SUBJECT`, `logfold.ts`), so every descriptor republish or kick is its own entry. The only loss is the count cap: `room/` is a chat log (`kind().evicts`, `log-contract/src/lib.rs`) and its name has no 64-hex owner segment, so past `MAX_ENTRIES` = 10,000 entries the oldest go first (legacy v1 first), the creator's own included. So: every past key that was sealed to the reader is recoverable while the entry carrying it is among the room's newest 10,000 entries (or still in this device's local copy of the log). A key's copy always precedes the messages it seals, so in practice eviction takes the messages of an old epoch along with (after) its key; only messages of the oldest surviving epoch in a room past 10,000 entries, or ones kept in local `freenet_chat_<id>` longer than the log, can stay unreadable. Keys never sealed to the reader stay closed by design: a member invited or link-joined after a rotation does not read the epochs before it (Req. 2).

## Plan
Smallest design: no new entry, no wire change, no migration. Old records stay readable as they are; the fix only reads more of them.

1. **`shared/roomFold.js`**: `foldRoom` takes an optional `opts.onStep(room)`, called after every entry the fold applied (end of the loop body; the `continue`s for unauthorized kicks/bridges/gardeners skip it). That way past copies come only from entries the fold already trusts (creator descriptors, own `room_join`, kicks by creator/moderator, ...), no second set of trust rules. Attester callers pass nothing: unchanged. `shared/roomFold.d.ts`: add `onStep?: (room: PrivateRoom) => void` to `FoldRoomOptions`. `ui/src/logfold.ts` `foldRoom(entries, roomId, onStep?)` forwards it.
2. **`ui/src/privateRooms.ts`**:
   - Extract the 4-sealer try from `getPrivateRoomKey` into `private openCopy(identity, room, copy)` (`keys_enc_pub`, `gardener_enc_pub`, `creator_enc_pub || creator`, `identity.encPub`); `getPrivateRoomKey` keeps its cache and calls it.
   - `public pastRoomKeys(identity, room): Promise<Uint8Array[]>`: runs `foldRoom(logEntries("room/<id>"), id, onStep)`; `onStep` snapshots `{copy: encrypted_keys[me], keys_enc_pub, gardener_enc_pub, creator_enc_pub, creator}` deduped on that tuple; opens each with `openCopy`, dedupes keys by hex. Cached in `Map<roomId, { entries: LogEntry[]; keys: Promise<Uint8Array[]> }>` keyed on the `logEntries` array identity (LogStore returns the same array until the raw log changes), so N messages cost one scan. Cleared for the room in `leavePrivateRoom`.
   - `public decryptRoomText(identity, room, text): Promise<string>`: current key first, then each past key; returns the first result not starting with `[Encrypted room message`, else the placeholder.
   - `getPrivateRoomChatMessages` uses `decryptRoomText` inside the existing `plain(...)` call (same cache key); `kickMemberFromPrivateRoom` `legacyProvenJoiners` uses it too.
3. **`ui/src/freenet.ts`** `decryptChatMessage` `sym:` branch: `this.privateRooms.decryptRoomText(...)` inside the same `plain(...)`.

Req. 2 holds by construction: a key is opened only from a copy sealed (X25519) to the reader's key; `room_kick` drops the target from `encrypted_keys`, so no post-kick copy exists for them.

Data shape / signed messages: none changed. `legacy.ts`: nothing to add.
Moderation: no new user content or surface; old messages become readable in the existing thread, which already applies all 3 layers (`isRoomMessageHidden`, Report, Hide Author in `chatGlue.ts`). Nothing to add.
Docs: `updates.ts` entry; no `#guide-modal` change (no new capability); `CHANGELOG.md` fix line; no README change. `CONTEXT.md`: **Past room keys** (added).

## Tasks
- [x] [core] core-1: `shared/roomFold.js` `opts.onStep?.(room)` after each applied entry; `shared/roomFold.d.ts` option; `ui/src/logfold.ts` `foldRoom` forwards an optional `onStep`.
- [x] [core] core-2 (after: core-1): `ui/src/privateRooms.ts` `openCopy`, `pastRoomKeys` (cached on the entries array), `decryptRoomText`; use it in `getPrivateRoomChatMessages` and `legacyProvenJoiners`; drop the cache in `leavePrivateRoom`. `ui/src/freenet.ts` `decryptChatMessage` `sym:` branch calls `privateRooms.decryptRoomText`.
- [x] [ui] ui-1: `ui/src/updates.ts` entry (2026-12-08): group messages sent before a member, bridge or the Gardener was removed are readable again, by everyone who was in the group then; nothing to do. No `#guide-modal` change.
- [x] [test] test-1 (after: core-2, ui-1): `ui/tests/privateRooms.test.ts` regression: create room (Bob invited, Carol via link), Alice and Carol post, kick Bob (by creator) then a second kick by a moderator; Alice and Carol read every pre-kick message via `getPrivateRoomChatMessages`; Bob with his pre-kick room copy cannot read a post-kick message (`decryptRoomText` returns the placeholder) but still reads pre-kick ones; a forged `room_kick` by a non-moderator sealing a key to Carol is ignored (its message stays unreadable). `ui/tests/logfold.test.ts`: `onStep` not called for a rejected kick. Run `npm test`, `npm run build`; add the `CHANGELOG.md` fix line; close the spec and the `ISSUES.md` row.
