# TASK-114: the desktop app brings back launch-time storage on every in-app reload (Sign Out does not stick)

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
⚪ TODO
