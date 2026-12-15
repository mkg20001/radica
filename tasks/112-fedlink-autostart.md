# TASK-112: the fediverse bridge starts with the app after a reload

## Context & Goal
After a reload the fediverse feed and Identity → Fediverse stay empty until the user opens the Fediverse tab and waits
for it to connect; from then on it works until the next reload. Cause: at startup `fediSignedIn()` (`fediGlue.ts`)
starts polling only when the fedlink cache (`radica_fedlink_<persona>_<bridge key>`, `safeStorage`) shows a claimed
account. That cache is not durable, and in Freenet's sandboxed shell page storage does not survive a reload, so the
cache is empty at boot and nothing starts.

Goal: a persona that claimed a handle on this bridge has the bridge running right after every start, also after a
clean reload that lost all page storage, without opening the tab.

## Requirements
- A small durable marker per persona and bridge (handle claimed; optionally the meta contract key), kept by the node's
  delegate through `durable.ts` like the other durable keys. Not the whole fedlink cache: the inbox can reach 512 KB,
  over the delegate's 256 KB package.
- Written when a snapshot first shows the handle claimed; removed on sign-out and when the bridge key changes.
- `fediSignedIn()` (after `durable.ready`) starts polling when the marker or the cached persona says claimed.
- Optional: the cached meta contract key skips the pointer lookup at boot, falling back to the pointer when the meta GET
  or its signed-config check fails. The signed config is always fetched and checked.
- A persona that never claimed keeps today's behaviour: nothing talks to the bridge until the tab is opened.
- Unit tests for the marker lifecycle and the startup decision.
- E2E in the headless harness (`ui/testnet/e2e/fedlink.mjs` or a new step): after the claim, drop the page storage and
  reload (clean reload, node and delegate kept); without opening Identity → Fediverse, the bridge connects and the
  claimed state / fediverse feed comes back.
- Updates entry, CHANGELOG (a fix: no Guide or README change unless behaviour visible to users changes).

## Status
⚪ TODO
