# TASK-110: one self-hosting guide for the whole infrastructure

## Context & Goal
Maintainer question (2026-12-14): is there a guide to bring the whole Radica infrastructure back up (attester,
ZK supporter proofs, moderator, bridges incl. Mastodon/fedlink)? No: each service has its own README
(`attester/`, `bridge-matrix/`, `bridge-telegram/`, `donation-contract/`, `donate-app/`, root `README.md`
Getting Started and testnet), and fedlink's own bridge guide lives outside this repo
(https://github.com/free-network/fedlink, README "Running the bridge" / "Portal" / "Extracted contracts").
Nothing says the order, how the pieces connect, or which keys and secrets must be backed up.

Goal: one entry point, `docs/SELF-HOSTING.md`, that an operator follows top to bottom.

## Requirements
- Order of bring-up: Freenet node, publish the web app, attester (incl. ZK supporter badges and the AI moderation
  helper), donation contract (Base) + donate app, Matrix bridge, Telegram bridge, fedlink bridge.
- Link to the existing READMEs for details; do not copy their content. Only facts verified in this repo or in
  fedlink's README.
- fedlink part (from fedlink's README, master, read 2026-12-14): build `nix build .#fedlink-bridge .#fedlink-admin`,
  run `fedlink-bridge -c fedlink.toml` (`domain` over HTTPS behind a TLS reverse proxy, `bind`, loopback-only
  `admin_bind` with no auth, `database` SQLite/Postgres, `node` ws 7509); `client_apps` with Radica's web app path
  so Radica app keys are admitted; Radica's `directory` log added in the admin UI as a multi-user "Extracted
  contract" source (e.g. `radica`), personas become `@name@radica.<domain>` (needs DNS/TLS for that subdomain);
  approval modes manual / LLM (`OPENAI_API_KEY`) / always allow; then Radica **Settings -> Fediverse bridge**
  (domain + key). Anonymity note: the bridge ties a public domain to Freenet content.
- A checklist of keys/secrets to back up and never commit (e.g. `attester.key`, `OPENROUTER_API_KEY`, bridge
  tokens/keys, contract deployer key, fedlink database/keys) — each verified against the code/READMEs.
- Linked from root `README.md`; `CHANGELOG.md` entry. Docs only: no code change.

## Status
🟢 DONE (2026-12-14)

## Reality check (2026-12-14)
Nothing shipped yet: no `docs/` directory, no self-hosting entry in `README.md`, `CHANGELOG.md` or `ui/src/updates.ts`.
Every service README exists. Checked against the code (`env.*` reads in `attester/src`, `bridge-matrix/src`,
`bridge-telegram/src`, `donation-contract/hardhat.config.js`) and fedlink's README (master, read 2026-12-14). Corrections
and additions to the Requirements:

1. **fedlink also needs its portal.** Radica's claim/follow flow runs through fedlink's Portal: `fedlink.toml` needs
   `portal = "<output of nix build .#fedlink-portal>"`, and the approval modes are portal settings. Our testnet writes
   `portal` (`ui/scripts/testnet-lib.mjs` `fedlinkToml`), and `ui/testnet/fedlink/bridge.mjs` fails with "the bridge
   reports no portal" without it. Build line: `nix build .#fedlink-bridge .#fedlink-admin .#fedlink-portal`.
2. **The Settings -> Fediverse bridge "key" is the bridge's public key**: base58 Ed25519, 32 bytes
   (`ui/src/fedlinkConfig.ts` `validFedlinkKey`, default `DCm9tz…gSg`). Not a secret. The operator reads it from the
   admin API, `GET http://127.0.0.1:8081/api/status` -> `bridge_key` (`ui/testnet/fedlink/bridge.mjs`), or from the admin UI.
3. **Subdomains need wildcard DNS and a wildcard TLS certificate** (`*.<domain>`), and the reverse proxy must pass
   the `Host` header (fedlink README). This is more than "DNS/TLS for `radica.<domain>`": user subdomains from the portal
   also need it.
4. **The `directory` log id changes with `log.wasm`.** fedlink's README gives `B9yiawF7J2p7tPoRDickzgRFxFafeZHtkaGCgJBJQYZ7`,
   which is not in this repo, and the id moves to a new key when `CURRENT.log` in `ui/src/legacy.ts` changes. The doc must
   cite it as fedlink's example and say to update the source after a `log.wasm` change. The testnet gets the id from the
   seed bundle (`--directory-id`); there is no command for production, so the doc must not make one up.
5. **The fedlink bridge's own signing key: where it is stored is not documented** in fedlink's README (the toml example has
   no key path). The doc lists "the fedlink `database` and the bridge's data directory" as things to back up, and says
   the key's location is to be checked in fedlink. It must not give a path.
6. **The attester's `docker-compose.yml` passes only `DATA_DIR` and `OPENROUTER_API_KEY`.** Every other setting
   (`GITHUB_TOKEN`, `FT_CHECK`, `RPC_URLS`, `RADICA_APP`, ...) has to be added to its `environment:` or set on CapRover.
   Say so; do not edit the compose file (docs only).
7. **Publishing the web app needs fdev website keys.** `fdev website init radica` creates the key whose name sets the app
   address; there are also `radica-assets`, `radica-filter`, `radica-litert` and `radica-lang-<code>` (`README.md`
   section 5). fdev stores them under its config dir, `freenet/website-keys/` (on Windows `%APPDATA%\freenet\website-keys`,
   per `ui/scripts/testnet-lib.mjs`). If `radica` is lost, the app can no longer be updated at the same address: this
   is the most important item in the checklist.
8. **A self-hosted attester only counts if Radica trusts it**: its public key must be in `RECEIPT_ISSUERS`
   (`shared/protocol.js`, `HANDLE_ISSUERS` is the same list), and Radica must be republished. A fork published under
   another key must also set `RADICA_APP` for the attester and the bridges (default: the official app).

Secrets and keys, verified (the checklist uses only these):

| Item | Where | Source |
|---|---|---|
| fdev website keys `radica`, `radica-assets`, `radica-filter`, `radica-litert`, `radica-lang-*` | fdev config dir `freenet/website-keys/` | README.md §5, `ui/scripts/testnet-lib.mjs` |
| `attester.key` (receipts and handle attestations) | `/data/attester.key` (`attester-data` volume) | attester/README.md |
| `moderator.key` (AI helper reports) | `/data/moderator.key` | attester/README.md |
| `ante.key` (FreeTunes check, `FT_CHECK` only) | `/data/ante.key` | attester/README.md |
| `OPENROUTER_API_KEY`, `GITHUB_TOKEN` (optional) | env | attester/README.md, `attester/src` |
| Matrix `bridge.key` | compose: `/data/bridge.key` (`bridge-data`); CapRover / one container: `/data/bridge/bridge.key` | bridge-matrix/README.md |
| `MATRIX_ACCESS_TOKEN` | `bridge-matrix/.env` (gitignored) or env | bridge-matrix/.env.example, `.gitignore` |
| Telegram `bridge.key` | `/data/telegram/bridge.key` | bridge-telegram/README.md |
| `TELEGRAM_BOT_TOKEN` | env / `bridge.env` | bridge-telegram/README.md |
| `DEPLOYER_KEY`, `ETHERSCAN_API_KEY` (optional `BASE_RPC`, `BASE_SEPOLIA_RPC` are not secret) | env at deploy time only | donation-contract/README.md, `hardhat.config.js` |
| fedlink `database` (SQLite file or Postgres), bridge data, `OPENAI_API_KEY` (LLM approval only) | fedlink host | fedlink README |
| Freenet node data (`freenet-data`, `freenet-config` volumes; CapRover `/root/.local/share/freenet`) | node host | attester/docker-compose.yml, attester/README.md |

Not secrets (say so, so nobody hunts for them): the donate app has "no server and no keys"; the Settings bridge key and
the printed `Radica bridge key` / `attester key` lines are public halves. The donation contract has no owner or admin
key: after deploy, `DEPLOYER_KEY` controls nothing in `RadicaSupport` (donation-contract/README.md).

No product decision needed: the doc only documents what exists.

## Plan
Docs only. No code, contract, wire format or stored data change, so nothing for `legacy.ts`.

- **New `docs/SELF-HOSTING.md`** (first file in `docs/`). Sections, in bring-up order, each 3-8 lines plus a link to the
  README that has the details (no copied steps):
  0. Overview: what each piece does and how they connect (node <- app; attester reads `supporter-claims`, writes
     `supporter-receipts`, `handles`, `reports`; donate app -> contract on Base -> ZK token pasted in Radica; bridges are
     group members; fedlink mirrors `directory`). One short ASCII or list diagram at most.
  1. Freenet node (`README.md` Getting Started / desktop app; the attester compose brings its own node).
  2. Publish the web app (`README.md#5-publish-to-freenet`): fdev keys, extra containers, `ui/freenet-assets.json`.
  3. Attester (`attester/README.md`): compose or CapRover; add the printed key to `RECEIPT_ISSUERS` and republish (2.);
     AI moderation helper (`OPENROUTER_API_KEY`), image scan, Gardener, FreeTunes, sweep as optional switches;
     Reality check 6 (compose env).
  4. Donation contract + donate app (`donation-contract/README.md`, `donate-app/README.md`): deploy, verify,
     update `donate-app/src/config.js`; the attester reads chain addresses from that file, so rebuild the attester after.
  5. Matrix bridge (`bridge-matrix/README.md`), 6. Telegram bridge (`bridge-telegram/README.md`): standalone or in the
     attester container (`RADICA_SERVICES`); privacy warning in one line.
  7. fedlink (external, https://github.com/free-network/fedlink): the facts from the Requirements plus Reality check
     1-5; Radica side: Settings -> Fediverse bridge, domain + public key; anonymity note.
  8. Backup checklist: the table above, as "back up / never commit".
  Moderation note in 3. and 7. (one line each): the AI helper and the bridges plug into the existing 3 layers; Radica
  already applies masking, the curator/AI filters and Report / Hide author to bridged messages and fediverse cards.
- **`README.md`**: one link to `docs/SELF-HOSTING.md` at the top of "Getting Started" (or the end of section 5).
- **`CHANGELOG.md`**: one `**DOCS**` (or `**NEW**`) line under `5.9.0 / 2026-12-14`, TASK-110.
- **`ui/src/updates.ts` and `#guide-modal`: no change.** This is operator documentation, not something a Radica user
  sees or can reach in the app (same as TASK-101, operator-side only). AGENTS.md's updates rule covers user-facing
  features.
- **Moderation, 3 layers**: no new user-generated content path; nothing to add. The doc only points to the existing ones.
- **`CONTEXT.md`**: no new domain terms.

## Tasks
- [x] [core] core-1: write `docs/SELF-HOSTING.md` per Plan sections 0-8, using only facts from the Reality check table and
  the linked READMEs; links relative to `docs/` (`../attester/README.md`, `../README.md#5-publish-to-freenet`, ...).
- [x] [ui] ui-1: `README.md` link to `docs/SELF-HOSTING.md` (Getting Started) and the `CHANGELOG.md` line under 5.9.0;
  no `updates.ts` / `#guide-modal` change (see Plan). (after: core-1 for the final file name only)
- [x] [test] test-1: check every relative link and anchor in `docs/SELF-HOSTING.md` and the new README link resolves
  (files exist; headings match GitHub anchors), every env var and path named appears in the cited README/code, no
  secret value is written; run `npm test` and `npm run build`; close the spec and the `ISSUES.md` row. (after: core-1, ui-1)
