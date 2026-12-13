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
Never touch the production bridge in tests.

## Status
🟡 IN_PROGRESS
