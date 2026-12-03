# TASK-053: Sync Mail Sent, Drafts and Contacts across devices

## Context & Goal
In Mail, the Inbox comes from the network (`syncFreenetMailInbox`), so it is the same on every device. Sent, Drafts and Contacts live only in the device's local storage (`loadMailStore` / `loadMailContacts` in `ui/src/mailClient.ts`, via `safeStorage`). The maintainer sent 2 mails from the web: on the phone Sent is empty and Contacts shows 2 instead of 3. Goal: the same Sent, Drafts and Contacts on every device of the same identity.

## Requirements
- Each device publishes its Sent copies, Drafts and Contacts to the network encrypted for the owner only (key derived from the identity, never sent in clear), and merges what other devices published.
- Reuse an existing per-user encrypted store if Radica has one (e.g. the delegate, a private log, Orto vault pattern); no new contract if avoidable.
- Merge by message id / contact address; deletions must propagate (tombstones), so a deleted mail or contact does not come back.
- Old local-only data is uploaded on first sync (migration, `legacy.ts` if a format changes).
- No secret (private key, fmail identity) written to window / console / storage in clear (TASK-048 rule).
- Size limits: cap what is synced (e.g. last N sent, body size) and say so in the spec.
- Guide entry for Mail, `updates.ts`, `CHANGELOG.md`.
- Tests: unit test on merge and tombstones; e2e if feasible.

## Status
🟡 IN PROGRESS
