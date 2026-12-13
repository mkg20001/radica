# TASK-095: WebRTC and libp2p calls side by side

## Context & Goal
Today one call backend is selected per device (`radica_call_backend`: auto / webview / rust / libp2p, `ui/src/calls.ts`
`getCallBackend`, Settings → Voice & Video Calls). An invite carries one `transport` (`webrtc` with an SDP, or `libp2p`
with `p2p: {peerId, hint}`); a callee whose setting doesn't match declines with `unsupported`, so both people must pick
the same backend (TASK-084, TASK-092). How calls work end to end: page signals over sealed `call_signal` inbox entries
(`calls.ts`, `callGlue.ts`), the native host relays (`apps/desktop/src/call.rs`, `web.rs`), the call window or a native
engine carries media (`callWindow.ts`, `callMedia.ts`, `callLibp2p.ts`, `call_rtc.rs`, `call_libp2p.rs`).

Goal (maintainer decisions, 2026-12-13):
1. **Two independent switches** in Settings → Voice & Video Calls: **WebRTC calls** on/off plus its engine
   (Automatic / Webview / Rust WebRTC, as offered by the device), and **libp2p calls** on/off (with rtc-node Built-in /
   Local as in TASK-092). Either, both or neither (= calls off).
2. **Outgoing: the invite offers both.** With both on, one invite carries the WebRTC offer (`sdp`) *and* the libp2p
   `p2p` info; the callee answers on one of them: **libp2p preferred** when both sides have it, else WebRTC. The accept
   says which transport was chosen. With only one on, the invite carries only that one (as today).
3. **Enabled backends keep running**: an enabled libp2p backend keeps rtc-node up (TASK-092 behaviour, now driven by
   the libp2p switch instead of the single selection), so an incoming call connects straight away; the prompt is the
   usual Accept / Decline.
4. **Incoming on a transport the user has not enabled**: the prompt says which transport the caller uses and offers
   **"Enable <transport> and answer"** (with the same privacy note as Settings: IP visible to the peer / relays; first
   libp2p start downloads rtc-node) or **Decline**. Enabling sticks (it turns the Settings switch on). Only when the
   device cannot run that transport at all (e.g. libp2p on Android, no backend) does it decline as `unsupported`.
5. **Compatibility**: old clients keep working both ways. An old caller's single-transport invite is answered as today.
   An old callee receiving a both-offers invite must still be able to answer on what it supports (it reads `transport`
   and its own field), so the wire change has to be additive (e.g. `transport` stays the old-client-compatible primary,
   plus a new optional field for the second offer); the architect defines it and how the accept names the chosen one.
   Old stored setting `radica_call_backend` migrates: `libp2p` → libp2p on + WebRTC off; `auto`/`webview`/`rust` →
   WebRTC on with that engine + libp2p off.

## Requirements
- Settings UI for the two switches + engine + rtc-node mode; the old single select goes away. Keep `canUseRtcNode` /
  debug view working.
- Call flow in `calls.ts` (state machine, offer/answer building, choosing the transport on accept), host relay changes
  if the call window must prepare both offers, the incoming prompt (call window or page) with the enable-and-answer path.
- Media for the caller with both offers: whichever transport the callee picks connects; the other is torn down cleanly
  (no camera/mic held twice, no stray rtc-node channels or peer connections).
- Moderation unchanged (frames still checked, Report / Hide Author still there).
- Docs: `updates.ts`, `#guide-modal` calls section, `CHANGELOG.md`, `README.md` calls section, `CONTEXT.md`.
- Tests: `ui/tests/calls.test.ts` / `callBackends.test.ts` for the signal format (both offers, old-client compat both
  ways), transport choice, setting migration, enable-and-answer; Rust tests if the relay changes; e2e A↔B on the
  testnet through the headless harness (TASK-094): both-on ↔ both-on (libp2p chosen), WebRTC-only ↔ both-on, and
  libp2p-off callee enabling it from the prompt, where the hardware/network allows.
- **Debug mode shows the libp2p PeerIds** (maintainer, 2026-12-13): with Debug mode on (`debugInfo.ts`
  `getDebugMode`), the call window shows a small debug line "Me: 12D3…  Peer: 12D3…", the transport actually chosen
  (libp2p / WebRTC) and, if cheap, the connection path (direct / relayed, from rtc-node). The Debug view gets a
  **Current call** section with the same ids and transport while a call is up (this instance's node peer id is already
  shown there). My PeerId comes from the node hello (native engine or call window), the peer's from the sealed
  signal's `p2p.peerId`, confirmed by the channel's `peer`. Text only via `textContent`, full ids selectable /
  copyable, nothing shown with Debug mode off.

Branch: `feat/testnet` (no PR for now, maintainer).

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
Nothing of this task has shipped (`git log -- ui/src/calls.ts`: last change TASK-092 core-10; no `updates.ts` entry).
What the code does today, and what the plan has to work around:
- **One backend per device**: `getCallBackend()` (`radica_call_backend`) + `radica_calls_enabled`; `offerTransport` picks
  the one transport; `localBackend(setting, transport, caps)` makes a callee decline `unsupported` when the invite's
  transport is not its setting (libp2p only with the libp2p setting, so a caller never makes a callee download).
- **Signal**: `parseCallSignal` already copies *both* `sdp` and `p2p` when present and only requires the field of
  `transport` for invite/accept; unknown fields and unknown `kind`s are dropped / rejected (→ ignored). So an
  additive change is possible with no new field for "both offers": the presence of `sdp` and `p2p` is the offer set.
  An old callee hands both descriptions to its host `open`; its relay uses only the one its backend needs (checked
  `call.rs` `p2p_of(...).filter(native && callee)`, `callWindow.ts` `offer`/`p2p`), so the extra field is harmless.
- **The callee's prompt is in the call window**, not the page: on an invite the page decides the backend and sends
  `open` (role callee); `call.html` shows Accept / Decline; devices turn on only at Accept. The page shows nothing.
- **Node lifetime**: `syncHostConfig` sends `{op:"config", calls, backend, node, localUrl}`; `rtc_host.rs`
  `RtcConfig::uses_node` = `calls && backend == "libp2p"`. Also `NodeHost::call_needs_node` starts the built-in node
  for any libp2p `open`, config or not, and the relay emits `NeedNode` at `open` and holds the window's `open` until
  the node is ready. So an "enable" prompt must not send a libp2p `open` the old way: it would download rtc-node
  before the user agreed.
- **Devices open at engine start**: `call_rtc::Engine::start` and `call_libp2p::Engine::start` open cpal in `spawn`
  before the session; `callMedia.offer` / `callLibp2p.offer` call `getUserMedia` first. Preparing two offers the
  current way would open the microphone twice (Linux: rust + native libp2p, both in the host; macOS: webview in the
  window + native libp2p in the host). Hence *deferred capture* below.
- **Versions**: the page is the published web app (Freenet) and can be newer or older than the desktop binary; but
  `call.html` / `callWindow.ts` is bundled in the binary (desktop `bundled::FILES`, Android APK), so host↔window
  messages always match, only page↔host needs compatibility. Android shares `callWindow.ts` (its `CallRelay.java`
  is webview-only, passes unknown fields, ignores unknown ops, caps `{"v":1,"backends":["webview"]}`): single-leg
  window behaviour must stay byte-for-byte the same; Android needs no Java change.
- **Platform backends** (`call::backends_on`): Windows `webview, rust, libp2p` (libp2p media in the window,
  WebCodecs, video); macOS `webview, rust, libp2p` (libp2p native, audio only); Linux `rust, libp2p` (no webview
  WebRTC; libp2p native, audio only); Android `webview`.
- **First-run download vs ring timeout**: a callee enabling libp2p may download ~43 MB; the caller's ring timeout is
  60 s from the invite. Needs a callee → caller "setting up" signal (new optional `kind`, ignored by old clients).
- **Entry size**: an invite with both an SDP (≤ 32 KiB, typically 3–8 KiB) and a hint (≤ 8 KiB) still fits the 64 KiB
  entry; `sendCallSignal` already drops device copies that do not fit.
- **Headless e2e (TASK-094)**: Linux only, so WebRTC there is the `rust` engine and libp2p the native engine (audio
  only). The harness drops `PULSE_SERVER` / `PIPEWIRE_*`: no audio device, cpal fails → a debug-only fake audio
  device is needed. `h.page(name)` only targets the main windows (`pickTarget` skips `call.html`): the call window's
  DOM needs a harness addition. rtc-node downloads need network.
- **Debug PeerIds (added requirement)**: the Debug view already shows this instance's node peer id (`debugPage.ts`
  "Peer id", from the host's `status.peerId`; built-in and Windows window sessions use the same node, so the same id).
  Nothing shows call ids today. The page already receives both ids in every libp2p call: mine in the `offer` /
  `answer` event (window `RtcNode.peerId` or the native engine's `Desc::P2p`), the peer's in the sealed invite /
  accept `p2p.peerId`; and libp2p `connected` is only reached through channels of that PeerId (`createPeerGate`,
  `call_libp2p::PeerGate`), so "connected" = confirmed. No host status change is needed for the ids. Direct vs
  relayed: neither `rtcNode.ts` nor `rtc_client.rs` reads any connection address today; it depends on whether
  rtc-node's v3 channel / connection events carry the remote multiaddr (`/p2p-circuit` = relayed): optional, to be
  checked against libp2p-rtc's PROTOCOL.md, omitted if not available. The call window has no page storage, so the
  page sends the debug data.
- **Flag for the maintainer (not blocking, plan follows the decision literally)**: "libp2p preferred" turns a video
  call into a voice call whenever the libp2p side is audio only (callee or caller on macOS/Linux) even if WebRTC
  could carry video (e.g. Windows ↔ macOS with the webview engine). If wanted instead: "prefer libp2p unless the call
  is video and libp2p is voice only on either side while WebRTC is not" is a one-function change (`chooseTransport`).

## Plan

### Reuse
- `calls.ts`: `parseCallSignal`, `createCallController` (state machine, `arm`/`expire`, `signal`), `callCaps` /
  `callAudioOnly` / `readCaps`, `syncHostConfig`, `isValidLocalNodeUrl`. `localBackend`'s WebRTC branch becomes
  `webrtcBackend`.
- `callMedia.ts` / `callLibp2p.ts` (`CallMedia` interface, `createPeerGate`, `downgrade`), `callWindow.ts`
  (`voiceOnly`, `showControls`, `fail`, progress/approval statuses), `callGlue.ts` (`enableCalls` confirm, moderation).
- `call.rs` `Relay` (`HOST_FIELDS` stripping, `send_open`, `node_ready` / `node_progress` / `node_failed`,
  `engine_event`, `perform`), `web.rs` event loop, `rtc_host.rs` `NodeHost` (`configure`, `call_needs_node`,
  `call_ended`, `readiness`, unchanged), `call_audio.rs` (`devices`, `Io`), engines' injectable `open` (tests).
- `debugInfo.ts` / `debugPage.ts`, `preferences.ts` `initRtcNodeSettings` (kept as is, moved under the libp2p switch).
- No contract change, nothing stored on Freenet changes shape: `legacy.ts` not involved. Old signals and old
  settings stay readable as described below.

### Settings and migration (`calls.ts`, per device, `safeStorage`)
```ts
export type CallEngine = "auto" | "webview" | "rust";
export type CallSettings = { webrtc: boolean; libp2p: boolean; engine: CallEngine };
// keys: radica_call_webrtc "1"|"0", radica_call_libp2p "1"|"0", radica_call_engine; node keys unchanged
export function migrateCallSettings(get: (k: string) => string | null): CallSettings; // pure
export function getCallSettings(): CallSettings;          // runs the migration on first read, writes the new keys
export function setCallTransportEnabled(t: CallTransport, on: boolean): void;  // + legacy mirror + syncHostConfig
export function setCallEngine(e: CallEngine): void;
export const getCallsEnabled = () => webrtc || libp2p;    // "calls on" everywhere it is used today (poll, canRingMe)
export function webrtcBackend(engine: CallEngine, caps: HostBackend[]): "webview" | "rust" | null;
export function transportsHere(caps): CallTransport[];   // webrtc if webview|rust in caps, libp2p if libp2p in caps
export const hasDualHost = () => readCaps()?.dual === true;
export function hostConfig(s: CallSettings, node, localUrl): RtcHostMessage; // pure, see below
```
- Migration, only when neither `radica_call_webrtc` nor `radica_call_libp2p` is stored: `on = radica_calls_enabled
  === "1"`, `b = radica_call_backend`; `webrtc = on && b !== "libp2p"`, `libp2p = on && b === "libp2p"`, `engine = b`
  if `webview`/`rust` else `auto`. Calls off before → both off (engine kept).
- **Legacy mirror** on every write: `radica_calls_enabled = webrtc||libp2p ? "1" : "0"`, `radica_call_backend =
  libp2p ? "libp2p" : engine`, so an older binary sharing `storage.json` (Radica + Messenger) or a downgrade behaves.
- Removed exports: `getCallBackend`, `setCallBackend`, `setCallsEnabled`, `offerTransport`, `localBackend`,
  `CallBackend` (the `rtcHost.ts` local `Backend` type stays, it is the wire value).
- **`config` on the wire is unchanged** (contract 2 of TASK-092): `hostConfig` sends `calls: webrtc||libp2p`,
  `backend: libp2p ? "libp2p" : engine`. Old and new hosts then keep the built-in node up exactly while the libp2p
  switch is on (`uses_node`), with no Rust change in `rtc_host.rs`. `status.wanted` stays right.
- `enableCalls(t?)` (`callGlue.ts`): confirm with the privacy text of `t` (`callPrivacy.ts`), then
  `setCallTransportEnabled(t, true)`. A call button with calls off turns on WebRTC if this device has a WebRTC
  backend, else libp2p.

### Capability JSON (desktop `capabilities_json`)
`{"v":1,"backends":[…],"audioOnly":[…],"rtcNode":true,"dual":true}`. `dual: true` = this host and its call window
speak TASK-095 (`open.also`, `open.enable`, `drop`, `peer_setup`, `answer.transport`, window `enable`). Absent
(Android, older desktops): the page never sends those; it offers one transport (WebRTC if on, else libp2p) and an
incoming call on a transport that is off is declined `unsupported` as today.

### Signal (wire, `CallSignal` v1, additive)
```ts
interface CallSignal {
  v: 1; call; from; to; media; reason?;
  kind: "invite" | "accept" | "decline" | "hangup" | "setup";   // "setup" new
  transport: CallTransport;      // invite: the primary (old-client-compatible); accept: the one chosen
  sdp?: string; p2p?: P2pInfo;   // invite: one or both = the offers; accept: only the chosen one's
  audioOnly?: CallTransport[];   // new, invite only: offered transports voice only on the caller's device
}
```
- **Offers** of an invite = `offeredTransports(s)`: `webrtc` if `sdp`, `libp2p` if `p2p`. Parse rule unchanged
  (the field of `transport` must be present for invite/accept); `audioOnly` filtered to known values, deduped, kept
  only on invites; `setup` needs no description.
- **New caller, both on** (and `dual` host): one invite with `sdp` + `p2p`, `transport: "webrtc"` (old callees are
  mostly WebRTC: `auto` was the default), `media` = requested unless every leg is voice only here, `audioOnly` = the
  voice-only legs when `media` is video (omitted when empty). One on: as today (one field, that transport).
- **New callee** chooses `chooseTransport(offers, usable)`: libp2p if offered and usable here, else webrtc. Accept:
  `transport` = chosen, only its description; `media: "audio"` if its backend here is voice only *or* the chosen
  transport is in the invite's `audioOnly` (then no video either way).
- **New caller reading an accept**: valid if `transport` ∈ its offers and that field is present; the chosen leg wins,
  the other is dropped. Downgrade to audio if `media: "audio"` or the chosen leg is voice only here.
- **`setup`**: callee → caller (and to the callee's own inbox, like accept/decline: `freenet.sendCallSignal`
  `answered`), sent when the callee pressed "Enable libp2p and answer". New caller: extends its ring timer to
  `SETUP_TIMEOUT_MS` and tells the window (`peer_setup`). The callee's other devices stop ringing. Old clients reject
  the kind in `parseCallSignal` → ignored.
- Compatibility, each way:

| Caller → callee | Invite sent | Callee reads | Accept sent | Caller reads |
|---|---|---|---|---|
| new (both) → old (webrtc setting) | `transport:webrtc`, sdp+p2p | webrtc, its sdp | `transport:webrtc`, sdp | webrtc ∈ offers → WebRTC |
| new (both) → old (libp2p setting) | same | webrtc, its sdp (old `localBackend("libp2p", "webrtc")` → `webview`/`rust`) | `transport:webrtc`, sdp | webrtc ∈ offers → WebRTC |
| new (both) → old, no WebRTC backend | same | `localBackend` null → decline `unsupported` | — | "cannot take this call" (as today) |
| new (one) → old | as today | as today | as today | as today |
| old (webrtc / libp2p) → new | one field | offers = {that one} → answer, enable prompt, or `unsupported` | `transport` = the invite's | `s.transport === c.transport` holds |
| old (libp2p) → new, enable | one field | enable prompt, `setup` sent | later accept | `setup` ignored: rings out at 60 s if rtc-node's first download is slower (limitation) |
| new → new | one or both | `chooseTransport` | chosen | chosen leg |

### Outgoing with both offers: legs and deferred capture
- A **leg** = one transport's half of an outgoing call: WebRTC (`webview` in the window or `rust` in the host) and
  libp2p (window on Windows, native engine on macOS/Linux). Only callers have two legs; a callee has one.
- **Deferred capture** (dual calls only; single-leg calls keep today's behaviour, caller preview while ringing
  included): each leg produces its offer **without opening any device**; devices open once, on the chosen leg, when
  the accept arrives. No camera/microphone permission prompt or capture while ringing in dual calls.
  - `callMedia.ts` `prepare(media)`: `RTCPeerConnection` with `addTransceiver("audio"|"video", {direction:
    "sendrecv", streams: [emptyStream]})` (one shared msid, so the remote side gets one stream), `createOffer`,
    gather. `accept(answer)` when prepared: `setRemoteDescription` first, then `getUserMedia` (audio only if the
    answer has no video), `sender.replaceTrack` per kind. `close()` before capture holds no device.
  - `callLibp2p.ts` `prepare()`: `connect()` (node, register both protocols) without `capture`; `accept(answer)`
    when prepared: `capture(answer.media === "audio" ? "audio" : kind)` then `gate.verify` + `openTo`.
  - `call_rtc.rs` / `call_libp2p.rs`: `Engine::start(..., deferred: bool)` (or `prepare`): the session builds the PC /
    rtc-node session and emits `Offer` first; `devices()` (the injected `open`) runs only on `accept`; `Mute` before
    that is remembered. Dropping the engine before accept never touched cpal.
- **Where**: the window prepares window legs, the host prepares host legs; the page collects the offers and writes one
  invite (keeps the relay dumb, same as today's single `offer` event).
- **Page → host** (`HostMessage`, only with `dual` caps):
  - `open` (caller): `{…today, backend: <webrtc backend>, also: "libp2p"}`. Host validates both in `backends`,
    `also` only `"libp2p"`, only `role: "caller"`, `backend !== "libp2p"`.
  - `drop`: `{op:"drop", call, transport}`: stop that leg (engine, node wait, window engine).
  - `answer` gains `transport` (dual calls only, so Android and single calls send exactly today's message).
  - `peer_setup`: `{op:"peer_setup", call}` → forwarded to the window.
  - `open` (callee): `enable: CallTransport` (see enable-and-answer).
- **Host → window** (bundled, same version): `open` keeps today's top-level fields for the WebRTC leg and adds
  `also: {backend: "libp2p", hostMedia?: true, node?, nodeToken?, nodeLocal?}`; in dual calls the window `open` is
  **not** held for the node. `{op:"node", call, node, nodeToken?, nodeLocal?}`: node access for a libp2p window leg
  that arrives after `open` (dual caller, or enable on Windows). `{op:"drop", call, transport}`. `{op:"peer_setup",
  call}`. `answer` with `transport`. Node fields stay host-only (`HOST_FIELDS` also stripped inside `also`).
- **Window/host → page** in dual calls: `offer`, `error`, `hangup` events carry `transport` (window: its leg; relay:
  the engine's). Single calls unchanged.
- **Relay** (`call.rs`): `Call` gets the legs (transport, backend, host_media), `chosen`, `enable`, `enabled`.
  Actions: `StartEngine(call, offer, deferred)`, `StartLibp2p(call, access, offer, deferred)`, `StopEngine(Option<
  Transport>)` (None = all), engine events `Ui::Engine(call, Transport, Event)`. Dual open: `Open`, rust leg →
  `StartEngine(deferred)`, libp2p leg → `NeedNode`; `node_ready`: host leg → `StartLibp2p(deferred)`, window leg →
  patch the held `open.also` or send `op:"node"`; `node_failed` / engine `Failed`/`Error` before the choice → `error`
  with `transport` to the page, `StopEngine(that)`, no window `state: failed` (the other leg lives). `answer` with
  `transport`: `StopEngine(other)`, chosen host leg gets `EngineAnswer`/`EngineAnswerP2p`, window gets the answer.
  `busy()` true while a libp2p leg exists; after a dropped libp2p leg `web.rs` runs `host.call_ended` like at a call's
  end (a deferred node stop).
- **Page controller** (dual caller): `Current` gets `offers: CallTransport[]`, `descs`, `legs: Record<CallTransport,
  HostBackend>`, `chosen?`. Offers arrive per leg; when all legs have one → invite. After the first offer,
  `DUAL_WAIT_MS = 10_000` for the rest: then `drop` the missing legs and invite with what is there (a libp2p leg
  still downloading rtc-node does not delay a WebRTC call). A leg's `error` before the invite drops it (`drop`), the
  call fails only when no leg is left; after the invite a leg error is ignored unless it is the chosen one. Setup
  timer `SETUP_TIMEOUT_MS` while a libp2p leg is pending (as today), ring timer from the invite written (TASK-088).
- **Window** (`callLegs.ts`, used by `callWindow.ts`): holds `Record<CallTransport, CallMedia | "host">`; prepares
  window legs and posts `offer` with `transport`; on `node` prepares the libp2p window leg; on `drop` closes it; on
  `answer(transport)` closes the others and makes the chosen one `rtc` (or `null` + `voiceOnly()` when the host
  carries it). Mute/camera toggles before the choice are stored and applied after.
- Teardown guarantees: the losing window leg's `close()` ends its `RTCPeerConnection` or rtc-node WebSocket (its
  channels are reset); the losing host engine is dropped (session cancelled; no cpal ever opened); a dropped libp2p
  leg lets a deferred built-in node stop run.

### Incoming: choice and enable-and-answer (`chooseIncoming`, pure)
```ts
chooseIncoming(offers, s: CallSettings, caps, dual): 
  | { kind: "answer"; transport; backend }   // offers ∩ enabled ∩ here, libp2p preferred
  | { kind: "enable"; transport; backend }   // none enabled; offers ∩ here (libp2p preferred); needs dual
  | { kind: "unsupported" }                  // nothing offered runs on this device (or no dual host to enable)
```
Calls off (both switches off) or `canRing` false → dropped silently, as today, before any choice.
- `answer`: `open` with the chosen backend and only the chosen description (the other stripped). Usual Accept / Decline.
- `enable`: `open` (callee) with `enable: transport`; the relay does **not** `NeedNode` and sends the window `open`
  at once. The window shows "<name> is calling you with libp2p" (or WebRTC), the privacy note of that transport
  (`callPrivacy.ts`: IP visible to the peer, and to relays for libp2p; libp2p's first start downloads rtc-node, about
  43 MB), **Enable libp2p and answer** and **Decline** (Report / Hide Author shown as always).
  - Click → window posts `cw: {ev:"enable"}`, shows controls and "Starting libp2p…". Relay: forwards `{ev:"enable"}`
    to the page; webrtc + rust → `StartEngine(callee offer)`; webrtc + webview → nothing (the window answers itself,
    like Accept); libp2p → `NeedNode`, then on `node_ready`: native → `StartLibp2p(callee offer)`, window →
    `op:"node"` and the window runs `createCallLibp2p(...).answer`.
  - Page on `enable`: `setCallTransportEnabled(t, true)` (sticks; `syncHostConfig` keeps the node per settings),
    libp2p → sends `setup` and arms `SETUP_TIMEOUT_MS`; then the usual `answer` → `accept`.
  - Download progress: existing `node_progress` → window `progress` ("Downloading rtc-node… N%"); local node approval:
    existing `approval` state. Failure: `node_failed` → page `error` → toast "libp2p is not available: …", call ends
    with `decline` reason `failed`; the switch stays on (the user turns it off in Settings).

### State machine changes (`createCallController`)
- `Current`: `transport` (primary, then chosen), `offers`, `legs`, `descs`, `chosen`, `setup` (callee pressed enable /
  caller got `setup`). States unchanged (`ringing` → `connecting` → `connected`).
- Caller `ringing`, not invited: collects per-leg `offer`s (above). Caller `ringing`, invited: `accept` (chosen ∈
  offers) → `connecting`, host `answer` (+`transport` in dual); `setup` → ring timer = `SETUP_TIMEOUT_MS`, host
  `peer_setup`; `decline` / `hangup` as today.
- Callee: invite → `chooseIncoming` (busy / unsupported / drop as today); window `enable` → `setup` flag, settings on,
  `setup` signal (libp2p), timer `SETUP_TIMEOUT_MS`; `answer` → `accept` with `transport` = chosen.
- My own `setup` from another device: like my `accept` (stop ringing here, `handled`).
- `hangup`/`decline` always carry `transport` = current (`chosen` once known).

### Interop matrix (W = Windows, M = macOS, L = Linux, A = Android; "both" = both switches on)
| Caller | Callee | Transport | Media of a video call |
|---|---|---|---|
| W both | W both | libp2p | video |
| W both | M both / L both | libp2p | voice (callee native libp2p audio only → accept `media:"audio"`) ⚑ |
| L both | any both | libp2p | voice (caller: every leg voice only → invite `media:"audio"`) |
| M both, engine webview | W both | libp2p | voice (invite `audioOnly:["libp2p"]`) ⚑ |
| M/W both, engine rust | W both | libp2p (W) | video on W↔W libp2p only when caller W; M: voice |
| any both | WebRTC-only (new) | webrtc | per SDP: webview↔webview video, `rust` either side voice |
| any both | libp2p-only (new) | libp2p | as libp2p rows |
| WebRTC-only | both | webrtc | per SDP |
| libp2p-only | both | libp2p | as libp2p rows |
| WebRTC-only | libp2p-only desktop (new) | enable prompt → webrtc | per SDP |
| libp2p-only | WebRTC-only desktop (new) | enable prompt (+`setup`, download) → libp2p | as libp2p rows |
| both / WebRTC-only | A | webrtc (A has no libp2p) | video unless the caller's engine is rust |
| libp2p-only | A | `unsupported` | — |
| new both | old, webrtc setting | webrtc | per SDP |
| new both | old, libp2p setting | webrtc (old `localBackend` serves a webrtc invite whatever its setting) | per SDP |
| new both | old, no WebRTC backend | `unsupported` (as today) | — |
| new page, old host (no `dual`) | any | one leg: WebRTC if on, else libp2p | as today |
⚑ = the maintainer flag in the Reality check (libp2p preferred costs video).
Audio-only engines: `rust` (everywhere) and native libp2p (M, L) never capture video; deferred capture on a voice-only
chosen leg opens only the microphone.

### Debug: PeerIds in the call window and the Debug view (added requirement)
- **Controller** (`calls.ts`) keeps `CallDebug = { transport: CallTransport | null; me: string | null; peer: string |
  null; confirmed: boolean; path: "direct" | "relayed" | null }` per current call: `me` from my own libp2p `offer` /
  `answer` event's `p2p.peerId` (the libp2p leg's in dual calls), `peer` from the invite's (callee) or the accept's
  (caller) `p2p.peerId`, `transport` = chosen (callee: at the choice; caller: at the accept), `confirmed` = libp2p
  `connected`, `path` from the optional `path` event. Exposed as `CallController.debug(): (CallDebug & { call;
  peerKey; role; state }) | null`.
- **Page → host** `{op:"debug", call, info: CallDebug | null}` (page-set, not a host field), sent by the controller
  **only while `getDebugMode()`** (a dep `debug(): boolean`, wired in `callGlue.ts` from `debugInfo.ts`), after
  `open` and on every change of `CallDebug`; `info: null` when Debug mode is turned off mid-call (`callGlue.ts`
  listens to the toggle via a small `onDebugModeChange` in `debugInfo.ts`). Relay: forwarded `ToWindow` for the
  current call only, strings length-checked (PeerId ≤ 128). Android `CallRelay.java` ignores unknown ops: no change
  (its calls are WebRTC; it simply shows no panel).
- **Window**: `#call-debug` panel, hidden until a `debug` message with `info` arrives, hidden again on `info: null`:
  "Transport: libp2p", "Me: <full id>", "Peer: <full id> (confirmed)", "Path: relayed". Every value via `textContent`
  into `<code>` elements with `user-select: all` (selectable, copyable); no `innerHTML`.
- **Debug view**: `collectDebugInfo(rtc, call)` takes the current call (`callGlue.ts` exports `currentCallDebug()`,
  read by `debugPage.ts`); `DebugInfo.call` adds a **Current call** section (peer name masked as shown, role, state,
  transport, my id, peer id, confirmed, path) shown only while a call is up; the existing "Peer id" row stays as this
  instance's node id. `debugReportText` adds the section (PeerIds are not secret; the token filter still runs).
- **Path (optional, core-12)**: if rtc-node v3 reports the remote address of a channel's connection, `callLibp2p.ts`
  posts `{ev:"path", call, path}` and `call_libp2p.rs` emits `Event::Path(relayed)` → relay `ToPage` path event;
  otherwise `path` stays null and the row is not shown.

### Files
- `[core]` `ui/src/calls.ts` (settings, migration, signal, choice helpers, controller, message types),
  `ui/src/callPrivacy.ts` (new: the two privacy notes and the enable labels; imports nothing, bundled in both the page
  and `call.html`), `ui/src/callLegs.ts` (new: window-side leg manager, imports only types and `callMedia` /
  `callLibp2p` factories through deps), `ui/src/callMedia.ts`, `ui/src/callLibp2p.ts`, `ui/src/callGlue.ts`
  (`enableCalls(t)`, `startCall`), `ui/src/freenet.ts` (`setup` also to my inbox), `ui/src/debugInfo.ts`
  (`DebugInfo`: `webrtc`, `engine`, `libp2p` instead of `backend`; report line), `ui/src/rtcHost.ts` (comment only).
  Rust: `apps/desktop/src/call.rs` (+ its tests), `web.rs`, `call_rtc.rs`, `call_libp2p.rs`, `call_audio.rs` (+ tests).
  Harness: `ui/scripts/harness.mjs` / `harness-lib.mjs` (call-window page, after TASK-094 is closed).
- `[ui]` `ui/index.html` (Settings calls section, `#guide-modal` calls), `ui/call.html`, `ui/src/callWindow.css`,
  `ui/src/callWindow.ts`, `ui/src/preferences.ts`, `ui/src/debugPage.ts`, `ui/src/updates.ts`.
- `[test]` `ui/tests/calls.test.ts`, `ui/tests/callBackends.test.ts`, `ui/tests/callLegs.test.ts` (new),
  `ui/tests/debugInfo.test.ts`, `ui/tests/e2e/095-calls-*.mjs` (new, harness scripts, not in `npm test`),
  `CHANGELOG.md`, `README.md`.
- Unchanged: `rtc_host.rs` (config wire unchanged), Android Java, contracts.

### Settings UI (`[ui]`)
Settings → Voice & Video Calls: intro note; **WebRTC calls** checkbox (`#calls-webrtc-toggle`) with **Engine**
select (`#call-engine-select`: Automatic + the device's WebRTC backends; hidden with a single one) and its privacy
note; **libp2p calls** checkbox (`#calls-libp2p-toggle`, hidden without `libp2p` in caps, e.g. Android) with its note
(relays, rtc-node download, voice only on Linux/macOS) and the existing `#rtc-node-row` under it. Turning a switch on
asks `enableCalls(t)` (that transport's text); off needs no confirm. `#calls-toggle` and `#call-backend-select` go.
Debug view: "Calls: WebRTC on (Automatic) · libp2p on" instead of "Backend".

### Moderation (AGENTS.md, 3 layers)
Unchanged and applied to every new path: (1) remote video frames are sampled by the window from whichever leg won and
checked with `analyzeImageFile` in `callGlue.ts` (blurred until checked); (2) hidden/blocked/never-written authors
never ring (`canRing` before `chooseIncoming`, so a stranger never gets an enable prompt nor learns anything), a
peer hidden or blocked mid-call ends it; `setup` from anyone but the current peer is ignored; (3) **Report** and
**Hide Author** stay in the call window for single, dual and enable-prompt calls. The debug panel shows only PeerIds
and the transport (no user content), as text.

### Docs
`updates.ts`, `#guide-modal` calls `<details>` (two switches, invite offers both, libp2p preferred, enable-and-answer,
compat with older versions), Settings notes (`[ui]`); `CHANGELOG.md`, `README.md` calls section (`[test]`);
`CONTEXT.md` (architect, done).

## Tasks
- [x] [core] core-1: `calls.ts` settings: `CallEngine`, `CallSettings`, `migrateCallSettings` (pure), `getCallSettings`, `setCallTransportEnabled`, `setCallEngine`, legacy mirror, `getCallsEnabled` = any switch, `webrtcBackend`, `transportsHere`, `hasDualHost`, `hostConfig` + `syncHostConfig` (wire unchanged: `backend: libp2p ? "libp2p" : engine`); remove `getCallBackend`/`setCallBackend`/`setCallsEnabled`/`offerTransport`/`localBackend`/`CallBackend`; `debugInfo.ts` `DebugInfo` (`webrtc`, `engine`, `libp2p`) + report line. Note for ui: `preferences.ts`/`debugPage.ts` stop compiling until ui-1/ui-4.
  > core: done (`ui/src/calls.ts` settings + `defaultCallTransport`, `debugInfo.ts`); calls.test.ts no longer loads (imports removed `getCallBackend`/`setCallBackend`/`setCallsEnabled`/`offerTransport`/`localBackend`), tester rewrites those cases.
- [x] [core] core-2: `ui/src/callPrivacy.ts` (no imports: WebRTC and libp2p privacy notes, enable button labels); `callGlue.ts` `enableCalls(t)` with those texts, `startCall` default transport (WebRTC if a WebRTC backend, else libp2p). after: core-1.
  > core: done: `callPrivacy.ts` (`TRANSPORT_NAME`, `CALL_PRIVACY`, `LIBP2P_VOICE_NOTE`, `CALL_RINGING_NOTE`, `ENABLE_AND_ANSWER`, `ENABLE_SETTING`, `enableConfirmText`, `callingWithText`, `startingText`, `peerSetupText`); `enableCalls(t = default)` checks `#calls-<t>-toggle`.
- [x] [core] core-3: `calls.ts` signal: `kind: "setup"`, `audioOnly` (parse/filter, invite only), `offeredTransports`, `chooseTransport` (libp2p preferred), `outgoingLegs(settings, caps, audioOnly, dual, media)` → `{legs, media, audioOnly}` (no `dual`: one leg, WebRTC first), `chooseIncoming` (answer / enable / unsupported). after: core-1.
  > core: done: `parseCallSignal` (`setup`, `audioOnly`), `offeredTransports`, `chooseTransport`, `descriptionOf`, `outgoingLegs` (returns null without a leg), `chooseIncoming`, types `CallLeg`, `IncomingChoice`.
- [x] [core] core-4: `calls.ts` message types (`open.also`, `open.enable`, `drop`, `peer_setup`, `answer.transport`, window ops `node`/`drop`/`peer_setup`, events with `transport`, `ev: "enable"`) and the controller: dual caller (per-leg offers, `DUAL_WAIT_MS`, leg errors → `drop`, one invite with primary webrtc, accept → chosen + downgrade + host `answer` with `transport`), callee (`chooseIncoming`, strip the other description, `enable` → setting on + `setup` signal + `SETUP_TIMEOUT_MS`), caller on `setup` (timer + `peer_setup`), my own `setup` stops ringing; `freenet.ts` sends `setup` to my inbox too. after: core-3.
  > core: done: types `WindowOpen`, `WindowLeg`, `CallDebug`, `CallDebugState`, `DUAL_WAIT_MS`; controller as planned (accept on an offered leg that failed after the invite fails the call; a tagged `hangup` before the choice drops that leg only with `reason: "failed"`); `freenet.ts` `setup` to my inbox. Old single-call controller cases pass unchanged (checked with a shimmed copy); the old "backend libp2p answers a webrtc invite as auto" now prompts/declines on purpose.
- [x] [core] core-5: `callMedia.ts` `prepare(media)` (transceivers on one empty stream, no `getUserMedia`; `accept` captures after `setRemoteDescription`, audio only when the answer has no video, `replaceTrack`) and `callLibp2p.ts` `prepare()` (connect + register only; `accept` captures then verifies/opens). `offer`/`answer` paths unchanged.
  > core: done: `CallMedia.prepare(media)` on both (`callMedia.ts`: transceivers on one empty stream, devices at `accept`, camera only if the answer takes video and `media` is not "audio"; `callLibp2p.ts`: connect + register, `accept` captures then verifies/opens). `offer`/`answer` untouched.
- [x] [core] core-6: `ui/src/callLegs.ts`: window leg manager over `CallMedia` factories (prepare window legs → `offer` with `transport`; `node` → libp2p leg; `drop`; `answer(transport)` → close the others, return the chosen `CallMedia` or `"host"`; stored mute/camera; `closeAll`), plus the enable-callee helper (webview answers now, libp2p window waits for `node`). after: core-4 (types), core-5.
  > core: done: `callLegs.ts` `createCallLegs(open, deps)` (`start`, `node`, `drop`, `answer(t, answer)` -> `CallMedia | "host"`, `setMuted`, `setCameraOff`, `chosen`, `current`, `transports`, `closeAll`; a leg failing before the choice posts `error` with `transport`), `createEnableCallee(open, deps)` (`enable()` posts `enable` then answers / "host" / waits `node`; `node`, `setMuted`, `setCameraOff`, `media`, `close`), `nodeAccess`, types `CallLegsDeps`, `ChosenLeg`.
- [x] [core] core-7: Rust deferred capture: `call_rtc::Engine` and `call_libp2p::Engine` start with `deferred` (offer first, injected `open`/`devices()` only on accept, mute remembered); debug-build-only `RADICA_CALL_FAKE_AUDIO=1` in `call_audio.rs` (silent 48 kHz mic, discarding speaker) for the headless e2e; unit tests with the injected `open` (not called before accept, called once after).
  > core: `Engine::start(offer, deferred, emit)` (`call_rtc`) and `Engine::start(access, offer, deferred, emit)` (`call_libp2p`). Shared `call_audio::Audio` (`now` / `later` / `open(&mut io)`): a deferred session reads an idle `Io` (a mic that never speaks, a discarding speaker), opens the injected `open` on the engine thread at the answer (`call_rtc`: after `set_remote_description`; `call_libp2p`: before `verify`/`open_to`), once; a failing `open` is then `Event::Error`. `deferred` is ignored for callees (offer given). Mute before the answer is the session's `muted`, so it holds. `call_audio::Streams` is now an enum (`Cpal(..)`, debug-only `Fake`); debug-build-only `RADICA_CALL_FAKE_AUDIO=1` makes `devices()` return `fake_devices()` (10 ms of silence every 10 ms at 48 kHz, speaker discards; its thread ends with the receiver). Tests: both engines `a_deferred_caller_offers_first_and_opens_its_devices_once_at_the_answer` (0 opens while ringing, 1 after, mute set while ringing holds, then the tone arrives), `..._dropped_while_ringing_never_opens_its_devices`, callee never deferred, deferred open error at the answer; `the_fake_microphone_is_silent_at_48_khz_and_stops_with_its_receiver`.
- [x] [core] core-8: `call.rs` Relay: dual `open` (`also` validated, host fields stripped inside `also`), legs, `drop`, `peer_setup` forwarding, `answer.transport` (stop the other leg, route to the chosen engine), engine events tagged by transport, `node_ready`/`node_failed` per leg (`op:"node"` to the window), `enable` (no `NeedNode` until the window's `enable`; then per backend as in Plan), `busy()`; Actions with transport/deferred; Rust tests for each. after: core-7.
  > core: `call::Transport` (`Webrtc` / `Libp2p`, `name()`); `Call` holds `legs` (transport + host_media), `dual`, `chosen`, `enable`/`enabled`, `after_open`. Actions: `StartEngine(call, offer, deferred)`, `StartLibp2p(call, access, offer, deferred)`, `StopEngine(Option<Transport>)` (None = all; `Some(Libp2p)` also = "libp2p leg gone, a deferred node stop may run"), `EngineMute` goes to every engine; `engine_event(call, transport, event)` drops events of a transport the call no longer has. **Security**: every page message has `HOST_FIELDS` stripped on entry (not only `open`: `answer` and `verdict` are forwarded to the window too); a dual `open.also` is validated (`"libp2p"`, or `{backend:"libp2p"}`; `libp2p` in caps; `role: "caller"` exactly; primary backend `webview`/`rust`; not with `enable`) and rebuilt by the host as `{backend:"libp2p", hostMedia?}`, so nothing the page puts inside reaches the window; node fields go into `also` (window not ready yet) or a host-built `{op:"node", call, node, nodeToken?, nodeLocal?}`; `op:"node"` from the page is ignored; `peer_setup` / `drop` to the window are rebuilt. Dual open: `[Open, StartEngine(None, true)?, NeedNode]`, window `open` not held for the node; `node_ready`: native → `StartLibp2p(None, true)`, window → patch `also` / `op:"node"`. `drop` (dual, before the choice, a leg it has): `StopEngine(Some(t))` + window `{op:"drop"}` (queued after the `open` if the window is not ready). `answer` in a dual call: `transport` names the leg (absent: inferred from exactly one of `sdp`/`p2p`; unknown → ignored); `StopEngine(Some(other))`, chosen host leg gets `EngineAnswer`/`EngineAnswerP2p`, window gets the answer (it closes its own losing leg); once. Before the choice a leg's `node_failed` / engine `Failed` (`code: "failed"`) / `Error` (`code: "devices"`) → `[StopEngine(Some(t)), ToPage(error + transport)]`, no window state; the leg stays until the page's `drop`. Page events of dual calls (`offer`, `error`, `hangup`) carry `transport`; single calls byte-for-byte as before. `node_failed` now `&mut self -> Option<Vec<Action>>`. `enable` (callee, value = the backend's transport): `[Open]` only, window `open` (with `enable`) sent at once, `busy()` false and the window's `accept` ignored until the window's `{ev:"enable"}` → `ToPage(enable)` + rust: `StartEngine(offer)` / webview: nothing / libp2p: `NeedNode`, then native `StartLibp2p(p2p offer, false)` or window `op:"node"`. Also fixed: a native libp2p callee's `accept` before `node_ready` no longer consumes its offer. `busy()` = a libp2p leg exists and is not an un-enabled enable. Window `decline`/`hangup` → `StopEngine(None)`. Tests: `a_dual_open_needs_a_webrtc_caller_and_libp2p_here`, `the_page_cannot_set_host_fields_inside_also_or_anywhere_else`, `a_dual_caller_s_answer_keeps_the_chosen_leg_and_stops_the_other`, `a_dropped_leg_stops_and_the_window_hears_after_its_open`, `a_dual_leg_fails_alone_until_the_answer`, `peer_setup_mute_and_hangup_in_a_dual_call`, `an_enable_open_starts_nothing_until_the_user_enables`, `a_native_callee_s_accept_before_the_node_keeps_its_offer`; the old single-call tests pass unchanged apart from the new Action shapes. The `web.rs` plumbing for these Actions is in this commit (it must compile), core-9 adds the capability.
  > note (ui, `callWindow.ts`/`callLegs.ts`): in a dual call the window may get `{op:"progress"}` while the libp2p leg downloads rtc-node, and `{op:"state", state:"approval"}` from a native libp2p leg on a local node, both before the choice; `{op:"drop"}` can arrive right after `open` (in the same tick) if the page dropped a leg before the window was ready.
- [x] [core] core-9: `web.rs`: two engine slots (`rtc`, `libp2p`), `Ui::Engine(call, transport, event)`, the new Actions, `host.call_ended` after a dropped libp2p leg, `capabilities_json` `"dual": true`; `cargo build` + `cargo test`. after: core-8.
  > core: `web.rs`: `HostEngines { rtc, libp2p }` (two slots, `stop(Option<Transport>)`, `set_muted` on both) replaces the single `HostEngine`; `Ui::Engine(call, Transport, Event)` (the rtc engine reports `Webrtc`, native libp2p `Libp2p`); `StartEngine`/`StartLibp2p` pass `deferred`; `StopEngine(Some(Libp2p))` marks the round like a call's end, so `host.call_ended` runs once `relay.busy()` is false (a dropped or losing libp2p leg lets a deferred built-in node stop happen); `node_failed` actions go through the relay loop (`calls.extend`). `capabilities_json` adds `"dual": true` (test `capabilities_follow_contract_1`, plus `host_engines_stop_per_transport`). `cargo test -p radica-desktop` 159 + 1 passed, `cargo clippy -p radica-desktop --all-targets`: only the 4 old warnings, `cargo build -p radica-desktop` ok. No live run.
- [x] [core] core-10: harness call windows: `h.page("A-call" | "B-call")` (and `ctl eval/text/wait/clicksel A-call …`) picking the `call.html` inspector target (`pickTarget(targets, url, { call: true })`). Only after TASK-094 is closed (its agent owns these files now).
  > core: (2026-12-13) API: `h.page("A-call" | "B-call")` → the same client as for A/B (`eval`, `text`, `exists`, `waitFor`, `rect`, `clickElement`, `frames`, `close`, `isClosed()`, `window`) on that app's call window (`call.html`, main frame); waits ≤ 10 s for the window and reconnects by itself when the call window closed or a new one opened (cached per X window id; the client ends on the target's `targetDestroyed`). `ctl eval|text|wait|clicksel <A|B|A-call|B-call> …`. harness-lib: `pickTarget(targets, radicaUrl, { call: true })` (last listed `call.html` target, else null; default unchanged), `isCallUrl(url)`, `isCallWindow(name)`, `PAGE_WINDOWS` = all four windows, `parseShellVars(text)`, `clickPlan(win, x, y, pointer)` → `{ x, y, rel, move, nudge }`; inspector: `connectInspector(port, { call: true })`, `isClosed()`; CLI: failure screenshots also of open call windows. TASK-093 quirks: (1) "pointer clicks never reach a call-window button" was not focus: the webviews run at `devicePixelRatio` 1.042 on Xvfb and `ui/testnet/e2e/lib.mjs` `callClick` passes CSS pixels to `h.click` (window pixels), so the click lands ~7 px up-left (event log in the call window: `pointerdown` on `MAIN`, not `#call-accept`); a dpr-scaled raw click works with the focus on another window, and `h.page("B-call").clickElement(sel)` (dpr-aware `rect`) presses Accept/Mute/Hang up/Decline with a plain click; `h.click` doc now says it takes X pixels. (2) `h.click` at the pixel the pointer is on first passes through a neighbour (`clickPlan.nudge`): 0.5 s instead of xdotool's 15 s wait. Verified on port 7620 (runs `20261213-151753`…`-152828`, all stopped, no leftovers): A→B call, `h.page("A-call")` read "Calling…"/"Waiting for the call…", B "Incoming voice call", `clickElement` Accept → both "Connected", Mute aria-pressed false→true, Hang up → both windows gone, a second call declined via `ctl clicksel B-call '#call-decline'`, `ctl text/wait/shot B-call`; the unchanged `call.mjs` passes (still through its Return fallback, see note). `npm test`: 1223/1224, the one failure is the intended change below.
  > note for test: `ui/tests/testnetHarness.test.ts:220` asserts `ctlCommand("eval", ["A-call", "1"])` throws ("call windows have no page client"): now valid, update it (and add `pickTarget(…, { call: true })`, `isCallUrl`, `clickPlan`, `parseShellVars` cases). `ui/testnet/e2e/lib.mjs` (not builder-harness's file): `callEval`/`callClick`/`callPress` can become `h.page("A-call" | "B-call")` + `clickElement("#call-accept")` etc., dropping the focus + Return fallback; test-6's `095-calls-*.mjs` should use that.
- [x] [core] core-11: debug PeerIds: `CallDebug` in the controller (`me`/`peer`/`transport`/`confirmed`/`path`), `CallController.debug()`, host `{op:"debug", call, info}` only while Debug mode is on (dep `debug()`), `info: null` on Debug mode off mid-call (`debugInfo.ts` `onDebugModeChange`); `callGlue.ts` wiring + `currentCallDebug()`; `debugInfo.ts` `collectDebugInfo(rtc, call)` + `DebugInfo.call` + report section; `call.rs` forwards `debug` to the window for the current call (length checks, Rust test). after: core-4, core-8.
  > core: done (page side): `CallControllerDeps.debug()`, `CallController.debug()` / `debugModeChanged()`, host `{op:"debug", call, info}` only while Debug mode is on, deduped, `info: null` once when it goes off mid-call; `me` from my libp2p offer/answer (null when WebRTC is chosen), `peer` from the invite (callee, libp2p chosen) / accept, `confirmed` at libp2p `connected`, `path` from a `{ev:"path"}` event; `debugInfo.ts` `onDebugModeChange`, `DebugCall`, `collectDebugInfo(rtc, call = null)`, `DebugInfo.call`, "Current call:" report section; `callGlue.ts` `currentCallDebug()`. The `call.rs` forwarding is the Rust agent's (core-8/9 worktree), per the coordinator.
  > fail: e2e `call-matrix.mjs` (runs 20261213-160654 and -161055, WebRTC-only A → both B and both A → WebRTC-only B): `B-call: no debug panel in a connected WebRTC call with Debug mode on` (A's panel shows "Transport WebRTC"; B's Debug view Current call is right). Cause: `call.rs` forwards the page's `debug` as a bare `Action::ToWindow` instead of `c.tell_window(...)`, so the first one (the controller sends it right after `open`) reaches the call window before it is ready and `web.rs` `window.radicaCall&&window.radicaCall(…)` drops it; a WebRTC callee's `CallDebug` never changes afterwards, so nothing is resent (callers and libp2p calls recover through later updates). Fix in core: queue `debug` like `drop` (`tell_window`, delivered `after_open`), plus a relay test "a debug before the window is ready arrives after the open". The tester re-runs `RADICA_E2E_MATRIX=webrtc-to-both,both-to-webrtc`.
  > core: fixed (2026-12-13): `call.rs` sends `debug` through `Call::tell_window_latest` (`tell_window`, after dropping a still-queued `debug` from `after_open`), so one sent before the window has its `open` follows it, and only the newest one (no growing queue; a queued `drop`/`node` keeps its place). Test `a_debug_before_the_window_is_ready_arrives_after_the_open_and_only_the_newest` (WebRTC callee: two debugs before `ready` → `open` + the newest; dual caller: `open`, `drop`, then the `info: null` that replaced the ids; single libp2p: held past `ready` until `node_ready`); the old forwarding test now readies the window first. `cargo test -p radica-desktop` 162 + 1 passed, clippy only the 4 old warnings. Harness `RADICA_HARNESS_PORT=7645 RADICA_CALL_FAKE_AUDIO=1 RADICA_E2E_MATRIX=webrtc-to-both,both-to-webrtc` (run 20261213-162656): 2/2 passed, both call windows' debug panels "transport WebRTC".
- [x] [core] core-12 (optional): connection path: check libp2p-rtc PROTOCOL.md v3 for a channel's / connection's remote address; if present, `callLibp2p.ts` posts `{ev:"path"}` and `call_libp2p.rs` emits `Event::Path` (relay → page `path` event); if not, write "not available" here and stop. after: core-11.
  > core: skipped, not available cheaply. PROTOCOL.md v3 channel events (`incoming`, `stalled`, `resumed`, …) carry no address. Only the `node` event `{"type":"connected","peer","relayed","addr"}` has one, and it needs `scopes.status` (the call window's session has `statusScope: false`; on a local node that scope widens the approval prompt). It also fires only when a connection is made, so a peer already connected before the call shows nothing without another `status` request. `CallDebug.path` stays null and the window hides the row. The controller still accepts a `{ev:"path"}` event if this is done later.
- [x] [ui] ui-1: Settings calls section in `index.html` (two switches, `#call-engine-select`, per-switch notes from `callPrivacy.ts` wording, rtc-node row under libp2p, libp2p block hidden without caps; remove `#calls-toggle`/`#call-backend-select`) and `preferences.ts` wiring (`getCallSettings`, `enableCalls(t)` on switch-on, `setCallTransportEnabled(t, false)` off, `setCallEngine`). after: core-1, core-2.
  > ui: done: Settings → Voice & Video Calls has `#calls-webrtc-block` (`#calls-webrtc-toggle`, `#call-engine-field` / `#call-engine-select`: Automatic + this app's webview/rust, hidden with one engine; `#calls-engine-help`, on Linux "Rust WebRTC: voice only") and `#calls-libp2p-block` (`#calls-libp2p-toggle`, hidden without `libp2p` in caps, the existing `#rtc-node-row` inside). Notes `#calls-<t>-note` filled from `callPrivacy.ts` (`CALL_PRIVACY`, `LIBP2P_VOICE_NOTE`), toggles `aria-describedby` them. On → `enableCalls(t)` (unchecked again on cancel), off → `setCallTransportEnabled(t, false)`, engine → `setCallEngine`. `#calls-toggle` / `#call-backend-select` removed; Advanced's Debug mode text mentions the call PeerIds.
  > note (test/harness): `ui/testnet/e2e/lib.mjs` `callAtoB` (lines ~283-292) still drives `#calls-toggle`, the "Turn on calls" button and `#call-backend-select` = "libp2p": now `#calls-libp2p-toggle` + "Turn on libp2p calls" (core-2 label), and no backend select (turn `#calls-webrtc-toggle` off for a libp2p-only side).
- [x] [ui] ui-2: `call.html` + `callWindow.css`: enable prompt (`#call-enable` button, `#call-enable-note`), room for the new statuses ("Starting libp2p…", "Waiting for <name> to set up libp2p…").
  > ui: done: `call.html` `#call-enable-note` (`.call-note`, under the status) and `#call-enable` (primary, `aria-describedby` the note, label set per transport from `ENABLE_AND_ANSWER`); `callWindow.css` `.call-note`, `#call-status` wraps long statuses.
- [x] [ui] ui-3: `callWindow.ts`: dual caller through `callLegs` (no local preview until chosen; `answer.transport`, `drop`, `node`, `peer_setup`), enable prompt flow (`open.enable` → prompt + note, click → post `enable`, then answer per backend / wait `node` / controls only for host media); single-leg behaviour unchanged (Android shares this file). after: core-6, ui-2.
  > ui: done: `callWindow.ts` branches on `open` only for TASK-095 calls (caller with `also` → `openDual`, callee with `enable` → `openEnable`); every other `open` takes the unchanged pre-095 path (the inline libp2p hooks became the shared `nodeHooks`, same calls). Dual: `createCallLegs(open, legDeps)` + `start()`, "Calling…", controls; no local preview until `answer` → `legs.answer(transport ?? inferred from sdp/p2p)` → chosen leg's `localStream` (or "host" → voice only); `drop` → `legs.drop`; `node` → `legs.node` / `enabler.node`; `peer_setup` (caller, before the answer, single calls on a dual host too) → "Waiting for <name> to set up libp2p…"; `progress` before the choice → "Calling… (downloading rtc-node, N%)"; `state: approval` shown. Enable: `createEnableCallee`, status "<name> is calling you with <t>", `#call-enable-note` = `CALL_PRIVACY[t]` + "stays on" line, `#call-enable` = `ENABLE_AND_ANSWER[t]` + Decline (Report / Hide Author shown); click → `enabler.enable()` (posts `{ev:"enable"}`, never `accept`), "Starting <t>…", controls, then the media or host; `progress`/`approval` ignored before the click. Mute/camera go to `legs` / `enabler` (stored until chosen), `finish` closes `legs.closeAll()` / `enabler.close()` / `rtc`. Frame sampling and verdicts unchanged (they read `#call-remote`, fed by the chosen leg only).
- [x] [ui] ui-4: `debugPage.ts`: WebRTC on/off + engine, libp2p on/off rows from the new `DebugInfo`; "Wanted: no (libp2p calls off)". after: core-1.
  > ui: done: `debugPage.ts` Calls list: "Calls" on/off, "WebRTC calls" on (engine label) / off, "libp2p calls" on/off (replaces "Backend"); rtc-node "Wanted": "no (libp2p calls off)".
- [x] [ui] ui-6: call window debug panel: `call.html` `#call-debug` (`<code>` values, `user-select: all`), `callWindow.css`, `callWindow.ts` handles `op:"debug"` (show on `info`, hide on `info: null`, values via `textContent` only, "(confirmed)" once confirmed, path row only when known). after: core-11, ui-3.
  > ui: done: `call.html` `#call-debug` (`aria-label`, hidden by default) under the moderation buttons: rows Transport (`#call-debug-transport`, "not chosen yet" while null), Me (`#call-debug-me`), Peer (`#call-debug-peer` + `#call-debug-confirmed` "(confirmed)" outside the `<code>`, so a selection copies the bare id), Path (`#call-debug-path`); each `<code>` `user-select: all`, `overflow-wrap: anywhere`. `callWindow.ts` `op:"debug"` → `showDebug(info)`: null hides the panel; values only via `textContent`, re-checked (transport/path enums, strings), rows with a null value hidden (so a WebRTC call shows only the transport; Path stays hidden, core-12 skipped). Nothing appears unless the page sends `info` (Debug mode on).
- [x] [ui] ui-7: Debug view **Current call** section in `debugPage.ts` (+ markup in `index.html` `#debug-modal` if needed): from `DebugInfo.call`, hidden without a call, ids selectable, `textContent` only. after: core-11, ui-4.
  > ui: done: `index.html` `#debug-modal` `#debug-call-section` ("Current call", hidden) with `#debug-call-dl`, after Calls. `debugPage.ts` passes `currentCallDebug()` (`callGlue.ts`) to `collectDebugInfo` on every render/refresh (every 4 s while open), so "Copy debug info" carries the section too; rows: With (masked name, outgoing/incoming, state), Transport (WebRTC / libp2p / not chosen yet), My PeerId, Peer's PeerId (+ "(confirmed)"), Path only when known; ids in `<code class="debug-mono debug-select">` (`user-select: all`, `18-debug.css`), all text via `textContent`. Section hidden without a call; the Debug view itself only exists with Debug mode on. rtc-node's "Peer id" row unchanged.
- [x] [ui] ui-5: `#guide-modal` calls `<details>` (two switches, both offers, libp2p preferred and its video cost, enable-and-answer, older versions, Android) and `updates.ts` entry (date of the merge). after: ui-1, ui-3.
  > ui: done: `#guide-modal` "Voice and video calls": Android line (both offered → WebRTC, libp2p only → declined), new paragraphs "Two ways to call", "With both on" (libp2p preferred, devices only after the answer, the video cost), "A call on a way you have off" (Enable … and answer, sticks, caller waits longer), "Older versions"; rtc-node, "Turn them on", Privacy (WebRTC STUN/no TURN vs libp2p relays) and Moderation (Report / Hide Author in every window, Enable prompt included) updated. "Debug mode" section: call settings, Current call and the call window's PeerIds line. `updates.ts`: 2026-12-13 entry at the top.
  > fail: `ui/index.html` guide "Older versions": "if it is set to libp2p only, it cannot take such a call, so ask them to update" is wrong: a pre-095 app answers a WebRTC-primary invite on WebRTC whatever its backend setting (a9870b40 `localBackend("libp2p", "webrtc", caps)` → `webview`/`rust`; pinned by `calls.test.ts` "an older callee answers a new caller's dual invite on WebRTC, whatever its own setting"). Say instead that an older app answers a call offering both on WebRTC (one with no WebRTC backend at all declines it, as before). `README.md` already says so. Note for the architect: `CONTEXT.md` "Both-offers invite" ("or declines `unsupported` with its libp2p setting") and the Plan's compat table row 2 / interop row "new both → old, libp2p setting: unsupported" carry the same claim.
  > ui: fix (2026-12-13): guide "Older versions" now reads "An older app answers a call that offers both on WebRTC, even if it is set to libp2p; only a device without WebRTC at all declines it, as before." `updates.ts` ("Calls with older versions keep working") and `README.md` ("an invite offering both is answered on WebRTC") already agree, unchanged. `npm run build` green, `tests/guide.test.ts` 2/2. Left to the architect: `CONTEXT.md` "Both-offers invite" and the Plan's compat table row 2 / interop row "new both → old, libp2p setting: unsupported" still carry the old claim.
  > arch: (2026-12-13) corrected: `CONTEXT.md` "Both-offers invite", Plan compat table row 2 and interop row "new both → old, libp2p setting" now say an older callee answers on WebRTC whatever its setting; `unsupported` only for a device with no WebRTC backend (new rows). No "Known limitations" bullet carried the claim.
  > ui: checks (2026-12-13): `npm run build` green; `npm test` 1166/1170, failing only `calls.test.ts` (removed exports, test-1..3), `testnetHarness.test.ts` `ctlCommand` (core-10 note) and, in this worktree only, `roomCryptoInterop` / `sharedProtocol` (no `attester/node_modules`; pass with it). Smoke of the built `dist/call.html` in headless Chrome (static server on 127.0.0.1:7630, no display, fake `ipc`/host messages, no app): single callee unchanged (Accept → `{ev:"accept"}`); enable libp2p (host media): prompt, note, Report/Hide Author, progress ignored before the click, click → only `{ev:"enable"}`, "Starting libp2p…", progress, Connected; enable WebRTC (webview): `enable` then the answer path (device error surfaced); dual webview + native libp2p: one `offer` with `transport:"webrtc"`, 0 `getUserMedia` while ringing, progress/peer_setup statuses, mute before the choice → `{ev:"mute"}` after a host-carried libp2p answer, voice only; window WebRTC leg chosen → exactly 1 `getUserMedia`, connected; `drop` in the same tick as `open` drops the pending libp2p leg; debug panel shows/hides, "(confirmed)", Path hidden. 360 px light/dark screenshots of the enable prompt looked right. Not done: a live A↔B run (test-6).
- [x] [test] test-1: `calls.test.ts` signal: dual invite parse (both kept, primary webrtc), `setup`, `audioOnly` filtering; an old-client fixture (pre-095 `parseCallSignal` + `localBackend` copied into the test) parses a dual invite and answers it on webrtc whatever its setting, the libp2p setting included; only a device with no WebRTC backend declines it `unsupported` (corrected 2026-12-13: this line first said the libp2p setting declines it `unsupported`, which the fixture disproved, see the finding below and ui-5); new callee answers old single invites; accept names the chosen transport and passes the old caller's `s.transport === c.transport` check. after: core-3.
  > test: done (`ui/tests/calls.test.ts`, "calls 095:" cases): dual invite parse (both kept, primary webrtc, the primary's own field still required), `setup` (no description; older clients drop it), `audioOnly` (known values, deduped, in order, invites only), an old-client fixture (TASK-092 `parseCallSignal` + `localBackend` + its accept check copied from a9870b40) reading the invite a new dual caller really writes, the old callee's accept taken by the new caller (WebRTC leg wins), a new callee answering old single webrtc/libp2p invites with an accept the old caller takes. **Finding**: the fixture shows an older callee with the **libp2p** setting does **not** decline a dual invite `unsupported`: pre-095 `localBackend("libp2p", "webrtc", caps)` returns `webview`/`rust` (its own old test said "a webrtc invite is answered as `auto` would"), so it answers on WebRTC; only a device with no WebRTC backend declines. The Plan's compat table row 2, `CONTEXT.md` ("Both-offers invite") and the guide state the opposite (see ui-5).
- [x] [test] test-2: `callBackends.test.ts`: migration table (every old `radica_calls_enabled` × `radica_call_backend`, new keys win), legacy mirror, `hostConfig` (backend `libp2p` iff the libp2p switch), `outgoingLegs` for W/M/L/A caps and without `dual`, `chooseIncoming` (libp2p preferred, enable, `unsupported` on Android / no `dual`), the media column of the interop matrix; `debugInfo.test.ts` updated. after: core-3.
  > test: done (`ui/tests/callBackends.test.ts`, "calls 095" cases): migration table (4 × 6 old values), new keys win (either one stored, only "1" on, unknown engine → auto), first read stores the migrated keys, legacy mirror on every write (and read back through the migration), `hostConfig` for all 12 combinations, `outgoingLegs` for W/M/L/A with and without `dual`, `chooseIncoming` (libp2p preferred, enable, `unsupported` on Android / without `dual` / engine not here), the interop matrix's transport + media through the real functions (25 rows incl. the e2e's Linux cases), `callLibp2p.prepare` (connect + register, no capture, held channels, `accept` captures what the answer takes, a dropped leg never captured). `debugInfo.test.ts`: see test-8.
- [x] [test] test-3: controller tests in `calls.test.ts` with fake host/send/timers: dual caller waits both offers, `DUAL_WAIT_MS` → `drop` + webrtc-only invite, leg error → `drop`, accept libp2p → host `answer` with `transport` and downgrade, single calls unchanged (no `transport` in `answer`); callee enable → `open.enable`, `enable` event → setting on + `setup` + 6 min timer; caller `setup` → timer + `peer_setup`; my own `setup` elsewhere stops ringing. after: core-4.
  > test: done (`ui/tests/calls.test.ts`): dual caller (open with `also`, waits both offers, one invite with sdp + p2p, primary webrtc), `DUAL_WAIT_MS` both ways (missing leg dropped, the invite's primary is the leg left, late offers/accepts ignored), leg error / tagged hang up `failed` before the invite → `drop`, fail only with no leg left (no signal before an invite), accept → host `answer` with `transport` and only its description, downgrade (callee audio, macOS webview `audioOnly`, Linux voice invite, none for a voice call), accept on a leg lost after the invite fails the call, the dropped leg's last word ignored after the choice, single calls on a dual host and without `dual` byte for byte as before (no `transport` in `answer`); callee with both on → libp2p with only `p2p`, `audioOnly`/Linux → voice, WebRTC-only callee → sdp only; Enable libp2p (open `enable`, nothing on before the click, switch sticks, `setup` once, `SETUP_TIMEOUT_MS`, timeout → `decline:failed` "libp2p did not start in time", node error → "libp2p is not available: …", switch stays on), Enable WebRTC (no `setup`), an answer without the `enable` event still turns it on, enable needs `dual`, strangers / calls off get silence; caller `setup` (only from the callee, once, `peer_setup`, rings to `SETUP_TIMEOUT_MS`; ignored in a WebRTC-only call); my own `setup` from another device stops ringing, not on the device that sent it. The old cases were moved to the two switches (`setCallTransportEnabled`/`setCallEngine`); "backend libp2p answers a webrtc invite as auto" replaced by the enable/unsupported table.
- [x] [test] test-4: `callLegs.test.ts` with fake `CallMedia` and a fake `getUserMedia`: no capture before the answer, loser closed, stored mute applied, host-carried chosen leg → controls only, `node` after `open`; `callMedia` `prepare` offer without capture. after: core-6.
  > test: done (`ui/tests/callLegs.test.ts`, 14 tests): `nodeAccess`; both window legs prepare, offers posted with their transport, 0 captures; answer closes the loser before the chosen leg captures, stored mute/camera applied first, only the chosen leg reaches the window's handlers, once; host-carried legs (rust + native libp2p, and webview + host libp2p) → "host", stored mute to the host; `node` after `open` (no URL, twice, after the choice or hang up ignored); `drop` in the same tick as `open`, the chosen leg cannot be dropped; a leg's prepare failure / "failed" state before the choice → `error` + `transport`, after → the window's; `closeAll`; enable callee (host media, webview answers after the click, libp2p window waits for `node`, close while waiting rejects, node in the open answers at once); `callMedia.prepare` (one sendrecv transceiver per kind on one stream, no `getUserMedia`; `accept` sets the answer before capturing exactly what it takes, `replaceTrack` per kind; a closed loser never captured).
- [x] [test] test-8: debug PeerIds: controller tests (no `debug` host message with Debug mode off; `me` from my offer/answer, `peer` from invite/accept, transport at the choice, `confirmed` at libp2p `connected`, `info: null` when Debug mode goes off mid-call); `debugInfo.test.ts` (`collectDebugInfo` with/without a call, report section); relay test for `debug` forwarding (in core-11's Rust tests, run here). In the e2e case (a) with Debug mode on both sides: A's call window panel shows A's id as "Me" and B's as "Peer" and vice versa, matching each Debug view's "Peer id". after: core-11, ui-6, ui-7.
  > test: done: controller (`calls.test.ts` "calls 095 debug"): nothing sent with Debug mode off (`debug()` still readable), callee peer from the invite / me from my answer / confirmed at `connected` / path (bad value ignored), deduped, `info: null` once when it goes off, the whole line again when back on, null after the call; dual caller me from its libp2p offer, peer + transport at the accept, WebRTC clears both ids. `debugInfo.test.ts`: `onDebugModeChange` (real changes only, unsubscribe), both switches + engine in `collectDebugInfo` and the report line, the Current call section (exact text, incoming/ringing, WebRTC, no "(confirmed)" before it is, Path only when known, token filter). Relay `debug` tests ran in test-5. e2e case (a): passed (A's panel Me = A's node "Peer id", Peer = B's, confirmed, and vice versa; Debug view Current call the same) — but see core-11's fail note for WebRTC calls.
- [x] [test] test-5: `cargo test` (relay + engine tests from core-7/8), `npm test`, `npm run build`, `cargo build`. after: core-9, ui-3, ui-1, ui-4.
  > test: (2026-12-13) `cargo test -p radica-desktop`: 161 + 1 passed; `cargo clippy -p radica-desktop --all-targets`: only the 4 old warnings (audio.rs ×2, host.rs, mesh.rs), none in call code; `npm test`: 1274/1274; `npm run build`: ok; the harness builds the debug binary (`cargo build`) on each run. `RADICA_HARNESS_PORT=7640 nix run .#ci-e2e`: exit 0, 11 passed (tools, unit, build, no-testnet, desktop-test, desktop-build, e2e-signin, e2e-two-users, e2e-close-b, e2e-call with the updated `callAtoB` 36.2 s, no-testnet-after), `e2e-call-matrix` "failed (best-effort)" in 4 min 08 s on the core-11 debug panel only (reused testnet, as in CI).
- [x] [test] test-6: e2e A↔B on the testnet through the harness, `RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- run --fresh --b --script ui/tests/e2e/095-calls-<case>.mjs` (Linux: WebRTC = `rust`, libp2p = native, voice; rtc-node download needs network, else record "skipped: no network"): setup = A and B signed in, a DM written both ways; cases (a) both ↔ both: accept carries `libp2p`, both call windows "Connected" (`h.page("A-call")`), Debug view shows channels; (b) WebRTC-only A → both B and both A → WebRTC-only B: `webrtc`, connected; (c) libp2p-only A → WebRTC-only B: B's window shows "Enable libp2p and answer", click, progress/connected, B's `#calls-libp2p-toggle` now checked; screenshots of each prompt under the run's `shots/`. after: core-10, test-5.
  > test: (2026-12-13) committed as `ui/testnet/e2e/call-matrix.mjs` (one script, four cases, `RADICA_E2E_MATRIX=<ids>` to pick; results + timings in `<run>/call-matrix.json`) instead of `ui/tests/e2e/095-calls-*.mjs`; `lib.mjs` `callAtoB` moved to the two switches (`setCallSwitches`: `#calls-webrtc-toggle` / `#calls-libp2p-toggle` + their "Turn on … calls" prompts), call windows through `h.page("A-call"|"B-call")` + `clickElement` (no focus + Return fallback, no own inspector code); wired into `ci:e2e` as best-effort `e2e-call-matrix` with a per-step `env` (`RADICA_CALL_FAKE_AUDIO=1`, `stepEnv`), `RADICA_E2E_CALL_REQUIRED=1` makes both call steps required. Harness port 7640, `--fresh --b`, fake audio, rtc-node from the existing `.testnet-harness/xdg-data` (no download needed). Run 20261213-161055: both↔both libp2p (ring 4.5 s, connect 10.6 s, hang up 0.4 s; run -160654: 4.8 / 0.7 / 0.3 s), WebRTC-only A → both B WebRTC (4.6 / 4.9 / 0.3 s), both A → WebRTC-only B WebRTC (4.8 / 4.9 / 0.5 s; A's losing libp2p leg gone while the call is up: rtc-node sessions back to 1/0), libp2p-only A → WebRTC-only B: B's rtc-node not running before the prompt, "Alice (testnet) is calling you with libp2p" + privacy note + "Enable libp2p and answer" / Decline / Report / Hide Author, click → connected over libp2p in 3.4 s, B's `#calls-libp2p-toggle` checked and Debug view "libp2p calls: on" afterwards (0.7 / 3.4 / 0.3 s). Every case: both windows "Connected", hang up closes both, no Current call left in either Debug view, rtc-node sessions/channels back to the pre-call values; Report and Hide Author shown in both windows while ringing (dual caller and enable prompt included). Debug: both↔both and enable: each call window's Me = its node's "Peer id", Peer = the other's, "(confirmed)", Debug view Current call the same. **Failed check** (production, core-11 reopened): the callee's call-window debug panel never appears in WebRTC calls. Media check (`/proc/*/fd` of every process of the run every 100 ms): 0 opens of `/dev/video*`, `/dev/snd/*`, `/dev/media*` over 2123 scans (1.1 M fds, 102 processes). Observation: run -161055's both↔both connect (10.6 s) followed two `Radica: libp2p open: … refused the channel` on B (retried, then connected).
- [x] [test] test-7 (after: test-8 too): rules check: moderation unchanged (frame verdicts, Report / Hide Author in dual and enable windows), `updates.ts`, guide, `CHANGELOG.md`, `README.md` calls section (two switches, both offers, enable-and-answer), `CONTEXT.md`; close the spec and its `ISSUES.md` row. after: test-6, ui-5.
  > test: (2026-12-13) checked: moderation unchanged (frame sampling/verdicts and `checkFrame` untouched in the diff; `canRing` before `chooseIncoming`, strangers and calls-off get silence (unit); Report / Hide Author shown in single, dual and enable windows (`callWindow.ts` both paths, e2e)); `updates.ts` 2026-12-13 entry on top; guide section present (but see ui-5's fail note); `CHANGELOG.md` entry added; `README.md` calls section rewritten (two switches, both offers, libp2p preferred and its video cost, enable-and-answer, older versions, Debug PeerIds) plus the harness/CI lines for `call-matrix.mjs` / `e2e-call-matrix`; `CONTEXT.md` terms present (one wrong claim, ui-5 note). Not closed: core-11 and ui-5 reopened.
  > test: (2026-12-13, after core-11 `f3d20312` and ui-5 `ebfc2c01` / `57d7885b`) re-checked: guide "Older versions", `CONTEXT.md` "Both-offers invite" and the Plan's compat/interop rows now agree with `README.md`, `updates.ts` and the old-client fixture (an older callee answers a both-offers invite on WebRTC whatever its setting; only a device with no WebRTC backend declines). Moderation unchanged (frame sampling/`checkFrame`/`analyzeImageFile`, `canRing` before `chooseIncoming`, `reportPost`/hide in `callGlue.ts` untouched); Report / Hide Author shown in the dual-caller and enable windows (`callWindow.ts` `openDual`/`openEnable` path, e2e every case, screenshot of B's enable prompt). test-1's task line reworded to what the fixture tests. Results: `npm test` 1275/1275; `npm run build` ok; `check-no-testnet ui/dist` ok; `cargo test -p radica-desktop` 162 + 1 passed; `cargo clippy -p radica-desktop --all-targets` only the 4 old warnings (audio.rs ×2, host.rs, mesh.rs). Harness `RADICA_HARNESS_PORT=7640 RADICA_CALL_FAKE_AUDIO=1 … --fresh --b --script ui/testnet/e2e/call-matrix.mjs` (run 20261213-163134): 4/4 (both↔both libp2p 4.7/0.7/1.6 s, WebRTC-only A → both B WebRTC 5.6/5.0/0.5 s, both A → WebRTC-only B WebRTC 4.7/5.1/0.3 s with A's losing libp2p leg gone during the call, enable-libp2p 0.6/3.8/0.3 s with B's switch on afterwards; ring/connect/hang up); both callees' debug panels now show "Transport WebRTC" in WebRTC calls. `RADICA_HARNESS_PORT=7640 nix run .#ci-e2e`: exit 0, 12 passed, 0 failed, 0 failed (best-effort), 0 skipped (`e2e-call-matrix` passed in 3 min 24 s, 4/4, run 20261213-164037). Ports 7509/7510/7520 and `.testnet/` untouched, no harness process left.
