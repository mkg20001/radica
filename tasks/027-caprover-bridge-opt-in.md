# TASK-027: Run the Matrix bridge in the CapRover container (opt-in)

## Context & Goal
The maintainer deploys Radica's server side on CapRover: `captain-definition` → `attester/Dockerfile.caprover`, one container with a Freenet node + the attester (`attester/start.sh`). They set the bridge env (`MATRIX_HOMESERVER`, `MATRIX_ACCESS_TOKEN`, `BRIDGE_ROOMS`) on the CapRover app, but the image does not contain `bridge-matrix/`, so nothing runs (2026-11-30). Goal: the same container also runs `bridge-matrix` **only when** `MATRIX_HOMESERVER` and `MATRIX_ACCESS_TOKEN` are set, sharing the node at 127.0.0.1:7509. Without them, behaviour is exactly as today.

## Requirements
1. `attester/Dockerfile.caprover` also copies what `bridge-matrix/src/main.js` needs (see `bridge-matrix/Dockerfile` and the core-7/core-8 notes in `tasks/026-matrix-bridge.md`); bridge data under the persistent `/data` (e.g. `DATA_DIR` for the bridge = `/data/bridge`), not clashing with the attester's files.
2. `attester/start.sh`: start the bridge only if both env vars are set; a bridge crash must **not** take down the node or the attester (restart it alone with backoff, or log and keep going); node or attester exiting still stops the container as today. Bridge log lines prefixed so they are distinguishable in the CapRover log.
3. Env names stay as in `bridge-matrix/.env.example`; the bridge's own `DATA_DIR` must not be overridden by the attester's `DATA_DIR=/data` in a way that mixes key files (the bridge key must not overwrite or read the attester key).
4. Docs: `bridge-matrix/README.md` (CapRover section), `attester/README.md` (one line), CHANGELOG.
5. Testing: a shell-level test or script check of `start.sh` logic if feasible (e.g. bash with stub commands), `bash -n`, and that `bridge-matrix` tests still pass; Docker build cannot run here (no daemon) — say so.

## Status
⚪ **TODO** (2026-11-30)
