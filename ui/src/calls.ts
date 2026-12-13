// Voice and video calls from a DM (TASK-084): the signal carried sealed in `call_signal` inbox entries, the per-device
// settings, and the call's state machine. Media and call UI live in the native call window (`call.html`); this side only
// signals. No DOM and no node: `ui/tests` drives it with plain objects.
import type { LogEntry } from "./logfold.ts";
import { getNativeBridge } from "./platformBridge.ts";
import { rtcHost } from "./rtcHost.ts";
import { safeStorage } from "./storage.ts";

export type CallMediaKind = "audio" | "video";
export type CallTransport = "webrtc" | "libp2p";
export type HostBackend = "webview" | "rust" | "libp2p";
export type CallBackend = "auto" | HostBackend;
export type CallReason = "busy" | "declined" | "unsupported" | "timeout" | "ended" | "failed";
export type P2pInfo = { peerId: string; hint: string };
export type CallDescription = { sdp?: string; p2p?: P2pInfo };

export interface CallSignal extends CallDescription {
  v: 1;
  call: string;
  kind: "invite" | "accept" | "decline" | "hangup";
  from: string;
  to: string;
  media: CallMediaKind;
  transport: CallTransport;
  reason?: CallReason;
}

/** Page -> native host. */
export type HostMessage = { v: 1 } & (
  | ({
      op: "open";
      call: string;
      role: "caller" | "callee";
      media: CallMediaKind;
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
    } & Pick<CallDescription, "p2p">)
  /** `media: "audio"`: the callee took our video call as voice only. */
  | ({ op: "answer"; call: string; media?: "audio" } & CallDescription)
  | { op: "verdict"; call: string; blocked: boolean; label?: string }
  | { op: "end"; call: string }
  | { op: "reset" }
);

/** What the call window's `window.radicaCall` hears: the page's messages, and the host's own. */
export type WindowMessage =
  | HostMessage
  /** rtc-node is downloading (first libp2p call, and after it changes). */
  | { v: 1; op: "progress"; call: string; received: number; total: number | null }
  /** The connection when the host carries the media (`hostMedia`): the window has no other way to know. `approval`:
   *  waiting for the user to approve Radica on the local rtc-node's page in the browser. */
  | { v: 1; op: "state"; call: string; state: "connected" | "disconnected" | "failed" | "approval"; message?: string | null };

/** Call window -> host only (`cw:`), for the current libp2p call on a local rtc-node; never reaches the page.
 *  `node_approve`: open the node's approval page `ui` in the system browser. `node_token`: keep (string) or forget
 *  (null, refused) the window's grant for the local node. */
export type CallWindowHostEvent = { v: 1; call: string } & (
  | { ev: "node_approve"; ui: string }
  | { ev: "node_token"; token: string | null }
);

/** Call window (or the host) -> page. `frame`, `report` and `hide` are not the controller's: `callGlue.ts` handles them. */
export type CallWindowEvent = { v: 1; call: string } & (
  | ({ ev: "offer" | "answer" } & CallDescription)
  | { ev: "decline" | "hangup"; reason?: CallReason }
  | { ev: "connected" | "closed" | "hide" }
  | { ev: "frame"; jpeg: string }
  | { ev: "report"; reason: string }
  | { ev: "error"; code: string; message?: string }
);

export const RING_TIMEOUT_MS = 60_000;
export const CONNECT_TIMEOUT_MS = 60_000;
export const INVITE_MAX_AGE_MS = 120_000;
/** A libp2p caller's wait for its own offer: the first call downloads rtc-node. */
export const SETUP_TIMEOUT_MS = 6 * 60_000;
/** How often to re-read `inbox/<me>` while a call is not connected yet, and while idle with the page visible. */
export const CALL_POLL_MS = 2_000;
export const IDLE_POLL_MS = 10_000;

/** How often to re-read `inbox/<me>` for call signals (a lost notification), or null not to. */
export function inboxPollMs(s: { on: boolean; visible: boolean; waiting: boolean }): number | null {
  if (!s.on) return null;
  return s.waiting ? CALL_POLL_MS : s.visible ? IDLE_POLL_MS : null;
}

const REASONS: readonly CallReason[] = ["busy", "declined", "unsupported", "timeout", "ended", "failed"];
const HOST_BACKENDS: readonly HostBackend[] = ["webview", "rust", "libp2p"];

const isStr = (x: unknown, max: number): x is string => typeof x === "string" && x.length > 0 && x.length <= max;
const isKey = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);

/** A `CallSignal` from decrypted, untrusted JSON, with only known fields; null when it is not one. */
export function parseCallSignal(x: unknown): CallSignal | null {
  const s = x as Record<string, any> | null;
  if (!s || s.v !== 1 || typeof s.call !== "string" || !/^[0-9a-f]{32}$/.test(s.call)) return null;
  if (!["invite", "accept", "decline", "hangup"].includes(s.kind) || !isKey(s.from) || !isKey(s.to)) return null;
  if (!["audio", "video"].includes(s.media) || !["webrtc", "libp2p"].includes(s.transport)) return null;
  const out: CallSignal = { v: 1, call: s.call, kind: s.kind, from: s.from, to: s.to, media: s.media, transport: s.transport };
  if (isStr(s.sdp, 32 * 1024)) out.sdp = s.sdp;
  // a hint is the node's signed list of addresses (up to 32), or empty before it knows any
  if (s.p2p && isStr(s.p2p.peerId, 128) && typeof s.p2p.hint === "string" && s.p2p.hint.length <= 8 * 1024)
    out.p2p = { peerId: s.p2p.peerId, hint: s.p2p.hint };
  if (REASONS.includes(s.reason)) out.reason = s.reason;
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

// Settings, per device.
const ENABLED_KEY = "radica_calls_enabled";
const BACKEND_KEY = "radica_call_backend";
const NODE_MODE_KEY = "radica_rtc_node_mode";
const LOCAL_URL_KEY = "radica_rtc_local_url";

/** Which rtc-node the libp2p backend uses (desktop): the app's own sidecar, or one the user runs. */
export type RtcNodeMode = "builtin" | "local";
export const DEFAULT_LOCAL_NODE_URL = "ws://127.0.0.1:7700/v3";

export const getCallsEnabled = (): boolean => safeStorage.getItem(ENABLED_KEY) === "1";
export function setCallsEnabled(on: boolean): void {
  safeStorage.setItem(ENABLED_KEY, on ? "1" : "0");
  syncHostConfig();
}
export function getCallBackend(): CallBackend {
  const v = safeStorage.getItem(BACKEND_KEY) as HostBackend | null;
  return v && HOST_BACKENDS.includes(v) ? v : "auto";
}
export function setCallBackend(b: CallBackend): void {
  safeStorage.setItem(BACKEND_KEY, b);
  syncHostConfig();
}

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

/** The call backends this native app offers; empty in a browser and in an app too old for calls. */
export function callCaps(): HostBackend[] {
  const caps = readCaps();
  return caps ? HOST_BACKENDS.filter((b) => caps.backends.includes(b)) : [];
}

/** The backends whose media is voice only on this device (`rust` everywhere, `libp2p` on Linux and macOS). */
export function callAudioOnly(): HostBackend[] {
  const list = readCaps()?.audioOnly;
  return Array.isArray(list) ? HOST_BACKENDS.filter((b) => list.includes(b)) : ["rust"];
}

/** Whether this app can run or reach an rtc-node itself (desktop): the node settings and the Debug view's node data. */
export function canUseRtcNode(): boolean {
  return readCaps()?.rtcNode === true && callCaps().includes("libp2p") && typeof getNativeBridge()?.rtc === "function";
}

/** Tells the host the node settings (contract 2): it runs the built-in node only while calls are on with the libp2p
 *  backend. Call at page init and after each change; the setters here do. No-op without the bridge's `rtc`. */
export function syncHostConfig(): void {
  if (typeof getNativeBridge()?.rtc !== "function") return;
  rtcHost({ v: 1, op: "config", calls: getCallsEnabled(), backend: getCallBackend(), node: getRtcNodeMode(), localUrl: getLocalNodeUrl() });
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

/** The transport an outgoing call offers. */
export const offerTransport = (setting: CallBackend): CallTransport => (setting === "libp2p" ? "libp2p" : "webrtc");

/** The backend this device uses for `transport`, or null when it cannot. libp2p needs the setting too: a caller never
 *  makes a callee download the sidecar. */
export function localBackend(setting: CallBackend, transport: CallTransport, caps: readonly HostBackend[]): HostBackend | null {
  if (transport === "libp2p") return setting === "libp2p" && caps.includes("libp2p") ? "libp2p" : null;
  const wanted: HostBackend[] = setting === "webview" || setting === "rust" ? [setting] : ["webview", "rust"];
  return wanted.find((b) => caps.includes(b)) ?? null;
}

export interface CallControllerDeps {
  me: string;
  send(peer: string, signal: CallSignal): void | Promise<unknown>;
  host(msg: HostMessage): void;
  canRing(peer: string): boolean;
  peerName(peer: string): string;
  notify(text: string): void;
  now?: () => number;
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
}

type Current = {
  call: string;
  peer: string;
  media: CallMediaKind;
  transport: CallTransport;
  role: "caller" | "callee";
  state: "ringing" | "connecting" | "connected";
  invited: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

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

  const signal = (c: Current, kind: CallSignal["kind"], extra: CallDescription & { reason?: CallReason } = {}) =>
    send(c.peer, { v: 1, call: c.call, kind, from: deps.me, to: c.peer, media: c.media, transport: c.transport, ...extra });

  function close() {
    if (!cur) return;
    const { call, timer } = cur;
    clearTimeout(timer);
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
    deps.notify(text(reason, c.peer, c.role));
    // a ringing callee goes quiet: the caller's own timeout says so to both
    if (c.role === "callee" && c.state === "ringing") close();
    else end(reason);
  }

  function open(c: Current, backend: HostBackend, offer?: CallDescription) {
    cur = c;
    if (c.role === "caller" && c.transport === "libp2p") arm(c, SETUP_TIMEOUT_MS, () => expire(c, "failed"));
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
    });
  }

  function invite(s: CallSignal, ts: number) {
    if (now() - ts > INVITE_MAX_AGE_MS || handled.has(s.call)) return;
    handled.add(s.call);
    const caps = callCaps();
    // dropped without a word: nothing tells a stranger or a hidden author that anyone is here
    if (!getCallsEnabled() || !caps.length || !deps.canRing(s.from)) return;
    const c: Current = { call: s.call, peer: s.from, media: s.media, transport: s.transport, role: "callee", state: "ringing", invited: true };
    if (cur) return signal(c, "decline", { reason: "busy" });
    const backend = localBackend(getCallBackend(), s.transport, caps);
    if (!backend) return signal(c, "decline", { reason: "unsupported" });
    if (callAudioOnly().includes(backend)) c.media = "audio"; // it has no video here
    open(c, backend, s);
  }

  return {
    start(peer, media) {
      if (cur) {
        deps.notify("You are already in a call");
        return false;
      }
      if (!getCallsEnabled()) return false;
      const setting = getCallBackend();
      const transport = offerTransport(setting);
      const backend = localBackend(setting, transport, callCaps());
      if (!backend) {
        deps.notify("This app cannot make calls with the selected backend");
        return false;
      }
      const call = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join("");
      open({ call, peer, media: callAudioOnly().includes(backend) ? "audio" : media, transport, role: "caller", state: "ringing", invited: false }, backend);
      return true;
    },

    onSignal(s, author, ts) {
      if (s.from !== author) return;
      if (author === deps.me) {
        // another device of mine answered: stop ringing here
        if (s.kind !== "accept" && s.kind !== "decline") return;
        handled.add(s.call);
        if (cur?.call === s.call && cur.role === "callee" && cur.state === "ringing") close();
        return;
      }
      if (s.to !== deps.me) return;
      if (s.kind === "invite") return invite(s, ts);
      if (s.kind === "hangup") handled.add(s.call);
      const c = cur;
      if (!c || c.call !== s.call || c.peer !== author) return;
      if (s.kind === "accept") {
        if (c.role !== "caller" || c.state !== "ringing" || !c.invited || s.transport !== c.transport) return;
        c.state = "connecting";
        arm(c, CONNECT_TIMEOUT_MS, () => expire(c, "failed"));
        // the callee can only take our video call as voice: the window drops the camera
        const downgrade = s.media === "audio" && c.media === "video";
        if (downgrade) c.media = "audio";
        deps.host({ v: 1, op: "answer", call: c.call, ...(downgrade ? { media: "audio" as const } : {}), ...(s.sdp ? { sdp: s.sdp } : {}), ...(s.p2p ? { p2p: s.p2p } : {}) });
        return;
      }
      if (s.kind === "decline" && (c.role !== "caller" || c.state !== "ringing")) return;
      deps.notify(text(s.reason ?? (s.kind === "decline" ? "declined" : "ended"), c.peer, c.role));
      close();
    },

    onWindowEvent(m) {
      const c = cur;
      if (!c || m.call !== c.call) return;
      switch (m.ev) {
        case "offer": {
          if (c.role !== "caller" || c.invited || !(m.sdp || m.p2p)) return;
          c.invited = true;
          // ringing counts from the invite written, not from gathering, rtc-node's download, sealing or the peer inbox's GET
          const ring = () => arm(c, RING_TIMEOUT_MS, () => expire(c, "timeout"));
          ring();
          void signal(c, "invite", { ...(m.sdp ? { sdp: m.sdp } : {}), ...(m.p2p ? { p2p: m.p2p } : {}) }).then(() => {
            if (cur === c && c.state === "ringing") ring();
          });
          return;
        }
        case "answer":
          if (c.role !== "callee" || c.state !== "ringing" || !(m.sdp || m.p2p)) return;
          c.state = "connecting";
          arm(c, CONNECT_TIMEOUT_MS, () => expire(c, "failed"));
          signal(c, "accept", { ...(m.sdp ? { sdp: m.sdp } : {}), ...(m.p2p ? { p2p: m.p2p } : {}) });
          return;
        case "connected":
          clearTimeout(c.timer);
          c.state = "connected";
          return;
        case "decline":
        case "hangup": {
          const reason = m.reason && REASONS.includes(m.reason) ? m.reason : m.ev === "decline" ? "declined" : "ended";
          if (reason === "failed") deps.notify(text(reason, c.peer, c.role));
          return end(reason);
        }
        case "closed":
          return end("ended");
        case "error":
          deps.notify(m.code === "busy" ? "A call window is already open" : m.message || text("failed", c.peer, c.role));
          return end(m.code === "busy" ? "busy" : "failed");
      }
    },

    end,

    waiting: () => !!cur && cur.state !== "connected",
  };
}
