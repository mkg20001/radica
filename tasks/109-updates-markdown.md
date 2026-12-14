# TASK-109: update notes show raw markdown

## Context & Goal
Maintainer report (2026-12-14, screenshot): the Updates page shows `**bold**` and backticks as typed. Same in the
new version popup. `main.ts` and `versionCheck.ts` only `escapeHtml` the entry text.

## Requirements
- Bold and inline code rendered in both places; escape first, no other markup.
- Test in `ui/tests/html.test.ts`.

## Status
🟢 DONE (2026-12-14)
