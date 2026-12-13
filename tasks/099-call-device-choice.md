# TASK-099: choose the camera and microphone for calls

## Context & Goal
Calls always use the default camera and microphone: the call window's `getUserMedia` (webview / WebCodecs paths,
`callMedia.ts`, `callLibp2p.ts`, TASK-096's video), and the native engines' cpal default input/output
(`apps/desktop/src/call_audio.rs`) for the Rust WebRTC and native libp2p backends. Goal (maintainer, 2026-12-13):
the user can choose the video input and the audio input (and, if cheap, the audio output) used for calls.

## Requirements (to be planned by the architect)
- A device choice in Settings → Voice & Video Calls and in the call window (switch during a call where the backend
  allows it), remembered per device; falls back to the default with a notice when the chosen device is gone.
- Webview paths: `enumerateDevices` + `deviceId` constraints (labels need a granted permission first).
- Native engines: list cpal input/output devices through the host and open the chosen one; the page never sees more
  than names and opaque ids.
- Harness/e2e: mock capture devices only (TASK-093 core-17/18); never real hardware.
- Docs per AGENTS.md; tests.

## Status
🟡 IN_PROGRESS
