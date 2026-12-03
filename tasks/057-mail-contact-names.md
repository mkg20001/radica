# TASK-057: Mail list shows saved contact names

## Context & Goal
In Mail, a sender or recipient saved in Contacts (e.g. "Clover") still shows as the long address `user@656o…` in the list and in the open mail. Show the contact's name instead.

## Requirements
- Pure `contactNameFor(raw, contacts)` in `ui/src/mailClient.ts` (match by `normalizeMailAddress`, ignore blank names).
- `mailGlue.ts`: list rows (From / To:) use the name; read view shows `Name <address>`. Unsaved addresses unchanged.
- Test in `ui/tests/mailClient.test.ts`; `updates.ts`. No guide entry (no new control).

## Status
🟢 DONE (2026-12-03)
