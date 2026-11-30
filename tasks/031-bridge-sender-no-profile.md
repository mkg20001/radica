# TASK-031: Bridged sender names must not open a Radica profile

## Context & Goal
Bug reported by the maintainer (2026-11-30, screenshot): in a group bridged to Matrix, a message relayed from Matrix shows the Matrix sender's name ("scobru") with the "via Matrix" label. Clicking that name opens a Radica profile, the bridge key's own empty persona: wrong, because the sender is a Matrix user with no Radica profile, and the bridge has none either. The same probably happens for the bridge's avatar in the bubble and its member tile ("Matrix bridge") in Info -> Members.

Goal: for bridged messages and bridge members, no navigation to a Radica profile. Show instead something honest: either nothing (not clickable), or a small non-modal hint that the sender is a Matrix user relayed by the bridge (e.g. toast "scobru is on Matrix, relayed by the Matrix bridge"). No new modal.

## Requirements
1. Bubble sender name and avatar of a bridged relay message (`isBridgeSender` + relay parse) do not open the profile page, in Messenger and the classic chat layout, everywhere they are rendered (thread, quotes/reply previews, pinned, search results if any).
2. Bridge member tile in Info -> Members: name/avatar do not open a Radica profile; Remove / Report / Hide bridge actions keep working.
3. Keyboard/screen reader: the name is not announced as a link/button when not clickable.
4. Non-bridge senders unchanged.
5. Reproduce first (architect): exact click handler / data attribute that routes to the profile.
6. Tests: a pure helper if one is added (ui/tests/), `npm test`, `npm run build`; updates.ts not needed for a bug fix unless user-visible copy changes (architect decides), CHANGELOG fix entry.

## Status
🔵 TODO
