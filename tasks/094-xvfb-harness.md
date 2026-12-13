# TASK-094: headless desktop test harness (Xvfb)

## Context & Goal
End-to-end runs of the desktop app (TASK-092, TASK-093) open real windows on the developer's screen: the tester used the
maintainer's display. Goal (maintainer request, 2026-12-13): a harness that runs the desktop app on its own virtual X
display, so agents and developers can drive and screenshot it without touching the real screen.

Tools in nixpkgs (checked 2026-12-13): `xvfb-run`, `xdotool`, `imagemagick` (`import`), `xorg.xwd`. The desktop app is
wry on WebKitGTK (Linux) via tao/GTK. TASK-093's runner (`ui/scripts/testnet.mjs`, `--attach` for instance B) starts
the testnet and the app.

## Requirements
1. **Own display, never the user's**: the harness starts Xvfb on a free display (`xvfb-run -a` or equivalent) and runs
   the app there. It removes `WAYLAND_DISPLAY` and replaces `DISPLAY` for everything it starts (GTK must not fall back to
   Wayland), and refuses to run if it cannot get its own display. Linux only; elsewhere it fails with a clear message.
2. **Runs the testnet apps**: A (`app:testnet`) and optionally B (`app:testnet-b`) on the same virtual display, via the
   existing runner (no duplicated runner logic). Clean teardown: apps, testnet node (as the runner already does), Xvfb.
3. **Driving**: helpers, usable from Node scripts and the CLI, to wait for a window by title ("Radica (testnet)",
   "Radica (testnet B)"), screenshot a window or the screen to a PNG, click at a point in a window, type text and send
   keys (`xdotool`). Output (screenshots, logs) under `.testnet/harness/<run>/`.
4. **Page state** (if feasible): expose the webview's page so scripts can read the DOM instead of only pixels, e.g.
   WebKitGTK's remote inspector (`WEBKIT_INSPECTOR_HTTP_SERVER` on loopback) or wry devtools in debug builds, testnet
   only. The architect decides and says what isn't possible.
5. **Entry points**: an npm script and `nix run .#desktop-testnet-headless` (flake: tools in the dev shell on Linux).
6. **Agent rule**: `AGENTS.md` (testing section) and the `radica-tester` agent: desktop app runs in tests go through
   the harness, never the user's display.
7. **Tests & docs**: unit tests for pure helpers (arg/env building, display env scrubbing, window-title matching);
   one real harness run (A signed in through the mock Viso, screenshot saved) by the tester; README development section;
   `CONTEXT.md`; `CHANGELOG.md`. Developer-only: no `updates.ts` / `#guide-modal`.

## Status
🟡 IN_PROGRESS
