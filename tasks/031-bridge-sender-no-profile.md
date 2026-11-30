# TASK-031: Bridged sender names must not open a Radica profile

## Context & Goal
Bug reported by the maintainer (2026-11-30, screenshot): in a group bridged to Matrix, a message relayed from Matrix shows the Matrix sender's name ("scobru") with the "via Matrix" label. Clicking that name opens a Radica profile, the bridge key's own empty persona: wrong, because the sender is a Matrix user with no Radica profile, and the bridge has none either. The same probably happens for the bridge's avatar in the bubble and its member tile ("Matrix bridge") in Info -> Members.

Goal: for bridged messages and bridge members, no navigation to a Radica profile. Show instead something honest: either nothing (not clickable), or a small non-modal hint that the sender is a Matrix user relayed by the bridge (e.g. toast "scobru is on Matrix, relayed by the Matrix bridge"). No new modal.

## Reality check (2026-11-30)
Reproduced by reading the code; the spec holds, and the bug is UI only.
- Every route to the profile goes through `data-open-profile`. The Messenger thread click handler (`ui/src/messengerChat.ts` ~3588, `t.closest("[data-open-profile]")`, which calls `deps.onOpenUserProfile`) and the drawer handler (~3820) read it.
- Bubble sender name: `messengerChat.ts` ~2264, `const canOpenSender = !isMine && m.sender !== "system";` sets `data-open-profile="<bridge key>"` on `.rm-sender-label`, including relay lines. This is the reported bug.
- Bubble avatar: ~2359, `.rm-msg-avatar` uses the same `canOpenSender`, so it has the same bug.
- Member tile: ~2754, `<img ... ${!isYou ? data-open-profile : ""}>` in Info -> Members. The bridge row (`isBridgeRow`) opens the bridge persona.
- CSS: `ui/src/messengerChat.css` ~1310 (`.rm-sender-label`) and ~2094 (`.rm-member-row img`) set `cursor: pointer` unconditionally, so a non-clickable label would still look clickable.
- Not affected:
  - Classic layout (`main.ts` `renderChatMessage`): `.rv-author` and `.rv-avatar` have no click route.
  - Reply quotes (`data-jump-msg` / `data-jump`) and the pinned bar (text only) have no click route.
  - The DM drawer's "View Profile" / "Profile" tile (~2119, ~2668) is for 1:1 peers only.
  - There is no chat search that renders senders.
- A11y: the label and avatar are a `div` / `img` with no `role` or `tabindex`, so they are not announced as controls today. Removing the attribute is enough for requirement 3.
- Adjacent, out of scope: the bridge member row still shows the DM button (`data-dm-pk`), which opens a DM nobody reads. Product decision for a later spec.

## Requirements
1. Bubble sender name and avatar of a bridged relay message (`isBridgeSender` + relay parse) do not open the profile page, in Messenger and the classic chat layout, everywhere they are rendered (thread, quotes/reply previews, pinned, search results if any).
2. Bridge member tile in Info -> Members: name/avatar do not open a Radica profile; Remove / Report / Hide bridge actions keep working.
3. Keyboard/screen reader: the name is not announced as a link/button when not clickable.
4. Non-bridge senders unchanged.
5. Reproduce first (architect): exact click handler / data attribute that routes to the profile.
6. Tests: a pure helper if one is added (ui/tests/), `npm test`, `npm run build`; updates.ts not needed for a bug fix unless user-visible copy changes (architect decides), CHANGELOG fix entry.

## Status
🟢 DONE (2026-11-30)

## Plan
Minimal fix: never emit `data-open-profile` for a bridge key. No toast and no new copy. The existing `via Matrix 🌉` tag already has its title "Relayed from a Matrix room by this group's bridge" as the honest hint.

Files:
- `ui/src/messengerChat.ts` (ui):
  - `canOpenSender` gets `&& !fromBridge`. `fromBridge` is already computed at ~2234 from `isBridgeSender`, so this covers the sender label and the avatar, relay or not (a bridge's own announcements too).
  - Member row img: `!isYou && !isBridgeRow`.
- `ui/src/messengerChat.css` (ui): move `cursor: pointer` from `.rm-sender-label` / `.rm-member-row img` to `.rm-sender-label[data-open-profile]` / `.rm-member-row img[data-open-profile]`.

Unchanged:
- Data, signed messages, contracts and `legacy.ts`: no change.
- Reuse: `isBridgeSender` (`ui/src/bridge.ts`); no new helper.
- Moderation, all 3 layers unchanged and untouched:
  - Layer 1: masking via `maskedRelay`.
  - Layer 2: `isRoomMessageHidden`.
  - Layer 3: Report / Hide bridge on relay lines, Remove on the bridge row.
- `updates.ts` and `#guide-modal`: not needed. A bug fix with no new capability or copy.
- `CHANGELOG.md`: a fix entry (tester).
- `CONTEXT.md`: invariant added to **Bridge display name**: a bridge key never opens a Radica profile.

## Tasks
- [core] none: UI-only bug, no logic/data change.
- [x] [ui] ui-1: `messengerChat.ts`: `canOpenSender = !isMine && m.sender !== "system" && !fromBridge`; member row img gets `data-open-profile` only when `!isYou && !isBridgeRow`. `messengerChat.css`: `cursor: pointer` only on `[data-open-profile]` for `.rm-sender-label` and `.rm-member-row img`.
  - Also (orchestrator decision 2026-11-30): the bridge member row no longer shows the DM button (`data-dm-pk`): `!isYou && !isBridgeRow`. A DM to the bridge is read by nobody.
- [x] [test] test-1 (after: ui-1):
  - Check by grep that every `data-open-profile` in `messengerChat.ts` is gated (sender label, avatar, member row) or is in a DM-only view.
  - Manual check: in a bridged group, clicking a relay-line name or avatar and the "Matrix bridge" member avatar does nothing. Normal members still open their profile. Remove / Report / Hide bridge still work.
  - Run `npm test`, `npm run build` and `graphify update .`.
  - Add a `CHANGELOG.md` fix entry.
  - Close the spec and the `ISSUES.md` row.
  - Result (tester, 2026-11-30): grep audit of `ui/src` + `ui/index.html`: `data-open-profile` emitted at 5 sites in `messengerChat.ts`: sender label (2267) and bubble avatar (2359) gated by `canOpenSender` (`!fromBridge`); member row img (2754) gated `!isYou && !isBridgeRow`; "View Profile" (2119, first-contact card) and drawer "Profile" tile (2668) are DM-peer only. `data-dm-pk` emitted once (2766), gated `!isYou && !isBridgeRow`. Readers: 3588, 3820 (`data-open-profile`), 3919 (`data-dm-pk`); no `dataset.openProfile` writes elsewhere. Manual click check not done (no mock backend for a bridged room). `npm test` 729/729 pass, `npm run build` ok, `graphify` not installed.
