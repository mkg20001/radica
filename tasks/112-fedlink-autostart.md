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
🟢 DONE (2026-12-15)

## Reality check (2026-12-15)
Nothing of this task has shipped (`git log`, `updates.ts` top entry is 2026-12-14). The cause in Context holds, checked in code:
- Boot: `main.ts` ~9159 `await durable.ready`, then ~9165 `void fediSignedIn()`. `fediSignedIn` (`fediGlue.ts` ~216) starts
  only when `c.cachedPersona()` has a claimed account, or the Fediverse tab is open.
- `cachedPersona()` → `readCache` (`fedlink.ts` ~335): `radica_fedlink_<persona>_<bridge key>` through `deps.store`
  (`safeStorage`), and only when the cache's `appKey` equals today's app key. The `radica_fedlink_` rule in `storageKeys.ts`
  has no flags (not durable, not sensitive, not hash-safe). In the sandboxed shell that cache is gone after a reload, so
  nothing starts.
- `durable.start(persona)` runs in `freenet.ts` ~803 at sign-in. Before it resolves `ready`, it writes each restored key
  into `safeStorage` (`store.setItem`, only when the page does not hold it). So a durable marker is in `safeStorage` by
  the time `fediSignedIn` runs. When the node read fails, `ready` still resolves with nothing restored: no autostart in
  that session, which is today's behaviour.
- Rule matching in `storageKeys.ts` is a union, not first-match or longest-match. `isDurableStorageKey` is
  `DURABLE_PREFIXES.some(startsWith)`, and the generic `radica_fedlink_` rule sets no flag. So a
  `radica_fedlink_claimed_` rule with `durable: true` works whatever its position. It still goes before the generic line
  so the list reads correctly.
- Removal reaches the node. `safeStorage.removeItem` calls `onWrite` (`storage.ts` ~554), which schedules a durable
  save (1.5 s) that rewrites the package without the key. Sign-out is `stopFediverse()` → `await signOut()` →
  `restart()` (`identity.ts` ~404). That save is not awaited, and `pagehide`'s `durable.flush()` is fire-and-forget, so
  a removed marker could come back at the next sign-in. Sign-out must await `durable.flush()`.
- `isFedlinkCacheKey(k, persona)` matches only `radica_fedlink_<persona>_…`. A marker under its own prefix has to be
  added there, or `dropFedlinkCache(persona)` (sign-out) misses it. `dropFedlinkCache()` with no argument (bridge key
  change in `saveFedlinkBridge` / `resetFedlinkBridge`) already matches any `radica_fedlink_*` key except the two
  settings.
- Shared vs per-device: both durable packages live in this node's delegate, so "shared" means every client of this
  node, not every device. Every client of the node also gets the same app key, because `getAppKeySecret` lets the
  node's key win. A claim belongs to the persona on the bridge, so the marker goes in the shared package. Making it
  per-device would restore it only into storage-less clients and gain nothing.
- E2E: `fedlink.mjs` has no reload. The harness (`harness.mjs`) has no reload or restart helper; scripts get
  `h.page(w).eval`, `clickElement`, `waitForRadica`, `screenshot`. The desktop app's `safeStorage` backend is
  `window.__radicaNative` (file-backed, `<harness state>/desktop/storage-testnet.json`). Its init script carries the
  blob read **once at app launch** (`web.rs` ~822, `var initial = <startup blob>`). Any reload inside the running app
  therefore gets the launch-time blob back, not what was written since, plus `window.name` and the hash. Consequence for
  the test: a reload after the claim loses the fedlink cache only when the blob read at launch held none. That holds in
  the CI sequence (earlier steps run `--no-fedlink`) but not on a local rerun of the step. So the harness needs a
  `--drop-storage <prefix>` option that strips those keys from A's storage file before A starts.
- The task is a bug fix: the failing case is the e2e phase below, run on the current code (it times out with the
  bridge "Not connected" and no fediverse card). No product decision is open.

## Plan
**Marker.** Key `radica_fedlink_claimed_<persona hex>_<bridge key base58>`, value `{"v":1,"handle":"@…"}`.
- `handle` is for logs and debugging only. Any value that parses as `v: 1` with a string `handle` counts as claimed;
  damaged or other values count as not claimed.
- Under the `radica_fedlink_` family, so the existing `dropFedlinkCache()` (bridge key change) removes it. A persona
  hex never equals `claimed`, so it cannot collide with a cache key.
- Shared durable package (not `perDevice`), not sensitive, not hash-safe. About 100 bytes per persona and bridge,
  inside the 256 KB package. The inbox cache stays non-durable.
- No `metaKey` in the marker: the optional pointer skip is left out (a follow-up if boot time needs it). It would add a
  fallback path and its tests for one GET; the signed config is fetched and checked either way.

**Lifecycle**
- **Write** in `FedlinkClient.readStatus()` (`fedlink.ts`, through `deps.store`). When `radicaAccount(status.persona)`
  finds a claimed account, set the marker, but only when its stored value differs: a durable write each minute would
  rewrite the node package each poll.
- **Remove** in `readStatus()` when `status.persona` is non-null and has no claimed account (the bridge says
  unclaimed). A null persona means the bridge has not seen this device's registration yet; then the marker is left
  alone.
- **Sign-out**: `dropFedlinkCache(persona)` removes the marker; `isFedlinkCacheKey` is extended. `stopFediverse()`
  becomes async and awaits `durable.flush()`; `handleSignOut` awaits it before `signOut()` / `restart()`.
- **Bridge key change**: `dropFedlinkCache()` in `saveFedlinkBridge` / `resetFedlinkBridge` already removes every
  marker on this client. Other personas' node packages may keep an old-bridge marker. That is harmless: the key names
  the bridge, and the persona is still claimed there.

**Startup.** `fediSignedIn()` starts polling when
`fedlinkAutostart({ marker: readFedlinkClaim(me, bridge.key), cached: await c.cachedPersona(), tabOpen: tabOpen() })`.
The rule is marker claimed, or the cached persona has a claimed account, or the tab is open. It is a pure function, so
it can be tested. A persona that never claimed has no marker and no cache, so it keeps today's behaviour.

**Files**
- `ui/src/storageKeys.ts`: rule `{ prefix: "radica_fedlink_claimed_", durable: true }`, placed before
  `radica_fedlink_`.
- `ui/src/fedlinkConfig.ts`: `FEDLINK_CLAIMED_PREFIX` and `fedlinkClaimKey(persona, bridgeKey)`.
  `readFedlinkClaim(persona, bridgeKey, store = safeStorage): { handle: string } | null` (pure parse).
  `writeFedlinkClaim(persona, bridgeKey, handle: string | null, store = safeStorage)` sets only on change and removes
  on null. `isFedlinkCacheKey(k, persona)` also matches `radica_fedlink_claimed_<persona>_`.
- `ui/src/fedlink.ts`: `readStatus` keeps the marker as above. Export `fedlinkAutostart(...)`.
- `ui/src/fediGlue.ts`: `fediSignedIn` uses `fedlinkAutostart`. `stopFediverse(): Promise<void>` awaits
  `durable.flush()` (import `durable` from `durable.ts`). Header rule line updated ("…or this persona claimed a handle
  on this bridge: the durable claim marker").
- `ui/src/identity.ts`: `await stopFediverse()` in `handleSignOut`.
- `ui/src/main.ts`: comment at the `fediSignedIn()` call only.
- `ui/src/updates.ts`: a fix entry.
- Test side: `ui/tests/fedlinkAutostart.test.ts` (new), `ui/tests/testnetHarness.test.ts`, `ui/scripts/harness-lib.mjs`,
  `ui/scripts/harness.mjs`, `ui/scripts/ci-e2e-lib.mjs`, `ui/testnet/e2e/fedlink.mjs`.

**Contracts and compatibility.** No contract, wire format or signed message changes; `legacy.ts` is untouched. Older
clients ignore the new key. A client without the marker (first start after the update) falls back to the cached
persona as today, and the first `readStatus` writes the marker.

**Moderation (3 layers).** No new user-generated content and no new view. The autostart feeds the existing pipeline:
- Layer 1: `maskProfanity`, `analyzeTextContent` and the picture gate in `fediGlue`.
- Layer 2: `visibleFediItems` and `buildFediFeed` with hidden, reported and held authors and notes.
- Layer 3: Report and Hide author on every card.

Nothing to add. The e2e keeps asserting Report and Hide author on the card.

**E2E (clean reload).**
- The harness gets `--drop-storage <prefix>` (repeatable). Before runner A starts, it removes the matching keys from A's
  `<harness state>/desktop/storage-testnet.json`, only inside the harness's own state dir (never `.testnet/`), and
  exposes `h.dropStorage` (the list).
- CI step `e2e-fedlink` passes `--drop-storage radica_fedlink_`.
- `fedlink.mjs` gets a phase 6b, between the reply (6) and Hide author (7), so gerda's card exists:
  1. Wait until the marker key is in A's page storage: `JSON.parse(window.__radicaNative.getAll() || "{}")` has a
     `radica_fedlink_claimed_` key.
  2. Wait 10 s more, so the durable save (1.5 s delay) reaches the node.
  3. Close the identity modal.
  4. Navigate the **shell** (top) to the plain Radica URL `h.urls.radica` with `parent.postMessage({ __freenet_shell__:
     true, type: "navigate", href }, "*")`, the path `restart()` uses. The frame comes back new: empty `window.name`,
     no `#auth_state`, and the launch-time native blob without `radica_fedlink_*`.
  5. `h.waitForRadica("A")`, then `signInViaMock` (restored session or a new Mock sign-in; neither opens the tab).
  6. Assert `#identity-modal` is not shown, so `tabOpen()` cannot be what starts the bridge.
  7. Wait up to `BRIDGE_MS`, without opening the tab, until all of these hold: `#fedi-bridge-status[data-state]` is
     `connected` (painted in the hidden panel); `#fedi-handle-val` matches `handleRe`; gerda's card (`cardWith(text)`)
     is back in Home.
  8. Screenshot `fedi-6b-after-clean-reload`.
- Without `--drop-storage radica_fedlink_` (a manual run without the flag), the phase logs why it is skipped and the
  rest of the script runs.
- On the current code it fails: the page boots without a cache, `fediSignedIn` does not start, and the status stays
  `idle` ("Not connected") with no card, so step 7 times out.
- The tester proves it once: the phase on `master`'s `ui/src` (or this branch with the core commits reverted) must fail,
  and after the change it must pass.

**New CONTEXT.md terms**: Fediverse claim marker; harness `--drop-storage`.

## Tasks
- [x] [core] core-1: `storageKeys.ts` rule `radica_fedlink_claimed_` (durable, before `radica_fedlink_`).
  `fedlinkConfig.ts`: `FEDLINK_CLAIMED_PREFIX`, `fedlinkClaimKey`, `readFedlinkClaim`, `writeFedlinkClaim` (set only on
  change, null removes), `isFedlinkCacheKey(k, persona)` also matching the persona's marker. `npx tsc --noEmit`.
- [x] [core] core-2 (after: core-1): `fedlink.ts`.
  - `readStatus` writes the marker when `radicaAccount(status.persona)` is set, and removes it when `status.persona`
    is non-null without a claimed account (null persona: untouched).
  - Export a pure `fedlinkAutostart({ marker, cached, tabOpen }): boolean`.
- [x] [core] core-3 (after: core-2): `fediGlue.ts` + `identity.ts`.
  - `fediSignedIn` uses `readFedlinkClaim(me, bridge.key)` + `cachedPersona()` + `tabOpen()` through
    `fedlinkAutostart`.
  - `stopFediverse()` is async and awaits `durable.flush()` (errors swallowed); `handleSignOut` does
    `await stopFediverse()`.
  - Update the header rule comment.
  - builder note: `tests/fedlink.test.ts` sign-out and cache tests adjusted for the marker (claimed fixture now also
    writes it: `dropFedlinkCache(persona)` removes 2 keys). Extra pure helpers: `parseFedlinkClaim(raw)`,
    `fedlinkClaimValue(handle)`; `writeFedlinkClaim` returns whether storage was touched. `stopFediverse()` can wait up
    to the delegate timeout (8 s per call) when the node does not answer.
- [x] [ui] ui-1 (after: core-3, wording only):
  - `updates.ts` entry at the top, 2026-12-15: after a reload or restart the fediverse feed and Identity → Fediverse
    come back on their own when you claimed a handle, with no need to open the tab first.
  - `main.ts`: the comment at the `fediSignedIn()` call says "claimed a handle on this bridge (durable marker)".
  - No Guide or README change. `npm run build`.
- [x] [test] test-1 (after: core-3): `ui/tests/fedlinkAutostart.test.ts`.
  - Marker key and parse: damaged, other `v`, missing handle.
  - `writeFedlinkClaim` does not rewrite the same value (count `onWrite`/`setItem`); null removes.
  - `isDurableStorageKey(marker)` is true; the cache key and the settings are not durable; the marker is neither
    sensitive nor hash-safe.
  - `dropFedlinkCache(persona)` removes that persona's cache and marker and keeps another persona's.
  - `saveFedlinkBridge` with another key drops all markers.
  - `readStatus` lifecycle with the fake net from `fedlinkFixtures.ts` / `fedlink.test.ts`: claimed writes; persona
    without an account removes; null persona leaves it.
  - `fedlinkAutostart` truth table: never claimed and tab closed is false.
  - `createDurable` round trip with a fake store and node: marker saved; page wiped; `start()` restores the marker and
    not the cache.
- [x] [test] test-2: harness `--drop-storage <prefix>`.
  - `parseHarnessArgs` (repeatable, value required, refused with `ctl`/`stop`).
  - `harness.mjs` `startA` strips the keys from A's `<state>/desktop/storage-testnet.json` before the runner starts
    (missing or damaged file: left as is, with a log line); exposes `h.dropStorage`; `HARNESS_USAGE` documented.
  - `ci-e2e-lib.mjs` step `e2e-fedlink` adds `--drop-storage radica_fedlink_`.
  - Unit tests in `ui/tests/testnetHarness.test.ts`.
- [x] [test] test-3 (after: test-2, core-3): `ui/testnet/e2e/fedlink.mjs` phase 6b "clean reload" as in the Plan, plus
  a header usage line with `--drop-storage radica_fedlink_`. Skipped with a log when `h.dropStorage` lacks the prefix.
- [x] [test] test-4 (after: test-1, test-3, ui-1): checks and close-out.
  - From `ui/`: `npm test`, then `npm run build`.
  - Desktop/harness change, so run the CI e2e locally, at least `--only e2e-fedlink` inside `nix develop .#e2e-fedlink`
    (own `RADICA_HARNESS_PORT`, never 7509/7510 or `.testnet/`, `DISPLAY`/`WAYLAND_DISPLAY` unset). Also show phase 6b
    failing on the pre-fix `ui/src` and passing after.
  - Read the PNGs. Check the AGENTS.md rules on the diff.
  - Add the `CHANGELOG.md` fix entry. Set the status to `🟢 DONE` + `ISSUES.md`.
  - tester note (2026-12-15): the shell's `navigate` does NOT reset the frame's `window.name` in the desktop app (measured:
    the pre-fix code got the fedlink cache back from it and showed gerda's card after the "reload"). So phase 6b strips
    every `radica_fedlink_*` key from `window.name` through the real setter, shadows `window.name` on the old page so
    its `pagehide` flush cannot write them back, and navigates in the same evaluation; `--drop-storage` covers the
    native launch blob. Only a cache value identical to a stripped one counts as a leak (the marker comes back from
    the node with the same value by design).
  - tester results: `npm test` 1640/1640 (new `tests/fedlinkAutostart.test.ts`: 14), `npm run build` OK. Pre-fix
    `ui/src` (b143b497), harness run `20261215-035910`: first look after the reload `{"native":[],"name":[]}`, then
    `6b: … timed out after 300 s; last seen {"state":"idle","handle":"Not claimed","card":false}`. Fix, `ci:e2e --only
    e2e-fedlink` run `20261215-040923`: `bridge connected, handle @alice_testnet@radica.localhost:7781, gerda's card
    back 4.9 s after the navigate, without opening Identity → Fediverse`, step passed.

Risks:
- The shell's `navigate` must replace the frame. If it only reloads the iframe in place, `window.name` (which holds the
  non-sensitive fedlink cache) survives, and the test could pass on old code. test-3 logs, at the first eval after the
  reload, whether `window.name` holds a `radica_fedlink_` key. That is a hint only, since the new page soon writes
  `window.name` again. The proof is test-4's run on the old code, which must fail.
- A node that does not answer the durable read at sign-in means no autostart for that session. The tab still works.
- The 10 s wait for the durable save is a heuristic; there is no observable for the delegate write.
