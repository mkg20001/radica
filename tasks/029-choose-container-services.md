# TASK-029: Choose which services the CapRover container runs (`RADICA_SERVICES`)

## Reality check (2026-11-30)
- Not shipped: no `RADICA_SERVICES` anywhere in the repo; `ui/src/updates.ts` and `git log` (last: TASK-028 merge, PR #458) have nothing on it.
- Confirmed the problem: `attester/start.sh` always does `node src/main.js &`; `wait -n; exit 1` then stops the container when the attester exits. Bridge only via `MATRIX_HOMESERVER` + `MATRIX_ACCESS_TOKEN` (TASK-028).
- `run_bridge` never returns, so with the attester off `wait -n` still fires only on freenet exit: req. 5 needs no extra wait logic, only "don't start the attester".
- The bridge does not depend on the attester at runtime (imports `attester/src/{freenetLog,core,roomCrypto}.js` as libraries only; data in `$DATA_DIR/bridge`). Image (`Dockerfile.caprover`) already has everything: no Dockerfile change.
- Behaviour decision (within the spec, no product change): an explicit list is exact, so `RADICA_SERVICES=attester` keeps the bridge off even if `MATRIX_*` is set. Only unset/whitespace-only keeps the TASK-028 auto rule.
- Test harness (`attester/src/start.test.js`) already tells attester/bridge apart by argv; the `freenet` stub needs a `FREENET_EXIT_AFTER` knob (like `ATTESTER_EXIT_AFTER`) for the bridge-only "node exits -> container exits" case.
- Docker build cannot run here (no daemon), as in TASK-028.

## Context & Goal
The CapRover image (`captain-definition` → `attester/Dockerfile.caprover`, `attester/start.sh`) always runs the Freenet node + the attester, plus the Matrix bridge when `MATRIX_HOMESERVER` and `MATRIX_ACCESS_TOKEN` are set (TASK-028). A normal user who only wants their own Matrix bridge (no attester: no Gardener, no receipts, no AI moderation) cannot run the bridge alone from this image; the attester always starts, and if it exits the container stops (`wait -n; exit 1`). Maintainer request (2026-11-30): "un utente normale che non ha bisogno di attester deve poter avviare da docker solo il bridge — nell'env una voce dove scegliamo quali servizi attivare".

Goal: one env var picks the services; the Freenet node always runs (both services need it).

## Requirements
1. New env `RADICA_SERVICES`: comma-separated list of `attester`, `bridge` (case-insensitive, spaces ignored). Examples: `bridge` (bridge only), `attester,bridge`, `attester`.
2. Unset or empty = today's behaviour exactly: attester on; bridge on only if `MATRIX_HOMESERVER` and `MATRIX_ACCESS_TOKEN` are set. Existing deployments must not change.
3. An unknown name or a list with no known service: print a clear error naming the valid values and exit non-zero (fail fast; no silent no-op container).
4. `bridge` listed but `MATRIX_HOMESERVER` / `MATRIX_ACCESS_TOKEN` missing: print a clear error and exit non-zero (the user explicitly asked for the bridge).
5. Bridge restart/backoff and log prefix as in TASK-028. With the attester off, the container still stops when the node exits (so CapRover restarts it); a bridge crash still restarts only the bridge.
6. Print one startup line with the services that run (e.g. `services: freenet bridge`).
7. Docs: `bridge-matrix/README.md` (CapRover section: bridge-only setup), `attester/README.md` (one line), `bridge-matrix/.env.example` comment if useful, CHANGELOG. Standalone `bridge-matrix/docker-compose.yml` already runs node + bridge without the attester: mention it as the plain-Docker path.
8. Tests: extend `attester/src/start.test.js` (stubs) for bridge-only, unset (compat), unknown name, bridge without MATRIX vars.

## Status
🟡 IN_PROGRESS

## Plan
Files: `attester/start.sh` ([core]); `bridge-matrix/README.md`, `attester/README.md`, `bridge-matrix/.env.example` ([ui]); `attester/src/start.test.js`, `CHANGELOG.md` ([test]). No new files. No Dockerfile, contract, wire-format or signed-message change; no `legacy.ts` impact.
- **start.sh** (bash only, before anything is started so errors leave no stray process):
  - Normalise: strip all whitespace, lowercase (`${s//[[:space:]]/}`, `${s,,}`), split on `,`, ignore empty items (`bridge,` ok). Each item must be `attester` or `bridge`, else `echo "RADICA_SERVICES: unknown service '<name>' (valid: attester, bridge)" >&2; exit 2`. Non-empty value with zero known items (e.g. `,,`) -> same kind of error, exit 2.
  - Unset/empty after strip -> `want_attester=1`, `want_bridge=1` only if both `MATRIX_*` set (today's rule, keep the `matrix bridge: off (...)` line unchanged so the existing test and docs hold).
  - Explicit list -> exactly the listed ones. `bridge` listed with `MATRIX_HOMESERVER` or `MATRIX_ACCESS_TOKEN` empty -> `echo "RADICA_SERVICES includes bridge but MATRIX_HOMESERVER / MATRIX_ACCESS_TOKEN are not set" >&2; exit 2`. Never echo the token.
  - Print `services: freenet[ attester][ bridge]` once, then `run_freenet &`, `[ want_attester ] && node src/main.js &`, `[ want_bridge ] && run_bridge &`, `wait -n; exit 1` unchanged. Header comment: one line on `RADICA_SERVICES`.
  - Duplicates (`bridge,bridge`) are harmless (flags), not an error.
- **Moderation**: no new UGC surface (ops config only); bridge moderation stays as in TASK-026. N/A.
- **updates.ts / #guide-modal**: skipped. Operator-only container env for self-hosters on CapRover; no change in the Radica app a reader sees. CHANGELOG + READMEs cover it (same call as TASK-028). README.md root: no new capability/ecosystem entry needed (bridge already listed).
- **CONTEXT.md** (architect, done now): `RADICA_SERVICES` added to the Matrix bridge entry.

## Tasks
- [x] [core] core-1: `attester/start.sh`: parse/validate `RADICA_SERVICES` as in Plan (whitespace/case-insensitive, empty items ignored, unknown or no-known -> stderr error naming `attester, bridge`, exit 2; explicit `bridge` without both `MATRIX_*` -> error, exit 2), unset = TASK-028 behaviour incl. the `matrix bridge: off` line, `services: freenet ...` startup line, start attester/bridge conditionally, `wait -n; exit 1` unchanged, header comment updated. Validation before `run_freenet &`. `bash -n` clean.
- [~] radica-ui [ui] ui-1: `bridge-matrix/README.md` CapRover section: "Bridge only (no attester)" step: set `RADICA_SERVICES=bridge` + `MATRIX_*` (+ `BRIDGE_ROOMS`), log shows `services: freenet bridge`; valid values and that unset = old behaviour; plain Docker path = `bridge-matrix/docker-compose.yml` (node + bridge, no attester). `attester/README.md` CapRover: one line on `RADICA_SERVICES` (`attester`, `bridge`, both; unset = attester + bridge if `MATRIX_*` set). `bridge-matrix/.env.example`: commented `# RADICA_SERVICES=bridge` line noting it is read only by the CapRover image's `start.sh`. (parallel with core-1; wording per Plan)
- [ ] [test] test-1: extend `attester/src/start.test.js`: add `FREENET_EXIT_AFTER` knob to the `freenet` stub; cases (a) `RADICA_SERVICES=" Bridge "` + `MATRIX_*` -> `services: freenet bridge`, no `attester DATA_DIR` line, `[bridge]` lines, script keeps running; (b) bridge-only + `FREENET_EXIT_AFTER` -> exit 1; (c) unset -> existing 3 tests still pass unchanged + `services: freenet attester` line; (d) `RADICA_SERVICES=attester,foo` -> non-zero exit, error mentions `foo` and `attester, bridge`, neither node stub ran; (e) `RADICA_SERVICES=bridge` without `MATRIX_ACCESS_TOKEN` -> non-zero, clear error; (f) `attester` explicit with `MATRIX_*` set -> bridge never runs; token never in output. Run `bash -n attester/start.sh`, `cd attester && npm test`, `cd ui && npm test && npm run build`, `graphify update .` if installed; note Docker build not runnable. `CHANGELOG.md` entry under current release; close spec + `ISSUES.md` row. (after: core-1, ui-1)
