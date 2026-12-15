# TASK-117: Linux microphone and speaker through PipeWire / PulseAudio

## Context & Goal
The desktop app records voice notes (`apps/desktop/src/audio.rs`) and runs native call audio
(`apps/desktop/src/call_audio.rs`) through `cpal` 0.15, whose only Linux backend is ALSA. On today's desktops
(PipeWire or PulseAudio servers) that means going through the ALSA compat plugin: device lists show raw PCM names
(`hw:`, `plughw:`, `dmix`…), listing opens every PCM (slow), and devices the sound server owns can be busy.
`cpal` 0.18 (2026-06) ships native `pipewire` and `pulseaudio` backends and, with several compiled in, picks the best
available at runtime: PipeWire > PulseAudio > ALSA.

Goal: on Linux the app's microphone and speaker go through PipeWire when it runs, else PulseAudio, else ALSA.

## Requirements
- Bump `cpal` to 0.18 with the `pipewire` and `pulseaudio` features, Linux only; macOS/Windows unchanged.
- Port to 0.18's breaking changes (unified `cpal::Error`, explicit `play()`, `StreamConfig` by value, device naming),
  keeping TASK-106 device ids, the device-lost detection (`is_lost`) and the fake-audio test path working.
- The flake's Linux libs (dev shells, e2e shells, packaged desktop build) gain what the new backends link against.
- Unit/cargo tests pass; CI e2e sequence passes in the harness (which has no sound server: ALSA/fake fallback).
- Docs: CHANGELOG, CONTEXT.md (audio backend order).

## Status
⚪ TODO
