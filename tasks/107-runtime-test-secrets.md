# TASK-107: No credential-shaped literals in tests (GitGuardian)

## Context & Goal
GitGuardian flagged six "secrets" in PR #540: gerda's GoToSocial password in `ui/scripts/testnet-lib.mjs`, fake
tokens/passwords in `ui/tests/matrixE2e.test.ts`, and the `app_key` public keys in the fedlink fixtures. None is a
real secret (loopback test server, fake values, public keys of seeds 0x01..0x04), but the repo must not carry
credential-shaped literals. Make them at runtime and keep them in the testnet state dir.

## Requirements
1. gerda's password is random per testnet, saved 0600 in `<state>/fedlink/gts/password.json` (`gerdaPassword`); `GERDA` has no password; `createAccount`/`oauthToken` refuse a user without one. A wiped GTS state gets a new password.
2. `matrixE2e.test.ts` makes its fake tokens and passwords with `randomBytes` at runtime.
3. The fedlink fixtures hold the test keys' public halves as `{{who.base58|public}}` placeholders; `tests/fedlinkFixtures.ts` expands them from `keys.json`; the Rust generator writes the placeholders.
4. The PR branch history is rewritten so no commit carries the flagged literals.

## Reality check
Reproduced from the GitGuardian check run on #540 (6 findings, commits and lines listed there).

## Tasks
- [x] [core] gerda runtime password (`gts.mjs`, `testnet-lib.mjs`, `testnet.mjs`)
- [x] [core] fixture placeholders, loader, generator
- [x] [test] `testnetFedlink.test.ts` gerdaPassword test; `matrixE2e.test.ts` runtime values; `npm test`, build
- [x] [test] fedlink e2e step against the new password flow

## Status
DONE (2026-12-14)
