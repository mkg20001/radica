// Debug mode and the Debug view's data (TASK-092): what this device runs (app, platform, call settings) and, in the
// desktop app, what its rtc-node is doing (from the host's `status`, rtcHost.ts). DOM-free: `debugPage.ts` renders it,
// `ui/tests` drives it with plain objects. Tokens never get here (the host keeps them), and the report text drops
// anything that looks like one all the same.
import { callCaps, getCallSettings, getRtcNodeMode, type CallDebugState, type CallEngine, type HostBackend, type RtcNodeMode } from "./calls.ts";
import { getNativeAppMode, getNativeAppVersion, hasNativeBridge } from "./platformBridge.ts";
import type { RtcStatus } from "./rtcHost.ts";
import { safeStorage } from "./storage.ts";

declare const __RADICA_VERSION__: string;

const DEBUG_KEY = "radica_debug_mode";
/** How often the open Debug view asks the host for a fresh status and graph. */
export const DEBUG_REFRESH_MS = 4000;
/** Recent node events in the copied report (the view shows all the host sends). */
const REPORT_EVENTS = 20;

const debugListeners = new Set<(on: boolean) => void>();

/** Debug mode, per device, off by default: shows the Debug entry in the rail (and, TASK-095, the call window's PeerIds). */
export const getDebugMode = (): boolean => safeStorage.getItem(DEBUG_KEY) === "1";
export function setDebugMode(on: boolean): void {
  const was = getDebugMode();
  safeStorage.setItem(DEBUG_KEY, on ? "1" : "0");
  if (was !== on) for (const cb of debugListeners) cb(on);
}
/** Hear Debug mode turned on or off (from `setDebugMode`); returns how to stop. */
export function onDebugModeChange(cb: (on: boolean) => void): () => void {
  debugListeners.add(cb);
  return () => void debugListeners.delete(cb);
}

/** The Debug view's "Current call": the controller's `debug()` and the peer's name as shown (masked if asked). */
export type DebugCall = CallDebugState & { peerName: string };

export type DebugInfo = {
  app: string;
  /** The native app's version, else this page's build. */
  version: string | null;
  platform: string;
  appMode: string;
  /** Either switch on. */
  callsEnabled: boolean;
  /** The WebRTC calls switch and its engine (TASK-095). */
  webrtc: boolean;
  engine: CallEngine;
  /** The libp2p calls switch. */
  libp2p: boolean;
  caps: HostBackend[];
  nodeMode: RtcNodeMode;
  rtc: RtcStatus | null;
  /** The call on now (TASK-095), null without one. */
  call: DebugCall | null;
};

function pageVersion(): string | null {
  return typeof __RADICA_VERSION__ === "string" ? __RADICA_VERSION__ : null;
}

function browserPlatform(): string {
  const nav = (globalThis as { navigator?: { userAgentData?: { platform?: unknown }; platform?: unknown } }).navigator;
  const p = nav?.userAgentData?.platform ?? nav?.platform;
  return typeof p === "string" && p ? p : "unknown";
}

/** Everything the Debug view shows; `rtc` is the host's last status (null in a browser, or before it answered), `call` the
 *  current call (`callGlue.ts` `currentCallDebug()`). */
export function collectDebugInfo(rtc: RtcStatus | null, call: DebugCall | null = null): DebugInfo {
  const host = rtc ? ` (${rtc.os} ${rtc.arch})` : "";
  const calls = getCallSettings();
  return {
    app: "Radica",
    version: getNativeAppVersion() ?? rtc?.version ?? pageVersion(),
    platform: browserPlatform() + host,
    appMode: getNativeAppMode() ?? (hasNativeBridge() ? "native" : "browser"),
    callsEnabled: calls.webrtc || calls.libp2p,
    webrtc: calls.webrtc,
    engine: calls.engine,
    libp2p: calls.libp2p,
    caps: callCaps(),
    nodeMode: getRtcNodeMode(),
    rtc,
    call,
  };
}

/** An `<img src>` for rtc-node's graph SVG: an image document runs no script and loads nothing, whatever it holds. */
export function graphImageSrc(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

const TOKENISH = /token/i;

/** A URL without its query and fragment (where a token would ride). */
function bareUrl(url: string): string {
  return url.replace(/[?#].*$/s, "");
}

/** JSON without keys that name a token. */
function json(value: unknown, indent?: number): string {
  try {
    return JSON.stringify(value, (k, v) => (k && TOKENISH.test(k) ? undefined : v), indent) ?? "null";
  } catch {
    return "(unreadable)";
  }
}

const TRANSPORT_TEXT = { webrtc: "WebRTC", libp2p: "libp2p" } as const;

const GRANT_TEXT: Record<RtcStatus["grant"], string> = { builtin: "built-in node", token: "approved (stored grant)", none: "none" };

/** Plain text for "Copy debug info". Never carries a token: none reaches the page, and token-like text is cut anyway. */
export function debugReportText(info: DebugInfo): string {
  const lines: string[] = [
    `${info.app} ${info.version ?? "(version unknown)"}`,
    `Platform: ${info.platform}`,
    `App mode: ${info.appMode}`,
    `Calls: WebRTC ${info.webrtc ? "on" : "off"} (engine ${info.engine}), libp2p ${info.libp2p ? "on" : "off"}, this app offers ${info.caps.length ? info.caps.join(", ") : "none"}`,
    `rtc-node mode: ${info.nodeMode}`,
  ];
  const r = info.rtc;
  if (!r) {
    lines.push("rtc-node: not available in this app");
  } else {
    lines.push(
      `rtc-node: ${r.state}${r.available ? "" : " (no build for this platform)"}, ${r.wanted ? "wanted" : "not wanted"}, ${r.mode}, call audio in the ${r.media === "native" ? "app" : "call window"}`,
      `URL: ${r.url ? bareUrl(r.url) : "-"}`,
    );
    if (r.download) lines.push(`Download: ${r.download.received}${r.download.total !== null ? ` / ${r.download.total}` : ""} bytes`);
    if (r.error) lines.push(`Error: ${r.error}`);
    lines.push(
      `Peer id: ${r.peerId ?? "-"}`,
      `Hint: ${r.hint || "-"}`,
      `Grant: ${GRANT_TEXT[r.grant]}`,
      `Sessions: ${r.sessions ?? "-"}, channels: ${r.channels ?? "-"}`,
      "Multiaddrs:",
      ...(r.addrs?.length ? r.addrs.map((a) => `  ${a}`) : ["  -"]),
    );
    if (r.nodeStatus) lines.push("Node status:", json(r.nodeStatus, 2));
    if (r.events.length) {
      lines.push("Recent node events:");
      for (const { at, event } of r.events.slice(0, REPORT_EVENTS)) lines.push(`  ${new Date(at).toISOString()} ${json(event)}`);
    }
  }
  const c = info.call;
  if (c) {
    lines.push(
      "Current call:",
      `  Peer: ${c.peerName} (${c.role === "caller" ? "outgoing" : "incoming"}, ${c.state})`,
      `  Transport: ${c.transport ? TRANSPORT_TEXT[c.transport] : "not chosen yet"}`,
      `  My PeerId: ${c.me ?? "-"}`,
      `  Peer's PeerId: ${c.peer ?? "-"}${c.peer && c.confirmed ? " (confirmed)" : ""}`,
    );
    if (c.path) lines.push(`  Path: ${c.path}`);
  }
  // belt and braces: whatever the host passed through, nothing shaped like `token=…` or `"…token…": …` leaves
  return lines
    .join("\n")
    .replace(/[\w-]*token[\w-]*\s*=\s*[^\s&"',;]*/gi, "[redacted]")
    .replace(/"[^"\n]*token[^"\n]*"\s*:\s*("[^"\n]*"|[^\s,}\]]+)/gi, '"[redacted]": "[redacted]"');
}
