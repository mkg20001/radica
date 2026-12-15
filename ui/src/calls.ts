// Voice and video calls from a DM (TASK-084): the signal carried sealed in `call_signal` inbox entries, the per-device
// settings, and the call's state machine. Media and call UI live in the native call window (`call.html`); this side only
// signals. No DOM and no node: `ui/tests` drives it with plain objects.
import { isDefaultDevices, parseCallDevices, type CallDevices, type NativeDeviceList } from "./callDevices.ts";
import type { LogEntry } from "./logfold.ts";
import { getNativeBridge } from "./platformBridge.ts";
import { rtcHost, type RtcHostMessage } from "./rtcHost.ts";
import { safeStorage } from "./storage.ts";

export type CallMediaKind = "audio" | "video";
export type CallTransport = "webrtc" | "libp2p";
export type HostBackend = "webview" | "rust" | "libp2p";
/** The WebRTC switch's engine (TASK-095): Automatic picks the first of webview, rust that this device has. */
export type CallEngine = "auto" | "webview" | "rust";
/** The two per-device call switches (TASK-095), and the WebRTC engine. Both off: calls are off. */
export type CallSettings = { webrtc: boolean; libp2p: boolean; engine: CallEngine };
export type CallReason = "busy" | "declined" | "unsupported" | "timeout" | "ended" | "failed";
export type P2pInfo = { peerId: string; hint: string };
export type CallDescription = { sdp?: string; p2p?: P2pInfo };

/** v1, additive since TASK-095: an invite's offers are its descriptions (`sdp` = WebRTC, `p2p` = libp2p, one or both),
 *  `transport` its primary (the one an older callee answers); an accept's `transport` is the one chosen, with only its
 *  description. `setup`: the callee is turning libp2p on to answer (older clients drop the kind). */
export interface CallSignal extends CallDescription {
  v: 1;
  call: string;
  kind: "invite" | "accept" | "decline" | "hangup" | "setup";
  from: string;
  to: string;
  media: CallMediaKind;
  transport: CallTransport;
  reason?: CallReason;
  /** Invite only: offered transports that are voice only on the caller's device (a video call's). */
  audioOnly?: CallTransport[];
}

/** `open`'s fields, page -> host and host -> window alike (but `also`, below). */
type OpenFields = {
  op: "open";
  call: string;
  role: "caller" | "callee";
  media: CallMediaKind;
  /** The call's backend; in a dual call, its WebRTC leg's. */
  backend: HostBackend;
  peer: { key: string; name: string };
  offer?: string;
  /** libp2p in the call window (Windows): rtc-node's WebSocket (`ws://…/v3`, no token). Set by the host only. */
  node?: string;
  /** The built-in node's `--token`, or the stored grant of the local node for the call window. Host only. */
  nodeToken?: string;
  /** A local node: a challenge may come (approval in the browser). Host only. */
  nodeLocal?: true;
  /** The host carries the media (`rust`, native libp2p): the window is controls only. Host only. */
  hostMedia?: true;
  /** Callee (TASK-095, `dual` hosts): this transport is off here; the window asks "Enable … and answer" first, and the
   *  host starts nothing (no rtc-node download) before the window's `enable`. */
  enable?: CallTransport;
  /** **Window video** (TASK-096, Linux/macOS): this host-media libp2p leg's video runs in the call window, on its own
   *  rtc-node session (the node fields are the window's grant); the window posts its video verdict. Host only. */
  windowVideo?: true;
  /** The device choice (TASK-106), sent by the page only to a host with `devices: true` (an object, `{}` = defaults,
   *  so the window shows its Devices menu); the host rebuilds it from known fields, never a host field. */
  devices?: CallDevices;
} & Pick<CallDescription, "p2p">;

/** Page -> native host. The TASK-095 additions (`also`, `enable`, `drop`, `peer_setup`, `answer.transport`) go only to a
 *  `dual` host, and only in calls that need them: a single-transport call sends exactly the pre-095 messages. */
export type HostMessage = { v: 1 } & (
  /** `also`: a dual caller's second leg, besides `backend`'s WebRTC one. */
  | (OpenFields & { also?: "libp2p" })
  /** `media: "audio"`: the callee took our video call as voice only. `transport`: a dual call's chosen leg. */
  | ({ op: "answer"; call: string; media?: "audio"; transport?: CallTransport } & CallDescription)
  /** Stop one leg of a dual call (its offer came too late, or it failed before the invite). */
  | { op: "drop"; call: string; transport: CallTransport }
  /** The callee is turning libp2p on to answer: the window says so (forwarded). */
  | { op: "peer_setup"; call: string }
  /** Debug mode only: the call's transport and libp2p PeerIds for the window's debug line (forwarded); null hides it. */
  | { op: "debug"; call: string; info: CallDebug | null }
  | { op: "verdict"; call: string; blocked: boolean; label?: string }
  /** The call is over. A desktop host also forwards it to a call window that has its `open` (TASK-103, **window
   *  release**): the window finishes (if it has not), releases its media and rtc-node sessions and answers
   *  `ev: "released"`; the host destroys it then, or after its `CLOSE_GRACE` (1 s). Android closes at once. */
  | { op: "end"; call: string }
  | { op: "reset" }
  /** TASK-106, `devices` hosts only: open the call window in **device setup** mode (no call) with the current choice.
   *  Refused during a call (`ev: "error"`, `call: "setup"`, `code: "busy"`). */
  | { op: "setup"; devices: CallDevices }
);

/** The reserved call id of the device setup window (TASK-106): never a call, a page `open` with it is refused. */
export const SETUP_CALL = "setup";

/** A dual call's libp2p leg as the host hands it to the window: `hostMedia` when the host's native engine carries it,
 *  else the node access (or none yet: `op: "node"` follows). `hostMedia` + `windowVideo`: the engine carries the audio,
 *  the window the video, with the node access for that (TASK-096). */
export type WindowLeg = { backend: "libp2p"; hostMedia?: true; windowVideo?: true; node?: string; nodeToken?: string; nodeLocal?: true };

/** The call window's `open`: the page's, host fields filled in, `also` as a `WindowLeg`. */
export type WindowOpen = { v: 1 } & OpenFields & { also?: WindowLeg };

/** What the call window's `window.radicaCall` hears: the page's messages, and the host's own. */
export type WindowMessage =
  | Exclude<HostMessage, { op: "open" } | { op: "setup" }>
  | WindowOpen
  /** Device setup (TASK-106): the window with no call. `native`: the host's devices (null: none it carries); `web.audio`:
   *  this host uses webview audio (list webview microphones); `web.video`: any video path (list cameras, preview). */
  | { v: 1; op: "setup"; call: typeof SETUP_CALL; devices: CallDevices; native: NativeDeviceList | null; web: { audio: boolean; video: boolean } }
  /** The host's native devices, after the window's `ev: "list"`. */
  | { v: 1; op: "native_devices"; call: string; list: NativeDeviceList }
  /** What the native engine opened (labels), after each open and switch; `fallback`: chosen kinds it could not open
   *  (the default was). */
  | { v: 1; op: "device_state"; call: string; input: string | null; output: string | null; fallback: ("audioIn" | "audioOut")[] }
  /** rtc-node is downloading (first libp2p call, and after it changes). */
  | { v: 1; op: "progress"; call: string; received: number; total: number | null }
  /** The connection when the host carries the media (`hostMedia`): the window has no other way to know. `approval`:
   *  waiting for the user to approve Radica on the local rtc-node's page in the browser. */
  | { v: 1; op: "state"; call: string; state: "connected" | "disconnected" | "failed" | "approval"; message?: string | null }
  /** Node access for a libp2p window leg that comes after `open` (dual caller, or enable-and-answer on Windows). */
  | { v: 1; op: "node"; call: string; node: string; nodeToken?: string; nodeLocal?: true };

/** Call window -> host only (`cw:`); never reaches the page. `node_approve`/`node_token`: for the current libp2p call on
 *  a local rtc-node. `node_approve`: open the node's approval page `ui` in the system browser. `node_token`: keep (string) or forget
 *  (null, refused) the window's grant for the local node. */
export type CallWindowHostEvent = { v: 1; call: string } & (
  | { ev: "node_approve"; ui: string }
  | { ev: "node_token"; token: string | null }
  /** Window video's verdict (TASK-096), once per call: the host holds the native engine's libp2p offer/answer for it
   *  and passes it on with `media: "audio"` when `ok` is false. */
  | { ev: "video"; ok: boolean }
  /** TASK-106: enumerate the host's native audio devices (answered with `op: "native_devices"`). */
  | { ev: "list" }
  /** TASK-106: the device setup window is done (Save or Cancel): close it. */
  | { ev: "done" }
  /** TASK-103: the answer to the host's `op: "end"`, once per call: the window's media and rtc-node sessions are
   *  released (or `RELEASE_MAX_MS`, `callLegs.ts`, passed). The host destroys the window now. */
  | { ev: "released" }
);

/** Call window (or the host) -> page. `frame`, `report` and `hide` are not the controller's: `callGlue.ts` handles them.
 *  In dual calls `offer`, `error` and `hangup` name their leg (`transport`). `enable`: the callee pressed "Enable … and
 *  answer" (window -> host -> page). `path`: how a libp2p call is connected, when rtc-node says. `media: "audio"` on an
 *  `offer`/`answer`: the host's window-video verdict was no, that leg is voice only (TASK-096). */
export type CallWindowEvent = { v: 1; call: string } & (
  | ({ ev: "offer" | "answer"; transport?: CallTransport; media?: "audio" } & CallDescription)
  | { ev: "decline" | "hangup"; reason?: CallReason; transport?: CallTransport }
  | { ev: "connected" | "closed" | "hide" | "enable" }
  | { ev: "frame"; jpeg: string }
  | { ev: "report"; reason: string }
  | { ev: "error"; code: string; message?: string; transport?: CallTransport }
  | { ev: "path"; path: "direct" | "relayed" }
  /** TASK-106: the device choice changed in the call window (Devices menu or setup Save): the page saves it
   *  (`callGlue.ts`, never the controller), the host also applies the native part. Also with `call: "setup"`. */
  | { ev: "devices"; devices: CallDevices }
);

/** What Debug mode shows about the current call (TASK-095): the transport (null until chosen), my and the peer's libp2p
 *  PeerIds (from my offer/answer and the peer's invite/accept), `confirmed` once a channel of that peer connected, and
 *  the connection path when rtc-node tells it. No user content. */
export type CallDebug = {
  transport: CallTransport | null;
  me: string | null;
  peer: string | null;
  confirmed: boolean;
  path: "direct" | "relayed" | null;
};

/** `CallController.debug()`: the current call's `CallDebug` and who and where it is. */
export type CallDebugState = CallDebug & { call: string; peerKey: string; role: "caller" | "callee"; state: "ringing" | "connecting" | "connected" };

export const RING_TIMEOUT_MS = 60_000;
export const CONNECT_TIMEOUT_MS = 60_000;
export const INVITE_MAX_AGE_MS = 120_000;
/** A libp2p caller's wait for its own offer: the first call downloads rtc-node. Also a callee's after "Enable libp2p
 *  and answer", and its caller's ring after the callee's `setup`. */
export const SETUP_TIMEOUT_MS = 6 * 60_000;
/** A dual caller's wait for its other leg's offer after the first one: then it invites with what it has. */
export const DUAL_WAIT_MS = 10_000;
/** How often to re-read `inbox/<me>` while a call is not connected yet, and while idle with the page visible. */
export const CALL_POLL_MS = 2_000;
export const IDLE_POLL_MS = 10_000;

/** How often to re-read `inbox/<me>` for call signals (a lost notification), or null not to. */
export function inboxPollMs(s: { on: boolean; visible: boolean; waiting: boolean }): number | null {
  if (!s.on) return null;
  return s.waiting ? CALL_POLL_MS : s.visible ? IDLE_POLL_MS : null;
}

const REASONS: readonly CallReason[] = ["busy", "declined", "unsupported", "timeout", "ended", "failed"];
const KINDS: readonly CallSignal["kind"][] = ["invite", "accept", "decline", "hangup", "setup"];
const TRANSPORTS: readonly CallTransport[] = ["webrtc", "libp2p"];
const HOST_BACKENDS: readonly HostBackend[] = ["webview", "rust", "libp2p"];

const isStr = (x: unknown, max: number): x is string => typeof x === "string" && x.length > 0 && x.length <= max;
const isKey = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);

/** A `CallSignal` from decrypted, untrusted JSON, with only known fields; null when it is not one. */
export function parseCallSignal(x: unknown): CallSignal | null {
  const s = x as Record<string, any> | null;
  if (!s || s.v !== 1 || typeof s.call !== "string" || !/^[0-9a-f]{32}$/.test(s.call)) return null;
  if (!KINDS.includes(s.kind) || !isKey(s.from) || !isKey(s.to)) return null;
  if (!["audio", "video"].includes(s.media) || !TRANSPORTS.includes(s.transport)) return null;
  const out: CallSignal = { v: 1, call: s.call, kind: s.kind, from: s.from, to: s.to, media: s.media, transport: s.transport };
  if (isStr(s.sdp, 32 * 1024)) out.sdp = s.sdp;
  // a hint is the node's signed list of addresses (up to 32), or empty before it knows any
  if (s.p2p && isStr(s.p2p.peerId, 128) && typeof s.p2p.hint === "string" && s.p2p.hint.length <= 8 * 1024)
    out.p2p = { peerId: s.p2p.peerId, hint: s.p2p.hint };
  if (REASONS.includes(s.reason)) out.reason = s.reason;
  if (out.kind === "invite" && Array.isArray(s.audioOnly)) {
    const list = TRANSPORTS.filter((t) => s.audioOnly.includes(t));
    if (list.length) out.audioOnly = list;
  }
  if ((out.kind === "invite" || out.kind === "accept") && !(out.transport === "webrtc" ? out.sdp : out.p2p)) return null;
  return out;
}

/** My inbox's `call_signal` entries not delivered yet (marked in `seen`, by signature): mine first, so that what another
 *  of my devices answered is known before the invite it answered. */
export function pendingCallEntries(entries: LogEntry[], me: string, seen: Set<string>): { e: LogEntry; b: any }[] {
  const out: { e: LogEntry; b: any }[] = [];
  for (const e of entries) {
    if (seen.has(e.sig)) continue;
    let b: any;
    try {
      b = JSON.parse(e.body);
    } catch {
      continue;
    }
    if (b?.type !== "call_signal" || typeof b.text !== "string" || !b.text.startsWith("e2e:")) continue;
    if (e.author !== me && b.to !== me) continue;
    seen.add(e.sig);
    out.push({ e, b });
  }
  return out.sort((x, y) => Number(y.e.author === me) - Number(x.e.author === me) || x.e.ts - y.e.ts);
}

// Settings, per device (TASK-095: two switches; `radica_calls_enabled` and `radica_call_backend` are the pre-095 keys,
// read once for the migration and kept as a mirror for an older binary sharing this storage).
const ENABLED_KEY = "radica_calls_enabled";
const BACKEND_KEY = "radica_call_backend";
const WEBRTC_KEY = "radica_call_webrtc";
const LIBP2P_KEY = "radica_call_libp2p";
const ENGINE_KEY = "radica_call_engine";
const NODE_MODE_KEY = "radica_rtc_node_mode";
const LOCAL_URL_KEY = "radica_rtc_local_url";

/** Which rtc-node the libp2p backend uses (desktop): the app's own sidecar, or one the user runs. */
export type RtcNodeMode = "builtin" | "local";
export const DEFAULT_LOCAL_NODE_URL = "ws://127.0.0.1:7700/v3";

const engineOf = (v: string | null): CallEngine => (v === "webview" || v === "rust" ? v : "auto");

/** The call settings from storage (`get` reads a key). Pure. With neither switch stored yet, from the pre-095 keys: calls
 *  on with the libp2p backend -> libp2p on, WebRTC off; with `auto`/`webview`/`rust` -> WebRTC on with that engine,
 *  libp2p off; calls off -> both off. */
export function migrateCallSettings(get: (k: string) => string | null): CallSettings {
  const webrtc = get(WEBRTC_KEY);
  const libp2p = get(LIBP2P_KEY);
  if (webrtc !== null || libp2p !== null) return { webrtc: webrtc === "1", libp2p: libp2p === "1", engine: engineOf(get(ENGINE_KEY)) };
  const on = get(ENABLED_KEY) === "1";
  const b = get(BACKEND_KEY);
  return { webrtc: on && b !== "libp2p", libp2p: on && b === "libp2p", engine: engineOf(get(ENGINE_KEY) ?? b) };
}

const write = (s: CallSettings): void => {
  safeStorage.setItem(WEBRTC_KEY, s.webrtc ? "1" : "0");
  safeStorage.setItem(LIBP2P_KEY, s.libp2p ? "1" : "0");
  safeStorage.setItem(ENGINE_KEY, s.engine);
};

/** This device's call settings. The first read after TASK-095 migrates the old keys and stores the new ones. */
export function getCallSettings(): CallSettings {
  const get = (k: string) => safeStorage.getItem(k);
  const s = migrateCallSettings(get);
  if (get(WEBRTC_KEY) === null && get(LIBP2P_KEY) === null) write(s);
  return s;
}

function save(s: CallSettings): void {
  write(s);
  // the legacy mirror: an older binary (or a downgrade) reading the same storage does what these settings say
  safeStorage.setItem(ENABLED_KEY, s.webrtc || s.libp2p ? "1" : "0");
  safeStorage.setItem(BACKEND_KEY, s.libp2p ? "libp2p" : s.engine);
  syncHostConfig();
}

/** Turns one call transport on or off (it sticks: Settings and the enable-and-answer prompt). */
export function setCallTransportEnabled(t: CallTransport, on: boolean): void {
  save({ ...getCallSettings(), [t]: on });
}

export function setCallEngine(e: CallEngine): void {
  save({ ...getCallSettings(), engine: engineOf(e) });
}

/** Calls are on: either switch. */
export const getCallsEnabled = (): boolean => {
  const s = getCallSettings();
  return s.webrtc || s.libp2p;
};

/** The WebRTC backend this device uses with `engine`, or null when it has none. */
export function webrtcBackend(engine: CallEngine, caps: readonly HostBackend[]): "webview" | "rust" | null {
  const wanted: ("webview" | "rust")[] = engine === "webview" || engine === "rust" ? [engine] : ["webview", "rust"];
  return wanted.find((b) => caps.includes(b)) ?? null;
}

/** The transports this device can run at all, whatever the switches say. */
export function transportsHere(caps: readonly HostBackend[]): CallTransport[] {
  const out: CallTransport[] = [];
  if (caps.includes("webview") || caps.includes("rust")) out.push("webrtc");
  if (caps.includes("libp2p")) out.push("libp2p");
  return out;
}

/** The transport a call button turns on when calls are off: WebRTC if this device has a WebRTC backend, else libp2p. */
export const defaultCallTransport = (caps: readonly HostBackend[]): CallTransport => (transportsHere(caps).includes("webrtc") ? "webrtc" : "libp2p");

export const getRtcNodeMode = (): RtcNodeMode => (safeStorage.getItem(NODE_MODE_KEY) === "local" ? "local" : "builtin");
export function setRtcNodeMode(m: RtcNodeMode): void {
  safeStorage.setItem(NODE_MODE_KEY, m === "local" ? "local" : "builtin");
  syncHostConfig();
}

/** A local rtc-node's v3 WebSocket: `ws://` on a loopback host with an explicit port, path `/v3`, nothing else (no
 *  query, fragment or user info). The host checks the same. */
export function isValidLocalNodeUrl(url: string): boolean {
  const m = typeof url === "string" ? /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})\/v3$/.exec(url) : null;
  if (!m) return false;
  const port = Number(m[1]);
  return port >= 1 && port <= 65535;
}
export function getLocalNodeUrl(): string {
  const v = safeStorage.getItem(LOCAL_URL_KEY);
  return v && isValidLocalNodeUrl(v) ? v : DEFAULT_LOCAL_NODE_URL;
}
/** Saves the local node's URL (trimmed); false, and nothing saved, when it is not a valid one. */
export function setLocalNodeUrl(url: string): boolean {
  const v = typeof url === "string" ? url.trim() : "";
  if (!isValidLocalNodeUrl(v)) return false;
  safeStorage.setItem(LOCAL_URL_KEY, v);
  syncHostConfig();
  return true;
}

/** The native app's call capabilities JSON (contract 1 of TASK-092), or null in a browser or an app too old for calls. */
function readCaps(): Record<string, any> | null {
  try {
    const bridge = getNativeBridge();
    if (typeof bridge?.call !== "function") return null;
    const caps = JSON.parse(bridge.callCapabilities?.() ?? "null");
    return caps?.v === 1 && Array.isArray(caps.backends) ? caps : null;
  } catch {
    return null;
  }
}

/** The host and its call window speak TASK-095 (dual invites, `drop`, `peer_setup`, enable-and-answer). Absent on
 *  Android and older desktops: one transport per call, as before. */
export const hasDualHost = (): boolean => readCaps()?.dual === true;

/** The host can play a Spore radio station into the page (TASK-116 `op: "radio"`). Absent on Android and older desktops. */
export const hasRadioHost = (): boolean => readCaps()?.radio === true;

/** The host speaks TASK-106's device choice (`open.devices`, `op: "setup"`, `ev: "devices"`). Absent on Android and
 *  older desktops: they get neither, and calls use the default devices. */
export const hasCallDevices = (): boolean => readCaps()?.devices === true;

// The device choice (TASK-106): this device only. Not durable and not hashSafe: the ids mean nothing on another device,
// and the labels stay off the delegate.
const DEVICES_KEY = "radica_call_devices";
const deviceListeners = new Set<(d: CallDevices) => void>();

/** This device's call device choice (`{}`: every kind the default; corrupt storage reads as that). */
export function getCallDevices(): CallDevices {
  const raw = safeStorage.getItem(DEVICES_KEY);
  if (!raw) return {};
  try {
    return parseCallDevices(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** Saves the choice (parsed first; an empty one removes the key) and tells `onCallDevicesChange` listeners. */
export function setCallDevices(d: unknown): CallDevices {
  const clean = parseCallDevices(d);
  if (isDefaultDevices(clean)) safeStorage.removeItem(DEVICES_KEY);
  else safeStorage.setItem(DEVICES_KEY, JSON.stringify(clean));
  for (const fn of [...deviceListeners]) {
    try {
      fn(clean);
    } catch (e) {
      console.warn("[Calls] devices listener:", e);
    }
  }
  return clean;
}

/** Called with the new choice after each `setCallDevices` (Settings' summary). Returns the unsubscribe. */
export function onCallDevicesChange(fn: (d: CallDevices) => void): () => void {
  deviceListeners.add(fn);
  return () => void deviceListeners.delete(fn);
}

/** The call backends this native app offers; empty in a browser and in an app too old for calls. */
export function callCaps(): HostBackend[] {
  const caps = readCaps();
  return caps ? HOST_BACKENDS.filter((b) => caps.backends.includes(b)) : [];
}

/** The backends whose video runs in the call window and depends on its per-call video verdict (TASK-096: `libp2p` on
 *  Linux and macOS); empty from an older host (no `videoInWindow`), whose libp2p stays voice only there. */
export function callVideoInWindow(): HostBackend[] {
  const list = readCaps()?.videoInWindow;
  return Array.isArray(list) ? HOST_BACKENDS.filter((b) => list.includes(b)) : [];
}

/** The backends whose media is voice only on this device (`rust` everywhere; `libp2p` on Linux and macOS with a pre-096
 *  host). The host keeps `libp2p` in `audioOnly` for older pages; a new page takes out what `videoInWindow` names,
 *  whose voice-only-ness the verdict tells per call (`media: "audio"` on the window's offer/answer). */
export function callAudioOnly(): HostBackend[] {
  const caps = readCaps();
  const list = caps?.audioOnly;
  const window = callVideoInWindow();
  return (Array.isArray(list) ? HOST_BACKENDS.filter((b) => list.includes(b)) : (["rust"] as HostBackend[])).filter((b) => !window.includes(b));
}

/** Whether this app can run or reach an rtc-node itself (desktop): the node settings and the Debug view's node data. */
export function canUseRtcNode(): boolean {
  return readCaps()?.rtcNode === true && callCaps().includes("libp2p") && typeof getNativeBridge()?.rtc === "function";
}

/** The `config` message (contract 2 of TASK-092, wire unchanged by TASK-095): `backend: "libp2p"` exactly while the
 *  libp2p switch is on, so old and new hosts keep the built-in node up just then. Pure. */
export function hostConfig(s: CallSettings, node: RtcNodeMode, localUrl: string): RtcHostMessage {
  return { v: 1, op: "config", calls: s.webrtc || s.libp2p, backend: s.libp2p ? "libp2p" : s.engine, node, localUrl };
}

/** Tells the host the node settings. Call at page init and after each change; the setters here do. No-op without the
 *  bridge's `rtc`. */
export function syncHostConfig(): void {
  if (typeof getNativeBridge()?.rtc !== "function") return;
  rtcHost(hostConfig(getCallSettings(), getRtcNodeMode(), getLocalNodeUrl()));
}
/** Whether to show call buttons at all. Calls may still be off (`getCallsEnabled`): then ask before `start`. */
export const canCall = (): boolean => callCaps().length > 0;

/** Send `msg` to the native host (`window.radicaCall` of the call window for `answer` and `verdict`). */
export const callHost = (msg: HostMessage): void => getNativeBridge()?.call?.(JSON.stringify(msg));

/** The call event in a `message` event, or null. Only the page itself or its shell (the host posts there) may send one. */
export function readCallEvent(ev: { data: unknown; source: unknown }, win: { parent: unknown }): CallWindowEvent | null {
  if (ev.source !== win && ev.source !== win.parent) return null;
  const d = ev.data as { type?: unknown; msg?: any } | null;
  const m = d?.type === "radica_call" ? d.msg : null;
  return m && m.v === 1 && typeof m.ev === "string" && typeof m.call === "string" ? m : null;
}

/** The transports an invite offers (or an accept carries): WebRTC with an `sdp`, libp2p with `p2p`. */
export function offeredTransports(s: CallDescription): CallTransport[] {
  return TRANSPORTS.filter((t) => (t === "webrtc" ? !!s.sdp : !!s.p2p));
}

/** The transport to answer on: libp2p when offered and usable here (maintainer, 2026-12-13: even when it costs a video
 *  call its video), else WebRTC; null when none is both. */
export function chooseTransport(offers: readonly CallTransport[], usable: readonly CallTransport[]): CallTransport | null {
  return (["libp2p", "webrtc"] as const).find((t) => offers.includes(t) && usable.includes(t)) ?? null;
}

/** The description of `t` alone. */
export const descriptionOf = (d: CallDescription, t: CallTransport): CallDescription =>
  t === "webrtc" ? (d.sdp ? { sdp: d.sdp } : {}) : d.p2p ? { p2p: d.p2p } : {};

export type CallLeg = { transport: CallTransport; backend: HostBackend };

/** What an outgoing call opens: its legs (one per enabled transport this device runs; WebRTC first; just one without a
 *  `dual` host), the invite's `media` (audio when every leg is voice only here) and its `audioOnly` (the voice-only legs of
 *  a video call; omitted when none). Null when no leg can run. Pure. */
export function outgoingLegs(
  s: CallSettings,
  caps: readonly HostBackend[],
  audioOnly: readonly HostBackend[],
  dual: boolean,
  media: CallMediaKind,
): { legs: CallLeg[]; media: CallMediaKind; audioOnly?: CallTransport[] } | null {
  const legs: CallLeg[] = [];
  const wb = s.webrtc ? webrtcBackend(s.engine, caps) : null;
  if (wb) legs.push({ transport: "webrtc", backend: wb });
  if (s.libp2p && caps.includes("libp2p")) legs.push({ transport: "libp2p", backend: "libp2p" });
  if (!dual) legs.splice(1);
  if (!legs.length) return null;
  const voice = legs.filter((l) => audioOnly.includes(l.backend)).map((l) => l.transport);
  const m: CallMediaKind = media === "video" && voice.length < legs.length ? "video" : "audio";
  return { legs, media: m, ...(m === "video" && voice.length ? { audioOnly: voice } : {}) };
}

/** The backend a callee here runs `t` on with engine `engine`, switches aside; null when it cannot. */
function backendFor(t: CallTransport, engine: CallEngine, caps: readonly HostBackend[]): HostBackend | null {
  return t === "webrtc" ? webrtcBackend(engine, caps) : caps.includes("libp2p") ? "libp2p" : null;
}

export type IncomingChoice =
  | { kind: "answer"; transport: CallTransport; backend: HostBackend }
  | { kind: "enable"; transport: CallTransport; backend: HostBackend }
  | { kind: "unsupported" };

/** How a callee takes an invite offering `offers` (calls on, ringing allowed: checked before). `answer`: on a transport
 *  that is on and runs here, libp2p preferred. `enable`: none is on, but one runs here and the host can ask (`dual`):
 *  the prompt offers to turn it on. `unsupported`: nothing offered runs here (or no `dual` host to ask). Pure. */
export function chooseIncoming(offers: readonly CallTransport[], s: CallSettings, caps: readonly HostBackend[], dual: boolean): IncomingChoice {
  const runs = offers.filter((t) => backendFor(t, s.engine, caps));
  const on = chooseTransport(runs, runs.filter((t) => s[t]));
  if (on) return { kind: "answer", transport: on, backend: backendFor(on, s.engine, caps)! };
  const off = dual ? chooseTransport(runs, runs.filter((t) => !s[t])) : null;
  if (off) return { kind: "enable", transport: off, backend: backendFor(off, s.engine, caps)! };
  return { kind: "unsupported" };
}

/** The ring rule (TASK-084, TASK-113): one message in `messages` (a DM room copy) has `sender === who`. An empty `who`
 *  is false. The callee asks it about itself (`canRingMe`: have I written?), the caller about the peer (`hasHeardFrom`:
 *  has the peer written to me?). Pure. */
export function hasMessageFrom(messages: readonly { sender?: string }[], who: string): boolean {
  return !!who && messages.some((m) => m?.sender === who);
}

/** TASK-113: why a call to `name` cannot ring (they never wrote in the DM, so their side drops the invite). The caller's
 *  warning before calling and its ring-timeout notice say the same. */
export function unheardCallText(name: string): string {
  return `${name} hasn't written to you yet, so the call can't ring. Ask them to reply first.`;
}

export interface CallControllerDeps {
  me: string;
  send(peer: string, signal: CallSignal): void | Promise<unknown>;
  host(msg: HostMessage): void;
  canRing(peer: string): boolean;
  /** TASK-113: the peer has written to me in our DM (my copy). Absent: assumed yes (no unheard notice). */
  heardFrom?(peer: string): boolean;
  peerName(peer: string): string;
  /** A notice for the user; `long`: one worth reading (the unheard ring timeout), shown longer. */
  notify(text: string, long?: boolean): void;
  now?: () => number;
  /** Debug mode is on (`debugInfo.ts` `getDebugMode`): the window then gets `op: "debug"` with the call's PeerIds. */
  debug?(): boolean;
  /** TASK-106: the device choice for `open.devices`, or undefined to send none (a host without `devices`). */
  devices?(): CallDevices | undefined;
}

export interface CallController {
  /** Call `peer`; false when it did not start (a call is on, calls are off, or this app cannot). */
  start(peer: string, media: CallMediaKind): boolean;
  onSignal(signal: CallSignal, author: string, ts: number): void;
  onWindowEvent(msg: CallWindowEvent): void;
  /** Hang up (or decline) the current call, if any. */
  end(reason?: CallReason): void;
  /** A call is on and not connected yet: ringing either way, or connecting. */
  waiting(): boolean;
  /** The current call's transport and libp2p PeerIds (the Debug view's "Current call"), null without a call. */
  debug(): CallDebugState | null;
  /** Debug mode changed: the window's debug line shows (`info`) or hides (`info: null`). */
  debugModeChanged(): void;
}

type Current = {
  call: string;
  peer: string;
  /** The window's media; audio once the call is known to be voice only. */
  media: CallMediaKind;
  /** The media asked for: a dual caller's invite takes it from the legs left. */
  asked: CallMediaKind;
  /** The invite's primary transport, then the chosen one. */
  transport: CallTransport;
  role: "caller" | "callee";
  state: "ringing" | "connecting" | "connected";
  invited: boolean;
  /** The legs alive, with their backend here: a dual caller has two until the choice, any other call one. */
  legs: Partial<Record<CallTransport, HostBackend>>;
  /** A dual caller's own offers so far. */
  descs: Partial<Record<CallTransport, CallDescription>>;
  /** A caller's legs whose offer came tagged `media: "audio"` (the window-video verdict was no): voice only here. */
  voice: CallTransport[];
  /** What the invite offers (caller), the transport answered on (callee). */
  offers: CallTransport[];
  /** Offered legs that failed after the invite: an accept on one fails the call. */
  lost: CallTransport[];
  /** Two legs: the TASK-095 messages (`also`, `drop`, `answer.transport`). */
  dual: boolean;
  chosen?: CallTransport;
  /** Callee: the transport its prompt offers to turn on. */
  enable?: CallTransport;
  /** The callee pressed "Enable … and answer" (callee), or said so (`setup`, caller). */
  setup: boolean;
  /** TASK-113, caller: the peer had never written to me when the call started (set once: a reply arriving mid-ring
   *  does not change it, the invite was already dropped on their side). */
  unheard?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** A dual caller's wait for its other leg's offer. */
  wait?: ReturnType<typeof setTimeout>;
  /** What Debug mode shows, and the last of it sent to the window (JSON). */
  dbg: CallDebug;
  dbgSent?: string;
};

const noDebug = (): CallDebug => ({ transport: null, me: null, peer: null, confirmed: false, path: null });

export function createCallController(deps: CallControllerDeps): CallController {
  const now = deps.now ?? (() => Date.now());
  const handled = new Set<string>(); // incoming call ids already rung, answered or cancelled
  let cur: Current | null = null;

  const text = (reason: CallReason, peer: string, role: Current["role"]): string => {
    const name = deps.peerName(peer);
    return {
      busy: `${name} is on another call`,
      declined: `${name} declined the call`,
      unsupported: `${name} cannot take this call with their call settings`,
      timeout: role === "caller" ? `No answer from ${name}` : `Missed call from ${name}`,
      ended: "Call ended",
      failed: "The call failed",
    }[reason];
  };

  const voiceHere = (b: HostBackend | undefined): boolean => !!b && callAudioOnly().includes(b);
  /** Leg `t` of this call has no video here: its backend never does, or its window-video verdict said no. */
  const voiceLeg = (c: Current, t: CallTransport): boolean => voiceHere(c.legs[t]) || c.voice.includes(t);

  /** Settles when the signal is written, or after a failure has been told and its call closed. */
  const send = (peer: string, signal: CallSignal): Promise<unknown> => {
    const failed = () => {
      deps.notify("Could not send the call signal");
      if (cur?.call === signal.call) close();
    };
    try {
      return Promise.resolve(deps.send(peer, signal)).catch(failed);
    } catch {
      failed();
      return Promise.resolve();
    }
  };

  const signal = (c: Current, kind: CallSignal["kind"], extra: Partial<Pick<CallSignal, "sdp" | "p2p" | "reason" | "media" | "audioOnly">> = {}) =>
    send(c.peer, { v: 1, call: c.call, kind, from: deps.me, to: c.peer, media: c.media, transport: c.transport, ...extra });

  function close() {
    if (!cur) return;
    const { call, timer, wait } = cur;
    clearTimeout(timer);
    clearTimeout(wait);
    cur = null;
    deps.host({ v: 1, op: "end", call });
  }

  function arm(c: Current, ms: number, fn: () => void) {
    clearTimeout(c.timer);
    c.timer = setTimeout(fn, ms);
  }

  function end(reason: CallReason = "ended") {
    const c = cur;
    if (!c) return;
    // an outgoing call whose invite never left needs no signal
    if (c.role === "callee" && c.state === "ringing") signal(c, "decline", { reason: reason === "ended" ? "declined" : reason });
    else if (c.role === "callee" || c.invited) signal(c, "hangup", { reason });
    close();
  }

  function expire(c: Current, reason: "timeout" | "failed") {
    // TASK-113: a caller's unanswered call to someone who never wrote says why (a callee that sent `setup` did ring)
    if (reason === "timeout" && c.role === "caller" && c.unheard && !c.setup) deps.notify(unheardCallText(deps.peerName(c.peer)), true);
    else deps.notify(text(reason, c.peer, c.role));
    // a ringing callee goes quiet: the caller's own timeout says so to both
    if (c.role === "callee" && c.state === "ringing") close();
    else end(reason);
  }

  /** Told, and over: a ringing callee that pressed "Enable … and answer" declines `failed`. */
  function fail(message?: string) {
    const c = cur;
    if (!c) return;
    deps.notify(message || text("failed", c.peer, c.role));
    end("failed");
  }

  /** `open.devices`, only when the deps give one. */
  const devicesField = (): { devices?: CallDevices } => {
    const d = deps.devices?.();
    return d && typeof d === "object" ? { devices: parseCallDevices(d) } : {};
  };

  function open(c: Current, backend: HostBackend, offer?: CallDescription, extra: { also?: "libp2p"; enable?: CallTransport } = {}) {
    cur = c;
    // a libp2p leg's offer may wait for rtc-node's first download
    if (c.role === "caller" && c.legs.libp2p) arm(c, SETUP_TIMEOUT_MS, () => expire(c, "failed"));
    else arm(c, RING_TIMEOUT_MS, () => expire(c, "timeout"));
    deps.host({
      v: 1,
      op: "open",
      call: c.call,
      role: c.role,
      media: c.media,
      backend,
      peer: { key: c.peer, name: deps.peerName(c.peer) },
      ...(offer?.sdp ? { offer: offer.sdp } : {}),
      ...(offer?.p2p ? { p2p: offer.p2p } : {}),
      ...extra,
      ...devicesField(),
    });
    showDebug(c);
  }

  /** Debug mode only: the window's debug line, when what it shows changed. */
  function showDebug(c: Current) {
    if (cur !== c || !deps.debug?.()) return;
    const json = JSON.stringify(c.dbg);
    if (json === c.dbgSent) return;
    c.dbgSent = json;
    deps.host({ v: 1, op: "debug", call: c.call, info: { ...c.dbg } });
  }

  /** A dual caller's legs with no offer yet. */
  const missing = (c: Current): CallTransport[] => TRANSPORTS.filter((t) => c.legs[t] && !c.descs[t]);

  /** Writes the invite with the offers there are; a dual caller's legs still without one are dropped. */
  function sendInvite(c: Current) {
    clearTimeout(c.wait);
    for (const t of missing(c)) {
      delete c.legs[t];
      deps.host({ v: 1, op: "drop", call: c.call, transport: t });
    }
    c.offers = TRANSPORTS.filter((t) => c.descs[t]);
    if (!c.offers.length) return;
    c.transport = c.offers[0]; // WebRTC when offered: what an older callee most likely answers
    const voice = c.offers.filter((t) => voiceLeg(c, t));
    const media: CallMediaKind = c.asked === "video" && c.media === "video" && voice.length < c.offers.length ? "video" : "audio";
    c.invited = true;
    // ringing counts from the invite written, not from gathering, rtc-node's download, sealing or the peer inbox's GET
    const ring = () => arm(c, c.setup ? SETUP_TIMEOUT_MS : RING_TIMEOUT_MS, () => expire(c, "timeout"));
    ring();
    const descs = Object.assign({}, ...c.offers.map((t) => c.descs[t]));
    void signal(c, "invite", { ...descs, media, ...(media === "video" && voice.length ? { audioOnly: voice } : {}) }).then(() => {
      if (cur === c && c.state === "ringing") ring();
    });
  }

  /** A dual caller's leg failed before the choice: drop it; the call fails only when no leg is left. */
  function legFailed(c: Current, t: CallTransport, message?: string) {
    if (!c.legs[t]) return;
    delete c.legs[t];
    delete c.descs[t];
    deps.host({ v: 1, op: "drop", call: c.call, transport: t });
    if (c.invited) {
      c.offers = c.offers.filter((x) => x !== t);
      c.lost.push(t);
      if (!c.offers.length) fail(message);
    } else if (!Object.keys(c.legs).length) fail(message);
    else if (!missing(c).length) sendInvite(c);
  }

  function incoming(s: CallSignal, ts: number) {
    if (now() - ts > INVITE_MAX_AGE_MS || handled.has(s.call)) return;
    handled.add(s.call);
    const caps = callCaps();
    const settings = getCallSettings();
    // dropped without a word: nothing tells a stranger or a hidden author that anyone is here
    if (!(settings.webrtc || settings.libp2p) || !caps.length || !deps.canRing(s.from)) return;
    const c: Current = {
      call: s.call, peer: s.from, media: s.media, asked: s.media, transport: s.transport, role: "callee", state: "ringing",
      invited: true, legs: {}, descs: {}, voice: [], offers: [], lost: [], dual: false, setup: false, dbg: noDebug(),
    };
    if (cur) return signal(c, "decline", { reason: "busy" });
    const choice = chooseIncoming(offeredTransports(s), settings, caps, hasDualHost());
    if (choice.kind === "unsupported") return signal(c, "decline", { reason: "unsupported" });
    const t = choice.transport;
    c.transport = c.chosen = t;
    c.offers = [t];
    c.legs = { [t]: choice.backend };
    // it has no video here, or the caller's side of this transport has none
    if (voiceHere(choice.backend) || s.audioOnly?.includes(t)) c.media = "audio";
    if (choice.kind === "enable") c.enable = t;
    c.dbg.transport = t;
    if (t === "libp2p") c.dbg.peer = s.p2p?.peerId ?? null;
    open(c, choice.backend, descriptionOf(s, t), choice.kind === "enable" ? { enable: t } : {});
  }

  /** The callee turns `t` on to answer (its "Enable … and answer"): it sticks; libp2p tells the caller to wait longer. */
  function enabled(c: Current, t: CallTransport) {
    c.setup = true;
    setCallTransportEnabled(t, true);
    const late = () => fail(t === "libp2p" ? "libp2p did not start in time" : undefined);
    if (t !== "libp2p") return arm(c, RING_TIMEOUT_MS, late);
    arm(c, SETUP_TIMEOUT_MS, late);
    void signal(c, "setup");
  }

  return {
    start(peer, media) {
      if (cur) {
        deps.notify("You are already in a call");
        return false;
      }
      if (!getCallsEnabled()) return false;
      const plan = outgoingLegs(getCallSettings(), callCaps(), callAudioOnly(), hasDualHost(), media);
      if (!plan) {
        deps.notify("This app cannot make calls with the selected backend");
        return false;
      }
      const call = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join("");
      const [first] = plan.legs;
      const dual = plan.legs.length > 1;
      const c: Current = {
        call, peer, media: plan.media, asked: media, transport: first.transport, role: "caller", state: "ringing", invited: false,
        legs: Object.fromEntries(plan.legs.map((l) => [l.transport, l.backend])), descs: {}, voice: [], offers: plan.legs.map((l) => l.transport),
        lost: [], dual, setup: false, unheard: deps.heardFrom ? !deps.heardFrom(peer) : false, dbg: noDebug(),
      };
      open(c, first.backend, undefined, dual ? { also: "libp2p" } : {});
      return true;
    },

    onSignal(s, author, ts) {
      onSignal(s, author, ts);
      if (cur) showDebug(cur);
    },

    onWindowEvent(m) {
      onWindowEvent(m);
      if (cur) showDebug(cur);
    },

    end,

    waiting: () => !!cur && cur.state !== "connected",

    debug: () => (cur ? { ...cur.dbg, call: cur.call, peerKey: cur.peer, role: cur.role, state: cur.state } : null),

    debugModeChanged() {
      const c = cur;
      if (!c) return;
      if (deps.debug?.()) {
        c.dbgSent = undefined;
        return showDebug(c);
      }
      if (c.dbgSent === undefined) return;
      c.dbgSent = undefined;
      deps.host({ v: 1, op: "debug", call: c.call, info: null });
    },
  };

  function onSignal(s: CallSignal, author: string, ts: number) {
    if (s.from !== author) return;
    if (author === deps.me) {
      // another device of mine answered (or is turning libp2p on to answer): stop ringing here
      if (s.kind !== "accept" && s.kind !== "decline" && s.kind !== "setup") return;
      handled.add(s.call);
      if (cur?.call === s.call && cur.role === "callee" && cur.state === "ringing" && !cur.setup) close();
      return;
    }
    if (s.to !== deps.me) return;
    if (s.kind === "invite") return incoming(s, ts);
    if (s.kind === "hangup") handled.add(s.call);
    const c = cur;
    if (!c || c.call !== s.call || c.peer !== author) return;
    if (s.kind === "setup") {
      if (c.role !== "caller" || c.state !== "ringing" || !c.invited || c.setup || !c.offers.includes("libp2p")) return;
      // the callee is turning libp2p on (its first start downloads rtc-node): ring longer, and say so
      c.setup = true;
      arm(c, SETUP_TIMEOUT_MS, () => expire(c, "timeout"));
      if (hasDualHost()) deps.host({ v: 1, op: "peer_setup", call: c.call });
      return;
    }
    if (s.kind === "accept") {
      if (c.role !== "caller" || c.state !== "ringing" || !c.invited) return;
      if (!c.offers.includes(s.transport)) return void (c.lost.includes(s.transport) && fail());
      c.state = "connecting";
      c.transport = c.chosen = s.transport;
      c.offers = [s.transport];
      arm(c, CONNECT_TIMEOUT_MS, () => expire(c, "failed"));
      // the callee can only take our video call as voice, or the chosen leg is voice only here: the window drops the camera
      const downgrade = c.media === "video" && (s.media === "audio" || voiceLeg(c, s.transport));
      if (downgrade) c.media = "audio";
      // the other leg stops at the host on this answer
      c.legs = { [s.transport]: c.legs[s.transport] };
      c.dbg.transport = s.transport;
      c.dbg.peer = s.transport === "libp2p" ? (s.p2p?.peerId ?? null) : null;
      if (s.transport !== "libp2p") c.dbg.me = null;
      deps.host({
        v: 1,
        op: "answer",
        call: c.call,
        ...(downgrade ? { media: "audio" as const } : {}),
        ...(c.dual ? { transport: s.transport } : {}),
        ...descriptionOf(s, s.transport),
      });
      return;
    }
    if (s.kind === "decline" && (c.role !== "caller" || c.state !== "ringing")) return;
    deps.notify(text(s.reason ?? (s.kind === "decline" ? "declined" : "ended"), c.peer, c.role));
    close();
  }

  function onWindowEvent(m: CallWindowEvent) {
    const c = cur;
    if (!c || m.call !== c.call) return;
    // a dual call's event of a leg that is not (or not yet) the chosen one
    const leg = c.dual && "transport" in m && m.transport && m.transport !== c.chosen ? m.transport : null;
    switch (m.ev) {
      case "offer": {
        if (c.role !== "caller" || c.invited) return;
        const t: CallTransport = m.transport ?? (m.p2p && !m.sdp ? "libp2p" : c.transport);
        const d = descriptionOf(m, t);
        if (!c.legs[t] || c.descs[t] || !(d.sdp || d.p2p)) return;
        c.descs[t] = d;
        if (m.media === "audio" && !c.voice.includes(t)) c.voice.push(t);
        if (d.p2p) c.dbg.me = d.p2p.peerId;
        if (!missing(c).length) return sendInvite(c);
        // the other leg (rtc-node still downloading?) gets a little longer, then the call goes without it
        c.wait ??= setTimeout(() => cur === c && !c.invited && sendInvite(c), DUAL_WAIT_MS);
        return;
      }
      case "answer": {
        if (c.role !== "callee" || c.state !== "ringing") return;
        const d = descriptionOf(m, c.transport);
        if (!(d.sdp || d.p2p)) return;
        if (c.enable && !c.setup) enabled(c, c.enable); // its `enable` did not come through: the answer says it all
        if (d.p2p) c.dbg.me = d.p2p.peerId;
        // the window-video verdict was no: the accept says voice
        if (m.media === "audio") c.media = "audio";
        c.state = "connecting";
        arm(c, CONNECT_TIMEOUT_MS, () => expire(c, "failed"));
        signal(c, "accept", d);
        return;
      }
      case "enable":
        if (c.role !== "callee" || c.state !== "ringing" || !c.enable || c.setup) return;
        return enabled(c, c.enable);
      case "connected":
        clearTimeout(c.timer);
        c.state = "connected";
        // libp2p connects only through channels of the PeerId the sealed signal named: that confirms it
        if (c.transport === "libp2p") c.dbg.confirmed = true;
        return;
      case "path":
        if (m.path === "direct" || m.path === "relayed") c.dbg.path = m.path;
        return;
      case "decline":
      case "hangup": {
        // before the choice a leg's own failure drops just that leg; after it, the dropped leg's last word is ignored
        if (leg && !c.chosen && m.reason === "failed") return legFailed(c, leg);
        if (leg && c.chosen) return;
        const reason = m.reason && REASONS.includes(m.reason) ? m.reason : m.ev === "decline" ? "declined" : "ended";
        if (reason === "failed") deps.notify(text(reason, c.peer, c.role));
        return end(reason);
      }
      case "closed":
        return end("ended");
      case "error":
        if (leg) return void (!c.chosen && legFailed(c, leg, m.message));
        if (m.code === "busy") {
          deps.notify("A call window is already open");
          return end("busy");
        }
        // "Enable libp2p and answer", and the node would not start
        if (c.setup && c.enable === "libp2p") return fail(`libp2p is not available: ${m.message || "rtc-node did not start"}`);
        return fail(m.message);
    }
  }
}
