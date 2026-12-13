// The call window (call.html, TASK-084): ringing, controls and webview media. The page signals and moderates; this
// window only talks to the native host (`window.radicaCall` in, `window.ipc` out).
import { createCallLibp2p } from "./callLibp2p.ts";
import { createCallMedia, sampleFrame, type CallMedia, type CallMediaDeps } from "./callMedia.ts";
import type { CallDescription, CallMediaKind, WindowMessage } from "./calls.ts";
import { promptDialog } from "./dialogs.ts";

declare global {
  interface Window {
    radicaCall?: (msg: WindowMessage) => void;
    ipc?: { postMessage(message: string): void };
  }
}

const FRAME_EVERY_MS = 3000;
/** With no verdict from the page for this long, the remote video is blurred again. */
const VERDICT_MAX_AGE_MS = 15_000;
const UNCHECKED = "Blurred until checked on this device";
/** A local rtc-node asks the user to admit Radica on its own page, opened in the system browser. */
const APPROVAL = "Approve Radica in your browser…";

const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(`call-${id}`) as T;
const statusEl = $<HTMLElement>("status");
const remote = $<HTMLVideoElement>("remote");
const local = $<HTMLVideoElement>("local");
const checkEl = $<HTMLElement>("check");
const [accept, decline, mute, camera, hangup, report, hide] = ["accept", "decline", "mute", "camera", "hangup", "report", "hide"].map((id) => $(id));

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => void (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
applyTheme();
dark.addEventListener("change", applyTheme);

let call = "";
let media: CallMediaKind = "audio";
let offer: string | undefined;
let p2p: CallDescription["p2p"];
let ended = false;
let verdictTimer: ReturnType<typeof setTimeout> | undefined;

const post = (msg: Record<string, unknown>) => window.ipc?.postMessage("cw:" + JSON.stringify({ v: 1, ...(call ? { call } : {}), ...msg }));

/** Made on `open`; stays null when the host carries the media (`rust`, and native libp2p on Linux/macOS). */
let rtc: CallMedia | null = null;

const mediaDeps: CallMediaDeps = {
  onState(state) {
    if (ended) return;
    if (state === "connected") {
      statusEl.textContent = "Connected";
      post({ ev: "connected" });
    } else if (state === "disconnected") statusEl.textContent = "Reconnecting…";
    else if (state === "failed") {
      finish("The call failed");
      post({ ev: "hangup", reason: "failed" });
    }
  },
  onRemoteStream(stream) {
    remote.srcObject = stream;
    void remote.play().catch(() => {});
  },
};

/** Release the microphone and camera at once; the host closes the window when the page says so. */
function finish(text: string): void {
  ended = true;
  rtc?.close();
  statusEl.textContent = text;
  for (const b of [accept, decline, mute, camera, hangup]) b.hidden = true;
}

const ERRORS: Record<string, string> = {
  NotAllowedError: "Radica cannot use the microphone or camera. Check your system privacy settings.",
  NotFoundError: "No microphone or camera was found.",
  NotReadableError: "The microphone or camera is in use by another app.",
};

function fail(e: unknown): void {
  if (ended) return;
  const err = e as Error;
  const message = ERRORS[err.name] ?? err.message;
  finish(message);
  post({ ev: "error", code: err.name, message });
}

function showControls(): void {
  mute.hidden = hangup.hidden = false;
  camera.hidden = media !== "video";
}

/** Host media (`rust`, native libp2p) on either side has no video: say so, and drop the camera. */
function voiceOnly(): void {
  media = "audio";
  $<HTMLElement>("stage").dataset.media = media;
  $<HTMLElement>("audio-only").hidden = false;
  camera.hidden = true;
}

function showLocal(): void {
  local.srcObject = rtc!.localStream;
  if (rtc!.audioOnly) voiceOnly();
}

function blur(label: string): void {
  remote.classList.add("call-blurred");
  checkEl.textContent = label;
}

window.radicaCall = (m) => {
  if (ended) return;
  if (m.op === "open") {
    call = m.call;
    media = m.media;
    offer = m.offer;
    p2p = m.p2p;
    $<HTMLElement>("name").textContent = m.peer?.name || "Radica call";
    $<HTMLElement>("stage").dataset.media = media;
    // `hostMedia` decides; `backend === "rust"` stays the fallback for a host that does not send it
    if (m.hostMedia || m.backend === "rust") voiceOnly();
    else if (m.backend === "libp2p")
      rtc = createCallLibp2p({ url: m.node!, token: m.nodeToken, local: m.nodeLocal }, mediaDeps, {
        onApproval: (ui) => {
          if (!ended) statusEl.textContent = APPROVAL;
          post({ ev: "node_approve", ui });
        },
        onToken: (token) => post({ ev: "node_token", token }),
      });
    else rtc = createCallMedia(mediaDeps);
    report.hidden = hide.hidden = false;
    if (m.role === "callee") {
      statusEl.textContent = `Incoming ${media === "video" ? "video" : "voice"} call`;
      accept.hidden = decline.hidden = false;
    } else {
      statusEl.textContent = "Calling…";
      showControls();
      rtc?.offer(media).then((d) => {
        showLocal();
        post({ ev: "offer", ...d });
      }, fail);
    }
  } else if (m.op === "answer") {
    statusEl.textContent = "Connecting…";
    // the callee's side carries voice only: no camera on ours either
    if (m.media === "audio") voiceOnly();
    rtc?.accept(m).then(() => rtc!.audioOnly && voiceOnly(), fail);
  } else if (m.op === "progress") {
    const done = m.total ? `${Math.floor((100 * m.received) / m.total)}%` : `${Math.round(m.received / 1e6)} MB`;
    statusEl.textContent = `Downloading rtc-node… ${done}`;
  } else if (m.op === "state") {
    // the host tells the page itself: nothing to post back
    if (m.state === "failed") finish(m.message || "The call failed");
    else if (m.state === "approval") statusEl.textContent = APPROVAL;
    else statusEl.textContent = m.state === "connected" ? "Connected" : "Reconnecting…";
  } else if (m.op === "verdict") {
    clearTimeout(verdictTimer);
    if (m.blocked) return blur(m.label || "Blurred: sensitive content");
    remote.classList.remove("call-blurred");
    checkEl.textContent = "";
    verdictTimer = setTimeout(() => blur(UNCHECKED), VERDICT_MAX_AGE_MS);
  }
};

// the devices turn on only here
accept.addEventListener("click", () => {
  accept.hidden = decline.hidden = true;
  statusEl.textContent = "Connecting…";
  showControls();
  if (!rtc) return post({ ev: "accept" });
  rtc.answer(media, { sdp: offer, p2p }).then((d) => {
    showLocal();
    post({ ev: "answer", ...d });
  }, fail);
});

decline.addEventListener("click", () => {
  finish("Call declined");
  post({ ev: "decline" });
});

hangup.addEventListener("click", () => {
  finish("Call ended");
  post({ ev: "hangup" });
});

const toggle = (button: HTMLButtonElement, apply: (on: boolean) => void) =>
  button.addEventListener("click", () => {
    const on = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(on));
    apply(on);
  });
toggle(mute, (on) => (rtc ? rtc.setMuted(on) : post({ ev: "mute", on })));
toggle(camera, (on) => rtc?.setCameraOff(on));

report.addEventListener("click", async () => {
  const reason = await promptDialog(
    "Report this call?\n\nWhy (spam, abuse, illegal content…)? It goes on your blocklist. No audio or video is recorded or attached.",
    { okLabel: "Report" },
  );
  if (reason === null) return;
  post({ ev: "report", reason });
  report.textContent = "Reported";
});

hide.addEventListener("click", () => {
  post({ ev: "hide" });
  finish("Hidden. Call ended");
});

setInterval(async () => {
  if (ended || media !== "video") return;
  const jpeg = await sampleFrame(remote);
  if (jpeg) post({ ev: "frame", jpeg });
}, FRAME_EVERY_MS);

// last: the host answers with `open`
post({ ev: "ready" });
