# TASK-028: Run the Matrix bridge in the CapRover container (opt-in)

## Reality check (2026-11-30)
- Confirmed: `attester/Dockerfile.caprover` copies `donate-app/src/{lib,config}.js`, `shared/`, `ui/src/wasm/{log,contract}.wasm`, `ui/src/legacy.ts`, `attester/` (+ `npm ci`), but no `bridge-matrix/`. `start.sh` runs `freenet` (exit-42 update loop) + `node src/main.js` (cwd `/app/attester`), then `wait -n; exit 1`.
- Imports resolve: `bridge-matrix/src/main.js` only imports `../../shared/*` and `../../attester/src/{freenetLog,core,roomCrypto}.js`; their bare imports (`@noble/*`, `viem`, `@freenetorg/*`) resolve from `/app/attester/node_modules`, and `core.js` needs `donate-app/src/lib.js`, already in the image. The CapRover image is a superset of `bridge-matrix/Dockerfile` minus `bridge-matrix/{package.json,src}`.
- `LOG_WASM`/`FEED_WASM` defaults are relative to `import.meta.url` (not cwd): `/app/bridge-matrix/src/../../ui/src/wasm/*` = the copied wasm. No override needed.
- `DATA_DIR` defaults to `/data` in the bridge too, and the image sets `ENV DATA_DIR=/data`; key files differ (`attester.key` vs `bridge.key`) and state files differ (`attested.json`, `moderated.json`, ... vs `bridge.json`), but per req. 3 the bridge gets its own subdir. `loadKey` does `mkdir -p` (mode 700) of the key's dir, so `/data/bridge` needs no Dockerfile step; container runs as root, no chown.
- CapRover App env vars are container env, so `MATRIX_*`, `BRIDGE_ROOMS` and optional bridge vars reach `start.sh` and the bridge process unchanged.
- CONTEXT.md says the bridge is "never run centrally by Radica". This is the maintainer running it as an operator for groups whose owners add the bridge key (two-party consent unchanged), opt-in by env; not a central service for all users. No product change, wording clarified in CONTEXT.md.
- Docker build cannot run in this environment (no daemon).

## Context & Goal
The maintainer deploys Radica's server side on CapRover: `captain-definition` → `attester/Dockerfile.caprover`, one container with a Freenet node + the attester (`attester/start.sh`). They set the bridge env (`MATRIX_HOMESERVER`, `MATRIX_ACCESS_TOKEN`, `BRIDGE_ROOMS`) on the CapRover app, but the image does not contain `bridge-matrix/`, so nothing runs (2026-11-30). Goal: the same container also runs `bridge-matrix` **only when** `MATRIX_HOMESERVER` and `MATRIX_ACCESS_TOKEN` are set, sharing the node at 127.0.0.1:7509. Without them, behaviour is exactly as today.

## Requirements
1. `attester/Dockerfile.caprover` also copies what `bridge-matrix/src/main.js` needs (see `bridge-matrix/Dockerfile` and the core-7/core-8 notes in `tasks/026-matrix-bridge.md`); bridge data under the persistent `/data` (e.g. `DATA_DIR` for the bridge = `/data/bridge`), not clashing with the attester's files.
2. `attester/start.sh`: start the bridge only if both env vars are set; a bridge crash must **not** take down the node or the attester (restart it alone with backoff, or log and keep going); node or attester exiting still stops the container as today. Bridge log lines prefixed so they are distinguishable in the CapRover log.
3. Env names stay as in `bridge-matrix/.env.example`; the bridge's own `DATA_DIR` must not be overridden by the attester's `DATA_DIR=/data` in a way that mixes key files (the bridge key must not overwrite or read the attester key).
4. Docs: `bridge-matrix/README.md` (CapRover section), `attester/README.md` (one line), CHANGELOG.
5. Testing: a shell-level test or script check of `start.sh` logic if feasible (e.g. bash with stub commands), `bash -n`, and that `bridge-matrix` tests still pass; Docker build cannot run here (no daemon) — say so.

## Status
🟢 **DONE** (2026-11-30)

## Plan
Files: `attester/Dockerfile.caprover`, `attester/start.sh` ([core]); `bridge-matrix/README.md`, `attester/README.md` ([ui]); `CHANGELOG.md`, test script ([test]). No wire format, contract or signed message change; no `legacy.ts` impact.
- **Dockerfile.caprover**: after `COPY attester/src ...`, add `COPY bridge-matrix/package.json bridge-matrix/` and `COPY bridge-matrix/src bridge-matrix/src` (same lines as `bridge-matrix/Dockerfile`). Nothing else: deps come from `attester/node_modules`.
- **start.sh**: new `run_bridge` loop, started with `run_bridge &` only when `[ -n "$MATRIX_HOMESERVER" ] && [ -n "$MATRIX_ACCESS_TOKEN" ]`; otherwise print one line `matrix bridge: off (MATRIX_HOMESERVER / MATRIX_ACCESS_TOKEN not set)` and behave as today.
  - Runs `DATA_DIR="${DATA_DIR:-/data}/bridge" node /app/bridge-matrix/src/main.js > >(sed -u 's/^/[bridge] /') 2>&1` (env override for that process only; process substitution keeps node's exit code in `$?`, same trick as `run_freenet`).
  - On exit: log `[bridge] exited with code N, restarting in Ss`, `sleep` with backoff 5 s doubling to a 300 s cap; reset to 5 s if the run lasted > 300 s (`SECONDS`). Loop never returns, so `wait -n` still fires only on freenet or attester exit → `exit 1` as today. A config error (missing/invalid `BRIDGE_ROOMS` etc.) therefore just repeats every 5 min in the log, never kills the container.
  - `BRIDGE_KEY_FILE` still honoured if the operator sets it (bridge's own `config.js`).
- **Moderation**: no new UGC surface; the bridge's 3 layers live in TASK-026 (Radica UI side). N/A here.
- **CONTEXT.md** (architect, done now): one line under Matrix bridge: opt-in run in the CapRover container, data in `$DATA_DIR/bridge`.
- **updates.ts / #guide-modal**: none (operator-only server change, no user-facing app change). CHANGELOG + READMEs only.

## Tasks
- [x] [core] core-1: `attester/Dockerfile.caprover` copies `bridge-matrix/{package.json,src}`; `attester/start.sh` adds opt-in `run_bridge` (both env vars set, `DATA_DIR=${DATA_DIR:-/data}/bridge` for the bridge only, `[bridge] ` prefix via `sed -u`, restart with 5 s -> 300 s backoff, reset after 300 s uptime, off-message otherwise); freenet/attester `wait -n; exit 1` unchanged. Header comment updated.
- [x] [ui] ui-1: `bridge-matrix/README.md` "CapRover" section (set `MATRIX_HOMESERVER`, `MATRIX_ACCESS_TOKEN`, `BRIDGE_ROOMS` in App Configs; data in `/data/bridge`, already persistent; `[bridge]` log prefix; crash restarts the bridge only; unset vars to turn off); `attester/README.md` CapRover section: one line pointing to it. README files only. (after: core-1 for exact wording, can start in parallel)
- [x] [test] test-1: script test (e.g. `attester/start.test.sh` or `node --test` spawning bash) with stub `freenet`, `node`, `sleep` on `PATH`: (a) vars unset -> bridge never started, off line printed; (b) vars set, stub bridge exits 1 -> restarted, `[bridge] ` prefixed lines, `DATA_DIR` seen by the bridge = `/data/bridge` while the attester sees `/data`, backoff grows; (c) attester stub exits -> script exits 1 even while the bridge loop runs. `bash -n attester/start.sh`; `cd bridge-matrix && npm test`; `npm test` + `npm run build` in `ui/`; `graphify update .` if installed; note Docker build not runnable here; `CHANGELOG.md` entry; close spec + `ISSUES.md` row. (after: core-1, ui-1)
  > done: `attester/src/start.test.js` (picked up by `cd attester && npm test`), 3/3 pass. `bash -n` OK; bridge-matrix 43/43; attester 45/46 (pre-existing: `core.test.js` needs `donate-app/node_modules/ethers`); ui `npm test` 721/721, `npm run build` OK. Dockerfile COPY lines cover every `bridge-matrix/src` import (`shared/`, `attester/src/{freenetLog,core,roomCrypto}.js`, wasm via `import.meta.url`). README matches start.sh. Docker build not runnable here (no daemon); `graphify` not installed. Note: `main.js` already logs some lines with `[bridge] `, so in CapRover they read `[bridge] [bridge] ...` (cosmetic).
