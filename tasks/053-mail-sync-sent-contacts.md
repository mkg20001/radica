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

## Reality check (2026-12-03)
- Confirmed: Sent, Drafts and Contacts are page storage only. `sendMailMessage` / `saveDraftMessage` push into `radica_fmail_store_<pk>` (`saveMailStore`), `saveMailContact` / `deleteMailContact` write `radica_fmail_contacts_<pk>`, `deleteMailMessage` adds to `radica_fmail_deleted_<pk>` (`DELETED_KEY`, ids only, last 500). These keys are durable (`storageKeys.ts`), but the durable package is copied to *this node's* delegate (`durable:<persona>`), so it never reaches another device. Nothing shipped yet (`updates.ts`, `git log`).
- Freenet Mail has no network Sent folder: the v1 inbox contract holds only received messages, native Freemail keeps Sent in its local delegate. Nothing to reuse there.
- No per-user encrypted cross-device store exists. What exists: the log contract's owner logs `<name>/<pubkey>` (owner needs no PoW, an author's newer entry replaces the older under the same id, owner entries are never evicted, `MAX_BODY` 64 KiB) and logfold's state slots (`stateSlotFor` / `STATE_SUBJECT`: one entry per subject, newest wins). Read marks use them in clear in `inbox/<me>`; Notes use the DM log sealed per device. Neither fits mail (clear text / shown in Messenger).
- The Freenet Mail identity is derived from `currentIdentity.secretKey` (`deriveMailIdentity`), so every device that shares the inbox shares `identity.seeds`: a key derived from them is exactly "the devices of this mailbox". A device with another key has another inbox and simply cannot open these entries.
- `mailGlue.ts` already reaches the fmail identity only through `deps.getOrDeriveFmailIdentity()` (TASK-048); keep it that way.

## Plan
Approach: a new owner log `mailbox/<me>` on the existing log contract (no new contract, no contract rebuild). One state-slot entry per synced record, body sealed with a key derived from the mail seeds. The local store stays the UI's cache; the log is the merge point.

**Key and slot** (`ui/src/mailSync.ts`, new, pure + WebCrypto):
- `encKey = hkdf(sha256, seeds.mlDsaSeed || seeds.mlKemSeed, "radica-mail-sync", "v1 enc", 32)`, `macKey` = same with `"v1 slot"`. Computed in memory from the `FreenetMailIdentity` passed in, cached in a `WeakMap<FreenetMailIdentity, ...>`; never stored, never on `window`, never logged (TASK-048 rule). Encrypt with `encryptWithSymmetricKey` / `decryptWithSymmetricKey` (`crypto.ts`, `sym:` AES-256-GCM).
- `slot = hex(hmac(sha256, macKey, kind + "|" + id)).slice(0, 24)`: the public entry says nothing about which mail or contact it is.
- Entry body: `{ type: "mail_item", slot, data: "sym:..." }`. Plaintext of `data`: `{ v: 1, kind: "sent" | "drafts" | "contacts" | "inbox", id, at, item? , deleted?: true }`. `id` = message id, or the lowercased normalized address for contacts. `inbox` is tombstone-only (inbox mail itself comes from the inbox contract). On open: drop if not authored by me, not decryptable, `v` unknown, `slot` != HMAC of its own kind|id, or the item fails shape checks (strings, length caps). No console output of content.
- `logfold.ts`: add `mail_item: (b) => b.slot` to `STATE_SUBJECT`, so `logStore.append` writes it under `stateSlot("mail_item", slot)` and the contract keeps only the newest per record.

**Merge rules** (`mergeMailSync(local, contacts, remoteRecords)`, pure, unit-tested):
- Per slot, newest entry wins (contract + log store already do LWW by signed `ts`; `at` in the plaintext is used against local versions).
- Remote live record: add if missing locally; replace if `at` > local version (sent: immutable, add only; drafts: `timestamp`; contacts: `addedAt`). Never add a mail id present in `deletedMailIds`.
- Remote tombstone: remove the local record if its version <= `at`; for mail ids also `rememberDeletedMailId` so the inbox sync does not bring it back.
- Contact re-added after a delete: `saveMailContact` sets a fresh `addedAt` and publishes a live record with a newer `ts`, so it wins.
- Local record with no slot in the log (migration and anything written offline before): publish it. Only once `freenet.hasLoadedLog("mailbox/<me>")` is true, else a not-yet-fetched log would make every record look missing and a re-upload could beat a remote tombstone.

**Caps** (constants in `mailSync.ts`):
- Record plaintext <= 28,000 UTF-8 bytes (hex ciphertext + JSON stays under `MAX_BODY` 64 KiB). Longer `content` is cut to fit and the record carries `truncated: true`; the device that wrote it keeps the full text.
- Upload on migration/reconcile: newest 200 Sent, newest 50 Drafts, 500 Contacts, inbox tombstones from `radica_fmail_deleted_` (already capped 500). Every new mutation after that is published.
- Log growth: tombstones keep their slot forever (the contract cannot delete). Each record costs one entry for life; at ~10,000 entries validation nears the node's per-call budget. Out of scope here; noted as a risk (future: pack old tombstones).

**Write path**: `publishMailItem(freenet, identity, kind, record)` / `publishMailTombstone(freenet, identity, kind, id)` call a new public `freenet.appendMailbox(body)` (wraps private `logAppend("mailbox/<me>", body)`; offline entries are kept locally and retried by `logStore`). `sendMailMessage` publishes the Sent record and the auto-learned contact itself (it already has `freenet` and `identity`). The other mutations are published from `mailGlue.ts`.
**Read path**: `syncMailFolders(pubkey, identity, freenet)`: `freenet.refreshLog("mailbox/<me>", force)` (subscribes too), `freenet.mailboxEntries()`, open, `mergeMailSync`, `saveMailStore` / contacts save, publish missing locals. Called first thing in `syncFreenetMailInbox` (before its early returns), so every existing sync point (modal open, Refresh, inbox subscription, unblock) also syncs folders. Returns `{ changed }`.
**legacy.ts**: `mailbox/` logs were born after log v2: make `canHaveLegacy` skip ids starting with `log:mailbox/` (no lookup of older generations). No local format changes: `radica_fmail_store_`, `radica_fmail_contacts_`, `radica_fmail_deleted_` keep their shapes, so old data stays readable and is uploaded by the reconcile rule. `freenet_log_mailbox/...` holds ciphertext only and is not hash-safe (not copied to `#auth_state=` / `window.name`).

**Files**: new `ui/src/mailSync.ts`; `ui/src/mailClient.ts` (call sync in `syncFreenetMailInbox`, publish in `sendMailMessage`, export `rememberDeletedMailId` / `deletedMailIds` for mailSync, contacts write helper); `ui/src/freenet.ts` (`appendMailbox`, `mailboxEntries`); `ui/src/logfold.ts` (`STATE_SUBJECT`); `ui/src/legacy.ts`; `ui/src/mailGlue.ts` (publish calls, rerender after sync); `ui/index.html` `#guide-modal`; `ui/src/updates.ts`; `CHANGELOG.md`; `README.md` (Radica Mail line); `CONTEXT.md`; tests `ui/tests/mailSync.test.ts`, `ui/tests/mailClient.test.ts`.

**Moderation (3 layers)**: not applicable. Records are the owner's own Sent/Drafts/Contacts, sealed to the owner, never shown to anyone else; no new public content. Inbox moderation (blocked senders) is unchanged; a blocked sender's mail is still not stored.

**Security**: mail seeds reach `mailSync.ts` only as the `FreenetMailIdentity` argument; derived keys are non-persisted, non-extractable where WebCrypto allows; no key, plaintext record or address in `console`, `window`, storage or entry ids. Public metadata that remains: number of records, entry times, ciphertext sizes in `mailbox/<me>`.

**CONTEXT.md**: new term **Mail sync log** (added under Mail).

## Tasks
- [x] [core] core-1: `ui/src/mailSync.ts` with key/slot derivation, `sealMailRecord` / `openMailRecord` (shape checks, size cap + `truncated`), pure `mergeMailSync`, caps constants; `ui/src/logfold.ts` add `mail_item` to `STATE_SUBJECT`.
  > fixed (builder): `fitMailRecord` binary-searches the longest prefix whose record JSON fits `MAX_RECORD_BYTES` (no split surrogate pair). First sync publishes in batches of `PUBLISH_BATCH` = 50 through `LogStore.appendMany` (one store write, one apply, one network update per batch, yielding between); `freenet.appendMailbox` now takes an array.
- [x] [core] core-2 (after: core-1): `ui/src/freenet.ts` public `appendMailbox(body)` and `mailboxEntries()` (own entries of `mailbox/<me>`); `ui/src/legacy.ts` skip legacy lookup for `log:mailbox/`.
- [x] [core] core-3 (after: core-2): `mailSync.ts` `publishMailItem` / `publishMailTombstone` / `syncMailFolders` (refresh, merge, save, publish missing locals only when `hasLoadedLog`); `ui/src/mailClient.ts`: call `syncMailFolders` at the start of `syncFreenetMailInbox` (not behind its early returns), publish Sent + auto-learned contact in `sendMailMessage`, export what mailSync needs (`deletedMailIds`, `rememberDeletedMailId`, a contacts save).
- [x] [ui] ui-1 (after: core-3): `ui/src/mailGlue.ts` publish after `saveDraftMessage` (Save draft), `deleteMailMessage` (Delete, draft removed after Send: tombstone kind from the message's folder, `inbox` for inbox mail), `saveMailContact` (both add-contact paths) and `deleteMailContact` (both); rerender list and badges when a sync reports changes. Never pass or print key material.
  > note (builder): use `publishMailItem(freenet, fmail, "drafts" | "contacts", item)` and `publishMailTombstone(freenet, fmail, kind, id)` from `mailSync.ts` (contacts: pass the address as `id`); `sendMailMessage` already publishes Sent + the learned contact. `syncFreenetMailInbox` now returns `foldersChanged: true` when Sent/Drafts/Contacts changed: rerender then. A `mailbox/<me>` change pushed by the node is merged on the next `syncFreenetMailInbox`, not live.
- [x] [ui] ui-2: `#guide-modal` Mail section: Sent, Drafts and Contacts follow you to every device with the same identity, sealed to you; very long mails sync cut short; `ui/src/updates.ts` entry (2026-12-03 or ship date); `CHANGELOG.md`; `README.md` Radica Mail line.
- [x] [test] test-1 (after: core-1): `ui/tests/mailSync.test.ts`: seal/open round trip; another identity's seeds cannot open and its entries are ignored; slot and body leak no id/address/subject; LWW (newer draft wins, older ignored); tombstone removes and lands in deleted ids; tombstone older than a re-added contact loses; sent never overwritten; deleted id never re-added; oversized content truncated under 64 KiB body with `truncated`; caps (200/50/500).
- [x] [test] test-2 (after: core-3, ui-1): extend `ui/tests/mailClient.test.ts`: `syncFreenetMailInbox` with a fake `freenet` runs the folder sync even when the inbox is empty or unreadable; migration uploads local records only after the log is loaded. Run `npm test`, `npm run build`, `graphify update .`; grep that no `console.*` in `mailSync.ts` prints records or keys; check guide, updates, CHANGELOG, README; close the spec.

## Decisions (user, 2026-12-03)
1. Inbox deletions sync: yes.
2. Read/unread, blocked senders, alias: follow-up task, not here.
3. Caps OK.

## Open questions (answered above)
1. Inbox deletions also sync (tombstone only), so a mail deleted on the phone disappears on the web too. Included because it is the same mechanism and the same complaint; drop if unwanted.
2. Not synced here: inbox read/unread state, blocked senders (`radica_mail_blocked_`), mail alias. Follow-up task or never?
3. Caps 200 Sent / 50 Drafts / 500 Contacts / 28 KB per mail: OK?

## Status
🟢 DONE (2026-12-03)
