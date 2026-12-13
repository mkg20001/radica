# TASK-092: Popups keep the focus, pages announce themselves

## Context & Goal
Second half of the UX check of 2026-12-12 (first half: TASK-091, whose branch this one starts from). Keyboard and screen
reader users get lost when a popup or a page opens.

Measured in a browser (desktop 1280x800, no Freenet node):
- `#mail-tokens-modal`: focus stays on the button behind it; 16 of 25 Tab presses land outside the popup; after Escape
  focus is on an unrelated rail button.
- `#shortcuts-modal`: focus moves in, but leaves after 2 Tab presses.
- Only 3 of the 13 `.modal-overlay` elements in `ui/index.html` have `role="dialog"`. They are shown and hidden through
  inline `style.display` from many files; `ui/src/modals.ts` handles Escape and the click outside.
- The document title is the same on every rail page (`main.ts:7735`), though the hash changes (`#page=mail`).
- Opening a rail page leaves focus on the rail button. On a Pixel 7, focus is on `<body>` after Escape for most pages.

## Requirements
1. While a `.modal-overlay` popup is open: focus is inside it, Tab and Shift+Tab never reach the page behind it, the page
   behind is hidden from assistive technology, and it is exposed as a modal dialog with a name.
2. Closing it, in any way, returns focus to the control that opened it, or to a sensible place if that is gone.
3. Everything that can appear above a popup keeps working and stays reachable: `confirmDialog` / `promptDialog`, toasts
   (seen and announced), pickers and menus, the version dialogs, a second stacked popup, an incoming call.
   `<dialog>` with `showModal()` makes the rest of the body inert and draws in the top layer, so anything appended to
   `<body>` would be dead underneath it: the plan must settle this.
4. Escape, click outside, Back, the sign-in that cannot be dismissed, and unsaved input behave as today. Phones too.
5. Popups built in script outside `index.html` (lightbox, version dialogs, pickers) are checked; fix those with the same
   defect when the shared mechanism covers them.
6. Each rail page sets the document title, page name first (`Mail · Radica`), keeping the unread count and the
   standalone Messenger title. Opening a page moves focus to its heading or main region without a visible jump and
   without opening the keyboard on phones; closing it returns focus to the control that opened it.
7. One shared mechanism, no per-popup focus code, no new dependency.

## Status
🟢 DONE (2026-12-12)

## Reality check (2026-12-12)
Read from the code on `fix/ux-popup-focus` (TASK-091 included). The spec is true; line numbers below are today's.

- 13 `.modal-overlay` in `index.html`, **all direct children of `<body>`**: 3 have `role="dialog"`. Script adds 3 more to
  `<body>`: `.gif-picker-overlay` (role, no `aria-modal`), `#version-modal`, `#native-update-modal` (`alertdialog`, complete).
- Same defect, other classes: `.lightbox` (photo and video in `main.ts`, chat photo in `messengerChat.ts`; no role, name or focus);
  **nested in the layout**, `#rm-safety-modal`, `#rm-new-chat-modal`, `#rm-poll-modal` (`.rm-modal-backdrop`, opened with the class
  `open`) and `#article-newsletter-panel` (`.article-nl-panel`).
- Not modal, left as they are: `.mention-menu`, `.rm-menu`, reaction picker, `.music-cmt-pop`, `#rm-info-drawer`, post menus.
- `confirmDialog` / `promptDialog` already focus the right button (Cancel when `danger`) and trap Tab, but the page stays visible
  to assistive technology.
- There is no call UI in the page: an incoming call rings in the native call window (`callHost`); the page only shows toasts and
  one `confirmDialog`.
- "The sign-in that cannot be dismissed" is `#identity-modal`, a rail page with a hidden close button, not a popup.
- Found while checking, fixed here because a focus trap would make them worse:
  - the order that closes popups is the order in the page, not the order on screen: with `#board-picker-modal` (z 2500) over
    `#single-post-modal` (z 2200), Escape and Back close the post first. `main.ts:3338` also closes the post on any Escape.
  - `#share-post-modal` and `.lightbox` (z 1000) and `.mention-menu` (z 2000) open **under** `#single-post-modal` (z 2200).
  - Escape in the GIF picker or a version dialog also closes the popup or page underneath.
  - the version dialog takes the focus on **Reload now**: Enter while typing reloads the page.
  - a runtime switch to Messenger (`radica_set_app_mode`) loses its title at the next unread count (`BASE_TITLE` is fixed at load).

## Plan

### 1. Mechanism: `inert` + one focus helper in `modals.ts`, not `<dialog>`
`showModal()` makes everything outside the dialog inert and draws it in the top layer. Here that would kill or hide: toasts (one
static live region, TASK-091), `confirmDialog`, `.mention-menu`, the GIF picker, version dialogs, lightboxes. Each would need its
own re-parenting or `showModal()`. It also needs about 40 `style.display` writes in 11 files moved to `showModal()` / `close()`, with
`isOpen`, Back, `closeOtherPages` and `showFeed` that read or write the inline style, plus its own Escape (`cancel`) against ours.

`inert` gives the same result (no focus, no click, out of the accessibility tree) and needs no change where popups open and
close. `role="dialog"`, `aria-modal="true"`, a name and a focus move complete it. No key handler for Tab: it can only reach the
browser's own controls, as with a native dialog.

### 2. `modals.ts` (core)
Constants: pages = `.chat-page, .rail-page`; popups = `.modal-overlay, .rm-modal-backdrop.open, .article-nl-panel,
.app-dialog-backdrop, .lightbox`.

**`openModals()`** keeps its meaning, but sorted (stable) by computed `z-index` (`auto` = 0): the last one is the one drawn on top.
Escape and the backdrop click already use it; Back uses it too (`mobileNav.ts`: the `overlays` pair becomes
`openModals().filter((m) => m.matches(".modal-overlay")).pop()`).

**Escape guard**: add `.gif-picker-overlay` to the early-return selector next to `.lightbox` (it has its own Escape).

**`export function installFocusGuard(): void`**, called once by `main.ts`. State: `opened: Map<HTMLElement, Spot>` (layer -> where
focus was), `inerted: HTMLElement[]`, `last: Spot`. `Spot = { el: HTMLElement; ids: string[] }`, `ids` being the ids of the element
and of its ancestors, nearest first. `last` starts at `main.main-feed` with no ids.

- *Remember the opener* (capture listeners on `document`): `focusin`, and `click` when `e.isTrusted` (Safari does not focus a clicked
  button; the hidden hook buttons that Messenger `.click()`s must not count). Element: `closest(FOCUSABLE) ?? target`; ids from the
  target up. Skip when the target is in a page or popup that is not in `opened` yet: that focus belongs to what is opening.
  `FOCUSABLE = a[href], button, input, select, textarea, summary, [tabindex]:not(.focus-spot)`.
- *Watch*: one `MutationObserver`: `style` and `class` of every page, `.modal-overlay`, `.rm-modal-backdrop`, `.article-nl-panel`, and
  `childList` of `<body>` (script-built popups). Run `sync()` once on install.
- *`sync()`*: open layers = pages + popups with no `closest('[style*="display: none"]')` (script-built ones have no inline display, and
  a `.rm-modal-backdrop.open` inside a closed chat is not open), sorted as above. In this order:
  1. **Closed** layers (in `opened`, no longer open): delete; `back ??=` its spot (first opened wins); if it contains `last.el`,
     `last =` its spot, so a popup or page opened from one that closes inherits the real opener.
  2. **New** layers: `opened.set(layer, last)`. Nothing closed and nothing new: return (attribute noise).
  3. **Inert**: undo `inerted`. If the top layer is a popup, walk from it up to `<body>` and at each level set `inert` on the siblings
     whose z-index is **not higher** than the top layer's, skipping closed popups (so one being opened can take focus before the
     observer runs). What is drawn above stays alive without a list of exceptions: toasts (999999), dialogs (100000), version
     dialogs and GIF picker (10000), the mention list, the music player bar over z 1000 popups.
  4. **Focus in**: the top layer is new and does not contain the focus: `land()` on the page itself, or for a popup on
     `.modal-card, .rm-modal, .article-nl-card` if there is one, else on the popup.
  5. **Focus back**, else, when something closed and focus is lost (`<body>`, null, inside a closed layer or inside `[inert]`): the first
     of these that `land()`s: the opener; the `summary` of its closed `<details>`; for each id, the element with that id now (the
     redrawn opener, its card), then the control with `aria-controls` naming it (the phone's **More** button); then the top
     layer's landing place, or `main.main-feed`. Focus that code or the user already moved elsewhere is left alone.
- *`land(el)`*: false without client rects (never put `tabindex` on something hidden); if it does not match `FOCUSABLE`, set
  `tabindex="-1"` and the class `focus-spot`; `focus({ preventScroll: true })`; return whether it has the focus.

**Why the container gets the first focus**: one rule for every popup, never a destructive button, never the phone keyboard, and
arrow keys scroll long cards. Fields focused on open today keep it.

**Order matters**: `main.ts` calls `installFocusGuard()` right after `initMobileNav(...)` and before `startVersionCheck()`. Observers run in
creation order, so it then sees the page state after the rail observer closed the other pages and toggled `page-open`, and
the Messenger markup exists. Observers run before the code after `await confirmDialog(...)`, so that code finds the page alive again.
`dialogs.ts` is unchanged: its own focus return does nothing on an inert page, then `sync()` does it.

Stacked popups: only the top one is reachable; closing it returns into the one below, then to the page. History, Back and
hash: untouched, nothing pushes an entry or scrolls; Back closes through the same buttons and `sync()` follows.

### 3. Every popup
All close through Escape, click outside and Back unless noted. First focus is the card unless noted.

| Popup | Opens from | Closes with | Name |
|---|---|---|---|
| `#profile-modal` | Edit profile (profile page, chat) | Cancel, phone Back, Save | its `h3` |
| `#create-private-room-modal` | chat: new group / channel, New chat popup | ✕, Cancel, Create | its `h3`; a new channel focuses the name (today) |
| `#invite-privroom-modal` | chat: Invite | ✕, Cancel, Send | its `h3` |
| `#join-privroom-modal` | chat: Join, New chat popup | ✕, Cancel, Join | its `h3` |
| `#mail-contact-modal` | Mail: add, import, edit contact | ✕, Cancel, Save | `#mail-contact-modal-title`; focuses a field (today) |
| `#mail-tokens-modal` | Mail: address chip, tokens button | ✕, Done | its `h3` |
| `#milestones-modal` | 5 clicks on the title, Tree | ✕ | its `h3` |
| `#create-comm-modal` | Communities: create / edit | Cancel, Save | `#create-comm-title`; focuses the title field (today) |
| `#comm-mod-modal` | Communities: moderation | ✕ | its `h3` |
| `#share-post-modal` | post cards, Communities, post detail | ✕, Done | its `h3` |
| `#shortcuts-modal` | `?`, Settings, Guide | ✕ | has one; focuses ✕ (today) |
| `#board-picker-modal` | post cards, Articles, profile Boards | ✕, pick, create | has one |
| `#single-post-modal` | Communities, Activity, events, cards | ✕, Back button | has one |
| `.gif-picker-overlay` | comment box | ✕, pick (own Escape / outside) | has one; add `aria-modal`; focuses search (today) |
| `#version-modal`, `#native-update-modal` | by themselves | Later (own Escape) | have one; focus moves from Reload / Download to the card |
| `.lightbox` photo, video, chat photo | pictures, videos | click (own Escape), ✕ for video | "Photo" / "Video" |
| `#rm-safety-modal`, `#rm-new-chat-modal`, `#rm-poll-modal` | Messenger | ✕, outside, Back, (poll) Cancel | their `h3`; the poll focuses its question (today) |
| `#article-newsletter-panel` | Articles: dispatch newsletter | Cancel, Send | its `h4` |
| `.app-dialog` | `confirmDialog` / `promptDialog` | unchanged | unchanged: Cancel if `danger`, field for prompts, else OK |

Popup root: `role="dialog" aria-modal="true" aria-labelledby="<heading id>"` (add the id where the heading has none).

### 4. Code that would fight the guard (core)
- `mailGlue.ts`, save contact: `mailSubjectInput?.focus()` runs while the page is still inert: wrap in `queueMicrotask`.
- `versionCheck.ts`: delete both `btn.focus()`; both `keydown` handlers: on Escape `e.stopPropagation()` before `later()`.
- `gifPicker.ts`: `aria-modal="true"`. `messengerShell.ts`: role, `aria-modal` and name on the 3 popups. `messengerChat.ts`: chat photo
  lightbox gets `role="dialog"`, `aria-modal="true"`, `aria-label="Photo"`.

### 5. Pages (ui)
Each of the 18 pages gets `role="region"` and `aria-label`, **after** the existing attributes (`communitiesPage.test.ts` pins
`id="communities-modal" class="rail-page"`). The label is the single source for the region name and the title: Chat, Mail, Activity,
Identity, Settings, Updates, Support, Guide, Greenhouse, Apps, Moments, Tree, Communities, Articles, Music, Blocklists, Welcome,
Profile (`#user-profile-modal`; a person's name does not go into the title). Focus is done by the guard: they stay pages, never inert
anything, no `aria-modal`.

Title: new pure `documentTitle(page: string | null, unread: number, home: string, messenger: boolean): string` in `pageHash.ts` (core).
`page` set: `<page> · Radica`, or `<page> · Radica Messenger`; null: `home`. Unread in front as today: `(3) Mail · Radica`.
In `main.ts` (ui): `paintTitle()` reads the open page that is not the base layer (none also for the chat in Messenger mode), a module
`let` with the unread count, and `home` = `isMessengerMode() ? "Radica Messenger" : BASE_TITLE`. Called at the top of `syncPageHash()`
(before its `routedBoot` return: the rail observer already calls it on every change), in `alertUnread` and in the `radica_set_app_mode`
handler, replacing their `document.title =`. `BASE_TITLE` and the count are declared before `syncPageHash` can first run.

### 6. Rest of the UI (ui)
- `main.ts`: call `installFocusGuard()` (section 2, order); delete the single-post `keydown` listener (`:3338-3340`, `modals.ts` does it in
  the right order); role, `aria-modal` and label on the photo and video lightboxes.
- Layers: `.lightbox` (`05-flat-panels.css`), `.mention-menu` (`08-social.css`) and `#share-post-modal` (inline, as `#board-picker-modal`)
  to `z-index: 2700`, above the post detail (2200), board picker (2500) and phone Reels (2600), below the GIF picker (10000).
- `03-posts.css`: containers show no ring: `[tabindex]` in the `:focus-visible` rule becomes `[tabindex]:not(:where(.focus-spot))` (`:where`
  keeps the specificity) and add `.focus-spot:focus { outline: none; }`. Controls keep theirs.
- `updates.ts` entry. No Guide or README change: no new capability.

### 7. File owners (builder and ui share one tree: one owner per file)
- **core**: `ui/src/{modals,mobileNav,pageHash,mailGlue,versionCheck,gifPicker,messengerShell,messengerChat}.ts`
- **ui**: `ui/index.html`, `ui/src/{main,updates}.ts`, `ui/src/styles/{03-posts,05-flat-panels,08-social}.css`
- **test**: `ui/tests/`, `ui/e2e/`, `CHANGELOG.md`, `ISSUES.md`, this spec
- Nobody: `dialogs.ts`, `shortcuts.ts`, `mentionPicker.ts`, every other file, `.serena/`, `folio/`.

Data, wire format, moderation: no change. Report and Hide Author stay where they are; the tester checks that both still work from the
post detail popup.

### 8. Existing tests that pin this area
- Unit: `dialogs.test.ts` (key mapping, no DOM at import), `shortcuts.test.ts` (`?` toggles `style.display`), `communitiesPage.test.ts:141`,
  `templateNesting.test.ts:65-67, 335, 374-383` (`mobileNav.ts` text, Messenger page CSS), `a11yQuickFixes.test.ts` (toast regions,
  forced colours), `identityTabsMarkup.test.ts`, `pageHash.test.ts`. None pins the title, focus or the popup order; none should change.
- e2e: Escape and Back in `app.spec.ts:26, 59, 118, 515-541, 592-611`, `chat-modals.spec.ts`, `mobile.spec.ts:98-141`. Inert content
  drops out of `getByRole`; no spec uses `getByLabel` or a region role, so the new labels are safe.

### 9. Out of scope
Escape with a Messenger popup open closes the whole chat (today's behaviour). In standalone Messenger a page covers the chat but
does not make it inert (pages are not modals). ✕ buttons without an `aria-label`. A visible close button on photo lightboxes.

## Tasks
- [x] [core] core-1: `modals.ts`: `openModals()` by z-index, GIF picker in the Escape guard, `installFocusGuard()` (Plan 2)
- [x] [core] core-2: `mobileNav.ts`: Back takes the top popup from `openModals()` (after: core-1)
- [x] [core] core-3: `pageHash.ts`: `documentTitle` (Plan 5)
- [x] [core] core-4: `mailGlue.ts`, `versionCheck.ts`, `gifPicker.ts`, `messengerShell.ts`, `messengerChat.ts` (Plan 4)
- [x] [core] core-5: `modals.ts`: opening a popup over a long feed paints about as fast as before the guard (target under 100 ms with 201 posts, CPU slowed 4x), every guarantee of requirements 1 to 4 kept
  > note (core): Plan 2 changes: `inert` is set after the popup's first paint or at the first keydown, only where it changes; open layers are found without searching the page. First paint at 4x, 201 posts: 182-422 -> 39-62 ms (no guard: 30-78); then one task of about 150 ms. Closing 164-445 -> 144-171 ms, because the page must be alive before it can take the focus back.
  > note (core), for the tester: to pin the gap, hold `requestAnimationFrame` back, open a popup, then check: Tab and Shift+Tab stay in, closing leaves nothing `inert`, a second popup works. Steps in scratchpad `core092-gap.mjs` (12/12). `popup-focus.spec.ts` does not block WebSockets; it relies on port 5199 being offline.
- [x] [ui] ui-1: `index.html`: dialog role, `aria-modal` and name on the 10 unnamed `.modal-overlay` and on `#article-newsletter-panel`; region and label on the 18 pages; `#share-post-modal` z-index (Plan 3, 5, 6)
- [x] [ui] ui-2: `03-posts.css`, `05-flat-panels.css`, `08-social.css` (Plan 6)
  > note (core): `.gif-picker-overlay { z-index: 10000 }` in `03-posts.css` never applied (`.modal-overlay`, 1000, comes later), so the picker opened under the post detail. Fixed inline in `gifPicker.ts`; no CSS change needed.
- [x] [ui] ui-3: `main.ts`: `installFocusGuard()` call, `paintTitle()`, lightbox attributes, single-post Escape listener removed (Plan 5, 6) (imports need core-1 and core-3 to type-check; signatures are fixed above)
- [x] [ui] ui-4: `updates.ts` entry (after: ui-1 to ui-3)
- [x] [ui] ui-5: `17-late.css`: post detail as wide as intended on desktop, so **More** (Report, Hide Author) is reachable by mouse; `updates.ts` mention (approved by the user; from the test-4 fail note)
- [x] [test] test-1: `ui/tests/popupFocus.test.ts`: `documentTitle` (page, feed, unread, Messenger); `index.html`: every `.modal-overlay` and `#article-newsletter-panel` has `role="dialog"`, `aria-modal` and a name whose id exists once, the 3 in `messengerShell.ts` too; each page in `.chat-page, .rail-page` has `role="region"` and a label, no `aria-modal`; `main.ts` calls `installFocusGuard()` after `initMobileNav(` and before `startVersionCheck()` (after: core, ui)
- [x] [test] test-2: `ui/e2e/popup-focus.spec.ts` (desktop), over all static popups by setting `style.display`: focus inside, 30 Tab and 30 Shift+Tab never land on an element outside it (`<body>` is allowed: the browser's own stop) nor in the page, focus back on the opener after Escape, ✕ and outside click. Then: `confirmDialog` over a popup; a toast shown while a popup is open is not inert; board picker over the post detail (Escape, then Back, close one at a time); Share, photo and `@` list over the post detail are visible and usable; opener redrawn while open; popup closed by code that opens another; page to page to feed; contact saved from Mail lands on Subject; version dialog: Enter does not reload, Escape keeps the popup below open; titles on every page, with unread, after Escape and after Back; scroll position of the feed unchanged; visible ring on controls, none on containers (after: test-1)
  > note (core): also cover the GIF picker over the post detail (on top, focus in its search), and in Messenger a page opened over a `.rm-modal-backdrop` popup (the page must not be inert).
- [x] [test] test-3: `ui/e2e/mobile.spec.ts`: page opened from **More** and closed returns focus to **More**; no text field is focused when a page or popup opens, apart from today's; Back closes popup, then page; Messenger title and pages (`?app=messenger`); share and comments from Reels (after: test-1)
- [x] [test] test-4: `npm test`, `npm run build`, full e2e; Report and Hide Author from the post detail; time to open a popup over a long feed against the parent commit (after: test-2, test-3)
  > fixed by ui-5, was: Report / Hide Author from the post detail, desktop: `<div id="single-post-modal"> intercepts pointer events` on the "More" button (cut off by the 480px card). Same at the parent commit, so no [core] or [ui] task of this spec caused it: fix it here as a new [ui] task (`17-late.css`, `.single-post-card` max-width) or in its own spec, maintainer's choice.
  > note (test): after core-5 and ui-5: `npm test` 1054/1054, `npm run build` clean, e2e 75/75 (2 workers), see Second run.
- [x] [test] test-5: `CHANGELOG.md`, spec status, `ISSUES.md` row (after: test-4)
  > note (test): done; `CONTEXT.md` now says where a new popup must live for the guard to see it.

- [x] [core] core-6: `chatGlue.ts`: opening Chat with no conversation to select draws the conversation list (Notes) at once
  > fail: CI run of PR #535 and local repro: new identity, wait 20 s, open Chat: the list stays empty (`openChatWithPeer(undefined)` calls only `renderThread()`; older than this task, shown by the e2e isolation)
- [x] [test] test-6: e2e: Notes is listed when Chat opens after startup has settled; `npm test`, `npm run build`, full e2e; `CHANGELOG.md` (after: core-6)
  > note (test, 2026-12-13): new test in `app.spec.ts` fails without the fix, passes with it; `npm test` 1054/1054, build clean, e2e 68/76, the 8 failures (7 time limits, 1 missing post card, 2 workers, loaded machine) all pass with 1 worker. No `updates.ts` entry: small fix.

## Test notes (2026-12-12)
"before" = parent commit 82f8c194 in its own worktree, "after" = this branch; dev server, Chromium, no node.

- **"Page crashed": not reproduced.** 545 open/close cycles after (320 standalone Messenger, 225 full app with chat; 9 popups and
  pages; button, Escape, outside, Back, programmatic): 0 crashes, 0 failed cycles, 0 elements left inert. Messenger heap
  13.7 -> 14.1 MB, DOM nodes constant at 14559, listeners constant at 587 (before: 13.6 -> 14.0 MB, 14335, 583). Exactly 20 `inert`
  changes per cycle and 0 in 4 idle seconds, popup open or closed: no observer loop.
- The "focus not inside: BODY" lines of the stress log are **not a defect of this branch**: all come from the runs on port 5299, the
  parent commit (545 of 545 cycles, its `modals.ts` has no guard). This branch, port 5199: 0 of 545.
- **Opening a popup is slower** (median, style change to next frame; mostly style recalculation caused by `inert` on the feed):
  31 posts 18 -> 33 ms, 201 posts 21 -> 43 ms; with the CPU slowed 4x (phone-like) 31 posts 37 -> 175-197 ms, 201 posts 44 -> 276 ms.
  The spec sets no limit: maintainer's decision.
- **Report and Hide Author, post detail, desktop: the "More" button cannot be clicked with the mouse** (1280 and 1920 wide), before and
  after alike: `.modal-card { max-width: 480px }` beats the 900px of `.single-post-card`, so the action row is cut off. They work by
  keyboard, and by touch on a Pixel 7. Older than this task; needs its own fix.
- After Report (any redraw of the detail) the focus drops to `<body>` while the popup is open; the next Tabs enter the popup.
- From a Messenger menu item, closing returns the focus to `#rm-workspace`, not to the menu's button (before: `<body>`).
- Back in standalone Messenger on desktop, or with a popup over the bare feed, leaves the page: same before.
- Phone: the fields focused on open are the same before and after (new channel name, mail To, contact address).
- axe, 15 states each on desktop and phone, empty feed: no new violation; `heading-order` is gone from the shortcuts popup.
- Escape on the guest sign-in, the welcome page and the Messenger sign-in does the same before and after.
- Not checked: an incoming call (the ringing window is native; only a toast and a confirm over a popup were checked), a real screen
  reader, Safari, Firefox, a real phone, the desktop and Android apps.
- For the next tester: the app is offline only on port 5199 (`delegate.ts`, `network.ts`). On any other port it talks to a running
  node and loads the owner's persona: block its socket first.

### Second run, after core-5 and ui-5
The figures and the mouse failure above are from before these two tasks.
- Stress, 200 cycles Messenger + 200 full app: 0 crashes, 0 failed cycles, nothing left inert, focus inside every time; heap
  13.8 -> 14.1 and 14.5 -> 14.9 MB, DOM nodes and listeners constant, no `inert` change in 4 idle seconds.
- Opening over 201 posts: 43 -> 17 ms; CPU slowed 4x: 276 -> 50-52 ms (31 posts 175-197 -> 47 ms).
- More, Report and Hide Author work by mouse in the post detail. The gap before `inert` is covered by its own e2e test.
- The popup lookup finds all 13 popups, the newsletter panel and 18 pages of `index.html`, the 3 of the Messenger shell and the 7
  places in script that build one. The unit test fails for one built in a template or not added to `<body>` (tried on a copy).
- First e2e run: 69 of 75. Five were time limits on a loaded machine and passed 3 of 3 when repeated. The sixth led to the next point.
- **Older bug, not fixed here: an unsent comment in the post detail is lost when any other post arrives.** `renderTimeline()` calls
  `renderSinglePostIfOpen()`, which rewrites the detail; the focus drops to `<body>` too. Same with the guard off. Needs its own spec.
- e2e pages are now isolated (`ui/e2e/offline.ts`): no WebSocket but the dev server's, and no posts from the other worker.
