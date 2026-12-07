# TASK-064: sidebar slot choice lost after refresh in the web app

## Context & Goal
Users report that the 3 sidebar slots chosen in Settings (`radica_dashboard_slots_<pubkey>`, durable) revert to the default after a refresh in the sandboxed web app. `ui/src/main.ts` re-reads them right after `freenet.setIdentity`, before `await durable.ready`; `reapplyDurablePreferences()` does not cover them.

## Requirements
- The saved slots are applied after the node restores durable keys.
- Check other durable UI preferences for the same gap (pinned apps, walkie-talkie, others in `storageKeys.ts`) and fix only real ones.
- Smallest change.

## Status
🟢 DONE (2026-12-07)

## Reality check (2026-12-07)
Confirmed by reading the code (not reproduced in a browser). `durable.start()` is called, not awaited, by `freenet.setIdentity`; `ui/src/main.ts` re-reads the slots on the very next line, so in the sandbox the key is not restored yet and the default stays.

Other durable UI preferences:
- `radica_walkie_talkie`: **same gap**. `createChatVoiceController` reads it once at construction (`initChatGlue`, before sign-in).
- No gap: theme, accent, full width, language (`reapplyDurablePreferences`); text size (`durable.ready.then`); pinned apps, pinned chats, saved posts, boards, dismissed notifications (read when rendered).

Repro: sandboxed web app, change a sidebar slot (or turn Walkie-Talkie on), refresh: the default (or off) is back.

## Plan
Use the existing text-size pattern (`preferences.ts`): `void durable.ready.then(...)`.
- `ui/src/main.ts`: next to the module-level `paintDashboardSlotSelects` / `applyDashboardSlots` calls, re-apply on `durable.ready` (`currentIdentity` is set before `setIdentity`, so the per-persona key is right). The existing re-read after `setIdentity` stays: it applies instantly when page storage still holds the key.
- `ui/src/chatVoiceController.ts`: on `durable.ready`, `walkieQueue.setEnabled(readWalkieEnabled(deps.store))` then `syncWalkieUi()`.
- No data shape, signed message or contract change. No new user content, so no moderation change. No new `CONTEXT.md` terms.

## Tasks
- [x] [core] `ui/src/chatVoiceController.ts`: re-read the Walkie-Talkie setting on `durable.ready` and sync its UI.
- [x] [ui] `ui/src/main.ts`: re-apply and repaint the sidebar slots on `durable.ready`; add a short fix entry in `ui/src/updates.ts` (no `#guide-modal` change).
- [x] [test] (after: core, ui) Run `npm test` and `npm run build`; check both re-reads happen after `durable.ready` (add a unit test only if the controller can be built in Node without DOM stubs); `CHANGELOG.md` entry; close the spec and its `ISSUES.md` row.
