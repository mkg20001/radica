# TASK-092: libp2p calls on every desktop OS, rtc-node protocol v3, a local node, and a Debug view

## Context & Goal
The libp2p call backend (TASK-084, TASK-090) is x86-64 Windows only: `apps/desktop/src/rtc_node.rs` downloads only
`rtc-node-windows-x86_64.exe`, `call::backends` offers `libp2p` only there, and its media runs in the call window on
WebCodecs, which WebKitGTK (Linux) and WKWebView (macOS) lack. The node is started per call and speaks protocol v1
(`ui/src/rtcNode.ts`). Radica has no way to see what the node is doing.

spore (`~/spore`, `src-tauri/src/rtc_node.rs`, `src/lib/rtcNode.ts`, `src/lib/libp2p.ts`) already does most of this:
a per-OS asset table, protocol v3 with `--token`, a "local node" option, graph and addrs from the admin API.
The protocol is `~/libp2p-rtc/PROTOCOL.md` (v1 to v3, *Version 3*, *Admin API*).

Goal (maintainer decisions, 2026-12-13):
1. **Cross-platform sidecar**: rtc-node runs on Linux (x86_64, aarch64), macOS (aarch64) and Windows (x86_64), like spore.
2. **Calls on every desktop OS**: Windows keeps WebCodecs media in the call window (audio + video). Linux and macOS get
   **native audio** in Rust: the app itself is an rtc-node v3 client (no Origin, `--token`), captures/plays with cpal and
   encodes/decodes Opus (reuse `call_rtc.rs`'s device/resampler/Opus code), audio only, wire-compatible with
   `callLibp2p.ts`'s audio channel (`/radica/call/audio/1`, `packChunk` framing) so Windows ↔ Linux calls work.
3. **Protocol v3**: every client (call window, native engine, debug view) uses `/v3`, subprotocol `libp2p-rtc.v3`,
   `hello` with `version: 3`, `regular: {tor: …}` as today's behaviour implies, `app: "Radica"`, scopes
   `{protocols: ["/radica/"], status: true}` where needed, `auth.token` = the built-in node's `--token`.
4. **Live framing**: call channels use `framing: "live"` on both `open` and `register` (PROTOCOL.md *Model*).
5. **Built-in node lifetime**: runs while the libp2p backend is selected (and calls are enabled), across calls, like
   spore; restarted when its flags change; killed with the app. Not per call any more.
6. **Local node** (desktop only): Settings → Voice & Video Calls gets *rtc-node: Built-in / Local*, with an editable URL
   (default `ws://127.0.0.1:7700/v3`). Local: Radica starts no sidecar, connects with v3, and on a `challenge` opens the
   node's `ui` approval page in the system browser and waits for the `auth` event; the grant token is stored and sent
   next time (dropped when `rejected`). Not offered in plain browsers.
7. **Debug mode**: a Settings toggle *Debug mode* (off by default, per device). When on, a **Debug** entry appears in the
   left rail and opens a *Debug view* page showing: app/version/platform, call backend + rtc-node mode, rtc-node state
   (running / not running / error, URL without token), peer id, **multiaddrs** (`GET /admin` `addrs` for the built-in
   node; for a local node what the session may see), and the **libp2p-rtc connection graph** (`graph` op / `/admin/graph.svg`,
   refreshed every few seconds while visible). Any further useful debug info is welcome (status counts, recent node
   events). The graph SVG comes from rtc-node: render it so it cannot run script in Radica's page (e.g. `<img>` with a
   blob/data URL, or sanitize).

## Requirements
- `rtc_node.rs`: asset per `(OS, ARCH)` (spore's table), unix `0o755`, kill-with-app on every OS (Windows job object stays;
  Drop elsewhere), sha256 check kept, `--auto-update false --crash-reports false` kept, URL `/v3`.
- `call::backends` offers `libp2p` on all desktop OSes that have an rtc-node build; the page knows when it is audio-only
  (as with `rust`: `c.media = "audio"`).
- Native page ↔ host IPC for: node status/addrs/graph for the Debug view, and node mode/local URL settings.
- Old settings keep working (`radica_call_backend`); no wire/contract/signed-message change besides the rtc-node protocol.
- No user-generated content: moderation does not apply.
- Docs per AGENTS.md: `updates.ts`, `#guide-modal`, `CHANGELOG.md`, `README.md` (libp2p-rtc integration), `CONTEXT.md`
  (Debug mode, local node, live framing, node lifetime).
- Tests: Rust unit tests (asset table, args, v3 hello/auth, live framing, chunk framing compat); `ui/tests/` for any new
  TS module; `cargo test -p radica-desktop`, `npm test`, `npm run build`.

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
Checked against `feat/libp2p` at `2d78e2f4` (v1.3.1). Nothing of this has shipped (`updates.ts` latest libp2p entry is
TASK-090's flags). Every premise of the spec holds:
- **Windows only**: `rtc_node.rs` has one `ASSET = "rtc-node-windows-x86_64.exe"` and `start` returns
  `"libp2p calls need x86-64 Windows"` elsewhere; `call::backends` offers `libp2p` only under
  `cfg!(all(windows, target_arch = "x86_64"))`; the downloaded file never gets `0o755` (no unix branch in `install`).
- **Per call**: `Relay::from_page` emits `Action::StartNode(id)` for each libp2p `open`; `web.rs` `spawn_node` starts it,
  `_node` is dropped on `Action::Close` and on main-window close. The node URL `ws://…/v1?token=…` is injected into the
  window's `open` as `node` (stripped from page input). Kill-with-app: Windows job object; elsewhere nothing but Drop
  (and `event_loop.run` skips destructors, so `CloseRequested` drops `_node` by hand).
- **Protocol v1**: `rtcNode.ts` opens subprotocol `libp2p-rtc.v1`, sends `hello {version: 1}` and reads top-level
  `peerId`/`hint`. v3 replies nest them under `regular` (PROTOCOL.md *Version 2*), so the client must change shape, not
  only the version. No `framing` is sent on `register`/`open` (default `messages`). v1 sessions use the node's own
  identity with Tor as last resort, which is v2/v3 `regular: {tor: true}`: that is the value to send.
- **Media**: `callLibp2p.ts` runs WebCodecs in the call window; `call_rtc.rs` already has cpal capture/playback at
  48 kHz mono, `Resampler`, Opus encode/decode, all private to that file. Wire: `packChunk` = `u8 type (1 key, 2 delta)
  | f64 BE timestamp | data`, audio on `/radica/call/audio/1`, Opus mono 48 kHz 32 kbps; each side sends on channels it
  opens and plays the ones the peer opens; `createPeerGate` checks the PeerId from the sealed signal.
- **No WebSocket crate** in `apps/Cargo.lock` (no `tungstenite` of any flavour); `tokio` is a direct dep without the
  `net` feature. A new dep is needed: `tokio-tungstenite` (no TLS: loopback `ws://` only).
- **No debug mode** exists (`grep -ri debug ui/src` finds none); the rail has no Debug entry.
- **Page origin**: when served by the Freenet node the page is a sandboxed iframe with an opaque origin, which rtc-node
  v3 refuses (`Origin: null` → `forbidden`, PROTOCOL.md *Grants*). So the Debug view can never talk to rtc-node itself:
  everything goes through the host (`rtc:` IPC below). The call window (`BUNDLED_ORIGIN`) has a real origin and can.
- **Audio-only gap found**: a Windows caller of a *video* libp2p call keeps `kind = "video"` after the accept and would
  retry opening `/radica/call/video/1` every 2 s forever against a Linux/macOS callee that does not register it. The
  accept signal already carries the callee's `media` (`"audio"` once downgraded), but `calls.ts` does not pass it on and
  `callLibp2p.accept` ignores it. Fixed in this task (no wire change: `media` is already in the signal).
- **Grants are per Origin** (v3): a local node's grant for the call window (`https://radica.localhost` on Windows) does
  not admit the host (native, no Origin) and vice versa. On Windows with a local node the user may be asked twice
  (once for calls in the call window, once for the Debug view's host session). Accepted; the Debug view asks only on
  an explicit button press. Known limit: a callee's first approval happens after Accept and can outlast the 60 s
  connect timeout; the guide says to approve once beforehand (Debug view *Connect*, or a first outgoing call).
- Android (`MainActivity.callCapabilities`) never offers `libp2p` and has no `rtc` bridge method: unchanged, and every
  TS path must tolerate both being absent.
- No user-generated content: moderation does not apply (call video moderation is untouched; native libp2p is audio only).

No product decision is open: the maintainer's 2026-12-13 decisions above cover the change of course.

## Plan

### Overview
```
page (index, sandboxed) --rtc:{config|status|graph|connect}--> host (web.rs)
        ^------------- post_to_frames {type:"radica_rtc", msg} --+
host: rtc_host.rs  NodeHost: config -> builtin rtc-node (rtc_node.rs) | local URL; grants file; monitor v3 session
      call.rs      Relay: libp2p open -> NeedNode -> node_ready(access)
                     Windows: call window gets node URL + token (WebCodecs, audio+video, as today)
                     Linux/macOS: window is controls only, host runs call_libp2p.rs (cpal + Opus, audio only)
      rtc_client.rs async v3 client (tokio-tungstenite), used by call_libp2p.rs and the monitor
      call_audio.rs devices/resampler/Opus constants factored out of call_rtc.rs
```

### Reuse
- `rtc_node.rs`: keep `parse_release`, `latest`, `download`, `install`, `ensure_binary`, `node_args`, job object; spore's
  `asset_name()` table verbatim (`linux x86_64|aarch64`, `macos aarch64`, `windows x86_64`).
- `call_rtc.rs`: `devices()`, `Io`, `Resampler`, `capture`, `playback`, `RATE`, `FRAME` move to `call_audio.rs`
  unchanged (pure move); `call_rtc.rs` and `call_libp2p.rs` both use them. Opus via the existing `opus` crate.
- `call.rs` `Relay`: the `rust` backend's pattern (controls-only window, `StartEngine` at open for a caller and at the
  window's `accept` for a callee, `EngineMute`, `StopEngine` on `decline`/`hangup`, `engine_event` mapping) is reused
  for native libp2p. The libp2p `needs_node` hold stays.
- `web.rs`: `sendIpc` prefixes, `is_radica_url` gate, `post_to_frames`, `launch_externally` (approval page), the
  atomic 0600 write of `write_storage_atomic` (for the grants file; move it to a shared helper if `rtc_host.rs` needs it,
  e.g. `rtc_host::write_private` or keep one copy in `web.rs` and pass a closure).
- spore `src/lib/rtcNode.ts`: v3 `hello`, challenge, `auth` event, `token`/`tokenRejected`, `framing`, `status`, `graph`,
  `gap`: port into Radica's `rtcNode.ts` keeping Radica's smaller surface (no publish/subscribe/write queue).
- `calls.ts` settings pattern (`safeStorage`, per device) for node mode / local URL; `callCaps()` for capability JSON.
- `platformBridge.ts` `RadicaNativeBridge` for the new `rtc` method.

### Contracts (both sides build against these; do not change without editing this section)

**1. Capabilities** (`__radicaNative.callCapabilities()`), extended, old fields unchanged:
```jsonc
{"v":1, "backends":["webview","rust","libp2p"], "audioOnly":["rust","libp2p"], "rtcNode":true}
```
- `audioOnly`: backends whose media here is audio only. Windows: `["rust"]`; Linux/macOS: `["rust","libp2p"]`.
  Absent (Android, older apps) means `["rust"]`.
- `rtcNode`: true when this app has the `rtc` bridge method (desktop with an rtc-node build). Absent = false.
- Rust: `call::backends(has_call_page)` keeps its signature; add `call::audio_only() -> &'static [&'static str]` and
  `rtc_node::asset_name(os, arch) -> Option<&'static str>`; `backends` offers `libp2p` iff
  `asset_name(std::env::consts::OS, ARCH).is_some()` (and the call page is bundled).

**2. Page → host `rtc:` IPC** (`__radicaNative.rtc(json)` → `sendIpc("rtc:" + json)`, only from `is_radica_url`,
max 4 KiB, `v: 1` required, unknown ops ignored):
```ts
type RtcHostMessage = { v: 1 } & (
  | { op: "config"; calls: boolean; backend: CallBackend; node: "builtin" | "local"; localUrl: string }
  | { op: "status" }      // host answers one `status` event (async, fresh)
  | { op: "graph" }       // host answers one `graph` event
  | { op: "connect" }     // local node: open the host's session now, asking the user (approval page) if needed
);
```
- `config` is sent at page init and after every change of calls on/off, backend, node mode or local URL. The host runs
  the built-in node iff `calls && backend === "libp2p" && node === "builtin" && "libp2p" ∈ backends`. Restart when
  its args change or it exited; stop (drop) when no longer wanted, deferred while a libp2p call is current.
- `localUrl` is validated by the host (authoritative) and the page (feedback): `ws://` + host `127.0.0.1`, `localhost`
  or `[::1]` + explicit port + path `/v3`, no query/fragment/userinfo. Invalid → the host treats local mode as
  `state: "error"`, `error: "invalid local node URL"`.

**3. Host → page** (`post_to_frames({type:"radica_rtc", msg})`; page reads with `readRtcEvent(ev, window)`, same source
rule as `readCallEvent`):
```ts
type RtcStatus = {
  v: 1; ev: "status";
  version: string; os: string; arch: string;           // CARGO_PKG_VERSION, std::env::consts
  available: boolean;                                  // an rtc-node build exists for this os/arch
  wanted: boolean;                                     // the last config asks for a node (built-in or local)
  mode: "builtin" | "local";
  media: "window" | "native";                          // where libp2p call audio runs here
  state: "off" | "downloading" | "starting" | "running" | "approval" | "error";
  url: string | null;                                  // ws://…/v3, never with a token
  download: { received: number; total: number | null } | null;
  error: string | null;
  peerId: string | null; hint: string | null;          // from the host's monitor session
  addrs: string[] | null;                              // built-in: GET /admin `addrs`; local: null
  sessions: number | null; channels: number | null;    // built-in: GET /admin counts; local: null
  nodeStatus: Record<string, unknown> | null;          // the `status` op reply, passed through (≤ 64 KiB, else null)
  events: { at: number; event: Record<string, unknown> }[]; // last 50 `node` events, newest first, `at` = ms epoch
  grant: "token" | "builtin" | "none";                 // local: whether the host holds a grant; built-in: "builtin"
};
type RtcGraph = { v: 1; ev: "graph"; svg: string | null; error?: string }; // svg ≤ 2 MiB, else null + error
```
`approval`: local mode, the host has no (valid) grant; the Debug view offers *Connect*.

**4. Call window `open`** (host-only fields, stripped from page input by `Relay::from_page` like `node` today):
- `node: string` (`ws://…/v3`, no token), `nodeToken?: string` (built-in `--token`, or the stored local window grant),
  `nodeLocal?: true` (local node: a challenge may come) — Windows libp2p only.
- `hostMedia?: true` — the host carries the media (the `rust` backend and native libp2p): the window is controls only.
  The window decides on this field, no longer on `backend === "rust"` alone (keep that as fallback).
- New `op: "state"` value `"approval"` (`{v,op:"state",call,state:"approval"}`): waiting for the user to approve
  Radica on the local node's page in the browser.
- `op: "answer"` gains `media?: "audio"` when the callee's accept says audio and our call was video (downgrade).

**5. Call window → host** (`cw:`), new events, accepted only for the current libp2p call whose access is local:
- `{v,ev:"node_approve",call,ui}`: open `ui` in the system browser. Host checks `ui` is `http://` on the local node's
  own host and port (loopback), no control chars; else ignored.
- `{v,ev:"node_token",call,token: string | null}`: store (string, ≤ 512 printable ASCII) or drop (`null`, after
  `rejected`) the *window* grant for the current local URL.

**6. rtc-node v3 hello** (every client):
```jsonc
{"id":1,"op":"hello","version":3,"regular":{"tor":true},"app":"Radica",
 "scopes":{"protocols":["/radica/"],"status":<bool>},"auth":{"token":"…"} | null}
```
URL path `/v3`, subprotocol `libp2p-rtc.v3`. `status: true` for host sessions (native engine and monitor share one
grant), `false` for the call window. Peer id / hint from `ok.regular`. Challenge (`ok.challenge.ui`, `ok.rejected`)
→ open `ui`, wait for `{"ev":"auth","granted":true,"token","hello"}` (store token, use `hello`) or `granted:false`
(error "Radica was not allowed on this rtc-node"). `rejected` present → drop the stored token. Built-in node: the
token is its `--token`, so no challenge.

**7. Channels**: `register` and `open` on `/radica/call/audio/1` (and video on Windows) carry `framing: "live"`.

**8. Native audio wire** (`call_libp2p.rs`), byte-identical to `packChunk`: `0x01 | f64 BE timestamp_us | opus` (audio
chunks are always type 1; timestamp = 20 000 × frame index, a safe integer). Accept type 1 or 2, 9 < len ≤ 512 KiB.
Opus encoder 48 kHz mono, `Application::Voip`, 32 kbps, 20 ms frames (960 samples); decoder 48 kHz mono (decodes the
WebCodecs side's mono or stereo packets). On a `gap` event (`lost` n) conceal min(n, 5) frames with Opus PLC.
Test vector both sides: `{type:"key", timestamp:20000, data:[1,2,3]}` ⇔ `01 40 D3 88 00 00 00 00 00 01 02 03`.

**9. TS signatures the UI calls** (core provides):
```ts
// calls.ts
export type RtcNodeMode = "builtin" | "local";
export const DEFAULT_LOCAL_NODE_URL = "ws://127.0.0.1:7700/v3";
export function getRtcNodeMode(): RtcNodeMode;            // radica_rtc_node_mode, default "builtin"
export function setRtcNodeMode(m: RtcNodeMode): void;     // persists + syncHostConfig()
export function getLocalNodeUrl(): string;                // radica_rtc_local_url, default DEFAULT_LOCAL_NODE_URL
export function setLocalNodeUrl(url: string): boolean;    // false (not saved) when !isValidLocalNodeUrl
export function isValidLocalNodeUrl(url: string): boolean;
export function callAudioOnly(): HostBackend[];           // caps.audioOnly, default ["rust"]
export function canUseRtcNode(): boolean;                 // caps.rtcNode && libp2p ∈ callCaps() && bridge.rtc
export function syncHostConfig(): void;                   // sends `config`; no-op without bridge.rtc
// setCallsEnabled / setCallBackend now also call syncHostConfig()
// rtcHost.ts (transport only, imports nothing from calls.ts)
export type { RtcHostMessage, RtcStatus, RtcGraph };
export function rtcHost(msg: RtcHostMessage): boolean;    // false when the bridge has no `rtc`
export function readRtcEvent(ev: { data: unknown; source: unknown }, win: { parent: unknown }): RtcStatus | RtcGraph | null;
export function requestRtcStatus(timeoutMs?: number): Promise<RtcStatus | null>; // null: no bridge / timeout (5 s)
export function requestRtcGraph(timeoutMs?: number): Promise<RtcGraph | null>;
// debugInfo.ts (DOM-free)
export function getDebugMode(): boolean;                  // radica_debug_mode === "1", default false, per device
export function setDebugMode(on: boolean): void;
export type DebugInfo = { app: string; version: string | null; platform: string; appMode: string;
  callsEnabled: boolean; backend: CallBackend; caps: HostBackend[]; nodeMode: RtcNodeMode; rtc: RtcStatus | null };
export function collectDebugInfo(rtc: RtcStatus | null): DebugInfo;
export function graphImageSrc(svg: string): string;       // "data:image/svg+xml;base64,…" for an <img>: no script runs
export function debugReportText(info: DebugInfo): string;  // plain text for "Copy debug info"; never a token
export const DEBUG_REFRESH_MS = 4000;
```
The Debug view must render the graph only as `<img src=graphImageSrc(svg)>` (never `innerHTML`, `<object>` or
`<iframe>`), and every other host string with `textContent`.

### Rust files (core)
- `apps/desktop/Cargo.toml` / `apps/Cargo.lock`: `tokio-tungstenite` (default-features off, no TLS), `futures-util`
  if needed; tokio features `net`, `io-util`. `src/lib.rs`: `pub mod call_audio; pub mod call_libp2p; pub mod
  rtc_client; pub mod rtc_host;`.
- `rtc_node.rs`: `asset_name(os, arch)`; `parse_release(release, asset)`; unix `0o755` before the rename; `start`
  returns `Node { url: ws://…/v3, token, admin: http://127.0.0.1:port, args }` (args without port/token, for
  restart comparison); drop the Windows gate (error when `asset_name` is None); `admin_get(&Node, path)` (ureq, no
  proxy, 5 s timeout, ≤ 2 MiB) and `parse_admin(&Value) -> (addrs, sessions, channels)`. Keep `--auto-update false
  --crash-reports false`, sha256 check, `--allow-origin BUNDLED_ORIGIN` (v1/v2 only, harmless for v3). Linux: also
  `PR_SET_PDEATHSIG(SIGKILL)` in `pre_exec` if `libc` is already reachable (it is transitively: add it as a direct dep
  under `cfg(target_os="linux")`); macOS: Drop only.
- `rtc_client.rs`: async v3 session. Pure, tested: `hello_request(id, token, status_scope)`, `register_request(id,
  protocol)` / `open_request(id, peer, protocol, hint)` with `framing:"live"` (no `hint` key when empty),
  `data_frame(ch, bytes)`, `parse_text(&str) -> Incoming` (reply ok/err, `auth`, `incoming`, `credit`, `eof`,
  `stalled`, `resumed`, `closed`, `gap`, `hint`, `node`). `Session::connect(url, token, status_scope, on_challenge:
  impl FnOnce(String)) -> Result<(Session, Grant), String>` where `Grant { new_token: Option<String>, rejected: bool }`;
  `register`, `open`, `send(ch, bytes) -> bool` (credit; false = dropped), `reset`, `status`, `graph`, an event
  receiver. Test with an in-test fake server (tokio-tungstenite accept on 127.0.0.1:0): hello authorized, challenge →
  callback → `auth granted`, `granted:false`, credit accounting.
- `call_audio.rs`: pure move of `RATE`, `FRAME`, `Io`, `Resampler`, `capture`, `playback`, `devices`, `stream_error`
  from `call_rtc.rs`; the shared engine event type: `pub enum Event { Offer(Desc), Answer(Desc), Connected,
  Disconnected, Failed, Error(String), Approval(String), Token(Option<String>) }`, `pub enum Desc { Sdp(String),
  P2p { peer_id: String, hint: String } }`. `call_rtc.rs` re-exports `Event` so existing tests still compile.
- `call_libp2p.rs`: `Engine::start(access: NodeAccess, offer: Option<P2p>, emit) -> Engine`, `accept(P2p)`,
  `set_muted(bool)`; Drop = hang up + release mic. Thread + runtime like `call_rtc::Engine::spawn`; devices via
  `call_audio::devices` (injectable for tests, as in `call_rtc`). Flow: connect (challenge → `Event::Approval(ui)`;
  new token → `Event::Token(Some)`; rejected → `Event::Token(None)`), register audio (live), emit `Offer(P2p)` (caller)
  or, for a callee, verify the offer's PeerId, open to it, emit `Answer(P2p)`. Peer gate as `createPeerGate` (hold ≤ 8
  unverified, reset others). Open retry every 2 s, dropping the hint after a failure. `Connected` on the first accepted
  incoming channel and on `resumed`; `Disconnected` on `stalled`/`eof`/`closed` of a current channel, `Failed` after
  15 s. Muted = zero frames (keep the clock). `pack_chunk` / `parse_chunk` per contract 8.
  `pub struct NodeAccess { pub url: String, pub token: Option<String>, pub local: bool }` lives in `rtc_client.rs`
  (core-2); `rtc_host.rs`, `call.rs` and `call_libp2p.rs` import it from there.
- `rtc_host.rs`: `RtcConfig` parse/validate (`parse_config(&str)`), `is_local_node_url`, `is_approval_url(ui,
  local_url)`, `is_token`; `GrantStore` (`<data_local_dir>/rtc-node-grants.json`, `{ "<url>": {"native"?: tok,
  "window"?: tok} }`, 0600 atomic); `NodeHost` state machine: `configure(cfg, backends, call_active) -> Vec<HostAction>`
  (`StartBuiltin`, `StopBuiltin`, `StartMonitor(NodeAccess)`, `StopMonitor`), `started(gen, Result<Node>)`,
  `progress(gen, received, total)`, `access(Client::Window | Client::Native) -> Option<NodeAccess>` (built-in:
  url + `--token`; local: url + stored grant, `local: true`), `store_grant(client, Option<String>)`, `status_json()`
  per contract 3. Generation counter so a late start result of an old config is dropped (killing it). Monitor: a
  thread + runtime holding one `rtc_client` session (status scope) while the node is up (built-in always; local only
  with a stored native grant or after `connect`), keeping peer id, hint, 50 `node` events; serves `status` (status op
  + for built-in `admin_get("/admin")`) and `graph` (graph op) requests, replying through a callback the event loop
  turns into `post_to_frames`.
- `call.rs`: `Relay::new(native_libp2p: bool)` (web.rs passes `!cfg!(windows)`), `Default` = Windows behaviour for
  existing tests. libp2p `open` → `[Open, NeedNode(id)]` (replaces `StartNode`); `node_ready(call, &NodeAccess)`:
  window libp2p → `open.node/nodeToken/nodeLocal`; native → `open.hostMedia = true`, caller → `StartLibp2p(id,
  access, None)`, callee keeps access + offer `p2p` until the window's `accept` → `StartLibp2p(id, access,
  Some(p2p))`. `rust` opens also get `hostMedia: true`. Page `answer` with `p2p` on a native call → `EngineAnswerP2p`.
  Window `node_approve` → `OpenApproval(ui)` (validated with `rtc_host::is_approval_url`), `node_token` →
  `StoreToken(Client::Window, token)`; engine `Approval(ui)` → `[OpenApproval(ui), ToWindow(state approval)]`,
  `Token(t)` → `StoreToken(Client::Native, t)`; `Offer/Answer(Desc::P2p)` → page `{ev,"p2p":{peerId,hint}}`. Strip
  `node`, `nodeToken`, `nodeLocal`, `hostMedia` from page opens. `backends()` + `audio_only()` per contract 1.
  `busy() -> bool` (a libp2p call is current) for deferring a node stop.
- `web.rs`: `rtc:` IPC → `Ui::RtcPage`; `__radicaNative.rtc`; capabilities JSON (contract 1); `NodeHost` owned by
  the loop; `HostAction`s performed (start thread with progress → `Ui::NodeStarted(gen, …)` / `Ui::NodeProgress`,
  drop node, monitor start/stop); `NeedNode(id)` → `access()` now or after the start (`relay.node_ready` /
  `node_failed`); one `Option<HostEngine>` (enum of `call_rtc::Engine` / `call_libp2p::Engine`); `OpenApproval` →
  `launch_externally`; `StoreToken` → `GrantStore`; monitor replies → `post_to_frames({type:"radica_rtc",msg})`;
  `CloseRequested` drops node, monitor and engine. Remove `spawn_node` per call.

### TS files (core)
- `rtcNode.ts`: `RtcNode.connect(url, { token?, statusScope?, onPermission?(ui) })`, `/v3` subprotocol
  `libp2p-rtc.v3`, hello per contract 6, `regular` identity, challenge → `onPermission` → `auth` event; fields
  `token` (new grant) and `tokenRejected`; `register(protocol, onChannel, {framing})`, `open(peer, protocol, {hint,
  framing})`; `gap` channel event; `status()`, `graph()`; `hint` event with `as`.
- `callLibp2p.ts`: `createCallLibp2p(node: { url: string; token?: string; local?: boolean }, deps, hooks?: {
  onApproval?(ui: string): void; onToken?(token: string | null): void })`; live framing on every `register`/`open`;
  `accept(answer)` honours `answer.media === "audio"`: kind = audio, stop and drop the camera track and video encoder,
  open audio only, `audioOnly` becomes true. `packChunk`/`parseChunk` unchanged.
- `callMedia.ts`: `CallMedia.accept(answer: CallDescription & { media?: CallMediaKind })` (type only; webview ignores).
- `calls.ts`: types per contracts 4–5 (`HostMessage` open `nodeToken`, `nodeLocal`, `hostMedia`; answer `media`;
  `WindowMessage` state `"approval"`; `CallWindowHostEvent` for `node_approve` / `node_token`); invite and start use
  `callAudioOnly().includes(backend)` instead of `backend === "rust"`; on `accept` the `answer` HostMessage carries
  `media: "audio"` when `s.media === "audio" && c.media === "video"` (and sets `c.media = "audio"`); node settings and
  `syncHostConfig` per contract 9.
- `rtcHost.ts` (new): transport per contract 9.
- `debugInfo.ts` (new): per contract 9; `platform` from `navigator.userAgentData?.platform ?? navigator.platform`
  plus host `os/arch` when known; `appMode` from `getNativeAppMode()`.
- `platformBridge.ts`: `rtc?: (json: string) => void` on `RadicaNativeBridge`; doc the new capability fields.

### UI files (ui)
- `ui/index.html`: Settings → Voice & Video Calls: `#rtc-node-row` (hidden unless `canUseRtcNode()`) with
  `#rtc-node-mode-select` (Built-in / Local) and `#rtc-node-url-input` + `#rtc-node-url-error` (shown in Local
  mode); help text: libp2p now on Windows (audio + video), Linux and macOS (voice only); Local starts nothing and asks
  for approval in the browser once. A *Debug mode* checkbox `#debug-mode-toggle` in Settings (new small *Advanced*
  section, every platform). Rail: `#open-debug-btn` (hidden unless debug mode) in the *More* group near What's new.
  `#debug-modal.rail-page`: sections App, Calls, rtc-node (state, URL, error, download, peer id, hint, grant, *Connect*
  button for local `approval`), Multiaddrs list, Connection graph `<img id="debug-graph-img" alt="libp2p-rtc
  connection graph">`, Node status (`<pre>` of `nodeStatus`), Recent node events list, *Copy debug info* button.
  `#guide-modal`: update the calls `<details>` (libp2p on all desktops, voice only on Linux/macOS, Built-in/Local,
  approval), add a short *Debug mode* `<details>`.
- CSS (`ui/src/style.css`): Debug view layout (graph image `max-width: 100%`, scroll), monospace lists.
- `ui/src/preferences.ts`: wire node mode/URL (save on change/blur, inline error for invalid URL, show/hide URL by
  mode), debug toggle (`setDebugMode`, show/hide `#open-debug-btn` at init and on change).
- `ui/src/debugPage.ts` (new): renders `collectDebugInfo` into `#debug-modal`; while visible, every
  `DEBUG_REFRESH_MS` `requestRtcStatus()` + `requestRtcGraph()` (graph via `graphImageSrc` into the `<img>` only);
  stops when hidden; *Connect* → `rtcHost({v:1,op:"connect"})`; copy → `debugReportText`.
- `ui/src/main.ts`: `#debug-modal` in `railPages` with `open-debug-btn`; lazy-import `debugPage.ts` on open.
- `ui/src/callGlue.ts`: `syncHostConfig()` in `initCalls` right after the `reset` (before the `canCall` return).
- `ui/src/callWindow.ts`: `hostMedia` → controls only (`voiceOnly`, `rtc = null`); libp2p window → `createCallLibp2p(
  {url: m.node, token: m.nodeToken, local: m.nodeLocal}, mediaDeps, {onApproval: ui => post({ev:"node_approve",ui}),
  onToken: token => post({ev:"node_token",token})})`; `answer` with `media: "audio"` → `voiceOnly()`; state
  `approval` → "Approve Radica in your browser…"; progress text says rtc-node.
- `ui/src/updates.ts`: one entry dated 2026-12-13.

### Data / signed messages
No contract, log, signed-message or call-signal change (`CallSignal` untouched; `media` already in it). New per-device
storage keys: `radica_rtc_node_mode`, `radica_rtc_local_url`, `radica_debug_mode`. Old `radica_call_backend` /
`radica_calls_enabled` unchanged; nothing in `legacy.ts`. Old peers: a v1.3.x Windows peer and a v1.4 Windows peer
interoperate (same channels; live framing is per sender, PROTOCOL.md *Model*). A v1.3.x Windows caller of a video call
to a new Linux callee gets no downgrade (old `calls.ts`): its video open retries until hang up, audio still works.
Host-side new file `rtc-node-grants.json` (local grants, tokens never reach the page).

### Moderation
No user-generated content is created or displayed: native libp2p is audio only (no frames to check, as with `rust`);
the call window keeps Report / Hide Author for every backend; Windows libp2p video keeps on-device frame checks.
The Debug view shows only node data, rendered as text or an `<img>`.

### CONTEXT.md terms (added by the architect)
Updated **Call backend**, **Call window**, **rtc-node**; new **Built-in node / Local node**, **Node grant**, **Native
libp2p engine**, **Live framing**, **Debug mode / Debug view**, **`rtc:` IPC**, and a 2026-12-13 decision line.

## Tasks
- [x] [core] core-1: `rtc_node.rs`: `asset_name(os, arch)` (spore's table) and `parse_release(release, asset)`; unix `0o755` in `install`; drop the Windows gate; `Node { url /v3, token, admin, args }`; Linux `PR_SET_PDEATHSIG` (`libc` direct dep, linux only); `admin_get` + `parse_admin`. Tests: asset table incl. unknown pairs, `parse_release` with each asset name, args (flags kept, no token in `args`), mode 0755 (unix), `parse_admin` on a sample `/admin` JSON.
  > core: `rtc_node.rs`: `asset_name`/`this_asset`, `parse_release(release, asset)`, 0755 before persist, `start(bin, state, args, progress)` → `Node {url /v3, token, admin, args}` + `alive()`, `admin_get`/`admin_get_at`/`parse_admin`; Linux children forked by one app-long spawner thread with `PR_SET_PDEATHSIG` (it follows the forking thread); 8 tests.
- [x] [core] core-2: `rtc_client.rs` + `Cargo.toml`/`Cargo.lock` (`tokio-tungstenite` no TLS, tokio `net`/`io-util`) + `lib.rs` mod: v3 session per Plan (contract 6, 7) and `NodeAccess`. Tests: request builders (exact JSON incl. `framing:"live"`, no empty `hint`), `parse_text` for every event, data frame, fake-server connect (authorized / challenge → `auth` granted / denied / `rejected`), credit (send false at 0).
  > core: `rtc_client.rs`: builders (`hello_request`, `register_request`/`open_request` live, `reset/status/graph_request`), `data_frame`/`parse_data`, `parse_text -> Incoming`, `parse_hello`, `NodeAccess` (token redacted in Debug), `connect(url, token, status_scope, on_challenge: FnOnce(&Challenge)) -> (Session {client, events, peer_id, hint}, Grant)`; `Client` (Clone) `register/open/send/credit/reset/status/graph/close`; test-only `fake::FakeNode` hub; tokio-tungstenite 0.30 (no TLS) + futures-util; 12 tests.
- [x] [core] core-3: `call_audio.rs`: pure move of devices/`Io`/`Resampler`/`capture`/`playback`/`RATE`/`FRAME` from `call_rtc.rs`, plus `Event` with `Desc` (and `Approval`, `Token`); `call_rtc.rs` uses them (`Offer(Desc::Sdp)`); `call.rs` `engine_event` adapted; `lib.rs` mod. All existing `call_rtc`/`call` tests pass unchanged in meaning.
  > core: `call_audio.rs`: `RATE`, `FRAME`, `MAX_CONCEALED`, `Io` (pub fields, `Speaker`/`Streams` aliases), `Resampler`, `capture`, `playback`, `devices`, `stream_error` moved unchanged; `Event` (+`Approval`, `Token`) with `Desc::{Sdp, P2p}`; `call_rtc` re-exports both; `engine_event` sends `{ev, sdp}` or `{ev, p2p:{peerId,hint}}`; all 89 tests pass.
- [x] [core] core-4 (after: core-2, core-3): `call_libp2p.rs` native engine per Plan (contract 8), using `rtc_client::NodeAccess`. Tests: chunk test vector `01 40 D3 88 00 00 00 00 00 01 02 03` both ways, parse rejects (type 0/3, ≤ 9 bytes, > 512 KiB), peer gate (hold cap 8, wrong PeerId reset), and a loopback test of two engines (tone vs silence, mute) through the fake node from core-2 if feasible, else through a minimal in-test channel pipe.
  > core: `call_libp2p.rs`: `Engine::start(NodeAccess, Option<P2p>, emit)`, `accept(P2p)`, `set_muted`; `pack_chunk`/`parse_chunk` (test vector both ways), `PeerGate` (hold 8, reset others), `concealed(lost)`; a closed sending channel is reopened (TS does not, no wire change); `Gone` → `Failed`; loopback test of two engines (tone, mute) through the core-2 fake node, plus approval/token/denied; 8 tests.
- [x] [core] core-5 (after: core-1, core-2): `rtc_host.rs`: `parse_config`, `is_local_node_url`, `is_approval_url`, `is_token`, `GrantStore` (0600, atomic), `NodeHost` (`configure` → `HostAction`s, generation, `access`, `store_grant`, `status_json`), monitor thread (status/graph/events, `/admin` for built-in). Tests: config validation table, wants-builtin table (calls off, backend auto, local, no libp2p cap), restart on args change / dead child, stop deferred while `call_active`, URL/ui/token validators (non-loopback, wrong port, `wss`, query, userinfo, control chars), grant store round trip + drop, `status_json` never contains the token.
  > core: `rtc_host.rs`: `parse_request`/`parse_config`, `is_local_node_url`, `is_approval_url`, `is_token`, `write_private` (0600 atomic), `GrantStore`, `NodeHost<N: Process = Node>` (owns the node, so no `StopBuiltin` action: dropping kills; `configure`, `call_needs_node` (also starts the built-in node when no config came yet), `readiness`, `call_ended`, `started`/`progress` by `generation` (`gen` is reserved in edition 2024), `access`, `store_grant`, `connect`, `request_status`/`request_graph` → `Route`, `monitor_msg`, `status_json`), `graph_json`, `Monitor` (non-interactive gives up on a challenge; only *Connect* opens the approval page); 16 tests.
- [x] [core] core-6 (after: core-3, core-5): `call.rs`: `Relay::new(native_libp2p)`, `NeedNode`, `node_ready(call, &NodeAccess)`, native path (`hostMedia`, `StartLibp2p`, `EngineAnswerP2p`), `rust` opens get `hostMedia`, `node_approve`/`node_token`/`Approval`/`Token` mapping, field stripping, `backends()` via `asset_name`, `audio_only()`, `busy()`. Tests: rewrite `a_libp2p_open_waits_for_both_the_window_and_the_node` for `NeedNode` + access fields; native caller starts at node ready, callee at accept with the offer `p2p`; page cannot set `node`/`nodeToken`/`nodeLocal`/`hostMedia`; `node_approve` with a non-loopback or other-port `ui` and `node_token` on a built-in call are ignored; P2p offer reaches the page as `{ev:"offer",p2p}`; capability tables per OS.
  > core: `call.rs`: `Relay::new(native_libp2p)` (`Default` = Windows), `NeedNode`, `node_ready(call, &NodeAccess)` (window: `node`/`nodeToken`/`nodeLocal`; native: `hostMedia`, caller `StartLibp2p` at ready, callee at `accept` with the open's `p2p`), `rust` opens get `hostMedia`, page `answer.p2p` → `EngineAnswerP2p`, `node_approve`/`node_token` (window on a local node only, `is_approval_url`/`is_token`), engine `Approval`/`Token`, host fields stripped, `backends_on(os, arch, page)` via `asset_name`, `audio_only()`/`audio_only_on(os)`, `native_libp2p()`, `busy()`, `waiting_for_node()`; 18 tests.
- [x] [core] core-7 (after: core-4, core-5, core-6): `web.rs`: `rtc:` IPC gate, `__radicaNative.rtc`, capabilities JSON (contract 1), `NodeHost` + actions, `NeedNode` flow, `HostEngine` enum, `OpenApproval`, `StoreToken`, monitor replies to the page, drops on `CloseRequested`; remove per-call `spawn_node`. Update the bridge script tests (`rtc:` prefix, `audioOnly`, `rtcNode`). `cargo test -p radica-desktop` and `cargo build` on Linux green; Windows compile checked via `cargo check --target x86_64-pc-windows-gnu` if the target is installed, else note it for the tester.
  > core: `web.rs`: `rtc:` IPC (`rtc_ipc` gate: `is_radica_url`, ≤ 4 KiB) → `Ui::RtcPage`, `__radicaNative.rtc`, `capabilities_json()` per contract 1, `NodeHost` + `perform_host` (built-in start thread with progress, `Monitor`, approval page, `radica_rtc` posts), `NeedNode` → `call_needs_node`/`access`, `HostEngine::{Rtc, Libp2p}`, `OpenApproval`, `StoreToken`, deferred stop at call end, `CloseRequested` drops engine/monitor/node (`NodeHost::shutdown`); per-call `spawn_node` removed; `write_storage_atomic` uses `rtc_host::write_private`. 123 tests pass, `cargo build` green on Linux (built in the flake dev shell). Not checked: Windows/macOS compile (`x86_64-pc-windows-gnu` target not installed here), for the tester.
- [x] [core] core-8: `rtcNode.ts` v3 per Plan (connect options, hello, `regular`, challenge/`auth`, `token`/`tokenRejected`, framing, `gap`, `status`, `graph`, `hint.as`).
  > core: `RtcNode.connect(url, {token, statusScope, onPermission})` on `/v3` + `libp2p-rtc.v3`, hello per contract 6 (`helloParams` exported), `ok.regular`, challenge → `onPermission` → `auth`, `token`/`tokenRejected`, `framing` on register/open, `gap`/`closed` detail, `status()`, `graph()`, `hint` only for `as: "regular"`, `node` events.
- [x] [core] core-9 (after: core-8): `callLibp2p.ts` (node access object, hooks, live framing, audio downgrade on `accept`) and `callMedia.ts` `accept` parameter type.
  > core: `createCallLibp2p(access: CallNodeAccess, deps, hooks?: CallLibp2pHooks)`; `onToken(null)` on a challenge when a token was sent, `onApproval(ui)` (local only), `onToken(newToken)` after the grant; `register`/`open` with `CALL_FRAMING = "live"`; `accept({p2p, media:"audio"})` stops/removes the camera track, closes the video encoder, resets video channels, opens audio only, `audioOnly` getter true. `callMedia.accept` takes `CallDescription & {media?}`.
- [x] [core] core-10: `rtcHost.ts` (new, transport) and `calls.ts` (contract 4–5 types, `callAudioOnly`, media downgrade in invite/start/accept, node mode + local URL settings, `isValidLocalNodeUrl`, `canUseRtcNode`, `syncHostConfig` called from every settings setter) and `platformBridge.ts` `rtc`.
  > core: `rtcHost.ts` (`rtcHost`, `readRtcEvent` validates and copies status/graph, `requestRtcStatus`/`requestRtcGraph` with 5 s timeout, `RTC_REQUEST_TIMEOUT_MS`, `MAX_GRAPH_SVG`, `RtcNodeState`); `calls.ts` contract 4-5 types (`CallWindowHostEvent`, open `nodeToken`/`nodeLocal`/`hostMedia`, answer `media`, state `approval`), `callAudioOnly`, downgrade in invite/start/accept, `RtcNodeMode`/`DEFAULT_LOCAL_NODE_URL`/get/set node mode and URL, `isValidLocalNodeUrl`, `canUseRtcNode`, `syncHostConfig` from every setter; `platformBridge.ts` `rtc`.
  > note (builder-rust): the host checks the raw `localUrl` string, case-sensitive: `ws://` + `127.0.0.1` | `localhost` | `[::1]` + `:` + 1–5 digit port 1–65535 + exactly `/v3`. `isValidLocalNodeUrl` should test the raw string the same way (not `new URL(...)`, which lowercases `LOCALHOST` and drops `:80`), or the page may save a URL the host reports as `invalid local node URL`.
- [x] [core] core-11 (after: core-10): `debugInfo.ts` (new) per contract 9.
  > core: `getDebugMode`/`setDebugMode` (`radica_debug_mode`), `DebugInfo`, `collectDebugInfo(rtc)` (version: native app ?? host status ?? page build; platform + host `os arch`; appMode or `native`/`browser`), `graphImageSrc` (UTF-8 base64 data URL), `debugReportText` (URL without query, token-named keys dropped, `token=`-like text redacted), `DEBUG_REFRESH_MS = 4000`. Note for test-1: the 3 `calls libp2p` tests in `callBackends.test.ts` fail until their `FakeSocket` answers `hello` with `{regular:{peerId,hint}}`, expects `libp2p-rtc.v3`, and `createCallLibp2p` gets `{url, token}` (intended v1 -> v3 change).
- [x] [ui] ui-1 (after: core-9, core-10): `callWindow.ts`: `hostMedia` controls-only, libp2p access object + `node_approve`/`node_token` posts, `answer.media` downgrade → `voiceOnly`, `approval` state text, rtc-node progress text.
  > ui: `callWindow.ts` decides on `hostMedia` (rust fallback), opens libp2p with `{url, token, local}` + `node_approve`/`node_token` hooks, `answer.media` audio → voice only, `approval` state and rtc-node download text.
- [x] [ui] ui-2 (after: core-10, core-11): Settings: `index.html` calls section (node mode select, URL input + error, help text), Advanced section with `#debug-mode-toggle`; `preferences.ts` wiring (mode/URL save + validation, show rows only when `canUseRtcNode()`, debug toggle shows/hides `#open-debug-btn`); `callGlue.ts` `syncHostConfig()` in `initCalls`.
  > ui: Settings calls section gets `#rtc-node-row` (mode select, URL input with `role="alert"` error + `aria-invalid`, help), new Advanced section with `#debug-mode-toggle`; wired in `preferences.ts`; `syncHostConfig()` after the `reset` in `initCalls`; `.settings-field-error` in new `styles/18-debug.css`.
- [x] [ui] ui-3 (after: core-11, ui-2): Debug view: `#open-debug-btn` in the rail *More* group (hidden by default), `#debug-modal` markup, `debugPage.ts` (render, 4 s refresh only while visible, graph only via `<img src=graphImageSrc()>`, all text via `textContent`, *Connect*, *Copy debug info*), `main.ts` `railPages` entry + lazy import, CSS in `style.css`. Works in a browser too (no rtc-node rows filled, says "not available in this app").
  > ui: `#open-debug-btn` (More group, `hidden` unless Debug mode) + `#debug-modal` rail page; new `debugPage.ts` (textContent only, graph via `<img src=graphImageSrc()>`, refresh every `DEBUG_REFRESH_MS` only while visible and the app is in front, *Connect* with `withBusy`, *Copy debug info* with a prompt fallback); `main.ts` `railPages` entry + lazy import; CSS in `styles/18-debug.css` (phone: one column). Not added to `pageHash.ts` `PAGE_NAMES` (no `#page=debug` route).
- [x] [ui] ui-4 (after: ui-1, ui-2, ui-3): `updates.ts` entry (2026-12-13: libp2p calls on Linux/macOS voice, Windows audio+video, rtc-node v3, Local node option, Debug mode and where to find it) and `#guide-modal` (calls `<details>` updated, new *Debug mode* `<details>`).
  > ui: `updates.ts` 2026-12-13 entry; `#guide-modal` calls `<details>` (libp2p per OS, Built-in/Local, approve beforehand) and new *Debug mode* `<details>`. Build: only the missing core exports fail to type-check (checked clean against the Plan contracts with throwaway stubs outside the repo, vite build included).
- [x] [ui] ui-5 (after: ui-3): `#page=debug` route: add `"debug"` to `PAGE_NAMES` in `pageHash.ts` and map `#debug-modal` to it in `main.ts` (`railPageNames`), so the address bar shows `#page=debug` while the Debug view is open and a `#page=debug` link opens it. With Debug mode off, the link opens nothing (falls back to the feed), and the Debug button stays hidden. (maintainer request, 2026-12-13)
  > ui: `"debug"` in `PAGE_NAMES`, `[debugModal, "debug"]` in `railPageNames`; `openPageFromHash` with Debug mode off closes rail pages and syncs the hash to the feed. Note for test-5: `pageHash.test.ts` "PAGE_NAMES lists the 17 rail pages" now needs 18.
- [x] [test] test-1 (after: core-8, core-9, ui-1): `ui/tests/callBackends.test.ts`: v3 subprotocol + exact hello (token, `app`, scopes, `regular`), reads `ok.regular`; challenge → `onPermission(ui)` → `auth` granted resolves with new `token`, denied rejects, `rejected` sets `tokenRejected`; `framing:"live"` on register and open; `packChunk` test vector `01 40 D3 88 00 00 00 00 00 01 02 03`; video call `accept({p2p, media:"audio"})` opens audio only and stops the camera track; call window with `hostMedia` libp2p is controls only and posts `mute` to the host; window posts `node_approve` / `node_token` on challenge / grant. Update the existing v1-shaped fakes.
  > test: `FakeSocket` answers hello in the v3 shape (configurable: `regular` identity, `token`, challenge with/without `rejected`), the 3 v1 tests moved to `/v3` + `createCallLibp2p({url, token})`; new: contract 8 vector both ways, exact contract-6 hello (window: `status:false` + token; host: `helloParams(undefined, true)`, `auth: null`), v1-shaped reply rejected, challenge → `onPermission(ui)` → `auth` granted (token + identity), denied, unanswerable challenge, `rejected` → `tokenRejected`, `framing:"live"` on register/open (no empty `hint`), `gap`, regular-only `hint`, video downgrade (audio-only open, camera track stopped and removed, peer video reset), local-node hooks (`onToken(null)`, `onApproval`, `onToken(new)`; none on a built-in node), call window `hostMedia` libp2p (controls only, `mute` to host, no socket/mic, `approval` text) and window `node_token`/`node_approve` then `answer`. Fresh window modules via `callWindow.ts?<tag>`. Mutation check: `CALL_FRAMING = "messages"` or no `downgrade()` fails 2 tests. 24 pass.
- [x] [test] test-2 (after: core-10): `ui/tests/calls.test.ts`: `audioOnly` caps make a libp2p callee and caller audio (default `["rust"]` when absent); accept with `media:"audio"` to a video caller sends `answer` with `media:"audio"`; `isValidLocalNodeUrl` table; node mode / URL defaults and persistence; each setter sends one `config` over a fake `bridge.rtc`, none without it.
  > test: `audioOnly` caps (callee and caller audio, absent/invalid → `["rust"]`, unknown names dropped, browser), downgrade `answer` carries `media:"audio"` only for video → audio, `isValidLocalNodeUrl` table (4 good, 21 bad incl. `LOCALHOST`, port 0/65536, `/v3/`, query, userinfo, `\n`, non-strings), mode/URL defaults, persistence, trimming, bad stored values, one `config` per setter with exact values, none for an invalid URL or without `bridge.rtc`, a throwing bridge does not break a setter; `canUseRtcNode` table. 50 pass.
- [x] [test] test-3 (after: core-11): `ui/tests/debugInfo.test.ts` (new): debug mode off by default and persisted; `graphImageSrc` gives a `data:image/svg+xml;base64,` URL that round-trips the SVG (incl. non-ASCII); `readRtcEvent` ignores foreign sources and malformed messages; `requestRtcStatus` resolves on the matching event and null on timeout / no bridge; `debugReportText` never contains a token-looking `token=` or `nodeToken`.
  > test: new `ui/tests/debugInfo.test.ts`: debug mode default/persist/only `"1"`, `graphImageSrc` pure base64 round trip (Polish, emoji, CJK, `<script>`, empty, > 32 KiB), `readRtcEvent` sources (page, shell, foreign, null) and 13 malformed messages, copy/clean (bad counts, addrs, events, grant, extra keys, 50-event cap), graph size cap; `requestRtcStatus`/`Graph` match only their own event from the right source and remove the listener, null on timeout (not before), without `rtc`, with a throwing bridge, in a browser, without a window; `collectDebugInfo` browser vs app; `debugReportText` leaks none of 9 planted secrets (URL query, error, hint, nested/array/event keys, quoted text, addrs) and keeps the useful fields. 7 pass.
- [x] [test] test-5 (after: ui-5): `pageHash.test.ts`: `debug` round-trips through `pageNameOfHash`/`routeOfHash`/`withRoute`.
  > test: PAGE_NAMES now 18 (with `debug`); new test: `debug` through `pageNameOfHash`, `routeOfHash` (case-sensitive), `withRoute` (keeps other parts, idempotent, `feed` drops it), not a waiting link. 28 pass.
- [x] [test] test-4 (after: core-7, ui-4, test-1, test-2, test-3): `cargo test -p radica-desktop` (in `apps/`), `npm test`, `npm run build`; grep that `ui/src` has no `innerHTML` with graph SVG; `CHANGELOG.md` entry, `README.md` (Voice & Video Calls key feature: libp2p on every desktop OS, voice only on Linux/macOS, Local node, Debug mode; libp2p-rtc in Ecosystem); AGENTS.md checks; manual matrix if hardware allows (Linux ↔ Windows voice call both directions, Windows video ↔ Linux becomes voice, local node approval in browser and token reuse, app killed → no orphan `rtc-node` on Linux, Debug view graph refreshes), noting what could not be run; close the spec and its `ISSUES.md` row.
  > test: see *Verification (2026-12-13)* below.

## Verification (2026-12-13)
Tester, on `feat/libp2p` (Linux x86_64).
- `npm test` (ui/): **1073 pass, 0 fail** (was 1043 pass / 4 fail: 3 v1-shaped `callBackends` fakes, `pageHash` count). `roomCryptoInterop` and `sharedProtocol` pass in this checkout (their worktree failure was the missing `attester/` deps, environmental).
- `npm run build`: green (TypeScript + Vite; only the usual chunk-size notice).
- `cargo test -p radica-desktop` (flake dev shell, `apps/target`): **122 + 1 pass, 0 fail**.
- `cargo clippy -p radica-desktop --all-targets`: 4 warnings, all already there before this task (3 `collapsible_if` in `audio.rs:117`, `audio.rs:125`, `mesh.rs:26`; `new_without_default` in `host.rs:69`; none of these files changed on this branch). No new warnings.
- Windows/macOS compile: **not checked**. `cargo check --target x86_64-pc-windows-gnu` fails with `error[E0463]: can't find crate for core` (the dev shell has no Windows std; installed targets: linux gnu/musl, wasm32). macOS not available.
- Graph SVG: `ui/src` never passes it to `innerHTML`, `insertAdjacentHTML`, `outerHTML`, `<object>` or `<iframe>`; `debugPage.ts` sets it only as `graphImg.src = graphImageSrc(svg)`, every other host string with `textContent`. The app pages set no CSP of their own (a Freenet gateway CSP blocking `data:` images was not checked).
- AGENTS.md: `updates.ts` 2026-12-13 entry, `#guide-modal` calls `<details>` updated + new *Debug mode* `<details>`, `CONTEXT.md` terms, `CHANGELOG.md` entry (under 5.8.0), `README.md` (Voice & Video Calls key feature; libp2p-rtc in Ecosystem). Moderation: no user-generated content added (Debug view shows node data only; the call window keeps Report / Hide Author for every backend; native libp2p is audio only).
- Manual hardware matrix: **not run** (no second machine, Windows box, microphone or real rtc-node here): Linux ↔ Windows voice call both directions; Windows video ↔ Linux becomes voice; local node approval in the browser and token reuse; app killed → no orphan `rtc-node` on Linux; Debug view graph refresh against a live node.

