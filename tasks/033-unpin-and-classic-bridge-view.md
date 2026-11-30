# TASK-033: Unpin does not stick; classic layout shows raw bridge relay lines

## Context & Goal
Two bugs reported by the maintainer on 2026-11-30, with screenshots, in the bridged group "Radica" (classic chat layout, `rv-*`, desktop):
1. **Unpin does not stick.** The pinned-message bar shows the bridge's announcement. The maintainer unpins it and it stays pinned (or comes back). The architect must reproduce and find the cause. Pin state is a signed `room_pin` event in `room/<id>`, handled in `shared/roomFold.js`: creator/mods only, and an empty `messageId` clears it. Check:
   - what the X in the pinned bar and the message-menu "Unpin" actually do: a local hide, or a `room_pin` with an empty id;
   - whether the merge with broadcast or descriptor state brings `pinned_message_id` back;
   - whether the pinned bar ignores the cleared state;
   - whether local pins (desktop native storage, TASK on pins) clash with room pins.
2. **Classic layout bridge view.** Relay messages appear raw (`[Matrix] scobru: Hello…`) with the bridge's avatar, the bridge member appears as `@BZWoyB…btSX5h` in "joined" lines and in the pinned bar, and the system announcement has no proper sender. The Messenger layout already uses `bridgedView` / `bridgeDisplayName` (TASK-026/030). The classic layout must match: sender name from the relay, a "via Matrix" label, and "Matrix bridge" for the bridge key in joined lines and pinned bar. Masking and Report already exist in classic per TASK-026; keep them.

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
🔵 TODO
