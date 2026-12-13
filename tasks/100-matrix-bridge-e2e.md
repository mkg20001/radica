# TASK-100: end-to-end test of the Matrix bridge against a real continuwuity

## Context & Goal
`bridge-matrix/` (TASK-026) relays text between one native Radica group (`privroom_…`) and one Matrix room. Its tests
are unit tests (`bridge-matrix/src/*.test.js`); nothing runs it against a real homeserver and a real Freenet node.
TASK-093/094/097 gave us a local testnet, a headless harness, Node clients for test personas, and `ci:e2e` with a
pinned Nix e2e shell. nixpkgs has `matrix-continuwuity` (26.11.0 on the locked nixpkgs). The bridge already reads
`FREENET_WS` and `RADICA_APP` (`bridge-matrix/src/config.js`), so it can point at the testnet without code changes.

Goal (maintainer, 2026-12-13): an e2e test of the bridge with a real continuwuity from the Nix dev shell, run locally
and in CI.

## Requirements
1. `matrix-continuwuity` in `devShells.e2e` (and wherever the e2e runner needs it).
2. A test script (e.g. `ui/testnet/e2e/matrix-bridge.mjs`, or under `bridge-matrix/`) that:
   - starts continuwuity on loopback only, a free port, throwaway state under `.testnet-harness/matrix/`, federation
     off, registration only with a random token (verify the real config keys / env names from continuwuity's docs);
   - registers a bot and a Matrix user over the client-server API, creates an **unencrypted** room, invites the bot;
   - on a fresh testnet, a seeded persona creates a native group and adds the bridge's public key (pre-generated
     bridge key in a temp data dir); if creating a group / adding a bridge key from Node is not possible with today's
     code, the architect says what minimal test helper is needed;
   - runs the bridge (`node bridge-matrix/src/main.js`) with `MATRIX_HOMESERVER`, the bot token, `FREENET_WS` /
     `RADICA_APP` for the testnet, and `BRIDGE_ROOMS`;
   - asserts Matrix → Radica and Radica → Matrix delivery, the loop guard (the bot's own messages are not relayed),
     two-party consent (an unlisted room is not bridged), refusal of an encrypted room, and the "Bridged" announcement
     in the group;
   - tears everything down and copies logs for the artifact.
3. Wired into `ci:e2e` as a step (required unless the architect finds a reason for best-effort) and runnable alone.
4. No display needed (desktop UI badge check optional through the harness).
5. Never touch the maintainer's real node (7509), their testnet sessions (7510, `<checkout>/.testnet/`), their display
   or real devices; no real Matrix accounts or tokens; the bot token is a throwaway local one and is redacted from
   logs/artifacts like `RADICA_GITHUB_TOKEN`.
6. Docs: `bridge-matrix/README.md` (testing), main README CI section, `CHANGELOG.md`, `CONTEXT.md` if new terms.

Branch: `feat/matrix-e2e` (from `feat/testnet`), worked in `.claude/worktrees/matrix-e2e`, in parallel with TASK-095.

## Status
🟡 IN_PROGRESS
