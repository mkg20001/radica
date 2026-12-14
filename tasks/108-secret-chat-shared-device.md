# TASK-108: two clients on one node share a Secret Chat device key, messages become unreadable

## Context & Goal
Reported by the maintainer (2026-12-14, screenshot): with Radica web (Brave) and Radica Desktop on the same computer and
persona, Secret Chat messages, incoming and own, show `[Secret message - unable to decrypt or forward secrecy key
expired]` in both. It happens when a chat is read on one client and answered from the other.

Suspected cause (from reading the code, **not yet reproduced**): TASK-079 assumes every client is its own Secret Chat
device, but `radica_secret_device_`, `radica_secret_sessions` and `radica_secret_plain_` are durable keys
(`ui/src/storageKeys.ts`), copied to the node's delegate by `ui/src/durable.ts`. A second client on the same node restores
the same device key and ratchet sessions; the two then advance apart, overwrite each other's package, and "page wins" on
restore keeps one client from getting the plain text the other decrypted.

## Requirements
- Reproduce first: a failing test with two clients (two page stores, one delegate store).
- A client with its own persistent storage (Desktop, Messenger, Android, browser with localStorage) is its own Secret
  Chat device: its device key and sessions are never restored from, or written over, another client's.
- A sandboxed web page without localStorage must still keep its Secret Chats across a refresh (the reason the delegate
  copy exists).
- A native client must not delete or overwrite the web client's secret entries in the shared package.
- Existing installs that already hold the shared key must end up with distinct keys without the user doing anything.
  Plain text already decrypted on a client stays readable there.
- Old messages that are already unreadable need not be recovered. No wire format change: older peers keep working.
- The case that stays shared (for example two sandboxed browsers on one node) is either handled or told to the user.
- `npm test`, `npm run build`; `CONTEXT.md` (Secret Chat invariants), `CHANGELOG.md` under 5.9.0, `updates.ts`, the
  guide's Secret Chat text.

## Status
🟢 DONE (2026-12-14)

## Reality check (2026-12-14)
The suspected cause is **confirmed**, with two corrections. A throwaway script (two `createDurable` page stores, one
delegate map) showed: the second client restores the first one's device key, and after the second saves, the first gets
the second's `radica_secret_plain_` back on refresh.

Two separate defects, both in `ui/src/durable.ts`:
1. **Copy.** `start()` fills every durable key the page lacks, so a second client on the node adopts the device key and
   ratchet sessions of the first.
2. **Overwrite.** `save()` rebuilds `durable:<persona>` from this page only, so any client replaces another's entries.
   Distinct keys alone would not fix it.

Why both directions turn unreadable: with one device key there is no own-copy for "the other device" (`sealingMode`
drops `dev.pub` from `ownKeys`), so a message sent on A has no plain text on B; incoming ones open once per session
snapshot, and the two snapshots fork.

Which clients have persistent page storage of their own:

| Client | Own storage | Delegate slot (`delegate/src/lib.rs` `slot`) |
|---|---|---|
| Browser in Freenet's sandboxed shell (Brave) | **none**: `localStorage` throws, secrets never go in `window.name`/hash | `sk/<app id>` |
| Desktop, Desktop Messenger | native bridge, `storage.json` (**one file for both**, `apps/desktop/src/web.rs` `profile_paths`) | `sk/<app id>` |
| Android, Android Messenger | native bridge, one file per app (separate `applicationId`) | `sk/<app id>` |
| Vite dev | `localStorage` | `sk/dev` |
| Terminal chat (`ui/cli`) | bridge from `node-bridge.ts`, `$RADICA_HOME/storage.json` | `sk/dev` |

So the reported pair is Desktop (own storage) and Brave (none: it lives entirely on the delegate copy). There is no
"browser inside Freenet with localStorage". Web/Desktop/Android never share a slot with CLI/Vite dev.

Found, **not** part of this task (follow-up candidates):
- Desktop Radica and Desktop Messenger share `storage.json`; run together, each rewrites the whole file from memory.
- The Desktop init script seeds `__radicaNative` with the blob read at launch, so a page reload inside the app
  ("Reload now") goes back to launch-time storage.

## Plan
No wire format change, no delegate (wasm) change, no desktop/Android release: the web app ships it to every client.

**Own storage** = `__radicaNative` with `getAll`/`setAll`, or working `localStorage`: new `SafeStorage.persistent()`.

**Per-device keys** (`perDevice: true` in `storageKeys.ts`): `radica_secret_device_`, `radica_secret_sessions`,
`radica_secret_plain_`, `radica_secret_failed_`. Peers, removed, burned, TTL stay shared.

**Two delegate packages**, same chunking code for both:
- `durable:<persona>` (chunks `…:<n>`): every durable key **except** per-device ones. All clients, as today.
- `durable:<persona>:device` (chunks `…:device:<n>`): per-device keys. Read into the page and written **only by a
  client without own storage**. A client with own storage never restores them and never writes it (except step 1).

`durable.start(who)`:
1. Device package absent and the old shared package holds per-device keys: copy them into the device package (whoever
   runs first, Desktop included), read it back, and only then allow rewriting the shared package.
2. A package whose read failed is not written this session. Needs a throwing `nodeRead` in `delegate.ts` (`nodeGet`
   today returns null for "missing" and for "node did not answer").
3. Own storage and the node's device key equals the page's `radica_secret_device_<who>` (a copied key):
   `rotateSharedDeviceKey`: move it to `radica_secret_device_prev_<who>`, clear the slot (a new key is made lazily and
   announced by `announceDevice`), retire all of my v2 sessions (`retireAllDrSessions`). Plain texts stay.
4. Restore missing keys ("page wins"): shared keys for all; per-device keys only without own storage.

No flag is needed: after step 3 the two keys differ. The sandboxed client keeps the old key, so it changes nothing.

**Previous key, read only** (`secretChatTransport.ts`): `readSecretChat` also opens *incoming* copies sealed to the
previous key, so messages waiting unread at the upgrade are not lost (a Desktop-only user rotates once too). It is never
announced or used for new messages. `editSecretMessage` of a message sealed with it throws ("delete it and send it
again"): shortcut, one-off and only for messages sent before the upgrade.

**Migration effect**: no user action. Each client with own storage gets a new key once; the old one stays listed under
Devices and drops out of Secret Chats 30 days after no client announces it. Must not be revoked while a browser uses it.

**What stays shared, and its risk**
- Two clients without storage on one node and persona (two sandboxed browsers, or two tabs): one key and one set of
  sessions, same symptom as today. A sandboxed page has nowhere to keep an identity of its own, so this is told to the
  user (guide, updates): use Secret Chats in one browser, or in an app.
- Desktop Radica and Desktop Messenger on one computer: one `storage.json`, so one device; unsafe only if both run at
  once. Told in the guide; a per-mode file needs a desktop release and its own task.
- Shared-package keys (peers, blocks, pins) stay last-writer-wins, as today.
- A client with own storage whose storage is wiped or reinstalled no longer gets Secret Chat plain text back from the
  node (a State backup still carries it).
- A browser tab still running the old web code while an app migrates may lose the plain texts it decrypts before its
  reload.

**Files**: `ui/src/{storageKeys,storage,delegate,durable,secretRatchet,secretChatTransport}.ts`, `ui/index.html`,
`ui/src/updates.ts`, `ui/tests/{durable,secretChatTransport}.test.ts`, `CHANGELOG.md`, `CONTEXT.md` (done). No change in
`freenet.ts`, `ui/cli`, `apps/`.

**Moderation**: no new user content, publishing or display path; the three layers are unchanged.

**CONTEXT.md**: "Own storage", "Per-device key", "Previous device key".

## Tasks
> 2026-12-14: core-2 fixed (prev key on incoming only); durable + transport tests 47/47, npm test 1610/1626 (16 pre-existing), tsc and build:ui ok. The fail notes below are resolved.
- [x] [test] test-1: failing tests in `ui/tests/durable.test.ts`, two stores (`persistent: () => true` and none), one
  node: own-storage client restores no per-device key, does not overwrite the other's, restores shared keys.
- [x] [core] core-1: `perDevice` rule and `isPerDeviceStorageKey` (`storageKeys.ts`), `SafeStorage.persistent()`
  (`storage.ts`), throwing `nodeRead` with `nodeGet` wrapping it (`delegate.ts`).
- [x] [core] core-2: `retireAllDrSessions(store, me)` (`secretRatchet.ts`); `rotateSharedDeviceKey`, previous-key read
  of incoming copies, edit refusal (`secretChatTransport.ts`).
  > fail: Desktop cannot read its own post-upgrade messages: `'[Secret message - unable to decrypt or forward secrecy key expired]' !== 'da desktop'`.
  > `readSecretChat` picks `prev` for MY message too (it carries the web device's own copy, `copies[prev.pub]`), swaps `text`
  > for that copy, so the kept plain text's tag no longer matches. `prev` must apply to incoming only. In a throwaway copy,
  > `(k === dev || m.sender !== me) && (...)` in the `[dev, prev].find` predicate made all 47 durable + transport tests pass.
- [x] [core] core-3 (after: core-1, core-2): `durable.ts` two packages, steps 1-4 above; optional
  `DurableStore.persistent`; the `durable` singleton reads through `nodeRead`.
- [x] [ui] ui-1: `#guide-modal` Secret Chat entries and the Devices "How it works" in `ui/index.html` (app and browser
  are separate devices; one extra old row after the update, do not revoke it while a browser uses it; two browsers on one
  node share; do not run Desktop and Messenger together); `updates.ts` entry above the uncommitted 1.5.0 one. Leave the
  other uncommitted release edits.
- [x] [test] test-2 (after: core-3): in `durable.test.ts`: legacy package migrated whichever client runs first (chunked
  too); copied key rotated once and stable on the next start; different keys untouched; failed read or unconfirmed device
  write leaves the node package intact; sandbox refresh keeps sessions, plain text and key.
- [x] [test] test-3 (after: core-3): in `secretChatTransport.test.ts`: web and Desktop with one copied key, after
  `start()` read-on-one/answer-on-other works both ways; unread message sealed to the old key opens on both; old plain
  text stays; edit of a pre-upgrade message throws.
  > fail: test written (both start orders), fails on core-2 above; tick once it passes.
- [x] [test] test-4 (after: test-2, test-3, ui-1): `npm test`, `npm run build`, `CHANGELOG.md` line under 5.9.0, check
  CONTEXT.md and guide against the code, close the spec. No e2e (Linux only, no desktop code changed); any browser check
  on port 5199 only (no delegate there).
  > 2026-12-14: `npm test` 1608/1626 (2 = test-3; 5 = untracked `cardRedraw.test.ts`; 11 Windows path/CRLF failures,
  > unrelated), `npm run build:ui` ok, CHANGELOG/CONTEXT/guide done. Left: rerun after core-2, then DONE here and in ISSUES.md.
