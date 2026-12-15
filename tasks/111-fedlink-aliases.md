# TASK-111: move a Mastodon account's followers to the fedlink handle

## Context & Goal
A user tried Mastodon's "Move to a different account" towards their Radica handle on the fedlink bridge and got
"non reinvia a questo account" (`missing_also_known_as`): Mastodon moves followers only to an account whose actor
names the old one in `alsoKnownAs`. fedlink now keeps aliases per account (request `set_aliases`, fedlink `f8a3d85`);
Radica needs a way to set them for the claimed handle.

## Requirements
- `fedlinkWire.ts`: `set_aliases` request (`handle`, `aliases`), `OwnedAccount.also_known_as` (empty from older bridges).
- `fedlink.ts`: `setAliases(list)` for the claimed handle; handles/addresses checked like follow targets, at most 10,
  deduplicated, before any write.
- Identity → Fediverse: "Moving from another account" section: field with the current aliases, Save, the bridge's
  answer (saving, saved, refused with its reason, bridge too old).
- Updates entry, Guide, CHANGELOG.

## Reality check
The bridge already re-accepts the Follows Mastodon servers send after a Move; only the alias was missing. An older
bridge answers `set_aliases` with an unreadable-request `failed`, shown as "This bridge cannot do this yet."

## Tasks
- [x] [core] `fedlinkWire.ts`, `fedlink.ts`
- [x] [ui] `index.html` section and guide, `fediGlue.ts`, `updates.ts`
- [x] [test] `ui/tests/{fedlinkWire,fedlink,identityTabsMarkup}.test.ts`, `npm test`, `npm run build`

## Status
🟢 DONE (2026-12-14)
