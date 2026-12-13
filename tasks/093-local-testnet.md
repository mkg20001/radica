# TASK-093: a seeded local Radica testnet, and `nix run .#desktop-testnet`

## Context & Goal
There is no way to try a user-built Radica against Freenet data without publishing it to the real network. The desktop
app loads the published contract (`apps/desktop/src/web.rs` `RADICA_WEB_URL`, `RADICA_KEY`); its offline mode shows the
bundled build but has no feeds. Nothing in the repo starts a local Freenet node or puts test data in one.

Available on this machine (2026-12-13): `freenet` 0.2.177 with `freenet local` (`--ws-api-port`, `--data-dir`,
`--config-dir`, `--log-dir`, `--disable-auto-update`), `fdev` 0.3.339 (`--node-url`, `--config-dir`;
`fdev website init <name>`, `fdev website publish --key <name> <dir>`). The user's real node runs on 127.0.0.1:7509.
The terminal chat (`ui/cli/node-bridge.ts`, `chat.ts`, `feed.ts`) already runs Radica's client code in Node.

Goal (maintainer request, 2026-12-13): one command, `nix run .#desktop-testnet`, that brings up an isolated local
Freenet node, publishes the checkout's Radica to it, seeds it with test data, and opens the desktop app on it, without
touching the user's real node, identity or data.

## Requirements
1. **Testnet node**: `freenet local` on WS API port **7510** (loopback), all state in `<checkout>/.testnet/` (gitignored):
   data, config, logs, fdev keys, seed marker. Persistent across runs; a fresh start on request (`--fresh` /
   `RADICA_TESTNET_FRESH=1`) wipes it. Auto-update off. Stopped when the run ends (Ctrl-C, app closed, failure).
   `freenet`/`fdev` come from `PATH` (overridable with `FREENET_BIN` / `FDEV_BIN`); missing → fail loudly with the
   install hint, no silent fallback.
2. **Publish**: build `ui/dist` and publish the app container (same split as `freenet:publish`, `split-freenet-dist.mjs
   app`; heavy optional containers are not needed) under a testnet-only fdev key in `.testnet/`, to the 7510 node.
   Re-runs update it (`fdev website update`). The resulting contract URL is what the app opens.
3. **Seed** (idempotent, skipped when already seeded unless fresh): a Node script reusing Radica's client code (as the
   terminal chat does) against the 7510 node: several personas with names/bios, posts (some with replies and reactions),
   follows between them, a community with a post. Deterministic test identities (fixed seeds in the script) so runs are
   reproducible. Needs the Node client to target a node other than 7509 (an env var such as `RADICA_NODE=127.0.0.1:7510`,
   honoured by `network.ts` / `delegate.ts` when there is no `location`, i.e. Node only). Print a short summary.
4. **Desktop override**: env `RADICA_WEB_URL` (only `http://127.0.0.1:<port>/v1/contract/web/<key>/` or `localhost`,
   anything else refused with an error) makes the app open that contract instead of the published one. Then:
   - the node probe, Radica-origin checks (`is_radica_url`, nav allowlist, IPC gates, the native bridge's URL regex) use
     that origin/key;
   - the app never installs, starts or updates the system Freenet node (the testnet node is the script's);
   - the webview profile and the native storage blob are separate from the normal ones (e.g. a `-testnet` suffix), so the
     real identity and data are never read or written;
   - the window title says it is the testnet.
   Without the env var, behaviour is unchanged.
5. **Runner**: a cross-platform Node script (no shell-specific code) that does 1–4 in order, then runs the desktop app
   (`cargo run -p radica-desktop`) with `RADICA_WEB_URL` set, and tears the node down after. Also an npm script
   (`npm run testnet` / `npm run app:testnet`) so it works without Nix.
6. **Flake**: `apps.desktop-testnet` in `flake.nix`, like `apps.desktop` (dev shell, `ui/node_modules` installed first),
   running the runner.
7. **Docs**: README (development section: testnet), `CONTEXT.md` (testnet terms, `RADICA_WEB_URL`, `RADICA_NODE`),
   `CHANGELOG.md`. Developer-only: no `updates.ts` / `#guide-modal` entry (no user-facing capability).
8. **Tests**: Rust unit tests for the `RADICA_WEB_URL` parser and the derived origin checks; `ui/tests/` for the node
   address override and any pure runner/seed helpers; `cargo test -p radica-desktop`, `npm test`, `npm run build`.
   A real end-to-end run (node up, publish, seed, app opens on it) by the tester if `freenet`/`fdev` work here.

No user-generated content is created by users in a new UI (seed data goes through the normal client, which applies its
own checks), so the moderation layers are unchanged.

## Status
🟡 IN_PROGRESS
