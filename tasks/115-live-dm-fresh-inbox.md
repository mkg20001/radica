# TASK-115: a first direct message to someone with no inbox yet does not arrive live

## Context & Goal
Seen by TASK-113's tester (2026-12-15, headless harness, pre-fix and fixed code alike): Alice's first DM to Carol
(seeded persona, nobody had written to her) never shows on Carol's side while her app runs; Carol -> Alice arrives
live. Carol only sees it after reopening the conversation, which a first contact has no way to do. Suspected, not
confirmed in code: `inbox/<Carol>` does not exist until the first write, and the subscription made at her sign-in
never fires for a contract created later. Call invites use the same inbox; with calls on, the callee re-reads it every
10 s (TASK-088), which hides it for calls (TASK-113's e2e turns calls on before the first DM for that reason).

Goal: a first DM to a fresh inbox shows live on the recipient's side.

## Requirements
- Architect's reality check reproduces it (steps or a failing e2e) and confirms the cause.
- Fix, unit tests, harness e2e (first DM to a persona nobody wrote to, calls off, arrives live).

## Status
⚪ TODO
