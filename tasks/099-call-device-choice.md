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
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
Nothing of this has shipped: no `enumerateDevices`, `deviceId`, `setSinkId` or `replaceTrack` anywhere in `ui/src`, no
`input_devices`/`output_devices` in `apps/desktop/src`, no device entry in `ui/src/updates.ts`. The spec still rests on
code that exists (no River / community rooms involved). What the code does today:
- **Webview capture** is three plain `getUserMedia` calls with no device: `callMedia.ts` `open` (`{audio: true, video}`),
  `callLibp2p.ts` `capture` (Windows, `{audio: {channelCount: 1}, video: {640x360, 20 fps}}`) and `captureVideo`
  (window video, camera only). Dual-call legs (`callLegs.ts`) prepare without devices and open them on the chosen leg at
  `accept` (deferred capture); window video (`callWindowVideo.ts`) opens the camera after its verdict.
- **Where webview audio is used**: Windows (webview WebRTC, libp2p in the window) and macOS (webview WebRTC). On Linux the
  webview captures only the camera (window video); all audio is native (`backends_on`: `rust`, `libp2p`).
- **Native audio** (`call_audio.rs` `devices()`) opens `default_input_device()` / `default_output_device()` of cpal's
  default host; both engines take it as `open: FnOnce() -> Result<(Io, G)>`, run on the engine thread, and already
  replace `io` in place inside the session loop (`audio.open(&mut io)` at a deferred accept), so reopening with another
  device mid-call reuses an existing pattern. `RADICA_CALL_FAKE_AUDIO=1` (debug builds) swaps in a silent fake.
- **cpal 0.15.3** (`Cargo.toml` `cpal = "0.15"`, source read in the registry): `input_devices()`/`output_devices()`
  filter `devices()` by supported configs; `Device::name()` is the only label (on ALSA the PCM hint name, e.g. `default`,
  `pipewire`, `sysdefault:CARD=…`); there is no stable device id in 0.15. On ALSA enumeration **opens every PCM hint**
  and skips the ones that fail, so a hw device busy in the current call can vanish from a list taken mid-call.
- **Relay** (`call.rs`): page `open` fields pass through to the window except `HOST_FIELDS` (stripped); window → page
  events are a fixed allow-list; there is no page → host settings channel for calls besides `open` (and `rtc:` `config`
  for rtc-node). The call window loads `radica://localhost/call.html` (WebView2: `https://radica.localhost`) in its own
  persistent `WebContext` (`{webview}-call`) and has no access to the page's storage; it learns everything from `open`.
- **Settings** (`preferences.ts` `initCallSettings`, `#settings-calls-section`): two switches, engine, rtc-node. The
  page runs in the node's sandboxed iframe: it cannot capture, so it cannot list webview devices itself either.

**WebKitGTK probe (2.54.3, the flake's nixpkgs).** A standalone WebKit2 4.1 view with
`enable-mock-capture-devices`, on a private `xvfb-run -a` display, ephemeral context, no network port, no harness run
needed (results hold for the harness, which uses the same setting):
- Before any grant: `enumerateDevices()` = one `audioinput` + one `videoinput`, both with empty `label` and `deviceId`
  (that is the "one audio + one video device" seen so far).
- Labels are revealed **per granted kind**: after `getUserMedia({audio})` 4 microphones ("Mock audio device 1"…"4") and
  still one masked camera; after a video grant 2 cameras ("Mock video device 1", "Mock video device 2"). So the mock set
  already has more than one device of each input kind: no extra mocking is needed for e2e switching.
- No `audiooutput` entries, `HTMLMediaElement.prototype.setSinkId` and `selectAudioOutput` undefined: **no speaker choice
  in WebKitGTK** (macOS WKWebView expected the same, unverified).
- `{deviceId: {exact: id}}` opens that device (`cam2`/`mic2` labels matched); an unknown exact id rejects with
  `OverconstrainedError`; a bare `deviceId: "gone"` (ideal) **silently opens the default**. So: `exact`, catch, retry
  default, and tell the user.
- `track.getSettings().deviceId` equals the enumerated id; `ondevicechange` exists; a second `getUserMedia` while the
  first track is live leaves it `live` (switching can open the new device before stopping the old one).
- `deviceId`s are hashed per origin with a per-profile salt (random in the ephemeral probe). The call window's context is
  persistent, so ids should survive restarts; not verified here, hence every choice also keeps its label for matching.
- Incident while setting the probe up: one attempt put the whole Nix closure's GStreamer plugin dirs on the path, which
  loaded the libcamera plugin; its camera manager **enumerated** (did not open for capture) the machine's USB camera. The
  next runs used only the flake's GStreamer list (gstreamer, base, good, bad, libav) and a private registry file. The
  harness already uses that list; test-5 keeps 096's `/dev/video*` check.

**WebView2 / Windows (no Windows machine here, by Chromium's documented behaviour, to verify on a Windows run).** Labels
after a grant in the document, `audiooutput` listed, `HTMLMediaElement.setSinkId` available; ids per origin + profile.
The window's permission handler allows camera/microphone, so the window asks with `getUserMedia` before listing.

**Decisions taken in the Plan (no product change of course, so not stopping):** the device list for Settings comes from
the **call window opened without a call** (device setup), because only that origin can list and its ids are the ones
calls use; one choice per kind joins the webview and native spaces by label; speaker choice only where it can apply
(native engines everywhere, webview paths only where `setSinkId` exists, i.e. Windows).

## Plan

### Overview
The choice is the page's (page storage `radica_call_devices`, this device only), sent to the host in every call `open`
(`devices`, page-set, sanitized and rebuilt by the host) and passed on to the window. The window applies the webview
part (`deviceId` exact constraints, `setSinkId`), the host the native part (cpal device by opaque id). The window has a
**Devices** menu that switches mid-call and posts the new choice (`ev:"devices"`), which the host applies to its engines
and forwards to the page, which saves it. Settings → Voice & Video Calls gets a "Camera and microphone" row whose
**Choose…** opens the call window in **device setup** mode (no call): lists, camera preview, Save. A chosen device that is
gone falls back to the default with a notice, and stays chosen for when it comes back.

### Reuse
- `call.rs` relay: `strip_host_fields`, the `debug_info` pattern (rebuild page-set JSON from known fields), held `open`
  until ready (`send_open`, `holds_open`), `tell_window`, `closed_by_user`, `perform`.
- `call_audio.rs`: `devices()` body becomes `devices_for(choice)`; `Audio::later/now/open` gains `switch`; the
  `fake_devices` debug path grows a fake list. Engines keep `Cmd` + `select!` loops; `HostEngines::set_muted` pattern for
  `set_devices`.
- `callLegs.ts` / `callWindowVideo.ts`: store-until-chosen pattern of `setMuted`/`setCameraOff` for `setDevices`;
  `legDeps(t)` forwards only the chosen leg's callbacks.
- `callMedia.ts` `prepare` senders (`replaceTrack` already used at `accept`), `applyToggles`; `callLibp2p.ts`
  `videoEncoderFor` (reconfigure + `needKey` on size change), `grabFrames`/`encode` loops that end with their track,
  `showPreview`.
- `calls.ts` settings helpers (`safeStorage`, `readCaps`), `callGlue.ts` window-event routing; `preferences.ts`
  `initCallSettings`; harness `RADICA_CALL_FAKE_AUDIO=1`, mock capture, call-window inspector (`radicaCallStats`).

### Data shape (new module `ui/src/callDevices.ts`, pure, imports only types)
```ts
type DeviceKind = "audioIn" | "videoIn" | "audioOut";
/** One chosen device. `label` joins the spaces; `web`: the call window's deviceId; `native`: the host's opaque id. */
type DeviceRef = { label: string; web?: string; native?: string };
/** Absent kind = system default (today's behaviour). */
type CallDevices = Partial<Record<DeviceKind, DeviceRef>>;
type NativeDevice = { id: string; label: string };
type NativeDeviceList = { inputs: NativeDevice[]; outputs: NativeDevice[] };
```
- Limits (TS `parseCallDevices` and Rust `devices_of` agree): only the three kinds; `label` 1–128 chars after trim;
  `web` 1–256 printable ASCII; `native` exactly 16 lowercase hex; anything else dropped (kind or field).
- `resolveDevice(ref, list, space)`: id in that space, else exact label (trimmed, case-insensitive), else `null`
  (default + notice). `mergeDeviceLists(web, native)`: options by label, each with the ids it has in either space.
- `openCapture(md, want)`: per kind `{deviceId: {exact}}` when a ref resolves; on `OverconstrainedError`/`NotFoundError`
  retries that kind without a device and returns `fallback: DeviceKind[]`. Base constraints stay the callers' (640x360,
  20 fps, `channelCount: 1`).
- `listWebDevices(md, kinds, {output})`: `enumerateDevices`; for a wanted kind with empty labels, one `getUserMedia` of
  exactly those kinds, tracks stopped, enumerate again; `audiooutput` only with `output` (setSinkId present).
- Storage: `radica_call_devices` (JSON) in `calls.ts` next to the call settings: not registered as durable or hashSafe
  (ids mean nothing on another device; labels stay off the delegate). Empty choice removes the key.
- **Native opaque id**: first 16 hex of `sha256("radica-call-audio:" + "in"|"out" + ":" + cpal name)` (`sha2`, `hex`
  already deps). The page and window see only these ids and the names.

### Wire (all `v: 1`, additive; no signed message or call signal changes, `legacy.ts` not involved)
- Capability: `callCapabilities().devices: true` (new host). The page sends `devices` / `op:"setup"` only then; an old
  host never gets them, an old page never sends them (defaults, as today). The window shows its Devices menu only when
  `open.devices` is an object, so Android (shares `callWindow.ts`, no capability) is unchanged.
- Page → host: `open.devices: CallDevices` (rebuilt by the host, never a host field); `{op:"setup", devices}`.
- Host → window: `open.devices`; `{op:"setup", call:"setup", devices, native: NativeDeviceList|null, web:{audio, video}}`
  (`web.audio` = this host uses webview audio: `webview` in backends or libp2p not native; `web.video` = any video path);
  `{op:"native_devices", call, list}`; `{op:"device_state", call, input, output, fallback: ("audioIn"|"audioOut")[]}`
  (labels the engine actually opened, after each open/switch).
- Window → host: `{ev:"devices", call, devices}` (forwarded to the page rebuilt; the native part also goes to running
  engines), `{ev:"list", call}` (host-only: enumerate native devices), `{ev:"done", call:"setup"}` (host-only: close).
- Host → page: `{ev:"devices", call, devices}`; setup refused during a call: `{ev:"error", call:"setup", code:"busy"}`;
  setup window closed: `{ev:"closed", call:"setup"}`.
- Relay rules: `call:"setup"` is reserved (a page `open` with it is refused); setup is not a call (`busy()` false, no
  engines, no node); a page `open` while setup is open closes the setup window first; setup accepts only `ready`,
  `devices`, `done` from its window (no `frame`, `report`, `hide`, `offer`…).

### Native engines (`[core]`, Rust)
- `call_audio.rs`: `AudioChoice { input: Option<String>, output: Option<String> }` (opaque ids); `list_devices()`
  (default host, `input_devices`/`output_devices`, names, de-duplicated; errors → empty list); `devices_for(&choice)`:
  only with a choice set it enumerates and matches ids, else today's defaults; returns `Opened { input, output:
  Option<String> (labels), fallback }`. Debug `RADICA_CALL_FAKE_AUDIO=1`: list = "Fake microphone 1/2", "Fake speaker
  1/2" (ids by the same hash), opening records which was opened; unknown id → default + fallback.
- `Audio` takes `FnMut(&AudioChoice)`, keeps the choice; `switch(&mut io, choice)`: not opened yet (deferred) → stored;
  opened → drop the old guard, open the new one (a hw PCM cannot be opened twice), failure → default, failure → `Err`.
- `Event::Devices(Opened)` emitted after each open/switch; engines get `Engine::start(.., choice, emit)`,
  `set_devices(choice)` → `Cmd::Devices`. Mid-call unplug (core-11): the streams' error callback
  (`StreamError::DeviceNotAvailable`) signals an `Io.lost` channel; the session switches to the default and emits.
- Enumeration runs on a spawned thread (ALSA opens every PCM), result back as a `Ui` event; the current call's chosen
  device is kept in the window's options even when a mid-call list misses it.

### Webview capture (`[core]`, TS)
- `CallMediaDeps.onDeviceFallback?(kind)`; factories take `devices` (`createCallMedia(deps, {devices})`,
  `CallLibp2pOptions.devices`); `CallMedia.setDevices(d)`: before capture stored, live switched:
  - WebRTC (`callMedia.ts`): new track via `openCapture` for the changed kind → sender of that kind (transceiver lookup,
    prepared or not) `replaceTrack` → old track stopped and swapped in `local`, toggles re-applied. No camera when
    `audioOnly`.
  - libp2p (`callLibp2p.ts`): MSTP path: new track, new `encode` loop (audio gets its own encoder per loop already),
    video `videoEncoderFor(new size)` + `needKey`; element path (WebKit window video): `preview.srcObject` = new stream,
    `play`, new `grabFrames`, `needKey`; the old track stopped ends its loop. Receive-only stays receive-only.
  - A live track's `ended` (unplug) → same switch to the default + `onDeviceFallback(kind)`.
- Speaker on webview paths: the window calls `remote.setSinkId(ref.web)` when the function exists (Windows); never
  elsewhere.

### Window UI (`[ui]`)
- Call window: a **Devices** button (`aria-expanded`) opening `#call-devices`: labelled selects for Camera (video calls
  with a local camera), Microphone, Speaker (rows hidden when not applicable); `#call-device-note` (`role="status"`) for
  fallbacks ("Your chosen camera is not available: using the default camera."). Webview options are listed only for
  kinds this call already captures (no new permission prompt mid-call); native ones via `ev:"list"`.
- Setup mode (`op:"setup"`): `body.call-setup`, heading "Camera and microphone", the same selects, camera preview in
  `#call-local` (restarted on change), Save (posts `devices` then `done`) / Cancel (`done`); remote video, blur check,
  moderation and debug hidden; every track stopped on Save, Cancel or unload.
- Settings: "Camera and microphone" row in `#settings-calls-section` (summary from labels, "Default" when absent,
  **Choose…** → `openDeviceSetup()`), shown only with `devices` capability; refreshed when `ev:"devices"` arrives.
- `window.radicaCallDevices()` inspector for the e2e: live track labels per kind, last `device_state`, fallback kinds.
  No content.

### Moderation (AGENTS.md, all 3 layers)
No new user-generated content: device names are local, never published. Layer 1: the frame check is unchanged (the
setup window has no remote video and posts no `frame`; the call window keeps sampling `#call-remote`). Layer 2: the
page's hidden/blocked checks end calls as before; the setup window shows only the user's own camera. Layer 3: Report and
Hide Author stay in the call window, outside the Devices panel, never hidden by it.

### Platform notes
- Linux: camera = WebKit (window video), mic/speaker = native. No webview mic permission is ever asked (`web.audio`
  false).
- macOS: webview mic/camera for webview WebRTC, native mic/speaker for `rust`/libp2p, joined by label (CoreAudio names
  are expected to match WebKit labels; unverified). Speaker applies to native paths only.
- Windows: WebView2 for webview WebRTC and window libp2p (speaker via `setSinkId`), cpal WASAPI for `rust`. Unverified
  until a Windows run; README/guide say so like macOS video.

### CONTEXT.md terms (added now)
Call device choice, Device spaces, Native device id, Device setup window, Device fallback.

## Tasks
- [x] [core] core-1: new `ui/src/callDevices.ts` (pure, imports only types): `DeviceKind`, `DeviceRef`, `CallDevices`, `NativeDevice`, `NativeDeviceList`; `parseCallDevices` (limits above), `mergeDeviceLists`, `resolveDevice`, `chooseDevice(devices, kind, option | null)`, `deviceSummary`, `openCapture(md, want)` (exact id, retry default on `OverconstrainedError`/`NotFoundError`, `fallback` kinds), `listWebDevices(md, kinds, {output})` (one `getUserMedia` only for masked wanted kinds, tracks stopped).
  > core: `ui/src/callDevices.ts` exports types `DeviceKind`, `DeviceRef`, `CallDevices`, `NativeDevice`, `NativeDeviceList`,
  > `DeviceOptions` (`Record<DeviceKind, DeviceRef[]>`), `DeviceSpace`, `MediaDevicesLike`, `CaptureWant`, `CaptureResult`;
  > constants `DEVICE_KINDS`, `DEVICE_KIND_NAMES`; `parseCallDevices(x)` (never throws, `{}` for junk, label stored trimmed,
  > bad id fields dropped alone), `isDefaultDevices(d)`, `resolveDevice(ref, list, space) -> id | null`,
  > `mergeDeviceLists(web, native) -> DeviceOptions` (web order first, native-only appended, cameras web only),
  > `chooseDevice(devices, kind, option | null)` (new object), `sameDevice(a, b)`, `changedInputs(a, b)`,
  > `deviceSummary(devices, kinds = DEVICE_KINDS)` ("Camera: Default · Microphone: X · Speaker: Default"),
  > `openCapture(md, { audio?, video?, devices? }) -> { stream, fallback }` (constraints untouched without a choice, no
  > enumeration then; `deviceId: {exact}` from `web` or by label; on `OverconstrainedError`/`NotFoundError` re-enumerates:
  > same label under a new id is used, else that kind opens the default and is named in `fallback`; other errors reject),
  > `listWebDevices(md, kinds, { output }) -> Partial<Record<DeviceKind, DeviceRef[]>>` (one `getUserMedia` of exactly the
  > masked wanted input kinds, tracks stopped; masked and "default"/"communications" entries left out; `audioOut` only
  > when `kinds` has it and `output` is true; never rejects).
- [x] [core] core-2: `calls.ts`: `getCallDevices()`/`setCallDevices()` on `radica_call_devices` (parsed, empty → removed), `hasCallDevices()` (caps `devices === true`); types: `OpenFields.devices`, `HostMessage` `op:"setup"`, `WindowMessage` `op:"setup"`/`native_devices`/`device_state`, `CallWindowEvent` `ev:"devices"`, `CallWindowHostEvent` `ev:"list"`/`done`; controller `open()` adds `devices` from an optional `deps.devices?.()`. after: core-1.
  > core: `calls.ts` exports `getCallDevices()` (corrupt or absent -> `{}`), `setCallDevices(x) -> CallDevices` (parses,
  > empty choice removes `radica_call_devices`, then calls listeners), `onCallDevicesChange(fn) -> unsubscribe` (the
  > listener set lives here, so any `setCallDevices` notifies), `hasCallDevices()` (caps `devices === true`),
  > `SETUP_CALL = "setup"`. Types: `OpenFields.devices?: CallDevices`, `HostMessage` `{op: "setup", devices}`,
  > `WindowMessage` `op: "setup"` (`call: "setup"`, `devices`, `native: NativeDeviceList | null`, `web: {audio, video}`),
  > `op: "native_devices"` (`list`), `op: "device_state"` (`input`, `output`: `string | null`, `fallback`),
  > `CallWindowEvent` `{ev: "devices", devices}`, `CallWindowHostEvent` `{ev: "list"}` / `{ev: "done"}`.
  > `CallControllerDeps.devices?(): CallDevices | undefined`: `open` carries `devices` (parsed) only when it returns an
  > object (`{}` included, so the window shows its menu).
- [x] [core] core-3: `callGlue.ts`: `deps.devices` only with `hasCallDevices()`; `ev:"devices"` (any call, setup included) → parse + `setCallDevices` + notify `onCallDevicesChange` listeners; `call:"setup"` events (`error` busy → toast, `closed`) never reach the controller; export `openDeviceSetup()` (toast and no message while a call is current). after: core-2.
  > core: `callGlue.ts`: controller `devices` dep returns `getCallDevices()` only with `hasCallDevices()`; window
  > `ev: "devices"` (any call id, setup included) -> `setCallDevices(m.devices)` (parsed there; listeners told) and stops;
  > every other `call: "setup"` event stops before the controller (`error` `busy` -> info toast). Exports
  > `openDeviceSetup(): boolean` (false and nothing sent without the capability, or with a toast while a call is current;
  > else sends `{v: 1, op: "setup", devices}`) and re-exports `onCallDevicesChange` from `calls.ts`.
- [x] [core] core-4: `callMedia.ts`: `CallMediaDeps.onDeviceFallback?`, `createCallMedia(deps, {devices})`, `open` via `openCapture`, `setDevices(d)` (stored before capture; live: `replaceTrack` on the kind's sender, prepared or not, old track stopped, `local` updated, toggles kept, no camera when `audioOnly`), track `ended` → default + `onDeviceFallback`. after: core-1.
  > core: `callMedia.ts`: `CallMediaDeps.onDeviceFallback?(kind: DeviceKind)`, `CallMediaOptions = { devices? }`,
  > `createCallMedia(deps, opts = {})`; capture through `openCapture` (constraints `{audio: true, video}` unchanged without
  > a choice; `fallback` kinds -> `onDeviceFallback`); `CallMedia.setDevices(d): Promise<void>` (never rejects): stored
  > before capture (and a choice made while `getUserMedia` is pending is switched to right after), live: per changed input
  > kind the new track via `openCapture` -> sender (`prepare`'s, else the one holding the old track, else the transceiver
  > of that kind) `replaceTrack` -> old track stopped, swapped in `localStream` (same `MediaStream` object), toggles kept;
  > no camera switch when `audioOnly`; switches run one at a time (`serialQueue`). A live track's `ended` -> that kind's
  > default the same way, `onDeviceFallback(kind)` only when that kind had a choice. Also exported (pure helpers):
  > `withoutDevice(devices, kind)`, `serialQueue(tag)`. `callLibp2p.ts` had a no-op `setDevices` until core-5.
- [x] [core] core-5: `callLibp2p.ts`: `CallLibp2pOptions.devices`; `capture`/`captureVideo` via `openCapture`; `setDevices` (MSTP audio and video restart with `videoEncoderFor(new size)` + `needKey`; element path new preview stream + `grabFrames` + `needKey`; receive-only untouched); unplug → default + `onDeviceFallback`. after: core-4.
  > core: `callLibp2p.ts`: `CallLibp2pOptions.devices?`; `capture` (`{audio: {channelCount: 1}, video: 640x360@20 | false}`)
  > and `captureVideo` (`{video: 640x360@20}`) through `openCapture` (constraints unchanged without a choice), `fallback`
  > -> `deps.onDeviceFallback`. `setDevices(d): Promise<void>` (never rejects; video-only ignores `audioIn`; stored before
  > capture, a choice made during capture switched right after). Live switch (`switchKind`, one at a time): new track
  > opened first; audio -> new `encode` loop with its own `AudioEncoder` (the old loop closes its encoder when its track
  > ends); MSTP video -> new loop sized from its first frame (`videoEncoderFor`, reconfigure + key on a new size) and
  > `needKey = true`; element video (WebKit) -> `preview.srcObject` = the new stream, `play`, new `grabFrames`,
  > `needKey = true` (a failed play stops the new camera and puts `localStream` back in the preview); then the old track
  > stops and is swapped in `localStream` (same object). A loop whose track is no longer the kind's live one ends. Element
  > timestamps now count from the first loop and stay strictly increasing across loops (first loop unchanged). No camera
  > when receive-only or voice-only. Unplug (`ended`) -> that kind's default + `onDeviceFallback` (only when chosen);
  > video-only with no camera left -> receive-only (`onVideoError("camera")`).
  > fail (closed 2026-12-13 by test-5's rerun after the fix below): (test-5, 2026-12-13) Hang up after a mid-call camera switch freezes the call window (Linux, libp2p video call, window
  > video's element path): `the call ends on both sides: timed out after 30 s` / `A-call: Runtime.evaluate got no answer within
  > 30000 ms`, B stays "Connected" (3 of 4 unmodified tries: `ui/testnet/e2e/call-devices.mjs` once, a camera-only switch then Hang up twice;
  > the 4th, the `ci:e2e` run, hung up fine, so the best-effort step can pass by luck;
  > Hang up without a switch closes both windows in ~0.1 s). After `switchKind`'s element path the preview plays the new
  > `MediaStream` (`showPreview(stream)`) while `local` holds the same track in another stream; `release()` then stops it with
  > the preview still attached. Probes: `#call-local` `pause()` + `srcObject = null` before Hang up, or stopping the preview's
  > track 2 s before, and Hang up works (all 34 checks of `call-devices.mjs` pass on a fresh testnet with the detach). Likely fix
  > here: detach the preview in `release()` (and `goReceiveOnly`) before stopping tracks, or keep `local` itself in the preview
  > after a switch; then rerun `call-devices.mjs`.
  > core: (fix, 2026-12-13) `callLibp2p.ts`: one stream in the preview: the element path's `switchKind` swaps the new camera
  > into `local` (old out, new in), replays `local` in the preview (`showPreview(local)`), then stops the old track (now in
  > no played stream); a failed play detaches the preview, stops the new camera, puts the old one back in `local` and
  > replays it (or receive-only for a video-only unplug); hung up meanwhile -> the old camera stops too. `detachPreview()`
  > (element capture only, preview with a stream: `pause()` + `srcObject = null`) runs before tracks stop in `release()`,
  > `goReceiveOnly` and `downgrade`. MSTP path, audio switch and no-switch capture unchanged. `callWindow.ts`:
  > `detachLocal()` (`#call-local` paused and emptied, its stream returned) first in `finish` (before the media close) and in
  > setup's `stopPreview`/`startPreview` (before `stopStream`). `callMedia.ts` unchanged (one stream already: `replaceTrack`
  > in `local`, the window detaches at `finish`). Checks: `tsc`, `npm test` 1399/1399 (`callBackends.test.ts` "calls 099
  > libp2p element" x2 + "video-only ... falls back" cover the switch), `npm run build`; harness port 7718, `--b`,
  > `RADICA_CALL_FAKE_AUDIO=1`: `call-devices.mjs` 6 in a row (first `--fresh`) 34/34 each, Hang up after the switch
  > 0.2-1.1 s; scratch `bisect-hangup.mjs` `BISECT=camera` 5 in a row `ended=true` (A's window gone in 73-193 ms); 0 device
  > hits.
- [x] [core] core-6: `callLegs.ts` + `callWindowVideo.ts`: forward `onDeviceFallback` (chosen leg only / window video media); `setDevices(d)` kept until a leg is chosen or the media made, then applied (legs, enable callee, window video). after: core-4.
  > core: `callLegs.ts`: `legDeps(t)` forwards `onDeviceFallback` for the chosen leg only (to `deps.media`);
  > `CallLegs.setDevices(d): Promise<void>` kept until the accept, then given to the chosen window leg before its `accept`
  > (stored, opened by capture), live after; a host leg gets nothing (the window posts `ev: "devices"`).
  > `EnableCallee.setDevices(d)` kept until the media is made, applied before `answer`, live after (`deps.media`'s
  > `onDeviceFallback` reaches the window directly). `callWindowVideo.ts`: `WindowVideoDeps.onDeviceFallback?(kind)` (from
  > the media's, after close nothing); `WindowVideo.setDevices(d)` kept until the media exists, applied before `prepare`,
  > live after (camera only).
- [x] [core] core-7: `call_audio.rs`: `AudioChoice`, `NativeDevice`, `device_id(dir, name)`, `list_devices()`, `devices_for(&choice) -> (Io, Streams, Opened)` with fallback flags, debug fake list + fake open by id, `Event::Devices(Opened)`, `Audio` with `FnMut(&AudioChoice)` + `switch(&mut io, choice)` (drop old first, default on failure); unit tests (id stable and 16 hex, fake list, unknown id → fallback, switch reopens once, deferred stores).
  > core: done. `call_audio.rs`: `Dir`, `AudioChoice {input, output}` (opaque ids), `NativeDevice {id, label}`, `NativeDeviceList {inputs, outputs}`, `Opened {input, output: Option<String> labels, fallback_input, fallback_output}`, `Event::Devices(Opened)`; `device_id(dir, name)` (16 lowercase hex, sha256 as planned), `device_label` (control chars → space, trimmed, ≤ 128 chars; ids from the full name), `list_of(inputs, outputs)` (pure, drops empty and repeated names), `list_devices()` (cpal default host, errors → empty; fake list with `RADICA_CALL_FAKE_AUDIO=1`), `devices_for(&choice) -> Result<(Io, Streams, Opened)>` (only a chosen direction enumerates; gone or failing → that direction's default + fallback flag), debug `fake_list()` / `fake_devices_for(&choice)` ("Fake microphone 1/2", "Fake speaker 1/2", the first is the default, unknown id → default + fallback), `Io::new(mic, speaker)`. `Audio<F: FnMut(&AudioChoice) -> Result<(Io, G, Opened)>, G>`: `now(open, choice) -> (Audio, Io, Opened)`, `later(open, choice)`, `open(&mut io) -> Option<Opened>`, `switch(&mut io, choice) -> Option<Opened>` (deferred: stored; open: old guard dropped first, then the new choice, failing that the defaults flagged as fallback, both failing → `Err` with an idle `io`; same choice that got what it asked for → no reopen, so a camera-only change does not touch audio). Engines adapted mechanically (default choice); `devices()` removed. Tests (no real device, fakes only): ids, list cleaning, fake list and open by id, unknown id fallback, switch reopens once / same choice not reopened, failing choice → defaults, deferred switch kept for the open.
- [x] [core] core-8: `call_rtc.rs` + `call_libp2p.rs`: `Engine::start(.., choice, emit)`, `set_devices` → `Cmd::Devices` → `audio.switch` → `Event::Devices`; `Event::Devices` after every open; test helpers moved to the new factory type; tests: switch mid-call reopens once with the new choice, deferred caller opens the stored choice at accept. after: core-7.
  > core: done. Both engines: `Engine::start(.., deferred, choice: AudioChoice, emit)`, `set_devices(choice)` → `Cmd::Devices` → `audio.switch` → `Event::Devices(Opened)` when something reopened (a switch failing even on the defaults ends the session with `Event::Error`, as a failed open does); `Event::Devices` also after the open at start and after a deferred open at the answer/accept (non-deferred: it comes before `Offer`/`Answer`). `spawn` takes `FnMut(&AudioChoice) -> Result<(Io, G, Opened)>` + the choice. Test helpers: `counted_with(.., choice)` records each choice opened and each `Devices` told (`Opens`), `next()` skips `Devices`. New tests in both: `a_switch_mid_call_reopens_once_with_the_new_choice` (new mic heard, same choice again not reopened), `a_deferred_caller_opens_the_choice_it_has_at_the_answer` (choice set while ringing, opened at the answer). web.rs passes `Default::default()` until core-10.
- [x] [core] core-9: `call.rs`: `devices_of` sanitizer (page `open.devices` and window `ev:"devices"` rebuilt); `Call.audio` from it into `StartEngine`/`StartLibp2p`; `ev:"devices"` → `ToPage` + `EngineDevices`; `ev:"list"` → `ListAudio`; `audio_devices(list)` → `op:"native_devices"` or the held setup `open`; `Event::Devices` → `op:"device_state"`; setup state per the relay rules (busy refusal, held open until ready + list, `web` flags, `done`/`closed_by_user`, replaced by a page `open`, reserved id, `busy()` false); Rust tests for each. after: core-7.
  > core: done. `call.rs`: `pub const SETUP = "setup"`, `pub fn devices_of(&Value) -> Option<Value>` (the Plan's limits; label stored trimmed; non-object → None), `audio_choice`, `list_json`, `device_state`. `Action::StartEngine(id, offer, deferred, AudioChoice)` / `StartLibp2p(id, access, offer, deferred, AudioChoice)` carry `Call.audio`; new `Action::EngineDevices(AudioChoice)` and `Action::ListAudio`; new `Relay::audio_devices(&NativeDeviceList) -> Vec<Action>`. Page `open.devices`: object → rebuilt and passed to the window, anything else → removed (no Devices menu). Window `{ev:"devices", call}` → `ToPage {ev:"devices", call, devices}` (rebuilt) + `EngineDevices` when a leg is host media (an engine started later opens the new choice). Window `{ev:"list", call}` → `ListAudio` only for a call with a host-media leg, one list on its way at a time (`listing`, cleared by `audio_devices` and by a failed `perform`). `audio_devices` → `{op:"native_devices", call, list:{inputs, outputs}}` via `tell_window_latest`, the call's chosen native devices appended when a mid-call list misses them. `Event::Devices` → `{op:"device_state", call, input, output, fallback:["audioIn"|"audioOut"]}` via `tell_window_latest`. Setup: page `{op:"setup", devices}` → `[Open, ListAudio]` when the host carries audio (`rust`, or libp2p native), else `[Open]`; `busy` error (`call:"setup"`) during a call, `unsupported` without backends, a second setup ignored; the held `{op:"setup", call:"setup", devices (rebuilt, `{}` when none), native: list|null, web:{audio, video}}` goes on `ready` + list; setup windows' `ready`, `devices` (→ page only), `list` (after the setup message, for a refresh), `done` (→ `Close` + `{ev:"closed", call:"setup"}`) only; `closed_by_user` → `Close` + `closed`; page `reset` closes it; a page `open` closes it first (`Close`, `closed`, then `Open`…); `open` with `call:"setup"` dropped; `busy()` false; a setup window that cannot open → `{ev:"error", call:"setup", code:"window"}`. Tests: sanitizer limits, host fields cannot ride in `devices`, choice into every engine start (rust caller/callee, native libp2p, dual), window devices → page + engines, list once at a time + chosen kept, device_state held after open newest only, setup ready/list orders and `web` flags per platform, busy/replaced/reserved, setup message allow-list, done/closed/reset, setup window failure.
  > note (ui-3): the setup window may also send `{ev:"list", call:"setup"}` after its setup message to refresh the native list (answered with `op:"native_devices"`, `call:"setup"`); the host also sends `{ev:"closed", call:"setup"}` to the page after `done`, not only after the user closes the window.
- [x] [core] core-10: `web.rs`: caps `devices: true`; `ListAudio` → thread `list_devices()` → `Ui::AudioDevices` → `relay.audio_devices`; engines started with the choice; `EngineDevices` → `HostEngines::set_devices`; setup window through `open_call_window`; caps test. after: core-8, core-9.
  > core: done. `web.rs`: `callCapabilities().devices: true`; `Action::ListAudio` → `spawn_list_audio` (own thread, `call_audio::list_devices()`) → `Ui::AudioDevices(list)` → `relay.audio_devices(&list)`; `StartEngine`/`StartLibp2p` start the engines with the call's `AudioChoice`; `Action::EngineDevices(choice)` → `HostEngines::set_devices` (both engines, running or deferred). The setup window is the call window (`Action::Open` → `open_call_window`, same `{webview}-call` context and permission handler, so its webview ids are the calls'); its `Close` drops it like a call window's. Tests: caps `devices`, `HostEngines::set_devices` without engines.
- [x] [core] core-11: native unplug mid-call: `call_audio.rs` stream error callbacks (`DeviceNotAvailable`) → `Io.lost`; `call_rtc.rs`/`call_libp2p.rs` sessions switch to the default and emit `Event::Devices` with fallback; fake `Io` never fires; tests with a fake that fires. after: core-8.
  > core: done. `call_audio.rs`: `Io.lost: UnboundedReceiver<Dir>` (`Io::new` gives a closed one that never fires, `Io::with_lost` a live one); `is_lost(&StreamError)` (`DeviceNotAvailable`, or ALSA's `BackendSpecific` "No such device", which is how an unplugged USB device shows up there); `stream_error(dir, lost)` error callback: other errors logged as before, a loss sent once per stream (ALSA repeats it in a loop) then quiet; `devices_for` wires both streams to one `lost` channel. `Audio::lost(&mut io, dir) -> Option<Opened>`: reopens with that direction's default (old streams dropped first), `fallback_*` set when it had been chosen, the choice kept (a later open or the same choice again tries it again), a second loss within `LOST_AGAIN` (2 s) → `Err` (the session ends with `Event::Error`, no reopen loop); deferred → nothing. Both sessions: `Some(dir) = io.lost.recv()` → `audio.lost` → `Event::Devices` (→ `op:"device_state"` with `fallback`). Fake devices never fire. Tests: `is_lost` + told-once callback (constructed `StreamError`s, no device), `Audio::lost` (default for that direction only, choice kept, twice → error, no choice → no notice, deferred → nothing), fake `Io.lost` disconnected; engine tests in both backends with a fake that fires: `a_device_unplugged_mid_call_falls_back_to_the_default_and_says_so` (call goes on, re-choosing reopens). `cargo test -p radica-desktop` 192 + 1 passed, `cargo clippy -p radica-desktop --all-targets` only the 4 old warnings (`setup_window_says` renamed from `from_setup` for clippy).
- [x] [ui] ui-1: `call.html` + `callWindow.css`: Devices button (`aria-expanded`, `aria-controls`) in the controls, `#call-devices` panel with three labelled selects (rows hideable), `#call-device-note` (`role="status"`, hidden), setup-mode markup and `body.call-setup` styles (heading, Save/Cancel, remote/check/moderation/debug hidden), fits 480x640.
  > ui: ids in `ui/call.html` (all `call-`, so `callWindow.ts`'s `$("…")` finds them without the prefix):
  > `#call-devices-btn` "Devices" (last in `.call-controls`, `hidden`, `aria-expanded="false"`, `aria-controls="call-devices"`);
  > `#call-devices` (`<section>`, `hidden`, labelled by `#call-devices-title`), right after the controls so Tab goes button →
  > selects; rows `#call-device-row-camera|mic|speaker` (hide a row with `hidden`), selects `#call-device-camera`,
  > `#call-device-mic`, `#call-device-speaker` each with a `<label for>`, options to be built with `createElement` +
  > `textContent`. `#call-device-note` (`role="status"`, `aria-atomic`, outside the panel after `#call-video-note`): **never
  > `hidden`**, set/clear its `textContent` (CSS collapses it while `:empty` and it stays in the accessibility tree, the
  > TASK-091 live-region rule); keep it free of whitespace when cleared (`""`). Setup: `body.call-setup` (ui-3 adds the
  > class) shows `#call-setup-title` "Camera and microphone", `#call-setup-help`, `.call-setup-actions` with
  > `#call-setup-cancel` / `#call-setup-save`, hides `#call-name` (`.call-in-call`), controls, moderation, debug, remote,
  > check, audio-only/enable/video notes; ui-3 still unhides `#call-devices` and sets `#call-stage` `data-media="video"`
  > for the preview (`#call-local` then fills the stage). `#call-status` stays visible in setup for progress text.
  > Escape-to-close and focus return to the button are ui-2 wiring. Forced colors: panel/select borders `CanvasText`,
  > pressed/expanded buttons `Highlight`. Report/Hide stay in `.call-moderation`, outside the panel.
- [x] [ui] ui-2: `callWindow.ts` in-call: menu only when `open.devices` is an object; window-level `devices` into every factory (`createCallMedia`, `createCallLibp2p`, window video media, `legDeps`); options from `listWebDevices` (kinds already captured) + `ev:"list"`/`op:"native_devices"` when the host carries audio; choose → `chooseDevice` → `setDevices` on `rtc`/`legs`/`enabler`/`wv` + `remote.setSinkId` (feature-detected) → post `ev:"devices"`; `onDeviceFallback` + `op:"device_state"` → `#call-device-note`; `devicechange` refresh; `window.radicaCallDevices()`. after: core-1, core-2, core-4, core-5, core-6, ui-1.
  > note (builder-ts, core-1..6 done): factories take the window-level choice as `createCallMedia(deps, { devices })` and
  > `createCallLibp2p(access, deps, hooks, { ...opts, devices })` (window video: `{ audio: false, preview: local, devices }`);
  > put `onDeviceFallback(kind)` in `mediaDeps` / `legDeps.media` and in `windowVideoDeps`. Live changes go to
  > `rtc.setDevices`, `legs.setDevices`, `enabler.setDevices`, `wv.setDevices` (all `Promise<void>`, never reject, safe
  > before the media exists). Labels/state for `radicaCallDevices()`: `media.localStream` tracks' `label` and
  > `getSettings().deviceId`.
  > ui: `callWindow.ts`: `devices` = `parseCallDevices(open.devices)` only when it is an object, else null (no Devices
  > button: Android, older hosts); `hostAudio` = `hostMedia || backend === "rust" || also.hostMedia`. Every factory gets
  > the window-level choice (`createCallMedia`, `createCallLibp2p` single and window video, `legDeps.webrtc/libp2p`),
  > `onDeviceFallback` in `mediaDeps` and `windowVideoDeps`. The button shows with the call controls (`showControls`),
  > hides in `finish`; it toggles `#call-devices` (`aria-expanded`), Escape closes it and focuses the button. Opening
  > refreshes the lists: `listWebDevices` for kinds with a live track (`rtc.localStream` + `#call-local`, so no prompt),
  > `audioOut` with `rtc` and `setSinkId`; `{ev:"list"}` when `hostAudio` (also on `devicechange` while open);
  > `op:"native_devices"` merged (`mergeDeviceLists`, native only when `hostAudio`). Rows: camera = video call with the
  > Camera button shown, microphone always, speaker = `hostAudio` or `setSinkId` with webview media. The current choice
  > stays in its select even when a list misses it; selects rebuilt only when their labels change. A change ->
  > `chooseDevice` -> `wv.setDevices` + `legs`/`enabler`/`rtc` `.setDevices` -> `remote.setSinkId` (speaker, webview
  > media only; unlisted or rejected -> fallback) -> `{ev:"devices", devices}`. Notice: union of webview fallbacks and
  > `device_state.fallback`, "Your chosen camera is not available: using the default camera." (one sentence per kind),
  > rewritten only on change, cleared to `""`; choosing that kind again clears it. Inspector `window.radicaCallDevices()`:
  > `{ menu, setup, chosen, camera, cameraId, microphone, microphoneId, state: {input, output, fallback} | null,
  > fallback: DeviceKind[], note }` (labels/ids from live tracks, `state` = last `device_state`).
- [x] [ui] ui-3: `callWindow.ts` setup mode (`op:"setup"`): title, `listWebDevices` for `web` kinds merged with `native`, camera preview via `openCapture` restarted on change, Save → `ev:"devices"` + `ev:"done"`, Cancel → `ev:"done"`, tracks stopped on Save/Cancel/`pagehide`, no `frame` posts. after: ui-2.
  > ui: `callWindow.ts` `openSetup` on `op:"setup"` (only in a fresh window; afterwards every other message is ignored):
  > `call = "setup"`, `body.call-setup`, title "Camera and microphone", `#call-devices` unhidden, `#call-stage`
  > `data-media="video"` when `web.video`, first visible select focused. Lists: `listWebDevices` for `web.video` ->
  > `videoIn`, `web.audio` -> `audioIn` + `audioOut` (with `setSinkId`), merged with `native` (`mergeDeviceLists`); rows:
  > camera = `web.video`, microphone = `web.audio` or `native`, speaker = `native` or (`web.audio` and `setSinkId`). Status
  > "Looking for your devices…", then cleared, or a privacy hint when a wanted web kind lists nothing. A chosen
  > microphone/speaker no list names gets the fallback notice. Preview: `openCapture(md, {video: 640x360 ideal,
  > devices})` in `#call-local`, restarted on a camera change (old camera stopped first, stale starts stop their
  > stream), `fallback` -> notice. Save -> `{ev:"devices", call:"setup", devices}` then `{ev:"done"}`; Cancel ->
  > `{ev:"done"}`; both stop the preview, disable the selects/buttons; `pagehide` stops it too. The frame sampler skips
  > setup (no `frame` ever), Report/Hide stay hidden there.
  > ui (after core-9's note): when `native` was a list, setup refreshes it with `{ev:"list", call:"setup"}` on
  > `devicechange` and when a microphone/speaker select gets focus (at most every 5 s), and takes `op:"native_devices"`
  > (the only message setup hears after `op:"setup"`). A call window stores an unasked `native_devices` without error
  > (merged only when the host carries its audio; ignored before `open`). The page's `ev:"closed"` after `done` is
  > `callGlue.ts`'s (nothing in the window).
  > ui: module load touches no browser-only global unguarded (the fake-DOM window tests in `callBackends.test.ts` load
  > it): `setSinkId` detection checks `HTMLMediaElement` exists, Escape listens on `#call-devices-btn` and `#call-devices`
  > (not `document`), `pagehide` is added in `openSetup`. `npm run build` 0 errors, `npm test` 1356/1356.
- [x] [ui] ui-4: Settings: `index.html` "Camera and microphone" row in `#settings-calls-section` (`#calls-devices-summary`, `#calls-devices-btn` "Choose…", help text), `preferences.ts` shows it only with `hasCallDevices()`, summary from `deviceSummary(getCallDevices())`, refresh on `onCallDevicesChange`, click → `openDeviceSetup()`. after: core-3.
  > ui: `index.html`: `#calls-devices-block` (`hidden`, `role="group"` labelled by `#calls-devices-label` "Camera and
  > microphone") last in `#settings-calls-section`, `#calls-devices-summary` (`aria-live="polite"`), `#calls-devices-btn`
  > "Choose…" (`aria-label` "Choose camera and microphone…", described by the summary and `#calls-devices-help`).
  > `preferences.ts` `initCallDeviceSettings()` (from `initCallSettings`, so only where calls are possible): unhidden
  > only with `hasCallDevices()`, summary = `deviceSummary(getCallDevices())` via `textContent`, refreshed on
  > `onCallDevicesChange`, click -> `openDeviceSetup()`. CSS in `styles/18-debug.css` (label, summary wraps).
- [x] [ui] ui-5: docs: `#guide-modal` calls section (Settings → Choose…, the call window's Devices menu, default + notice when a device is gone, speaker choice where supported) and a new top entry in `updates.ts` (2026-12-13 or the merge date). after: ui-2, ui-3, ui-4.
  > ui: `index.html` `#guide-modal` "Voice and video calls" `<details>`: new **Camera and microphone** paragraph (Settings
  > Choose… with preview and Save, the call window's Devices button switching mid-call and remembered, default + the
  > notice wording when a device is gone and the choice kept, speaker where the native engine plays or on Windows, this
  > device only, Windows/macOS untested, Android defaults). `ui/src/updates.ts`: new top entry dated 2026-12-13.
- [x] [test] test-1: `ui/tests/callDevices.test.ts` (new): `parseCallDevices` limits, `mergeDeviceLists` by label, `resolveDevice` id → label → null, `chooseDevice`, `deviceSummary`, `openCapture` exact and fallback (both errors) with a fake `mediaDevices`, `listWebDevices` asks only masked wanted kinds and stops the tracks, `audiooutput` gating. after: core-1.
  > test: `ui/tests/callDevices.test.ts` (21 tests, pass): parse limits (label 1-128 after trim, `web` 1-256 printable
  > ASCII, `native` 16 lowercase hex, bad id dropped alone, junk/inherited/unknown kinds -> `{}`), `isDefaultDevices`,
  > `sameDevice`, `resolveDevice` (id -> label under a new id, trimmed and case-insensitive -> null), `mergeDeviceLists`
  > (web order, native joined by label one per option, native-only appended, cameras web only, bad/repeated skipped),
  > `chooseDevice` (new sanitized object, input untouched, null/unusable -> default), `changedInputs` (speaker never),
  > `deviceSummary`. `openCapture` on a fake WebKit `mediaDevices`: no choice -> constraints unchanged, no enumeration;
  > exact `web` id on top of the caller's constraints; label-only choice found by enumeration (never "default");
  > Overconstrained/NotFound -> same label under a new id (no fallback) or that kind's default with `fallback`, the other
  > kind keeps its id; still-listed failure and a failing retry -> defaults; NotAllowed rejects without retry.
  > `listWebDevices`: one `getUserMedia` of exactly the masked wanted kinds, tracks stopped, no prompt once granted,
  > refusal -> empty lists (never rejects), `audioOut` only with `output` and in `kinds`, never a prompt for speakers,
  > pseudo ids/bad ids/repeats skipped, labels trimmed and capped at 128.
- [x] [test] test-2: `calls.test.ts` (storage round trip, corrupt value, `hasCallDevices`, `open.devices` only with the capability); `callBackends.test.ts` (`callMedia` `replaceTrack` prepared and not, toggles kept, unplug fallback; `callLibp2p` switch on MSTP and element paths with `needKey`, receive-only untouched); `callLegs.test.ts` + `callWindowVideo.test.ts` (`setDevices` kept until chosen/made, fallback forwarded for the chosen leg only). after: core-2, core-5, core-6.
  > test (all pass, no production change): `calls.test.ts` +5: storage round trip parsed, corrupt/hand-edited values,
  > empty/junk removes `radica_call_devices`, listeners told the clean choice (a throwing one does not stop the rest,
  > unsubscribe), `hasCallDevices` only for `devices === true`, `SETUP_CALL`, controller `open.devices` only when the dep
  > gives an object (`{}` sent, parsed, callee too); glue via `initCalls`: `openDeviceSetup` sends `op: "setup"` with the
  > choice, refused with a toast during a call, false and silent without the capability; `ev: "devices"` (setup or call)
  > saved and listeners told, foreign source ignored; `call: "setup"` events never reach the call (busy -> toast); open
  > carries `devices` only with the capability. `callBackends.test.ts` +9: callMedia exact ids, live switch =
  > `replaceTrack` then old `stop` (same stream, toggles kept, no new sender), prepared leg stored while ringing and opened
  > exact at accept, voice-only opens no camera, `setDevices` never rejects (refusal keeps the old track), fallback only
  > for a chosen kind (gone at switch, chosen mic unplugged; default camera unplugged -> silent), stale `ended` ignored,
  > nothing after close; libp2p MSTP camera switch (same encoder, reconfigure on new size, delta dropped until key, old
  > loop ended) and mic switch (old loop closes its `AudioEncoder`, new one made), voice-only no camera; element path new
  > preview stream played first, key next, one loop left, timestamps strictly increasing across loops, failed play stops
  > the new camera and restores the preview; video-only unplug -> default + fallback, none left -> receive-only
  > (`onVideoError("camera")`), later `setDevices` opens nothing. Mutations checked: removing `needKey = true` in
  > `switchKind` fails 2 tests, removing the `lastVideoTs + 1` floor fails 1. `callLegs.test.ts` +5: kept until the
  > answer, chosen leg gets it before `accept`, live after, loser/host leg never; fallback from the chosen leg only;
  > `EnableCallee` before `answer`, host media nothing; real `createCallMedia` leg opens exact ids at the answer only.
  > `callWindowVideo.test.ts` +3: kept until made and applied before `prepare`, live, nothing after close; fallback
  > forwarded until close; unplugged camera -> fallback, then no camera -> `onUnavailable("camera")` (receive-only, session
  > and verdict unchanged). `npm test` 1399/1399 pass (1356 before), `npm run build` ok.
- [x] [test] test-3: `cargo test -p radica-desktop` and `cargo clippy -p radica-desktop --all-targets`: core-7..11 tests plus relay cases (sanitizer drops junk and oversize, `devices` cannot carry host fields, setup busy/held/done/closed/replaced, `list` → `native_devices`, `device_state`), caps. after: core-10, core-11.
  > test: (2026-12-13, `nix develop`, target dir in the worktree) `cargo test -p radica-desktop` 192 + 1 passed (core-7..11 and the relay cases: `devices_are_rebuilt_from_known_kinds_and_fields_only`, `the_page_cannot_set_host_fields*`, `the_setup_window_waits_for_ready_and_the_native_list`, `setup_is_refused_during_a_call_and_a_call_replaces_it`, `the_setup_window_says_only_ready_devices_list_and_done`, `native_devices_are_listed_once_at_a_time_and_keep_the_call_s_choice` with `device_state`, `capabilities_follow_contract_1` `devices: true`); `cargo clippy -p radica-desktop --all-targets` 0 errors, 4 warnings, all old (`audio.rs` 117/125, `host.rs` 71, `mesh.rs` 26, none in TASK-099 code).
- [x] [test] test-4: `npm test`, `npm run build` (zero errors). after: test-1, test-2, ui-5.
  > test: (2026-12-13, `npm ci` in `ui/` and `attester/`) `npm test` 1399/1399 pass (also after the `e2e-call-devices` step's `ciE2e.test.ts` assertions), `npm run build` 0 errors.
- [x] [test] test-5: e2e `ui/testnet/e2e/call-devices.mjs` (+ `lib.mjs` helpers): harness on a port of its own (never 7509/7510/7520/7640/7645/7690/7695/7696/7714/7720–7730), `--b`, `RADICA_CALL_FAKE_AUDIO=1`, mock capture: A's Settings → Choose… lists 2 mock cameras and the fake microphones/speakers (native ids 16 hex only), choose "Mock video device 2" + "Fake microphone 2", Save → `radica_call_devices` saved; libp2p video call A → B: A's `radicaCallDevices()` camera "Mock video device 2", `device_state` input "Fake microphone 2"; mid-call camera → device 1: A `sent` and B `decoded` keep growing; a stored camera with an unknown id and label → fallback note, call goes on; Report/Hide shown; no `/dev/video*` opened (096 scan); best-effort `ci:e2e` step `e2e-call-devices` (`ci-e2e-lib.mjs`, `ciE2e.test.ts`). after: test-3, test-4.
  > test: (2026-12-13) `ui/testnet/e2e/call-devices.mjs` (results in `<run>/call-devices.json`) + `lib.mjs` helpers (`callDevices`,
  > `deviceOptions`, `chooseCallDevice`, `devicesSummary`, `openDeviceSetupWindow`, `DEVICE_SELECTS`); best-effort `ci:e2e` step
  > `e2e-call-devices` (`RADICA_CALL_FAKE_AUDIO=1`, after `e2e-call-video`, in `CALL_STEPS`; `ciE2e.test.ts` updated, 37/37). Harness
  > port 7718, `--b`, fake audio, DISPLAY/WAYLAND_DISPLAY unset. The page's frame is sandboxed (no `localStorage` for the
  > inspector): the saved choice is checked as Settings' summary plus the `chosen` of the next window the page opens. 34 checks:
  > setup lists 2 mock cameras + "Fake microphone 1/2" + "Fake speaker 1/2" (no webview microphone on Linux), WebKit's mock set
  > 4 microphones / 2 cameras once granted, preview restarts on a camera change, no `frame`/`report`/`hide` posted, Report/Hide
  > hidden in setup; Cancel saves nothing; Save -> camera by webview id, microphone/speaker by 16-hex native ids; the call opens
  > with them (`camera` "Mock video device 2", `device_state` "Fake microphone 2"/"Fake speaker 2"), B on the defaults; Choose…
  > during the call refused with its notice; Devices panel (Report/Hide shown, not covered), camera -> device 1 (video keeps
  > flowing, 9-15 fps per second right after), microphone -> fake 1 (`device_state` follows), each change saved; Escape closes the
  > panel; unknown camera + microphone -> defaults, both notices, `device_state.fallback` `["audioIn"]`, call goes on, choice kept;
  > hang-ups leave rtc-node at 1/0. **Fails at the first Hang up after the camera switch (core-5's `> fail:`)**: 3 of 4 tries.
  > Fresh-testnet run with `#call-local` detached before Hang up (scratch copy, not committed): 34/34 pass. Full
  > `RADICA_HARNESS_PORT=7718 nix run .#ci-e2e`: exit 0, 15/15 passed (`e2e-call-devices` passed that time, 1 min 27 s). Device scan
  > (`/proc/*/fd` every 100 ms over every harness process of the session, script's `deviceMonitor` plus a standalone copy of
  > media-check's monitor): 0 `/dev/video*`, `/dev/snd/*`, `/dev/media*` (18,114 scans, 6.1 M fds, 2,463 processes; all with the
  > run's `alsa.conf`, filtered `gst-plugins`, the harness Xvfb). Rerun `call-devices.mjs` (a few times) after core-5's fix.
  > test: (2026-12-13, after core-5's fix `d61279ed`) `callBackends.test.ts` +1: "calls 099 libp2p element: after a switch
  > the preview plays localStream itself…": after a switch without `MediaStreamTrackProcessor` `preview.srcObject ===
  > media.localStream` (same object, twice), each old camera stops while in no stream the preview plays, `close()` pauses
  > and empties the preview before the camera stops; fails on the pre-fix `callLibp2p.ts`, passes on the fix. `npm test`
  > 1400/1400, `npm run build` 0 errors. Harness (`nix develop`, port 7718, `--b`, `RADICA_CALL_FAKE_AUDIO=1`, DISPLAY/WAYLAND
  > unset): `call-devices.mjs` 3 in a row (first `--fresh`) 34/34 each, Hang up after the camera switch closes both windows
  > in 1.0-2.2 s, rtc-node back to 1/0 on both, 0 device hits; 4 more runs 34/34. Full `RADICA_HARNESS_PORT=7718 nix run
  > .#ci-e2e` twice, exit 0 both: 1st 14 passed + `e2e-call-devices` failed (best-effort) at the **second** hang-up (the
  > fallback call, no switch): both windows closed in 0.7 s, A back to 1/0, but `B: rtc-node sessions/channels back to
  > 1/0: timed out after 30 s ... now {"sessions":2,"channels":0}`; 2nd 15/15 (`e2e-call-devices` 34/34). Not the freeze
  > and not core-5's code: B (callee) never switched, and its window is closed by the host on the remote hang-up without
  > running `finish`, so its window-video rtc-node session ends only when the web process lets go of the socket (TASK-096
  > teardown, unchanged here). 1 in 13 runs today; follow-up candidate, not a TASK-099 regression. Totals: 720 s and 682 s
  > locally (warm caches), the last GitHub `ci:e2e` step 4 min 42 s: `e2e.yml`'s `timeout-minutes: 60` kept (well under
  > ~40 min).
- [x] [test] test-6: rules check (moderation unchanged: Report/Hide outside the panel, setup posts no frames), `updates.ts`, guide, `CHANGELOG.md`, `README.md` calls bullet (device choice; Windows and macOS unverified until run there), `CONTEXT.md` terms; close the spec and its `ISSUES.md` row. after: test-5, ui-5.
  > test: (2026-12-13) rules checked against the diff: moderation unchanged (Report/Hide stay in `.call-moderation`, outside
  > `#call-devices`, shown and on top with the panel open in the e2e; the setup window hides them and posts no frames, the relay
  > drops `frame`/`report`/`hide` from it; device names are local, never published), `updates.ts` top entry 2026-12-13, guide
  > "Camera and microphone" paragraph, `CONTEXT.md` terms present. Added: `CHANGELOG.md` NEW entry (5.8.0 block), `README.md`
  > calls bullet sentence (device choice; Windows and macOS unverified until run there) and the e2e/ci developer lists,
  > `CONTEXT.md` CI-sequence line. Spec not closed: waits for core-5 and test-5.
  > test: (2026-12-13, after core-5's fix) rules rechecked against `d61279ed`: no moderation path touched (preview and
  > track teardown only). `CHANGELOG.md` entry updated (window video switches inside the same preview stream, the preview let
  > go before a camera stops; `npm test` 1400). README/`updates.ts`/guide/`CONTEXT.md` still accurate. Spec closed.

Parallel: TS `[core]` (core-1..6) and Rust `[core]` (core-7..11) share no file and can run as two builders in separate
worktrees, both following the Wire section; `radica-ui` can start ui-1 at once and ui-4 after core-3, ui-2/ui-3 after
the TS core tasks. Within Rust, core-8 and core-9 can run in parallel after core-7.
