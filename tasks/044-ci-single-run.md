# TASK-044: CI runs twice on every PR push

## Context & Goal
Maintainer report (2026-12-02, screenshot of PR #476): "CI / test (push)" and "CI / test (pull_request)" run the same job. `.github/workflows/nodejs.yml` has `on: [push, pull_request]`, so every push to a branch with an open PR starts the ~17-minute job twice; a new push does not cancel the previous run either.

## Requirements
- Run once per PR push: `pull_request` for PRs, `push` only on `master` (post-merge check).
- Cancel an older in-progress run of the same branch / PR when a newer push arrives (`concurrency` with `cancel-in-progress`), without cancelling runs on `master`.
- Don't touch the job steps. Other workflows (`desktop.yml`, `donate-pages.yml`) already filter their triggers; leave them.
- Verification: YAML parses; on this PR's own push only the `pull_request` run appears (the `push` run must not start for this branch).
- `CHANGELOG.md` one line (CI). No `updates.ts`.

## Status
🟢 DONE (2026-12-02)

## Reality check (2026-12-02)
- Still true: `.github/workflows/nodejs.yml` has `on: [push, pull_request]`, no `concurrency`. Only other workflows (`desktop.yml`, `donate-pages.yml`) already filter triggers.
- Nothing in the repo depends on `push` runs of non-master branches: the only reference to `nodejs.yml` is `ui/tests/templateNesting.test.ts`, which asserts `libasound2-dev` in the steps (unchanged).
- Branch protection can't be read here. A required check, if any, is named `CI / test` for both events, so the `pull_request` run still satisfies it.
- Side effect (intended): a branch pushed without an open PR gets no CI run until a PR is opened.

## Plan
File: `.github/workflows/nodejs.yml` only; replace the `on:` line, add `concurrency`, job steps untouched:

```yaml
name: CI

on:
  push:
    branches: [master]
  pull_request:

# one run per PR / branch; a newer push cancels the older run, except on master (every merge keeps its check)
concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/master' }}
```

- `CHANGELOG.md`: one `**CI**` line under the top release. No `updates.ts`, no `CONTEXT.md` term, no data/wire change, no moderation impact (CI only).

## Tasks
- [x] [core] core-1 Edit `.github/workflows/nodejs.yml` to the YAML in Plan (triggers + `concurrency`), steps untouched; add the `CHANGELOG.md` CI line.
- [x] [test] test-1 (after: core-1) Parse the YAML (`node -e "require('yaml')"` or `python3 -c "import yaml"`), run `ui/tests/templateNesting.test.ts`, check the CHANGELOG line; after pushing the PR branch confirm only `CI / test (pull_request)` starts (no `(push)` run).
  > local part done 2026-12-02: diff touches only `on:` + `concurrency:` (jobs block byte-identical, 16/16 steps), YAML parses, templateNesting 19/19 pass, CHANGELOG line present. Open: orchestrator verifies after push that only the `pull_request` run starts.

> verified (orchestrator, 2026-12-02): on PR #477 head efaee7b GitHub Actions shows only `CI pull_request`, no `push` run.
