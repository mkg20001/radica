# TASK-076: resizable chat sidebar on desktop

## Context & Goal
Like Telegram: in the desktop chat view (Messenger app and wide browser windows) the conversation list can be
dragged narrower or wider, down to an avatar-only rail, and returns to the full rows when widened again.

## Requirements
1. Drag handle between list and thread; width remembered on this device.
2. Below a threshold the list snaps to avatar-only (unread badge still visible, name as tooltip); widening restores
   the normal layout, header, search and filters included.
3. Desktop layout only: phones and narrow windows unchanged.
4. Keyboard accessible handle (arrows), prefer CSS/platform features over new code.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
Nothing shipped. `.rm-inbox` is fixed at `clamp(276px, 32%, 336px)` (min 268, max 356) in `messengerChat.css`.
Single pane is decided by two queries: `@container messenger (max-width: 720px)` and `@media (max-width: 860px)`.
The mini player uses the stage slot in two-pane layout (`chatMedia.ts`), so the avatar rail does not affect it.

## Plan
Files: new `ui/src/sidebarResize.ts`, `storageKeys.ts`, `messengerShell.ts`, `messengerChat.ts`, `messengerChat.css`,
`messengerInbox.ts` (row tooltip), `index.html`, `updates.ts`.

- **Data**: localStorage (`safeStorage`) key `radica_chat_sidebar_w` = width in px, `76` = avatar rail, absent = today's
  CSS default. Registered `{ prefix: "radica_chat_sidebar_w", durable: true }`. No wire or contract change.
- **Width rule**: raw < 200 -> 76; otherwise clamp to 260 .. max(260, min(480, workspaceWidth - 400)).
- **Handle**: `<div class="rm-resizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize conversation list">`
  between `aside.rm-inbox` and `main.rm-stage`, with `aria-valuemin/max/now`. Pointer capture drag. Keys: Left/Right 16px
  (Left at 260 -> rail, Right on rail -> 260), Home -> rail, End -> max. (CSS `resize` is not keyboard accessible.)
  Pointer deltas are divided by the zoom scale (`getBoundingClientRect().width / offsetWidth`).
- **Apply**: set `--rm-inbox-w` and class `rm-compact` on `#rm-workspace`. The stored value is not rewritten when a
  small window clamps it.
- **CSS gate**: handle, width variable and every `.rm-compact` rule live inside
  `@container messenger (min-width: 721px)` nested in `@media (min-width: 861px)`. Outside it nothing changes.
- **Avatar rail**:
  - Header: `.rm-inbox-title-wrap` hidden; `.rm-inbox-header` and `.rm-inbox-actions` become a centered column, so
    **New chat (compose)** and **More (⋮)** stack as two 34px buttons above the avatars. Their menus open rightwards
    over the thread (`.rm-inbox .rm-menu { left: 0; right: auto }`).
  - Search box, filter chips and non-button children of `.rm-conv-list` hidden.
  - Rows: avatar centered. Unread pill overlaid on the avatar's top-right. Name visually hidden (clip, not
    `display:none`, so the button keeps its accessible name); time, preview, pin, origin pills hidden.
  - Row `title` = conversation name.
  - While the rail is visible (`handle.offsetParent !== null`), reset search to empty and filter to **All**, so no
    hidden filter can hide conversations.
- **Moderation**: not applicable on all 3 layers (no new user content created or displayed; same rows, same filters).
- **CONTEXT.md**: term "Avatar rail".

## Tasks
- [x] [core] core-1: `ui/src/sidebarResize.ts`: pure `sidebarWidth(raw, workspaceWidth)` and `sidebarKey(key, current, workspaceWidth)` (null for other keys), plus `initSidebarResize(workspaceEl, handleEl, onCompact)` returning `apply()` (pointer drag, keys, aria values, save via `safeStorage`, re-apply on window resize, call `onCompact` when the rail is visible); register the key in `storageKeys.ts`.
- [x] [ui] ui-1 (after: core-1): handle in `messengerShell.ts`; in `messengerChat.ts` call `initSidebarResize` (`onCompact`: if search has text set `""` and dispatch `input`; if active chip is not `all`, click `all`) and call `apply()` where `voiceCtrl.syncWalkieUi()` runs in the header render, so a width restored from the node is picked up and the width is clamped once the chat is visible.
- [x] [ui] ui-2: CSS in `messengerChat.css` as in Plan; `btn.title = name` on conversation rows in `messengerInbox.ts` (set on create and update).
- [x] [ui] ui-3 (after: ui-1, ui-2): `updates.ts` entry and short note in the chat section of `#guide-modal`.
- [x] [test] test-1 (after: core-1, ui-3): `ui/tests/sidebarResize.test.ts` (snap, clamp, small workspace, keys); `npm test`, `npm run build`; `CHANGELOG.md`, `README.md` if warranted; manual check: drag, keys, reload, both header menus in the rail, unread badge, window below 861px unchanged; close spec.
