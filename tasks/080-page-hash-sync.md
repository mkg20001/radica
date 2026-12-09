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
🟡 IN_PROGRESS
