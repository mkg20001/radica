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

## Reality check (2026-12-13)
Nothing of this task has shipped (`git log`, `ui/src/updates.ts`: no Matrix e2e; `bridge-matrix/` has unit tests only,
`tasks/026-matrix-bridge.md` keeps a manual checklist). Nothing it rests on was removed. Findings, with evidence:

**continuwuity (tried, not just read).** Locked nixpkgs `f13cc226…`: `matrix-continuwuity` **26.11.0**, binary
**`conduwuit`** (`meta.mainProgram`), substituted from cache.nixos.org (259 MB NAR, no build). Available on
x86_64-linux, aarch64-linux, aarch64-darwin (`lib.meta.availableOn` true); x86_64-darwin does not evaluate at all in
this nixpkgs (whole package set throws, already true for the existing shells). Keys checked in the source's
`conduwuit-example.toml`, `docs/configuration.mdx` and `src/core/config/mod.rs`, then run on 127.0.0.1:7680/7681
(7660 was taken on this machine) in a scratch dir and stopped:
- CLI: `conduwuit -c <file.toml>` (also `-O key=value`); every key also as env `CONTINUWUITY_<KEY>` (older prefixes
  `CONDUWUIT_*`, `CONDUIT_*` are read too, so the child env must drop all three from the caller's shell).
- Keys, all under `[global]`: `server_name`, `address = ["127.0.0.1"]` (default would also bind `::1`), `port`,
  `database_path`, `allow_federation = false`, `trusted_servers = []`, `allow_announcements_check = false` (else a
  periodic GET to continuwuity.org), `allow_registration = true`, `registration_token` (or env
  `CONTINUWUITY_REGISTRATION_TOKEN`: verified, keeps the token out of the config file), `new_user_displayname_suffix =
  ""` (default appends a flag emoji to every new display name, which would end up in relay lines), `log_colors = false`
  (default writes ANSI codes into the log file).
- **Startup surprise: first-run mode.** On an empty database continuwuity is in first-run mode: it prints a one-time
  token in a banner, **only that token is valid** (`registration_tokens::validate_token` returns `None` for the
  configured token while first-run is on) and the first account becomes admin and gets the admin-room welcome. Fix:
  the hidden key **`force_disable_first_run_mode = true`** (env `CONTINUWUITY_FORCE_DISABLE_FIRST_RUN_MODE=true`,
  "intended for Complement testing"): no banner, the configured token works for every account, nobody is made admin.
  The server still creates its own admin room and `@conduit` server user at DB creation (log line "Creating admin room
  and server user"); harmless, no test user is in it.
- Run: up in ~1.5 s (`GET /_matrix/client/versions` 200), listening only on `127.0.0.1:<port>`, no outbound connection
  (`ss -tnp`), "startup netburst" finishes at once with federation off. Registration is UIAA: `POST /register
  {username,password}` → 401 `{session, flows:[{stages:["m.login.registration_token"]}]}`, then the same body with
  `auth:{type:"m.login.registration_token", token, session}` → `{user_id, access_token, device_id}`. A wrong token →
  `M_FORBIDDEN "Invalid registration token"`; `m.login.dummy` → `M_INVALID_PARAM`. `createRoom` (preset `private_chat`,
  `invite:[bot]`) and an encrypted room (`initial_state` `m.room.encryption` megolm) work; the bot joins both;
  `GET /rooms/<id>/state/m.room.encryption` (no trailing slash, as `matrix.js` sends it) → 404 plain / 200 encrypted;
  a repeated `PUT …/send/m.room.message/<txnId>` returns the same `event_id` (the bridge's retry dedup holds); filtered
  `/sync` with an inline JSON filter honours `room.rooms` but **ignores `timeline.types`** (state events come back):
  harmless, `roomEvents`/`planInbound` filter by type themselves. SIGTERM stops it in < 1 s. Default room version 12.
  The token never appears in its log (checked). A 76 MB RocksDB per run: state, not artifact.

**Radica group from Node: possible with today's client code, no new protocol helper.** The seed worker pattern
(`ui/testnet/seedWorker.ts`: `cli/node-bridge.ts` first, `safeStorage.setItem("radica_ed25519_seed", …)`,
`getIdentity()`, `freenet.setIdentity`, `freenet.connect()`, own `RADICA_HOME`, `RADICA_NO_MESH=1`, `RADICA_WEB_URL`)
reaches everything needed on the `freenet` singleton: `createPrivateRoom(identity, name, [])`,
`addBridgeToPrivateRoom(identity, roomId, bridgePk)` (seals the room key to the bridge, `private_room` + `room_bridge`
+ `room_invite` to `inbox/<bridge>`), `sendPrivateRoomChatMessage`, `getPrivateRooms`, `getPrivateRoomChatMessages`
(decrypts), `refreshLog`/`hasLoadedLog`/`hasUnsentLog` (the seed's `flush`). None of it touches the DOM. What is
missing is only a **long-lived process** the test can talk to (the seed worker exits after one step and builds its
plan up front): a small persona driver bundled next to `seed.mjs` (Plan). Not executed here (no `node_modules` in
this worktree, and the builder's core-3 smoke covers it).

**Finding (bridge, not in scope, for the maintainer):** for a **local (non-Viso) persona** the bridge sends Radica →
Matrix lines as `<first 8 hex of the key>: text`, never the display name. `nameOf` in `bridge-matrix/src/main.js`
uses `verifyProfileEncPub(pk, profile, app) !== pk` as its signature check, and `verifyProfileEncPub` returns `pk`
without verifying anything when `enc_pub === pubkey`, which is the case for every local identity (`crypto.ts`
`getIdentity`: `encPub: pubkey`), so all four test personas. Viso personas (app key ≠ persona) get their name. The
test asserts today's behaviour (`<alice 8 hex>: r2m …`) with a comment pointing here; a fix (verify the profile
signature directly) is a separate bug spec if the maintainer wants it, and then flips that one assertion.

**Bridge on the testnet.** `FREENET_WS = ws://127.0.0.1:<port>/v1/contract/command` (as `network.ts` builds it);
`RADICA_APP = /v1/contract/web/<radica key>/` from `<testnet>/published.json` via `attachPlan(testnetPaths(…),
published, port, fdevKeyTargets(…).names)` in `ui/scripts/testnet-lib.mjs` (on Linux the names are the plain
`KEY_NAMES`). `LOG_WASM`/`FEED_WASM` stay unset: the defaults are this checkout's `ui/src/wasm/log.wasm` and
`contract.wasm`, the very files the testnet build imports (`network.ts` `?url` imports), so contract keys match; both
sides use `@freenetorg/freenet-stdlib` 0.4.0. Key: `DATA_DIR=<state>/bridge`, the test writes `bridge.key` (64 hex,
mode 600) before starting the bridge; `loadKey` opens it with `wx` (never overwrites) and only warns/chmods if the
mode is looser; the bridge prints `Radica bridge key (…): <hex>` first, which the test compares with
`publicKeyOf(seed)` (exported by `main.js`, importable: its run block is behind the `argv[1]` guard). The bridge needs
`attester/node_modules` (CI installs it: `.github/workflows/e2e.yml` "npm ci", `apps.ci-e2e`) and imports
`donate-app/src/lib.js` (no bare imports). It never logs its token (non-enumerable config property, header only).

**Where it plugs in.** `ci:e2e` steps are `STEPS` in `ui/scripts/ci-e2e-lib.mjs`; harness steps each start and stop
the harness testnet (`.testnet-harness/testnet`, port `RADICA_HARNESS_PORT`/7520) through the testnet runner, the
first with `--fresh`. The testnet runner alone (`node ui/scripts/testnet.mjs --no-app`, `RADICA_TESTNET_DIR`,
`RADICA_TESTNET_PORT`) needs no display, builds, publishes, seeds (skipped when current), prints `node running; Ctrl-C
stops it` and stops the node on SIGTERM. So the bridge test needs **no harness and no Xvfb**: it runs that runner on
the harness testnet after the harness steps. `ci-e2e.mjs` only knows harness run dirs (`H.runs`), the node kill after
the grace and the node log copy for `harness: true` steps; secrets it redacts come from its env (`SECRET_ENV`), so it
cannot know tokens the test makes itself: the test must redact its own output. The workflow's `paths` filter does not
include `bridge-matrix/**`, `shared/**`, `attester/**`, so a bridge-only PR would not run the job today.

**Required, not best-effort:** nothing in it is networked at run time (continuwuity from the Nix store, federation off,
local testnet, no download), unlike the call step's rolling rtc-node. Same flake risk as the other required testnet
steps.

## Plan

### Layout
- **Script** `ui/scripts/matrix-bridge-e2e.mjs` (IO, next to `testnet.mjs`/`ci-e2e.mjs`: it is a runner, not a
  harness `--script`, so not in `ui/testnet/e2e/`). Root `package.json`: `"e2e:matrix": "node
  ui/scripts/matrix-bridge-e2e.mjs"`. Usage: `npm run e2e:matrix [-- --fresh]` inside `nix develop .#e2e`; env
  `RADICA_HARNESS_PORT` (testnet port, `harnessPort()` refuses 7509/7510), `CONDUWUIT_BIN` (default `conduwuit` on
  PATH), `RADICA_MATRIX_PORT` (default: a free loopback port from `listen(0)`, never 7509/7510/the testnet port).
- **Pure helpers** `ui/scripts/matrix-e2e-lib.mjs` (no IO, unit-tested): paths, configs, env builders, the expected
  lines, bridge-log parsing, leak check, driver protocol encode/decode.
- **Persona driver** `ui/testnet/personaDriver.ts`, bundled by `ui/testnet/build.mjs` as a second entry to
  `<testnet>/build/persona.mjs` (same `wasmAsDataUrl` plugin and banner as `seed.mjs`; the runner already runs
  build.mjs on every start, so it is always current). `seedWorker.ts` exports its `connect()` and `flush()` (no
  behaviour change) for the driver.
- **Shared scrub** `ui/scripts/scrub.mjs`: `scrubDir(dir, secrets, log)` moved out of `ci-e2e.mjs` unchanged, used by
  both runners.

### Directories (`matrixE2ePaths(root)`)
`.testnet-harness/matrix/state/` (wiped at start and at the end: `db/`, `continuwuity.toml`, `bridge/` with
`bridge.key`+`bridge.json`, `alice/` driver store) and `.testnet-harness/matrix/runs/<YYYYMMDD-HHMMSS>/` (kept, the
artifact): `continuwuity.log`, `continuwuity.toml` (copy; holds no secret), `bridge.log`, `testnet-runner.log`,
`persona.log` (driver stderr + its `chat.log`), `matrix-rooms.json` (tester's view of R1/R3/R4/R5: sender, type,
body, `org.radica.bridge`), `radica-groups.json` (alice's decrypted view of G1–G4), `result.json` (`{ ok, checks:
[{ id, ok, detail }], ids, ms }`), `e2e-skip.txt` never (required step; a missing tool is a failure with a hint).
Never in the artifact: the DB, `bridge.key`, tokens, passwords.

### Homeserver (`continuwuityConfig({ port, dbDir })`, `continuwuityEnv(baseEnv, token)`)
TOML exactly as verified: `[global]` `server_name = "radica-e2e.localhost"`, `address = ["127.0.0.1"]`, `port`,
`database_path`, `allow_federation = false`, `trusted_servers = []`, `allow_announcements_check = false`,
`allow_registration = true`, `force_disable_first_run_mode = true`, `new_user_displayname_suffix = ""`,
`allow_local_presence = false`, `log_colors = false`. Token: 24 random bytes base64url per run, only in env
`CONTINUWUITY_REGISTRATION_TOKEN`. Child env: `PATH`, `HOME=<state>`, nothing else (drops every `CONTINUWUITY_*`,
`CONDUWUIT_*`, `CONDUIT_*`, `*_TOKEN` of the caller). Spawned non-detached (in the step's process group), stdout+stderr
to `continuwuity.log`, ready when `/_matrix/client/versions` answers 200 (30 s), stopped with SIGTERM, SIGKILL after
10 s.

### Matrix side
Plain `fetch` for `/register` (UIAA, two calls; `registerBody`); everything authenticated through the bridge's own
`createMatrixClient({ homeserver, accessToken }).request(...)` (`bridge-matrix/src/matrix.js`). Users: `tester`, then
`radicabot` (passwords random per run). Negative: registering `intruder` with a wrong token is refused. Rooms, all
created by tester with `preset: "private_chat"`, `invite: [bot]`: **R1** plain (↔ G1), **R3** plain (↔ G3), **R4**
encrypted (`initial_state` `m.room.encryption`, ↔ G4), **R5** plain, not listed (the bot joins it with its own token,
so the bridge's sync sees a joined, unmapped room). The bridge joins R1/R3/R4 itself (README: "The bot joins it
itself").

### Radica side (persona driver, Alice)
`node <testnet>/build/persona.mjs --persona alice` with `RADICA_WEB_URL` (from `attachPlan`), `RADICA_HOME=<state>/alice`,
`RADICA_NO_MESH=1`. JSON lines: request `{ id, op, ...args }` on stdin, reply `{ id, ok, result }` / `{ id, ok:false,
error }` on stdout, logs on stderr. Ops: `whoami` → `{ pubkey, name }`; `createGroup { name }` → `{ roomId }`
(`createPrivateRoom`, then `flush` of `room/<id>` and `inbox/<me>`); `addBridge { roomId, key }` → `{ members, bridges
}` (`addBridgeToPrivateRoom`, flush `room/<id>`, `inbox/<bridge>`); `send { roomId, text }` → `{ id }` (flush);
`messages { roomId }` → `[{ id, sender, text, timestamp, relay }]` after `await refreshLog(room/<id>, true)`
(`getPrivateRoomChatMessages`; `relay` = `bridgedView(msg, room)` from `ui/src/bridge.ts`, i.e. what the UI shows as
"via Matrix"); `room { roomId }` → `{ creator, members, bridges }` (`getPrivateRooms`); `quit` (`shutdown()`, exit 0).
It never calls `saveFeed` (a fresh store must not re-push Alice's feed). Groups: **G1** (bridge added, listed ↔ R1),
**G2** (added, **not listed**), **G3** (**listed ↔ R3, not added**), **G4** (added, listed ↔ R4 encrypted). Names
`Matrix e2e <run id> G1…G4`.

### Bridge
`node bridge-matrix/src/main.js` (cwd checkout), env from `bridgeEnv(baseEnv, …)`: `MATRIX_HOMESERVER=http://127.0.0.1:<mport>`,
`MATRIX_ACCESS_TOKEN=<bot token>`, `BRIDGE_ROOMS=<G1>=<R1>,<G3>=<R3>,<G4>=<R4>`, `FREENET_WS`, `RADICA_APP`,
`DATA_DIR=<state>/bridge`, `POLL_MS=2000`; caller's `*_TOKEN` dropped; `LOG_WASM`/`FEED_WASM` unset. Output to
`bridge.log` **raw first** (for the leak check), SIGTERM at the end.

### Sequence and checks (each a `result.json` entry; the first failure fails the run, teardown always runs)
1. Preflight: `conduwuit --version` (else "run inside `nix develop .#e2e`"), `attester/node_modules` exists, no active
   harness run (`activeRun(root)` from `harness.mjs`: same testnet dir and port), ports.
2. Testnet: `node ui/scripts/testnet.mjs --no-app [--fresh]` with `RADICA_TESTNET_DIR=.testnet-harness/testnet`,
   `RADICA_TESTNET_PORT=<port>`, output to `testnet-runner.log`; ready on the `node running` line (10 min, the runner
   may build and seed); `radicaUrl`/`appPath` via `attachPlan`.
3. Homeserver up; `register-token` (tester, bot ok; wrong token refused); rooms R1, R3, R4, R5; bot joins R5.
4. Driver: G1–G4; `addBridge` on G1, G2, G4 with the pre-computed bridge key; `room G1` lists the key in `bridges`.
5. Bridge started. `bridge-key`: log key line = `publicKeyOf(seed)`, no "created a new bridge key"; `bridge-app`: app
   path line = `appPath`; bot account line = `@radicabot:radica-e2e.localhost`.
6. `announcement` (≤ 120 s): G1 holds a message from the bridge key whose text is `ANNOUNCEMENT`
   (`bridge-matrix/src/relay.js`), and `room G1` has the key in `members` and `bridges` (the UI's 🌉 Bridged badge
   source, `roomBridges`). Bridge log: `<G1>: bridging`, `joined Matrix room <R1> for <G1>`.
   `consent-unadded`: `<G3>: the bridge is not a member (never added, or removed)`. `encrypted-refused`: `<G4>:
   stopped, Matrix room <R4> is end-to-end encrypted (not supported in v1)`.
7. Negatives sent **first**: Alice in G2 `neg-g2 <nonce>`; tester in R3 `neg-r3`, R4 `neg-r4`, R5 `neg-r5`; tester
   `m.notice` in R1 `neg-notice`; the **bot account itself** sends plain `m.text` in R1 `neg-bot` (no
   `org.radica.bridge`: exercises the own-mxid guard).
8. Positives: tester `m.text` in R1 `m2r <nonce>`; Alice in G1 `r2m <nonce>`.
9. `matrix-to-radica` (≤ 120 s): G1 has `[Matrix] tester: m2r <nonce>` (`relayText`) from the bridge key, `relay` =
   `{ net: "matrix", name: "tester" }`. `radica-to-matrix` (≤ 120 s): R1 has an `m.room.message` from the bot with body
   `expectedOutbound(alicePk, "r2m <nonce>")` = `<alice 8 hex>: r2m <nonce>` (see the Reality check finding) and
   `org.radica.bridge.msg_id` = Alice's message id.
10. Quiet window (max(3 × POLL_MS + 6 s, 12 s): the negatives went out before the positives, so the bridge has passed
    them) then `loop-guard`: exactly one `m2r` relay line in G1; no relay of `neg-bot`/`neg-notice` anywhere; exactly
    one bot message for `r2m` in R1; no bot message in R1 containing the announcement or a `[Matrix]` line (the bridge's
    own Radica lines are not sent back); `consent-unlisted`: `neg-g2` in no Matrix room, no bridge-key message in G2,
    `neg-r5` in no group; `consent-unadded`: nothing from the bridge key in G3, `neg-r3` absent; `encrypted-refused`:
    nothing from the bridge key in G4, `neg-r4` absent.
11. `no-token-in-logs`: the raw `bridge.log`, `continuwuity.log`, `persona.log`, `testnet-runner.log` contain none of:
    registration token, both access tokens, both passwords (`findLeaks`); a hit fails the run (it is a real bridge
    property). Then `scrubDir(run, secrets)` anyway, and the script prints only redacted text (lines through `redact`
    from `ci-e2e-lib.mjs`).
12. Teardown on every way out (finally + SIGINT/SIGTERM/SIGHUP handlers): driver `quit` (SIGKILL after 10 s), bridge,
    continuwuity, testnet runner (SIGTERM: it stops the node; if `node.pid` is still alive after 20 s, SIGKILL it,
    only when its cmdline names the harness state dir), wipe `state/`. Exit 0 all checks passed, 1 a check failed,
    2 refused (preflight).

### `ci:e2e` wiring
- `STEPS` (after `e2e-call`, before `no-testnet-after`): `{ id: "e2e-matrix", title: "E2E: Matrix bridge with
  continuwuity (no display)", cmd: ["node", "ui/scripts/matrix-bridge-e2e.mjs"], script:
  "ui/scripts/matrix-bridge-e2e.mjs", timeoutMin: 15, kind: "required", needs: ["build", "tools"], testnet: true, runs:
  ".testnet-harness/matrix/runs" }`. New fields: `testnet: true` = uses the harness testnet (node kill after the grace,
  node log copy to `ci/<id>/node/`); `runs` = where its run dirs appear (recorded in the summary, skip file read,
  scrubbed). `harness: true` implies both with `H.runs`. No platform preset (no Xvfb). `CI_USAGE` lists the step.
- `ci-e2e.mjs`: `listRuns(dir)`, the run dir/skip/scrub block for `step.harness || step.runs`, `killHarnessNode` and
  `copyNodeLogs` for `step.harness || step.testnet`; `scrubDir` from `scrub.mjs`.
- `flake.nix` `devShells.e2e`: `++ lib.optionals (lib.meta.availableOn stdenv.hostPlatform pkgs.matrix-continuwuity)
  [ pkgs.matrix-continuwuity ]`, with a TASK-100 comment. Default shell unchanged.
- `.github/workflows/e2e.yml`: `paths` += `bridge-matrix/**`, `shared/**`, `attester/src/**`,
  `attester/package*.json`, `donate-app/src/**`; artifact `path` += `.testnet-harness/matrix/runs/`; header comment
  names the step. Outer timeouts unchanged (step ~2–4 min expected).

### Not covered (manual checklist in TASK-026 stays for these)
Media placeholders, edits/redactions, rate limits and restart, removal (kick + key rotation), the desktop 🌉 badge
rendering (optional per Requirement 4; the badge's data, `room.bridges`, is checked), profanity masking.

### Contracts, wire format, legacy
No change: no contract, no signed message, no stored shape. The driver writes the same entries the app writes.

### Moderation (3 layers)
Not applicable: test tooling only, no new surface that creates or displays user content. The relay line is checked to
come from the bridge key (`bridgedView` needs the sender in `room.bridges`), the key that Report / Hide act on today.

### `[ui]`
None: no markup, CSS, page wiring, `updates.ts` or `#guide-modal` change (developer/CI tooling, as TASK-097).

### CONTEXT.md
New terms under "CI end-to-end tests": **Matrix bridge e2e**, **Throwaway homeserver**, **Persona driver** (added by
the architect with this plan).

## Tasks
`[ui]`: none (see Plan).
- [x] [core] core-1: `flake.nix` `devShells.e2e` adds `pkgs.matrix-continuwuity` guarded by `lib.meta.availableOn`
  (Plan). Check: `nix develop .#e2e -c conduwuit --version` prints 26.11.0 on x86_64-linux; `nix eval
  .#devShells.{x86_64-linux,aarch64-linux,aarch64-darwin}.e2e.drvPath` evaluates; default shell drvPath unchanged.
  > core: e2e shell gets `matrix-continuwuity` behind `lib.meta.availableOn`; `conduwuit --version` = continuwuity 26.11.0, e2e drvPath evaluates on x86_64-linux/aarch64-linux/aarch64-darwin, default shell drvPath unchanged (`0q15fvfd…`).
- [x] [core] core-2: `ui/scripts/matrix-e2e-lib.mjs` (pure, no IO): `matrixE2ePaths(root)`, `matrixPort(raw, avoid)`
  (refuses 7509, 7510 and `avoid`), `continuwuityConfig({ port, dbDir })` (exact keys of the Plan, no token),
  `continuwuityEnv(baseEnv, { token, home })`, `registerBody(user, password, token?, session?)`,
  `bridgeEnv(baseEnv, { homeserver, botToken, rooms, freenetWs, appPath, dataDir, pollMs })` (`BRIDGE_ROOMS` string
  from a `{ privroom: !room }` map, `*_TOKEN` of the base dropped), `expectedInbound(name, text)` (= `relayText`),
  `expectedOutbound(pubkey, text)` (= `radicaToMatrix` body with name ""), `bridgeLog(text)` → `{ key, app, bot,
  createdKey, rooms: { [privroom]: [status lines] }, joined: { [privroom]: mxRoom } }`, `findLeaks(texts, secrets)`,
  `encodeDriverRequest(id, op, args)` / `parseDriverReply(line)`, `MATRIX_E2E_USAGE`. Reuse `redact`/`REDACTED` from
  `ci-e2e-lib.mjs`, `relayText`/`radicaToMatrix` from `shared/bridge.js`; no copies.
  > core: `ui/scripts/matrix-e2e-lib.mjs` with the listed exports plus `MATRIX_SERVER_NAME`, `MATRIX_USERS`, `E2E_POLL_MS`, `parseMatrixE2eArgs`, `bridgeRoomsValue`, `BRIDGE_ENV_KEYS`, `freenetWsUrl`, `appPathOf`, `quietWindowMs`, `secretValues`, `DRIVER_OPS`, `parseDriverRequest`/`encodeDriverReply` (driver side); `matrixPort` returns null for unset (caller picks a free port); `findLeaks({file: text}, {name: secret})` → `[{file, secret}]` by name only; `bridgeEnv` output passes `loadConfig` with no warning.
- [x] [core] core-3: persona driver. `ui/testnet/seedWorker.ts` exports `connect` and `flush` (no behaviour change);
  new `ui/testnet/personaDriver.ts` (ops, protocol and rules of the Plan, `--persona <id>`, refuses without
  `RADICA_HOME`/`RADICA_WEB_URL`); `ui/testnet/build.mjs` bundles it to `<dir>/build/persona.mjs` (same plugin and
  banner). Smoke (note results here): on a harness testnet on a free port (`RADICA_HARNESS_PORT=75xx`, never
  7509/7510/`.testnet/`), `createGroup`, `addBridge` with a random key, `send`, `messages`, `room` from a throwaway
  script; then `npm run testnet` seed still passes (`SEED_VERSION` unchanged).
  > core: driver `ui/testnet/personaDriver.ts` → `<testnet>/build/persona.mjs` (protocol from `matrix-e2e-lib.mjs`; `messages` items also carry `join` for room_join pseudo-messages); smoke on a fresh harness testnet on 7690: whoami, unknown op refused, createGroup, addBridge (random key: member + bridge), send, messages, room, quit, all in 1.3 s, exit 0; refuses without RADICA_HOME/RADICA_WEB_URL or with an unknown persona (exit 2); the same fresh run seeded fine ("Testnet seeded", `SEED_VERSION` 1 unchanged).
- [x] [core] core-4 (after: core-1, core-2, core-3): `ui/scripts/matrix-bridge-e2e.mjs` per Plan (preflight, testnet
  runner, continuwuity, Matrix setup via `createMatrixClient`, driver, bridge, checks 1–12, artifacts, leak check +
  scrub, teardown on every way out, exit codes) and root `package.json` `e2e:matrix`. Move `scrubDir` to
  `ui/scripts/scrub.mjs` (ci-e2e.mjs imports it, behaviour unchanged). Run it green inside `nix develop .#e2e` with
  your own `RADICA_HARNESS_PORT`; note duration and `result.json` here; afterwards no `conduwuit`, bridge, driver or
  `freenet` process left (`pgrep`).
  > core: `ui/scripts/matrix-bridge-e2e.mjs`, `ui/scripts/scrub.mjs` (ci-e2e.mjs imports it), root `e2e:matrix`. Green locally (`RADICA_HARNESS_PORT=7690 RADICA_MATRIX_PORT=7695`, testnet already seeded) in 32.1 s: `result.json` ok, 15 checks (`register-token`, `bridge-added`, `bridge-key`, `bridge-app`, `bridge-bot`, `announcement`, `consent-unadded-log`, `encrypted-refused-log`, `matrix-to-radica`, `radica-to-matrix`, `loop-guard`, `consent-unlisted`, `consent-unadded`, `encrypted-refused`, `no-token-in-logs`; the step-6 log checks carry a `-log` suffix so ids stay unique), 6 secrets, logs clean; afterwards no `conduwuit`/bridge/driver/`freenet` process, `state/` gone. SIGTERM after the bridge started: exit 143, same clean state. Deviations: a wrong registration token is refused with **401** `M_FORBIDDEN` (UIAA stage failure), not 403; the check accepts any non-200 with `M_FORBIDDEN` and no token.
  > core: **finding (bridge bug, not fixed here, for the maintainer):** continuwuity's default room version 12 makes room ids without a server part (`!s4Br…`, no `:server`, MSC4291), and `bridge-matrix/src/config.js` `MATRIX_ROOM` (`/^[!#][^:\s,=]+:[^\s,=]+$/`) rejects them: every `BRIDGE_ROOMS` pair is "pair ignored", nothing is bridged (first run, `announcement` failed). Any v12 room on any homeserver hits this. The test creates its rooms with `room_version: "11"` (`MATRIX_ROOM_VERSION` in the lib, comment at the call); a fix (accept `!opaque` without `:server`, aliases still need one) is a separate bug spec, then drop the pin.
  > core: **correction to the reality-check name finding:** the key-prefix body (`def01c57: r2m …`) only holds for a seed-only Alice. After the harness steps (`e2e-signin` signs Alice in through the desktop app, which publishes her profile with her own `enc_pub`), the bridge verifies the profile and sends `Alice (testnet): r2m …`; the first full `ci:e2e` run failed `radica-to-matrix` on exactly that. `radica-to-matrix` and `loop-guard` now accept exactly the two bodies `outboundBodies(pubkey, name, text)` (lib; `expectedOutbound(pubkey, text, name = "")`) and the detail says which one came. Both checked: `--fresh` (seed only) → key prefix, 55.6 s; after the harness steps → verified name, 70.4 s. The last output line now names the first failed check (`failed: <id>: <detail> (…)`), which `failureLine` puts in the summary. Log streams are flushed before the leak check.
- [x] [core] core-5 (after: core-4): `ci:e2e` wiring per Plan (`ci-e2e-lib.mjs` step + `testnet`/`runs` fields +
  `CI_USAGE`; `ci-e2e.mjs` generalized run dir, node kill and node log copy) and `.github/workflows/e2e.yml` (`paths`,
  artifact path, comment). Check: `nix run .#ci-e2e -- --only tools,build,e2e-matrix` exit 0, summary row shows the
  matrix run dir, node logs in `ci/e2e-matrix/node/`. Do not push.
  > core: `e2e-matrix` step (required, needs build+tools, `testnet: true`, `runs: ".testnet-harness/matrix/runs"`, 15 min) between `e2e-call` and `no-testnet-after`; `CI_USAGE` text and output line name it; `ci-e2e.mjs` `listRuns(dir)` + `runsDirOf(step)` (harness → `H.runs`, else `step.runs`), run dir/skip file/scrub for either, `killHarnessNode`/`copyNodeLogs` for `harness || testnet`; workflow `paths` (+ `bridge-matrix/**`, `shared/**`, `attester/src/**`, `attester/package*.json`, `donate-app/src/**`, now a block list), artifact `.testnet-harness/matrix/runs/`, header comment; flake `apps.ci-e2e` comment. `RADICA_HARNESS_PORT=7690 RADICA_MATRIX_PORT=7695 nix run .#ci-e2e -- --only tools,build,e2e-matrix`: exit 0, summary row `e2e-matrix | passed | 32.2 s | .testnet-harness/matrix/runs/20261213-163059`, node logs in `ci/e2e-matrix/node/` (freenet.out, logs/). Not pushed.
  > core: full `RADICA_HARNESS_PORT=7690 RADICA_MATRIX_PORT=7695 nix run .#ci-e2e` (second run, after the outbound-body fix): 11 passed, 1 failed: `unit`, only the stale STEPS-order assertion of `ui/tests/ciE2e.test.ts` (see the test-2 note; 1223/1224). `e2e-matrix` passed in 35.7 s after the four harness steps (body `Alice (testnet): r2m …`, verified name), call passed (58.1 s), desktop-test 26.3 s (warm cache). No `conduwuit`, bridge, driver, `freenet` or Xvfb left; `.testnet-harness/matrix/state/` gone. Cosmetic: continuwuity still writes ANSI codes in tracing span fields despite `log_colors = false` (4 lines per run, artifact only).
- [x] [test] test-1 (after: core-2, core-3): `ui/tests/matrixE2e.test.ts`: every `matrix-e2e-lib.mjs` export
  (config keys exact, no `::1`, no token in the TOML; env drops `CONTINUWUITY_*`/`CONDUWUIT_*`/`CONDUIT_*`/`*_TOKEN`;
  `matrixPort` refusals; `bridgeEnv` output accepted by `bridge-matrix/src/config.js` `loadConfig` with no
  `pair ignored` warning and the token non-enumerable; `expectedInbound`/`expectedOutbound` against `shared/bridge.js`;
  `bridgeLog` on real lines copied from `main.js`'s log calls; `findLeaks`; driver request/reply round trip and
  malformed replies). Persona driver: a test that `build.mjs` lists `personaDriver.ts` as an entry and that the driver
  rejects unknown ops (pure part only). `npm test`, `npm run build`.
  > test: `ui/tests/matrixE2e.test.ts`, 34 tests, all pass: every lib export; TOML keys exact (no `::1`, no token); env drops `CONTINUWUITY_*`/`CONDUWUIT_*`/`CONDUIT_*`/`*_TOKEN`; `bridgeEnv` output through `loadConfig` (no warning, token non-enumerable, wasm defaults = this checkout's); `BRIDGE_ENV_KEYS` covers every `env.X` config.js reads; the v12 room-id finding pinned (loadConfig still ignores `!opaque`: flips when the bridge is fixed); `bridgeLog` on lines printed by main.js's own `log` with the call templates copied; `findLeaks` names only; driver round trip, malformed requests/replies; build entry; the driver source run under strip-types refuses (exit 2, nothing on stdout) without `--persona`, with an unknown persona, without `RADICA_HOME`/`RADICA_WEB_URL`. `npm test` 1266/1266, `npm run build` ok, bridge-matrix unit 55/55.
- [x] [test] test-2 (after: core-5): `ui/tests/ciE2e.test.ts`: `STEPS` order (e2e-matrix after e2e-call, before
  no-testnet-after), kind required, needs, `testnet`/`runs` fields, script exists, no platform preset on darwin; root
  `e2e:matrix` script; `scrub.mjs` keeps the redaction behaviour (moved test or new). `npm test`, `npm run build`.
  > note (builder): `ui/tests/ciE2e.test.ts` "STEPS: the planned order…" still lists the 11 old ids, so `npm test` is 1223/1224 until `e2e-matrix` is added there (after `e2e-call`); the other STEPS tests pass (`e2e-matrix` is not `harness`, its timeout is 15). `scrubDir` now lives in `ui/scripts/scrub.mjs` as `scrubDir(dir, secrets, log = () => {}, root = CHECKOUT_ROOT)`: no-op without secrets or dir, names files relative to `root`.
  > test: `ciE2e.test.ts` +8 tests (36 total): order list updated (`e2e-matrix` between `e2e-call` and `no-testnet-after`), the step's fields (required, needs build+tools, `testnet`, `runs` = `matrixE2ePaths().runs`, not harness, script exists, 15 min), no preset on linux/darwin/win32 local or CI, `blockedBy` (runs when harness/desktop steps failed, alone with `--only`), root `e2e:matrix`, ci-e2e.mjs wiring (imports `scrubDir`, `runsDirOf`, node kill/log copy for `testnet`), workflow paths/artifact; `scrubDir` (new tests: nested + binary files, longest first, clean files not rewritten, logs name files only, no-ops).
- [x] [test] test-3 (after: core-4, core-5, test-1, test-2): local, inside `nix develop .#e2e`, own
  `RADICA_HARNESS_PORT`, never 7509/7510/`.testnet/`: `npm run e2e:matrix` green twice in a row (second without
  `--fresh`); a deliberate failure (expected text changed locally, restored, `cmp` identical) → exit 1 naming the
  check, artifacts present, nothing left running; SIGTERM mid-run (after the bridge started) → exit 143, no
  `conduwuit`/bridge/driver/`freenet` left, `state/` gone; no token, password or registration token in
  `.testnet-harness/matrix/runs/` or `.testnet-harness/ci/` (grep the values you printed to a private file);
  full `nix run .#ci-e2e` 12/12 (call may be best-effort), timings noted here.
  > test: all inside `nix develop .#e2e`, `RADICA_HARNESS_PORT=7690 RADICA_MATRIX_PORT=7695`, `DISPLAY`/`WAYLAND_DISPLAY` unset. (1) `npm run e2e:matrix -- --fresh`: exit 0, 15/15 checks, 56.2 s (59.8 s wall with the shell), body `def01c57: r2m …` (seed-only Alice). (2) again without `--fresh`: exit 0, 15/15, 40.1 s. Run (2) went through a scratchpad wrapper that recorded the /register passwords, registration token and both access tokens to a private mode-600 file (the runner unchanged): `grep -rF` of those 7 values over `.testnet-harness/matrix/runs/` and `.testnet-harness/ci/` → no hit; run dirs hold only the 8 planned files (no DB, `bridge.key`, store). (3) deliberate failure: line 536 of the runner changed to expect `… DELIBERATE`, restored from a copy, `cmp` identical, `git status` clean: exit 1, last line `failed: matrix-to-radica: no "[Matrix] tester: m2r 9435e7c3 DELIBERATE" from the bridge key in G1 after 120 s`, `result.json` ok=false with only that check failed, all 8 artifacts present, `state/` gone, nothing left running. (4) SIGTERM to the runner after `bridge-bot` passed (positives already sent): `SIGTERM: tearing down`, `interrupted (SIGTERM)`, exit 143; no `conduwuit`, bridge, driver or testnet `freenet` process, ports 7690/7695 free, `state/` gone. (5) full `nix run .#ci-e2e`: exit 0, **12/12 passed**, 264.6 s wall: tools 16 ms, unit 12.5 s, build 13.1 s, no-testnet 80 ms, desktop-test 25.1 s, desktop-build 5.4 s, e2e-signin 39.8 s, e2e-two-users 37.4 s, e2e-close-b 18.7 s, e2e-call 1 min 10 s (passed), **e2e-matrix 40.0 s** (body `Alice (testnet): r2m …`, verified name, after the harness sign-in), no-testnet-after 121 ms; node logs in `ci/e2e-matrix/node/`; afterwards no conduwuit/bridge/driver/Xvfb/testnet node left. Observation (bridge, cosmetic, not a failure): after `<G4>: stopped, … end-to-end encrypted …` the bridge still logs `<G4>: bridging` (refreshRooms' status line ignores `stopped`); nothing is relayed for G4 (checked).
- [x] [test] test-4 (after: test-3): docs. `bridge-matrix/README.md` "Testing" (automated e2e: what it checks, `npm run
  e2e:matrix` in `nix develop .#e2e`, what stays manual); `tasks/026-matrix-bridge.md` checklist header notes which
  items TASK-100 automates; README "9. CI end-to-end tests" (step list, artifacts incl. `.testnet-harness/matrix/runs/`);
  `CHANGELOG.md` entry; check `CONTEXT.md` terms match what was built.
  > test: `bridge-matrix/README.md` Testing (commands, what it checks, outputs, exit codes, the v11 room pin, what stays manual); `tasks/026-matrix-bridge.md` checklist header notes items 1, 2 (part), 4, 5 (text), 6 (text/notice), 10 as automated; README section 9 (workflow paths, continuwuity in the shell, `e2e:matrix` command, step list with `e2e-matrix`, a Matrix bridge e2e bullet, artifacts incl. `.testnet-harness/matrix/runs/`); `CHANGELOG.md` NEW entry under 5.8.0; `CONTEXT.md` terms match the code (one wording fix: the leak check covers all four raw logs). No `updates.ts` / `#guide-modal` entry (developer tooling, as TASK-097); moderation not applicable (no user-content surface).
- [x] [test] test-5 (after: test-4): GitHub verification as TASK-097 test-3, on the fork `mkg20001/radica` only
  (throwaway branch + draft PR, `gh run watch --exit-status`): job green with `e2e-matrix` passed, artifact holds
  `.testnet-harness/matrix/runs/<run>/` without secrets, e2e shell fetch time with continuwuity noted; close the PR,
  delete the branch; close the spec and its `ISSUES.md` row.
  > test: fork `mkg20001/radica` only. Base `e2e-matrix-base` = `origin/master` 2922b796 (merges cleanly with this branch), head `e2e-matrix-check` = `feat/matrix-e2e` 469083d1 (`feat/matrix-e2e` itself not pushed), draft PR https://github.com/mkg20001/radica/pull/4. **E2E** https://github.com/mkg20001/radica/actions/runs/49138230537 watched with `gh run watch --exit-status`: **success, 12/12 passed**, job 6 min 35 s: Install Nix 7 s, **Fetch the e2e shell 26 s** (continuwuity 26.11.0 substituted from cache.nixos.org inside it; TASK-097's shell took 31-36 s, so no measurable cost), Cargo cache 8 s, npm ci 8 s, ci:e2e 5 min 15 s (tools 19 ms, unit 24.1 s, build 12.9 s, no-testnet 93 ms, desktop-test 1 min 40 s (cold cargo, new PR), desktop-build 3.6 s, e2e-signin 39.6 s, e2e-two-users 35.1 s, e2e-close-b 20.2 s, e2e-call 41.3 s (passed), **e2e-matrix 33.0 s** (15/15 checks, body `Alice (testnet): r2m …`, verified name), no-testnet-after 127 ms), upload 4 s. Artifact `e2e-49138230537-1` (42.8 MB) holds `matrix/runs/20261213-171139/` with the 8 planned files (no DB, `bridge.key`, store) and `ci/e2e-matrix/node/`; no GitHub token pattern, `access_token`, `Bearer` or registration token in it. PR #4 closed, `e2e-matrix-check`/`e2e-matrix-base` deleted from the fork; no open PR left there; nothing opened on scobru/radica. The fork's `CI` workflow (nodejs.yml) on the same PR was still running when it closed and was left alone (not part of this check).

## Status
🟢 DONE (2026-12-13)
