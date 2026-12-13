# Radica <-> Matrix bridge

A relay bot you run yourself. It copies text between one native Radica group (`privroom_…`) and one Matrix room, both
ways. Matrix then reaches further: with a [mautrix](https://docs.mau.fi/bridges/) bridge on your homeserver, the same
messages reach Telegram, WhatsApp, Signal, Discord and more.

There is no central Radica bridge: whoever wants a bridge runs it, with their own Matrix account and their own Radica
bridge key.

## Privacy warning

**A bridged group is no longer end-to-end encrypted beyond the bridge.** The bridge is a member of the group: it holds
the group key, reads every message in clear and posts it to the Matrix room, where the homeserver and every network
bridged to that room (Telegram, WhatsApp…) see it too. Radica shows a "Bridged" badge and posts an
announcement in the group when the bridge joins, so members know. Only bridge groups whose members accept this.

## Setup

1. **Matrix bot account.** Register a dedicated account for the bot on your homeserver (not your own account) and get
   its access token (Element: Settings -> Help & About -> Access Token, then log out of Element *without* signing out
   that session, or use a `/login` call). The token is a password: keep it out of git and logs.
   Messages sent from the bot's own account are never relayed (loop guard), so with your personal account your own
   messages would silently not reach Radica; the log warns about this:
   `[bridge] warning: messages sent from <mxid> itself are never relayed (loop guard): use a dedicated Matrix account for the bot`.
2. **Matrix room.** Create an **unencrypted** room (v1 refuses encrypted rooms) and invite the bot, or note an
   existing room's id or alias. The bot joins it itself. A room id is `!id:server` (room version 1-11) or, for room
   version 12+ (the default on current homeservers), `!` followed by 43 characters with no `:server`
   (e.g. `!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE`; Element: Room settings -> Advanced). An alias is
   `#alias:server`. A version 12 id names no server, so for a room on another homeserver invite the bot (or use the
   alias): its homeserver cannot join such a room by id alone.
3. **Configure.** From the repository root:
   ```bash
   cp bridge-matrix/.env.example bridge-matrix/.env
   ```
   Fill `MATRIX_HOMESERVER` and `MATRIX_ACCESS_TOKEN`. Leave `BRIDGE_ROOMS` empty for now.
   `MATRIX_HOMESERVER` is the **client API base URL**, not the website (e.g. not `https://gitter.im`): check that
   `<hs>/_matrix/client/versions` answers, or read `m.homeserver.base_url` from `https://<domain>/.well-known/matrix/client`.
   A wrong URL logs `Matrix 404 … is MATRIX_HOMESERVER the client API base URL? check <hs>/_matrix/client/versions or /.well-known/matrix/client`;
   a bad token logs `MATRIX_ACCESS_TOKEN invalid or logged out`.
4. **Run.**
   ```bash
   docker compose -f bridge-matrix/docker-compose.yml up -d --build
   docker compose -f bridge-matrix/docker-compose.yml logs -f bridge
   ```
   The log prints `Radica bridge key (…): <64 hex chars>` first, before any Matrix or Freenet call. That key is
   public; give it to the group owner. The secret half is `/data/bridge.key` in the `bridge-data` volume: back it up,
   never share it. Next comes `[bridge] Radica app path: <app> (must match the path you open Radica at)`: the owner
   must add the bridge from a Radica opened at that same path (`RADICA_APP`), or the bridge never finds the group.
5. **Add the bridge in Radica.** The group owner or a moderator opens the group -> **Info** -> **Add bridge**
   and pastes the bridge key. Then take the group's id from the same page: **Info -> Group ID** (creator and
   moderators) with a **Copy** button.
6. **Map the room.** Add the pair to `.env`, then restart:
   ```
   BRIDGE_ROOMS=privroom_xxxx=!roomid:matrix.example.org
   ```
   (or `privroom_xxxx=!<43 chars>` for a room version 12+ room, or `privroom_xxxx=#alias:matrix.example.org`)
   ```bash
   docker compose -f bridge-matrix/docker-compose.yml up -d
   ```
   Several groups: comma separated, one Matrix room per group. The left side is the **Group ID** (`privroom_<ts>_<hex>`,
   copy it from the group's Info page), not the group's name. A bad pair does not stop the bridge: the log prints a
   warning ending `, pair ignored` and the other pairs keep working.

Both are needed (two-party consent): the group must have added this bridge key **and** the operator must list the
room in `BRIDGE_ROOMS`. Nothing from before the bridge started is copied (no backfill).

**Stop bridging:** in Radica, the owner or a moderator presses **Remove** on the bridge's member tile (Info). That kicks it and rotates the group
key, so the bridge can no longer read new messages. Or remove the room from `BRIDGE_ROOMS` on the bridge side.

Already running a Freenet node in Docker? Drop the `freenet` service from `docker-compose.yml` and set
`network_mode: "container:<node container>"` on `bridge`. Every setting is described in `.env.example`.

## Run on CapRover (same container as the attester)

The attester's CapRover app ([`attester/README.md`](../attester/README.md#caprover)) can also run the bridge, using
the same Freenet node. It stays off until you turn it on.

1. CapRover -> Apps -> your attester app -> **App Configs** -> **Environmental Variables**: set `MATRIX_HOMESERVER`
   and `MATRIX_ACCESS_TOKEN` (and later `BRIDGE_ROOMS`; other settings as in `.env.example`). Save and redeploy.
2. Bridge data lives in `/data/bridge` (`bridge.key`, `bridge.json`), inside the app's persistent `/data`; the
   attester keeps its own files in `/data`. Back up `/data/bridge/bridge.key`, never share it.
3. In the app log (App -> Deployment -> View app logs), bridge lines start with `[bridge] `. Look there for
   `Radica bridge key (…)` and follow Setup steps 5-6 above: the owner adds the key in Radica, then you add the
   pair to `BRIDGE_ROOMS` and redeploy. Same two-party consent and privacy warning as above.
4. If the bridge crashes, only the bridge restarts (wait grows from 5 s up to 5 min); the node and the attester keep
   running. A config error (missing or invalid `MATRIX_*`, `FREENET_WS`, numbers) repeats in the log; a bad
   `BRIDGE_ROOMS` pair is only skipped with a warning (`, pair ignored`), the bridge still starts.

**Turn it off:** remove `MATRIX_HOMESERVER` and `MATRIX_ACCESS_TOKEN` and redeploy. The log then says
`matrix bridge: off`. The data in `/data/bridge` stays for next time.

### Your own bridge, without the attester

You do not need the attester (no Gardener, receipts or AI moderation) to run a bridge. First do Setup steps 1-2 (bot
account and Matrix room), then pick one way.

**CapRover.**

1. Apps -> create an app (e.g. `radica-bridge`), tick **Has Persistent Data**.
2. App Configs -> **Persistent Directories**: `/data` (bridge key and state) and `/root/.local/share/freenet` (node).
3. **Environmental Variables**: `RADICA_SERVICES=bridge`, `MATRIX_HOMESERVER`, `MATRIX_ACCESS_TOKEN`. Save.
4. Deployment: deploy this repository (GitHub repo + branch `master`, or `caprover deploy`). No port to expose.
5. App -> Deployment -> View app logs shows `services: freenet bridge`, then
   `[bridge] … Radica bridge key (…): <64 hex>`. The secret half is `/data/bridge/bridge.key`.
6. In Radica: group -> **Info** -> **Add bridge**, paste the key, copy the **Group ID**.
7. Add `BRIDGE_ROOMS=privroom_x=!room:server` (or `privroom_x=!<43 chars>` for room version 12+, or
   `privroom_x=#alias:server`) to the variables and save (the app restarts).

**Plain Docker (one container: Freenet node + bridge, no attester).** From the repository root (on Windows, clone with
`git clone -c core.autocrlf=false` so the start script keeps Unix line endings):

1. Put the settings in a file outside git, e.g. `bridge.env`:
   ```
   RADICA_SERVICES=bridge
   MATRIX_HOMESERVER=https://matrix.example.org
   MATRIX_ACCESS_TOKEN=…
   ```
2. Build and run. The `/data` volume holds the bridge key: **never delete it**, or the bridge gets a new key and must
   be added to every group again.
   ```bash
   docker build -f attester/Dockerfile.caprover -t radica-bridge .
   docker run -d --name radica-bridge --restart unless-stopped --env-file bridge.env \
     -v radica-data:/data -v freenet-data:/root/.local/share/freenet -v freenet-config:/root/.config/freenet radica-bridge
   ```
3. Read the bridge key: `docker logs -f radica-bridge`, line `[bridge] … Radica bridge key (…): <64 hex>`. The secret
   half is `/data/bridge/bridge.key`; back it up with
   `docker cp radica-bridge:/data/bridge/bridge.key .` and keep that copy private.
4. In Radica: group -> **Info** -> **Add bridge**, paste the key, copy the **Group ID**.
5. Add the room pair to `bridge.env`, then recreate the container (`docker rm -f radica-bridge` and the `docker run`
   above; `docker restart` does not reread the file).

Both bridges in one container: `RADICA_SERVICES=bridge,telegram` with both sets of variables. Run one container, not
two. No attester setting (`RPC_URLS`, `OPENROUTER_API_KEY`, attester key) is needed.

`RADICA_SERVICES` is a comma list of `attester`, `bridge`, `telegram` (case-insensitive, spaces ignored). Unset or
empty = attester on, Matrix bridge on if both `MATRIX_*` are set, Telegram bridge on if `TELEGRAM_BOT_TOKEN` is set. A
list is exact. An unknown name, or a bridge without its variables, prints an error and the container exits. The Freenet
node always runs; if it stops, the container stops and is restarted.

[`docker-compose.yml`](docker-compose.yml) (Setup above) is the other plain Docker way: node + Matrix bridge in two
containers, no attester, `RADICA_SERVICES` ignored. Its volume layout differs (`/data/bridge.key`): do not switch
between the two without moving the key.

[Telegram bridge](../bridge-telegram/README.md): bridge a Telegram group directly.

## Telegram, WhatsApp, Signal… through mautrix

1. Install the mautrix bridge for that network on your homeserver and log it into **your own** account there
   (see the [mautrix docs](https://docs.mau.fi/bridges/)).
2. Open the portal room it creates for the chat you want, invite the Radica bridge bot into it, and turn on
   **relay mode** for that portal, so the bot's messages go out through your account with the sender's name as prefix.
3. Put that portal room in `BRIDGE_ROOMS`.

The relay-mode command and its config differ between mautrix bridges and versions: **check your bridge version's
docs** instead of copying commands from elsewhere. The portal room must be unencrypted (mautrix can be configured to
encrypt portals; v1 of this bridge refuses those).

## Limits (v1)

- Text only. Media becomes a placeholder: `sent an image (not bridged)` towards Radica, `[media, open in Radica]` towards
  Matrix.
- Matrix messages appear in Radica as `[Matrix] Name: text`, posted by the bridge member; Radica readers can Report or
  Hide the bridge, not single Matrix senders.
- Deleting a message on Matrix (redaction) deletes the relayed copy in Radica. Edits, and deletes made in Radica, are
  not mirrored.
- Native Radica groups only: no channels, no River rooms.
- A group bridged to both Matrix and Telegram relays between them, as `name (Telegram): text`. Update both bridges.
  - Do not also link that Matrix room and Telegram group with another bridge (e.g. mautrix-telegram): messages appear
    twice (an echo guard stops the loop).
  - A line containing `(Matrix): ` or `(Telegram): ` is not passed to the other network.
  - Deleting on one network removes the Radica copy, not the copy on the other network.
- Unencrypted Matrix rooms only; the bridge logs an error and skips an encrypted room.
- Polling (`POLL_MS`) and rate limits (`MATRIX_MAX_PER_MIN`, `RADICA_MAX_PER_MIN`): bursts are queued, not dropped.
- One Matrix room per Radica group.

## Testing

Unit tests: see Development below.

**Automated end-to-end test** (TASK-100, no display; checked on Linux): the real `src/main.js` between a throwaway
[continuwuity](https://continuwuity.org) homeserver and a local Freenet testnet. From the repository root:

```bash
nix develop .#e2e -c npm run e2e:matrix               # reuses the harness testnet (.testnet-harness/testnet)
nix develop .#e2e -c npm run e2e:matrix -- --fresh    # wipes it first
RADICA_HARNESS_PORT=7690 RADICA_MATRIX_PORT=7695 nix develop .#e2e -c npm run e2e:matrix   # own ports
```

- The e2e shell has `conduwuit` (nixpkgs `matrix-continuwuity`); another binary: `CONDUWUIT_BIN`. `attester/node_modules`
  must exist (`npm ci --prefix attester`).
- continuwuity runs on `127.0.0.1` only, federation off, registration only with a random per-run token; the test
  registers a tester and a bot account and creates the rooms itself. No real Matrix account or token is used.
- A test persona (Alice, through the persona driver) creates four groups and adds the bridge key to three; the bridge
  gets three of them in `BRIDGE_ROOMS`. Checked: the bridge key and app path it prints, the announcement and the
  Bridged state in the group, Matrix -> Radica (`[Matrix] tester: …`, shown "via Matrix") and Radica -> Matrix
  (`Alice (testnet): …`, or the key prefix while Alice's profile has no verifiable name), the loop guard (the bot's own
  messages, `m.notice` and the bridge's own lines are not relayed back), two-party consent (a group not listed, a group
  listed but not added and a Matrix room not listed: nothing relayed), an encrypted Matrix room refused, and that no
  token or password reaches a log.
- Output: `.testnet-harness/matrix/runs/<run>/` (`bridge.log`, `continuwuity.log`, `persona.log`, `testnet-runner.log`,
  `matrix-rooms.json`, `radica-groups.json`, `result.json`), tokens redacted; the homeserver DB, `bridge.key` and the
  persona's store are wiped. Exit 0 all checks passed, 1 a check failed (the last line names it), 2 refused.
- The same test is the `e2e-matrix` step of `npm run ci:e2e` / `nix run .#ci-e2e` and of the E2E GitHub workflow.
- The rooms use the homeserver's default room version (12 on continuwuity, ids without `:server`); the checks
  `matrix-room-v12` (every created id is a version 12 id) and `bridge-config` (no `pair ignored` warning) prove the
  bridge takes them. The older `!id:server` form is covered by the unit tests only.

**Still manual** (checklist in
[`tasks/026-matrix-bridge.md`](../tasks/026-matrix-bridge.md#manual-integration-checklist-real-homeserver--node)): the
Docker/compose setup, the desktop UI (Add bridge tile, badge rendering), media placeholders, replies, emotes, edits and
redactions, moderation (Report, Hide bridge, profanity masking), spoofing, rate limits and restart, and removal (kick +
key rotation).

## Development

```bash
cd attester && npm ci && cd ../bridge-matrix && npm test
```

The bridge has no dependencies of its own; it reuses `attester/` (and its `node_modules`) and `shared/`.
