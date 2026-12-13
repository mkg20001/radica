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

## Reality check (2026-12-13)
Nothing of this spec has shipped (`git log`, no harness script, no Xvfb tools in `flake.nix`). Checked on this machine
(scratch copy of the flake, never the user's DISPLAY/WAYLAND_DISPLAY, ports 7581/7591/7592 only, everything stopped):

- **Dev shell tools**: `xvfb` (the `Xvfb` binary), `xdotool`, `imagemagick` (`import`), `xwd`, `xwininfo` added under
  `lib.optionals stdenv.hostPlatform.isLinux` evaluate for all three systems of the flake (`x86_64-linux`,
  `aarch64-linux`, `aarch64-darwin`: `nix eval .#devShells.<sys>.default.drvPath` succeeds). `xvfb-run` is Linux-only in
  nixpkgs (so it must stay behind `isLinux`); the harness does not need it (it starts `Xvfb -displayfd` itself, see Plan).
  Use the top-level names (`xwd`, `xwininfo`), not the deprecated `xorg.*` aliases. Dev shell Node is v24 (global
  `WebSocket`, no npm dependency needed for the inspector client).
- **GTK/tao/WebKitGTK on Xvfb works**: the debug `radica` binary, started with `DISPLAY=:99`, no `WAYLAND_DISPLAY`,
  `GDK_BACKEND=x11`, `RADICA_WEB_URL` on an unused port, rendered "Radica (testnet) / Waiting for the testnet node at
  127.0.0.1:7581… 9 s"; `import -window root` and `import -window <id>` gave correct PNGs. Only MESA "no DRI3" warnings.
- **Windows**: each app maps a 10x10 GTK leader window named `radica` plus the real one, whose X title is tao's native
  title and **stays** "Radica (testnet)" / "Radica (testnet B)" after the page navigates (it is not the document title).
  So exact-match title search (`^Radica \(testnet\)$`) is reliable and skips the leader. Sizes: Full 1280x860,
  Messenger 1080x780 (`AppMode::window_size`).
- **Two apps on one display**: there is no window manager, both windows open at 0,0 and B covers A: `import -window A`
  returned black and a click meant for A went to B. After `xdotool windowmove --sync` (A at 0,0, B at 1300,0 on a
  2600x900 screen) screenshots of each window are right and `mousemove --window A x y click 1` + `xdotool type` reached
  A's input only (focus follows the pointer without a WM). The harness must lay windows out side by side.
- **Page state (requirement 4) is feasible, no Rust change**: wry 0.57.4 sets `devtools: true` by default in debug
  builds (`lib.rs` `#[cfg(debug_assertions)] devtools: true` → `set_enable_developer_extras(true)` in
  `webkitgtk/mod.rs`); the runner always uses `cargo run` (debug). With `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port>`
  WebKitGTK serves an HTML index ("Inspectable targets", target name = document title, target URL, and
  `Main.html?ws=<host>/socket/<conn>/<target>/WebPage`). Protocol verified from a Node script: WebSocket to
  `ws://127.0.0.1:<port>/socket/1/1/WebPage` → `Target.targetCreated {targetId:"page-11",type:"page"}`; every command
  is wrapped in `Target.sendMessageToTarget {targetId, message: "<json>"}` and answers come as
  `Target.dispatchMessageFromTarget {message}`; `Runtime.enable` emits one `Runtime.executionContextCreated` per frame
  (`frameId`), `Page.getResourceTree` gives the frame tree, `Runtime.evaluate {expression, contextId, returnByValue}`
  works **inside a sandboxed cross-origin iframe** (simulated gateway shell with `<iframe sandbox="allow-scripts">`: the
  frame's `document.title` and an `h1` were read, and the text typed by xdotool came back as `typed:abc`). The two apps
  each get their own inspector port. Not verified: the real Freenet gateway shell's frame layout (the tester's first run
  confirms which context holds Radica's DOM) and release builds (`devtools` off: out of scope, the harness needs a debug
  build and says so when the index lists no target). The legacy `WEBKIT_INSPECTOR_SERVER` (binary protocol for
  `inspector://`) is not used.
- **Leaks to the user's session found while testing** (must be closed by the harness, not only DISPLAY/WAYLAND):
  `launch_externally` (`web.rs`) runs `xdg-open <url>` for external links and rtc-node grant pages, which would open the
  user's browser; WebKitGTK/GLib reach the user's session bus (notifications, portals, a11y) through
  `DBUS_SESSION_BUS_ADDRESS` or, when unset, `$XDG_RUNTIME_DIR/bus`; audio goes to PipeWire through `XDG_RUNTIME_DIR`.
  The harness env therefore also replaces these (Plan, `harnessEnv`).
- **`.testnet/` cannot be shared**: the maintainer keeps live `app:testnet` / `app:testnet-b` sessions on 7510 from this
  checkout's `.testnet/` (seen running during this check, `DISPLAY=:0`, not touched). The runner keeps `node.pid`,
  `published.json`, node data and both desktop profiles in `<checkout>/.testnet/`, so a second testnet from the same
  checkout on another port would clobber them (TASK-093's tester worked around it with a copy of the checkout). Decision
  (not a product question): the runner gets a state-dir override `RADICA_TESTNET_DIR`, and the harness runs its own
  testnet in `<checkout>/.testnet-harness/testnet/` on its own port (default 7520). **Deviation from requirement 3**:
  run output goes to `.testnet-harness/runs/<run>/`, not `.testnet/harness/<run>/`, so a `--fresh` of the interactive
  testnet never deletes a running harness's files and vice versa.
- `cargo run` on Unix execs the binary (cargo's `exec_replace`), so the runner's `app.kill()` reaches the app itself;
  the harness still keeps the app pids (`xdotool getwindowpid`) as a fallback.
- `ui/scripts/check-no-testnet.mjs` only knows `.testnet/build/config.json`; it must also read the harness testnet's
  config, or keys of a harness testnet build would not be searched for in `ui/dist`.

## Plan

### Reuse
- `ui/scripts/testnet.mjs` unchanged in behaviour: the harness spawns it (`node ui/scripts/testnet.mjs [--fresh]
  [--messenger]` for A, `--attach [--messenger]` for B) with the harness env; the runner already passes its whole env
  through `childEnv` to `cargo run`, and already stops app and node on SIGTERM (143) / SIGINT (130) / app exit.
- `ui/scripts/testnet-lib.mjs`: `childEnv` (env building with case-insensitive drop), `testnetPaths`, `attachPlan`
  (Radica / Mock Viso URLs from `published.json`, for the page client), `REAL_NODE_PORT`, `DEFAULT_PORT`.
- Test style: `ui/tests/testnetLib.test.ts`.

### Files
- `ui/scripts/testnet-lib.mjs` (+ `testnet.mjs` messages only): `testnetPaths(root, dir = path.join(root, ".testnet"))`;
  `parseOptions` reads `RADICA_TESTNET_DIR` (absolute, or relative to the checkout; empty = default) into `o.dir`;
  USAGE lists it. `testnet.mjs` passes `opts.dir` to `testnetPaths` and says "wipe <dir>" for `--fresh`. Default
  behaviour and paths unchanged.
- `ui/scripts/check-no-testnet.mjs`: needles from every existing config of `.testnet/build/config.json` and
  `.testnet-harness/testnet/build/config.json` (`forbiddenNeedles` per file, concatenated).
- `ui/scripts/harness-lib.mjs` (new, pure, unit-tested): constants and helpers listed under *Harness API (pure)*.
- `ui/scripts/inspector.mjs` (new): WebKit inspector client (`connectInspector`) over the protocol verified above.
- `ui/scripts/harness.mjs` (new): the runtime API `startHarness()` (Xvfb, runners, windows, xdotool/import, teardown).
- `ui/scripts/testnet-headless.mjs` (new): the CLI (`run`, `ctl`, `stop`), thin over `harness.mjs`.
- Root `package.json`: `"app:testnet-headless": "node ui/scripts/testnet-headless.mjs"`.
- `flake.nix`: `harnessTools = with pkgs; [ xvfb xdotool imagemagick xwd xwininfo ]` in the dev shell on Linux only;
  `apps.desktop-testnet-headless` (same pattern as `desktop-testnet`: `npm run app:testnet-headless -- "$@"`).
- `.gitignore`: `/.testnet-harness/`.
- `AGENTS.md` (Testing & verification) and `.claude/agents/radica-tester.md`: the rule of requirement 6.
- No Rust change (devtools already on in debug builds), no page code, no contract or wire format: nothing to keep
  readable (`legacy.ts` not involved).

### Environment (`harnessEnv(base, { display, runDir, inspectorPort, shimDir, port, stateDir })`)
Built with `childEnv`. Dropped (any case): `WAYLAND_DISPLAY`, `WAYLAND_SOCKET`, `DISPLAY`, `XAUTHORITY`,
`DBUS_SESSION_BUS_ADDRESS`, `XDG_RUNTIME_DIR`, `XDG_SESSION_TYPE`, `GDK_BACKEND`, `RADICA_TESTNET_INSTANCE`,
`RADICA_TESTNET_FRESH`, `WEBKIT_INSPECTOR_SERVER`, `WEBKIT_INSPECTOR_HTTP_SERVER`, `BROWSER`. Set:
`DISPLAY=:<n>` (ours), `GDK_BACKEND=x11`, `XDG_SESSION_TYPE=x11`, `NO_AT_BRIDGE=1`,
`XDG_RUNTIME_DIR=<runDir>/xdg-runtime` (created 0700), `DBUS_SESSION_BUS_ADDRESS=unix:path=<runDir>/xdg-runtime/no-bus`
(a socket that never exists: no fallback to the user's bus), `PATH=<shimDir>:$PATH` with an `xdg-open` shim that
appends its arguments to `<runDir>/external-urls.log` and exits 0 (also `BROWSER=<shimDir>/xdg-open`),
`WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<inspectorPort>` (a free loopback port per instance),
`RADICA_TESTNET_PORT=<port>`, `RADICA_TESTNET_DIR=<stateDir>`. HOME, CARGO_*, FREENET_BIN/FDEV_BIN pass through.

### Refusals (exit 2, message, nothing started or all stopped again)
- `process.platform !== "linux"`: "The headless harness is Linux only (Xvfb). On macOS/Windows use `npm run
  app:testnet` on your own display."
- A tool missing (`Xvfb`, `xdotool`, `import`, `xwininfo`): name it, "run inside `nix develop` or `nix run
  .#desktop-testnet-headless`".
- No own display: `Xvfb -displayfd` reported nothing within 10 s, Xvfb exited, or the number equals the parent's
  `DISPLAY` number.
- Port `7509` (real node) or `7510` (the interactive testnet's default) or a bad value (`RADICA_HARNESS_PORT` / `--port`).
- Another harness run active (`.testnet-harness/current.json` names a live pid).

### Harness API (pure, `harness-lib.mjs`)
- `HARNESS_DEFAULT_PORT = 7520`, `HARNESS_REFUSED_PORTS = [7509, 7510]`, `DEFAULT_SCREEN = { width: 2600, height: 900 }`.
- `parseHarnessArgs(argv, env)` → `{ cmd: "run"|"ctl"|"stop"|"help", fresh, b, messenger, hold, script, port, screen,
  ctl: { op, args } }`; throws on unknown flags, bad screen (`WxH`), refused port.
- `platformError(platform)` → message or null; `missingTools(which)` (which = injected lookup) → names.
- `harnessEnv(...)` (above), `HARNESS_ENV_DROP`.
- `harnessPaths(root, runId)` → `{ base: .testnet-harness, state: base/testnet, runs, run, shots, xdgRuntime, shim,
  session: run/session.json, current: base/current.json, logs: { xvfb, a, b, external } }`; `runId(date)` →
  `YYYYMMDD-HHMMSS` (UTC); `shotName(seq, name)` → `NNN-<name>.png` with the name reduced to `[a-z0-9-]`.
- `windowTitle({ instance, messenger, call })` → "Radica (testnet)", "Radica (testnet B)", "Radica Messenger (testnet)",
  "+ call" (same rule as `WebTarget::title`); `titlePattern(title)` → `^…$` with regex metacharacters escaped (what
  `xdotool search --name` takes); `matchesTitle(name, title)`.
- `layout(index, size, screen)` → `{ x, y }` (A 0,0; B at A's width + 20; throws if the screen is too narrow).
- `parseDisplayFd(text)` → display number or null.
- `parseInspectorIndex(html)` → `[{ name, url, socket }]` (socket = `/socket/<c>/<t>/WebPage`);
  `pickTarget(targets, radicaUrl)` (the target whose URL is under the Radica contract URL, else the first non-call
  target); `wrapForTarget(targetId, id, method, params)` / `unwrapFromTarget(msg)`; `pickRadicaContext(contexts,
  frameTree, radicaKey)` → the context of the deepest frame whose URL contains the Radica contract key, else the main
  frame's.
- `ctlCommand(op, args)` validation for the CLI (`shot <A|B|screen> [name]`, `click <A|B> <x> <y>`, `type <A|B> <text>`,
  `key <A|B> <keysym>…`, `eval <A|B> <js>`, `text <A|B> <selector>`, `wait <A|B> <selector> [ms]`, `clicksel <A|B>
  <selector>`, `windows`).

### Harness API (runtime, `harness.mjs`)
```js
const h = await startHarness({ root, port, screen, fresh, messenger });   // Xvfb + run dir; refuses as above
await h.startA();               // runner A (build, node, publish, seed as needed, app); resolves when its window exists
await h.startB();               // runner --attach (after startA); resolves when "Radica (testnet B)" exists
const id = await h.waitForWindow("A" | "B" | "A-call" | "B-call", { timeoutMs = 300_000 });  // X window id; lays it out
await h.screenshot("A" | "B" | "screen", "signed-in");     // → <run>/shots/NNN-signed-in.png (path returned)
await h.click("A", x, y, { button = 1 });                    // window-relative pixels (xdotool mousemove --window)
await h.type("A", "hello");  await h.key("A", "Return", "ctrl+a");  // pointer moved into the window first (focus)
const p = await h.page("A");    // inspector client, lazily connected, Radica frame selected
await p.eval("document.title"); await p.text("#selector"); await p.exists(sel); await p.waitFor(sel, { timeoutMs });
await p.clickElement(sel);      // element rect (Radica frame) + frame offset in the top document → h.click
h.urls;                         // { radica, mock } from published.json (attachPlan)
h.externalUrls();               // lines of external-urls.log (links the app tried to open)
await h.stop(code);             // teardown below, idempotent
```
Every child gets `harnessEnv`. Runner stdout/stderr go to `<run>/runner-a.log` / `runner-b.log` (also tailed into
error messages). A runner exiting before its window appears rejects with the log tail. `session.json` records
`{ runId, pid, display, port, stateDir, screen, instances: { A: { runnerPid, appPid, windowId, inspectorPort }, B } ,
startedAt, stoppedAt, exitCode }`; `current.json` points at the active run.

### CLI (`node ui/scripts/testnet-headless.mjs`, `npm run app:testnet-headless --`, `nix run .#desktop-testnet-headless --`)
- `run [--fresh] [--b] [--messenger] [--port N] [--screen WxH] [--script file.mjs] [--hold]` (default `run`): starts
  A (and B with `--b`), waits for the windows, saves `ready-A.png` (`ready-B.png`), then
  - with `--script`: imports the module and awaits `default(h)`; exit 0 if it resolves, 1 if it throws (error and a
    `failure-<instance>.png` of each window saved first), always tears down;
  - with `--hold` (meant for agents: run it with `run_in_background`): prints the run dir and the `ctl` usage and stays
    up until `stop`, SIGINT/SIGTERM/SIGHUP, or a runner exiting;
  - with neither: tears down after the ready screenshots (smoke test).
- `ctl <op> …`: drives the active run from another shell/agent step through `current.json` + `session.json`
  (DISPLAY and inspector ports from there, never from the caller's env): ops listed under `ctlCommand`; prints the
  result (`shot` prints the PNG path, `eval`/`text` print JSON). Exit 1 when no run is active.
- `stop`: SIGTERM to the active harness pid, waits until `current.json` is gone (30 s).

### Output layout
```
.testnet-harness/                 (gitignored)
  testnet/                        RADICA_TESTNET_DIR of the harness testnet (node, keys, build, web, seed, desktop, desktop-b); persists, --fresh wipes it
  current.json                    { runId, pid, run } while a run is active
  runs/<YYYYMMDD-HHMMSS>/
    session.json  xvfb.log  runner-a.log  runner-b.log  external-urls.log
    shots/001-ready-A.png …
    bin/xdg-open                  (shim)
    xdg-runtime/                  (0700, removed at teardown)
```

### Teardown order (`h.stop`, once, from every way out: script end, `stop`, signals, uncaught errors)
1. Close inspector WebSockets.
2. B: SIGTERM its runner (it kills only its app), wait ≤ 10 s; then SIGKILL runner and the recorded app pid.
3. A: SIGTERM its runner (kills the app, stops the node, removes `node.pid`), wait ≤ 20 s; then SIGKILL runner, app pid
   and the pid in `<state>/node.pid`.
4. Xvfb: SIGTERM, wait ≤ 5 s, SIGKILL (any X client left dies with it).
5. Remove `xdg-runtime/`, `current.json`; write `stoppedAt` / `exitCode` to `session.json`; print the run dir.
Exit codes: 0 ok, 1 failure (setup, runner died, script threw), 2 refused, 130/143/129 on SIGINT/SIGTERM/SIGHUP.

### Moderation (AGENTS.md, 3 layers)
Not applicable: developer tooling, no user-generated content is created, published or displayed by new code. The
harness drives the existing UI, whose moderation is unchanged.

### Docs
Developer-only: no `updates.ts`, no `#guide-modal` (requirement 7). README "Local testnet (developers)" gets a
"Headless" paragraph, `CHANGELOG.md` an entry (tester). `CONTEXT.md`: terms added below (architect, done).

## Tasks
`[ui]` is empty: no markup, CSS, page wiring, `updates.ts` or `#guide-modal` change (developer-only tooling).

- [x] [core] core-1: `RADICA_TESTNET_DIR`: `testnet-lib.mjs` `testnetPaths(root, dir)` + `parseOptions` `o.dir` (absolute or checkout-relative, empty = `.testnet`) + USAGE; `testnet.mjs` uses `opts.dir` (paths, `--fresh` message); `check-no-testnet.mjs` also reads `.testnet-harness/testnet/build/config.json`; `.gitignore` `/.testnet-harness/`. Default behaviour unchanged.
  > core: done; `parseOptions(argv, env, root)` sets `o.dir` only when RADICA_TESTNET_DIR is given (`testnetDirOption` refuses the checkout or an ancestor, `--fresh` wipes it), Windows fdev key names also hash a non-default state dir, check-no-testnet reads both configs.
- [x] [core] core-2: `ui/scripts/harness-lib.mjs`, pure helpers exactly as in Plan *Harness API (pure)* (`parseHarnessArgs`, `platformError`, `missingTools`, `harnessEnv`/`HARNESS_ENV_DROP`, `harnessPaths`, `runId`, `shotName`, `windowTitle`, `titlePattern`, `matchesTitle`, `layout`, `parseDisplayFd`, `parseInspectorIndex`, `pickTarget`, `wrapForTarget`/`unwrapFromTarget`, `pickRadicaContext`, `ctlCommand`). after: core-1 (imports `childEnv`, `testnetPaths`).
  > core: done; deviation: `DEFAULT_SCREEN` is 2600x1540 (not x900) and `layout(index)` takes `WINDOWS` order A, B, A-call, B-call (fixed 1300x880 cells, call windows 480x640 below their app), so call windows never cover A/B; extra exports `harnessPort`, `parseScreen`, `titleOf`, `displayNumber`, `flattenFrames`, `xdgOpenShim`, `missingToolsMessage`, `HARNESS_USAGE`; `HARNESS_ENV_DROP` also drops PULSE_SERVER, PIPEWIRE_*, AT_SPI_BUS_ADDRESS, SESSION_MANAGER, XDG_ACTIVATION_TOKEN, DESKTOP_STARTUP_ID.
- [x] [core] core-3: `ui/scripts/inspector.mjs` `connectInspector(port, { radicaUrl })`: fetch the index, pick the target, WebSocket, `Target.*` wrapping, `Runtime.enable` + `Page.getResourceTree`, Radica context re-picked on `executionContextCreated`/navigation, `eval`/`text`/`exists`/`waitFor`/`rect` (element rect + frame offset), timeouts, `close()`; clear error "no inspectable target (debug build needed)". after: core-2.
  > core: done; `connectInspector` returns `{ eval, text, exists, waitFor, rect, frames, target, close, send }` (`frames()` marks the frame Radica runs in, `send` = raw wrapped command), follows `Target.didCommitProvisionalTarget` process swaps; checked against the debug app's loading page on Xvfb (eval, text, rect, thrown errors, waitFor timeout).
- [x] [core] core-4: `ui/scripts/harness.mjs` `startHarness`: refusals, `Xvfb :… -displayfd 3 -screen 0 WxHx24 -nolisten tcp`, run dir + shim + xdg-runtime, `current.json`/`session.json`, `startA`/`startB` (spawn the runner with `harnessEnv`, logs, free inspector ports), `waitForWindow` (xdotool exact title, `getwindowpid`, `windowmove --sync` per `layout`), `screenshot` (`import -window <id|root>`), `click`/`type`/`key`, `page` (+ `clickElement`), `urls`, `externalUrls`, `stop` with the teardown order and signal handlers. after: core-2, core-3.
  > core: done; also `waitForRadica(name)` (Radica frame loaded, not the loading page), `windows()`, `onRunnerExit(fn)`, `activeRun(root)`; teardown ends with a sweep of processes whose env has this run's private `XDG_RUNTIME_DIR` (every real run found 1-2 such leftovers after A's runner had stopped, e.g. a `WebKitWebProcess` outliving the app's SIGTERM; the sweep logs their names). Verified on Xvfb: A up, Radica runs in the gateway's `?__sandbox=1` child frame (picked), screenshots, teardown clean.
- [x] [core] core-5: CLI `ui/scripts/testnet-headless.mjs` (`run` with `--script`/`--hold`/smoke, `ctl`, `stop`, exit codes as planned); root `package.json` `app:testnet-headless`; `flake.nix` `harnessTools` (Linux only) and `apps.desktop-testnet-headless`; verify `nix eval .#devShells.{x86_64-linux,aarch64-linux,aarch64-darwin}.default.drvPath`. after: core-4.
  > core: done; deviation: `ctl` talks to the running harness over a unix socket in the run (`session.json` `ctlSocket`, 0600; `harness.mjs` `execCtl`/`sendCtl`) instead of re-reading DISPLAY/inspector ports itself, so it never needs a display or a second inspector connection; argument errors exit 2. Verified: `nix eval` dev shell for x86_64-linux, aarch64-linux, aarch64-darwin; `run --hold` + `ctl windows/eval/wait/text/clicksel/type/key/shot` + `stop` (143 from the run, 0 from stop); `nix run .#desktop-testnet-headless -- --script` passed; refusals (port 7510, missing xdotool/xwininfo) exit 2.
- [x] [core] core-6: agent rule: `AGENTS.md` Testing & verification item 3 ("Desktop app runs in tests and e2e go through the headless harness (`npm run app:testnet-headless`), never the user's display; Linux only") and `.claude/agents/radica-tester.md` (step for e2e: `run --hold` in the background, `ctl` steps, `stop`; never the caller's DISPLAY). after: core-5.
  > core: done; AGENTS.md Testing & verification item 3 and radica-tester step 3 (background `run --hold` or `--script`, `ctl` ops, `stop`, never the caller's display, never 7509/7510 or `.testnet/`).
- [x] [test] test-1 (after: core-2): `ui/tests/testnetHarness.test.ts`: `harnessEnv` (WAYLAND_DISPLAY/WAYLAND_SOCKET/DBUS/XDG_RUNTIME_DIR/XAUTHORITY/BROWSER/WEBKIT_* dropped in any case, DISPLAY replaced, GDK_BACKEND=x11, shim first in PATH, inspector on 127.0.0.1 only, RADICA_TESTNET_INSTANCE never inherited); `parseHarnessArgs` (refused 7509/7510, bad screen, unknown flag, `ctl` ops); `platformError` darwin/win32/linux; `windowTitle`/`titlePattern`/`matchesTitle` (A vs B vs Messenger vs call, the 10x10 `radica` leader not matched, regex escaping); `layout` (B right of A, too-narrow screen throws); `parseDisplayFd`; `parseInspectorIndex` on the HTML captured in the Reality check; `pickTarget`; `wrapForTarget`/`unwrapFromTarget` round trip; `pickRadicaContext` (child frame with the key wins, fallback main); `runId`/`shotName`. `testnetLib.test.ts`: `RADICA_TESTNET_DIR` (absolute, relative, empty → default, paths follow it). `npm test`, `npm run build`, `node ui/scripts/check-no-testnet.mjs`.
  > test: (2026-12-13) `ui/tests/testnetHarness.test.ts` 17 tests (`harnessEnv` drops every listed variable in any case with no case-duplicates, DISPLAY `:<n>`, GDK_BACKEND/XDG_SESSION_TYPE x11, bus at `<run>/xdg-runtime/no-bus`, shim first on PATH incl. a `Path` key, inspector `127.0.0.1:<port>` or dropped, RADICA_TESTNET_INSTANCE/FRESH never inherited, base not mutated; `xdgOpenShim` quoting; `parseHarnessArgs` defaults/flags/`=` forms/env port, 7509/7510 refused by flag and env, bad ports/screens, unknown flags, `--script` + `--hold`, `stop` args, `ctl` ops; every `ctlCommand` op and its errors; `platformError` linux/darwin/win32/freebsd; `missingTools`; `windowTitle`/`titleOf`/`titlePattern`/`matchesTitle` (A, B, Messenger, call, the `radica` leader, metacharacter escaping); `layout` (B right of A, call windows below, default screen fits all four, too-narrow screens throw with the `--screen` hint); `parseDisplayFd`/`displayNumber`; `parseInspectorIndex` on the captured real index plus multi-target/escaped/socketless rows; `pickTarget`; wrap/unwrap round trip; `flattenFrames`/`pickRadicaContext` (deepest keyed frame, user worlds skipped, fallback main); `harnessPaths`/`runId`/`shotName`). `testnetLib.test.ts` +1 (RADICA_TESTNET_DIR absolute/relative/empty/`..`/checkout refused, paths and fdev key dir follow it, Windows names per dir). `npm test` 1171/1171, `npm run build` green, `check-no-testnet ui/dist` passes (2 configs read).
- [x] [test] test-2 (after: core-5, core-6, test-1): real runs (never 7509/7510; leave the maintainer's sessions alone): `nix run .#desktop-testnet-headless -- --fresh --script <scratch script>`: A opens, Mock Viso → Alice signed in (page state: her name read through `h.page("A")`), screenshot saved under `.testnet-harness/runs/<run>/shots/`; `run --b --hold` in the background + `ctl windows`, `ctl shot B`, `ctl text A <sel>`, `ctl stop` → exit 0; Ctrl-C/SIGTERM → 130/143; afterwards no `radica`/`freenet`/`Xvfb` process of the run (check `/proc/<pid>/environ` DISPLAY of the spawned apps was `:<n>` with no WAYLAND_DISPLAY), port free, `current.json` gone, `external-urls.log` exists; refusals: `WAYLAND_DISPLAY` set alone is ignored (still own display), port 7510 → exit 2, missing `xdotool` on PATH → exit 2. README "Local testnet (developers)" headless paragraph, `CHANGELOG.md`; close the spec. Then TASK-093's test-8 e2e runs through this harness.
  > test: (2026-12-13) all runs on port 7520, never the caller's display (DISPLAY/WAYLAND_DISPLAY unset for everything started). `nix run .#desktop-testnet-headless -- --fresh --script ui/testnet/e2e/signin-alice.mjs` → exit 0: Mock Viso → Alice, page state `#sidebar-name` = "Alice (testnet)", `.testnet-harness/runs/20261213-122414/shots/003-signed-in-alice.png` (also `runs/20261213-113851/shots/004-signed-in-alice.png`); a failing script → exit 1 with `failure-a.png`. After sign-in Radica runs in the main frame (`#auth_state=` URL), before it in the gateway's `?__sandbox=1` child; the page client reads both. `run --b --hold` (started with `WAYLAND_DISPLAY=wayland-bogus…` set and no DISPLAY): "is up on display :1"; `ctl windows` (A 0,0 / B 1300,0, 1280x860), `ctl shot B`, `ctl shot screen`, `ctl text A '#sidebar-name'` → "Alice (testnet)", `ctl eval/clicksel/type/key` drove sign-in and chat; app env (`/proc/<pid>/environ`, A and B): `DISPLAY=:1`, `GDK_BACKEND=x11`, private `XDG_RUNTIME_DIR`, shim BROWSER, no WAYLAND_DISPLAY; `ctl stop` → 0, the run → 143. SIGINT → 130. After every run: no process with the run's env or state dir, no Xvfb of ours, port 7520 free, `current.json` gone, `node.pid` gone, `session.json` `exitCode` set, `external-urls.log` present (empty). Refusals, exit 2, nothing started: `--port 7510`, `--port 7509`, `RADICA_HARNESS_PORT=7510`, outside the dev shell "missing xdotool, xwininfo: run inside `nix develop` …", a second `run` while one is active ("another harness run is active (pid …)"); `ctl shot C` → 2, `ctl` with no run → 1. Found: the harness gives the apps no audio device (by design), so a call fails with "Could not open the microphone: … snd_pcm_open … Host is down (112)"; `ALSA_CONFIG_PATH=<file with pcm.!default { type null }>` passes through and fixes it (documented in `ui/testnet/e2e/two-users.mjs`). Permanent e2e scripts: `ui/testnet/e2e/{lib,signin-alice,two-users,close-b}.mjs`. README (Local testnet: headless + B), CHANGELOG.

## Status
🟢 DONE (2026-12-13)
