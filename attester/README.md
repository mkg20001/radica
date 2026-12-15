# Radica attester

Bot that turns donations into supporter badges with no human in the loop:

1. A supporter makes a ZK proof on the donate page and pastes the `RADICA-ZK-V1:` token in Radica, which publishes it
   in the Freenet log `supporter-claims`.
2. The attester reads new claims, checks each one:
   - the proof is for the same Radica key that published the claim;
   - the scope, chain, contract and tier group are Radica's;
   - the donation (nullifier) was not already attested for another key;
   - `Semaphore.verifyProof` accepts it on-chain.
3. For a valid claim it signs a supporter receipt and publishes it in the log `supporter-receipts`; Radica picks it up
   and activates the badge.

The attester never learns which wallet donated, and every claim stays public, so anyone can re-check its work.

## Run

From the repository root, on a machine with Docker:

```bash
docker compose -f attester/docker-compose.yml up -d --build
```

```bash
docker compose -f attester/docker-compose.yml logs -f attester
```

The first start prints `attester key (add to RECEIPT_ISSUERS): <pubkey>`. Add that key to `RECEIPT_ISSUERS` (also aliased as `HANDLE_ISSUERS`) in `shared/protocol.js` (re-exported by `ui/src/supporter.ts`) and publish Radica: until then, Radica ignores its receipts and handle attestations.

The key is in the `attester-data` volume (`/data/attester.key`). Back it up. If it leaks, remove it from
`RECEIPT_ISSUERS` / `HANDLE_ISSUERS`: the thief can only mint badges or attest handles, never touch funds.

### CapRover

One app runs both the node and the bot (`attester/Dockerfile.caprover`, via `captain-definition` at the repo root).

1. CapRover → Apps → create `radica-attester`, tick **Has Persistent Data**.
2. App Configs → Persistent Directories: `/data` (the bot's key and state) and `/root/.local/share/freenet` (node data).
3. Deployment: deploy this repository (Method 3, GitHub repo + branch `master`), or from your PC: `caprover deploy`.
4. Logs (App → Deployment → View app logs) print the attester key.

No port needs to be exposed. Freenet comes from its official installer (prebuilt binary), so the build is quick.

To share one node with other apps on the same CapRover, run the node as its own app (only the node, its API kept on
CapRover's private network, never on a public port) and set `FREENET_WS=ws://srv-captain--<node app>:7509/v1/contract/command`
here: with `FREENET_WS` on another host, this container starts no node of its own, and `/root/.local/share/freenet`
is not needed. Unset or loopback `FREENET_WS` keeps the node in this container.

Settings (environment): `FREENET_WS`, `RADICA_APP` (Radica's app path), `RPC_URLS` (comma separated), `POLL_MS`,
`DATA_DIR`. Chain addresses come from `donate-app/src/config.js`.

The same app can also run the Matrix bridge (opt-in, off by default): see
[`bridge-matrix/README.md`](../bridge-matrix/README.md#run-on-caprover-same-container-as-the-attester).
It can run the Telegram bridge too: see [`bridge-telegram/README.md`](../bridge-telegram/README.md).
Pick the services with `RADICA_SERVICES` (any of `attester`, `gardener`, `bridge`, `telegram`, comma separated; unset = attester,
plus the Matrix bridge if `MATRIX_*` is set and the Telegram bridge if `TELEGRAM_BOT_TOKEN` is set).

To run your own bridge **without the attester** (CapRover or plain Docker), follow
[Matrix](../bridge-matrix/README.md#your-own-bridge-without-the-attester) or
[Telegram](../bridge-telegram/README.md#run-your-own-bridge-without-the-attester).

## AI moderation helper

Optional, off by default. With `OPENROUTER_API_KEY` set, the same process also reads the public posts written in the last week, and edited ones again after each edit,
(the feeds of whoever is in the public directory), asks a model which ones are spam, a scam, a threat, illegal content
or doxxing, and adds a report for those to the public `reports` log: the queue the moderators see in Blocklists. Its
reports start with `[AI]`.

Its key (`/data/moderator.key`, printed at start as `reports as <pubkey>`) is separate from the attester's, is no
moderator and sits on nobody's blocklist. Do not name this key a moderator. It never reads chats or private rooms.

**As its own app.** So that slow model calls never delay receipts, run the helper in a second CapRover app from the same
image: `RADICA_SERVICES=gardener`, `OPENROUTER_API_KEY` and its other settings, `FREENET_WS` pointing to the shared node,
persistent `/data`. It then runs only the helper (no receipts, handles, sweep or FreeTunes, no `attester.key`), and
spares every key in `RECEIPT_ISSUERS`. Remove `OPENROUTER_API_KEY` from the attester app, so the helper runs once.
Before the first start, copy `moderator.key` and `moderated.json` from the attester's `/data` to the new app's `/data`:
a new key would not be in `AI_REPORTERS`, and without the state the holds it placed would never be resolved.

For `threat`, `illegal` and `doxxing` (and `scam` only when the model says `confidence: high`), its report also
**holds** the post: hidden at once, no timeout, for everyone following Radica's moderation (same reach as a
moderator's own Remove), while the author still sees their own post and the queue shows it first, marked
"⏸ held by the AI helper". Before holding (never before reporting) it asks the model a second time about that one
post alone, so a post cannot talk it into holding the ones around it. A moderator's **Dismiss** lifts the hold at
once; **Remove** replaces it with their own, permanent one. If the author edits a held post and it no longer
deserves the report, the bot retracts it on its own next pass.

If a category's holds keep getting Dismissed rather than Removed — half or more of at least 3 decided — the bot
stops holding for that category (back to report-only) until a human changes that; it never affects the other
categories, and a category with no decided holds yet is never judged.

Settings (environment):

- `OPENROUTER_API_KEY`: the key. On CapRover: App Configs → Environmental Variables. Never commit it.
- `MOD_MODEL` (default `openrouter/free`), `MOD_POLL_MS` (default 15 minutes).
- `MOD_DAILY_REQUESTS` (default 40; ten posts go in one request, plus one more for each post it double-checks before
  holding), `MOD_DAILY_REPORTS` (default 20) and `MOD_DAILY_HOLDS` (default 5): a ceiling per day, so a flood of
  posts or a post written to fool the model cannot use up the quota, fill the queue, or hide too much at once.
- `RADICA_MAINTAINER`, `RADICA_DEFAULT_MODS` (comma separated): whose blocklists decide a hold's outcome (and who remain immune alongside community owners/moderators). Defaults to Radica's own (`ui/src/types.ts`).
- `GITHUB_REPO` (default `scobru/radica`), `GH_POLL_MS` (default 30 minutes), `GITHUB_TOKEN` (optional): enables **🌱 The Gardener** to watch public GitHub commits (and mirror/close labeled `greenhouse` Issues when `GITHUB_TOKEN` is set) and automatically set resolved Greenhouse proposals to `done`.
- `GARDENER_COMMUNITIES` (optional, comma-separated community IDs e.g. `c_radica,c_tech`): when set, restricts chat moderation strictly to those communities (when omitted, The Gardener patrols every public community where it has been added as moderator).
- **Community chat gardening (opt-in)**: promote or remove The Gardener via `Community Moderation Panel` or the chat Community Info drawer (moderator/owner only: `Add Gardener` / `Delete Gardener`) so it monitors `community-chat/<id>`, posts a warning on a 1st offense, and bans + removes the message on a 2nd offense (private E2EE rooms are never read).

The text of public posts goes to OpenRouter and to the model it picks (see TERMS.md, section 6).

### Images

With the AI helper on, it also scores the images of public posts on this machine, with the same model Radica runs at
upload ([Moderator by Desert Ant Labs](https://desertant.com/models/moderator/)). Images are not sent anywhere. A score
of 0.8 or more holds the post as above (category `nsfw`, same daily report and hold ceilings, same switch-off after
dismissed holds); 0.5 to 0.8 is only logged. At most 10 new images per pass, and each image is judged once.

- `IMAGE_SCAN` (`0` turns it off), `MEDIA_WASM` (default `../ui/src/wasm/media.wasm`, copied into the image).
- Network: the model is downloaded from `huggingface.co` at first load into `DATA_DIR/models`; the library sends licence
  requests with a persisted device id to `events.desertant.com` (`DAL_LICENSE_ENDPOINT` overrides it).
- Licence: [Desert Ant Labs Source-Available 1.0](https://license.desertant.com/1.0), free below 100,000 monthly active
  devices per platform and model, attribution required.
- Runs on Linux x64/arm64 and macOS arm64 (Linux needs `libcurl4`). If it cannot load, only text is moderated.
- Not checked: authors outside the directory, posts older than 7 days, frames after the first of an animation, comment
  images, `https:` links, video, avatars, article bodies, private rooms and DMs. The node caches the media it fetches.

## FreeTunes check

Optional, off by default. With `FT_CHECK=1` the same process reads the FreeTunes public directory, opens each listed release
and looks every track up on [MusicBrainz](https://musicbrainz.org) (artist + title, exact match after ignoring case, accents
and brackets). A track that exists there gets a `copyright` report in FreeTunes' `reports` contract, the queue its
moderator sees at `#/admin`; the note starts with `[AI]` and names the MusicBrainz recording. It only reports: nothing is
hidden, and an artist posting their own song that is already on MusicBrainz is for the moderator to dismiss.

The bot signs its reports with its own ante identity (`/data/ante.key`, printed at start) and grinds the 18-bit proof of
work FreeTunes asks for (about a second per report). It never uses a model: no `OPENROUTER_API_KEY` is needed.

Settings (environment): `FT_CHECK` (on when set), `FT_POLL_MS` (default 30 minutes), `FT_DAILY_LOOKUPS` (default 300),
`FT_DAILY_REPORTS` (default 20), `MB_USER_AGENT` (default `radica-attester/1`; MusicBrainz asks for a contact in it),
`FT_DIRECTORY` and `FT_REPORTS` (the contracts' instance ids; defaults match FreeTunes' published contracts).

Needs the FreeTunes reports contract to exist already (the first FreeTunes visitor creates it). Each track's artist and
title go to MusicBrainz (see TERMS.md, section 6).

## FreeTunes seeding

Optional, off by default. With `FT_SEED=1` the node also fetches the chunk contracts of every live FreeTunes release (the
MP3 slices and the cover), so it holds a backup copy of the songs. It runs in the background, on its own poll, and never
holds up receipts. A release is seeded once per version (`instance@ts`); a chunk that cannot be reached is retried on a later
pass. Progress is kept in `data/ft-seed.json`. It needs no ante key, so it works without `FT_CHECK`.

Settings (environment): `FT_SEED` (on when set), `FT_SEED_POLL_MS` (default 60 minutes), `FT_SEED_MAX_MB` (default 2048),
`FT_SEED_PER_PASS` (releases per pass, default 3).

What it is not:
- **No availability guarantee.** It only puts the data on this node. Nobody is promised the songs stay reachable.
- **The ceiling counts bot-fetched bytes**, not the node's disk (which also holds feeds and more). The node's own hosting
  cap (`--max-hosting-storage`) must be at least `FT_SEED_MAX_MB`, or the node sheds the copies anyway.
- **Copyright reports are skipped.** A release with a `copyright` report in FreeTunes' `reports` contract (including the
  bot's own `[AI]` ones from `FT_CHECK`) is not seeded, and neither are removed or blocked releases. A report the moderator
  dismissed may stay in that contract, so such a release stays skipped.
- **Covers are not NSFW-scanned.** The bot shows nothing, but it does store the cover images it fetches.
- **The subscribed GET is an unverified default.** Whether a plain GET keeps the state on the node is not known; the bot
  GETs with subscribe on, which should keep it. Run `scripts/ft-seed-probe.js` on a real node to settle it (header of the
  script has the steps) before relying on it.

## Handle attestation

On every `POLL_MS` tick, the same `attester.key` identity also acts as an observation-order oracle on the shared `handles` log (`shared/handles.js`):

1. Fetches `handles` (`HANDLES_LOG`); if the log is missing or times out (`null`), returns without marking bootstrap complete.
2. Verifies each entry with `verifyLogEntry` (`log-contract` size limits, key parity, v2 PoW / legacy v1, direct Ed25519 or Viso `Cert`).
3. Runs `planHandleAttestations` against `HANDLE_ISSUERS` (`shared/protocol.js`): keeps existing Tier 1 attestations, orders newly observed claims by observation time (clamping back-dated `ts = 1` claims past `MAX_LOG_SKEW_MS`), and publishes replaceable `handle_attest` state slots (`stateSlotId("handle_attest", owner)`) — or clearing slots (`handle: ""`) when an attested owner releases or loses a rename.
4. Persists bounded `{ bootstrapped, firstSeen }` observation state (active claims only) inside `/data/attested.json` alongside supporter claim state (`done`, `seen`, `tiers`).

## Contract sweep

After a new `contract.wasm` or `log.wasm`, readers carry a feed or log forward when they open it (`ui/src/legacy.ts`).
The attester moves the rest, in the background: the shared logs (`directory`, `communities`, `handles`, `supporter-receipts`, …),
and for each person in `directory` their feed and their own logs (`inbox/<key>`, `blocklist/<key>`, …). Each pass it
checks `SWEEP_PER_PASS` of each kind; one found only under an earlier build listed in `LEGACY` is PUT under the
current one (`src/sweep.js`). Progress is kept per build pair in `data/swept-<feed>-<log>.json`; a lookup that fails is
retried on later passes, up to 3 times. Chats and rooms are carried by their members.

Settings (environment): `SWEEP` (`0` turns it off), `SWEEP_PER_PASS` (default 5), `LEGACY_TS` (default
`../ui/src/legacy.ts`, copied into the image).

## Test

```bash
npm install && npm test
```

Needs `ui` and `donate-app` dependencies installed: the tests check receipts and log signatures against Radica's own code.
