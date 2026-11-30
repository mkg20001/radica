# Radica <-> Matrix bridge

A relay bot you run yourself. It copies text between one native Radica group (`privroom_…`) and one Matrix room, both
ways. Matrix then reaches further: with a [mautrix](https://docs.mau.fi/bridges/) bridge on your homeserver, the same
messages reach Telegram, WhatsApp, Signal, Discord and more.

There is no central Radica bridge: whoever wants a bridge runs it, with their own Matrix account and their own Radica
bridge key.

## Privacy warning

**A bridged group is no longer end-to-end encrypted beyond the bridge.** The bridge is a member of the group: it holds
the group key, reads every message in clear and posts it to the Matrix room, where the homeserver and every network
bridged to that room (Telegram, WhatsApp…) see it too. Radica shows a "Bridged to Matrix" badge and posts an
announcement in the group when the bridge joins, so members know. Only bridge groups whose members accept this.

## Setup

1. **Matrix bot account.** Register a dedicated account for the bot on your homeserver (not your own account) and get
   its access token (Element: Settings -> Help & About -> Access Token, then log out of Element *without* signing out
   that session, or use a `/login` call). The token is a password: keep it out of git and logs.
   Messages sent from the bot's own account are never relayed (loop guard), so with your personal account your own
   messages would silently not reach Radica; the log warns about this:
   `[bridge] warning: messages sent from <mxid> itself are never relayed (loop guard): use a dedicated Matrix account for the bot`.
2. **Matrix room.** Create an **unencrypted** room (v1 refuses encrypted rooms) and invite the bot, or note an
   existing room's id (`!id:server`) or alias (`#alias:server`). The bot joins it itself.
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
   must add the bridge from a Radica opened at that same path (`RADICA_APP`), or the invite lands in a contract the
   bridge never reads.
5. **Add the bridge in Radica.** The group owner or a moderator opens the group -> **Info** -> **Add Matrix bridge**
   and pastes the bridge key. The bridge reads its inbox at startup (`[bridge] bridge inbox: N invite(s), rescanning
   every 60 s`, or `[bridge] bridge inbox not reachable yet, rescanning every 60 s`) and again every 60 s, so **no
   restart is needed**: within a minute or two the log shows `[bridge] invited to privroom_… by …` (each invite once).
   The group's id is also in Radica: **Info -> Group ID** (creator and moderators) with a **Copy** button.
6. **Map the room.** Add the pair to `.env`, then restart:
   ```
   BRIDGE_ROOMS=privroom_xxxx=!roomid:matrix.example.org
   ```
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

### Bridge only (no attester)

Don't need the attester (no Gardener, receipts or AI moderation)? Run just the node and the bridge:

1. Create the CapRover app as in [`attester/README.md`](../attester/README.md#caprover) (persistent `/data` and
   `/root/.local/share/freenet`).
2. Environmental Variables: `RADICA_SERVICES=bridge`, plus `MATRIX_HOMESERVER`, `MATRIX_ACCESS_TOKEN` (and later
   `BRIDGE_ROOMS`). Redeploy. The log shows `services: freenet bridge`; then follow steps 3-4 above.

`RADICA_SERVICES` is a comma list of `attester`, `bridge` (case-insensitive, spaces ignored). Unset or empty = the
behaviour above (attester on, bridge on if both `MATRIX_*` are set). A list is exact: `attester` keeps the bridge off
even with `MATRIX_*` set. An unknown name, or `bridge` without both `MATRIX_*`, prints an error and the container
exits. The Freenet node always runs; if it stops, the container stops and CapRover restarts it.

Plain Docker instead of CapRover: [`docker-compose.yml`](docker-compose.yml) (Setup above) already runs node + bridge,
no attester, and ignores `RADICA_SERVICES`.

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
- Unencrypted Matrix rooms only; the bridge logs an error and skips an encrypted room.
- Polling (`POLL_MS`) and rate limits (`MATRIX_MAX_PER_MIN`, `RADICA_MAX_PER_MIN`): bursts are queued, not dropped.
- One Matrix room per Radica group.

## Testing

Unit tests: see Development below. The manual end-to-end checklist (local homeserver + Freenet node: consent, both
directions, no echo, moderation, rate limits, encrypted room refused, removal) is in
[`tasks/026-matrix-bridge.md`](../tasks/026-matrix-bridge.md#manual-integration-checklist-real-homeserver--node).

## Development

```bash
cd attester && npm ci && cd ../bridge-matrix && npm test
```

The bridge has no dependencies of its own; it reuses `attester/` (and its `node_modules`) and `shared/`.
