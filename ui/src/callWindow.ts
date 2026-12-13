// The call window (call.html, TASK-084): ringing, controls and webview media. The page signals and moderates; this
// window only talks to the native host (`window.radicaCall` in, `window.ipc` out). TASK-095 adds a dual caller's legs
// (`open.also`: WebRTC and libp2p offered at once, `callLegs.ts`) and the callee's "Enable … and answer" (`open.enable`);
// a single-transport call (and Android, which shares this file) takes exactly the pre-095 path. TASK-096 adds **window
// video** (Linux/macOS): a host-media libp2p leg with `windowVideo` keeps its audio in the host's native engine and
// carries its video here (`callWindowVideo.ts`); calls without it take the pre-096 path.
import { createCallLegs, createEnableCallee, type CallLegs, type CallLegsDeps, type EnableCallee } from "./callLegs.ts";
import { createCallLibp2p, detectCallVideo, type CallLibp2pHooks, type CallNodeAccess, type CallVideoError } from "./callLibp2p.ts";
import { createCallMedia, sampleFrame, type CallMedia, type CallMediaDeps, type CallVideoStats } from "./callMedia.ts";
import { CALL_PRIVACY, ENABLE_AND_ANSWER, TRANSPORT_NAME, callingWithText, peerSetupText, startingText } from "./callPrivacy.ts";
import type { CallDebug, CallDescription, CallMediaKind, CallTransport, WindowMessage, WindowOpen } from "./calls.ts";
import { createWindowVideo, windowVideoLeg, type WindowVideo, type WindowVideoUnavailable } from "./callWindowVideo.ts";
import { promptDialog } from "./dialogs.ts";

declare global {
  interface Window {
    radicaCall?: (msg: WindowMessage) => void;
    ipc?: { postMessage(message: string): void };
    /** The e2e's inspector (TASK-096): the call's video counts (chunks sent, frames decoded, key requests), no content. */
    radicaCallStats?: () => CallVideoStats | null;
  }
}

const FRAME_EVERY_MS = 3000;
/** With no verdict from the page for this long, the remote video is blurred again. */
const VERDICT_MAX_AGE_MS = 15_000;
const UNCHECKED = "Blurred until checked on this device";
/** A local rtc-node asks the user to admit Radica on its own page, opened in the system browser. */
const APPROVAL = "Approve Radica in your browser…";
/** Window video (TASK-096): our camera failed, theirs still shows. */
const CAMERA_UNAVAILABLE = "Camera unavailable: you still see them";
/** Window video stopped mid-call (its rtc-node session went away); the call goes on. */
const VIDEO_UNAVAILABLE = "Video unavailable";

const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(`call-${id}`) as T;
const statusEl = $<HTMLElement>("status");
const remote = $<HTMLVideoElement>("remote");
const local = $<HTMLVideoElement>("local");
const checkEl = $<HTMLElement>("check");
const [accept, decline, mute, camera, hangup, report, hide] = ["accept", "decline", "mute", "camera", "hangup", "report", "hide"].map((id) => $(id));
const enableBtn = $("enable");
const enableNote = $<HTMLElement>("enable-note");

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => void (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
applyTheme();
dark.addEventListener("change", applyTheme);

let call = "";
let media: CallMediaKind = "audio";
let offer: string | undefined;
let p2p: CallDescription["p2p"];
let ended = false;
let role: WindowOpen["role"] = "caller";
let peerName = "";
/** The caller got the host's `answer`: the ringing statuses are over. */
let answered = false;
let verdictTimer: ReturnType<typeof setTimeout> | undefined;

const post = (msg: Record<string, unknown>) => window.ipc?.postMessage("cw:" + JSON.stringify({ v: 1, ...(call ? { call } : {}), ...msg }));

/** Made on `open`; stays null when the host carries the media (`rust`, and native libp2p on Linux/macOS). In dual and
 *  enable calls: the chosen leg's media once answered (`legs` / `enabler` own it and close it). */
let rtc: CallMedia | null = null;
/** A dual caller's legs (`open.also`), null otherwise. */
let legs: CallLegs | null = null;
/** The callee's "Enable … and answer" (`open.enable`), null otherwise; `enabling` once clicked. */
let enabler: EnableCallee | null = null;
let enabling = false;
/** Window video (TASK-096): made on `open` when its libp2p leg has `windowVideo`, null otherwise (Windows, Android,
 *  voice calls, WebRTC-only calls). */
let wv: WindowVideo | null = null;
/** A dual caller whose two legs are both the host's: without window video, voice only either way. */
let dualHostOnly = false;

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

/** A local rtc-node may ask the user to approve Radica in the browser; the window keeps (or forgets) its grant. */
const nodeHooks: CallLibp2pHooks = {
  onApproval: (ui) => {
    if (!ended) statusEl.textContent = APPROVAL;
    post({ ev: "node_approve", ui });
  },
  onToken: (token) => post({ ev: "node_token", token }),
};

/** Window video's verdict was no (voice only, `voice`), our camera failed (`camera`) or its session went (`video`). */
function videoUnavailable(reason: WindowVideoUnavailable): void {
  if (ended) return;
  if (reason === "voice") {
    // a dual caller's own WebRTC leg may still carry video: the answer decides (`chosen`)
    if (!legs || dualHostOnly) voiceOnly();
    return;
  }
  camera.hidden = true;
  if (reason === "video") remote.srcObject = null; // window video has no sound: nothing left to play
  showVideoNote(reason === "camera" ? CAMERA_UNAVAILABLE : VIDEO_UNAVAILABLE);
}

/** `#call-video-note`, read by screen readers (`role="status"`). Text only. */
function showVideoNote(text: string): void {
  const note = $<HTMLElement>("video-note");
  note.textContent = text;
  note.hidden = false;
}

/** The window's media factories for dual and enable calls (`callLegs.ts`). */
const legDeps: CallLegsDeps = {
  webrtc: (deps) => createCallMedia(deps),
  libp2p: (access, deps) => createCallLibp2p(access, deps, nodeHooks),
  post,
  media: mediaDeps,
};

/** Window video (TASK-096): a video-only libp2p media on the window's own rtc-node session, our camera in `#call-local`. */
const windowVideoDeps = {
  media: (access: CallNodeAccess, d: CallMediaDeps & { onVideoError(reason: CallVideoError): void }) =>
    createCallLibp2p(access, d, { ...nodeHooks, onVideoError: d.onVideoError }, { audio: false, preview: local }),
  detect: () => detectCallVideo(),
  post,
  onRemoteStream: mediaDeps.onRemoteStream,
  // element capture (WebKit) already plays it there: the same stream, so no reassignment
  onLocalStream(stream: MediaStream) {
    if (local.srcObject !== stream) local.srcObject = stream;
  },
  onUnavailable: videoUnavailable,
};

/** Release the microphone and camera at once; the host closes the window when the page says so. */
function finish(text: string): void {
  ended = true;
  wv?.close();
  if (legs) legs.closeAll();
  else if (enabler) enabler.close();
  else rtc?.close();
  statusEl.textContent = text;
  for (const b of [accept, decline, enableBtn, mute, camera, hangup]) b.hidden = true;
  enableNote.hidden = true;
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
  // element capture (WebKit) put the camera in `#call-local` itself: never reassign it
  if (local.srcObject !== rtc!.localStream) local.srcObject = rtc!.localStream;
  if (rtc!.audioOnly) voiceOnly();
}

/** The dual caller's or enabling callee's leg is answered: its media shows here, or the host carries it (voice only,
 *  but a libp2p leg with window video keeps the stage unless its verdict was no). */
function chosen(leg: CallMedia | "host", t: CallTransport): void {
  if (ended) return;
  if (leg === "host") {
    if (t === "libp2p" && wv && wv.verdict !== false) return;
    return voiceOnly();
  }
  rtc = leg;
  showLocal();
}

/** A dual caller (`open.also`): both legs prepare their offers, no device opens until the answer picks one. */
function openDual(m: WindowOpen): void {
  legs = createCallLegs(m, legDeps);
  // every leg carried by the host (Linux: rust + native libp2p): voice only either way
  dualHostOnly = !!((m.hostMedia || m.backend === "rust") && m.also?.hostMedia);
  if (dualHostOnly && !wv) voiceOnly();
  statusEl.textContent = "Calling…";
  showControls();
  legs.start();
}

/** A call over a transport that is off here (`open.enable`): ask first; nothing starts before the click. */
function openEnable(m: WindowOpen): void {
  enabler = createEnableCallee(m, legDeps);
  const t = enabler.transport;
  if ((m.hostMedia || m.backend === "rust") && !wv) voiceOnly();
  statusEl.textContent = callingWithText(peerName || "Someone", t);
  enableNote.textContent = `${CALL_PRIVACY[t]} ${TRANSPORT_NAME[t]} calls then stay on; you can turn them off in Settings.`;
  enableBtn.textContent = ENABLE_AND_ANSWER[t];
  enableNote.hidden = enableBtn.hidden = decline.hidden = false;
}

/** Debug mode's line (`op: "debug"` from the page, Debug mode on there): shown on `info`, hidden on null. Text only. */
function showDebug(info: CallDebug | null): void {
  const panel = $<HTMLElement>("debug");
  panel.hidden = !info;
  if (!info) return;
  const set = (id: string, value: string | null) => {
    $<HTMLElement>(`debug-${id}-row`).hidden = !value;
    $<HTMLElement>(`debug-${id}`).textContent = value ?? "";
  };
  const t = info.transport === "webrtc" || info.transport === "libp2p" ? info.transport : null;
  $<HTMLElement>("debug-transport").textContent = t ? TRANSPORT_NAME[t] : "not chosen yet";
  set("me", typeof info.me === "string" ? info.me : null);
  set("peer", typeof info.peer === "string" ? info.peer : null);
  $<HTMLElement>("debug-confirmed").hidden = info.confirmed !== true;
  set("path", info.path === "direct" || info.path === "relayed" ? info.path : null);
  showVideoStats();
}

/** Debug mode's "Video: N sent, M received" (libp2p video only: the window's own counts, no content). Text only. */
function showVideoStats(): void {
  const s = window.radicaCallStats?.() ?? null;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.floor(x)) : 0);
  $<HTMLElement>("debug-video-row").hidden = !s;
  $<HTMLElement>("debug-video").textContent = s ? `${n(s.sent)} sent, ${n(s.decoded)} received` : "";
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
    role = m.role;
    peerName = m.peer?.name || "";
    $<HTMLElement>("name").textContent = m.peer?.name || "Radica call";
    $<HTMLElement>("stage").dataset.media = media;
    if (windowVideoLeg(m)) wv = createWindowVideo(m, windowVideoDeps);
    if ((m.role === "caller" && m.also) || (m.role === "callee" && m.enable)) {
      report.hidden = hide.hidden = false;
      return m.also ? openDual(m) : openEnable(m);
    }
    // `hostMedia` decides; `backend === "rust"` stays the fallback for a host that does not send it
    if (m.hostMedia || m.backend === "rust") {
      if (!wv) voiceOnly();
    } else if (m.backend === "libp2p") rtc = createCallLibp2p({ url: m.node!, token: m.nodeToken, local: m.nodeLocal }, mediaDeps, nodeHooks);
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
    answered = true;
    statusEl.textContent = "Connecting…";
    // the callee's side carries voice only: no camera on ours either
    if (m.media === "audio") voiceOnly();
    // a single call with window video is a libp2p one; a dual caller's answer names its leg (or its description does)
    const t: CallTransport = m.transport ?? (!legs && wv ? "libp2p" : m.p2p && !m.sdp ? "libp2p" : "webrtc");
    // window video: libp2p taken as video opens our camera now; WebRTC chosen or voice only closes it
    wv?.answer(t, m);
    if (legs) {
      // the chosen leg opens its devices now; the other closes (the host stops its own)
      legs.answer(t, m).then((leg) => chosen(leg, t), fail);
      return;
    }
    rtc?.accept(m).then(() => rtc!.audioOnly && voiceOnly(), fail);
  } else if (m.op === "drop") {
    // a dual caller's leg is out (too late, or failed); may come right after `open`
    legs?.drop(m.transport);
    wv?.drop(m.transport);
  } else if (m.op === "node") {
    // rtc-node is ready for a libp2p leg in this window (dual caller, or after "Enable libp2p and answer")
    legs?.node(m);
    enabler?.node(m);
    wv?.node(m);
  } else if (m.op === "peer_setup") {
    // the callee pressed "Enable libp2p and answer": its first start may download rtc-node
    if (role === "caller" && !answered) statusEl.textContent = peerSetupText(peerName || "the other person");
  } else if (m.op === "progress") {
    if (enabler && !enabling) return; // nothing starts before the click
    const done = m.total ? `${Math.floor((100 * m.received) / m.total)}%` : `${Math.round(m.received / 1e6)} MB`;
    // a dual caller rings on its other leg meanwhile
    statusEl.textContent = legs && !answered ? `Calling… (downloading rtc-node, ${done})` : `Downloading rtc-node… ${done}`;
  } else if (m.op === "state") {
    // the host tells the page itself: nothing to post back
    if (m.state === "failed") finish(m.message || "The call failed");
    else if (m.state === "approval") {
      if (!enabler || enabling) statusEl.textContent = APPROVAL;
    } else statusEl.textContent = m.state === "connected" ? "Connected" : "Reconnecting…";
  } else if (m.op === "debug") {
    showDebug(m.info);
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
  if (!rtc) {
    post({ ev: "accept" });
    wv?.accept(); // window video: its verdict first, then our camera
    return;
  }
  rtc.answer(media, { sdp: offer, p2p }).then((d) => {
    showLocal();
    post({ ev: "answer", ...d });
  }, fail);
});

// "Enable … and answer": the page turns that switch on (it sticks); the host starts the transport (rtc-node may download)
enableBtn.addEventListener("click", () => {
  if (!enabler || enabling || ended) return;
  enabling = true;
  enableBtn.hidden = decline.hidden = enableNote.hidden = true;
  statusEl.textContent = startingText(enabler.transport);
  showControls();
  enabler.enable().then((leg) => {
    if (!ended && leg !== "host" && statusEl.textContent !== "Connected") statusEl.textContent = "Connecting…";
    if (leg === "host") wv?.enable(); // window video: its node access follows in `op: "node"`
    chosen(leg, enabler!.transport);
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
// dual and enable calls keep the toggles until a leg is chosen, then apply them to it (or tell the host)
toggle(mute, (on) => (legs ? legs.setMuted(on) : enabler ? enabler.setMuted(on) : rtc ? rtc.setMuted(on) : post({ ev: "mute", on })));
toggle(camera, (on) => {
  wv?.setCameraOff(on); // window video's camera (kept until it opens)
  if (legs) legs.setCameraOff(on);
  else if (enabler) enabler.setCameraOff(on);
  else rtc?.setCameraOff(on);
});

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

window.radicaCallStats = () => rtc?.videoStats() ?? wv?.stats() ?? null;

// Debug mode's video counts, while its panel shows
setInterval(() => {
  if (!ended && !$<HTMLElement>("debug").hidden) showVideoStats();
}, 1000);

// last: the host answers with `open`
post({ ev: "ready" });
