# TASK-103: a callee's video rtc-node session can outlive the call

## Context & Goal
Found by TASK-099's tester (2026-12-13, 1 of 11 runs; run `.testnet-harness/runs/20261213-194459/call-devices.json`
in the devices worktree): after the **caller** hangs up a libp2p video call, both call windows close in under a second
and the caller's rtc-node returns to 1 session / 0 channels, but the **callee** (B, no device switch) keeps one extra
rtc-node session for 30 s+ (`now {"sessions":2,"channels":0}`). Cause per the tester: when the other side hangs up,
the host closes B's call window without running the window's `finish`, so B's window-video rtc-node session (TASK-096,
the call window's own v3 session for `/radica/call/video/1`) only ends when WebKit's web process releases the socket.
Code from TASK-096 (`apps/desktop/src/call.rs` / `web.rs` close path, `ui/src/callWindow.ts` `finish`,
`callLibp2p.ts`/`callWindowVideo.ts` close).

Goal: every way a call ends (local hang-up, remote hang-up, decline, failure, the host closing the window) releases
the call window's rtc-node session promptly and deterministically, on both sides.

## Requirements
- Bug-fix rule: reproduce first (a failing test: relay/host emits the window close without giving the window a chance
  to finish, or the window's close path not closing its rtc-node session), then the fix.
- The window always runs its cleanup (media + rtc-node session close) before it is destroyed, or the host waits a short,
  bounded time for the window to report it's done; never leave a v3 session to the web process's socket teardown.
- No behaviour change for calls that already clean up; no new long waits on hang-up (bounded, e.g. ≤ 1 s).
- Tests: Rust relay/host tests for the close order; harness e2e: repeat the remote-hang-up case many times (e.g. 10×)
  and assert both sides return to the pre-call rtc-node session/channel counts within a few seconds.
- CHANGELOG; no `updates.ts` unless user-visible.

## Status
🟡 IN_PROGRESS
