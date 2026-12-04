# TASK-058: Mail sync first upload + edit contact

## Context & Goal
Desktop showed contact names, phone did not. `mailbox/<me>` log never published: GET of an unpublished contract times out instead of "not found", so `hasLoadedLog` stays false and TASK-053 sync never uploads (deadlock). Maintainer also asked to edit a contact.

## Requirements
- `mailSync.ts`: count failed fetches per identity; after `EMPTY_LOG_AFTER_MISSES` (2) misses with no known entry, treat log as empty and upload. Known entries: never.
- `mailGlue.ts`: ✏️ button per contact opens the contact modal in edit mode (title "Edit Contact", address read-only, name prefilled). Save reuses `saveMailContact` (same address replaces, `addedAt` now) so it syncs.
- Test in `ui/tests/mailClient.test.ts`; `updates.ts`; guide line. No secrets touched.

## Status
🟢 DONE (2026-12-04)
