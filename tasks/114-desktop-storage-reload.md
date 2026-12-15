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
🟢 DONE (2026-12-15)

## Plan

> Rev 1, kept for history. Its mechanism (option a) failed in core-1's spike (node CSP, see the fail note) and is
> **superseded by `## Plan (rev 2)`** below. "Options rejected", "Data / wire", "Moderation" and "Interactions"
> still apply except where rev 2 says otherwise.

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

## Plan (rev 2)

Maintainer decision (2026-12-15): replace core-1's live read with an **IPC read on all platforms**: when the page loads,
it asks the desktop host for the current storage over the IPC relay that is already there, and waits for the answer
before anything reads storage. One request/response pair, nothing else new.

### What the code does today (checked 2026-12-15, HEAD f3bfc728)
- **IPC is top-frame only on all three platforms.** wry 0.57.4 injects `window.ipc` with `for_main_only = true`
  (`webkitgtk/mod.rs:352`, `wkwebview/mod.rs:695`) and WebView2's `window.chrome.webview` exists only in the top
  document (`webview2/mod.rs:1002`). Radica's sandboxed frame reaches the host through the relay in
  `native_storage_script`: frame `sendIpc` -> `parent.postMessage({__radica_ipc__, msg}, "*")` -> top listener
  (only `ev.source` equal to a direct `<iframe>` child's `contentWindow`) -> `window.ipc.postMessage`. The bundled
  page (Open without Freenet) is itself top and calls `window.ipc` directly. The IPC handler's `req.uri()` is the
  **top** document's URL, checked with `is_radica_url`.
- **Host -> page today**: `webview.evaluate_script(post_to_frames(...))` in the top document, which posts to the top
  and to **every** direct iframe with `"*"` (`post_rtc_to_page`, `post_call_to_page`, voice, mesh), guarded only by
  `webview.url()` being Radica. Fine for call/rtc events; **not** for secrets. The reply below never uses it.
- **Who already sees the blob**: the init script runs in every document whose `location.href` passes
  `storage_regex()` (`target.rs:218`). The node's shell page (top, `/v1/contract/web/<key>/`) passes it too, so the
  shell document already holds the launch-time blob in its own `__radicaNative.getAll()` today. Replying through
  the top document adds no reader that does not already have the secrets. Radica's frame is a direct child of the
  shell; the shell sets `iframe.src` itself (`shell_bridge.js`, freenet 0.2.171, also on a same-contract
  `navigate`, which reloads the frame in place without reloading the top).
- **Wire hazard**: the IPC handler treats any body starting with `storage:` as a blob to **write**. A request named
  `storage:get` would make an older or newer host overwrite `storage.json` with `get`. The request must not start
  with `storage:`; it is `storage-read` (an older host ignores unknown bodies).
- **Page side**: `ui/src/storage.ts` builds `export const safeStorage = new SafeStorage()` at module evaluation;
  the constructor hydrates window.name -> hash -> `__radicaNative.getAll()` synchronously. 31 modules import
  `./storage.ts` and `main.ts` (9 300 lines of top-level code) reads it all over its body, so making
  `getItem` async is out of the question. `storage.ts` imports only `platformBridge.ts` and `storageKeys.ts` (no
  cycle). Entries: `index.html` -> `main.ts` (Radica and Radica Messenger, same bundle), `call.html` ->
  `callWindow.ts` (no `__radicaNative`), terminal chat `ui/cli/node-bridge.ts` (own synchronous bridge, esbuild
  `format: "esm"`, `target: "node22"`). Vite builds with `target: "esnext"`, so top-level `await` is allowed.

### Mechanism
**Host (Rust, `apps/desktop/src/web.rs`)**
1. IPC handler: a new branch for the exact body `storage-read`, placed **before** the `storage:` write branch, only
   if `is_radica_url(&origin_uri)`: `proxy.send_event(Ui::StorageRead)` (a new `Ui` variant; the handler has no
   `WebView` handle). Factor the storage decisions into a pure, testable `storage_ipc(origin, body) ->
   Option<StorageIpc>` (`Write(&str)` when `storage:` + radica origin + `<= MAX_STORAGE_BYTES`, `Read` for
   `storage-read` + radica origin, else `None`), like `rtc_ipc`; the handler uses it for both branches.
2. Event loop, `Ui::StorageRead`: only if `webview.url()` is Radica (as `post_call_to_page`), read the file **now**
   with `read_storage_now(path: Option<&Path>) -> Option<String>` (no path or `NotFound` -> `Some("")`, as the
   launch read; other I/O error -> `None`, `eprintln!` it without content) and run
   `webview.evaluate_script(&storage_reply_script(reply))` where `storage_reply_script(Option<&str>)` is
   `window.__radicaStorageReply&&window.__radicaStorageReply(<JSON string literal | null>);`. The main `webview`
   only; the call window never gets it. Needs a clone of `paths.storage` for the event loop (the IPC closure moves
   its own).
3. Ordering: the IPC handler writes `storage:` blobs synchronously on the main thread; a `storage-read` that arrives
   later is answered from the event loop after it, so the reply holds every write the host received first (core-2's
   flush in `restart()` precedes the `navigate`). Reading the file rather than a host cache keeps Radica + Radica
   Messenger (shared `storage.json`) in step, as rev 1 argued.

**Init script (`native_storage_script`, same file)**
4. Top relay (top document only, inside the guarded closure): `var storageWaiters = [];`. When the relayed message is
   exactly `storage-read`, it is accepted only if the matching `<iframe>`'s `src` passes the same regex as the guard
   (`regex.test(String(frame.src || ""))`); then `ev.source` is pushed to `storageWaiters` and the message goes to
   `window.ipc` as today. Other relayed messages are unchanged.
5. `Object.defineProperty(window, "__radicaStorageReply", { value: fn, writable: false, configurable: false })`
   in the top document (defined at document start, before the shell's scripts). `fn(json)`: take and clear
   `storageWaiters`; for each waiter that is still the `contentWindow` of a direct `<iframe>` whose `src` passes the
   regex, or is the top `window` itself (bundled page), `w.postMessage({ __radica_storage__: true, json }, "*")`.
   Never `post_to_frames`. `json` is a string or `null`.
6. Every guarded document: `var wrote = false, loading = null;` `setAll` sets `wrote = true` as well.
   New bridge method `loadAll(): Promise<boolean>`, memoised per document: if top, push `window` to
   `storageWaiters` and `window.ipc.postMessage("storage-read")`; else `sendIpc("storage-read")`. A one-shot
   `message` listener accepts `d.__radica_storage__ === true` only from `ev.source === window.parent` (frame) or
   `window` (top); `typeof d.json === "string"` -> `if (!wrote) initial = d.json`, resolve `true`; `null` -> resolve
   `false` (keep the launch copy). No timeout here (the page owns it, testable). The shell page never calls
   `loadAll`, so it never requests.

**Page (`ui/src/platformBridge.ts`, `ui/src/storage.ts`)**
7. `RadicaNativeBridge.loadAll?: () => Promise<boolean>`, doc comment: desktop only; resolves once `getAll()`
   returns the host's current file (`true`) or the launch copy stays (`false`).
8. `storage.ts`: exported `NATIVE_STORAGE_WAIT_MS = 1500` and
   `waitForNativeStorage(bridge, ms = NATIVE_STORAGE_WAIT_MS, warn = console.warn): Promise<"fresh" | "launch" |
   "none">`: no `loadAll` -> `"none"` immediately (browser, Android, terminal chat, call window, an older desktop
   host: never a delay); else race `loadAll()` against a timer: `true` -> `"fresh"`; `false`, a throw/rejection or
   the timeout -> `"launch"` with one `warn("[storage] desktop host did not answer ...; using the launch copy")`.
   Clear the timer either way.
9. Just above `export const safeStorage = new SafeStorage();`: a top-level
   `const bridge = nativeBridge(); if (bridge?.loadAll) await waitForNativeStorage(bridge);`. ES module semantics
   then hold back every module that imports `storage.ts`, directly or not (all 31, `main.ts` included), until the
   answer is in, and the constructor's existing native hydration (last, overwrites) reads the fresh blob. No
   "replace" logic in TS and no change to the hydration order: the new document has read nothing before.

### Early storage reads before the await (enumerated)
Nothing that reads page storage can run before the wait, because the wait sits inside `storage.ts` itself:
- Every module-level read goes through `safeStorage` (`calls.ts:318`, `debugInfo.ts:21`, `fediGlue.ts:104`,
  `fedlinkConfig.ts:186`, `main.ts:430/635/641` are lazy arrows; the eager ones are module bodies:
  `durable.ts:274` `createDurable(safeStorage, …)`, `freenet.ts:3912` `new FreenetClient()`, `freenet.ts:153`
  alias, and `main.ts`'s whole top level). All import `storage.ts`, so all evaluate after it.
- Direct `__radicaNative.getAll()` callers outside `storage.ts`: none (grep). `testnetConfig.ts:29` reads only
  `__radicaNative.testnetInstance` (not storage, static in the script).
- `window.name` readers outside `storage.ts`: none.
- Inline scripts in `index.html`: none (only the `main.ts` module tag); `style.css` is a `<link>`, unaffected.
- Modules that do not import `storage.ts` (fonts, CSS, pure helpers) may evaluate before the await; by
  construction they cannot read page storage.
- Outside the page: `call.html` and the terminal chat have no `loadAll` -> no await taken. Android: no `loadAll`.
- Not storage, but delayed by the wait: `message` listeners installed by `main.ts` (call/rtc/mesh events). The host
  only sends those on events, and the page is already "not ready" for them during module load today.

### Latency
Lazy request (sent when `storage.ts` evaluates, after the main chunk downloaded): frame postMessage -> top relay ->
IPC -> one event-loop hop -> file read (MAX_STORAGE_BYTES 8 MB) -> `evaluate_script` of the literal -> postMessage
to the frame. Expected a few ms for a normal store, tens of ms for a multi-MB one; core-4 logs it once with
`console.debug("[storage] host answered in N ms")` and the builder quotes the harness number in its done note.
Worst case when the host never answers: 1500 ms then the launch copy (today's behaviour).

### Security (the reply is the whole store, secrets included)
- Request accepted only from the top document's Radica URL (`is_radica_url`, as `storage:` writes) and, from a
  frame, only via a direct `<iframe>` of the top whose `src` passes `storage_regex` (writes only check "direct
  iframe": reads are stricter). Answered only while `webview.url()` is Radica.
- Delivered only to the requesting windows (re-checked at reply time), never to `post_to_frames`, never to nested
  frames inside Radica, never to the call window (its own WebView, no `__radicaNative`, IPC takes `cw:` only).
- `__radicaStorageReply` is non-writable and non-configurable from document start; it exists only in a top
  document that passed the guard (the shell, which already holds the launch blob, or the bundled page).
- The frame accepts a reply only from its parent (or itself as top), only while `loadAll` is pending, once.
- Never log the blob, in Rust or JS (lengths and timings only).

### Data / wire
- New IPC body `storage-read` (page -> host) and the reply call `__radicaStorageReply(json|null)` -> `{
  __radica_storage__: true, json }` (top -> frame). No storage file, `storage:` write, contract or signed-message
  change; nothing for `legacy.ts`.
- Mixed versions (the UI comes from the contract, the app is installed separately): new UI + older host: no
  `loadAll`, no wait, today's behaviour. Older UI + new host: never calls `loadAll`, today's behaviour. New UI + new
  host: fixed. `storage-read` never starts with `storage:`, so no host version writes it to disk.

### Moderation (AGENTS.md, 3 layers)
Not applicable, as in rev 1: storage plumbing only, no user-generated content.

### Files touched (rev 2)
- `apps/desktop/src/web.rs` [core-3]: `Ui::StorageRead`, `storage_ipc`, `read_storage_now`, `storage_reply_script`,
  the event-loop arm, `native_storage_script` (relay waiters, `__radicaStorageReply`, `loadAll`, `wrote`); tests in
  its `#[cfg(test)] mod`. Rev 1's patch (`task114-core1-liveread.patch`) is not reusable beyond the shape of its
  script-string tests; drop its route/token/CORS parts.
- `ui/src/platformBridge.ts`, `ui/src/storage.ts` [core-4].
- `ui/tests/storage.test.ts`, `ui/tests/whoiam.test.ts`, `ui/testnet/e2e/signout-reload.mjs`,
  `ui/scripts/ci-e2e-lib.mjs`, `ui/tests/ciE2e.test.ts`, `CHANGELOG.md` [test].
- `CONTEXT.md` (architect, done in this revision): **Live storage read** rewritten for the IPC read.
- No `[ui]` work left: ui-1's updates entry describes the user-visible fix and stays true. No `#guide-modal`, no README.

### Risks
- Top-level `await` in `storage.ts`: needs `esnext` output (Vite: yes; `cli/build.mjs` esm/node22: yes) and no import
  cycle through `storage.ts` (none today; in a future cycle a module could run before `safeStorage` exists: core-4 adds a comment).
- The relay's `iframe.src` check depends on the shell's `src` form (absolute after the DOM resolves it, host
  `127.0.0.1` or `localhost`, both in the regex). If it does not match in the harness, every desktop load waits
  1500 ms and keeps today's bug: core-3 checks it in the harness first and notes the real `src`.
- A host that answers after the timeout: the late reply is ignored by `storage.ts` (already hydrated); the page's
  next `setAll` writes its launch-based state back, i.e. today's behaviour, logged.
- Windows and macOS: same JS path and wry IPC as Linux, no platform code; unverified without a harness there.
- TASK-112 6b interaction from rev 1 still applies (an in-app reload now reads the file).

## Tasks
- [x] [core] core-1 **SUPERSEDED (2026-12-15), not built: replaced by core-3 / core-4 (Plan rev 2). Do not take.**
  Original text: `apps/desktop/src/web.rs`: first a spike in the harness (`npm run app:testnet-headless`, own port,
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
- [x] [core] core-3 (Plan rev 2, host): `apps/desktop/src/web.rs` only. First, in the harness
  (`npm run app:testnet-headless`, own `RADICA_HARNESS_PORT`, never 7509/7510 or `.testnet/`), log once what the top
  relay sees as Radica's `iframe.src` and confirm it passes `storage_regex()`; if not, stop and write a `> fail:` note.
  Then: `Ui::StorageRead`; `storage_ipc(origin, body) -> Option<StorageIpc>` (`Write` / `Read`, used by the IPC
  handler, `storage-read` matched before the `storage:` write); `read_storage_now(Option<&Path>) -> Option<String>`;
  `storage_reply_script(Option<&str>)`; the event-loop arm (only while `webview.url()` is Radica, main webview only);
  `native_storage_script`: relay `storageWaiters` with the `src` check on request and on reply,
  `__radicaStorageReply` (non-writable, non-configurable, top only), `loadAll()` (memoised, top-self case for the
  bundled page, one-shot listener from `window.parent` / `window`, `null` -> `false`), `wrote` set by `setAll`.
  Rust tests in the `#[cfg(test)] mod`: `storage_ipc` (radica origin + `storage-read` -> `Read`; `storage:{..}` ->
  `Write`; `storage-read` is never a `Write`; non-radica origin -> `None` for both; oversized blob -> `None`);
  `read_storage_now` (file -> content; no path / missing file -> `""`; a directory as path -> `None`);
  `storage_reply_script` (JSON-escaped literal incl. quotes, `</script>` and U+2028; `None` -> `null`; guarded by
  `window.__radicaStorageReply&&`); script: holds `loadAll`, `"storage-read"`, `__radicaStorageReply` with
  `writable: false`, `__radica_storage__`, the regex `src` check, never `post_to_frames`, still the initial literal;
  existing script tests still pass. `cargo test -p radica-desktop`, `cargo clippy -p radica-desktop`. Done note: the
  real `iframe.src`, and the harness round-trip time from core-4's debug line if core-4 is in.
  > done (builder, 2026-12-15): harness (port 7610, `--no-fedlink`, A launched signed in as Alice): the top relay
  > sees Radica's `iframe.src` as `http://127.0.0.1:7610/v1/contract/web/<key>/?__sandbox=1` (absolute, `127.0.0.1`),
  > which passes `storage_regex()`. With this host, from the frame (core-4 not in): `setAll` a spike key, in-app
  > `navigate`, `await __radicaNative.loadAll()` -> `true` and `getAll()` has the key; then remove `radica_session`
  > and the spike key, `navigate`, `loadAll()` -> `true`, both gone in `getAll()` and on disk. The top-self path
  > (`loadAll()` in the shell document, as the bundled page does) -> `true`; `loadAll()` is memoised (same promise).
  > Round trip from `loadAll()` to resolve, in an already-loaded document, 21 KB store: 112-139 ms (not the few ms
  > the Plan expected; core-4's debug line will show the boot-time number). The `#auth_state=` hash was printed once
  > in a local scratch log by the proof script (redacted, nothing committed); the harness storage file was restored
  > from a copy taken before the run (spike key gone, Alice's session back).
  > Done: `Ui::StorageRead`, `STORAGE_READ`, `StorageIpc` + `storage_ipc` (handler arm for `storage-read` and
  > `storage:` together), `read_storage_now`, `js_string_literal`, `storage_reply_script`, the event-loop arm,
  > `native_storage_script` (`radicaSrc` / `frameOf`, `storageWaiters`, `__radicaStorageReply`, `loadAll`, `wrote`).
  > Contract unchanged. Known limit: the reply goes with `postMessage(…, "*")` (Radica's frame has an opaque origin,
  > no other target works); the `src` re-check at reply time cannot see a frame that navigated itself away without
  > the shell changing `src` (Radica never does that).
- [x] [core] core-4 (Plan rev 2, page): `ui/src/platformBridge.ts`: `loadAll?: () => Promise<boolean>` with its doc
  comment. `ui/src/storage.ts`: `NATIVE_STORAGE_WAIT_MS = 1500`, exported
  `waitForNativeStorage(bridge, ms, warn)` (`"none"` / `"fresh"` / `"launch"`, timer cleared, one warn on fallback,
  `console.debug` of the round-trip ms on `"fresh"`, never the blob), and the top-level
  `if (bridge?.loadAll) await waitForNativeStorage(bridge)` right above `export const safeStorage`, with a comment
  (why it is top-level: every importer waits; keep `storage.ts` out of import cycles). No other file. `npm run build`
  must pass (top-level await in the bundle) and `npm run cli:build` too.
  > done (builder): `loadAll?` on `RadicaNativeBridge`; `NATIVE_STORAGE_WAIT_MS`, `waitForNativeStorage(bridge, ms,
  > warn)` and the top-level await (block-scoped `bridge`) in `storage.ts`. Warn texts: `within <ms> ms` (timeout),
  > `(declined)` (`false`), `(request failed)` (throw/reject). `tsc`, `npm test` (1631 pass), `npm run build`
  > (await kept in the `storage-*.js` chunk) and `npm run cli:build` pass. Harness round-trip time: not measured
  > here (needs core-3); core-3's done note quotes the `[storage] host answered in N ms` line.
- [x] [test] test-1 (after: core-2): `ui/tests/whoiam.test.ts`: with a stub `__radicaNative` (spy `setAll`) and a stub
  `window` / `parent.postMessage`, `safeStorage.removeItem(...)` then `restart()`: `setAll` is called (without the
  removed key) before the `navigate` post; with nothing pending, `restart()` posts `navigate` and does not call
  `setAll`.
  > done (tester, 2026-12-15): 3 tests in `ui/tests/whoiam.test.ts` (`whoiam / restart: …`): a removal then
  > `restart()` -> `setAll` (blob without `radica_session`, other keys kept) strictly before the one `navigate` post
  > (to `linkBase()`, target `"*"` from the opaque origin); nothing pending -> only the `navigate` post; two restarts
  > in a row -> one `setAll`, two navigates. The first and third fail against the pre-core-2 `whoiam.ts` (checked).
- [x] [test] test-5 (after: core-4): `ui/tests/storage.test.ts`, `waitForNativeStorage`: no bridge / no `loadAll` ->
  `"none"` at once, no warn; `loadAll` resolves `true` -> `"fresh"`; `false` -> `"launch"` + one warn; rejects or
  throws -> `"launch"` + warn; never settles -> `"launch"` after `ms` (small `ms` or mock timers) + warn, and a late
  `true` changes nothing; timer cleared on the fast path (no pending handle). Replace: a stub bridge whose `getAll`
  returns the launch blob until `loadAll` resolves and the fresh blob after; after the wait, `new SafeStorage()`
  has the fresh keys and not a key only in the launch blob (e.g. `radica_session`). Importing `storage.ts` with no
  bridge still works (existing tests). `npm test`.
  > done (tester, 2026-12-15): 9 tests in `ui/tests/storage.test.ts` (`waitForNativeStorage: …`, `storage.ts
  > module: …`): `"none"` for no bridge / `null` / no or non-function `loadAll` (no warn, no timer, no delay);
  > `true` -> `"fresh"`, called once as a bridge method, timer cleared (wrapped `setTimeout`/`clearTimeout`, 0 pending),
  > one `[storage] host answered in N ms` debug line without the store; `false` -> `"launch"` + one `(declined)` warn;
  > reject / sync throw -> `"launch"` + `(request failed)` warn each; never settles -> `"launch"` after `ms` (40 ms) +
  > one `within 40 ms` warn, a late `true` adds no warn and no debug line; replace: after the wait `new SafeStorage()`
  > has the fresh keys, not `radica_session` / a launch-only key; without the wait the constructor reads the launch
  > copy (the bug); a fresh module instance of `storage.ts` (`?query` import) with a desktop bridge makes one request
  > and its `safeStorage` hydrates the fresh blob; a host that declines leaves the launch copy and one warn.
- [x] [test] test-2 (after: core-3, core-4, core-2): `ui/testnet/e2e/signout-reload.mjs` (header comment with the command, run
  after `e2e-signin`, no `--fresh`, `--no-fedlink`): `skip` unless A launched signed in as Alice; check
  `getAll()` holds `radica_session`; `signOut(h, "A")` (lib.mjs) reaches the guest banner; reload in-app the way
  `restart()` does (`parent.postMessage({__freenet_shell__: true, type: "navigate", href: h.urls.radica}, "*")`);
  for 30 s: still guest (`signedInName` null, `#guest-signin-btn` visible) and `getAll()` has no `radica_session`
  (fails on today's code); then `signInViaMock(h, "A", "Alice (testnet)")`, reload the same way, still Alice (a new
  session sticks too; leaves A as later steps expect). Screenshots at each state.
  > rev 2 note (architect): in a new document `getAll()` returns the launch copy until `loadAll()` has answered, so
  > read the store with `await __radicaNative.loadAll(); __radicaNative.getAll()` (memoised, no second request) or
  > through the page's `safeStorage`, never a bare `getAll()` right after the reload. Also set and check one
  > non-sensitive key (e.g. `radica_sound_enabled`) across the reload (the "settings revert" half).
  > done (tester, 2026-12-15): `ui/testnet/e2e/signout-reload.mjs`. Reads the store only as booleans / the sound
  > value (`loadAll()` then `getAll()` in the frame; falls back to `getAll()` with `fresh: false` on a host without
  > `loadAll`, so it also runs on the pre-fix code). Steps: launched as Alice (else `skip`), one timed `storage-read`
  > round trip, flip Settings' sound switch, `signOut`, store has no session and the new sound value, in-app
  > `navigate` reload, guest for 30 s (15 checks), store `fresh` with no session and the new sound value, the switch
  > shows it; `signInViaMock` Alice, wait out the 1 s write debounce, reload, Alice again with a session in the store;
  > sound switch put back as found. Harness port 7620, `--no-fedlink`, after a `--fresh` `signin-alice.mjs`
  > (run `20261215-060900`):
  > - pre-fix (`965b9d78` web.rs, storage.ts, platformBridge.ts, whoiam.ts checked out, restored after, `git diff
  >   HEAD` of those paths empty): run `20261215-060959`, exit 1, `A: guest banner after signing out Alice (testnet):
  >   timed out after 90 s` (failure shot: Alice's profile back after Sign Out; no `storage-read` reply).
  > - HEAD: run `20261215-061237`, exit 0, `PASS: Sign Out sticks across in-app reloads, settings survive them, a new
  >   sign-in sticks`; `storage-read` round trip from the frame 15 ms; in-app reload to a complete document 318 / 346 ms.
  >   The boot-time `[storage] host answered in N ms` debug line is not captured (the harness has no page console).
- [x] [test] test-3 (after: test-2): `ui/scripts/ci-e2e-lib.mjs`: required step `e2e-signout` right after `e2e-signin`
  (`HEADLESS_NO_FEDLINK`, no `--fresh`, ~15 min, `needs` like `e2e-signin`); `ui/tests/ciE2e.test.ts` expectations
  (order, required list, script path).
  > done (tester, 2026-12-15): step `e2e-signout` (required, A alone, `--no-fedlink`, no `--fresh`, 15 min, needs as
  > `e2e-signin`) right after `e2e-signin`; `ciE2e.test.ts`: order, harness list, the A-alone exception, the exact
  > cmd / script / kind / timeout / needs, "right after e2e-signin". `README.md`'s CI step list names it.
- [x] [test] test-4 (after: all): `cargo test -p radica-desktop`, `npm test`, `npm run build`; the e2e alone and via
  `npm run ci:e2e -- --only e2e-signin,e2e-signout,e2e-two-users` with your own `RADICA_HARNESS_PORT`; AGENTS.md
  rules; `CHANGELOG.md` FIX entry (5.9.0 block); under TASK-113 test-2's blocker note add "> fixed by TASK-114"; in
  the PR description, the TASK-112 6b interaction from the Plan; check CONTEXT **Live storage read** matches what
  shipped; then tell the orchestrator TASK-113 test-3 / test-4 (Bob -> Carol -> Bob) are unblocked; close this spec
  and its `ISSUES.md` row.
  > done (tester, 2026-12-15), all at HEAD `8f4ed00d` + the test files:
  > - `cargo test -p radica-desktop` (in `nix develop .#e2e`): 206 + 1 passed, 0 failed (incl. `storage_ipc_…`,
  >   `read_storage_now_…`, `storage_reply_script_…`). `npm test`: 1643 pass, 0 fail. `npm run build`: OK (top-level
  >   await kept); `npm run cli:build`: OK.
  > - e2e alone: see test-2 (pre-fix run `20261215-060959` fails at Sign Out, HEAD run `20261215-061237` passes).
  > - `RADICA_HARNESS_PORT=7620 RADICA_E2E_CALL_REQUIRED=1 npm run ci:e2e -- --only
  >   e2e-signin,e2e-signout,e2e-two-users,e2e-call` (in `nix develop .#e2e`, no `DISPLAY`/`WAYLAND_DISPLAY`): exit 0,
  >   4/4 passed: e2e-signin 50.6 s (`20261215-061451`), e2e-signout 1 min 04 s (`20261215-061542`, round trip 2 ms,
  >   reloads 275 / 335 ms), e2e-two-users 36.3 s (`20261215-061646`), e2e-call (required) 44.5 s (`20261215-061722`).
  >   Screenshots read: guest page with "Read-only mode" after Sign Out and after the reload; Alice's profile after
  >   signing in again and reloading (the fresh-boot shot still shows the `@G1Fs…` placeholder handle before the
  >   handles log is in, as on any boot; not a storage issue).
  > - AGENTS.md: `updates.ts` entry (ui-1) present; no `#guide-modal` / README Key Features change (a fix, no new
  >   capability; README's CI step list names `e2e-signout`); moderation n/a (storage plumbing, no user content);
  >   `CONTEXT.md` **Live storage read** matches the shipped code (`storage-read`, `__radicaStorageReply`,
  >   `NATIVE_STORAGE_WAIT_MS` 1500, `restart()` flush). `CHANGELOG.md` FIX entry in the 5.9.0 block.
  > - Not done by request of the orchestrator: the "> fixed by TASK-114" line under TASK-113 test-2's blocker note
  >   (`tasks/113-*.md` is another tester's file): the orchestrator adds it. TASK-113 test-3 / test-4 (Bob -> Carol ->
  >   Bob) are unblocked.

## PR description note (TASK-112 interaction)
TASK-112 (`feat/fedlink-autostart`, PR #546, not merged) relies on the bug fixed here: its fedlink e2e phase 6b gets a
clean reload from `--drop-storage` because "a reload inside a running app gets the launch-time blob back". With
TASK-114 an in-app reload reads the storage file as it is now, which holds the `radica_fedlink_*` keys written
during the run, so `--drop-storage` alone no longer makes 6b clean. Whichever PR merges second must: in 6b, strip the
keys from the native store in the same evaluation as the `window.name` strip
(`__radicaNative.setAll(JSON.stringify(<getAll() minus radica_fedlink_*>))`, then shadow `__radicaNative.setAll`
with a no-op on the old page so its `pagehide` flush cannot write them back), and change CONTEXT's `--drop-storage`
sentence to say it only shapes the first load.
