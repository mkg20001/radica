# Self-hosting Radica

One path to bring the whole Radica infrastructure up, top to bottom. Each step links the README that has the
details; this page only gives the order, how the pieces connect, and what to back up.

## 0. Overview

- **Freenet node**: everything else talks to it (WebSocket API on `127.0.0.1:7509`).
- **Radica web app**: published on the node as web containers; readers open it from their own node.
- **Attester**: reads the `supporter-claims` log, writes `supporter-receipts` and `handles` attestations; with the
  AI helper on, also writes to the `reports` log.
- **Donation contract + donate app**: donations on Base; the donate page makes a ZK proof (`RADICA-ZK-V1:` token)
  that the supporter pastes in Radica, and the attester turns it into a badge.
- **Matrix / Telegram bridges**: each is a member of the Radica groups that add it.
- **fedlink** (external): mirrors Radica's `directory` log to the fediverse.

```
node <- web app (readers)
node <- attester:  supporter-claims -> supporter-receipts, handles, reports
donate app -> RadicaSupport (Base) -> ZK token pasted in Radica -> attester
node <- Matrix / Telegram bridge (group member)
node <- fedlink bridge: directory -> @name@radica.<domain>
```

## 1. Freenet node

Run a node: the desktop app ([README: Launch the Desktop App](../README.md#6-launch-the-desktop-app-rust--freenet-node))
starts or installs one, or install Freenet yourself. The attester's Docker compose and its CapRover app bring their
own node ([attester/README.md](../attester/README.md#run)).

## 2. Publish the web app

Follow [README: Publish to Freenet](../README.md#5-publish-to-freenet). It needs `fdev` and fdev website keys:
`radica` (its name sets the app address), `radica-assets`, `radica-filter`, `radica-litert` and one
`radica-lang-<code>` per language. The extra containers' keys go in `ui/freenet-assets.json`.

If the `radica` key is lost, the app can no longer be updated at the same address. Back it up first (section 8).

## 3. Attester

Follow [attester/README.md](../attester/README.md): Docker compose or CapRover.

- The first start prints `attester key (add to RECEIPT_ISSUERS): <pubkey>`. Add it to `RECEIPT_ISSUERS`
  (`HANDLE_ISSUERS` is the same list) in `shared/protocol.js` and republish Radica (step 2). Until then, Radica
  ignores its receipts and handle attestations.
- A fork published under another key must set `RADICA_APP` for the attester and the bridges (default: the official app).
- `attester/docker-compose.yml` passes only `DATA_DIR` and `OPENROUTER_API_KEY`. Any other setting (`RADICA_APP`,
  `RPC_URLS`, `GITHUB_TOKEN`, `FT_CHECK`, ...) must be added to its `environment:` or set on CapRover.
- Optional switches, all in the attester README: AI moderation helper (`OPENROUTER_API_KEY`), image scan
  (`IMAGE_SCAN`), The Gardener (`GITHUB_*`), FreeTunes check and seeding (`FT_CHECK`, `FT_SEED`), contract sweep (`SWEEP`).
- Moderation: the AI helper only adds reports and holds to the existing `reports` queue; moderators still
  Dismiss or Remove, and authors still see their own held posts.

## 4. Donation contract and donate app

1. Deploy and verify `RadicaSupport`: [donation-contract/README.md](../donation-contract/README.md#deploy)
   (Base Sepolia first; see "Before Base mainnet").
2. Update `donate-app/src/config.js` with the new addresses, then build and host the page:
   [donate-app/README.md](../donate-app/README.md).
3. The attester reads the chain addresses from `donate-app/src/config.js` (copied into its image), so rebuild and
   redeploy the attester after changing it.

## 5. Matrix bridge

Follow [bridge-matrix/README.md](../bridge-matrix/README.md): standalone compose, or inside the attester's CapRover
app (`RADICA_SERVICES`). A bridged group is no longer end-to-end encrypted beyond the bridge (see its privacy warning).

## 6. Telegram bridge

Follow [bridge-telegram/README.md](../bridge-telegram/README.md): your own container, or inside the attester's
CapRover app (`RADICA_SERVICES`). Telegram can read every bridged message (see its privacy warning).

## 7. fedlink (Mastodon and the fediverse)

fedlink is a separate project: [github.com/free-network/fedlink](https://github.com/free-network/fedlink). Its README
("Running the bridge", "Portal", "Extracted contracts") is the reference; this is what Radica needs from it.

1. **Build** the bridge, admin UI and portal: `nix build .#fedlink-bridge .#fedlink-admin .#fedlink-portal`.
   Radica's claim/follow flow runs through the portal, so `portal` is required.
2. **Configure** `fedlink.toml` and run `fedlink-bridge -c fedlink.toml`:
   - `domain`: served over HTTPS behind a TLS reverse proxy that passes the `Host` header;
   - `bind`, and `admin_bind` on loopback only (the admin API has no authentication; use an SSH tunnel);
   - `admin_ui` and `portal`: the build outputs above;
   - `database`: SQLite or Postgres;
   - `node`: the Freenet node's WebSocket (port 7509);
   - `client_apps`: Radica's web app path (`/v1/contract/web/<Radica's web app id>/`), so Radica app keys are admitted.
3. **DNS and TLS**: wildcard DNS and a wildcard certificate for `*.<domain>`. Both the `radica.<domain>` extractor
   subdomain and the user subdomains from the portal need it.
4. **Add Radica** in the admin UI as an "Extracted contract" multi-user source (e.g. `radica`): give it the id of
   Radica's `directory` log. Personas become `@name@radica.<domain>`. fedlink's README cites
   `B9yiawF7J2p7tPoRDickzgRFxFafeZHtkaGCgJBJQYZ7` as an example; the id changes when `log.wasm` changes
   (`CURRENT.log` in `ui/src/legacy.ts`), so update the source after such a change. There is no command in this
   repository that prints the production id.
5. **Approvals** (portal settings in the admin UI): manual, LLM moderation (`OPENAI_API_KEY`, `[moderation]` in
   `fedlink.toml`), or always allow.
6. **In Radica**: **Settings -> Fediverse bridge**, enter the domain and the bridge's public key (base58 Ed25519,
   not a secret). Read it from the admin UI or from `GET http://127.0.0.1:8081/api/status` -> `bridge_key`
   (when `admin_bind` is `127.0.0.1:8081`).

Anonymity: the bridge ties a public domain, and its operator, to Freenet content and to the personas that follow
through it.

Moderation: Radica already applies masking, curator and AI filters, and Report / Hide author to fediverse cards.

## 8. Backup checklist

Back these up; never commit them or paste them in logs or issues.

| Item | Where | Details |
|---|---|---|
| fdev website keys `radica`, `radica-assets`, `radica-filter`, `radica-litert`, `radica-lang-*` | fdev config dir, `freenet/website-keys/` (Windows: `%APPDATA%\freenet\website-keys`) | [README §5](../README.md#5-publish-to-freenet) |
| `attester.key` (receipts, handle attestations) | `/data/attester.key` (`attester-data` volume) | [attester](../attester/README.md#run) |
| `moderator.key` (AI helper reports) | `/data/moderator.key` | [attester](../attester/README.md#ai-moderation-helper) |
| `ante.key` (FreeTunes check, `FT_CHECK` only) | `/data/ante.key` | [attester](../attester/README.md#freetunes-check) |
| `OPENROUTER_API_KEY`, `GITHUB_TOKEN` (optional) | environment | [attester](../attester/README.md#ai-moderation-helper) |
| Matrix `bridge.key` | compose: `/data/bridge.key` (`bridge-data` volume); CapRover / attester container: `/data/bridge/bridge.key` | [bridge-matrix](../bridge-matrix/README.md) |
| `MATRIX_ACCESS_TOKEN` | `bridge-matrix/.env` (gitignored) or environment | [bridge-matrix](../bridge-matrix/README.md#setup) |
| Telegram `bridge.key` | `/data/telegram/bridge.key` | [bridge-telegram](../bridge-telegram/README.md#run-your-own-bridge-without-the-attester) |
| `TELEGRAM_BOT_TOKEN` | environment or `bridge.env` | [bridge-telegram](../bridge-telegram/README.md#setup) |
| `DEPLOYER_KEY`, `ETHERSCAN_API_KEY` | environment, at deploy time only | [donation-contract](../donation-contract/README.md#deploy) |
| fedlink `database` (SQLite file or Postgres), the bridge's data directory, `OPENAI_API_KEY` (LLM approvals only) | fedlink host | [fedlink](https://github.com/free-network/fedlink) |
| Freenet node data (`freenet-data`, `freenet-config` volumes; CapRover `/root/.local/share/freenet`) | node host | [attester](../attester/README.md#caprover) |

fedlink's README does not say where the bridge keeps its own signing key; check in fedlink before relying on the
backup above.

Not secrets, no need to hunt for them:

- the donate app has no server and no keys;
- the `Radica bridge key` and `attester key` lines printed at start, and the fedlink key in Settings, are public halves;
- `BASE_RPC` and `BASE_SEPOLIA_RPC` are not secret;
- the donation contract has no owner or admin key: after deploy, `DEPLOYER_KEY` controls nothing in `RadicaSupport`.
