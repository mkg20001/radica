// Calls, the page's side (TASK-084): wires the controller (calls.ts) to the DM signals and the native call window, and
// does what the window cannot: check remote frames with the on-device filter, Report and Hide Author.
import {
  callHost,
  canCall,
  createCallController,
  getCallsEnabled,
  inboxPollMs,
  readCallEvent,
  callCaps,
  defaultCallTransport,
  getCallSettings,
  getCallDevices,
  hasCallDevices,
  setCallDevices,
  setCallTransportEnabled,
  syncHostConfig,
  SETUP_CALL,
  unheardCallText,
  type CallController,
  type CallMediaKind,
  type CallTransport,
} from "./calls.ts";
import { ENABLE_SETTING, enableConfirmText } from "./callPrivacy.ts";
import { getDebugMode, onDebugModeChange, type DebugCall } from "./debugInfo.ts";
import { confirmDialog, showToast } from "./dialogs.ts";
import { freenet } from "./freenet";
import { isFrameBlocked } from "./mediaStream.ts";
import { analyzeImageFile, NSFW_SENSITIVE } from "./moderation.ts";
import type { UserIdentity } from "./types.ts";

export interface CallGlueDeps {
  identity(): UserIdentity | null;
  /** The peer's name as shown, offensive words masked if the reader asked. */
  peerName(pubkey: string): string;
  isHidden(pubkey: string): boolean;
  hideAuthor(pubkey: string): void;
}

let deps: CallGlueDeps;
let controller: { me: string; calls: CallController } | null = null;
/** The call the native window is showing. */
let current: { call: string; peer: string } | null = null;
let scanning = false;

function calls(): CallController | null {
  const identity = deps.identity();
  if (!identity) return null;
  if (controller?.me !== identity.pubkey) {
    controller?.calls.end();
    controller = {
      me: identity.pubkey,
      calls: createCallController({
        me: identity.pubkey,
        send: (peer, signal) => freenet.sendCallSignal(identity, peer, signal),
        host: (msg) => {
          if (msg.op === "open") {
            current = { call: msg.call, peer: msg.peer.key };
            // fetch the peer's inbox now, so the invite or accept written into it later does not wait for that GET
            void freenet.refreshLog(`inbox/${msg.peer.key}`, false, true);
          }
          else if (msg.op === "end" && current?.call === msg.call) current = null;
          callHost(msg);
        },
        canRing: (peer) => freenet.canRingMe(peer),
        heardFrom: (peer) => freenet.hasHeardFrom(peer),
        peerName: (peer) => deps.peerName(peer),
        // TASK-113: the unheard ring timeout's reason stays 10 s
        notify: (text, long) => showToast(text, "info", long ? 10_000 : undefined),
        debug: getDebugMode,
        // TASK-106: only a host that knows the field gets it (Android and older desktops: defaults, as before)
        devices: () => (hasCallDevices() ? getCallDevices() : undefined),
      }),
    };
  }
  return controller.calls;
}

/** The privacy warning for `t` (by default the one a call button turns on: WebRTC if this device has it, else libp2p);
 *  true when that transport is now on. It sticks, like the Settings switch, which follows. */
export async function enableCalls(t: CallTransport = defaultCallTransport(callCaps())): Promise<boolean> {
  const ok = await confirmDialog(enableConfirmText(t), { okLabel: ENABLE_SETTING[t] });
  if (!ok) return false;
  setCallTransportEnabled(t, true);
  const toggle = document.getElementById(`calls-${t}-toggle`) as HTMLInputElement | null;
  if (toggle) toggle.checked = true;
  return true;
}

/** Call `peer`; when they never wrote to me, warns first (TASK-113: their side will not ring; **Call anyway** still
 *  calls, my copy may miss a reply from their other device); with calls off, then asks to turn the default transport on
 *  (after the warning, so a Cancel there never turns a setting on). */
export async function startCall(peer: string, media: CallMediaKind): Promise<void> {
  if (deps.identity() && !freenet.hasHeardFrom(peer)) {
    const ok = await confirmDialog(unheardCallText(deps.peerName(peer)), { okLabel: "Call anyway", cancelLabel: "Cancel" });
    if (!ok) return;
  }
  if (!getCallsEnabled() && !(await enableCalls())) return;
  calls()?.start(peer, media);
}

export { onCallDevicesChange } from "./calls.ts";

const BUSY_SETUP = "Hang up first: during a call, choose devices in the call window's Devices menu.";

/** Settings' **Choose…** (TASK-106): opens the call window in device setup mode with the current choice. False, and
 *  nothing sent, without the host's `devices` capability or while a call is on (a toast says why). */
export function openDeviceSetup(): boolean {
  if (!hasCallDevices()) return false;
  if (current) {
    showToast(BUSY_SETUP, "info");
    return false;
  }
  callHost({ v: 1, op: "setup", devices: getCallDevices() });
  return true;
}

/** The call on now, for the Debug view's "Current call" (transport, libp2p PeerIds); null without one. */
export function currentCallDebug(): DebugCall | null {
  const d = controller?.calls.debug();
  return d ? { ...d, peerName: deps.peerName(d.peerKey) } : null;
}

/** Settings' switches follow a transport turned on from the call window ("Enable … and answer"). */
function syncCallToggles(): void {
  const s = getCallSettings();
  for (const t of ["webrtc", "libp2p"] as const) {
    const toggle = document.getElementById(`calls-${t}-toggle`) as HTMLInputElement | null;
    if (toggle) toggle.checked = s[t];
  }
}

/** Layer 1: the on-device filter on one frame of the other side's video. Frames arriving during a scan are skipped. */
async function checkFrame(call: string, jpeg: string): Promise<void> {
  if (scanning) return;
  scanning = true;
  let blocked = true;
  let label = "Blurred: the on-device filter could not check this video";
  try {
    const bytes = Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
    const res = await analyzeImageFile(new Blob([bytes], { type: "image/jpeg" }));
    blocked = isFrameBlocked(res, NSFW_SENSITIVE);
    if (!res.unverified) label = "Blurred: sensitive content";
  } catch (e) {
    console.warn("[Calls] frame check:", e);
  } finally {
    scanning = false;
  }
  callHost({ v: 1, op: "verdict", call, blocked, ...(blocked ? { label } : {}) });
}

export function initCalls(d: CallGlueDeps): void {
  deps = d;
  callHost({ v: 1, op: "reset" }); // a window left from before a reload
  syncHostConfig(); // the host starts (or stops) the built-in rtc-node per these settings, even with calls off
  if (!canCall()) return;

  window.addEventListener("message", (e) => {
    const m = readCallEvent(e, window);
    if (!m) return;
    // TASK-106: a new device choice from any call window (setup included) is the page's to keep, never the controller's
    if (m.ev === "devices") {
      setCallDevices(m.devices);
      return;
    }
    // the device setup window is not a call: its refusal and its close never reach the controller
    if (m.call === SETUP_CALL) {
      if (m.ev === "error" && m.code === "busy") showToast(BUSY_SETUP, "info");
      return;
    }
    if (m.ev !== "frame" && m.ev !== "report" && m.ev !== "hide") {
      calls()?.onWindowEvent(m);
      if (m.ev === "enable") syncCallToggles();
      return;
    }
    if (!current || m.call !== current.call) return;
    const { peer } = current;
    if (m.ev === "frame") {
      if (typeof m.jpeg === "string") void checkFrame(m.call, m.jpeg);
    } else if (m.ev === "report") {
      // my own blocklist only, like a private chat
      freenet.reportPost(peer, `call:${m.call}`, String(m.reason ?? "")).then(
        () => showToast("Call reported.", "info"),
        (err) => showToast(`Could not report: ${err?.message || err}`, "error"),
      );
    } else {
      calls()?.end();
      deps.hideAuthor(peer);
    }
  });
  freenet.onCallSignal((signal, author, ts) => calls()?.onSignal(signal, author, ts));
  // the call window's debug line follows Debug mode, mid-call too
  onDebugModeChange(() => controller?.calls.debugModeChanged());

  let lastPoll = 0;
  // hidden or blocked while on the line, from here or another device: the call ends
  setInterval(() => {
    if (current && (deps.isHidden(current.peer) || freenet.isBlocked(current.peer))) calls()?.end();
    // re-read my inbox: a call signal whose notification was lost still arrives (TASK-088)
    const me = deps.identity()?.pubkey;
    const ms = inboxPollMs({ on: getCallsEnabled(), visible: !document.hidden, waiting: calls()?.waiting() ?? false });
    // half a tick of slack: a timer firing a few ms early must not skip a whole tick
    if (me && ms !== null && Date.now() - lastPoll >= ms - 1000) {
      lastPoll = Date.now();
      void freenet.refreshLog(`inbox/${me}`, true, true);
    }
  }, 2000);
}
