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
🟢 DONE (2026-12-13)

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
- [x] [core] core-5: TS: `rtcNode.ts` `close(): Promise<void>`. `callMedia.ts` / `callLibp2p.ts` `close():
  Promise<void>` (libp2p waits for the node's close, a still-connecting session included). `callLegs.ts`
  `closeAll()` / `EnableCallee.close()` as promises, plus `releaseWithin` and `RELEASE_MAX_MS = 600`.
  `callWindowVideo.ts` `close(): Promise<void>`. `calls.ts` `CallWindowHostEvent` `{ev:"released"}` and the
  `op:"end"` doc. Never rejects. after: test-1.
  > core (2026-12-13, builder-ts): done. `npm test` 1418 tests, 1414 pass; the 4 failing are exactly the window tests
  > that go through `callWindow.ts` (ui-1): `calls 103 window: op end from the host closes the window-video session,
  > then posts released once (remote hang-up)`, `calls 103 window: after a local Hang up the host's op end gets released
  > once, only then`, `calls 103 window: a session whose close hangs is released at RELEASE_MAX_MS (600 ms), not
  > before`, `calls 103 window: controls only (rust) or a ringing callee: op end posts released at once; Windows'
  > whole-libp2p window too`. All other test-1 tests in `callBackends`/`callLegs`/`callWindowVideo` pass (111/115).
  > `npx tsc --noEmit` and `npm run build` clean. Callers that ignore the promises behave as before (every close still
  > starts synchronously).
  > Exports for ui-1: `releaseWithin(ps, ms): Promise<void>` and `RELEASE_MAX_MS = 600` (`callLegs.ts`);
  > `CallLegs.closeAll(): Promise<void>`, `EnableCallee.close(): Promise<void>`, `WindowVideo.close(): Promise<void>`,
  > `CallMedia.close(): Promise<void>` (WebRTC at once, libp2p after its rtc-node socket closed), `RtcNode.close():
  > Promise<void>`; `CallWindowHostEvent` `{ev:"released"}` (`calls.ts`). None of them rejects.
  > - `rtcNode.ts`: `close()` resolves on the node's `close` event (after `gone()`), at once when already closed; a
  >   throwing `ws.close()` resolves at once. Two closes share one promise.
  > - `callLibp2p.ts`: `release()` returns the first call's promise (later calls still re-run the cleanup, as before):
  >   the node's close; a session still connecting waits for `connecting` to settle, then the late session's close
  >   (`late`, set in `openSession` when `closed`); a refused session at once. Video-only `accept` with
  >   `media:"audio"` and `stopVideo` do `void release()`.
  > - `callLegs.ts`: `closeAll()` waits for every window leg's close (a rejection counts as settled); losers dropped at
  >   the answer and failed legs are not waited for (`void`). `EnableCallee.close()` swallows a rejecting media close.
  >   `releaseWithin` clears its timer when all settle.
  > - `callWindowVideo.ts`: `close()` returns the media's close, kept in `releasing` also when the media was closed
  >   earlier (verdict no, accept failed); a second `close()` does not close the media again. `answer`/`drop` ignore it.
  > - `calls.ts`: `op:"end"` doc (forwarded to the window, `CLOSE_GRACE`) and `{ev:"released"}`.
  > Note for ui-1: `finish` can pass `[detach, wv?.close(), legs?.closeAll() ?? enabler?.close() ?? rtc?.close()]`
  > straight to `releaseWithin(..., RELEASE_MAX_MS)`; it ignores `void`/null/undefined entries.
- [x] [ui] ui-1: `callWindow.ts`: `finish` keeps `released = releaseWithin([...], RELEASE_MAX_MS)`. `window.radicaCall`
  handles `op:"end"` for the current call before the `ended` guard: `finish("Call ended")` if not ended, then post
  `ev:"released"` once (also after a local Hang up). Setup mode untouched. Check that Android is unaffected (it never
  sends `op:"end"` to the window). after: core-5.
  > ui (2026-12-13): done. `callWindow.ts`: `finish` stores `released = releaseWithin([wv?.close(), legs ? closeAll()
  > : enabler ? close() : rtc?.close()], RELEASE_MAX_MS)` (every close still starts synchronously, `detachLocal()` first
  > as before). `window.radicaCall` checks `op:"end"` first, before the `ended` guard → `hostEnded(id)`: ignored in setup
  > mode, without a call, for another call's id, or once answered; otherwise `finish("Call ended")` if not ended, then
  > posts `{ev:"released", call}` once `released` settles (once per call). So a local Hang up/Decline posts `released`
  > only when the host's `op:"end"` comes; a rust/controls-only window or a ringing callee (nothing open) answers at
  > once; Windows' whole-libp2p window after its socket closed; a hung close at 600 ms. Android unaffected:
  > `CallRelay.java` turns page `end` into `CLOSE` and forwards only `answer`/`verdict`, and drops a window `released`
  > (`fromWindow` default). `npm test` 1418/1418, `npm run build` clean. No user-visible change, so no `updates.ts` or
  > `#guide-modal` entry (per the Plan); Report and Hide unchanged.
- [x] [test] test-1: failing TS tests first. `callBackends.test.ts`: `RtcNode.close()` returns a promise that settles
  only after the FakeSocket's `close`; `createCallLibp2p` `close()` waits for its node, including one still
  connecting; `createCallMedia` `close()` resolves. `callWindowVideo.test.ts`: `wv.close()` returns the media's close
  promise. `callLegs.test.ts`: `closeAll()` waits for every leg, and `releaseWithin` settles when all settle or at
  `ms` (fake timers) and never rejects. Run them and record the failures under this task.
  > test (2026-12-13, red on `feat/call-devices` 368b2d53, no production code touched): 18 new tests, all failing for
  > the intended reason (`close()` returns `undefined`, `releaseWithin`/`RELEASE_MAX_MS` not exported, the window ignores
  > `op:"end"`). `npm test`: 1418 tests, 1400 pass, 18 fail (exactly these). They were checked passable against a
  > scratch copy of the Plan's design (outside the repo, 115/115 in the 3 files). Read off the module namespace, so a
  > missing export fails only its own tests. `FakeSocket` gained `holdClose`/`finishClose()` (the close event on demand);
  > the fakes' `close()` in `callLegs.test.ts`/`callWindowVideo.test.ts` now return a promise the test settles.
  > - `callBackends.test.ts`: `calls 103 rtcNode: close() resolves only after the socket's close event, at once when
  >   already gone, never rejects` (also two closes before the event, a node-dropped socket, a throwing `ws.close`);
  >   `calls 103 libp2p: close() resolves only after its rtc-node socket closed; without a session at once; never
  >   rejects` (audio and video-only); `calls 103 libp2p: close() while the session is still connecting waits for that
  >   session's close` (and a refused session resolves); `calls 103 callMedia: the WebRTC close() resolves at once,
  >   prepared or never used`; `calls 103 window: op end from the host closes the window-video session, then posts
  >   released once (remote hang-up)` (the bug: today the session stays open, `op:"end"` is ignored); `calls 103 window:
  >   after a local Hang up the host's op end gets released once, only then`; `calls 103 window: a session whose close
  >   hangs is released at RELEASE_MAX_MS (600 ms), not before`; `calls 103 window: controls only (rust) or a ringing
  >   callee: op end posts released at once; Windows' whole-libp2p window too`.
  > - `callLegs.test.ts`: `callLegs 103: RELEASE_MAX_MS is 600 (below the host's 1 s CLOSE_GRACE) and releaseWithin is
  >   exported`; `callLegs 103: releaseWithin settles once every promise settled (rejections and non-promises included),
  >   never rejects`; `callLegs 103: releaseWithin resolves at ms when a close hangs, not before; a rejection never makes
  >   it reject`; `callLegs 103: closeAll() resolves only after every leg's close resolved, even after one failed; never
  >   rejects`; `callLegs 103: closeAll() waits for the chosen leg; a loser closed at the answer and host legs are not
  >   waited for`; `enable callee 103: close() waits for its media's close; without media (host, not clicked, waiting)
  >   at once; never rejects`; `callMedia 103: the WebRTC close() resolves at once, prepared or never used`.
  > - `callWindowVideo.test.ts`: `window video 103: close() returns the media's close: pending until its session closed,
  >   then resolved`; `window video 103: close() during the verdict (session still preparing) waits for the media's
  >   close too`; `window video 103: close() never rejects; with no media (before detection, never started) it resolves
  >   at once`.
  > Notes for core-5/ui-1: `releaseWithin` must count a rejected close as settled; `wv.close()` and
  > `EnableCallee.close()` must swallow a rejecting media close; a second `wv.close()` must not close the media again;
  > `released` is posted only in answer to `op:"end"` for the current call (not after a local Hang up alone, not for
  > another call's id), once. In `callLibp2p.ts`, `accept` with `media:"audio"` (video-only) does `return release()`:
  > once `release` returns a promise, `void release(); return;` keeps `accept` from waiting for the socket's close.
- [x] [test] test-2: `cargo test -p radica-desktop` and `cargo clippy -p radica-desktop --all-targets` in the nix dev
  shell (core-1..4 tests green, core-1's red test now green). after: core-3, core-4.
  > test (2026-12-13, `nix develop`, target dir `apps/target` in the worktree, HEAD `1a51f7cb`): `cargo test --locked -p
  > radica-desktop`: 202 passed (lib) + 1 (integration), 0 failed. core-1's `a_page_end_lets_a_ready_window_release_first`
  > is green; core-2's 8 new tests and core-4's `a_dropped_engine_ends_its_session_with_a_close_frame` pass. `cargo clippy
  > --all-targets`: exit 0, the 4 old warnings only (`audio.rs:117`, `:125`, `mesh.rs:26` collapsible `if`, `DesktopHost`
  > `Default`), none in `call*.rs`/`web.rs`/`rtc_client.rs`.
- [x] [test] test-3: `npm test`, `npm run build` (zero errors). after: core-5, ui-1, test-1.
  > test (2026-12-13): `npm ci` in `ui/` and `attester/` (0 vulnerabilities), `npm test` 1418/1418 pass (test-1's 18 red
  > tests green), `npm run build` exit 0 (Vite chunk-size warnings only, as before). After test-4's `ciE2e.test.ts`
  > change: `ciE2e.test.ts` 37/37, and the `unit` step of the full `ci:e2e` passed.
- [x] [test] test-4: harness e2e `ui/testnet/e2e/call-hangup.mjs` (new; `lib.mjs` helpers as needed). Run it with
  `RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- --fresh --b --port 7718 --script ui/testnet/e2e/call-hangup.mjs`
  (port 7718 only, never 7509/7510/7520/7530 or `.testnet/`; harness media isolation, own display). Steps:
  - libp2p only on both, rtc-node running, `before` = `nodeLoad` on both;
  - **10×**: a libp2p video call A → B, both Connected with frames decoded both ways, then A hangs up (B remote).
    Both call windows closed ≤ 2 s after the click, and both sides back to `before` sessions/channels within 5 s;
  - 3×: the same with B hanging up (A remote);
  - 2×: A calls and B declines (A's ringing window video released).

  Write per-round timings and counts to `call-hangup.json`; on any failure name the side and round. Add it to
  `ci:e2e` as the best-effort step `e2e-call-hangup` (`ci-e2e-lib.mjs`, `ciE2e.test.ts`). after: test-2, test-3.
  > test (2026-12-13): `ui/testnet/e2e/call-hangup.mjs` (`RADICA_E2E_HANGUP_ROUNDS=a,b,d` overrides 10,3,2). Each round:
  > ring (B "Incoming video call"), for hang-ups Accept → both Connected → `radicaCallStats` sent > 0 and decoded >= 10
  > each way; the click; both call windows polled on the harness's own Xvfb (`xdotool search --onlyvisible`, gone = 2
  > misses in a row: `h.windows()` reports every window missing when one is destroyed mid-search); both sides'
  > `nodeLoad` polled in parallel (new optional `every` in `lib.mjs`, 150 ms). Limits from the click: closed ≤ 2 s, load
  > back to `before` ≤ 5 s. Each window's `op:"end"`, `ev:*` posts and status lines are traced into its
  > `localStorage` (wry freezes `window.ipc`, so `window.webkit.messageHandlers.ipc.postMessage` is wrapped) and read back
  > by the next call window of the same app (the last round's through Settings → Choose… → Cancel): a window closed < 1 s
  > after its `op:"end"` went on its `released`, ≥ 1 s on `CLOSE_GRACE`. Plus a `/proc/*/fd` device scan.
  > Run 1, alone: `RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- run --fresh --b --port 7718 --script
  > ui/testnet/e2e/call-hangup.mjs` (run `20261213-205406`): **15/15 rounds passed**, before A 1/0, B 1/0 (during a call
  > 3/4 each; A ringing before a decline 3/0). A hangs up ×10: closed 0.16-0.66 s (median 0.20), back 0.45-1.03 s; B
  > hangs up ×3: closed 0.17-0.67 s, back 0.51-0.99 s; B declines ×2: closed 0.16-0.37 s, back 0.55-0.71 s. All 30
  > windows went on `released` (remote op:end → closed 41-279 ms), none on the 1 s grace. No capture or sound device
  > opened (1328 scans, 161 processes).
  > Run 2, the full `RADICA_HARNESS_PORT=7718 nix run .#ci-e2e` (exit 0, **16 passed**, 0 failed, 0 skipped):
  > `e2e-call-hangup` passed in 2 min 59 s (run `20261213-210732`, load average ~12): 15/15, closed 0.26-1.31 s, back
  > 0.77-1.77 s, all 30 windows on `released` (op:end → closed 64-155 ms), no device opened. Other steps: tools, unit,
  > build, no-testnet, desktop-test, desktop-build, e2e-signin, e2e-two-users, e2e-close-b, e2e-call, e2e-call-matrix
  > (3 min 07 s), e2e-call-video, e2e-call-devices, e2e-matrix, no-testnet-after: all passed.
  > Caveat: the original leak was 1 in 11 and up to WebKit's teardown, so 30 green rounds do not prove its absence by
  > count alone; the traces show the new path ran every time (each window heard `op:"end"`, released, and closed well
  > before the deadline instead of being destroyed without a word).
  > fail (seen once, not repeated): (2026-12-13, final verification of `feat/multi-backend-calls` HEAD `5e76d5eb`, full
  > `RADICA_HARNESS_PORT=7530 nix run .#ci-e2e`, run `.testnet-harness/runs/20261213-212756`) `e2e-call-hangup: failed
  > (best-effort): [harness] ui/testnet/e2e/call-hangup.mjs failed: Error: both call windows Connected: timed out after
  > 60 s (last: false)`. Round 4 (A hangs up): rang in 1.38 s, B pressed Accept (~22:29:02 local), never Connected.
  > Runner logs (no timestamps of their own; bracketed by WebKit's): A `Radica: libp2p open: open_failed: opening a
  > channel failed: failed to open stream: io error: timed out` twice (the first between 22:29:04.3 and 22:29:26.6, the
  > second after 22:29:26.6), then `Radica: libp2p open: closed: the connection to rtc-node closed (closed by Radica)` at
  > the teardown; B the same `timed out` line once (after 22:29:04.7). Before round 4: rtc-node sessions/channels A 1/0,
  > B 1/0 on both (round 3's post-hang-up `nodeLoad`, 0.94-0.96 s after its click, about 2.4 s before round 4 rang: the
  > idle values of `before`). Round 3's windows: A released (op:end 0.37 s, closed 0.38 s), B released (op:end 0.47 s,
  > closed 0.60 s), none on the grace timer. `protocol_taken` hypothesis: not supported. No `protocol_taken` in either
  > log; both sides were back to their idle session count, so no previous window or engine session was left to hold
  > `/radica/call/audio/1` or `/video/1`; and an unregistered protocol shows as `<peer> refused the channel` (4 to 13x
  > per healthy run, the caller's first try before the callee's engine registers, retried 2 s later), while here the
  > stream negotiation timed out in both directions (A to B and B to A): the libp2p connection between the two harness
  > nodes stopped answering, after 3 clean rounds, under the full run's load. Limit: the built-in rtc-node writes
  > nothing to `rtc-node.log` (also with `RUST_LOG` set), so the node-side registry at that moment is inferred from
  > the Debug view counts, not read.
  > Recheck (2026-12-13, same HEAD, harness port 7530, `--no-fedlink`, `RADICA_CALL_FAKE_AUDIO=1`): **7/7 runs passed,
  > 105/105 rounds**. 5 standalone `--b` runs (`--fresh` the first): `20261213-213818`, `-214217`, `-214454`, `-214727`,
  > `-215013`, each 15/15; then `RADICA_HARNESS_PORT=7530 nix run .#ci-e2e -- --only
  > tools,build,desktop-build,e2e-call-hangup` twice: `e2e-call-hangup` passed in 2 min 55 s (`20261213-215349`) and
  > 2 min 41 s (`20261213-215724`), 15/15 each. Over all 105 rounds: Accept to Connected 0.66-1.24 s, windows closed
  > 0.17-1.39 s, rtc-node back 0.70-1.78 s (limits 2 s / 5 s), all 210 windows on `released` (none on the grace
  > timer), idle load 1/0 on both before the first call and after every round; no `timed out` open in any of the 7
  > runs' logs (only the expected `refused the channel` first tries: 13 in six runs, 4 in one). One failure seen under the full
  > run's load (after the matrix, video and devices steps); not reproduced in 7 reruns.
- [x] [test] test-5: rules check. `CHANGELOG.md` fix entry; `CONTEXT.md` **Window release** term present; no
  `updates.ts` or guide change (not user-visible); moderation unchanged (Report and Hide still in the call window);
  `README.md` unchanged. Close the spec and its `ISSUES.md` row. after: test-4.
  > test (2026-12-13): `CHANGELOG.md` FIX entry at the top of 5.8.0. `CONTEXT.md` **Window release** (TASK-103) present
  > under Calls, matches the code (`op:"end"`, `ev:"released"`, `RELEASE_MAX_MS` 600, `CLOSE_GRACE` 1 s, unready /
  > setup / Android close at once). TASK-103's commits touch neither `ui/src/updates.ts` nor `ui/index.html`
  > (`#guide-modal`): correct, nothing user-visible. Moderation unchanged: the `callWindow.ts` diff touches only
  > `finish`/`hostEnded`/`radicaCall`'s `op:"end"`; frame checks, blur, Report and Hide Author untouched (both shown in
  > every e2e call window, also while ringing in the decline rounds); `moderation.ts` untouched. `README.md` Key Features
  > unchanged; only its developer section (headless scripts list, `ci:e2e` steps, best-effort list) and `CONTEXT.md`'s
  > **CI e2e sequence** name the new `e2e-call-hangup` step. All tasks `[x]`: spec closed 🟢 DONE (2026-12-13).
