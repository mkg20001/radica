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

## Reality check (2026-12-13)
Checked on `feat/call-devices` (TASK-095/096/099 merged, HEAD `54838cd7`). Nothing of this spec has shipped. The
tester's diagnosis holds, and the bug is wider than the callee.

**The reproduction (deterministic in the code, intermittent in the harness):**
1. A and B are in a libp2p video call on Linux. Each side has 3 rtc-node sessions: the host's monitor session, the
   native engine's audio session and the call window's window-video session (`callWindowVideo.ts` →
   `createCallLibp2p({audio:false})` → `RtcNode.connect`, `rtcNode.ts:121`).
2. A presses Hang up. A's window runs `finish` first (`callWindow.ts:748-751` → `finish` at `:222-233` →
   `wv.close()` → `callLibp2p.ts:743` `release()` → `node.close()` → `ws.close()`, `rtcNode.ts:164`), then posts
   `ev:"hangup"`. Host: `StopEngine(None)` + `ToPage` (`call.rs` `from_window` "decline"/"hangup"). A's page signals
   `hangup` and sends `op:"end"` (`calls.ts:615-622`). A's host destroys the window (`call.rs:510-513` → `[Action::Close]`
   → `web.rs:1072-1076` `call_window = None`). A's socket was closed by script before that, so A returns to 1/0.
3. B's page gets A's `hangup` signal (≈0.7 s): `calls.ts:865-867` `notify` + `close()` → `op:"end"` → B's host
   `call.rs:510-513` returns `[Action::Close]` **with no message to the window** → `web.rs:1073` drops the WebView and
   its window at once. B's `callWindow.ts` never hears of the end: it has no `op:"end"` handler at all
   (`window.radicaCall`, `:599`, ignores unknown ops) and nothing else calls `finish`. B's window-video WebSocket is
   never closed by script. When it goes is up to WebKit tearing down a destroyed page (web process and network
   process channel). It usually goes in time (10 of 11 runs) and sometimes stays 30 s+ (`sessions: 2`).
4. B's only other way out, the native engine's `lost` timer (`call_libp2p.rs:23`, 15 s) → `Event::Failed` →
   `op:"state" failed` → `finish` (`callWindow.ts` `op === "state"`), always loses to the 0.7 s signal. So B's window
   is destroyed without `finish` on every remote hang-up. The intermittency is WebKit's, not ours.

The current behaviour is pinned by tests that pass today: `call.rs:1330-1333` (`only_the_current_call_gets_through`:
page `end` → `[Action::Close]`) and `call.rs:1340-1344` / `:3403`, `:3413` (`closed_by_user` → `[Action::Close, closed]`).
(`cargo test` outside the nix dev shell fails to link in this worktree, `ld-wrapper.sh` missing. That is an environment
problem; the tester runs cargo inside the dev shell.)

**Every way a call ends without the window's cleanup** (all go through `Action::Close` with no word to the window):
- page `end` (`call.rs:510`): remote hang-up or decline, ring timeout (`expire`), "another device of mine answered"
  (`calls.ts:824`), a signal send failure, busy. Includes the **caller** during ringing: a window-video caller opens
  its session at once (`callWindowVideo.ts` `wanted = role === "caller"`), so B declining or the ring timing out leaks
  A's session the same way;
- page `reset` with a current call (`call.rs:521`, page reload);
- the user closing the call window with its title-bar X (`web.rs:1054-1055` → `closed_by_user`, `call.rs:1231-1241`):
  the window is destroyed in the same round.
- Windows: the window carries the whole libp2p leg (`rtc` = `createCallLibp2p`, audio + video). Same gap, with
  WebView2's teardown instead of WebKit's.
- Not affected: local Hang up / Decline / failures inside the window (`finish` runs first), and `op:"state" failed`
  from the host.

**The native engine is not the leftover, but it ends abruptly:** dropping `Engine` drops `_stop`, and the `select!` in
`call_libp2p.rs:189-197` drops the `session` future, so `client.close()` (`:428`, a close frame) never runs. The
runtime's drop then closes the TCP socket (FIN, deterministic). Not the 30 s leftover, but a v3 session ended without
a close frame. Hardened here too (core-4), since it is cheap.

**Android** shares `callWindow.ts`, but `CallRelay.java:56-59` closes at once on `end` and forwards only
`answer`/`verdict` to the window. It has no rtc-node (WebRTC only, released with the WebView). Unchanged: it never
sends `op:"end"` to the window and ignores a window `ev:"released"` (`fromWindow` default).

No product decision is involved: this is a bug fix inside the existing call design.

## Plan
**Window release:** a call that ends while its window is up gives the window a bounded moment to release its media and
rtc-node sessions before the host destroys it. Nothing changes for the page, the signals or Android.

Reuse: the relay's action list (`call.rs` `Action`, `perform`), the window's existing `finish`, the existing
`op:"end"` page message (already in `WindowMessage`, since `WindowMessage = Exclude<HostMessage, open | setup>`), and
the FakeSocket (`ui/tests/callBackends.test.ts`), FakeNode (`rtc_client.rs` tests) and harness helpers
(`ui/testnet/e2e/lib.mjs` `hangUp`, `nodeLoad`, `loadBack`).

**Host (`apps/desktop/src/call.rs`):**
- `pub const CLOSE_GRACE: Duration = 1000 ms`. `Relay.closing: Option<String>`: the id of the call whose window was told
  `end` and is releasing (never beside `current` or `setup`).
- New `Action::CloseSoon(String)`: "the window was told `end`; destroy it on its `released`, or when
  `close_due(id)` comes (web.rs, after `CLOSE_GRACE`)".
- `fn release_window(&mut self, c: Call) -> Vec<Action>`: if the window has its `open` (`c.ready && c.open.is_none()`),
  return `[StopEngine(None), ToWindow({v:1, op:"end", call}), CloseSoon(id)]` and set `closing`. Otherwise
  `[Close]`, as today: a window that never got its `open` holds no session. Engines still stop at once, so the
  microphone goes off with no added delay.
- Used by page `end`, page `reset` with a current call, and `closed_by_user` with a current call. That one returns
  `[StopEngine(None), ToPage(closed), ToWindow(end), CloseSoon]`; the page's own `end` that follows is then not
  current and is ignored, as today.
- `from_window` `ev:"released"` whose `call` == `closing` → `closing = None`, `[Close]`. Checked first, before setup
  handling. A `released` for anything else is dropped.
- `pub fn close_due(&mut self, call: &str) -> Vec<Action>`: `[Close]` if `closing == call`, else nothing (a stale
  timer).
- While `closing`: a page `open` or `setup` first emits `Close` (`closing = None`), then proceeds. A second
  `closed_by_user` → `[Close]` at once. Page `reset` → `[Close]`. Engine events and other window events for the old
  call are already not current and are dropped. `busy()` is unchanged (`current` is None). The deferred node stop runs
  at the `Close`, at most 1 s later.
- The setup window's close (`close_setup`, `done`, setup `reset`) is unchanged: it holds no rtc-node session.

**Host (`apps/desktop/src/web.rs`):** `Action::CloseSoon(id)` → `std::thread::spawn` sleeping `call::CLOSE_GRACE`, then
`proxy.send_event(Ui::CallCloseDue(id))`. New `Ui::CallCloseDue(String)` → `calls = relay.close_due(&id)`. `Close`
is unchanged (`call_window = None`, engines dropped, `call_ended`). `released` arrives through the existing
`Ui::CallWindow` route, because the releasing window is still `call_window`. The window is not hidden while it
releases: a hidden WebView2 or WKWebView may throttle the page, and the window only shows "Call ended" for tens of ms
(≤ 1 s). The main window's CloseRequested (app exit) is unchanged: the process exits and the built-in node with it.

**Native engine (`apps/desktop/src/call_libp2p.rs`):** stopping the engine ends its session with a close frame. The
`stopped` receiver moves into `session`'s `select!` loop, which breaks and reaches `client.close()`, then waits up to
200 ms for the writer to flush. The runtime is no longer dropped under the session. `call_rtc.rs` has no rtc-node and
is untouched.

**Window side (TS):**
- `rtcNode.ts`: `close(): Promise<void>` resolves on the socket's `close` (after `gone()`), at once if already closed,
  and never rejects. Existing callers that ignore the result are unaffected.
- `callMedia.ts` (`CallMedia = ReturnType<typeof createCallMedia>`): `close(): Promise<void>`. WebRTC resolves at once
  (`pc.close()` is synchronous). `callLibp2p.ts` `release()` returns the node's close promise, and for a session still
  connecting (`openSession`, `:686` `if (closed) n.close()`) the promise also waits for that close.
- `callLegs.ts`: `closeAll(): Promise<void>` (all legs) and `EnableCallee.close(): Promise<void>`. New pure
  `releaseWithin(ps: ReadonlyArray<Promise<unknown> | void | null | undefined>, ms: number): Promise<void>` (settles
  when all settle or after `ms`; never rejects) and `RELEASE_MAX_MS = 600`, below the host's 1 s grace.
- `callWindowVideo.ts`: `close(): Promise<void>` (the media's close). Its internal `close()` calls (`answer` → WebRTC
  or voice, `drop`) ignore the promise.
- `calls.ts`: `CallWindowHostEvent` gets `{ ev: "released" }` (doc: after the host's `op:"end"`, media and rtc-node
  sessions released or `RELEASE_MAX_MS` passed). Doc on `op:"end"` in `WindowMessage`: the host forwards it to the
  window so it can release first.
- `callWindow.ts` (ui): `finish` stores `released = releaseWithin([detach, wv?.close(), legs?.closeAll() ??
  enabler?.close() ?? rtc?.close()], RELEASE_MAX_MS)`. `window.radicaCall` handles `op:"end"` for the current call
  **before** the `if (ended) return` guard, because after a local Hang up the window has already ended: it calls
  `finish("Call ended")` if not ended, then posts `ev:"released"` once `released` settles (once per call). Device
  setup mode never gets `op:"end"` and is unchanged.

**Timing:** remote hang-up ≈ signal (0.7 s) + the window's release (loopback close handshake, typically < 50 ms) ≤
`RELEASE_MAX_MS`, hard-capped by `CLOSE_GRACE` (1 s). A local hang-up adds only the round trip of `end` / `released`.
No new long waits.

**Compatibility:** the host and `call.html` ship in the same binary (bundled origin), so they always match. The page ↔
host and signal wire formats are unchanged, and no stored record changes, so nothing goes through `legacy.ts`. Android
`CallRelay` is unchanged (see the reality check). WebView2: `evaluate_script` and `ipc.postMessage` are async; the
deadline covers a window that never answers.

**Moderation (AGENTS.md, 3 layers):** no new user-generated content and no change to what is shown. Layer 1 (frame
checks, `analyzeImageFile` on frames by the page) and layer 2 (`isHiddenAuthor`, reports, AI holds on the call peer)
are unchanged. Layer 3: Report and Hide Author stay in the call window. `finish` hides only the call controls, as
today, and the window disappears within 1 s.

**CONTEXT.md:** new term **Window release** under Calls.

**Docs:** `CHANGELOG.md` fix entry. No `updates.ts` or `#guide-modal` entry: nothing a user can see beyond hang-ups
that clean up. `README.md` unchanged.

## Tasks
- [x] [core] core-1: failing test first, `call.rs` tests: `a_page_end_lets_a_ready_window_release_first`. Open a
  window-video libp2p call, window `ready`. Page `end` must yield a `ToWindow` with `op:"end"` and no `Action::Close`.
  It uses only today's API, so it compiles and fails today (`[Action::Close]`). Run `cargo test -p radica-desktop` in
  the nix dev shell, paste the failure under this task, commit it red.
  > core (red, 2026-12-13): `call.rs` `a_page_end_lets_a_ready_window_release_first` (libp2p video caller on a native
  > relay, window `ready`, `node_ready` sends the `open` with `windowVideo`, then page `end`). `nix develop --command
  > cargo test -p radica-desktop a_page_end_lets`:
  > ```
  > test call::tests::a_page_end_lets_a_ready_window_release_first ... FAILED
  > thread 'call::tests::a_page_end_lets_a_ready_window_release_first' panicked at desktop/src/call.rs:3451:9:
  > the window hears the end: [Close]
  > test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 192 filtered out
  > ```
  > The host destroys the window with no word to it. Committed red; core-2 turns it green.
- [x] [core] core-2: `call.rs`: `CLOSE_GRACE`, `Relay.closing`, `Action::CloseSoon`, `release_window` for page `end`,
  page `reset` and `closed_by_user` (window never got its `open` → `[Close]`), `ev:"released"` → `[Close]`, `close_due`,
  `open`/`setup`/`reset`/a second user close while closing → `Close` first. Update the tests that pin the old order
  (`:1330`, `:1340-1347`, `:3333`, `:3403-3419`). New tests: released closes, close_due closes once and a stale id
  does nothing, a stale or foreign `released` is dropped, an unready window closes at once, open during closing closes
  first, engines stop with the `end` (not at `Close`). after: core-1.
  > core (2026-12-13): `call.rs` `pub const CLOSE_GRACE` (1000 ms), `Relay.closing`, `Action::CloseSoon(String)`,
  > `release_window` (ready window with its `open` → `[StopEngine(None), ToWindow({v:1,op:"end",call}), CloseSoon(id)]`,
  > else `[Close]`), `close_releasing` (a page `open` that goes ahead, or `setup`, emits `Close` first; a refused `open`
  > leaves the releasing window alone), `pub fn close_due(&mut self, call: &str) -> Vec<Action>`. `from_window` checks
  > `ev:"released"` first: `[Close]` only when `call == closing`, everything else dropped (also a `released` for the
  > current call, which cannot end it). `closed_by_user` with a ready call → `[StopEngine(None), ToPage(closed),
  > ToWindow(end), CloseSoon]`; while releasing → `[Close]`. Page `reset` with a ready call releases; a second `reset`
  > while releasing → `[Close]`. Old-order tests: `:1330` and `:1340-1347` use windows that never sent `ready`, so they
  > still pin "no `open` → `[Close]` at once" (comments added, assertions unchanged); `:3333` and `:3403-3419` are the
  > device setup window, unchanged by design (no rtc-node session). New tests:
  > `a_ready_window_hears_end_and_goes_on_its_released` (engines stop with the `end`; a webview window too),
  > `close_due_closes_once_and_a_stale_id_does_nothing`, `a_stale_or_foreign_released_is_dropped`,
  > `a_window_without_its_open_goes_at_once` (not ready; ready but `open` held for the node; user close; reset),
  > `the_user_s_close_and_the_page_s_reset_let_a_ready_window_release`, `a_new_window_replaces_a_releasing_one_first`
  > (call, refused call, setup), `nothing_of_the_ended_call_gets_through_while_its_window_releases`,
  > `close_soon_is_carried_out_like_any_other_action`. core-1's test is green. `cargo test -p radica-desktop`: 201
  > passed (lib); clippy: the 4 old warnings only. The commit needs core-3's `web.rs` arm to build.
- [x] [core] core-3: `web.rs`: `Action::CloseSoon(id)` → timer thread (`CLOSE_GRACE`) → `Ui::CallCloseDue(id)` →
  `relay.close_due`; `Close` unchanged. after: core-2.
  > core (2026-12-13): `web.rs` `Ui::CallCloseDue(String)`, `spawn_close_due(proxy, call)` (a thread sleeping
  > `call::CLOSE_GRACE`, then `send_event`), `Action::CloseSoon(id)` → `spawn_close_due`, `Ui::CallCloseDue(id)` →
  > `calls = relay.close_due(&id)`. `Close` unchanged (window dropped, engines dropped, `call_ended`), so a deferred
  > node stop runs at the `Close`, at most 1 s after the `end`. `released` comes through the existing `Ui::CallWindow`
  > route (the releasing window is still `call_window`, still shown). Main window CloseRequested unchanged.
- [x] [core] core-4: `call_libp2p.rs`: stopping the engine ends its session with a close frame (`stopped` inside
  `session`'s loop → `client.close()` → ≤ 200 ms flush), not by dropping the runtime under it. Test with `FakeNode`:
  a dropped engine's session is seen closed by a close frame within 1 s (add a close counter to the fake in
  `rtc_client.rs`'s test module if needed).
  > core (2026-12-13): `call_libp2p.rs` the `stopped` receiver goes into `session`: it cancels `connect` (no session
  > yet, nothing to close) and `register`, and is a branch of the call loop (`break`). The loop moved into `call(...)`;
  > `session` then always runs `close_session` (`client.close()`, then waits for the session's `Gone` at most
  > `CLOSE_FLUSH` = 200 ms), on a hang-up, a failure or an error alike. `block_on` no longer `select!`s the session
  > away. `rtc_client.rs` fake: `FakeNode::ends() -> Ends { closed, ended }` (sessions ended with a client close
  > frame / at all). Test `a_dropped_engine_ends_its_session_with_a_close_frame`: a ringing caller dropped → `{1,1}`
  > within 1 s and its thread ends (events channel disconnected, no event after the hang-up); a connected callee
  > dropped → `{2,2}`, the caller sees `Disconnected`; the caller dropped → `{3,3}`. Before the fix it failed 2 of 3
  > runs (`left: Ends { closed: 2, ended: 3 }`: socket dropped with no close frame). After: 30/30, and
  > `cargo test -p radica-desktop` 202 passed 3x; clippy: the 4 old warnings only.
- [ ] [core] core-5: TS: `rtcNode.ts` `close(): Promise<void>`. `callMedia.ts` / `callLibp2p.ts` `close():
  Promise<void>` (libp2p waits for the node's close, a still-connecting session included). `callLegs.ts`
  `closeAll()` / `EnableCallee.close()` as promises, plus `releaseWithin` and `RELEASE_MAX_MS = 600`.
  `callWindowVideo.ts` `close(): Promise<void>`. `calls.ts` `CallWindowHostEvent` `{ev:"released"}` and the
  `op:"end"` doc. Never rejects. after: test-1.
- [ ] [ui] ui-1: `callWindow.ts`: `finish` keeps `released = releaseWithin([...], RELEASE_MAX_MS)`. `window.radicaCall`
  handles `op:"end"` for the current call before the `ended` guard: `finish("Call ended")` if not ended, then post
  `ev:"released"` once (also after a local Hang up). Setup mode untouched. Check that Android is unaffected (it never
  sends `op:"end"` to the window). after: core-5.
- [ ] [test] test-1: failing TS tests first. `callBackends.test.ts`: `RtcNode.close()` returns a promise that settles
  only after the FakeSocket's `close`; `createCallLibp2p` `close()` waits for its node, including one still
  connecting; `createCallMedia` `close()` resolves. `callWindowVideo.test.ts`: `wv.close()` returns the media's close
  promise. `callLegs.test.ts`: `closeAll()` waits for every leg, and `releaseWithin` settles when all settle or at
  `ms` (fake timers) and never rejects. Run them and record the failures under this task.
- [ ] [test] test-2: `cargo test -p radica-desktop` and `cargo clippy -p radica-desktop --all-targets` in the nix dev
  shell (core-1..4 tests green, core-1's red test now green). after: core-3, core-4.
- [ ] [test] test-3: `npm test`, `npm run build` (zero errors). after: core-5, ui-1, test-1.
- [ ] [test] test-4: harness e2e `ui/testnet/e2e/call-hangup.mjs` (new; `lib.mjs` helpers as needed). Run it with
  `RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- --fresh --b --port 7718 --script ui/testnet/e2e/call-hangup.mjs`
  (port 7718 only, never 7509/7510/7520/7530 or `.testnet/`; harness media isolation, own display). Steps:
  - libp2p only on both, rtc-node running, `before` = `nodeLoad` on both;
  - **10×**: a libp2p video call A → B, both Connected with frames decoded both ways, then A hangs up (B remote).
    Both call windows closed ≤ 2 s after the click, and both sides back to `before` sessions/channels within 5 s;
  - 3×: the same with B hanging up (A remote);
  - 2×: A calls and B declines (A's ringing window video released).

  Write per-round timings and counts to `call-hangup.json`; on any failure name the side and round. Add it to
  `ci:e2e` as the best-effort step `e2e-call-hangup` (`ci-e2e-lib.mjs`, `ciE2e.test.ts`). after: test-2, test-3.
- [ ] [test] test-5: rules check. `CHANGELOG.md` fix entry; `CONTEXT.md` **Window release** term present; no
  `updates.ts` or guide change (not user-visible); moderation unchanged (Report and Hide still in the call window);
  `README.md` unchanged. Close the spec and its `ISSUES.md` row. after: test-4.
