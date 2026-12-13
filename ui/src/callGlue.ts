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
  setCallTransportEnabled,
  syncHostConfig,
  type CallController,
  type CallMediaKind,
} from "./calls.ts";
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
        peerName: (peer) => deps.peerName(peer),
        notify: (text) => showToast(text, "info"),
      }),
    };
  }
  return controller.calls;
}

/** The privacy warning; true when calls are now on. */
export async function enableCalls(): Promise<boolean> {
  const ok = await confirmDialog(
    "Turn on voice and video calls?\n\nCalls connect your two devices directly: the other person sees your IP address, and Google's STUN server sees it too (with the libp2p backend, relays see it as well). They ring only while Radica is open, and only people you have written to can ring you.",
    { okLabel: "Turn on calls" },
  );
  if (!ok) return false;
  setCallTransportEnabled(defaultCallTransport(callCaps()), true);
  const toggle = document.getElementById("calls-toggle") as HTMLInputElement | null;
  if (toggle) toggle.checked = true;
  return true;
}

export async function startCall(peer: string, media: CallMediaKind): Promise<void> {
  if (!getCallsEnabled() && !(await enableCalls())) return;
  calls()?.start(peer, media);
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
    if (m.ev !== "frame" && m.ev !== "report" && m.ev !== "hide") return calls()?.onWindowEvent(m);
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
