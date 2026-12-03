# TASK-055: Clover Search and Fedlink in the ecosystem

## Context & Goal
clover made two apps: Clover Search (search engine, Freenet site `933fpshxJ83kA3CAPRqLqqPJge1bbdbZtqLwDAfZsEvN`) and Fedlink (`https://radica.freenet-fedlink.com`, a bridge between Radica and ActivityPub). Add both to the Ecosystem list and the Apps launcher; Fedlink runs outside Freenet and must say so.

## Requirements
- `ECOSYSTEM` in `ui/src/ecosystem.ts`: Clover Search (launcher "Search", on node), Fedlink (launcher "Fediverse Bridge", new `web` field, no key).
- `hrefOf` uses `web` when there is no key. Ecosystem card badge "Outside Freenet"; launcher card badge "⚠ Outside Freenet" and button "Open website ↗".
- Guide app list, `updates.ts`. Tests in `ui/tests/ecosystem.test.ts`.

## Status
🟢 DONE (2026-12-03)
