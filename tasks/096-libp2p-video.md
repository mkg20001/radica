# TASK-096: video in libp2p calls on Linux and macOS

## Context & Goal
libp2p calls carry video only on Windows (WebView2: `getUserMedia` + WebCodecs VP8 + `MediaStreamTrackProcessor` in
the call window, `ui/src/callLibp2p.ts`). On Linux and macOS the native Rust engine (`apps/desktop/src/call_libp2p.rs`,
cpal + Opus over rtc-node) is voice only, so a video call with them becomes a voice call (TASK-092, TASK-095).

A spike (2026-12-13, `/tmp/claude-1000/s/692425077054/scratchpad/video-spike/`, report in this conversation's history)
measured WebKitGTK 2.54.3 under wry 0.57 / webkit2gtk 2.0.2 on Xvfb:
- `VideoEncoder`/`VideoDecoder` exist by default; VP8 640x360 600 kbps 20 fps `isConfigSupported` true; encode
  ~3–9 ms/frame, decode < 1 ms.
- `getUserMedia({video})` works through the existing permission handler (enable-media-stream is on by default);
  `new VideoFrame(<video>)` < 0.5 ms.
- `MediaStreamTrackProcessor` is missing on the page (only in a worker behind the `MediaStreamTrackProcessing` feature
  flag); `requestVideoFrameCallback` never fired for camera video; setting `srcObject` before the `<video>` is in the
  DOM made `play()` hang.
- Moving encoded chunks page ↔ Rust via IPC is cheap (~2.6 % CPU at 20 fps).
- Native alternative (GTK DrawingArea ~2 % CPU, GStreamer vp8enc ~4 %) is cheap to run but costly to build; not chosen.

Goal (maintainer, 2026-12-13): implement the spike's **option (a)**: video in the call window via WebCodecs VP8 on
Linux and macOS, audio stays in the native engine, voice-only fallback when `isConfigSupported` says no.

## Requirements
- Feature detection in the call window (VP8 encode + decode supported, `getUserMedia` video works); the host/page then
  report video capability for libp2p on Linux/macOS (today `audioOnly` / `callAudioOnly`), so TASK-095's transport
  choice and the "becomes voice" downgrade use the real capability.
- Capture: frames from a `<video>` element on a timer (no `MediaStreamTrackProcessor`), element inserted before
  `srcObject`; encode VP8 with the same `packChunk` framing and parameters as Windows (wire-compatible both ways).
- Transport for video on Linux/macOS: either the call window opens its own rtc-node channel for `/radica/call/video/1`
  (as on Windows) next to the native engine's audio channel, or the native engine relays video chunks over IPC: the
  architect decides (rtc-node sessions per protocol, v3 grants, peer gate) with evidence.
- Remote video drawn in the call window as on Windows (decoder → canvas → stream), keyframe recovery, moderation frame
  sampling unchanged (frames still checked by the page's filter; Report / Hide Author).
- macOS: same code path; mark as unverified until tested on a Mac (WKWebView VP8 WebCodecs and `getUserMedia` from
  `radica://localhost/` are open questions); voice-only fallback must kick in cleanly if unsupported.
- Harness/e2e: WebKit mock camera only (TASK-093 core-17/18); an e2e A↔B **video** call on Linux checks frames arrive
  both ways (decoded frame count via the page inspector), plus Windows↔Linux interop reasoning documented.
- Docs per AGENTS.md (`updates.ts`, guide calls section, CHANGELOG, README, CONTEXT); tests.

Branch: `feat/libp2p-video` (from `feat/multi-backend-calls`).

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
Checked against `feat/libp2p-video` at `4b36705b` (TASK-095 merged at `aaaae6bb`), libp2p-rtc's `PROTOCOL.md` and
rtc-node source (`~/libp2p-rtc`), the spike's logs, and an architect probe (below). Nothing of this spec has shipped.

**What is there.** Windows: `callLibp2p.ts` captures with `getUserMedia({audio, video})`, reads frames through
`MediaStreamTrackProcessor`, encodes VP8 640x360 600 kbps 20 fps (key every 40, `encodeQueueSize <= 2`), sends
`packChunk` on its own channel per kind (`live` framing, `needKey` after a send without credit), decodes into a canvas
whose `captureStream()` feeds `#call-remote`. Linux/macOS: `call.rs` gives native libp2p legs `hostMedia: true` and no
node fields; the window then calls `voiceOnly()`. The capability JSON's `audioOnly` is static
(`audio_only_on`: `["rust","libp2p"]` on Linux/macOS, read by `callAudioOnly()`; `voiceHere()` drives the invite's
`media`/`audioOnly`, the callee's `c.media` and the caller's accept downgrade). No detection exists anywhere.

**Transport for video: the call window's own rtc-node session (option A), not an IPC relay (option B).** Evidence:
- One node = one identity = one PeerId (`PROTOCOL.md` *Model*): a second v3 session of the call window on the same node
  answers `hello` with the same `regular.peerId`/hint the native engine put in the signal, so the peer's channels for
  `/radica/call/video/1` reach the window and its own reach the peer's PeerId as on Windows. No new signal field.
- One session per protocol (`protocol_taken`, node-wide): the engine registers only `/radica/call/audio/1`
  (`call_libp2p.rs`), the window would register only `/radica/call/video/1`: no clash. The host monitor registers
  nothing. Only a previous call window's session still alive could hold it (retry once, see core-2).
- v3 admission (`session.rs` `hello_v3`, `auth.rs` `check_token`): only `Origin: null` is refused; the built-in node's
  `--token` (master) grants every scope from any other Origin; a local node's grant is bound to the Origin it was
  approved for. The probe saw WebKitGTK send `Origin: radica://localhost` from `radica://localhost/call.html`, and the
  WebSocket to `ws://127.0.0.1/v3` (subprotocol `libp2p-rtc.v3`) opened (no mixed-content block). So the built-in node
  needs nothing new; a local node needs the window's own grant (`Client::Window`, already stored for Windows), i.e. one
  more approval in the browser the first time, as on Windows (TASK-092 *Grants are per Origin*).
- Peer gate: unchanged (`createPeerGate`, the PeerId of the sealed signal, which is the node's and so the window's too).
- Option B would need video channels, credit/keyframe feedback and a base64 relay through `call.rs`/`web.rs`'s main
  loop (40 messages/s, `MAX_MESSAGE_BYTES` 256 KiB per keyframe) plus native code that diverges from Windows; the
  spike measured the IPC as cheap (~2.6 % CPU) but it buys only the saved second grant. Option A reuses `callLibp2p.ts`
  almost whole.

**Architect probe** (`/tmp/claude-1000/s/692425077054/scratchpad/ws-probe/`, `run.sh`): wry 0.57.4 / WebKitGTK 2.54.3,
the call window's setup (custom scheme `radica`, page `radica://localhost/call.html`, `call_permission`), mock capture
forced on and read back before the page loads, harness media isolation (ALSA null, no camera/sound GStreamer plugins,
no session bus), private Xvfb, a logging WebSocket server on 127.0.0.1:7710. Results:
- `location.origin` `radica://localhost`, `isSecureContext` true, `MediaStreamTrackProcessor` undefined.
- `VideoEncoder.isConfigSupported({vp8, 640x360, 600 kbps, 20 fps, realtime})` and `VideoDecoder` (vp8) true.
- `enumerateDevices()` before any permission: `audioinput`, `videoinput` (labels empty).
- `getUserMedia({video: {width: 640, height: 360, frameRate: 20}})` (no audio): "Mock video device 1", delivered at
  1280x720 (constraints are ideal values), no audio track. The spike's `{audio: {channelCount: 1}, video}` failed with
  `OverconstrainedError` on a machine without a microphone: window video asks for video only.
- A `<video autoplay muted playsinline>` that is in the markup (as `#call-local`) plays once `srcObject` is set. A
  `<video>` created by script and appended later (1x1 opacity 0, or 2x2 visible) never resolved `play()` within 5 s:
  capture must use the visible `#call-local` preview, not a hidden element of its own.
- `drawImage(preview)` into a 640x360 canvas → `new VideoFrame(canvas)` → VP8 → `VideoDecoder` → canvas →
  `captureStream()` → a second `<video>`: 67 frames encoded and decoded in 4 s with `setInterval(50)` (~17 fps; the
  spike's loop paced against a start time held 19.9 fps), 303 kbps, first chunk a key; the remote `<video>` played at
  640x360 and `sampleFrame`'s draw + JPEG gave a 10.9 kB picture (moderation sampling works on this path).
Not run: the real app in the harness (no build in this worktree; the e2e of test-5 covers it).

**Capability.** A static "video yes" is not enough (a WebKitGTK without GStreamer's VP8 says no) and the page must know
before it writes the invite (caller) or the accept (callee). Both are written only after the call window exists
(caller: after the leg's offer; callee: after the Accept click in the window), so the window can decide per call: a
**video verdict** (codecs supported, node reached, video protocol registered) that the host waits for before passing
the native engine's offer/answer to the page, marked voice when the verdict is no. The camera itself cannot be checked
before the user agrees (devices open only at call start / Accept, CONTEXT *deferred capture*): a camera that fails later
leaves the call **receive-only** (they still see the other person), not voice. This reads the requirement "getUserMedia
video works" as "checked at capture, without failing the call"; no product decision needed.
Old pages on a new host must not believe in video they cannot verify: `audioOnly` stays as it is and a new key
`videoInWindow: ["libp2p"]` tells new pages which of those backends' video depends on the verdict.

**macOS unknowns** (same code path, unverified until a Mac run): WKWebView's VP8 `VideoEncoder`/`VideoDecoder`
(detection decides), the `Origin` WKWebView sends from `radica://localhost` (`null` would be refused by v3) and whether
`ws://127.0.0.1` is reachable from that page (ATS / mixed content), `getUserMedia` from the custom scheme (the macOS
`webview` WebRTC engine already relies on it; `NSCameraUsageDescription` is in the release `Info.plist`), muted
autoplay of `#call-local` and `canvas.captureStream()` playback. Every one of them fails into the verdict (voice for
both sides) except a camera failure (receive-only), so the fallback stays clean.

**Assumptions about TASK-095** (its tester has not finished; plan against `aaaae6bb`): `hostMedia` legs, `callLegs.ts`
"host" legs, `voiceHere()`, the `answer` op's `media: "audio"`, and `RADICA_CALL_FAKE_AUDIO=1` (debug builds: fake
audio for the native engines in the harness). Not in this branch yet but needed: the tester's commits on
`feat/multi-backend-calls` after `aaaae6bb` (`ui/testnet/e2e/call-matrix.mjs`, `lib.mjs` `setCallSwitches`/`callPage`/
`hangUp`, `ci-e2e-lib.mjs` per-step `env`) and the reopened core-11 fix in `call.rs` (`debug` through `tell_window`).
Merge `feat/multi-backend-calls` into `feat/libp2p-video` before core-7 and test-5.

## Plan

### Overview
On Linux and macOS a libp2p **video** call keeps its audio in the native engine (`call_libp2p.rs`, unchanged) and gets
**window video**: the call window opens its own rtc-node v3 session that registers and opens only
`/radica/call/video/1`, with `callLibp2p.ts`'s VP8 code, wire-identical to Windows. Frames come from the `#call-local`
preview on a timer (no `MediaStreamTrackProcessor` on WebKit's page). The window posts a per-call video verdict; the
host holds the engine's offer/answer for it and marks it voice when it is no. Windows and Android paths are unchanged.

### Reuse
- `callLibp2p.ts`: encoder/decoder, `packChunk`/`parseChunk`, `createPeerGate`, `openTo` retry, `watch`, `downgrade`,
  hooks for approval/token. Gains an element capture path and a video-only mode, not a second module.
- `callLegs.ts` unchanged: host legs stay "host"; window video lives beside them in a new small controller.
- `call.rs` relay: `tell_window`, `node_fields`, `send_open`, `HOST_FIELDS`, `window_local_url`, `StoreToken(Client::Window)`;
  `rtc_host.rs` `access(Client::Window)` and the window grant store (no change there).
- Harness: `h.page("A-call")`, 095's `lib.mjs` helpers and `RADICA_CALL_FAKE_AUDIO=1`, WebKit mock camera.
- `sampleFrame` + the page's frame check (`callGlue.ts`), unchanged.

### Window video in `callLibp2p.ts` (`[core]`)
- `createCallLibp2p(access, deps, hooks, opts?: { audio?: boolean; preview?: HTMLVideoElement })`. Default
  (`audio` true) is today's behaviour, Windows untouched.
- **Element capture** (used whenever `typeof MediaStreamTrackProcessor !== "function"`, so by feature, not by OS): the
  module sets `preview.srcObject = stream` (preview = `#call-local`, already in the DOM), `play()` with a 5 s timeout,
  then grabs on a loop paced against a start time (`setTimeout` to `t0 + n * 50 ms`, as the spike's 19.9 fps loop):
  skip while `preview.readyState < 2`; `drawImage` into a canvas of `fitFrame(videoWidth, videoHeight)` (fit in 640x360,
  aspect kept, even sizes), `new VideoFrame(canvas, { timestamp: µs since t0 })`, encode with today's rule
  (`encodeQueueSize <= 2`, key on `needKey` or every 40), close the frame. The encoder is configured from the canvas
  size and reconfigured (with a key) when it changes. Camera off = the track disabled = black frames, as on Windows.
- **Video-only mode** (`audio: false`): no `AudioContext`, `getUserMedia({ video: {width: 640, height: 360, frameRate:
  20} })` only, registers and opens only `VIDEO_PROTOCOL`, the gate takes only video channels. It never calls
  `deps.onState` (the host reports the call's connection); failures (node gone, encoder/decoder error) go to
  `hooks.onVideoError(reason)` and stop video, the call goes on. A camera that fails (`NotFoundError`,
  `NotAllowedError`, `NotReadableError`, play timeout) → receive-only + `onVideoError("camera")`. `register` that fails
  with `protocol_taken` is retried once after 1 s. The controller checks the node before any camera: it always starts
  with `prepare` (connect + register, no device), then `accept(answer)` (caller) or `answer(media, offer)` (callee);
  `connect()` reuses the session `prepare` made.
- **Detection** `detectCallVideo(env = globalThis): Promise<boolean>`: `VideoEncoder`, `VideoDecoder`, `VideoFrame`,
  `HTMLCanvasElement.prototype.captureStream`, `navigator.mediaDevices.getUserMedia` present, and
  `isConfigSupported` true for the encoder config above (`latencyMode: "realtime"`) and the decoder (`vp8`), within 2 s.
- **Keyframes and backpressure** (`live` framing): sender as today (`send()` without credit → `needKey`, the next
  encode asks a key, deltas dropped until it). Receiver: a `gap` event on the receiving video channel (the peer's node
  dropped messages) sets `wantKey` and sends one **key request** (`Uint8Array [3]`) back on that channel, at most once a
  second; a sender that reads `[3]` on its sending channel sets `needKey`. Additive: old peers never read their
  sending channel and still send a key every 40 frames (2 s), so recovery degrades to that.
- `videoStats(): { sent: number; decoded: number; keyRequests: number } | null` on both factories (`callMedia.ts`: null),
  for the e2e and the debug panel.

### Window video controller `ui/src/callWindowVideo.ts` (`[core]`, new; imports only types, factory through deps)
- `windowVideoLeg(open)`: the window-video leg of a `WindowOpen`, or null: `media === "video"` and a libp2p leg with
  `hostMedia` and `windowVideo` (the open itself for a single or enable call, `also` for a dual caller), with its node
  access when present (`nodeAccess`).
- `createWindowVideo(open, deps: { media(access): CallMedia /* video-only callLibp2p */; detect(): Promise<boolean>;
  post(msg); onRemoteStream(s); onLocalStream(s); onUnavailable(reason) })`:
  - Caller (single or dual): at creation (or the host's `node`), detect → `prepare` → verdict; the host's answer →
    `answer(t, m)`: libp2p and not `media: "audio"` → `accept(m)` (camera now, verify, open), else close;
    `drop("libp2p")` → close. The camera of window video opens at the answer, also for a single caller (deferred
    capture as for dual legs; the native engine's microphone keeps its own timing): no camera preview while ringing.
  - Callee: `accept()` (the Accept click) → detect → `prepare` → verdict → `answer(media, { p2p: open.p2p })`.
  - Enable callee: `enable()` (the click), then the host's `node` → as the callee.
  - **Verdict**: posts `{ ev: "video", ok }` exactly once per call: false at once when detection says no, false on a
    connect/register failure or after 4 s without a session, true once registered. After a false verdict nothing more
    starts (the window shows voice only).
  - Toggles kept until the media exists, then applied; `close()` releases camera and session; `stats()`.

### Page (`calls.ts`, `[core]`)
- `callVideoInWindow(): HostBackend[]` from caps `videoInWindow` (empty when absent); `callAudioOnly()` returns
  `audioOnly` minus those. Old hosts: no key, libp2p stays voice only on Linux/macOS. Old pages on a new host: they
  read only `audioOnly`, still `["rust","libp2p"]`: voice, as today.
- Types: `OpenFields.windowVideo?: true` (host only), `WindowLeg.windowVideo?: true`; `CallWindowEvent` `offer`/
  `answer` gain `media?: "audio"`; `CallWindowHostEvent` gains `{ ev: "video"; ok: boolean }` (window → host only).
- Controller: a caller's `offer` with `media: "audio"` marks that leg voice (new `Current.voice: CallTransport[]`):
  `sendInvite` counts it with `voiceHere`, the accept downgrade too. A callee's `answer` with `media: "audio"` sets
  `c.media = "audio"` before `signal(c, "accept", …)`, so the accept says voice.
- Wire (`CallSignal`) unchanged: the invite's `media`/`audioOnly` and the accept's `media` already carry it.

### Host (`call.rs`, `web.rs`, `[core]`)
- `HOST_FIELDS` += `windowVideo`. `video_in_window_on(os)`: `["libp2p"]` on Linux/macOS, `[]` on Windows;
  `audio_only_on` unchanged. `capabilities_json` adds `"videoInWindow"`.
- Relay, native hosts: a call whose media is `video` with a host-media libp2p leg is a **window-video call**. Its libp2p
  leg in the window's `open` (the open, or `also`) gets `windowVideo: true` and the window's node fields (the
  `Client::Window` access) when known, else they follow in `op: "node"` (dual, enable) as for Windows window legs.
- Window → host `{ev:"video", ok}` for the current call: the first one counts, never forwarded. The libp2p engine's
  `Offer`/`Answer` of a window-video call is held until then and sent with `"media":"audio"` when `ok` is false (or
  the verdict is missing because the leg was dropped: the held event goes with the leg). Calls without window video:
  unchanged, nothing held.
- `window_local_url()` also for window-video legs (`node_approve`/`node_token` → `OpenApproval`, `StoreToken(Client::
  Window)`).
- `node_ready(call, engine: &NodeAccess, window: Option<&NodeAccess>)`: the engine starts with the native access, the
  window gets its own. `web.rs` passes `host.access(Client::Native)` and `host.access(Client::Window)` (replacing the
  single `node_client`); on Windows only the window access matters, as today.
- Rust tests in `call.rs`/`web.rs` with the code (open fields, page cannot set `windowVideo`, hold and release in
  caller/callee/dual/enable order variants, voice tag, drop forgets, approvals, caps per OS).

### Call window (`callWindow.ts`, markup, `[ui]`)
- `windowVideoLeg(open)` present → `createWindowVideo(open, …)` with `media: (access) => createCallLibp2p(access,
  deps, nodeHooks, { audio: false, preview: local })`; `voiceOnly()` then only when there is no window video (single,
  dual: `also`, enable) or its verdict was false.
- Wiring: Accept (`post accept` as today, then `video.accept()`), enable click (after "host", `video.enable()`),
  `answer` (dual: a chosen "host" libp2p leg with window video keeps the stage; `video.answer(t, m)`; `media: "audio"`
  → `voiceOnly()`), `node`, `drop`, camera toggle, `finish()`. `showLocal` must not reassign `#call-local` once the
  controller set it. Remote stream → `#call-remote` (frame sampling unchanged: every 3 s while `media === "video"`).
- `#call-video-note` (`role="status"`): "Camera unavailable: you still see them" / "Video unavailable". Debug panel
  (Debug mode only) may add "Video: N sent, M received".
- `window.radicaCallStats = () => (rtc ?? windowVideo)?.videoStats() ?? null` for the e2e (counts only, no content).

### Windows ↔ Linux/macOS interop (reasoning; no Windows machine in the harness)
- Same protocol names, `live` framing, `packChunk` bytes, VP8 (resolution travels in the bitstream, so Windows' camera
  size and Linux's 640x360 canvas decode on both). Audio: unchanged (TASK-092: Windows window ↔ native engine).
- Windows caller → new Linux callee: invite video, no `audioOnly` for libp2p → callee `c.media` video → verdict yes →
  accept video → Windows opens `/radica/call/video/1` to the Linux PeerId, which the Linux node routes to the window
  session; the Linux window opens to the Windows PeerId, whose window registered both protocols. Verdict no → accept
  `media: "audio"` → Windows `downgrade()`, as today.
- New Linux caller → Windows: invite video unless the verdict said no (then `media` audio or `audioOnly: ["libp2p"]`).
- Old (pre-096) Linux/macOS peers: their invite lists libp2p in `audioOnly` / their accept says audio → voice, as today.
- Key request `[3]`: old Windows never reads its sending channel (ignored), never sends one (key every 40 frames).

### Data / signed messages
None. `CallSignal` v1 unchanged; capability JSON +`videoInWindow` (additive); host ↔ window: `windowVideo`, window
`video` event, `media` on engine `offer`/`answer` events to the page (additive; `call.html` ships with the host).
No stored records, so no `legacy.ts` work.

### Moderation (AGENTS.md, 3 layers)
1. Local: remote video of window video plays in `#call-remote`, sampled every 3 s by `sampleFrame` and checked with
   `analyzeImageFile` by the page (`callGlue.ts`), blurred until checked and again after 15 s without a verdict
   (unchanged; the probe showed `sampleFrame` works on the canvas-stream path). No text content.
2. WoT/curators: unchanged (`canRing` before anything rings; hidden/blocked authors never reach a call window; a peer
   hidden mid-call ends it).
3. Manual: **Report** and **Hide Author** stay in the call window for single, dual and enable calls with window video.

### Known limits
- A minimized or hidden call window may throttle the capture loop (WebKit timer throttling); Windows' processor path
  does not have it. To be measured in test-5 (note only).
- A local node asks once more (the window's own grant) on the first video call; until approved the verdict times out
  at 4 s and that call is voice.

### CONTEXT.md terms (added by the architect)
**Window video**, **Video verdict**, **`videoInWindow`**, **Key request**; "Call window", "Call backend", "Node
grant", "Native libp2p engine" updated; decision entry "libp2p video on Linux and macOS".

## Tasks
- [x] [core] core-1: `callLibp2p.ts` element capture path when `MediaStreamTrackProcessor` is missing: `opts.preview` (`#call-local`) gets `srcObject`, `play()` with 5 s timeout, loop paced against a start time (50 ms), skip while `readyState < 2`, `drawImage` into a canvas of exported pure `fitFrame(w, h)` (fit 640x360, aspect kept, even), `VideoFrame(canvas, {timestamp µs})`, today's encode rule and `packChunk`; encoder reconfigured (key) on size change. MSTP path unchanged.
  > core: `fitFrame(w, h)` (null before a picture, never enlarges, even sides >= 2) and pure `nextGrab(t0, n, now)` (pacing: grab n+1 at `t0 + (n+1)*50`, missed slots skipped) exported. `createCallLibp2p(access, deps, hooks, opts?: CallLibp2pOptions)` with `opts.preview`; element capture runs when `globalThis.MediaStreamTrackProcessor` is not a function and the stream has video: `preview.muted`, `srcObject`, `play()` within 5 s (rejects with name `PlayTimeout`; no preview = `NotReadableError`), then `setTimeout` loop on `performance.now()`. Encoder shared by both paths through `videoEncoderFor(w, h)`: the MSTP path still configures once from its first frame (unchanged), element capture reconfigures + `needKey` on a size change. Audio still needs MSTP (audio mode on WebKit is not a use case).
- [x] [core] core-2: `callLibp2p.ts` video-only mode `{ audio: false }`: video-only `getUserMedia`, no `AudioContext`, register/open/gate only `VIDEO_PROTOCOL`, never `deps.onState`, `hooks.onVideoError(reason)` on node/codec failure, camera failure → receive-only + `onVideoError("camera")`, `protocol_taken` retried once after 1 s, `prepare` (connect + register, no device) usable before `answer`/`accept`, `connect()` reusing its session; `videoStats()` on both factories (`callMedia.ts` returns null). after: core-1.
  > core: `opts.audio: false` (`CallLibp2pOptions`). `hooks.onVideoError(reason: CallVideoError)` with `"camera"` (getUserMedia failed of any kind, play timeout, no preview: receive-only, camera released, `preview.srcObject = null`), `"encoder"` (encoder error or capture loop error: receive-only) and `"node"` (session closed: everything released as by `close()`; `accept` throws afterwards). Decoder errors keep today's recovery (fresh decoder at the next key), not fatal. Video-only never calls `onState` (no `connected()`/`lost()`), calls `onRemoteStream` only at the first decoded picture, gate resets non-video channels, opens nothing when receive-only. `connect()` is memoized: `prepare` then `answer` = one session (also on the Windows paths, which never connected twice). `prepare` now throws "ended" after `close()` before opening a socket. `accept({media:"audio"})` in video-only releases everything and sets `audioOnly`. Note for the UI: `videoStats()` is on `CallMedia` (`callMedia.ts` returns null); type `CallVideoStats` in `callMedia.ts`. Known: the encode rule `needKey || frames++ % 40 === 0` (unchanged from MSTP) sends two keys at the start, as Windows does.
- [x] [core] core-3: `callLibp2p.ts` `detectCallVideo(env)` (classes present, VP8 encoder config incl. `latencyMode: "realtime"` and decoder `isConfigSupported`, 2 s timeout → false) and key requests: `gap` on the receiving video channel → `wantKey` + send `[3]` on it (≤ 1/s); `[3]` read on the sending video channel → `needKey`; `keyRequests` counted in `videoStats()`. after: core-2.
  > core: `detectCallVideo(env = globalThis)`: false when `VideoEncoder.isConfigSupported`, `VideoDecoder.isConfigSupported`, `VideoFrame`, `HTMLCanvasElement.prototype.captureStream` or `navigator.mediaDevices.getUserMedia` is not a function, when either check is not `supported: true` or rejects, or after 2 s; encoder asked `{codec:"vp8", width:640, height:360, bitrate:600000, framerate:20, latencyMode:"realtime"}` (the exact config the encoder uses, `VIDEO_ENCODER_CONFIG`), decoder `{codec:"vp8", optimizeForLatency:true}`. `KEY_REQUEST = 3` exported. Receiver: `gap` on the current receiving video channel -> skip to the next key + `[3]` on that channel; also asked when the decoder starts over after an error. At most one per second (timer, released on close); counted in `videoStats().keyRequests` only when `send` had credit (no credit = the next gap tries again). Sender: a 1-byte `[3]` read on the current sending video channel sets `needKey`. Both modes (Windows too: additive, old peers ignore it).
- [x] [core] core-4: new `ui/src/callWindowVideo.ts`: `windowVideoLeg(open)` and `createWindowVideo(open, deps)` (caller single/dual: `prepare` at open or `node`, camera at the answer; callee Accept; enable + `node`; `answer(t, m)`; `drop`; verdict `{ev:"video", ok}` exactly once with the 4 s timeout, toggles, `close`, `stats`), imports only types. after: core-3.
  > core: `ui/src/callWindowVideo.ts`: `windowVideoLeg(open): { role: "caller" | "callee" | "enable"; access: CallNodeAccess | null } | null`, `createWindowVideo(open, deps: WindowVideoDeps)`, `VERDICT_TIMEOUT_MS = 4000`, types `WindowVideo`, `WindowVideoLeg`, `WindowVideoUnavailable = "voice" | "camera" | "video"`. Deps: `media(access, d)` where `d` = `CallMediaDeps & { onVideoError }` (pass `d` as the media deps and `d.onVideoError` in the hooks), `detect`, `post`, `onRemoteStream`, `onLocalStream`, `onUnavailable`. Controller: `accept()`, `enable()`, `node(m)`, `answer(t, m)`, `drop(t)`, `setCameraOff(on)`, `verdict` (getter), `localStream`, `stats()`, `close()`. A caller begins at creation (or at `node` when the open had no access). The timer runs from begin (detection included). Verdict posted once and never after `close()`/`drop`/WebRTC answer (the host forgets the hold with the dropped leg). `onUnavailable("voice")` right after a false verdict; `"camera"` on camera/encoder failure after a yes; `"video"` when the session closes or accept/answer fails after a yes. Imports `nodeAccess` from `callLegs.ts` (pure, no DOM), otherwise types only. The `windowVideo?: true` type fields on `OpenFields`/`WindowLeg` (core-5's) came with this commit so the module compiles.
- [x] [core] core-5: `calls.ts`: `callVideoInWindow()`, `callAudioOnly()` minus it; `windowVideo` on `OpenFields`/`WindowLeg`; `media?: "audio"` on window `offer`/`answer` events and the `video` host event type; controller: `Current.voice` from a caller's tagged offer (invite `media`/`audioOnly`, accept downgrade), a callee's tagged answer → `c.media = "audio"` before the accept.
  > core: `callVideoInWindow(): HostBackend[]` (caps `videoInWindow`, unknown names dropped, `[]` when absent or not an array); `callAudioOnly()` = `audioOnly` (or the `["rust"]` default) minus `callVideoInWindow()`. Types: `OpenFields.windowVideo`, `WindowLeg.windowVideo` (in core-4's commit), `CallWindowEvent` `offer`/`answer` `media?: "audio"`, `CallWindowHostEvent` `{ ev: "video"; ok: boolean }`. Controller: `Current.voice: CallTransport[]`, filled by a caller's `offer` with `media: "audio"`; `voiceLeg(c, t)` = `voiceHere(c.legs[t]) || c.voice.includes(t)`, used by `sendInvite` (invite `media`/`audioOnly`) and by the accept downgrade (`answer` op gets `media: "audio"`). A callee's `answer` with `media: "audio"` sets `c.media = "audio"` before `signal(c, "accept", d)`. Checked with a scratch copy of `calls.test.ts` (not committed): caller tagged -> invite `media: "audio"`, untagged -> video, callee tagged -> accept audio; the existing calls tests pass unchanged. Coordinator's points checked: the window's `post` adds `v: 1` and `call` to `{ev:"video", ok}`; `windowVideoLeg` reads `windowVideo` at the top level (single, enable) or in `also` (dual), and `node()` does not need it again.
- [x] [core] core-6: `call.rs` relay: `windowVideo` host field (stripped from the page), set with the window's node fields on a native host-media libp2p leg of a video call (open, `also`, or `op:"node"`); window `video` verdict (first wins, not forwarded); hold the libp2p engine `Offer`/`Answer` of a window-video call until the verdict, then send it, with `"media":"audio"` when false; a dropped libp2p leg forgets the hold; `window_local_url` covers window-video legs; `video_in_window_on(os)`; `node_ready(call, engine, window)`; Rust tests for each. after: merge of `feat/multi-backend-calls` (095 core-11 also edits `call.rs`).
  > core: done (`apps/desktop/src/call.rs`): `HOST_FIELDS` + `windowVideo`; `video_in_window()` / `video_in_window_on(os)`; `open` sets `windowVideo: true` on the libp2p leg (the open itself, or the rebuilt `also`) when the relay is native, the open has `media: "video"` and a libp2p leg; `node_ready(call, engine, window: Option<&NodeAccess>)`: the engine starts with `engine`, the window's node fields (`window`) go into the held `open` / `also` or follow as `op: "node"`, as for Windows window legs (`op: "node"` carries no `windowVideo`: the open already named the leg); a window-video call without `window` gets no node (the verdict times out), a Windows window leg without it fails like `node_failed`. Window `{ev:"video", ok}`: current call, `ok` boolean, window-video call with its libp2p leg and no verdict yet, else ignored; never forwarded. `engine_event` is now `&mut self`: a window-video call's libp2p `offer`/`answer` page event is held until the verdict, then sent (with `"media":"audio"` when false; once the verdict is in, later ones go at once with the same tag); `drop_leg(Libp2p)` (page `drop`, answer choosing WebRTC) and an engine leg failure before the answer forget the hold. `window_local_url()` also for window-video legs (approval + `StoreToken(Client::Window)`). Voice calls, Windows and webrtc-only calls: no `windowVideo`, nothing held. The existing native caller test now opens a voice call (its "no node for the window" assertion is the voice case). The `web.rs` call-site change rode along in this commit so it builds. Tests: `a_native_libp2p_video_leg_gets_window_video_and_the_window_s_own_node_access`, `the_page_cannot_set_window_video`, `a_window_video_offer_waits_for_the_verdict_which_stays_with_the_host`, `a_dropped_libp2p_leg_forgets_what_it_held`, `window_video_asks_the_user_and_keeps_the_window_s_grant`, caps rows in `each_desktop_offers_what_it_can`.
- [x] [core] core-7: `web.rs`: `capabilities_json` `videoInWindow`; pass `host.access(Client::Native)` and `host.access(Client::Window)` to `relay.node_ready` at its three call sites (drop `node_client`); caps test per OS. after: core-6.
  > core: done (`apps/desktop/src/web.rs`): `capabilities_json` adds `"videoInWindow": call::video_in_window()` (`["libp2p"]` on Linux/macOS, `[]` on Windows), `audioOnly` unchanged; `node_client` dropped, the node-ready call sites pass `host.access(Client::Native)` as the engine and `host.access(Client::Window)` as the window (`node_ready` runs when the native access exists; both are None together, same URL). There were two call sites, not three (`Ui::NodeStarted` and the `need_node` path after `perform`); landed in core-6's commit so it builds. `capabilities_follow_contract_1` checks `videoInWindow` and `audioOnly` for the build's OS; the per-OS table is in `call.rs`'s `each_desktop_offers_what_it_can`.
- [x] [ui] ui-1: `callWindow.ts`: create the window video controller for a window-video leg (`createCallLibp2p(access, mediaDeps, nodeHooks, { audio: false, preview: local })`, `detectCallVideo`, `post`), `voiceOnly()` only without window video or after a false verdict, wire Accept / enable / `answer` (dual "host" libp2p keeps video) / `node` / `drop` / camera toggle / `finish`, no `#call-local` reassignment, `window.radicaCallStats`. after: core-4, core-5.
  > note (builder-ts): `const wv = windowVideoLeg(m) && createWindowVideo(m, { media: (access, d) => createCallLibp2p(access, d, { ...nodeHooks, onVideoError: d.onVideoError }, { audio: false, preview: local }), detect: () => detectCallVideo(), post, onRemoteStream: mediaDeps.onRemoteStream, onLocalStream: () => {}, onUnavailable })`. `onUnavailable("voice")` -> `voiceOnly()`; `"camera"` -> "Camera unavailable: you still see them"; `"video"` -> "Video unavailable". The libp2p module sets `#call-local.srcObject` itself on WebKit (element capture); `onLocalStream` only tells it plays. Caller: `wv.answer(t, m)` on the host's `answer` (also single calls), `wv.drop(m.transport)`, `wv.node(m)`; callee: `post({ev:"accept"})` then `wv.accept()`; enable: after `enabler.enable()` resolves "host", `wv.enable()`, and `wv.node(m)` on `op:"node"`. Camera toggle -> `wv.setCameraOff(on)`. `finish()` -> `wv.close()`. `window.radicaCallStats = () => (rtc ?? null)?.videoStats() ?? wv?.stats() ?? null`.
  > ui: done (`ui/src/callWindow.ts`). `wv = createWindowVideo(m, windowVideoDeps)` on `open` when `windowVideoLeg(m)`, before the single/dual/enable branches; deps as the builder's note (`createCallLibp2p(access, d, { ...nodeHooks, onVideoError }, { audio: false, preview: local })`, `detectCallVideo()`, `post`, `mediaDeps.onRemoteStream`). `voiceOnly()` at open only without `wv` (single host media, dual all-host, enable host). `onUnavailable`: `"voice"` -> `voiceOnly()` (a dual caller whose WebRTC leg is the window's own waits for the answer: `chosen("host", "libp2p")` keeps the stage unless the verdict was false), `"camera"`/`"video"` -> camera button hidden + `#call-video-note` text (`"video"` also clears `#call-remote`). Wiring: Accept -> `post accept` then `wv.accept()`; enable click resolving "host" -> `wv.enable()`; `answer` -> `wv.answer(t, m)` (single calls with `wv`: t = libp2p), `drop` -> `wv.drop`, `node` -> `wv.node`, camera toggle -> `wv.setCameraOff` (plus the existing targets), `finish()` -> `wv.close()`. `showLocal` and `onLocalStream` set `#call-local.srcObject` only when it is not already that stream. `window.radicaCallStats = () => rtc?.videoStats() ?? wv?.stats() ?? null`. Without `windowVideo` (Windows, Android, voice, WebRTC-only) every path is the pre-096 one. Smoke-checked with a scratch copy of the callBackends fake-DOM window (not committed): no-codec verdict false -> voice for single caller, callee (only after Accept), enable (after `node`), dual rust+libp2p; no `windowVideo` -> voice at once, no post.
- [x] [ui] ui-2: `call.html` + `callWindow.css`: `#call-video-note` (`role="status"`, hidden by default) and its texts set from `callWindow.ts` (camera unavailable / video unavailable); optional "Video: N sent, M received" row in `#call-debug`. after: ui-1.
  > ui: done. `ui/call.html`: `<p id="call-video-note" class="call-note" role="status" hidden>` under `#call-audio-only`; `#call-debug-video-row` (`Video`, `<code id="call-debug-video">`, hidden). `ui/src/callWindow.css`: `#call-video-note` in `--text-main` (a call state, not a hint), wraps. `callWindow.ts`: `showVideoNote(text)` sets the note by `textContent` ("Camera unavailable: you still see them" / "Video unavailable"); `showVideoStats()` writes "N sent, M received" from `window.radicaCallStats()` by `textContent` (numbers floored, row hidden when null: WebRTC and host-only calls), on each `op: "debug"` and every second while the Debug panel shows.
- [x] [ui] ui-3: copy: `callPrivacy.ts` voice note → "On Linux and macOS libp2p video needs the system webview's VP8 video codec; without it libp2p calls are voice only.", `preferences.ts`, `index.html` `#calls-libp2p-note`, `#guide-modal` calls section (the three "voice only on Linux/macOS" sentences, local node asks once more for video), `updates.ts` new top entry (2026-12-13 or the merge date). after: ui-1.
  > ui: done. `ui/src/callPrivacy.ts`: `LIBP2P_VIDEO_NOTE` = the spec's VP8 sentence; `LIBP2P_VOICE_NOTE` now "On this device libp2p calls are voice only." (older host). `ui/src/preferences.ts`: the libp2p switch's note adds `LIBP2P_VIDEO_NOTE` when `callVideoInWindow()` has libp2p, `LIBP2P_VOICE_NOTE` when only `callAudioOnly()` has it (pre-096 host on Linux/macOS), nothing on Windows (no Linux/macOS sentence there any more). `ui/index.html`: `#calls-libp2p-note`'s static text = the VP8 sentence; guide `📞 Voice and video calls`: "Linux calls are audio only" -> Linux WebRTC audio only, libp2p video with VP8; the "Two ways to call" and "With both on" voice-only sentences reworded (VP8, older Radica); new `<p>` "libp2p video on Linux and macOS" (audio in the engine, picture in the window, works with Windows, the per-call check -> voice for both, camera failure -> "Camera unavailable: you still see them", "Video unavailable", a Local node asks once more on the first video call and that call is voice, macOS not tested yet); `🐞 Debug mode` mentions the window's video counts. `ui/src/updates.ts`: new top entry 2026-12-13 "Video in libp2p calls on Linux and macOS". For the tester: `CHANGELOG.md`/`README.md`/`CONTEXT.md` not touched (test-6).
- [x] [test] test-1: `ui/tests/callBackends.test.ts`: `fitFrame`; element capture with fake preview/canvas/encoder (paced grabs, skip before `readyState` 2, key on `needKey`, reconfigure on size change); video-only mode (only video registered/opened, no `onState` on stall, camera failure → receive-only, `protocol_taken` retry); key request both ways and `gap` → skip to key; `detectCallVideo` (missing class, unsupported, timeout); existing `packChunk` vector still passes. after: core-3.
  > test: (2026-12-13) `ui/tests/callBackends.test.ts` +17 tests (51 in the file): `fitFrame` (720p, 4:3, wide, portrait, never enlarged, odd/tiny/invalid sizes), `nextGrab` (paced, late timer, missed slots skipped); element capture on a fake `#call-local`/canvas/WebCodecs with `performance.now` and `setTimeout` on one mocked clock (video-only `getUserMedia`, preview `muted`+`srcObject` set by the module, no grab before `readyState` 2 or a size, 11 grabs in 500 ms at 50 000 µs steps, every `VideoFrame` closed, a throttled timer gives one grab not a burst; keys on `needKey` and every 40, no-credit drops and asks a key, deltas dropped until it, `encodeQueueSize > 2` skips, size change reconfigures the same encoder with a key, camera off disables the track, an ended track stops the loop); video-only mode (registers/opens/takes only video, no `AudioContext`, stream told only at the first picture, no `onState` on stalls/closes/16 s, callee answers on `prepare`'s session, `accept` media audio releases); camera `NotFoundError`/`NotAllowedError`/`NotReadableError`, a 5 s play timeout and a missing preview → receive-only + `onVideoError("camera")`, still decodes; encoder error → `encoder`, node close → `node`; `protocol_taken` retried once after 1 s, a second refusal / another code / audio mode rejects; key requests both ways (gap → skip to key + `[3]` only with credit and ≤ 1/s, stale channel asks nothing, decoder restart asks one; `[3]` on our sending channel → next frame key, other bytes or the receiving channel do not; a whole Windows-mode call asks too); `detectCallVideo` (exact configs, every missing class/method, unsupported/odd/rejected/thrown checks, 2 s timeout); `createCallMedia().videoStats()` null. The contract-8 `packChunk` vector still passes. FakeSocket gained `registerErrors`.
- [x] [test] test-2: `ui/tests/callWindowVideo.test.ts` (new): `windowVideoLeg` per open shape; caller single/dual, callee, enable order; verdict once (false on detect/connect failure and on timeout, true after register); camera only after the verdict, at the answer for a caller (single too) and never before Accept for a callee; `drop`/`answer` webrtc close; toggles; `close` releases. after: core-4.
  > test: (2026-12-13) new `ui/tests/callWindowVideo.test.ts`, 14 tests: `windowVideoLeg` for single/dual(`also`)/callee/enable opens, with and without node access, and every non-window-video shape; single caller (detect → prepare → verdict yes, no camera while ringing, camera at the answer, second answer ignored, `close` releases); answer before the verdict waits; voice-tagged or WebRTC answer and `drop("libp2p")` close (`drop("webrtc")` does not); no verdict after drop or a WebRTC answer; caller without access starts at `op: node` (once, needs a URL); callee nothing before Accept then answers `open.p2p`; enabling callee in both orders; verdict no without codecs, on detect rejection, prepare failure, 4 s timeout (detection included), posted once and nothing starts after; a late detection after the timeout; camera toggle kept then applied; after yes camera/encoder → `camera`, node → `video`, failed accept/answer → `video`; nothing told after close.
- [x] [test] test-3: `ui/tests/calls.test.ts`: caps with/without `videoInWindow` (old host: libp2p voice; new host: video), tagged offer → invite `media`/`audioOnly` (single and dual), tagged answer → accept `media: "audio"`, accept downgrade on a voice leg. after: core-5.
  > test: (2026-12-13) `ui/tests/calls.test.ts` +6 tests (78 in the file): `callVideoInWindow`/`callAudioOnly` for Linux/macOS with `videoInWindow`, a pre-096 host, Windows `[]`, invalid values, a browser; single Linux libp2p caller opens video (the page never sets `windowVideo`), untagged offer → video invite, tagged → voice invite and the voice accept passed on with `media: "audio"`, pre-096 host voice; tagged leg downgrades even when the accept says video; dual Linux caller (rust voice + window video: invite `video` + `audioOnly: ["webrtc"]`, tagged → `audio`, the rust leg chosen → answer `media: "audio"`); macOS dual (webview + window video); callee: tagged answer → accept `audio`, untagged → `video`, voice invite / caller `audioOnly: ["libp2p"]` / pre-096 host → audio.
- [x] [test] test-4: `cargo test -p radica-desktop` + `cargo clippy -p radica-desktop --all-targets` (core-6/7 tests), `npm test`, `npm run build`. after: core-7, ui-1, ui-2, ui-3, test-1, test-2, test-3.
  > test: (2026-12-13) `cargo test -p radica-desktop` (dev shell, target inside the worktree): 167 + 1 passed, 0 failed (incl. the six TASK-096 `call::tests` and `web::tests::capabilities_follow_contract_1`); `cargo clippy -p radica-desktop --all-targets`: only the 4 old warnings (audio.rs:117/125, host.rs:71, mesh.rs:26), none in call code; `npm test` 1314/1314 (after `npm ci` in `ui/` and `attester/`); `npm run build` ok.
- [x] [test] test-5: e2e `ui/testnet/e2e/call-video.mjs` (+ helpers in `lib.mjs`): Linux harness on a port of its own (never 7509/7510/7520), `--b`, `RADICA_CALL_FAKE_AUDIO=1`, WebKit mock camera, libp2p only on both, A presses Video call, B accepts: both windows "Connected", stage `data-media="video"`, no "Audio only"; `radicaCallStats()` on both: `sent` > 0 and `decoded` ≥ 40 within 10 s each way; `#call-remote` `videoWidth` > 0 and unblurred after a verdict; Report / Hide Author shown; camera off keeps the call; hang up closes both, rtc-node sessions/channels back to the pre-call values; no `/dev/video*` opened (095's `/proc/*/fd` scan); record fps with the A window minimized (known limit). Best-effort `ci:e2e` step `e2e-call-video` (`ci-e2e-lib.mjs`, `ciE2e.test.ts`). after: test-4, merge of `feat/multi-backend-calls`.
  > test: (2026-12-13) `ui/testnet/e2e/call-video.mjs` (results in `<run>/call-video.json`); `lib.mjs` gained `nodeLoad`/`loadBack` (moved from `call-matrix.mjs`), `callStats`, `deviceMonitor` (the media-check `/proc/*/fd` scan). Window video's **first live run**, harness port 7714, `--fresh --b`, `RADICA_CALL_FAKE_AUDIO=1`, WebKit mock camera, libp2p only on both, rtc-node downloaded into the harness xdg-data (no seeding needed). Run 20261213-172235 / -172542 and the ci-e2e run -173816 all pass: B rings "Incoming video call" (1.7–3.3 s), Report / Hide Author in both windows while ringing and during the call, both "Connected" 1.0–1.2 s after Accept, `data-media="video"`, no "Audio only", no video note; `radicaCallStats()` sent > 0 and decoded ≥ 40 each way 3.0–3.5 s after Connected (e.g. A 40/49, B 51/40); `#call-remote` 640x360 on both (local preview 640x360 from the mock's 1280x720); key requests 0. **fps** (10 s): 13.8–15.7 each way (run -172235 13.9/14.3; run -172542 6–7 while an unrelated freenet nix build loaded the CPU), camera off 10.1–10.8 (black frames, call kept), **A's window hidden** (unmapped: Xvfb has no WM to minimize): 1.1–1.2 fps (the known limit: WebKit throttles the timer-paced capture). rtc-node during the call 3/4 sessions/channels on each side (before 1/0), back to 1/0 after hang up on both; hang up 0.7–1.2 s (10.7 s once, in the ci run). Device scan: 0 opens of `/dev/video*`, `/dev/snd/*`, `/dev/media*` (874–949 scans, ~0.5 M fds, 42–51 processes per run). **Not verified live: unblur.** The page's frame verdict reaches both windows 0.1 s after the video plays, but it is the fail-closed "Blurred: the on-device filter could not check this video": the harness testnet does not publish the filter's heavy containers (`ModeratorWeb.gz.bin` under the `radica-filter` key answers 500), the documented harness limit; the script passes unblur when the filter loads and otherwise records the statuses. Fixed on the way: `nodeLoad` read the Debug view's previous rows (it keeps them until its fresh status returns), so "back to pre-call values" could pass on stale numbers; it now clears them first (call-matrix 4/4 again with it). Best-effort `ci:e2e` step `e2e-call-video` (+ `ciE2e.test.ts`, `CALL_STEPS`). `RADICA_HARNESS_PORT=7714 nix run .#ci-e2e`: exit 0, 13 passed, 0 failed, 0 failed (best-effort), 0 skipped (`e2e-call-video` 1 min 46 s, `e2e-call-matrix` 3 min 17 s). Safety: ports 7509/7510/7520/7640/7645/7690/7695/7696/7720–7730 and `.testnet/` never used (the 7510 node and `/home/maciej/radica/.testnet` change at 18:33 belong to someone's own `app:testnet` in the main checkout), no harness process left.
- [x] [test] test-6: rules check: moderation 3 layers on window video, `updates.ts`, guide, `CHANGELOG.md`, `README.md` (calls: libp2p video on Linux/macOS where the webview has VP8, macOS unverified, interop with Windows), `CONTEXT.md` terms; close the spec and its `ISSUES.md` row (macOS stays "unverified" in the README/guide until a Mac run). after: test-5, ui-3.
  > test: (2026-12-13) moderation: layer 1 the window-video stream feeds `#call-remote`, sampled every 3 s by the unchanged `sampleFrame` loop and checked by the page's unchanged `checkFrame` (blurred until checked, fail-closed: seen live); layer 2 unchanged (`canRing` before anything rings, `callGlue.ts` untouched); layer 3 Report / Hide Author in single, dual and enable windows (`callWindow.ts`, e2e). `updates.ts` 2026-12-13 entry on top; guide `📞 Voice and video calls` (libp2p video on Linux/macOS, VP8 check → voice for both, camera/video notes, Local node's second approval, macOS not tested) and `🐞 Debug mode`; `CHANGELOG.md` entry added; `README.md` calls section (Linux/macOS window video where the webview has VP8, voice fallback, Windows interop reasoned not run, macOS unverified, receive-only), harness scripts (`call-video.mjs`), Not covered (call-video unblur on the harness, Windows/macOS video), ci steps; `CONTEXT.md` terms (Window video, Video verdict, `videoInWindow`, Key request, decision entry) present, its ci-e2e line now names the three call steps.
