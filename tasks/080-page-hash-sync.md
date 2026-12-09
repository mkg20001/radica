# TASK-080: Every page in the URL hash, synced to the Freenet shell

## Context & Goal
Radica runs in a sandboxed iframe inside Freenet's gateway shell page. Opening a rail page (Chat, Mail, Settings, Articles, …) or someone's profile does not change the URL: a refresh (F5 reloads the *shell*) or a copied link always lands on the feed, and browser Back/Forward or a hand-edited hash in the address bar does nothing in the app.

Freenet protocol (`~/freenet-rev/freenet-core/crates/core/src/server/path_handlers/assets/shell_bridge.js`):
- app → shell: `parent.postMessage({__freenet_shell__: true, type: "hash", hash}, "*")`. Applied only when `hash` starts with `#`, truncated at 8192 chars, via `history.replaceState` (no history entry, no `hashchange`, no loop). When the shell's history entry is tagged `__freenet_nav__`, its `iframePath` fragment is updated too.
- shell → app: on the shell's `hashchange` / untagged `popstate` it sends `{__freenet_shell__: true, type: "hash", hash: location.hash}` into the iframe (`forwardHash`). Radica ignores this message today.
- On load the shell appends its `location.hash` to the iframe `src`, so the app boots with the hash.

## Requirements
1. Whenever the visible page changes, the URL hash names it, in both the iframe URL and the shell URL (via the protocol above):
   - rail pages (`railPages` in `ui/src/main.ts`): `page=<name>` (chat, mail, notifs, identity, settings, updates, support, guide, greenhouse, apps, media, tree, communities, articles, music, blocklists, welcome);
   - someone's profile (`userProfileModal`): `user=<pubkey>` (existing deep-link key);
   - feed (no page open): no route key.
2. Other hash parts are preserved (`auth_state=` from `SafeStorage`, `esk=`, invite params); stale route keys (`page`, `user`, `wall`, `post`, `author`, `article`, `greenhouse`, `seed`, `board`) are replaced, not accumulated. Every message to the shell starts with `#` (empty → `"#"`).
3. Opening the app with `page=<name>` in the hash opens that page (after boot, like the existing `#post=` / `#user=` links).
4. The shell's inbound `type: "hash"` message is applied in the iframe so Back/Forward and hand-edited URLs reach `checkUrlPostHash` and the new `page=` route; no feedback loop.
5. Not in the hash: secrets. Nothing beyond the page name / public key.
6. Unit tests for the pure hash helpers; `npm test`, `npm run build` green.

## Status
🟢 DONE (2026-12-09)

## Reality check (2026-12-09)
Checked against `master` + this branch (`4bae9851`); nothing of this has shipped (`updates.ts` has no entry, no `page=` key anywhere).
- Shell protocol confirmed in `shell_bridge.js`: inbound `type:"hash"` (~1237) is applied with `history.replaceState` only if it starts with `#`, so no event and no loop on the shell side. `forwardHash` (~1786) **only sends when `location.hash` is non-empty**: a shell URL edited down to no hash never reaches us. Our own hashes go through `replaceState`, so the shell has no history entry per page; shell Back/Forward reaches us only for hand-edited hashes (each edit is a shell history entry). We cannot change the shell, so these are limits, not tasks.
- `railPages` (`ui/src/main.ts` ~7062): `[element, railButtonId][]`, `welcomeModal` and `userProfileModal` have no button. Each page already has a **MutationObserver on `style`** (~7147) that toggles `page-open`, pushes the Back step and calls `syncBackBridge()`: the hash sync hooks in there, no opener needs touching. In Messenger it returns early after reopening the chat (base layer, `isBaseLayer`).
- Open profile's pubkey: no variable, `uviewKey.textContent` (set in `openUserProfile` ~6271, already used as the source of truth at ~1852, ~5921, ~6015).
- `checkUrlPostHash` (~7323) handles `article`+`author`, greenhouse (`parseGreenhouseHash`: bare `greenhouse` part, `greenhouse=`, `seed=`), `board=` (`parseBoardHash` requires it **first**), `post`(+`author`), `user`/`wall`. It returns early on empty hash. It runs on the iframe `hashchange` (~7397) and at boot with `postLink`, a **string captured before the node connects** (guest ~8599/8654, signed-in ~8691/8887). So rewriting the hash after capture cannot lose a link; still, while the visible page is what the link names, the link keys must stay (refresh must reopen the same article / seed / board / post).
- `SafeStorage` (`storage.ts` ~455) keeps non-`auth_state=` parts in order and puts them first, then posts to the shell and `replaceState`s; invite cleanup (main.ts ~8459) and boot `auth_state` cleanup (~8529) do the same. All three keep route parts: no change needed there.
- `mobileNav.ts` popstate → `stepBackInRadica()`; main.ts `pushBackStep("page")` (`history.pushState({radica:"page"}, "")`, same URL) when a page opens over the feed. Two conflicts found:
  1. Setting `location.hash` in the iframe (the brief's suggestion for the inbound message) pushes a history entry and fires **popstate** → `stepBackInRadica()` closes a page. So the inbound message must use `replaceState` + call the routing directly, never `location.hash =`.
  2. Once the hash changes per page, history entries differ in fragment: Back from a page traverses to the entry with the old hash, which fires **`hashchange`** after popstate → `checkUrlPostHash` reruns the old link (e.g. reopens `user=` profile while Back is closing the page). Needs a guard: ignore a `hashchange` that comes right after a `popstate` (history traversal), and never route `page=` from `hashchange` (only boot and the shell message apply it).
- Welcome: shown by `maybeShowWelcome()` (~1512) on first run only, and Messenger reopens chat on `finishWelcome`. Opening it from a link makes no sense: `page=welcome` is written, never applied.
- The user's own profile page (`showProfilePage`) is not a rail page; it maps to the feed (no route key). Out of scope.
- Moderation: no user-generated content is created or shown by this change; `user=` opens the existing profile page with its existing 3 layers. N/A.

No product decision is open; proceeding.

## Plan

### Route model (new pure module `ui/src/pageHash.ts`)
A **route** is what the hash says is on screen, as a string key:
- `"feed"`: no route key, or a `post=` link (the feed shows the post);
- `"page:<name>"`: `page=<name>` with `<name>` in `PAGE_NAMES` (chat, mail, notifs, identity, settings, updates, support, guide, greenhouse, apps, media, tree, communities, articles, music, blocklists, welcome); also `article=`+`author=` → `page:articles`, greenhouse/seed links → `page:greenhouse`;
- `"user:<pubkey>"`: `user=`/`wall=` with a 64-hex key (lower-cased); also `board=…&author=<pk>` → `user:<pk>`.
Unknown `page=` values and malformed keys → `"feed"`.

Exports (no DOM, testable with `node --experimental-strip-types`):
- `PAGE_NAMES` (readonly tuple) and `type PageName`, `type Route = "feed" | \`page:${PageName}\` | \`user:${string}\``.
- `ROUTE_KEYS = ["page","user","wall","post","author","article","greenhouse","seed","board"]`.
- `routeOfHash(hash: string): Route` (accepts with/without `#`; reuses `parseGreenhouseHash` from `greenhouse.ts`, whose imports are type-only. Do **not** import `boards.ts`: it pulls `storage.ts` and `moderation.ts`; apply the same rule as `parseBoardHash` inline — `board=` must be the first part — with a comment pointing to it).
- `withRoute(hash: string, route: Route): string`: if `routeOfHash(hash) === route` return `hash` unchanged (this is what keeps `article=`, `seed=`, `board=`, `post=` while their page is shown); else drop every part whose key (text before `=`, or the whole part) is in `ROUTE_KEYS`, put the route part **first** (`page=<name>` / `user=<pk>` / nothing for feed), keep the other parts in order. Returns `"#…"` or `""`.
- `pageNameOfHash(hash): PageName | null`: the `page=` value when valid (used by boot/shell routing).
- `shellHash(h: string): string`: `h || "#"` (protocol needs a leading `#`).
No secrets: only page names and public keys ever enter the hash (requirement 5); `withRoute` never adds anything else.

### Wiring in `ui/src/main.ts` (logic, `[core]`)
1. Next to `railPages`: `const railPageNames = new Map<HTMLElement, PageName>([...])` (17 entries, `userProfileModal` excluded) — no change to the `railPages` tuple type.
2. `visibleRoute(): Route`: the first open rail page that is not the base layer: `userProfileModal` → `user:${uviewKey.textContent}`, else `page:<name>`; if none and `isOpen(chatModal)` (Messenger base layer) → `page:chat`; else `"feed"`.
3. `syncPageHash()`: `next = withRoute(location.hash, visibleRoute())`; if `next === location.hash` (treat `""` and `"#"` alike) return; `history.replaceState(history.state, "", pathname + search + next)` (try/catch, opaque origins) and `toShell({ type: "hash", hash: shellHash(next) })`. Keep `history.state` (Back steps live there). Called at the end of the existing per-page MutationObserver (~7147, both the normal path and the Messenger early-return path) and at the end of `openUserProfile` (switching from one profile to another does not change `style`). Not called during boot before routing (`routedBoot` flag, below), so a `user=`/`post=` link waiting for the network is not rewritten to the feed by a boot-time style change.
4. `openPageFromHash(hash): boolean`: `pageNameOfHash`; `welcome` → false; else find the rail button id in `railPages` and `.click()` it if the page is not already open (the button handlers keep identity checks, lazy chunks, Messenger rules). Unknown name → false.
5. `routeHash(hash)`: `openPageFromHash(hash) || void checkUrlPostHash(hash)`. Boot: replace both `if (postLink) void checkUrlPostHash(postLink)` with `routeHash(postLink)`, then set `routedBoot = true`. In the signed-in path, run it **after** the Messenger block has opened the chat (so a `page=settings` link lands over the base layer, not under it) — move the call or repeat it inside the Messenger branch before `return`. Guest mode: same call; pages that need an identity show their existing prompt.
6. Inbound shell message: extend the existing `window.addEventListener("message")` at ~7026 with a branch for `e.source === window.parent && e.data?.__freenet_shell__ === true && e.data.type === "hash" && typeof e.data.hash === "string"`: cut to 8192, ignore if equal to `location.hash`; `replaceState` it in the iframe (never `location.hash =`, see Reality check 1); if `!routedBoot` stop there; if `routeOfHash(hash) === visibleRoute()` stop (no loop); if the route is `"feed"` with no `post=` → `closeRailPages()` (base layer survives in Messenger); else `routeHash(hash)`; also `void checkUrlInviteHash()` so a pasted invite link works like it does on `hashchange`. The resulting page change fires the observer → `syncPageHash()` computes the same hash → no message back.
7. Traversal guard: a `popstate` listener in main.ts records `lastPopstateAt = performance.now()`; the `hashchange` listener at ~7397 returns when `performance.now() - lastPopstateAt < 300` (history traversal: `stepBackInRadica` owns it). The two `checkUrlInviteHash` hashchange listeners are left alone (an invite cannot be in an older entry after cleanup).

Loop analysis: page change → `replaceState` (no event) + shell `replaceState` (no event, no forward). Shell forward → iframe `replaceState` (no event) → route → page change → `withRoute` equals current → nothing sent. Storage syncs keep route parts first, so `board=` stays first.

### No wire-format / contract change
Nothing signed or stored changes; old links (`#post=…&author=…`, `#user=`, `#wall=`, `#board=`, `#article=`, `#greenhouse&seed=`) keep working unchanged (`routeOfHash` reads them, `withRoute` keeps them while their page is shown). `legacy.ts` not involved.

### Moderation
N/A: no content is created or displayed beyond pages that already apply all 3 layers. A `user=` link to a hidden author opens the same profile it opens today.

### Docs (`[ui]`)
- `ui/src/updates.ts`: entry 2026-12-09: the address bar now names the page (Chat, Settings, a profile…); refresh keeps you there, links to a page can be shared, editing the address opens that page.
- `#guide-modal`: one short `<details>` "🔗 Links to pages" (refresh stays, copy the address to share a page or a profile; nothing private is in it). Place near "🧭 Customizing appearance & shortcuts".
- `CHANGELOG.md`: `**NEW**` line under the current block, TASK-080, files.
- `README.md`: one bullet in Key Features ("Every page has its own link").
- `CONTEXT.md`: terms below (added by the architect now).

### New `CONTEXT.md` terms
- **Page route**, **Route keys**, decision **Hash is the page, shell is told** (added under `## Navigation`).

## Tasks
- [x] [core] core-1: create `ui/src/pageHash.ts` (`PAGE_NAMES`, `PageName`, `Route`, `ROUTE_KEYS`, `routeOfHash`, `withRoute`, `pageNameOfHash`, `shellHash`) as in the Plan; pure, no DOM, reuse `parseGreenhouseHash`, inline the `parseBoardHash` rule (no `boards.ts` import).
- [x] [core] core-2 (after: core-1): `ui/src/main.ts`: `railPageNames` map, `visibleRoute()`, `syncPageHash()`, call it from the per-page MutationObserver (both paths) and at the end of `openUserProfile`; `routedBoot` flag gates it.
  > note (builder): `syncPageHash` compares with `lastShellHash` (last hash the shell holds: sent by us or forwarded by it) besides `location.hash`. Back to an older entry makes the iframe hash right by itself (no `replaceState` needed) while the shell still shows the page just closed; comparing only with `location.hash` would never tell the shell. Also called right after `userProfileModal.style.display = "flex"` at the top of `openUserProfile` (profile to profile), not only at its end.
- [x] [core] core-3 (after: core-2): `ui/src/main.ts`: `openPageFromHash()` + `routeHash()`; boot (guest and signed-in) uses `routeHash(postLink)` and then sets `routedBoot`; in the signed-in path it runs after the Messenger chat is open; `page=welcome` is never applied.
  > note (builder): boot goes through `routeBootLink(postLink)` = `routeHash` + `routedBoot = true` + one `syncPageHash()` when the link names the feed (a page link writes itself via the observer; a `post=`/`user=` link may still wait for the network). The Messenger standalone sign-in path (no identity, returns after `openIdentityModal()`) never sets `routedBoot`: no hash sync there until reload. A guest opening `page=<identity-gated page>` keeps that hash until the next page change.
- [x] [core] core-4 (after: core-3): `ui/src/main.ts`: inbound shell `type:"hash"` branch in the existing message listener (source check, 8192 cut, `replaceState` never `location.hash`, equality / `routedBoot` / same-route guards, feed → `closeRailPages()`, `checkUrlInviteHash()`); popstate→hashchange traversal guard on the `checkUrlPostHash` hashchange listener.
- [x] [ui] ui-1: `ui/src/updates.ts` entry (2026-12-09) at the top of `UPDATES`.
- [x] [ui] ui-2: `ui/index.html` `#guide-modal`: "🔗 Links to pages" `<details>` next to "🧭 Customizing appearance & shortcuts".
- [x] [ui] ui-3: `README.md` Key Features bullet; `CHANGELOG.md` `**NEW**` line (TASK-080, files touched) under the current release block.
- [x] [test] test-1 (after: core-1): `ui/tests/pageHash.test.ts`: `routeOfHash` for every key family (page names valid/invalid, `user`/`wall` case and malformed key, `post`→feed, `article`+`author`, bare `greenhouse`, `greenhouse&seed=`, `seed=`, `board=…&author=`, empty, with/without `#`); `withRoute` keeps `auth_state=`/`esk=`/invite parts in order, replaces stale route keys (no accumulation across repeated calls), puts the route part first, returns the hash unchanged when the route already matches (article/seed/board/post links kept), returns `""` for feed with nothing else; `shellHash("")==="#"`; nothing but page names / 64-hex keys enters the output.
- [x] [test] test-2 (after: core-4, ui-1..3): `npm test` and `npm run build` green; check the main.ts wiring by reading: no `location.hash =` in the inbound path, `syncPageHash` skips when unchanged, boot routes from the captured `postLink`, Messenger order; AGENTS.md docs rules (updates.ts, guide, CHANGELOG, README, CONTEXT); close the spec and the `ISSUES.md` row.
  > tester (2026-12-09): `ui/tests/pageHash.test.ts` 21/21; `npm test` 910/910 (after `npm ci` in `ui/` and `attester/`: both checkouts had no `node_modules`); `npm run build` OK. Wiring read: inbound shell hash uses `replaceState` only; `syncPageHash` skips the iframe write when unchanged and the shell message when `lastShellHash` matches; boot routes the captured `postLink` via `routeBootLink`, after the chat opens in Messenger; every shell `type:"hash"` (main.ts `syncPageHash`, invite cleanup, `SafeStorage`) starts with `#`. Docs: updates.ts, guide, CHANGELOG (file list matches the diff), README, CONTEXT present. Moderation N/A, no contract change (no `cargo test`).

## Reopened (2026-12-09): two pages left out of sync
The goal is that *every* page visited updates the hash. Two cases from the builder's known limits break that:
1. Standalone Radica Messenger with no identity: `init()` returns after `openIdentityModal()` (main.ts ~8705) without `routeBootLink`, so `routedBoot` stays false and no page change ever reaches the hash or the shell until reload.
2. A `#page=<name>` link to a page the rail button refuses (e.g. a guest without identity, the button only toasts): the page never opens, the feed shows, and the hash keeps `page=<name>`; a refresh repeats the refusal.

## Reality check (reopen, 2026-12-09)
Read against `2dadaf8c` (`ui/src/main.ts`, `chatGlue.ts`, `mailGlue.ts`, `identity.ts`, `communitiesRail.ts`, `livingTree.ts`, `whoiam.ts`).

**Bug 1 reproduces.** `init()` (main.ts ~8701-8707): with no identity and `shouldStartInGuestMode(false, isMessengerApp)` false (standalone Messenger), it runs `hideBoot(); openIdentityModal(); return;`. No `routeBootLink` on that path, so `routedBoot` stays false and `syncPageHash()` (~7146) returns at its first line for the whole session.
Steps: standalone Radica Messenger, clear site data, node holds no `viso-session` / `local-seed` → Identity page shows, the address bar is not rewritten to `#page=identity`, and opening Settings / Guide / Updates from the rail leaves the iframe and shell hash unchanged. After sign-in, `restart()` (whoiam.ts ~348) reloads the plain `linkBase()` with no hash, so a link written on this path does not come back after sign-in: writing `page=identity` here is harmless.
Fix: `routeBootLink("")` just before that `return`. It sets `routedBoot` and syncs: `routeOfHash("")` is `feed`, so it calls `syncPageHash()` → `visibleRoute()` is `page:identity`. The boot link is **not** routed on this path, on purpose: a `#page=settings` or `#post=` link would open over the sign-in, and nothing past the sign-in works without a key. `withRoute` keeps non-route parts (invite params, `auth_state=`).

**Bug 2 as described (guest, identity-gated button) does not reproduce.** Every rail button that refuses for lack of identity goes through `requireIdentity` (main.ts:210), which calls `openIdentityModal()` (identity.ts ~324). That opens the Identity page synchronously, so its observer (~7263) fires and writes `page=identity`. In the guest boot, the click happens inside `routeBootLink` before `routedBoot = true`, but the observer runs as a microtask after `routeBootLink` returns, when `routedBoot` is already true. Each of the 16 buttons (all present in `index.html`), checked:
- identity-gated through `requireIdentity`, Identity page opens instead (hash becomes `page=identity`, never stale): `open-chat-btn` (chatGlue.ts ~567), `open-mail-btn` (`openMailModal`, mailGlue.ts ~466), `open-notifs-btn` (~7381), `blocklists-open-btn` (~1826);
- opens synchronously, cannot refuse: `open-identity-btn`, `settings-open-btn` (identity.ts ~324/332), `updates-open-btn`, `open-support-btn`, `guide-open-btn`, `greenhouse-open-btn`, `open-apps-btn`, `open-media-btn`, `open-communities-btn` (communitiesRail.ts ~217);
- **lazy, can end with no page open:** `open-articles-btn` (~8074), `open-music-btn` (~8123), `open-tree-btn` (livingTree.ts ~192). Each runs `closeRailPages(x)` and then opens the page in `.then()` of a dynamic import. If the chunk fails to load (gateway hiccup, a stale bundle after an update), the promise rejects, nothing opens, the feed shows, and the hash keeps `page=articles|music|tree` (at boot the link was not rewritten because it names a page; from the shell, `applyShellHash` has already written it). A refresh repeats it. While the chunk is still loading, the hash already says the page and the feed shows: this is transient and correct once it lands.
So the stale `page=` case that is real is a lazy page that fails to load. The fix the brief suggests still covers it, and any button that refuses in the future:
- `openPageFromHash`: `syncPageHash()` right after the `.click()`. After a refusal the hash names whatever is visible (feed, or `page:chat` in Messenger). After a lazy click it briefly names the feed, then the observer rewrites `page=<name>` when the page opens. From the shell path (`routedBoot` true) this is enough.
- Boot: `syncPageHash()` is a no-op while `routedBoot` is false, so `routeBootLink` must also sync after a **page** link, not only after a plain feed link. A `post=` / `user=` / `article=` / greenhouse / `board=` link may still be waiting for the network and stays untouched (unchanged rule). To keep this testable, the "may still wait" rule moves into `pageHash.ts` as a pure helper.

No product decision; proceeding.

## Plan (reopen)
- `ui/src/pageHash.ts` (`[core]`): add `export function isWaitingLink(hash: string): boolean`, true when the hash is a link that boot routes through `checkUrlPostHash` and that may still wait for the network: `pageNameOfHash(hash)` is null **and** (`routeOfHash(hash) !== "feed"` or it has a `post=` part). Accepts with or without `#`. `page=<valid name>` (`welcome` included) → false; `""`, `auth_state=` only, unknown `page=` → false; `post=`, `user=`/`wall=`, `article=`+`author=`, `greenhouse`/`seed=`, `board=…&author=` → true.
- `ui/src/main.ts` (`[core]`):
  1. Messenger no-identity path (~8704): `routeBootLink("")` after `openIdentityModal()`, before `return`, with a comment (sign-in first; the boot link is not applied; the hash now follows the pages).
  2. `openPageFromHash` (~7162): `syncPageHash()` after the `.click()` (only when it clicked), with a comment: a refused or failed page falls back to the visible route, a lazy page rewrites itself through the observer.
  3. `routeBootLink` (~7196): replace the inline feed/post condition with `if (!isWaitingLink(link)) syncPageHash();`. The comment says page links are synced too: the click already happened, and `routedBoot` was false during it.
- No wire-format, contract or stored-data change. Moderation N/A: no content is created or shown (unchanged from the Plan above).
- `CONTEXT.md`: add **Waiting link** under `## Navigation` (done by the architect now).
- Docs: no new user-facing capability (bug fix of the same feature). `updates.ts` / guide unchanged. `CHANGELOG.md` gets a `**FIX**` line from the tester (close step).

## Tasks (reopen)
- [x] [core] core-5: `ui/src/main.ts` Messenger no-identity boot path: call `routeBootLink("")` after `openIdentityModal()` and before `return` (bug 1).
- [x] [core] core-6 (after: core-5, same file): `ui/src/pageHash.ts` add `isWaitingLink(hash)` as in the Plan (reopen); `ui/src/main.ts` `openPageFromHash` calls `syncPageHash()` after the click; `routeBootLink` syncs when `!isWaitingLink(link)` (bug 2: a refused or failed page link falls back to the visible route).
- [x] [test] test-3 (after: core-5, core-6): `ui/tests/pageHash.test.ts`: `isWaitingLink` cases (every valid `page=` incl. `welcome` → false; `""`, `#`, `auth_state=` only, unknown `page=` → false; `post=`, `user=`, `wall=`, `article=`+`author=`, bare `greenhouse`, `seed=`, `board=…&author=` → true; with and without `#`). Read-check main.ts: the Messenger no-identity path reaches `routeBootLink("")` before `return` and does not route `postLink`; `openPageFromHash` syncs only after a click; `routeBootLink` uses `isWaitingLink`. Run `npm test` and `npm run build`. Add a `**FIX**` line for TASK-080 in `CHANGELOG.md`. Close the spec and the `ISSUES.md` row.
  > tester (2026-12-09): `ui/tests/pageHash.test.ts` 27/27 (6 new `isWaitingLink` tests: every `page=` incl. `welcome` → false with/without `#` and after `auth_state=`; `page=` wins over `post=`/`user=`; `""`, `#`, `auth_state=`/`esk=` only, unknown/empty/case-mismatched `page=`, empty `post=` → false; `post=`, `user=` (lower/upper), `wall=`, `article=`+`author=`, bare `greenhouse`, `greenhouse=`, `greenhouse&seed=`, `seed=`, `board=…&author=` → true with/without `#`; malformed `user=`/`wall=`, `article=` alone, `board=` with a bad owner → false; consistent with `withRoute`, which keeps a `post=` link on the feed route). `npm test` 916/916; `npm run build` OK (chunk size warning only). Read-check main.ts: the Messenger no-identity path calls `routeBootLink("")` after `openIdentityModal()` and before `return`, `postLink` not routed; `openPageFromHash` calls `syncPageHash()` only inside the `!isOpen(page)` branch after the click; `routeBootLink` syncs on `!isWaitingLink(link)`. CHANGELOG `**FIX**` line added. Docs: no new capability (updates.ts / guide / README unchanged, as planned); `CONTEXT.md` **Waiting link** present. Moderation N/A, no contract change.
  > end-to-end (orchestrator, 2026-12-09): a harness serving the real freenet-core `shell.html` + `shell_bridge.js` around the built app, driven by Playwright/Chrome, passed: boot `#page=settings` opens Settings and the shell keeps it; all 16 rail pages write `#page=<name>` to both iframe and shell (guest: gated pages land on `page=identity`); closing a page returns both to the feed; a typed `#user=<pk>` / `#page=guide` in the shell opens that page; shell Back reaches the app; every hash message to the shell starts with `#`; signed-in (same-origin variant for storage) all pages incl. chat/mail/notifs/blocklists sync, and F5 on `#page=music` reopens Music.
