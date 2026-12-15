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
🟢 DONE (2026-12-15)

## Reality check (2026-12-15)

Checked against `feat/cpal-pipewire` (= master 7caf7ffb). Nothing of this has shipped: `apps/desktop/Cargo.toml` pins
`cpal = "0.15"` (lock: 0.15.3), and `cpal` appears only in `apps/desktop/src/audio.rs` (voice notes) and
`apps/desktop/src/call_audio.rs` (both native call engines; `call_rtc.rs` / `call_libp2p.rs` only call into it; Spore
radio did not use cpal, CONTEXT.md decision 2026-12-15). No Nix package builds the desktop crate: `apps.desktop`,
`desktop-testnet*` and `ci-e2e` all run cargo inside a dev shell, and every shell (`default`, `testnet`, `e2e`,
`e2e-fedlink`) takes `devPackages`, so one edit there covers them all.

**Tried on a scratch copy** (cpal 0.18.2 with `pipewire` + `pulseaudio`, Linux-only target dep, `cargo update -p cpal`):
- In today's `nix develop`: fails in `libspa-sys` build script, `pkg-config` finds no `libpipewire-0.3` / `libspa-0.2`.
- With the flake's `linuxLibs` + `pipewire` and `devPackages` + `rustPlatform.bindgenHook` (Linux): `LIBCLANG_PATH`
  set, pipewire 1.6.11 found, `libspa-sys`, `pipewire-sys`, `pipewire`, `pulseaudio`, `cpal` all build. Only our own
  code fails, with exactly the breakages listed below. So the flake change is two items and enough.
- The lock gains `pipewire`/`pipewire-sys`/`libspa`/`libspa-sys` 0.10.1 (bindgen 0.72 `runtime`: dlopens libclang at
  build time; `system-deps` + pkg-config at link time) and `pulseaudio` 0.3.2, which is **pure Rust** (colinmarc's
  protocol client): no libpulse, no system dep. On macOS/Windows the bump drops `oboe`/`ndk` and moves CoreAudio to
  `objc2-*`; nothing new compiles there. cpal 0.18.2 MSRV 1.85.

**What breaks on 0.18 (compiler output), per use**
| Where | 0.15 code | 0.18 |
|---|---|---|
| `audio.rs:181` | `config.sample_rate.0` | `SampleRate` is a plain `u32` (0.17) |
| `audio.rs:195-219`, `call_audio.rs:417,441` | `build_*_stream(&config, ...)` | `StreamConfig` is `Copy`, passed by value |
| `call_audio.rs:381-385` `is_lost` | `match StreamError::{DeviceNotAvailable, BackendSpecific{err}}` + ALSA string `"No such device"` | one `cpal::Error`, `e.kind()` -> `ErrorKind` (`#[non_exhaustive]`); ALSA now maps `ENODEV`/`ENOENT` to `DeviceNotAvailable` itself, so the string test goes |
| `call_audio.rs:393` `stream_error` | `FnMut(cpal::StreamError)` | `FnMut(cpal::Error)` |
| `call_audio.rs:411,436` `capture`/`playback` | `Result<_, cpal::BuildStreamError>` | `Result<_, cpal::Error>` |
| `call_audio.rs:155,491,502` | `d.name()` | **removed** in 0.18: `description()?.name()` (human name) or `id()?` (`DeviceId`, `Display`/`FromStr`, e.g. `pipewire:alsa_input.pci-...`) |
| `call_audio.rs:870-888` tests | build `StreamError::BackendSpecific { err: BackendSpecificError {..} }` | `cpal::Error::new(ErrorKind::..)` / `Error::with_message(..)` |

Behavioural changes that touch us:
- **Explicit `play()`**: already there (`audio.rs` `stream.play()`, `open_input`/`open_output` `input.play()`,
  `output.play()`). Nothing to add; keep it.
- **Default config prefers 48 kHz** (fine, both paths resample) and **ranks `I32`/`I24` above `I16`**: our matches
  handle only `F32`/`I16`/`U16`, so a device whose default is `I32`/`I24` (ALSA `hw:` without F32) would now fail with
  "unsupported format". Add `I32` and `I24` (`cpal::I24`, a `SizedSample`) arms, generic over `T` as `call_audio.rs`
  already is; `audio.rs` gets the same generic shape.
- **Device lost** on 0.18: PipeWire sends `DeviceNotAvailable` ("Device disconnected" for a chosen node, "default
  device removed"), `StreamInvalidated` when the stream dies, and `DeviceChanged` when the *default* moved and the
  stream already rerouted itself. ALSA: `DeviceNotAvailable` from errno. So `is_lost` = `DeviceNotAvailable |
  StreamInvalidated`; `DeviceChanged` is logged only (the stream keeps playing on the new default; reopening would
  be a needless glitch). PipeWire's chosen-device streams no longer auto-reroute (0.18.2), which is what TASK-106's
  fallback wants.
- **Device ids (TASK-106)**: `device_id` hashes `name()`, which is gone. Hash the host's stable `DeviceId` string
  (`d.id()?.to_string()`, host-prefixed, unique per node; descriptions can repeat and PipeWire's are localized), keep
  the label from `description()?.name()`. The id formula stays `sha256("radica-call-audio:"+dir+":"+key)[..8]` hex;
  only the key changes. Ids are page storage, this device only, never durable or on the wire (CONTEXT "Call device
  choice"), so no `legacy.ts` reader: an old ALSA-era id is "not there" and falls back to the default with the
  existing note (`fallback_*`, `#call-device-note`); the page's label join (`callDevices.ts`) may still find it when
  labels match, and PipeWire's human names ("Built-in Audio Analog Stereo") match WebKit's labels better than ALSA PCM
  names did. The fake path (`RADICA_CALL_FAKE_AUDIO=1`) keeps its names as both key and label, so fake ids and
  `e2e-call-devices` are unchanged.
- **Harness isolation still holds**: cpal picks PipeWire only if `pipewire-0` exists in `$PIPEWIRE_RUNTIME_DIR` or
  `$XDG_RUNTIME_DIR` (or its parent), PulseAudio only via `$PULSE_SERVER` / `$PULSE_RUNTIME_PATH` /
  `$XDG_RUNTIME_DIR/pulse/native`. `harnessEnv` drops the first ones and sets a private, empty `XDG_RUNTIME_DIR`
  (`.testnet-harness/runs/<run>/xdg-runtime`), so harness apps get ALSA, i.e. the run's null-device `alsa.conf`. Note
  the parent-dir fallback: the private runtime dir's parent is the run dir, never `/run/user/<uid>`, so it is safe;
  a test should pin that.

**Problems found: two maintainer decisions (D1, D2)**

- **D1. PulseAudio backend: 2 s latency, fix unreleased.** cpal's PulseAudio host with `BufferSize::Default` (what
  `supported.into()` gives us) sends `BufferAttr` all `u32::MAX`, i.e. server defaults, which the protocol docs put at
  "something like 2s" (record `fragsize`, playback `tlength`; no `ADJUST_LATENCY` unless `Fixed`). Calls would carry
  up to ~2 s mic delay and speaker buffer, and a voice note could lose its last chunk on Stop. `BufferSize::Fixed` on
  record is the stall fixed by RustAudio/cpal#1387 (`max_length` = `fragsize`), merged 2026-11-02, **not in 0.18.2**
  (released 2026-08-16; the `handy-cpal` fork carries it). The PulseAudio host is used only where no PipeWire socket
  exists (pure-PulseAudio desktops, e.g. Ubuntu 22.04); there ALSA already reaches PulseAudio through its pulse
  plugin, as today.
  *Recommended:* ship `pipewire` only now (PipeWire > ALSA), add `pulseaudio` in a follow-up once a cpal release has
  #1387, with `BufferSize::Fixed` (20 ms) for call streams on that host. Alternatives: (b) enable it now with
  `Fixed` playback and `Default` record (calls lag on Pulse-only systems); (c) `[patch.crates-io]` cpal to the
  #1387 merge commit or `handy-cpal` (unreleased code in release builds).
- **D2. Linux release build and runtime linking.** `pipewire-sys` links `libpipewire-0.3.so.0` dynamically, so the
  released Linux binary will not *start* on a system without that library (today it needs libasound + WebKitGTK).
  libpipewire is present by default on current Ubuntu/Fedora/Debian 12 desktops, but not everywhere. Also cpal enables
  `pipewire/v0_3_53`, while `desktop.yml` builds Linux on `ubuntu-22.04`, whose `libpipewire-0.3-dev` is 0.3.48: the
  bindings very likely fail to build there (to be confirmed by core-6). Options: (a) move the Linux release job to
  `ubuntu-24.04` (pipewire 1.0.5; raises the binary's glibc floor from 2.35 to 2.39, dropping Debian 12 / Ubuntu
  22.04 / RHEL 9 users); (b) stay on 22.04 and install newer PipeWire headers from a PPA (keeps the glibc floor; the
  binary only uses 0.3 ABI symbols, but this is unverified); (c) do not enable `pipewire` in release builds (no gain).
  *Recommended:* (b) if core-6 shows it builds and runs, else ask again. Everything Nix-based (dev shells, e2e CI) is
  unaffected (nixpkgs pipewire 1.6.11).

The rest of the spec (port, ids, `is_lost`, flake, CI apt deps, docs) does not depend on D1/D2. Tasks that do are
marked **(D1)** / **(D2)**.

## Plan

Reuse: no new module. `call_audio.rs` stays the one place that opens call devices (`list_devices`, `devices_for`,
`open_either`, `chosen_device`, `open_input`/`open_output`, `capture`/`playback`, `stream_error`/`is_lost`, the fake
path); `audio.rs` keeps its own worker but borrows the generic sample shape of `call_audio.rs::capture`.

Files touched
- `apps/desktop/Cargo.toml`: base dep `cpal = "0.18"`; under the existing `[target.'cfg(target_os = "linux")'.dependencies]`
  table (next to `libc`) `cpal = { version = "0.18", features = ["pipewire"] }` (+ `"pulseaudio"` per D1). Cargo merges
  the target-specific features into the same package on Linux only, so macOS/Windows get plain 0.18 (CoreAudio /
  WASAPI, no new deps). `apps/Cargo.lock` via `cargo update -p cpal` (only cpal's tree moves; `--locked` builds in CI).
- `apps/desktop/src/call_audio.rs`: the port above; `list_of` takes `(key, name)` pairs (id from key, label from
  name, dedupe by key, empty labels dropped); `device_id(dir, key)` docs say key = cpal's `DeviceId` string;
  `list_devices` maps each device to `(d.id()?.to_string(), d.description()?.name())`; `chosen_device` matches on
  `device_id(dir, &d.id()?.to_string())`; `open_either`'s label from `description()`; `is_lost(&cpal::Error)` by
  kind; `stream_error` takes `cpal::Error`, logs `DeviceChanged` as "rerouted to the new default"; `capture` /
  `playback` return `cpal::Error`, take `StreamConfig` by value; `I32`/`I24` arms in `open_input`/`open_output`; the
  `list_devices` doc no longer claims "opens every PCM" except on ALSA; fake path: `fake_list` passes names as keys.
- `apps/desktop/src/audio.rs`: `sample_rate` as `u32`, config by value, one generic capture closure over
  `T: SizedSample, f32: FromSample<T>` with `F32`/`I16`/`U16`/`I32`/`I24` arms (replacing the hand-written
  `i16`/`u16` normalisation), error texts unchanged.
- `flake.nix`: `linuxLibs` + `pipewire` (headers + `.pc` for libpipewire-0.3 and libspa-0.2, runtime lib for
  `nix run .#desktop`); `devPackages` + `rustPlatform.bindgenHook` on Linux (sets `LIBCLANG_PATH` and
  `BINDGEN_EXTRA_CLANG_ARGS` with the cc-wrapper's include paths; needed by bindgen's `runtime` libclang); comment
  "cpal needs ALSA" -> "cpal needs ALSA and PipeWire (bindgen)". Applies to `default`, `testnet`, `e2e`, `e2e-fedlink`
  through `devPackages`. `flake.lock` unchanged (both are in the pinned nixpkgs). macOS shells unchanged.
- `.github/workflows/nodejs.yml` (ubuntu-latest, runs `npm test` -> `cargo test` for apps) and
  `.github/workflows/desktop.yml` (Linux matrix row): apt `libpipewire-0.3-dev libspa-0.2-dev libclang-dev` beside
  `libasound2-dev`; desktop.yml's Linux runner/PPA per D2. `e2e.yml` needs nothing (Nix shell).
- Docs: `CHANGELOG.md` (5.9.x/next block, **IMPROVED**), `CONTEXT.md` (terms below; "Native device id" key change),
  `README.md` (Linux build deps line, if it lists apt packages; Key Features mention of `cpal` native mic: "PipeWire
  on Linux"), `ui/src/updates.ts` (one entry: Linux mic and speaker via PipeWire, readable device names in
  Settings -> Voice & Video Calls -> Choose...). `#guide-modal`: no new capability, no change.

Data / signed messages / wire: none. Native device ids are opaque page storage (not durable, not signed, not on the
wire); the key change is a one-time fallback to the default device, handled by the existing TASK-106 fallback.

Moderation (AGENTS.md, 3 layers): not applicable. This changes which OS audio API captures and plays; it creates,
publishes or displays no new user content. Voice notes keep their existing pipeline (`chatMedia.ts` / walkie-talkie
moderation unchanged), calls are live and unchanged.

New `CONTEXT.md` terms: **Linux audio host** (cpal's runtime pick on Linux: PipeWire when its socket exists, else
[PulseAudio, per D1,] else ALSA; the harness forces ALSA's null device); **Native device id** amended (key = cpal
`DeviceId` string, TASK-117; ALSA-era ids fall back once); **Device lost** kinds (`DeviceNotAvailable`,
`StreamInvalidated` reopen; `DeviceChanged` = already rerouted, log only).

## Tasks

- [x] [core] core-1: `apps/desktop/Cargo.toml` cpal 0.18 base + Linux-only `features = ["pipewire"]` (add `"pulseaudio"` only if D1 says so); `cargo update -p cpal` in `apps/`; nothing else in the lock moves. **(D1)**
- [x] [core] core-2: `flake.nix`: `pipewire` in `linuxLibs`, `rustPlatform.bindgenHook` in `devPackages` (Linux only), comment; check `nix develop` (default) and `nix develop .#e2e` both print `LIBCLANG_PATH` and `pkg-config --modversion libpipewire-0.3`.
- [x] [core] core-3: port `call_audio.rs` (after: core-1): `cpal::Error`/`ErrorKind`, config by value, `is_lost` = `DeviceNotAvailable | StreamInvalidated`, `DeviceChanged` logged only, `list_of((key, name))`, ids from `DeviceId` string, labels from `description().name()`, `I32`/`I24` arms, docs; update the in-file tests so they compile (`Error::new(ErrorKind::..)`, `list_of` pairs) with the same assertions.
- [x] [core] core-4: port `audio.rs` (after: core-1): `u32` sample rate, config by value, generic capture over `SizedSample` with `F32/I16/U16/I32/I24`.
- [x] [core] core-5: `.github/workflows/nodejs.yml` + `desktop.yml` apt deps `libpipewire-0.3-dev libspa-0.2-dev libclang-dev` (after: core-1).
- [x] [core] core-6: D2 spike: build the Linux release target against Ubuntu 22.04's libpipewire 0.3.48 (container or a PR run of `desktop.yml`); if it fails, apply D2's chosen option to `desktop.yml` and record the result here under core-6. **(D2)**
  > core-6 result (2026-12-15, builder): a scratch crate with `cpal = "=0.18.2"` (`pipewire` + `pulseaudio`) in
  > `ubuntu:22.04` (libpipewire-0.3-dev 0.3.48) **fails** in `libspa` 0.10.1 (7 errors, e.g. `video/raw.rs` `modifier`
  > i64 vs u64: headers older than the bindings expect). In `ubuntu:24.04` (1.0.5) it builds; `ldd` shows
  > `libpipewire-0.3.so.0`, `libasound.so.2`, `libc.so.6`. Applied D2: `desktop.yml` Linux row `ubuntu-24.04` (+ comment
  > on the glibc 2.39 / libpipewire runtime floor). The full release build is first proven by the PR's `desktop.yml` run.
- [x] [ui] ui-1: `ui/src/updates.ts` entry (2026-12-15 or ship date): Linux microphone and speaker go through PipeWire when it runs; device lists in Settings -> Voice & Video Calls -> Choose... show real device names; a microphone or speaker chosen before falls back to the default once and must be chosen again.
- [x] [test] test-1: in `call_audio.rs` tests (after: core-3): `is_lost` true for `DeviceNotAvailable` and `StreamInvalidated`, false for `DeviceChanged`, `Xrun`, `BackendError`; `stream_error` tells `lost` once for repeated `DeviceNotAvailable`, never for `DeviceChanged`; `list_of` dedupes by key and keeps two devices with the same label but different keys; `device_id` vector for a `pipewire:`-style key; `fake_list` ids unchanged from before (pin today's values).
- [x] [test] test-2: `ui/tests/testnetHarness.test.ts`: `harnessEnv` drops `PIPEWIRE_RUNTIME_DIR`, `PIPEWIRE_REMOTE`, `PULSE_SERVER`, `PULSE_RUNTIME_PATH` and sets `XDG_RUNTIME_DIR` under the run dir (so cpal's PipeWire/Pulse probes find no socket); add what is missing.
- [x] [test] test-3: run `cargo test --locked --manifest-path apps/Cargo.toml -p radica-desktop` and `cargo clippy` in `nix develop`; `npm test`; `npm run build` (after: core-1..4, ui-1).
- [x] [test] test-4: CI e2e sequence `nix run .#ci-e2e` (own `RADICA_HARNESS_PORT`), at least `desktop-test`, `desktop-build`, `e2e-call-matrix`, `e2e-call-devices` green; `.testnet-harness/ci/` summary; confirm from the run's app log that the harness apps used ALSA (no PipeWire/Pulse connect) (after: test-3).
- [x] [test] test-5: docs: `CHANGELOG.md` IMPROVED entry with files, `README.md` (Linux build deps / cpal PipeWire mention), check `CONTEXT.md` terms match the shipped code (D1 outcome), close the spec and the `ISSUES.md` row (after: test-4).
  > test result (2026-12-15, tester): `cargo test --locked -p radica-desktop` 220+1 passed; clippy: only the 4 warnings
  > already on master (`audio.rs` collapsible `if`s, `host.rs`, `mesh.rs`); `npm test` 1682/1682; `npm run build` ok;
  > `nix run .#ci-e2e` (port 7670, `RADICA_E2E_CALL_REQUIRED=1`): 19 passed, 0 failed, 1 skipped (`e2e-fedlink`, tools
  > not in shell), incl. `desktop-test`, `desktop-build`, `e2e-call-matrix`, `e2e-call-devices`. A separate harness run
  > with `RADICA_CALL_FAKE_AUDIO` unset opened Choose… (real `list_devices`): the app maps `libpipewire` and `libasound`
  > but its env has no `PIPEWIRE_*`/`PULSE_*`, its private `XDG_RUNTIME_DIR` holds no `pipewire-0`/`pulse`, it has no
  > socket to a sound server, and the native list is empty (ALSA null device).

Note for core-3/core-4 owners: real-device behaviour (PipeWire mic/speaker, unplug) cannot be tested in the harness
(no sound server by design, and no real devices per project rules); leave a manual check for the maintainer in the PR:
voice note + a call on a PipeWire desktop, unplug a USB headset mid-call.

## Decisions (maintainer, 2026-12-15)
- D1: ship both `pipewire` and `pulseaudio` features now (cpal 0.18.2 from crates.io; PulseAudio-only systems accept the
  default-buffer latency until a cpal release carries #1387).
- D2: move the Linux release job to ubuntu-24.04 (glibc floor 2.39; Debian 12 / Ubuntu 22.04 no longer run the release).
