# TASK-102: the testnet's Fediverse tab says "not supported"

## Context & Goal
Reported by the maintainer (2026-12-13, screenshot): on a testnet started with `nix run .#desktop-testnet` /
`npm run app:testnet` (no `--fedlink`), Identity → Fediverse shows **NOT SUPPORTED** / "This bridge does not support
Radica yet." Cause (checked): the testnet build config (`.testnet/build/config.json`) has no `fedlink` entry, so
`defaultFedlinkBridge` (`ui/src/fedlinkConfig.ts`, TASK-098 core-5) falls back to the production bridge
`freenet-fedlink.com`, which publishes a client-app meta contract only for the published app path
(`/v1/contract/web/Ex88…/`, `client_apps` in nixos-infra), not the testnet's (`/v1/contract/web/4N1in7…/`). Besides the
confusing message, a testnet build talking to the production bridge would register testnet personas there.

Goal (maintainer, 2026-12-13): the testnet's Fediverse tab works out of the box.

## Requirements
1. A testnet build (`TESTNET` set) never uses the production bridge: without `TESTNET.fedlink` it has no bridge, the
   Fediverse tab and settings say so plainly ("This testnet has no fediverse bridge: start it with `--fedlink`" or the
   default command once 2 holds), and nothing contacts `freenet-fedlink.com`. A normal build is unchanged.
   `check-no-testnet` and the existing guards (`buildConfig` refusing the production key) stay.
2. `nix run .#desktop-testnet` and `npm run app:testnet` (and `desktop-testnet-headless`, `desktop-testnet-b` attaching)
   start the local fedlink bridge + GoToSocial by default when the tools are available (the flake app runs in a shell
   that has them, e.g. `e2e-fedlink`, or the default shell gains them), with a `--no-fedlink` opt-out; when the tools
   are missing outside Nix, the runner says so and continues without fedlink (clear message, testnet still usable),
   per requirement 1. Keep `RADICA_TESTNET_FRESH`, ports and the pin check behaviour.
3. Tests: unit tests for the bridge default in testnet vs normal builds and the runner's option/default logic; a harness
   check that a default testnet run's Fediverse tab shows the local bridge as connected; `ci:e2e` unchanged or adjusted.
4. Docs: README testnet section, CONTEXT, CHANGELOG; `updates.ts` not needed (developer-only).
5. The testnet's local fedlink bridge uses fedlink's approval mode "always allow" (`allow`), set by the runner, idempotent; production unchanged (maintainer decision, 2026-12-13).
Never touch the production bridge in tests.
5. A developer tool posts as gerda on a running testnet's GoToSocial (maintainer, 2026-12-13): `npm run testnet:gerda -- post|reply|like|notifications|whoami`, loopback GoToSocial only, never creating accounts or changing config.

## Reality check (2026-12-13)
Reproduced from code, no live run (and never against the production bridge):
1. `ui/src/fedlinkConfig.ts` `defaultFedlinkBridge(testnet)` returns `{ ...DEFAULT_FEDLINK_BRIDGE }` whenever
   `testnet?.fedlink` is missing, so a testnet build without `--fedlink` defaults to `freenet-fedlink.com` /
   `DCm9tzWR…`. `ui/tests/fedlinkConfig.test.ts:46` asserts exactly that as intended behaviour
   (`defaultFedlinkBridge({ ...testnet, fedlink: undefined })` deepEquals the production bridge). Scratch check:
   `node --experimental-strip-types` on `defaultFedlinkBridge({marker, visoKey, pohIssuers: []})` →
   `{"domain":"freenet-fedlink.com","key":"DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg"}`.
   `parseStoredBridge(<production bridge JSON>, <local>, allowPort = true)` also returns the production bridge: a
   testnet build accepts it from Settings or storage too.
2. `fedlink.ts` `FedlinkClient.findMeta` reads the bridge's pointer and the meta contract for `appPath()` through the
   node; the testnet node has no meta contract of the production bridge for the testnet app path
   (`/v1/contract/web/<testnet key>/`), so `connect()` gives `unsupported` (`no-pointer` / `no-meta`) and
   `fediGlue.ts` `connectionNote` shows "This bridge does not support Radica yet." Existing coverage:
   `ui/tests/fedlink.test.ts:323` (an app path not in `client_apps` → `no-meta`). The client only talks to the node
   (`appFedlinkDeps` → `freenet.appContract`), so on the isolated `freenet local` node nothing reached
   `freenet-fedlink.com` itself; the risk is a build *configured* for production (domain used for remote URLs once
   connected, a stored production key carried along).
3. Fedlink is opt-in today: `testnet-lib.mjs` `parseOptions` sets `o.fedlink` only for `--fedlink` /
   `RADICA_TESTNET_FEDLINK=1`; `harness-lib.mjs` the same; `flake.nix` apps `desktop-testnet`, `-b`, `-headless` run
   in `devShells.default`, which has neither `fedlink-bridge` nor `gotosocial` (only `e2e-fedlink` has them, plus the
   pinned freenet/fdev and the software-GL hook `e2eGlHook`, wrong for an interactive app).
   `ui/scripts/matrix-bridge-e2e.mjs` and every `ci-e2e-lib.mjs` harness step start `testnet.mjs` without a fedlink
   flag: they would all start fedlink once it is the default.
4. A partial failure already has a bad edge: after the build carries the local bridge, a `FedlinkOff` in
   `finishFedlink` (source, GoToSocial, `*.localhost` DNS, mirror) stops the bridge too (`fedlinkOff` →
   `stopFedlink`), leaving a build that points at a dead bridge (meta contract still on the node: "Connected", claims
   never answered). As the default, this hits every non-NixOS host whose Go resolver cannot map `*.localhost`
   (TASK-098 core-11 note).
Nothing of this shipped elsewhere (`updates.ts`, `git log` up to `035c6411`). No product decision open: the spec's
goal is explicit; the choices below are implementation ones.

## Plan
Reuse: `fedlinkConfig.ts` (default, validators, storage helpers), `fedlink.ts` `appFedlinkDeps`, `fediGlue.ts`
render/settings, `testnet-lib.mjs` (`parseOptions`, `fedlinkPorts`, `fedlinkStatus`, `PRODUCTION_FEDLINK_KEY`),
`testnet.mjs` (`fedlinkPreflight`, `fedlinkStep`, `FedlinkOff`), `harness-lib.mjs`/`harness.mjs`,
`ci-e2e-lib.mjs` (`STEPS`, `missingStepTools`), `flake.nix` shells, `ui/testnet/e2e/lib.mjs` (`skip`, `until`).
No wire format, contract or signed message change; the stored setting `radica_fedlink_bridge` keeps its shape (no
`legacy.ts` work): a testnet profile that stored the production bridge now ignores it (falls back to the build's
default), a normal build reads it as before.

### 1. A testnet build never uses the production bridge (`fedlinkConfig.ts`, `fedlink.ts`)
- `defaultFedlinkBridge(testnet = TESTNET): FedlinkBridge | null`: normal build → production (unchanged); testnet
  with `fedlink` → the local bridge; testnet without → `null` ("no bridge").
- `isProductionFedlinkBridge(b)`: key equals `DEFAULT_FEDLINK_BRIDGE.key` or domain equals its domain.
- `validateFedlinkBridge(input, allowPort = !!TESTNET, testnetBuild = !!TESTNET)`: in a testnet build a production
  key/domain gives `{ ok: false, error: "production" }` (new error kind). `parseStoredBridge(raw, fallback:
  FedlinkBridge | null, allowPort, testnetBuild)` → `FedlinkBridge | null` (a refused stored value → fallback).
- `loadFedlinkBridge(): FedlinkBridge | null`; `isDefaultFedlinkBridge(b)` false for everything when the default is
  null; `saveFedlinkBridge` stores any valid non-production bridge (nothing equals a null default);
  `resetFedlinkBridge(): FedlinkBridge | null` removes the stored value directly (no `saveFedlinkBridge(default)`
  round trip), drops caches when the key changes.
- `TESTNET_NO_BRIDGE_TEXT` (exported constant, one sentence): "This testnet has no fediverse bridge: start it with
  `nix run .#desktop-testnet` (without --no-fedlink); <testnet dir>/fedlink/status.json says why it did not start."
  (wording final in core-1).
- Defence in depth: `appFedlinkDeps(bridge)` throws when `TESTNET && isProductionFedlinkBridge(bridge)`.
- `fediGlue.ts` (ui): `ensureClient`/`start` do nothing without a bridge; the tab shows status state `none` ("No
  bridge"), `#fedi-bridge-domain` "none", `#fedi-claim-status` = `TESTNET_NO_BRIDGE_TEXT`, claim/follow/Refresh
  disabled; Settings shows empty inputs and the same sentence in `#fedi-bridge-msg`; error `production` → "A testnet
  build never talks to the production bridge (freenet-fedlink.com)."; Reset → "This testnet has no default bridge."
  when the default is null. CSS: `data-state="none"` styled like `idle`.
- `buildConfig` (throws on the production key) and `check-no-testnet` stay as they are.

### 2. Fedlink on by default in the runner (`testnet-lib.mjs`, `testnet.mjs`)
- `parseOptions`: fedlink is on for a runner that starts the testnet (not `--attach`). Precedence: flag > env >
  default. `--no-fedlink` / `RADICA_TESTNET_FEDLINK=0` → off (`o.fedlink` absent, no status.json, as today without
  `--fedlink`); `--fedlink` / `=1` → on, port-plan errors throw (as today); unset/empty → on, but a port-plan error
  (e.g. `RADICA_TESTNET_PORT=7309` → bridge 7509, or a bad `RADICA_TESTNET_FEDLINK_PORT`) does not fail the run:
  `o.fedlinkSkip = "<reason>"`. Other `RADICA_TESTNET_FEDLINK` values throw ("must be 0 or 1"). `--fedlink` with
  `--no-fedlink` throws; `--attach` with either flag throws (only A starts fedlink; the env is ignored by attach, as
  `RADICA_TESTNET_FRESH`). `RADICA_TESTNET_FRESH`, ports, refusals unchanged. `USAGE` updated.
- `fedlinkToolsMissingText(missing)` (pure): "fedlink off: fedlink-bridge (FEDLINK_BRIDGE_BIN), gotosocial
  (GOTOSOCIAL_BIN) not found: this testnet runs without a fediverse bridge (Identity → Fediverse says so). They come
  with `nix run .#desktop-testnet` or `nix develop .#testnet`; --no-fedlink skips fedlink." Used by
  `fedlinkPreflight` in place of the `e2e-fedlink` hint.
- `fedlinkStatus(ok, fields, extra?)`: an off verdict may carry `bridge` (`{ ok: false, reason, bridge }`) when the
  bridge keeps running. Readers that check `ok` (fedlink.mjs) keep skipping.
- `testnet.mjs`: `o.fedlinkSkip` → `fedlinkOff(reason)` before anything starts (status.json written, testnet goes
  on); preflight failures as today (best-effort; clover pin check unchanged). After the build carries the bridge, a
  `FedlinkOff` in `finishFedlink` stops GoToSocial only and keeps the bridge (stopped by cleanup at exit), writes
  `{ ok: false, reason, bridge: {domain, key, url, admin} }` and says "fedlink partly off: <reason>; the bridge keeps
  running (claims work, GoToSocial does not)". A failure before the build is unchanged (no `fedlink` in the build →
  section 1's no-bridge text).
- Cost of the default: per TASK-098 core-11 timings, ≈ 11 s after the seed (GTS + first mirror) on a working host,
  build moved after the node start; a refused `*.localhost` resolution costs the 90 s window (then the bridge
  stays, GTS stops). `--no-fedlink` restores today's run exactly.

### 3. Shells and flake apps (`flake.nix`)
- `fedlinkTools` = `fedlink.packages.${system}.fedlink-bridge` + `pkgs.gotosocial`, only where both exist
  (`or null` guard on the fedlink package, `lib.meta.availableOn` for gotosocial).
- New `devShells.testnet` = `devPackages ++ fedlinkTools`, `devShellHook` only: the user's own freenet/fdev as
  `desktop-testnet` has today, no pinned tools, no software GL. `default` stays as is (no fedlink build for
  `nix develop` / `nix run .#desktop`); `e2e-fedlink` reuses `fedlinkTools` (no change in content).
- `apps.desktop-testnet` and `apps.desktop-testnet-headless` run in `"${RADICA_FLAKE:-.}#${RADICA_TESTNET_SHELL:-testnet}"`
  (`RADICA_TESTNET_SHELL=default` skips the fedlink build; the runner then says the tools are missing and goes on).
  `apps.desktop-testnet-b` stays in `default` (attaching starts nothing; B sees A's bridge through the build).
- Cost: the first `nix run .#desktop-testnet` builds `fedlink-bridge` from source with fedlink's own pinned nixpkgs
  and Rust (minutes, once; the same derivation as `e2e-fedlink`, so free where that shell was entered) and fetches
  `gotosocial` from the binary cache; later runs only evaluate. `flake.lock` unchanged.

### 4. Harness and CI (`harness-lib.mjs`, `harness.mjs`, `testnet-headless.mjs`, `ci-e2e-lib.mjs`, `matrix-bridge-e2e.mjs`)
- `parseHarnessArgs`: `--no-fedlink` → `o.fedlink = false`, `--fedlink` → `true`, absent by default, both → error;
  `testnet-headless.mjs` passes `fedlink: o.fedlink !== false`; `startHarness({ fedlink = true })` gives A's runner
  `--fedlink` or `--no-fedlink` explicitly (an exported `RADICA_TESTNET_FEDLINK` never decides for the harness).
  `HARNESS_USAGE` updated.
- `ci:e2e` keeps today's behaviour: every harness step except `e2e-fedlink` gets `--no-fedlink` (deterministic,
  nothing new started in the `e2e` shell); `e2e-fedlink` drops `--fedlink` from its command, so CI proves the default;
  new required step `e2e-fedi-nobridge` (`run --no-fedlink --script ui/testnet/e2e/fedi-nobridge.mjs`, A alone, after
  `e2e-close-b`, needs build/tools/desktop-build) checks the no-bridge text. `matrix-bridge-e2e.mjs` passes
  `--no-fedlink` and drops `RADICA_TESTNET_FEDLINK` from the runner's env. `.github/workflows/e2e.yml` unchanged.
- `missingStepTools` hint names `nix develop .#testnet` too.

### 5. Moderation
No new user-generated content or display path: the fediverse cards keep TASK-098's 3 layers (masking + on-device
scans, `visibleFediItems` / `buildFediFeed` policy, Report + Hide author on every card). This change only decides
which bridge (or none) a build talks to.

### 6. Docs
README §8 "Testnet fediverse" (on by default, `--no-fedlink`, `RADICA_TESTNET_FEDLINK=0|1`, `devShells.testnet`,
`RADICA_TESTNET_SHELL`, missing tools outside Nix, the no-bridge text, partial-off status); CHANGELOG fix entry;
CONTEXT (done by the architect: "Bridge settings", "Testnet fediverse", new "No-bridge testnet build"); no
`updates.ts` / `#guide-modal` entry (developer-only, per Requirement 4).

## Tasks
- [x] [test] test-1 (first, must fail before core-1): `ui/tests/fedlinkConfig.test.ts`: replace line 46's expectation with `defaultFedlinkBridge({ ...testnet, fedlink: undefined }) === null`; add: `parseStoredBridge(<production JSON>, local, true, true)` → `local`, `validateFedlinkBridge(<production key or domain>, true, true)` → `{ok:false, error:"production"}` while a normal build (`false, false`) accepts it; `isProductionFedlinkBridge`; `TESTNET_NO_BRIDGE_TEXT` names `--no-fedlink` and `status.json`. Run it, record the failure here as the reproduction.
  > test: reproduction (2026-12-13, before core-1): `cd ui && node --experimental-strip-types --test tests/fedlinkConfig.test.ts` → 13 tests, 8 pass, 5 fail:
  > 1. "the default bridge … else none" (l.50): `defaultFedlinkBridge({ ...testnet, fedlink: undefined })` returns the production bridge, expected `null`.
  > 2. "isProductionFedlinkBridge matches the production key or domain" (l.171): not exported (`undefined`).
  > 3. "a testnet build refuses a typed production bridge; a normal build accepts it" (l.184): `validateFedlinkBridge(PROD, true, true)` → `{ok:true, bridge: freenet-fedlink.com}`, expected `{ok:false, error:"production"}`.
  > 4. "a testnet build ignores a stored production bridge; a normal build reads it" (l.207): `parseStoredBridge(<production JSON>, local, true, true)` → production, expected the local fallback.
  > 5. "TESTNET_NO_BRIDGE_TEXT says how to get a bridge and where to look" (l.227): not exported (`undefined`); the test wants `--no-fedlink`, `status.json`, one line, no `freenet-fedlink.com`.
  > The normal-build halves (production accepted by validate/parse/save/load with `false, false`) already pass on today's code (checked separately), so only the testnet behaviour is red. New exports are read via `import * as fedlinkConfig` so their absence fails only their own tests. Covered: production by key alone, by domain alone, typed as ` https://Freenet-Fedlink.COM/ `; `domain`/`key` errors still win for bad input; a null fallback; `fedlink: null`.
- [x] [core] core-1 (after: test-1): `ui/src/fedlinkConfig.ts` per Plan §1 (nullable default, `isProductionFedlinkBridge`, `error: "production"`, `testnetBuild` params, nullable `parseStoredBridge`/`loadFedlinkBridge`/`resetFedlinkBridge`, `TESTNET_NO_BRIDGE_TEXT`); `ui/src/fedlink.ts` `appFedlinkDeps` guard. Note: `npm run build` is red until ui-1 adapts `fediGlue.ts` to the nullable types.
  > core: done (2026-12-13). `ui/src/fedlinkConfig.ts`, `ui/src/fedlink.ts`. `node --experimental-strip-types --test tests/fedlinkConfig.test.ts` 13/13 (tests unchanged); `npm test` 1512/1512. Exports (for ui-1 and tests):
  > - `defaultFedlinkBridge(testnet = TESTNET): FedlinkBridge | null`: normal build → production copy (unchanged); testnet with `fedlink` → local; testnet without → `null`.
  > - `isProductionFedlinkBridge(b: {domain?, key?} | null | undefined): boolean`: key equals the production key (trimmed), or the domain's host (trimmed, lower-cased, scheme, path and port stripped) equals `freenet-fedlink.com` exactly; `sub.freenet-fedlink.com` and `freenet-fedlink.com.evil` are not production.
  > - `validateFedlinkBridge(input, allowPort = !!TESTNET, testnetBuild = !!TESTNET): FedlinkBridgeCheck`; new `type FedlinkBridgeError = "domain" | "key" | "production"` (bad domain/key win, then `production` in a testnet build).
  > - `parseStoredBridge(raw, fallback: FedlinkBridge | null, allowPort = !!TESTNET, testnetBuild = !!TESTNET): FedlinkBridge | null` (refused or invalid stored value → a copy of `fallback`, or null).
  > - `loadFedlinkBridge(): FedlinkBridge | null`; `isDefaultFedlinkBridge(b: FedlinkBridge | null)` (false when either is null); `saveFedlinkBridge` refuses `production` in a testnet build, `changed: true` when there was no bridge before; `resetFedlinkBridge(): FedlinkBridge | null` removes the stored value directly and drops the caches when the key changes.
  > - `TESTNET_NO_BRIDGE_TEXT`: "This testnet has no fediverse bridge: start it with `nix run .#desktop-testnet` or `npm run app:testnet` (without --no-fedlink); <testnet dir>/fedlink/status.json says why it did not start."
  > - `assertFedlinkBridgeAllowed(b, testnetBuild = !!TESTNET)`: throws "fedlink: a testnet build never uses the production bridge"; `appFedlinkDeps(bridge)` calls it first, before any lazy import, so a testnet build never builds a client for the production bridge.
  > For ui-1: `npx tsc --noEmit` / `npm run build` are red **only** in `ui/src/fediGlue.ts` (10 errors, none elsewhere): l.140 and l.146 (`loadFedlinkBridge()` passed as `FedlinkBridge`), l.715 (`bridge` possibly null), l.954 and l.955 (`b` possibly null, Settings inputs), l.990 (`r.error` is `FedlinkBridgeError`, the message helper accepts only `"key" | "domain" | null`: add the `production` text), l.1005 (`before`/`after` possibly null, reset compare). Attester `npm test`: 90/92, the 2 failures are environmental (missing `donate-app/node_modules` ethers, missing `libcurl.so.4`), not this change.
- [x] [core] core-2: `ui/scripts/testnet-lib.mjs` per Plan §2: `parseOptions` default on, `--no-fedlink`, `RADICA_TESTNET_FEDLINK=0|1` (else throw), precedence, `o.fedlinkSkip` for default-mode port-plan errors, `--attach` refusals, `USAGE`; `fedlinkToolsMissingText(missing)`; `fedlinkStatus(ok, fields, extra)` with `bridge` on an off verdict.
  > core: `ui/scripts/testnet-lib.mjs`: `parseOptions` reads `--no-fedlink`; precedence flag > `RADICA_TESTNET_FEDLINK` > default on. The variable is read (and validated) only without a flag, through the new exported pure `fedlinkEnvMode(raw)` → `"on"` (`1`) / `"off"` (`0`) / `"default"` (unset or empty), anything else throws "RADICA_TESTNET_FEDLINK must be 0 or 1 (got …)" (so `--fedlink` / `--no-fedlink` with a bad value in the env does not throw). Default mode: `o.fedlink` = `fedlinkPorts(...)`, a port-plan error goes to `o.fedlinkSkip` (the error's message, `o.fedlink` absent); explicit on throws as before; off: neither key. `--fedlink --no-fedlink` throws; `--attach` with either flag throws ("--attach cannot be combined with --no-fedlink: …"); `--attach` returns before any fedlink logic (env ignored, even an invalid one). Default options (`parseOptions([], {})`) now carry `fedlink: { base: 7710, bridge: 7711, admin: 7712, gts: 7713 }`. `fedlinkToolsMissingText(missing)` returns the Plan's line verbatim, including the leading `fedlink off: ` (the runner prints it as is, status.json's `reason` drops the prefix). `fedlinkStatus(ok, fields, extra)`: an off verdict spreads `extra` (an object) after `reason`, e.g. `{ ok: false, at, reason, bridge }`; an ok verdict ignores it. `USAGE` lists the default, `--fedlink` (strict port plan), `--no-fedlink`, `RADICA_TESTNET_FEDLINK=0|1`, attach refusing both flags.
  > core: approval mode (maintainer, 2026-12-13, see Requirements 5): fedlink 1a39f1b has no fedlink.toml key for it (only the DB setting `approval_mode`, written by `PUT /api/portal/settings`), so `fedlinkToml` is unchanged and the runner sets it through the admin API (core-3).
- [x] [core] core-3 (after: core-2): `ui/scripts/testnet.mjs`: `o.fedlinkSkip` → `fedlinkOff` before start, preflight uses `fedlinkToolsMissingText`, a `FedlinkOff` after the build stops GoToSocial only and keeps the bridge (partial status, message), header comment. Smoke in a scratch state dir on port 7540 (never 7509/7510/7520, never `.testnet/`): `nix develop .#testnet -c node ui/scripts/testnet.mjs --fresh --no-app` → `status.json ok:true`; `nix develop -c …` (no tools) → the missing-tools line, testnet up, build without `fedlink`; `--no-fedlink` → no status.json. Note timings here.
  > core: `ui/scripts/testnet.mjs`: `opts.fedlinkSkip` → `fedlinkOff(reason)` right after the old status.json is removed (status.json `{ok:false, reason}`, nothing fedlink starts). Preflight: missing tools throw `FedlinkOff(reason, line)` with `line = fedlinkToolsMissingText(missing)` printed as is (one line), status.json `reason` = the text without `fedlink off: `. Pin check and other preflight refusals unchanged. `startBridge` sets the approval mode right after `waitForBridge` (`ensureApprovalMode`, below); a failure there is a FedlinkOff before the build (bridge stopped, build without `fedlink`). After the build, `fedlinkStep(fn, flConfig)` turns a FedlinkOff into `fedlinkPartlyOff`: GoToSocial stopped (`stopGts`), the bridge kept (stopped by cleanup at exit), status.json `{ ok: false, at, reason, bridge: { domain, key, url, admin } }`, message `fedlink partly off, the bridge keeps running (claims work, GoToSocial does not): <reason>` (the note first because a reason may end in a log tail; Plan's wording reordered). A bridge already gone falls back to plain `fedlinkOff`. Header comment rewritten.
  > core: approval mode (Requirements 5): `ui/testnet/fedlink/bridge.mjs` (committed with core-2) gets `TESTNET_APPROVAL_MODE = "allow"`, pure `approvalMode(status)` (`portal.settings.mode` or null) and `waitingRequests(status)` (`portal.pending` + `portal.appeals` with `app_key`/`id`), and `ensureApprovalMode(base, mode = "allow")` → `{ mode, changed, approved }`: `GET /api/status`; no portal → throws; mode differs → `PUT /api/portal/settings {mode}` (fedlink 1a39f1b `admin.rs` `portal_settings`, stored as DB setting `approval_mode`; no fedlink.toml key exists, `fedlink-core` `ApprovalMode` snake_case `manual`/`llm`/`allow`), read back, throws if it is not `allow`; then approves every waiting request (`POST /api/portal/requests/<app_key>/<id> {approve:true}`, 404 tolerated) so nothing an earlier manual-mode run left waits. Idempotent: mode already `allow` and nothing waiting → no request at all (no PUT, so no new meta `config_version` and republish). The runner prints `fedlink approval mode: allow (set|already)[, N waiting requests approved]`. Production untouched (the runner only ever talks to its own loopback admin API).
  > core: smoke (port 7540, `RADICA_TESTNET_DIR` in the scratchpad, `RADICA_TESTNET_FEDLINK` unset, `--no-app`; every run stopped with SIGINT, ports 7540/7741-7743 free afterwards). (1) `nix develop .#e2e-fedlink -c node ui/scripts/testnet.mjs --fresh --no-app` (no flag = default): `fedlink approval mode: allow (set)`, status.json `ok:true`, 4 personas mirrored, build `fedlink: {domain: "localhost:7741", bridgeKey: 3dCM…}`, admin API read back `{mode: "allow", pending: 0}`. Timings: node up → status.json ok ≈ 60 s (build after the node start ≈ 1 s later, publish + seed ≈ 48 s, fedlink after the seed 11 s: GTS, gerda, `radica.localhost` resolved, mirror). (2) same, without `--fresh`: `allow (already)`, source `unchanged`, fedlink after the seed 7 s, mode read back `allow`. (3) `nix develop -c …` (default shell, no tools): the one missing-tools line, testnet up, status.json `ok:false` with that reason, build without `fedlink`. (4) `--no-fedlink` in `e2e-fedlink`: no status.json, build without `fedlink`. (5) `GOTOSOCIAL_BIN` = a wrapper that answers `--version` and exits 3 on `server start` (`GOTOSOCIAL_WEB_DIR` set): `fedlink partly off, the bridge keeps running …`, status.json `ok:false` + `bridge {domain, key, url, admin}`, build keeps the bridge, admin API still answers (`allow`), bridge stopped at exit. (6) `RADICA_TESTNET_FEDLINK_PORT=x` (default mode): `fedlink off: RADICA_TESTNET_FEDLINK_PORT must be a port number (got x)`, testnet up, build without `fedlink`. `nix develop .#testnet` does not exist in this worktree yet (core-5, parallel): `e2e-fedlink` used as the shell with the tools.
- [x] [core] core-4 (after: core-2): `ui/scripts/harness-lib.mjs` (`--no-fedlink`, conflict, usage), `harness.mjs` (`startHarness({fedlink = true})`, explicit `--fedlink`/`--no-fedlink` to A), `testnet-headless.mjs` (`fedlink: o.fedlink !== false`), `ci-e2e-lib.mjs` (`--no-fedlink` on every harness step but `e2e-fedlink`, `e2e-fedlink` without `--fedlink`, new required step `e2e-fedi-nobridge` after `e2e-close-b`, `missingStepTools` hint, `CI_USAGE`), `matrix-bridge-e2e.mjs` (`--no-fedlink`, drop `RADICA_TESTNET_FEDLINK`).
  > core: `harness-lib.mjs` `parseHarnessArgs`: `--fedlink` → `o.fedlink = true`, `--no-fedlink` → `false`, absent by default, both (either order) → "--fedlink and --no-fedlink exclude each other"; `HARNESS_USAGE` shows `[--no-fedlink]` and explains the default; `HARNESS_ENV_DROP` gains `RADICA_TESTNET_FEDLINK` (defence in depth). `harness.mjs` `startHarness({ fedlink = true })`: A's runner always gets `--fedlink` or `--no-fedlink` (last argument); a bad fedlink port plan with fedlink on refuses as before, now "… (or run with --no-fedlink)". `testnet-headless.mjs`: `fedlink: o.fedlink !== false`. `ci-e2e-lib.mjs`: `HEADLESS_NO_FEDLINK = [...HEADLESS, "--no-fedlink"]` for every harness step but `e2e-fedlink` (flag right after `run`, e.g. `["node", "ui/scripts/testnet-headless.mjs", "run", "--no-fedlink", "--fresh", "--script", …]`); `e2e-fedlink` cmd `["node", "ui/scripts/testnet-headless.mjs", "run", "--script", "ui/testnet/e2e/fedlink.mjs"]`; new required step `e2e-fedi-nobridge` right after `e2e-close-b` (`run --no-fedlink --script ui/testnet/e2e/fedi-nobridge.mjs`, A alone, `timeoutMin: 10`, `needs: ["build", "tools", "desktop-build"]`, `harness: true`, no `tools`); `missingStepTools` hint ends "… or nix develop .#e2e-fedlink / nix develop .#testnet)"; `CI_USAGE` says the harness steps run `--no-fedlink` except `e2e-fedlink`. `matrix-bridge-e2e.mjs`: runner gets `--no-fedlink`, `RADICA_TESTNET_FEDLINK` dropped from its env. `.github/workflows/e2e.yml` unchanged: the main job picks up `e2e-fedi-nobridge` from `STEPS` (it needs `ui/testnet/e2e/fedi-nobridge.mjs` from test-4).
  > core: checks: `npx tsc --noEmit` clean; `npm test` 1508 tests, 5 fail, all assigned updates: test-3 `ciE2e.test.ts` "STEPS: the planned order, ids unique, kinds and timeouts" (new step), "STEPS: harness steps run the headless harness on existing e2e scripts, the first one fresh" (`--no-fedlink`, e2e-fedi-nobridge without `--b`, e2e-fedlink cmd, script file not there before test-4), "missingStepTools / planSteps hasTool …" (hint text); test-2 `testnetFedlink.test.ts` "parseOptions: --fedlink / RADICA_TESTNET_FEDLINK=1 (exactly) give the port plan; absent by default" and `testnetLib.test.ts` "parseOptions: defaults, flags, help" (default options now carry `fedlink`). `testnetHarness.test.ts` passes unchanged. Not run: a harness run (test-4's).
- [x] [core] core-5: `flake.nix` per Plan §3: `fedlinkTools`, `devShells.testnet`, `e2e-fedlink` on `fedlinkTools`, apps `desktop-testnet` / `-headless` on `${RADICA_TESTNET_SHELL:-testnet}`, `-b` unchanged, comments. Check: `nix flake show` and `nix develop .#testnet -c sh -c 'command -v fedlink-bridge gotosocial freenet'` (freenet = the user's own); `flake.lock` unchanged.
  > core: `flake.nix`: `fedlinkTools` (`fedlink…fedlink-bridge or null` + `lib.meta.availableOn` gotosocial, both or `[]`), new `devShells.testnet` = `devPackages ++ fedlinkTools` + `devShellHook` (no pinned freenet/fdev, no `e2eGlHook`), `e2e-fedlink` builds on `[ freenetBin fdevBin ] ++ fedlinkTools` (same order), apps `desktop-testnet` / `-headless` run `nix develop "${RADICA_FLAKE:-.}#${RADICA_TESTNET_SHELL:-testnet}"`, `-b` unchanged, comments. Verified (2026-12-13): `nix flake show` lists `devShells.<sys>.testnet` on x86_64-linux, aarch64-linux, aarch64-darwin; `nix eval` drvPaths of `default`, `e2e`, `e2e-fedlink` identical before/after on all three (e.g. x86_64-linux default `0q15fvfd…`, e2e `2gg6y2l6…`, e2e-fedlink `i6cqix4i…`), `testnet` evaluates on all three; `nix develop .#testnet -c sh -c 'command -v fedlink-bridge gotosocial freenet'` → fedlink-bridge 0.1.0, gotosocial 0.22.3, freenet/fdev from `~/.local/bin` (the user's own), `LIBGL_ALWAYS_SOFTWARE` unset; built app scripts checked by `grep` (not run); `git diff --exit-code flake.lock` clean.
- [x] [ui] ui-1 (after: core-1): `ui/src/fediGlue.ts` per Plan §1 (no client without a bridge, status `none` "No bridge", domain "none", `TESTNET_NO_BRIDGE_TEXT` in the tab and Settings, controls disabled, `production` error text, Reset text when the default is null); `ui/src/styles/19-fediverse.css` `data-state="none"` (and the state list comment). No `updates.ts` / `#guide-modal` change (developer-only).
  > ui: done (2026-12-13). `ui/src/fediGlue.ts`, `ui/src/styles/19-fediverse.css`. No bridge (`loadFedlinkBridge()` null): `ensureClient` stops any client and returns null (so `start`, `fediSignedIn`, Refresh and Claim build nothing); `#fedi-bridge-status` `data-state="none"` "No bridge" (role=status, checked before signed-in/idle); `#fedi-bridge-domain` "none"; `#fedi-claim-status` (live region) = `TESTNET_NO_BRIDGE_TEXT`, also when signed out; Refresh, Claim, follow input and Follow disabled and `aria-describedby` gets `fedi-claim-status` (removed again once a bridge exists, other ids kept). Settings: empty inputs, `#fedi-bridge-msg` = `TESTNET_NO_BRIDGE_TEXT`; Save error `production` → "A testnet build never talks to the production bridge (freenet-fedlink.com)." (marks/focuses the key field when the key is production's, else the domain); Reset with a null default → "This testnet has no default bridge. " + `TESTNET_NO_BRIDGE_TEXT`; null-safe before/after compare. Testnet builds only (so no production domain in the tab or Settings until the user types it): domain placeholder and domain error example `localhost:7721`, manual-claim placeholder and its hint `@name@radica.<bridge domain>`. CSS: `data-state="none"` = idle with a dashed border, state list comment; `.fedi-status-text` `overflow-wrap: anywhere` (the path wraps on phone width). A normal build never has a null bridge, so every other string and state is unchanged. Checks: `npx tsc --noEmit` clean, `npm run build` ok, `npm test` 1512/1512, `check-no-testnet ui/dist` ok. Not run in a browser (no live run); test-4's `fedi-nobridge.mjs` covers it.
- [~] tester [test] test-2 (after: core-2): `ui/tests/testnetFedlink.test.ts` + `testnetLib.test.ts`: default options now carry the port plan; `--no-fedlink`, `=0`/`=1`/invalid env, flag beats env, `--fedlink --no-fedlink` and `--attach` with either refused, attach ignores the env; default-mode port problems → `fedlinkSkip` (no throw), explicit → throw; `fedlinkToolsMissingText`; `fedlinkStatus` with `bridge`; a static check that `flake.nix` has `devShells.testnet` with both tools and the two apps use `RADICA_TESTNET_SHELL:-testnet` while `desktop-testnet-b` does not.
- [~] tester [test] test-3 (after: core-4): `ui/tests/testnetHarness.test.ts` (`--no-fedlink`, conflict, default absent) and `ui/tests/ciE2e.test.ts` (every harness step but `e2e-fedlink` has `--no-fedlink`; `e2e-fedlink` cmd `run --script ui/testnet/e2e/fedlink.mjs`; `e2e-fedi-nobridge` required, order, needs; hint text).
- [~] tester [test] test-4 (after: core-3, core-4, core-5, ui-1): e2e scripts: `ui/testnet/e2e/fedlink.mjs` also asserts `#fedi-bridge-status[data-state=connected]` and `#fedi-bridge-domain` = `status.bridge.domain` (never `freenet-fedlink.com`), skip text says `--no-fedlink`; new `ui/testnet/e2e/fedi-nobridge.mjs` (sign in, Identity → Fediverse: `data-state="none"`, `TESTNET_NO_BRIDGE_TEXT`, no production domain anywhere in the tab or Settings, claim disabled). Run with `RADICA_HARNESS_PORT=7530`: `nix run .#desktop-testnet-headless -- run --script ui/testnet/e2e/fedlink.mjs` (no flag: the default) and `nix develop .#e2e -c npm run app:testnet-headless -- run --no-fedlink --script ui/testnet/e2e/fedi-nobridge.mjs`.
- [~] tester [test] test-5 (after: all): `npm test`, `npm run build`, `node ui/scripts/check-no-testnet.mjs ui/dist`; `RADICA_HARNESS_PORT=7530 nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-signin,e2e-fedi-nobridge,e2e-matrix` and `RADICA_E2E_SHELL=e2e-fedlink RADICA_HARNESS_PORT=7530 nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-fedlink`; README §8 and CI steps list, CHANGELOG fix entry (Plan §6); AGENTS checks (no moderation surface added, updates/guide not needed); close the spec and its `ISSUES.md` row.
- [x] [core] core-6: `ui/scripts/gerda.mjs` + root `testnet:gerda` (Requirement 5): post (`--cw`, `--sensitive`, `--reply`), reply, like, notifications, whoami; state from `RADICA_TESTNET_DIR` / `--harness`; loopback only; README §8 line.
  > core: done (2026-12-13). `ui/scripts/gerda.mjs`, `package.json` (`testnet:gerda`), README §8 "Post as gerda". Reads `<state>/fedlink/status.json` (`ok: true`, `gts.url`) and `<state>/fedlink/gts/token.json`; checks GTS answers and that the token is gerda's (`verify_credentials`); never creates accounts or changes config; exit 0 / 1 (no fedlink, off, stale status, no or refused token, GTS error) / 2 (bad arguments). Pure exports for test-2-style unit tests (no `ui/tests/` written): `parseGerdaArgs(argv)` (throws `GerdaUsageError`; `reply <t> <text>` = `post <text> --reply <t>` → `{cmd:"post", target, text}`; `--cw`/`--sensitive`/`--reply`/`--no-mention` only with post/reply, `--limit 1..80` only with notifications, `--x=value` forms, `--` ends options, `--help` anywhere), `gerdaStateDir(opts, env, root)` (`--harness` → `.testnet-harness/testnet`, both `--harness` and `RADICA_TESTNET_DIR` → error), `isLoopbackHost`, `loopbackUrl`, `gtsFromStatus(status)` (`{base, host, port}` or `{error: "no-status"|"off"|"bad-status"|"not-loopback"}`), `parseStatusTarget(raw, gts)` (`{id}` for an id or a `/@u/statuses/<id>` / `/users/u/statuses/<id>` URL on the GTS port, `{url}` for another loopback URL, throws on non-loopback/non-http), `statusBody`, `withMention(text, acct)` (prepends `@acct` on replies unless named already or gerda's own), `htmlToText`, `formatNotification`, `followAddress`, `notRunningText`, `runGerda(argv, env, {root, out, err})` → exit code. Live (scratch state dir, `RADICA_TESTNET_PORT=7545`, `nix develop .#e2e-fedlink`, `--fresh --no-app --fedlink`): post → `posted 01M9RFXJ… http://localhost:7748/@gerda/statuses/…`; whoami → `@gerda@localhost:7748`, follow address `gerda@localhost:7748`; notifications → none yet; post `--cw "test spoiler" --sensitive` (GTS: `spoiler_text` and `sensitive: true`), reply by `http://127.0.0.1:7748/@gerda/statuses/<id>` (in_reply_to set), like by id (favourites 1); `like https://freenet-fedlink.com/…` refused (exit 1); an unknown bridge status URL → "GoToSocial found no status" (exit 1); after Ctrl-C the stale status gives "GoToSocial … does not answer … not running" (exit 1); no state dir → "No testnet fedlink in …" (exit 1). Not exercised live: a non-empty notifications list (needs a Radica persona to follow/mention gerda through the app; covered by `formatNotification`).
- [ ] [test] test-2 (after: core-2): `ui/tests/testnetFedlink.test.ts` + `testnetLib.test.ts`: default options now carry the port plan; `--no-fedlink`, `=0`/`=1`/invalid env, flag beats env, `--fedlink --no-fedlink` and `--attach` with either refused, attach ignores the env; default-mode port problems → `fedlinkSkip` (no throw), explicit → throw; `fedlinkToolsMissingText`; `fedlinkStatus` with `bridge`; a static check that `flake.nix` has `devShells.testnet` with both tools and the two apps use `RADICA_TESTNET_SHELL:-testnet` while `desktop-testnet-b` does not.
- [ ] [test] test-3 (after: core-4): `ui/tests/testnetHarness.test.ts` (`--no-fedlink`, conflict, default absent) and `ui/tests/ciE2e.test.ts` (every harness step but `e2e-fedlink` has `--no-fedlink`; `e2e-fedlink` cmd `run --script ui/testnet/e2e/fedlink.mjs`; `e2e-fedi-nobridge` required, order, needs; hint text).
- [ ] [test] test-4 (after: core-3, core-4, core-5, ui-1): e2e scripts: `ui/testnet/e2e/fedlink.mjs` also asserts `#fedi-bridge-status[data-state=connected]` and `#fedi-bridge-domain` = `status.bridge.domain` (never `freenet-fedlink.com`), skip text says `--no-fedlink`; new `ui/testnet/e2e/fedi-nobridge.mjs` (sign in, Identity → Fediverse: `data-state="none"`, `TESTNET_NO_BRIDGE_TEXT`, no production domain anywhere in the tab or Settings, claim disabled). Run with `RADICA_HARNESS_PORT=7530`: `nix run .#desktop-testnet-headless -- run --script ui/testnet/e2e/fedlink.mjs` (no flag: the default) and `nix develop .#e2e -c npm run app:testnet-headless -- run --no-fedlink --script ui/testnet/e2e/fedi-nobridge.mjs`.
- [ ] [test] test-5 (after: all): `npm test`, `npm run build`, `node ui/scripts/check-no-testnet.mjs ui/dist`; `RADICA_HARNESS_PORT=7530 nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-signin,e2e-fedi-nobridge,e2e-matrix` and `RADICA_E2E_SHELL=e2e-fedlink RADICA_HARNESS_PORT=7530 nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-fedlink`; README §8 and CI steps list, CHANGELOG fix entry (Plan §6); AGENTS checks (no moderation surface added, updates/guide not needed); close the spec and its `ISSUES.md` row.

## Status
🟡 IN_PROGRESS
