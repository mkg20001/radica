# TASK-114: the desktop app brings back launch-time storage on every in-app reload (Sign Out does not stick)

## Reality check (2026-12-15)
Confirmed in the code; reproduced by the TASK-113 tester (test-2, headless harness, 3 times): a harness run after
`e2e-signin` (no `--fresh`) starts A with Alice's stored session, and `lib.mjs` `signOut(h, "A")` times out on "guest
banner after signing out Alice/Bob (testnet)" after 90 s. A session signed in during the same run signs out fine.

Why, step by step:
1. `apps/desktop/src/web.rs` `run_with_mode` (~822) reads `paths.storage` once (`initial_storage_blob`) and formats it
   as a JS string literal into `native_storage_script`, registered once with
   `with_initialization_script_for_main_only(..., false)` (every frame, every document). wry 0.57.4 (`apps/Cargo.lock`)
   has no public API to change or remove an initialization script after `build()` (checked in the crate source:
   `webkitgtk::init` adds a `UserScript` to the `UserContentManager`; WebView2 `AddScriptToExecuteOnDocumentCreated`;
   no update call in `lib.rs`).
2. The script keeps the blob in a closure variable `initial`; `setAll(json)` sets `initial = json` and sends
   `storage:` + json, which the IPC handler writes to disk (`is_radica_url` origin, `<= MAX_STORAGE_BYTES`,
   `write_storage_atomic`). So the file is current, and the current document's `getAll()` is current, but `initial`
   dies with the document. Every new document (Sign Out's `restart()` = `goTo(linkBase())` = the shell's `navigate`;
   any other shell navigation back to Radica) runs the script again with the launch-time literal.
3. `ui/src/storage.ts` `SafeStorage` constructor hydrates in this order: `window.name` -> `#auth_state=` (ignored when
   `__radicaNative.getAll` exists, `hydrateFromHashString`) -> native `getAll()` **last**, and each layer only
   `mem.set`s the keys it has (native overwrites). localStorage throws in the sandboxed frame and is not used.
4. Why `window.name` did not save Sign Out, although TASK-112 measured that it survives the shell's `navigate`:
   - `radica_session`, `radica_ed25519_seed`, `radica_signin_pending`, `radica_viso_epriv` are **sensitive**
     (`storageKeys.ts`): `syncPersistence` never writes them to `window.name` and `hydrateFromWindowName` refuses
     them. `window.name` cannot carry a session, nor the fact that it was removed.
   - A removal is only an absent key; no layer deletes. The native layer then re-adds the launch-time
     `radica_session`, so `whoiam` restores the persona (the node-side `local-seed` / `viso-session` cleared by
     `signOut()` do not matter: page storage already has the session).
   - Non-sensitive keys *are* in the newer `window.name`, but the native layer runs last and overwrites them with
     the launch values: that is the "settings revert after a reload" half of the bug.
   So a page-side fix that prefers `window.name` (option d below) cannot fix Sign Out or a persona switch (B: Bob ->
   Carol needs the new, sensitive `radica_session` to survive the reload).
5. Not affected: Android (`NativeStorage.getAll` reads a live `volatile` cache), the terminal chat (`node-bridge.ts`,
   one process), the call window (own `WebContext`, no `__radicaNative`), a full app restart (reads the file).
6. Side effect on TASK-112 (branch `feat/fedlink-autostart`, PR #546, not merged): its fedlink e2e phase 6b and
   `--drop-storage` rely on this bug ("a reload inside a running app gets the launch-time blob"). See the Plan.

Spec status: still true, nothing shipped (`ui/src/updates.ts`, `git log` have no fix). No product decision needed.

## Context & Goal
Found by TASK-113 test-2 (2026-12-15, headless harness, reproduced 3×): with a stored session at launch, Sign Out
signs the same persona straight back in. `apps/desktop/src/web.rs` (~822) reads the storage file once at launch
(`initial_storage_blob`) and bakes it into `native_storage_script`, an initialization script that runs on every
navigation of the main webview. Writes go to disk (`storage:` IPC, `write_storage_atomic`), but a page reload inside
the running app (Sign Out's `restart()`, the shell navigating back to Radica) gets the launch-time copy from
`__radicaNative.getAll()`, so anything changed since launch (the removed session, settings, the TASK-112 fedlink cache)
comes back as it was at launch.

Goal: a page load inside the running app sees the storage as last written, not as it was at launch.

## Requirements
- Every main-webview page load gets the latest storage the page wrote (or the file's current content).
- No regression for the first load, the call window, the testnet/instance profiles, `MAX_STORAGE_BYTES`, or the
  sandboxed page's origin checks (`is_radica_url`).
- Rust unit tests where the logic is testable; a harness e2e: with a stored session, Sign Out reaches the guest state
  and stays there (used by TASK-113's persona switch, `ui/testnet/e2e/lib.mjs` `signOut`).
- CHANGELOG fix entry, updates entry (users saw Sign Out "not working" in the desktop app).

## Status
🟡 IN_PROGRESS

## Plan

### Mechanism: live storage read (option a)
The init script stays static; its `getAll()` asks the host for the file's current content on its first call in each
document, synchronously, and falls back to the launch-time literal if that fails.

- **Host route** (main webview only): `{BUNDLED_ORIGIN}__radica/storage?k=<token>` (`radica://localhost/...`,
  `https://radica.localhost/...` on Windows). The main webview's `radica` handler first asks a new pure function
  `storage_response(uri, token, storage_path) -> Option<Response>`: `None` for any other path (then
  `bundled_response` as today); for this exact path, `200` with the storage file read **now**
  (`Content-Type: application/json`, `Cache-Control: no-store`, `Access-Control-Allow-Origin: *`) when `k` equals the
  token, else `404` with an empty body (wrong/missing token, no storage path, no file). The call window's handler stays
  plain `bundled_response`, so it never serves storage.
- **Token**: `storage_token()`, 16 bytes from `getrandom` (already a dependency, `rtc_node.rs`) as 32 lowercase hex,
  made once per process in `run_with_mode`. It exists only in the init script text (pages cannot read a user script's
  source) and in the closure of frames that pass the `storage_regex` guard; frames that fail the guard return before
  anything is defined. The `Origin` header cannot be the check: Radica's sandboxed frame sends `null`, like any other
  sandboxed page (Viso).
- **CORS on Linux**: the sandboxed frame (opaque origin, `http://127.0.0.1:<port>`) reaching `radica://` is a
  cross-origin, non-HTTP request; WebKitGTK only allows it for a scheme marked CORS-enabled. After `build_gtk`, call
  `webview.webview().context()...security_manager().register_uri_scheme_as_cors_enabled("radica")` (webkit2gtk 2.0.2,
  `v2_38`, already a Linux dependency for `use_mock_capture`). Bundled files keep no ACAO header, so they stay
  unreadable cross-origin. Windows: `https://radica.localhost` plus ACAO `*` is plain CORS (wry's filter covers frames,
  `REQUEST_SOURCE_KINDS_ALL`). macOS: WKWebView has no public CORS registration for custom schemes, so expect the XHR
  to fail there and fall back to today's behaviour (unverified, no Mac harness; a known gap, not a regression).
- **Script** (`native_storage_script(initial_blob, token, mode, target)`): `var fresh = false;`
  `getAll`: if `!fresh`, set `fresh = true`, `new XMLHttpRequest()`, `open("GET", url, false)`, `send(null)`,
  `if (status === 200) initial = responseText` in a `try`; return `initial`. `setAll` also sets `fresh = true`.
  Lazy: a frame that never calls `getAll` makes no request. The bundled page (Open without Freenet) is same-origin
  and works on every platform.
- **Why the file, not an `Arc<Mutex<String>>`**: no new shared state, and Radica + Radica Messenger share
  `storage.json` (CONTEXT, Messenger mode), so a reload sees the other app's writes as a restart would. The `storage:`
  IPC handler writes the file synchronously on the same GTK main thread that serves the scheme request, so a write
  handled before the request is visible. Reading up to 8 MB once per page load is negligible.
- **Ordering of the last write vs the next read**: `restart()` (`ui/src/whoiam.ts`) calls `safeStorage.flush()`
  before `goTo`. The flush's `storage:` message goes frame -> `parent.postMessage` -> top relay -> `window.ipc`, the
  navigate request is a later `parent.postMessage` to the same window, so the host has the write before the shell
  starts navigating; the new document's XHR comes after the node has served the new page. Navigations the page does
  not start (coming back from Viso, top-level) keep today's best-effort `pagehide` flush (writes from the last second
  may be lost if the top document dies too; not a regression).

### Options rejected
- (b) re-create / update the init script: wry 0.57.4 has no API for it after `build()`. Per platform: GTK
  `UserContentManager::remove_script` + `add_script`, WebView2 `RemoveScriptToExecuteOnDocumentCreated(id)`, macOS only
  `removeAllUserScripts` (also removes wry's own IPC script). Three code paths, macOS not cleanly possible, and a
  multi-MB script re-added per write burst. Kept as the Linux fallback if core-1's spike fails.
- (c) `evaluate_script` on navigation: it runs in the top (shell) document, not in Radica's sandboxed iframe, races
  with page scripts, and the shell cannot hand data synchronously to an opaque-origin frame.
- (d) page-side, prefer a newer `window.name`: cannot carry sensitive keys (Reality check 4), so Sign Out and persona
  switches stay broken; it only fixes the non-sensitive half.
- (e) rebuild the main WebView on a page-requested reload: public API only, but a large refactor of `run_with_mode`
  and it misses reloads the shell starts.

### Files touched
- `apps/desktop/src/web.rs` [core]: `storage_token`, `storage_response`, route in the main handler, CORS registration
  (Linux), `native_storage_script` signature + lazy `getAll`; Rust tests in its `#[cfg(test)] mod` (existing
  `native_storage_script` tests follow the new signature).
- `ui/src/whoiam.ts` [core]: `restart()` flushes `safeStorage` first.
- `ui/src/updates.ts` [ui].
- `ui/tests/whoiam.test.ts`, `ui/testnet/e2e/signout-reload.mjs` (new), `ui/scripts/ci-e2e-lib.mjs`,
  `ui/tests/ciE2e.test.ts`, `CHANGELOG.md` [test].
- `CONTEXT.md` (architect, done): **Live storage read**, Native storage bridge bullet.
- No `#guide-modal` change (a fix, no new capability), no README change.

### Data / wire
No signed message, contract or blob format change: the storage file and `storage:` IPC are unchanged, and `getAll()`
keeps its signature. An older UI bundle with this host just gets fresh data; this UI with an older host only adds a
flush. Nothing for `legacy.ts`. Profiles: the route reads `paths.storage` as today (`storage{suffix}.json` under
`target.data_root`: `storage-testnet.json` per testnet instance profile, so A and B each read their own).
`MAX_STORAGE_BYTES` stays the write limit; the route serves the file as the launch read does.

### Moderation (AGENTS.md, 3 layers)
Not applicable: no user-generated content is created, published or displayed; storage plumbing only. Existing
moderation state (`radica_hidden_users`, blocklists) now survives in-app reloads instead of reverting.

### Interactions
- **TASK-113** (this branch): test-3 / test-4 (`e2e-call-first-contact`, B Bob -> Carol -> Bob in runs launched with a
  stored session) are blocked on this task; `lib.mjs` `signOut` / `signInViaMock` need no change.
- **TASK-112** (`feat/fedlink-autostart`, PR #546, not merged): fedlink.mjs phase 6b's clean reload relies on the bug
  (CONTEXT `--drop-storage`: "a reload inside a running app gets the launch-time blob back"). After this fix the
  reload reads the live file, which holds `radica_fedlink_*` written during the run, so `--drop-storage` alone no
  longer makes 6b clean. Whichever merges second: 6b must also strip the keys from the native store in the same
  evaluation as the `window.name` strip (`__radicaNative.setAll(JSON.stringify(<getAll() minus radica_fedlink_*>))`,
  then shadow `__radicaNative.setAll` with a no-op on the old page so its `pagehide` flush cannot put them back), and
  the CONTEXT `--drop-storage` sentence must say it only shapes the first load.

### Risks
- WebKitGTK refusing a synchronous load on a custom scheme, or the CORS registration not applying to a sandboxed
  frame: core-1 starts with a harness spike; if it fails, stop and note it here (fallback: Linux-only (b)).
- A sync XHR blocks the frame's main thread once per load (local, a few ms for MB-sized blobs).
- Windows / macOS unverified (no harness there); failure there means today's behaviour, never worse.
- The token is the only guard on a route that returns secrets: never log the URL, never put it in `post_to_frames`
  or any page-visible place outside the guarded closure.

## Tasks
- [ ] [core] core-1: `apps/desktop/src/web.rs`: first a spike in the harness (`npm run app:testnet-headless`, own port,
  never 7509/7510): sync XHR from Radica's sandboxed frame to `radica://localhost/__radica/storage` with the CORS
  registration; if refused, stop and write a `> fail:` note here. Then `storage_token()`, `storage_response(uri,
  token, path)`, the route in the main webview's `radica` handler only (call window unchanged),
  `register_uri_scheme_as_cors_enabled("radica")` after `build_gtk`, `native_storage_script(initial, token, mode,
  target)` with the lazy sync `getAll` (fallback to the literal) and `fresh = true` in `setAll`. Rust tests in the
  `#[cfg(test)] mod`: right token + file -> 200, body = file, `no-store`, ACAO `*`, JSON type; wrong / missing token,
  no path, no file -> 404 empty; other paths and `/__radica/storage/x` -> `None`; `bundled_response("/__radica/
  storage")` is 404 (call window); token is 32 lowercase hex and differs per call; the script holds the route URL
  with the token and `open("GET", ..., false)`, still holds the initial literal; existing script tests updated.
  `cargo test -p radica-desktop`, `cargo clippy -p radica-desktop`.
  > fail (2026-12-15, builder, spike in the headless harness, port 7610, `--no-fedlink`, built with the route, the
  > token, `register_uri_scheme_as_cors_enabled("radica")` and the lazy sync `getAll`): the live read never reaches
  > the host. In Radica's frame `new XMLHttpRequest()` + `open("GET", "radica://localhost/__radica/storage?k=…",
  > false)` throws `NetworkError` (with the right token and a wrong one, and for `radica://localhost/index.html`), and a
  > `securitypolicyviolation` event reports `connect-src radica://localhost/__radica/storage?k=wrong`. Cause: the
  > node's gateway serves the sandboxed frame (`?__sandbox=1`) with `Content-Security-Policy: sandbox …; default-src
  > http://127.0.0.1:<port> 'unsafe-inline' 'unsafe-eval' blob: data:; connect-src http://127.0.0.1:<port> blob:
  > data:` (the shell page: `connect-src 'self' ws: wss:`). CORS is not the blocker; the CSP is the node's, not ours,
  > and the same on every platform (Windows' `https://radica.localhost` is not in `connect-src` either), so option (a)
  > cannot work anywhere. End-to-end: a key written with `setAll` was absent after the in-app `navigate` reload
  > (launch-time literal came back). The core-1 code was not committed (kept as a patch outside the repo).
  > Fallbacks for the architect:
  > (b') Linux: stop handing the bridge to wry's `with_initialization_script_for_main_only`; after `build_gtk`, add
  > it ourselves as a `webkit2gtk::UserScript` (all frames, document start) to `webview.webview().user_content_manager()`
  > and keep the handle; the `storage:` IPC handler, after `write_storage_atomic`, does `remove_script(&old)` +
  > `add_script(&new)` with the new blob (only the next document sees it, which is what we want; wry's own IPC script
  > is untouched because we never call `remove_all_scripts`). Windows the same through webview2-com
  > (`AddScriptToExecuteOnDocumentCreated` / `RemoveScriptToExecuteOnDocumentCreated(id)` on `controller().CoreWebView2()`);
  > macOS keeps today's behaviour. Cost: re-adding a multi-MB script per flush (debounced by `SafeStorage.SYNC_DELAY_MS`).
  > (g) cross-platform, async: the page asks the host for the current blob over IPC (`storage:get`) and `main.ts`
  > waits for the answer before `SafeStorage` hydrates; the top relay hands it only to the iframe whose `src` passes
  > `storage_regex` (never `post_to_frames`). Larger UI change (boot becomes async on the native bridge).
- [x] [core] core-2: `ui/src/whoiam.ts`: `restart()` calls `safeStorage.flush()` before `goTo(linkBase())`, with a
  one-line comment (the next document reads the host's file, TASK-114).
  > done (builder): `restart()` flushes `safeStorage` before `goTo(linkBase())`; useful with any fallback above.
- [x] [ui] ui-1: `ui/src/updates.ts`: entry 2026-12-15 at the top: **Fixed: Sign Out in the desktop app now sticks**:
  in Radica Desktop and Radica Messenger, signing out (or switching persona) no longer signs you straight back in, and
  settings changed during a session no longer revert after the app reloads its page. Nothing to do.
- [ ] [test] test-1 (after: core-2): `ui/tests/whoiam.test.ts`: with a stub `__radicaNative` (spy `setAll`) and a stub
  `window` / `parent.postMessage`, `safeStorage.removeItem(...)` then `restart()`: `setAll` is called (without the
  removed key) before the `navigate` post; with nothing pending, `restart()` posts `navigate` and does not call
  `setAll`.
- [ ] [test] test-2 (after: core-1, core-2): `ui/testnet/e2e/signout-reload.mjs` (header comment with the command, run
  after `e2e-signin`, no `--fresh`, `--no-fedlink`): `skip` unless A launched signed in as Alice; check
  `getAll()` holds `radica_session`; `signOut(h, "A")` (lib.mjs) reaches the guest banner; reload in-app the way
  `restart()` does (`parent.postMessage({__freenet_shell__: true, type: "navigate", href: h.urls.radica}, "*")`);
  for 30 s: still guest (`signedInName` null, `#guest-signin-btn` visible) and `getAll()` has no `radica_session`
  (fails on today's code); then `signInViaMock(h, "A", "Alice (testnet)")`, reload the same way, still Alice (a new
  session sticks too; leaves A as later steps expect). Screenshots at each state.
- [ ] [test] test-3 (after: test-2): `ui/scripts/ci-e2e-lib.mjs`: required step `e2e-signout` right after `e2e-signin`
  (`HEADLESS_NO_FEDLINK`, no `--fresh`, ~15 min, `needs` like `e2e-signin`); `ui/tests/ciE2e.test.ts` expectations
  (order, required list, script path).
- [ ] [test] test-4 (after: all): `cargo test -p radica-desktop`, `npm test`, `npm run build`; the e2e alone and via
  `npm run ci:e2e -- --only e2e-signin,e2e-signout,e2e-two-users` with your own `RADICA_HARNESS_PORT`; AGENTS.md
  rules; `CHANGELOG.md` FIX entry (5.9.0 block); under TASK-113 test-2's blocker note add "> fixed by TASK-114"; in
  the PR description, the TASK-112 6b interaction from the Plan; close this spec and its `ISSUES.md` row.
