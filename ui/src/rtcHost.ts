// The page's line to the native host about rtc-node (TASK-092, contracts 2 and 3): `config` (whether to run the built-in
// node, or which local node to use), and `status` / `graph` for the Debug view. The page never talks to rtc-node itself:
// served by the Freenet node it is a sandboxed frame with an opaque origin, which rtc-node v3 refuses. Transport only:
// imports nothing from calls.ts (which imports this). No DOM beyond `message` events; `ui/tests` drives it with fakes.
import { getNativeBridge } from "./platformBridge.ts";

type Backend = "auto" | "webview" | "rust" | "libp2p"; // the wire value: calls.ts `hostConfig` (libp2p switch, else the WebRTC engine)

/** Page -> host, through `__radicaNative.rtc`. */
export type RtcHostMessage = { v: 1 } & (
  | { op: "config"; calls: boolean; backend: Backend; node: "builtin" | "local"; localUrl: string }
  /** The host answers one fresh `status` event. */
  | { op: "status" }
  /** The host answers one `graph` event. */
  | { op: "graph" }
  /** Local node: open the host's session now, asking the user (approval page) if needed. */
  | { op: "connect" }
  /** Tune in to a decoded Spore `lp2p:` invite (TASK-113); replaces the current station. `hint`/`stream`: "" = none. */
  | { op: "radio"; peer: string; hint: string; stream: string }
  /** Every 5 s while playing: the host stops 15 s after the last `radio`/`radio_alive`. */
  | { op: "radio_alive" }
  | { op: "radio_stop" }
);

export type RtcNodeState = "off" | "downloading" | "starting" | "running" | "approval" | "error";

export type RtcStatus = {
  v: 1;
  ev: "status";
  /** The app's version, and `std::env::consts` OS and ARCH. */
  version: string;
  os: string;
  arch: string;
  /** An rtc-node build exists for this OS and architecture. */
  available: boolean;
  /** The last `config` asks for a node (built-in or local). */
  wanted: boolean;
  mode: "builtin" | "local";
  /** Where libp2p call audio runs here: the call window (Windows) or the host (Linux, macOS). */
  media: "window" | "native";
  state: RtcNodeState;
  /** `ws://…/v3`, never with a token. */
  url: string | null;
  download: { received: number; total: number | null } | null;
  error: string | null;
  peerId: string | null;
  hint: string | null;
  /** Built-in node: `GET /admin` `addrs`; local: null. */
  addrs: string[] | null;
  sessions: number | null;
  channels: number | null;
  /** The node's `status` reply, passed through. */
  nodeStatus: Record<string, unknown> | null;
  /** The last 50 `node` events, newest first, `at` in ms since the epoch. */
  events: { at: number; event: Record<string, unknown> }[];
  /** Local: whether the host holds a grant; built-in: "builtin". */
  grant: "token" | "builtin" | "none";
};

export type RtcGraph = { v: 1; ev: "graph"; svg: string | null; error?: string };

/** One per `radio` request (`playing` or `error`), then `ended` when the DJ is gone for good. */
export type RtcRadio = { v: 1; ev: "radio"; state: "playing" | "ended" | "error"; route: "relay" | "direct" | null; error: string | null };
/** The raw Opus packets since the last batch, in order. */
export type RtcRadioAudio = { v: 1; ev: "radio_audio"; packets: Uint8Array[] };
export type RtcEvent = RtcStatus | RtcGraph | RtcRadio | RtcRadioAudio;

export const RTC_REQUEST_TIMEOUT_MS = 5000;
export const MAX_GRAPH_SVG = 2 * 1024 * 1024;
const MAX_EVENTS = 50;
const MAX_ADDRS = 256;
const STATES: readonly RtcNodeState[] = ["off", "downloading", "starting", "running", "approval", "error"];

/** Sends `msg` to the host; false when this app has no `rtc` bridge method (browser, Android, older apps). */
export function rtcHost(msg: RtcHostMessage): boolean {
  const rtc = getNativeBridge()?.rtc;
  if (typeof rtc !== "function") return false;
  try {
    rtc(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown, max = 4096): string | null => (typeof x === "string" && x.length <= max ? x : null);
const count = (x: unknown): number | null => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null);

function readStatus(m: Record<string, unknown>): RtcStatus | null {
  const version = str(m.version, 64);
  const os = str(m.os, 64);
  const arch = str(m.arch, 64);
  if (version === null || os === null || arch === null) return null;
  if (m.mode !== "builtin" && m.mode !== "local") return null;
  if (m.media !== "window" && m.media !== "native") return null;
  if (!STATES.includes(m.state as RtcNodeState)) return null;
  const d = m.download;
  const download =
    isObj(d) && count(d.received) !== null && (d.total === null || count(d.total) !== null)
      ? { received: d.received as number, total: d.total as number | null }
      : null;
  const addrs = Array.isArray(m.addrs) ? m.addrs.filter((a): a is string => str(a, 1024) !== null).slice(0, MAX_ADDRS) : null;
  const events = Array.isArray(m.events)
    ? m.events
        .filter((e): e is { at: number; event: Record<string, unknown> } => isObj(e) && typeof e.at === "number" && Number.isFinite(e.at) && isObj(e.event))
        .slice(0, MAX_EVENTS)
        .map(({ at, event }) => ({ at, event }))
    : [];
  return {
    v: 1,
    ev: "status",
    version,
    os,
    arch,
    available: m.available === true,
    wanted: m.wanted === true,
    mode: m.mode,
    media: m.media,
    state: m.state as RtcNodeState,
    url: str(m.url, 2048),
    download,
    error: str(m.error),
    peerId: str(m.peerId, 128),
    hint: str(m.hint, 8 * 1024),
    addrs,
    sessions: count(m.sessions),
    channels: count(m.channels),
    nodeStatus: isObj(m.nodeStatus) ? m.nodeStatus : null,
    events,
    grant: m.grant === "token" || m.grant === "builtin" ? m.grant : "none",
  };
}

function readGraph(m: Record<string, unknown>): RtcGraph | null {
  const error = str(m.error);
  if (typeof m.svg === "string" && m.svg.length <= MAX_GRAPH_SVG) return { v: 1, ev: "graph", svg: m.svg, ...(error !== null ? { error } : {}) };
  if (m.svg !== null && typeof m.svg !== "string") return null;
  return { v: 1, ev: "graph", svg: null, error: error ?? (m.svg ? "The graph is too large" : "No graph") };
}

function readRadio(m: Record<string, unknown>): RtcRadio | null {
  if (m.state !== "playing" && m.state !== "ended" && m.state !== "error") return null;
  const route = m.route === "relay" || m.route === "direct" ? m.route : null;
  return { v: 1, ev: "radio", state: m.state, route, error: str(m.error, 256) };
}

const B64_PACKET = /^[A-Za-z0-9+/]{1,2000}={0,2}$/;
function readRadioAudio(m: Record<string, unknown>): RtcRadioAudio | null {
  const p = m.p;
  if (!Array.isArray(p) || p.length < 1 || p.length > 10 || !p.every((x) => typeof x === "string" && B64_PACKET.test(x))) return null;
  try {
    return { v: 1, ev: "radio_audio", packets: p.map((b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0))) };
  } catch {
    return null; // a length that is not a multiple of 4
  }
}

/** The host's rtc event in a `message` event, checked and copied, or null. Only the page itself or its shell (the host
 *  posts there) may send one, as for `readCallEvent`. */
export function readRtcEvent(ev: { data: unknown; source: unknown }, win: { parent: unknown }): RtcEvent | null {
  if (ev.source !== win && ev.source !== win.parent) return null;
  const d = ev.data as { type?: unknown; msg?: unknown } | null;
  if (!isObj(d) || d.type !== "radica_rtc" || !isObj(d.msg) || d.msg.v !== 1) return null;
  if (d.msg.ev === "status") return readStatus(d.msg);
  if (d.msg.ev === "graph") return readGraph(d.msg);
  if (d.msg.ev === "radio") return readRadio(d.msg);
  if (d.msg.ev === "radio_audio") return readRadioAudio(d.msg);
  return null;
}

type MessageTarget = {
  addEventListener(type: "message", fn: (e: MessageEvent) => void): void;
  removeEventListener(type: "message", fn: (e: MessageEvent) => void): void;
  parent?: unknown;
};

const pageWindow = (): MessageTarget | null => {
  const win = (globalThis as { window?: MessageTarget }).window;
  return win && typeof win.addEventListener === "function" ? win : null;
};

/** Sends `msg` and waits for the first event that `pick` accepts; null without a bridge, outside a window, or after
 *  `timeoutMs`. */
function request<T extends RtcEvent>(msg: RtcHostMessage, pick: (e: RtcEvent) => e is T, timeoutMs: number): Promise<T | null> {
  const win = pageWindow();
  if (!win || typeof getNativeBridge()?.rtc !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (value: T | null) => {
      clearTimeout(timer);
      win.removeEventListener("message", onMessage);
      resolve(value);
    };
    const onMessage = (e: MessageEvent) => {
      const got = readRtcEvent(e, win as { parent: unknown });
      if (got && pick(got)) done(got);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    win.addEventListener("message", onMessage);
    if (!rtcHost(msg)) done(null);
  });
}

/** A fresh status from the host, or null (no bridge, or no answer within `timeoutMs`). */
export const requestRtcStatus = (timeoutMs = RTC_REQUEST_TIMEOUT_MS): Promise<RtcStatus | null> => request({ v: 1, op: "status" }, (e): e is RtcStatus => e.ev === "status", timeoutMs);

/** The connection graph from the host, or null (no bridge, or no answer within `timeoutMs`). */
export const requestRtcGraph = (timeoutMs = RTC_REQUEST_TIMEOUT_MS): Promise<RtcGraph | null> => request({ v: 1, op: "graph" }, (e): e is RtcGraph => e.ev === "graph", timeoutMs);

/** Asks the host to tune in to `invite` (decoded by `sporeRadio.ts`); the first `playing`/`error` answer, or null.
 *  The host may download and start rtc-node first, hence the long default. */
export const requestRadio = (invite: { peer: string; hint: string; stream: string }, timeoutMs = 30_000): Promise<RtcRadio | null> =>
  request({ v: 1, op: "radio", ...invite }, (e): e is RtcRadio => e.ev === "radio" && e.state !== "ended", timeoutMs);

/** Calls `cb` with each `radio` (`ended`) and `radio_audio` event until the returned function is called. */
export function onRadioEvent(cb: (e: RtcRadio | RtcRadioAudio) => void): () => void {
  const win = pageWindow();
  if (!win) return () => {};
  const onMessage = (e: MessageEvent) => {
    const got = readRtcEvent(e, win as { parent: unknown });
    if (got?.ev === "radio" || got?.ev === "radio_audio") cb(got);
  };
  win.addEventListener("message", onMessage);
  return () => win.removeEventListener("message", onMessage);
}
