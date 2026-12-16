# TASK-120: archive app, a compressed backup of public posts

## Reality check (2026-12-16)
Nothing is built: no `archive/`, no `archive` service, no `updates.ts` entry. The spec holds, with these corrections:
- **Nothing moves to `shared/` (req. 8 dropped).** `attester/src/freenetLog.js` imports `@noble/*` and `freenet-stdlib`,
  which resolve from `attester/node_modules`; `shared/` has none, so moving it would break it. It has no top-level side
  effects: `archive/` imports it from `../../attester/src/`, as `bridge-matrix/` does. The contract list in
  `attester/src/main.js` (not exported, and `main.js` starts the bot on import) is **not** reused: the archive needs a
  narrower list of its own.
- **That list holds private data.** `inbox/<key>` (DM refs, pre-split DM history, notifications, call signals, room
  refs, read marks), `mailbox/<key>` (sealed Mail sync) and `devices/<key>` (device keys) are never read.
  `dm/`, `room/`, `community-chat/` are not in it and stay out.
- **Signatures**: logs by `verifyLogEntry` (`attester/src/core.js`, v1, v2 + PoW, Viso cert); feeds by
  `sanitizeFeedState` (`ui/src/feedVerify.ts`). Both reused, nothing rewritten.
- **Docker**: `Dockerfile.caprover` copies only `ui/src/legacy.ts`, and `ui/src` imports resolve `@noble/*` from
  `/app/node_modules`, which does not exist there. The image needs `ui/src/*.ts` and a link to
  `attester/node_modules` (`@noble/curves` there is viem's 1.9.1, the UI has 2.4.0: check it in the built image).
- **Text only** means no `media-contract` chunks. Inline `data:` media and avatars are inside signed posts and
  profiles, so they are stored with them (stripping them would break the signature).

## Context & Goal
Freenet keeps active state, not archives: a node short of space drops contracts nobody subscribes to. Goal: a standalone
app (`archive/`) that anyone can run beside their own node to keep a compressed copy of public feeds and logs.
It is separate from the attester: different job, no signing key, many independent copies wanted.

## Requirements
1. New app `archive/` (`package.json`, `Dockerfile`, `src/`, README). Holds no identity or attester key.
2. Lists people from the `directory` / `people` logs, reads their feeds and logs and the shared logs.
   Public data only: no DMs, no rooms, no private logs.
3. Merges signed entries into one gzip file (`node:zlib`) per contract under `data/archive/`, written atomically.
   An entry missing from the network is not dropped from the archive; invalid signatures are never stored.
4. Disk ceiling `ARCHIVE_MAX_MB`; stops cleanly when reached.
5. Honours author deletions and curator removals: removed content is deleted from the archive too.
6. Text only in this version: no media chunks. No republishing (next spec).
7. Optional in the attester container: `archive` in `RADICA_SERVICES`, off by default.
8. Shared code (`freenetLog.js`, contract list) moves to `shared/` only as far as both apps need it.
9. Docs: `archive/README.md`, `README.md`, `CONTEXT.md`, `CHANGELOG.md`, `updates.ts`. No Radica UI.

## Plan

### Files
- `archive/package.json` (no dependencies; `start`: `node --experimental-strip-types src/main.js`), `archive/Dockerfile`
  (build from the repo root), `archive/README.md`.
- `archive/src/store.js`: verify, merge, removals, gzip files, ceiling. No network.
- `archive/src/main.js`: connect, discover, fetch, call the store, sleep, reconnect.
- `attester/Dockerfile.caprover`, `attester/start.sh`, `attester/README.md` (`archive` service).
- `ui/src/updates.ts`. No other UI, no change to contracts, wire formats or `shared/`.

### Reuse
- `openLogs` (`attester/src/freenetLog.js`): `connect`, `getEntries`, `getFeed`. Never call `append`: read only.
- `verifyLogEntry(name, APP, entry, key)` (`attester/src/core.js`); `name` without `radica/`.
- `sanitizeFeedState(raw, owner, undefined, { checkCanonical: true })` (`ui/src/feedVerify.ts`) on every fetched feed,
  then `overlayFeed(stored, fetched)` (`ui/src/feedmerge.ts`), which applies the feed contract's merge rules.
- `foldReports`, `foldBlocklist`, `foldReportedMedia`, `foldCommunities`, `isPostDeletedInCommunity`
  (`ui/src/logfold.ts`), `modsOf` defaults and `RADICA_MAINTAINER` (`shared/protocol.js`),
  `postMediaHash` (`ui/src/moderationPolicy.ts`).
- Feed Viso certs are checked against `appPath()` (published app, or `RADICA_WEB_URL` on a testnet): exit at start when
  `RADICA_APP` differs from it, rather than silently dropping records.

### What is archived
- Authors: entry authors of verified `people` and `directory` entries (64-hex), plus authors already on disk.
  `directory` is unreadable on a fresh node: a timeout is not an error.
- Shared logs: `people`, `directory`, `communities`, `handles`, `reports`, `supporters`, `supporter-claims`,
  `supporter-receipts`, `poh`, `ghostkeys`, `delegations`, `post-edits`, `greenhouse`.
- Per author: `feed:<key>` and `reactions`, `blocklist`, `wallets`, `orto`, `freetunes`, `freetree`, `fh`, `delta`,
  `asocial`. An explicit allow-list: a new log is private until added.
- Maintainer and moderator blocklists, always and first in each pass.

### Data
- `DATA_DIR` (default `./data/archive`; `/data/archive` in containers): `feed-<key>.json.gz` (a `FeedState`),
  `log-<name, "/" as "-">.json.gz` (`{ "entries": { "<author>:<id>": entry } }`, records unchanged, so signatures and
  a later republish still work).
- Log merge: union by `<author>:<id>`, the newer `(ts, sig)` wins (as `log-contract`). Absent entries stay.
- Atomic write (tmp + rename), only when the content changed. A file that cannot be read or parsed is left alone and
  logged, never overwritten.
- `ARCHIVE_MAX_MB` (default 1024): total size of the archive files. A write that would grow past it is skipped and
  logged once per pass; a write that shrinks a file (a removal) always happens. The app keeps running.
- Env: `FREENET_WS`, `RADICA_APP`, `DATA_DIR`, `ARCHIVE_MAX_MB`, `ARCHIVE_POLL_MS` (default 1 h), `LOG_WASM`, `FEED_WASM`.
  Four contracts at a time. `shortcut:` current generation only (old entries stay on disk across a `.wasm` rebuild).

### Removals (moderation)
Applied to the merged state before every write, and to every stored file once per pass (so removals reach authors no
longer listed). Rules come from the archive's own merged logs, so they outlive the network copy.
- **Layer 1** (on-device scan): not applicable, nothing is uploaded or displayed.
- **Layer 2** (curators, maintainer + current mods):
  - `report` on a blocklist: drop that post, comment, or log entry (`<author>:<id>`), and posts with the same media hash.
    `on: false` stops it; it comes back only if the network still has it.
  - `block`: drop the author's feed, own logs, comments, likes and shared-log entries, and stop fetching them.
  - Community deletion (`community_delete_post`, by its author or a community mod): drop the post.
  - AI holds, `hide_community`, `dismiss` and ordinary users' reports delete nothing: they hide, they do not remove.
- **Layer 3** (Report / Hide Author): not applicable, no UI. README says how the operator removes a file and that the
  maintainer's blocklist is honoured.
- **Author deletions**: a feed `deleted` tombstone drops the post and is kept; a deleted or edited comment replaces the
  old text (higher `sig`, `overlayFeed`); a removed post's `post-edits` entries (they quote it) are dropped too.

### Container
- `start.sh`: `archive` is a valid `RADICA_SERVICES` name, never on when unset; run with `run_bridge archive
  /app/archive/src/main.js` (restarts alone, `DATA_DIR=/data/archive`). Run it with `--experimental-strip-types`.
- `Dockerfile.caprover`: `COPY ui/src/*.ts ui/src/` (replaces the `legacy.ts` line), `COPY archive/...`,
  `RUN ln -s /app/attester/node_modules /app/node_modules`.
- From a checkout without Docker: `npm ci --prefix attester && npm ci --prefix ui`.

### CONTEXT.md
**Archive** and **Archive removal** (added).

## Tasks
- [x] [core] core-1: `archive/src/store.js` (merge, feed/log verification, removals, gzip atomic files, ceiling) and `archive/package.json`, as in the Plan.
- [x] [core] core-2: `archive/src/main.js` (app-path check, discovery, curator logs first, fetch allow-list 4 at a time, purge pass, poll, reconnect). after: core-1
- [x] [core] core-3: `archive/Dockerfile`, `attester/Dockerfile.caprover`, `attester/start.sh` (`archive` service), `archive/README.md`, `attester/README.md`. after: core-2
  > note: `videoRef` / `parseBlobVideoRef` moved to `ui/src/videoRefs.ts` (re-exported by `video.ts`, `reels.ts`): the old chain pulled `freenet-blob` into the archive. Docker images not built (no daemon): test-3.
  > note (test-2): `start.test.js` fails on the old "valid:" message until updated.
- [x] [ui] ui-1: `ui/src/updates.ts` entry (operator feature: what it keeps, how to run it, why). No guide or markup change.
- [x] [test] test-1: `ui/tests/archive.test.ts`: forged entry and feed record never stored; missing entry kept; author tombstone and comment deletion; curator report/block/community delete (also on already stored files, and `post-edits`); ordinary report and AI hold delete nothing; no `inbox`/`mailbox`/`devices` id is fetched; corrupt file not overwritten; ceiling stops growth but allows removal. after: core-2
- [x] [test] test-2: `attester/src/start.test.js`: `archive` off when unset, runs with `RADICA_SERVICES=archive`, updated "valid:" message, node stub tells it from the bridge. after: core-3
- [ ] [test] test-3: `npm test`, `npm --prefix attester test`, `npm run build`; build both Docker images and import `store.js` in each (checks the `@noble` link). `README.md`, `CHANGELOG.md`, close the spec. after: core-3, ui-1
  > blocked (2026-12-16): Docker daemon not running on this machine, neither image built, so the spec stays open. Everything else done: `archive.test.ts` 16/16, `start.test.js` 23/23, `npm run build` clean, `npm test` 14 failures identical on a HEAD worktree (Windows) plus 5 from the untracked `cardRedraw.test.ts`. The image layout copied by hand (`npm ci --omit=dev`, `/app/node_modules` link, Windows) imports `store.js` and `main.js`. To close: build `archive/Dockerfile` and `attester/Dockerfile.caprover` and import `store.js` in each.

## Status
🟡 IN_PROGRESS. Planned 2026-12-16.
