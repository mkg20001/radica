# Radica archive

Freenet keeps current state, not archives: a node short of space drops contracts nobody subscribes to. This app keeps a
compressed copy of public Radica feeds and logs next to your own node. Anyone can run one; more copies are better.
It only reads, holds no key, and does not republish (not yet).

## Run

With Docker, from the repository root, next to a node reachable at `FREENET_WS`:

```bash
docker build -f archive/Dockerfile -t radica-archive .
docker run -d --restart unless-stopped --network host -v radica-archive:/data radica-archive
```

From a checkout (Node 22.6 or later):

```bash
npm ci --prefix attester && npm ci --prefix ui
npm start --prefix archive   # data in archive/data/archive
```

In the CapRover attester container: add `archive` to `RADICA_SERVICES`, for example `attester,archive`
(see [`attester/README.md`](../attester/README.md#caprover)). Off by default.

## Settings (environment)

| Variable | Default | |
|---|---|---|
| `FREENET_WS` | `ws://127.0.0.1:7509/v1/contract/command` | your node |
| `RADICA_APP` | the published app's path | on a testnet set `RADICA_WEB_URL` to the app's URL, and this to its path: they must match |
| `DATA_DIR` | `./data/archive` (`/data/archive` in containers) | |
| `ARCHIVE_MAX_MB` | `1024` | when reached nothing more is added; removals still apply |
| `ARCHIVE_POLL_MS` | `3600000` (1 h) | pause between passes |
| `LOG_WASM`, `FEED_WASM` | `ui/src/wasm/` | the contract builds to read (current generation only) |

## What is kept

- One gzip JSON file per contract: `feed-<key>.json.gz` (a feed state) and `log-<name>.json.gz`
  (`{"entries": {"<author>:<id>": entry}}`). Records are stored as signed, and verified before they are stored.
- People are those in the `people` and `directory` logs, plus those already on disk.
- Shared logs: `people`, `directory`, `communities`, `handles`, `reports`, `supporters`, `supporter-claims`,
  `supporter-receipts`, `poh`, `ghostkeys`, `delegations`, `post-edits`, `greenhouse`.
- Per person: the feed and `reactions`, `blocklist`, `wallets`, `orto`, `freetunes`, `freetree`, `fh`, `delta`,
  `asocial`.
- Never read: DMs, rooms, `inbox/`, `mailbox/`, `devices/`.
- Text only: no media files. Small images and avatars written inside a signed post or profile are kept with it.
- What the network drops stays in the archive. A file that cannot be read is left alone and logged.

## Moderation and removals

Removed from the archive too:

- what an author deleted (posts, comments);
- posts removed from a community;
- what Radica's maintainer or a current moderator reported (also the same media posted again) or blocked. Blocking a
  person removes their feed, logs, comments and likes. A withdrawn report only brings back what the network still has.

AI holds, hidden communities and other readers' reports only hide in the app, so they remove nothing here.

As the operator you are responsible for what your disk holds. To remove a file yourself, stop the app and delete it from
`DATA_DIR`. It is fetched again on the next pass while the network has it: only the lists above keep content out.
