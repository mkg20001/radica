# TASK-104: Fediverse tab's disabled buttons look enabled; gerda hint outdated

## Context & Goal
Found by TASK-102's tester (2026-12-13, screenshot `.testnet-harness/runs/20261213-201801/shots/002-nobridge-1-fediverse-tab.png`):
1. In Identity → Fediverse, disabled buttons (Refresh, Claim my handle, Follow, and any other `fedi-*` control) look
   enabled: `ui/src/styles/19-fediverse.css` only sets `cursor: not-allowed` (since TASK-098 `66f80444`). Users can't
   see they're unavailable (the "No bridge" state, while connecting, over a limit).
2. `ui/scripts/gerda.mjs`'s "not running" hint tells people to start the testnet with `--fedlink`; since TASK-102
   fedlink is the default, so the hint should name the plain commands (and `--no-fedlink` only as the reason it may be off).

## Requirements
- Disabled `fedi-*` buttons/inputs look disabled in light, dark and forced-colors themes (match how the app styles
  other disabled buttons; contrast per TASK-091: disabled text need not meet 4.5:1 but must read as disabled), no
  hover/active effect while disabled. No behaviour change.
- gerda's hint text updated; its test in `ui/tests/testnetGerda.test.ts` follows.
- `npm test`, `npm run build`; a harness screenshot of the no-bridge tab showing the disabled look (port 7530 or free).
- CHANGELOG line.

## Status
🟡 IN_PROGRESS
