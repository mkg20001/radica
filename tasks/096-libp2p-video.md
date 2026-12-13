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
🟡 IN_PROGRESS
