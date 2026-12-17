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
  `RPC_URLS`, `GITHUB_TOKEN`, ...) must be added to its `environment:` or set on CapRover.
- Optional switches, all in the attester README: AI moderation helper (`OPENROUTER_API_KEY`), image scan
  (`IMAGE_SCAN`), The Gardener (`GITHUB_*`), contract sweep (`SWEEP`). The FreeTunes check and seeding are the FreeTunes repo's `bot/`.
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

## 9. Custom domain (optional)

A hosted-mode Freenet node can serve Radica at a name of your own, such as `https://radica.scobrudot.dev/`, instead
of `https://<node host>/v1/contract/web/<id>/`. It is the same Radica on the same network: Radica binds its contracts,
signatures and Viso delegations to its published app path, not to the address bar. The reference for the DNS
convention, the node and the proxy is freenet-core's
[docs/custom-domains.md](https://github.com/freenet/freenet-core/blob/main/docs/custom-domains.md); this is what
Radica needs from it.

1. **Use a separate hosted node.** A hosted node refuses every WebSocket that has no user token (403), so the
   attester, the bridges and fedlink cannot use it. **Never turn on hosted mode on the services node** (step 1): run
   the hosted node beside it, e.g. `freenet-gateway.scobrudot.dev`. Nothing needs publishing there: check first that
   Radica loads at `https://freenet-gateway.scobrudot.dev/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/`.
2. **Node `config.toml`** (top-level keys, no table):

   ```toml
   hosted-mode = true
   allowed-host = ["freenet-gateway.scobrudot.dev"]
   custom-domain-targets = ["freenet-gateway.scobrudot.dev"]
   ```

   Put the node's public host first in `custom-domain-targets`: it is the public origin, named by the verification
   page, and links from Radica to other apps (Viso, FreeTunes, Mail, ...) land there.
3. **DNS** at the domain's provider:

   ```text
   radica.scobrudot.dev.            CNAME  freenet-gateway.scobrudot.dev.
   _freenet.radica.scobrudot.dev.   TXT    "contract=Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw"
   ```

   The id is the `radica` web container (the one in the app's URL). It comes from the `radica` fdev key (step 2), so
   it stays the same across Radica updates and the record never needs changing. A fork uses its own id.
4. **Reverse proxy.** Copy the Caddy example from freenet-core's doc: `on_demand_tls` asking
   `http://127.0.0.1:<port>/v1/hosted/custom-domains/authorize`, a catch-all `https://` site that sets
   `X-Freenet-Custom-Domain-Site 1` and answers 421 when the Host is not the TLS name, and, on the public host's own
   site, `header_up -X-Freenet-Custom-Domain-Site` and `/v1/hosted/domains*` added to its path allowlist. Pass the
   browser's Host through (a proxy that rewrites it to `localhost` gets 421) and set
   `header_up X-Freenet-Client-IP {client_ip}` on both sites.
5. **Check** the records at `https://freenet-gateway.scobrudot.dev/v1/hosted/domains`, then open
   `https://radica.scobrudot.dev/`.
6. **Link previews (optional).** Crawlers (X, Mastodon, Telegram, Discord, WhatsApp, ...) run no JS and open no
   iframe, and at `/` the node answers its shell page (`<title>Freenet</title>`, no app meta), so a shared link shows
   no card. Point them to `/index.html`, which the node serves raw, with Radica's card meta, to a request without
   `Sec-Fetch-Dest`. Inside the catch-all `https:// { … }` site (Caddy runs `rewrite` before `reverse_proxy`):

   ```caddyfile
       # Link previews: at "/" the node answers its shell page, which has no app meta. Crawlers get Radica's
       # index.html instead, which the node serves raw to a request without Sec-Fetch-Dest (browsers still get the shell).
       @linkpreview {
           host radica.scobrudot.dev
           path /
           header_regexp User-Agent "(?i)(twitterbot|facebookexternalhit|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|mastodon|cardyb|synapse|skypeuripreview|redditbot|embedly|iframely)"
       }
       rewrite @linkpreview /index.html
   ```

   Node URL too (optional): the same matcher on the public host's site, with
   `path /v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/` and `rewrite` to that path plus `index.html`
   (inside its path allowlist). After `caddy reload`: `curl -s -A Twitterbot/1.0 https://radica.scobrudot.dev/ | grep -E 'og:|twitter:'`
   shows the meta; `curl -sI -A Twitterbot/1.0 https://radica.scobrudot.dev/icon-512.png` is `200`, `image/png`;
   `curl -s https://radica.scobrudot.dev/ | grep '<title>'` is still `<title>Freenet</title>` (the shell browsers get).
   Without the rule, sharing `https://radica.scobrudot.dev/index.html` already shows the card. X, Mastodon instances
   and Telegram keep an earlier card-less preview for days; `/?s=1` is a new URL to them. A freenet-core shell that
   copies the app's `<title>`, description, `og:` and `twitter:` meta into its `<head>` would make this rule unnecessary.

What works at a custom domain: everything the node URL has except GhostKey; links to other apps open on the node's
public origin. The node serves only Radica's own container there (any other `/v1/contract/web/<id>/` path answers
404), so Radica gets its other containers as contracts over the node's WebSocket (`/v1/contract/command`, which stays
open at a custom domain): a second connection with the visitor's token (not another user for
`--hosted-max-active-users`), one container at a time, only on first need, closed when the container is in.

| Needed for | Containers | Download per visit |
| --- | --- | --- |
| Pictures and videos (posting them, fediverse pictures, chat and call images) | `radica-filter` + `radica-litert` | ~35 MB |
| Stock GIFs, and Translate's engine | `radica-assets` | ~8 to 12 MB |
| Translate, per language other than English | `radica-lang-<code>` | ~44 MB each |

- **No cache.** Radica runs in the node's sandboxed frame (no IndexedDB, Cache API or localStorage), so the files stay
  in memory for that page only: each visit, and each reload, downloads again what it uses.
- **Verified before use.** Radica unpacks each container in the browser and compares it with the fingerprint compiled
  into the app (`fingerprints` and `langFingerprints` in `ui/freenet-assets.json`). A container that does not match is
  refused and nothing in it runs. When a download fails or does not match, or the device has less than 2 GB of memory,
  the feature stays off with its reason: pictures and videos are never posted unchecked (the composer says why),
  fediverse pictures stay hidden, and the GIF picker and Translate say they are unavailable. A reload tries again.
- **Republish the app after updating a container.** After `npm run freenet:<name>:update`, a custom domain refuses the
  new container until `npm run freenet:update` publishes an app that pins its fingerprint; the node URL takes it at
  once. The usual order (containers first, `freenet:update` last) already does this.
- **Pin each language.** A language is offered at a custom domain only with a fingerprint: run
  `npm run freenet:lang -- <code>` (with or without `--publish`) once per language. It writes
  `langFingerprints.<code>` into `ui/freenet-assets.json`; commit it, then `npm run freenet:update`. If Mozilla's
  models changed since that language was published, its fingerprint does not match the published container and the
  language stays off there: publish it again (`--publish`), then `npm run freenet:update`.

Identity and trust:

- Hosted identities are per browser origin: the key the node keeps for a visitor at the gateway URL is not the one it
  keeps at the custom domain, so each user signs in to Radica once more there (Viso or their key).
- Optional: the identity handoff copies the hosted key from the gateway to the custom domain, since both are yours
  and on the same site (`scobrudot.dev`). Add `/v1/hosted/handoff` to the public host's allowlist **first**, then set
  `identity-handoff-source = "https://freenet-gateway.scobrudot.dev"` and
  `identity-handoff-origins = ["https://radica.scobrudot.dev"]`, following the deploy order in freenet-core's doc.
  List only origins you control: the key unlocks every app's data for that user.
- Visitors of a custom domain trust whoever controls its DNS, which can repoint it to other code at any time, as on
  the ordinary web.
- `--hosted-max-active-users` is one pool for the gateway and all its custom domains. On a custom domain a reload is
  not recognised as a returning visitor, because the shell's token cookie is scoped to `/v1/contract/web/`
  (freenet-core #6593): near the cap, a user who reloads there can get the busy page.
