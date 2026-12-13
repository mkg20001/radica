// The call window (call.html, TASK-084): ringing, controls and webview media. The page signals and moderates; this
// window only talks to the native host (`window.radicaCall` in, `window.ipc` out). TASK-095 adds a dual caller's legs
// (`open.also`: WebRTC and libp2p offered at once, `callLegs.ts`) and the callee's "Enable … and answer" (`open.enable`);
// a single-transport call (and Android, which shares this file) takes exactly the pre-095 path. TASK-096 adds **window
// video** (Linux/macOS): a host-media libp2p leg with `windowVideo` keeps its audio in the host's native engine and
// carries its video here (`callWindowVideo.ts`); calls without it take the pre-096 path. TASK-099 adds the **Devices**
// menu (camera, microphone, speaker; only when `open.devices` is an object, so Android and older hosts are unchanged)
// and **device setup** (`op: "setup"`: the window opened from Settings with no call, `body.call-setup`). TASK-103: the
// host tells a call window `op: "end"` before destroying it; the window releases its media and rtc-node sessions
// (`finish`) and answers `ev: "released"` once (Android never sends it `op: "end"`).
import {
  DEVICE_KINDS,
  chooseDevice,
  listWebDevices,
  mergeDeviceLists,
  openCapture,
  parseCallDevices,
  resolveDevice,
  sameDevice,
  type CallDevices,
  type DeviceKind,
  type DeviceRef,
  type NativeDeviceList,
} from "./callDevices.ts";
import {
  RELEASE_MAX_MS,
  createCallLegs,
  createEnableCallee,
  releaseWithin,
  type CallLegs,
  type CallLegsDeps,
  type EnableCallee,
} from "./callLegs.ts";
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
    /** The e2e's inspector (TASK-099): the live capture's device labels and ids, the choice, the host's last
     *  `device_state` and the kinds on their default after a fallback. Device names only, no content. */
    radicaCallDevices?: () => CallDevicesInfo;
  }
}

type CallDevicesInfo = {
  /** The Devices menu is on (`open.devices` was an object) or the window is in device setup. */
  menu: boolean;
  setup: boolean;
  chosen: CallDevices | null;
  camera: string | null;
  cameraId: string | null;
  microphone: string | null;
  microphoneId: string | null;
  state: { input: string | null; output: string | null; fallback: DeviceKind[] } | null;
  fallback: DeviceKind[];
  note: string;
};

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
const devicesBtn = $("devices-btn");
const devicesPanel = $<HTMLElement>("devices");
const deviceNote = $<HTMLElement>("device-note");
const DEVICE_UI: Readonly<Record<DeviceKind, { row: HTMLElement; select: HTMLSelectElement }>> = {
  videoIn: { row: $<HTMLElement>("device-row-camera"), select: $<HTMLSelectElement>("device-camera") },
  audioIn: { row: $<HTMLElement>("device-row-mic"), select: $<HTMLSelectElement>("device-mic") },
  audioOut: { row: $<HTMLElement>("device-row-speaker"), select: $<HTMLSelectElement>("device-speaker") },
};
/** The notice's word per kind: "Your chosen camera is not available: using the default camera." */
const KIND_WORD: Readonly<Record<DeviceKind, string>> = { videoIn: "camera", audioIn: "microphone", audioOut: "speaker" };
/** The webview can route the remote audio to a chosen speaker (WebView2); WebKitGTK and WKWebView cannot. */
const SINK =
  typeof HTMLMediaElement !== "undefined" && typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === "function";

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
/** TASK-103: set by `finish`, settles once the media and rtc-node sessions closed or `RELEASE_MAX_MS` passed. */
let released: Promise<void> | null = null;
/** `ev: "released"` went (or is on its way) for this call: the host's `op: "end"` gets it once. */
let releaseAnswered = false;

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

/** TASK-099: the device choice (this call's, or the setup window's); null: no Devices menu (Android, older hosts). */
let devices: CallDevices | null = null;
/** The host's native engine carries this call's audio: microphone and speaker options come from its `ev: "list"`. */
let hostAudio = false;
/** The host's native devices (`op: "native_devices"`, or the setup `open`); null until known or when none. */
let nativeList: NativeDeviceList | null = null;
/** The webview's devices for the kinds already captured (no permission prompt mid-call), or setup's `web` kinds. */
let webList: Partial<Record<DeviceKind, DeviceRef[]>> = {};
/** Kinds whose chosen device the webview could not open (default in use); the host's come in `device_state`. */
const webFallback = new Set<DeviceKind>();
let nativeFallback: DeviceKind[] = [];
let deviceState: CallDevicesInfo["state"] = null;
/** The options each select shows (index = option value), the choice kept even when a list misses it. */
const shownOptions: Record<DeviceKind, DeviceRef[]> = { videoIn: [], audioIn: [], audioOut: [] };
/** Kinds whose choice no list named at the last render (kept in its select anyway). */
const unlisted = new Set<DeviceKind>();
/** Device setup (`op: "setup"`): no call, Save or Cancel closes the window. */
let setupMode = false;
let setupWeb = { audio: false, video: false };
/** Setup: the host carries native audio here (`native` was a list): its list can be refreshed with `ev: "list"`. */
let setupNative = false;
let setupDone = false;

/** The factories' window-level choice (TASK-099): only with the Devices menu on. */
const deviceOpts = (): { devices?: CallDevices } => (devices ? { devices } : {});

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
  onDeviceFallback: deviceFallback,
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
  renderDevices();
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
  webrtc: (deps) => createCallMedia(deps, deviceOpts()),
  libp2p: (access, deps) => createCallLibp2p(access, deps, nodeHooks, deviceOpts()),
  post,
  media: mediaDeps,
};

/** Window video (TASK-096): a video-only libp2p media on the window's own rtc-node session, our camera in `#call-local`. */
const windowVideoDeps = {
  media: (access: CallNodeAccess, d: CallMediaDeps & { onVideoError(reason: CallVideoError): void }) =>
    createCallLibp2p(access, d, { ...nodeHooks, onVideoError: d.onVideoError }, { audio: false, preview: local, ...deviceOpts() }),
  detect: () => detectCallVideo(),
  post,
  onRemoteStream: mediaDeps.onRemoteStream,
  // element capture (WebKit) already plays it there: the same stream, so no reassignment
  onLocalStream(stream: MediaStream) {
    if (local.srcObject !== stream) local.srcObject = stream;
    void refreshWebDevices(); // the camera is granted now: its label can be listed
  },
  onUnavailable: videoUnavailable,
  onDeviceFallback: deviceFallback,
};

/** Release the microphone and camera at once; the host closes the window when the page says so (after the window's
 *  `released`, TASK-103). Every close starts here, synchronously; `released` waits for them, bounded. */
function finish(text: string): void {
  ended = true;
  detachLocal(); // before the tracks stop
  released = releaseWithin([wv?.close(), legs ? legs.closeAll() : enabler ? enabler.close() : rtc?.close()], RELEASE_MAX_MS);
  statusEl.textContent = text;
  for (const b of [accept, decline, enableBtn, mute, camera, hangup, devicesBtn]) b.hidden = true;
  enableNote.hidden = true;
  setPanel(false);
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
  devicesBtn.hidden = !devices;
}

/** Host media (`rust`, native libp2p) on either side has no video: say so, and drop the camera. */
function voiceOnly(): void {
  media = "audio";
  $<HTMLElement>("stage").dataset.media = media;
  $<HTMLElement>("audio-only").hidden = false;
  camera.hidden = true;
  renderDevices(); // no camera row any more
}

function showLocal(): void {
  // element capture (WebKit) put the camera in `#call-local` itself: never reassign it
  if (local.srcObject !== rtc!.localStream) local.srcObject = rtc!.localStream;
  if (rtc!.audioOnly) voiceOnly();
  void refreshWebDevices(); // the devices are open now: their labels can be listed
  applySink();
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

// ---- Devices (TASK-099): the menu during a call, and device setup ----

/** A webview media opened a kind's default because its chosen device is gone (or was unplugged mid-call). */
function deviceFallback(kind: DeviceKind): void {
  if (ended || !devices) return;
  webFallback.add(kind);
  showDeviceNote();
}

/** The kinds on their default after a fallback (the webview's and the host's). */
const fallbackKinds = (): DeviceKind[] => DEVICE_KINDS.filter((k) => webFallback.has(k) || nativeFallback.includes(k));

/** `#call-device-note`, a live region that is never `hidden`: its text is set, or cleared to "" (collapsed while empty).
 *  Rewritten only when it changes, so a screen reader hears each notice once. Text only. */
function showDeviceNote(): void {
  const text = fallbackKinds()
    .map((k) => `Your chosen ${KIND_WORD[k]} is not available: using the default ${KIND_WORD[k]}.`)
    .join(" ");
  if (deviceNote.textContent !== text) deviceNote.textContent = text;
}

/** Live tracks of our own capture: the webview media's stream and the camera preview (`#call-local`). */
function liveTracks(): MediaStreamTrack[] {
  const preview = typeof MediaStream !== "undefined" && local.srcObject instanceof MediaStream ? local.srcObject : null;
  const streams = [rtc?.localStream ?? null, preview];
  return streams.flatMap((st) => (st ? st.getTracks() : [])).filter((t) => t.readyState === "live");
}

/** Whether a select row applies: the camera with a local camera on a video call, the microphone wherever audio is
 *  captured (webview or host), the speaker where it can be routed (host engines, or `setSinkId`). */
function rowApplies(kind: DeviceKind): boolean {
  if (setupMode) {
    if (kind === "videoIn") return setupWeb.video;
    if (kind === "audioIn") return setupWeb.audio || !!nativeList;
    return !!nativeList || (setupWeb.audio && SINK);
  }
  if (kind === "videoIn") return media === "video" && !camera.hidden;
  if (kind === "audioIn") return true;
  return hostAudio || (SINK && !!(rtc || legs || enabler));
}

/** The option that is `ref` (same id in either space, else the same label). */
const isRef = (ref: DeviceRef, o: DeviceRef) => resolveDevice(ref, [o], "web") !== null || resolveDevice(ref, [o], "native") !== null;

function optionEl(value: string, label: string): HTMLOptionElement {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label; // device names never go through innerHTML
  return o;
}

/** The three selects from the lists: "Default" first, then the devices; the current choice stays listed even when a
 *  list misses it (a mid-call native list can miss a busy device). A select is rebuilt only when its options change,
 *  so an open dropdown is left alone. */
function renderDevices(): void {
  if (!devices) return;
  const merged = mergeDeviceLists(webList, setupMode || hostAudio ? nativeList : null);
  for (const k of DEVICE_KINDS) {
    const { row, select } = DEVICE_UI[k];
    row.hidden = !rowApplies(k);
    const opts = merged[k];
    const ref = devices[k];
    let at = ref ? opts.findIndex((o) => isRef(ref, o)) : -1;
    unlisted.delete(k);
    if (ref && at < 0) {
      unlisted.add(k);
      opts.push({ ...ref });
      at = opts.length - 1;
    }
    shownOptions[k] = opts;
    const same =
      select.options.length === opts.length + 1 && opts.every((o, i) => select.options[i + 1]?.textContent === o.label);
    if (!same) select.replaceChildren(optionEl("", "Default"), ...opts.map((o, i) => optionEl(String(i), o.label)));
    select.value = at < 0 ? "" : String(at);
  }
}

/** The webview's devices: in a call only the kinds already captured (their labels show without a new prompt); in setup
 *  the host's `web` kinds (one permission prompt, tracks stopped at once). Speakers where `setSinkId` exists. */
async function refreshWebDevices(): Promise<void> {
  const md = navigator.mediaDevices;
  if (!devices || ended || !md) return;
  const kinds: DeviceKind[] = [];
  if (setupMode) {
    if (setupWeb.video) kinds.push("videoIn");
    if (setupWeb.audio) kinds.push("audioIn", "audioOut");
  } else {
    const tracks = liveTracks();
    if (tracks.some((t) => t.kind === "video")) kinds.push("videoIn");
    if (tracks.some((t) => t.kind === "audio")) kinds.push("audioIn");
    if (rtc) kinds.push("audioOut"); // the webview plays their voice
  }
  const list = await listWebDevices(md, kinds, { output: SINK });
  if (!devices || ended) return;
  webList = list;
  renderDevices();
  if (!setupMode) applySink();
}

/** The host's native devices, for a call (or setup) whose audio it carries (answered by `op: "native_devices"`). */
function askNativeDevices(): void {
  if (devices && !ended && !setupDone && (setupMode ? setupNative : hostAudio)) post({ ev: "list" });
}

/** The webview's speaker (WebView2 only, `setSinkId`): the chosen one, or the default. A host-carried call's speaker
 *  is the host's. A speaker the webview does not list (once listed) is a fallback. */
function applySink(): void {
  const el = remote as HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> };
  if (!devices || !SINK || typeof el.setSinkId !== "function" || !rtc) return;
  const ref = devices.audioOut;
  const id = ref ? (resolveDevice(ref, webList.audioOut ?? [], "web") ?? (webList.audioOut ? null : (ref.web ?? null))) : "";
  const gone = () => {
    webFallback.add("audioOut");
    showDeviceNote();
    el.setSinkId!("").catch(() => {});
  };
  if (id === null) {
    if (ref && webList.audioOut && !hostAudio) gone();
    return;
  }
  el.setSinkId(id).then(
    () => {
      if (webFallback.delete("audioOut")) showDeviceNote();
    },
    () => ref && gone(),
  );
}

/** A select changed: the new choice applies at once (webview media switch, speaker), goes to the host (its engines
 *  switch the native part, the page saves it). In setup only the preview follows until Save. */
function chooseFrom(kind: DeviceKind): void {
  if (!devices || ended || setupDone) return;
  const { select } = DEVICE_UI[kind];
  const option = select.value === "" ? null : (shownOptions[kind][Number(select.value)] ?? null);
  const next = chooseDevice(devices, kind, option);
  if (sameDevice(next[kind], devices[kind])) return;
  devices = next;
  webFallback.delete(kind);
  nativeFallback = nativeFallback.filter((k) => k !== kind);
  showDeviceNote();
  if (setupMode) {
    if (kind === "videoIn") void startPreview();
    return;
  }
  void wv?.setDevices(next); // window video's camera
  if (legs) void legs.setDevices(next);
  else if (enabler) void enabler.setDevices(next);
  else void rtc?.setDevices(next);
  if (kind === "audioOut") applySink();
  post({ ev: "devices", devices: next });
}

/** Opens or closes the in-call panel. Opening refreshes the lists; Escape closes it and gives the focus back. */
function setPanel(open: boolean, focusBack = false): void {
  if (setupMode) return; // setup always shows it
  if (open && (!devices || ended)) return;
  devicesPanel.hidden = !open;
  devicesBtn.setAttribute("aria-expanded", String(open));
  if (open) {
    renderDevices();
    void refreshWebDevices();
    askNativeDevices();
  } else if (focusBack) devicesBtn.focus();
}

/** Device setup's camera preview size (any camera can give it; the call's own constraints apply in calls). */
const PREVIEW_VIDEO: MediaTrackConstraints = { width: { ideal: 640 }, height: { ideal: 360 } };
/** Each preview start; a slower earlier one stops its camera when it finally opens. */
let previewSeq = 0;

const stopStream = (x: unknown) => {
  if (typeof MediaStream !== "undefined" && x instanceof MediaStream) for (const t of x.getTracks()) t.stop();
};

/** `#call-local` lets go of its stream (paused, none) and returns it, so its tracks stop with no <video> playing them
 *  (WebKitGTK could freeze the window when a playing camera stopped under it, TASK-099). */
function detachLocal(): unknown {
  const stream = local.srcObject;
  if (!stream) return null;
  try {
    local.pause();
  } catch {
    /* still let go of the stream */
  }
  local.srcObject = null;
  return stream;
}

/** Setup: stop the preview camera (Save, Cancel, the window going away). */
function stopPreview(): void {
  previewSeq++;
  stopStream(detachLocal());
}

/** Setup: the chosen camera in `#call-local` (restarted on each camera change, the old one stopped first: some cameras
 *  cannot be opened twice). A chosen camera that is gone shows the default with the notice. */
async function startPreview(): Promise<void> {
  const md = navigator.mediaDevices;
  if (!setupMode || setupDone || !setupWeb.video || !md) return;
  const seq = ++previewSeq;
  stopStream(detachLocal());
  try {
    const { stream, fallback } = await openCapture(md, { video: PREVIEW_VIDEO, devices });
    if (seq !== previewSeq || setupDone) return stopStream(stream);
    local.srcObject = stream;
    void local.play().catch(() => {});
    if (fallback.includes("videoIn")) webFallback.add("videoIn");
    else webFallback.delete("videoIn");
    showDeviceNote();
  } catch (e) {
    if (seq !== previewSeq || setupDone) return;
    const name = (e as { name?: unknown } | null)?.name;
    statusEl.textContent = (typeof name === "string" && ERRORS[name]) || "The camera preview could not start.";
  }
}

/** `op: "setup"` (TASK-099): the window opened from Settings with no call. Lists the webview's devices for the host's
 *  `web` kinds (one permission prompt) merged with its native ones, previews the camera; Save posts the choice then
 *  `done`, Cancel only `done` (the host closes the window). Never a call: no frames, no Report/Hide, no engines. */
function openSetup(m: Extract<WindowMessage, { op: "setup" }>): void {
  setupMode = true;
  call = "setup";
  document.body.classList.add("call-setup");
  document.title = "Camera and microphone";
  devices = parseCallDevices(m.devices);
  setupWeb = { audio: m.web?.audio === true, video: m.web?.video === true };
  nativeList = m.native ? sanitizeList(m.native) : null;
  setupNative = !!nativeList;
  window.addEventListener("pagehide", stopPreview); // the preview camera never outlives the window
  devicesPanel.hidden = false;
  if (setupWeb.video) $<HTMLElement>("stage").dataset.media = "video";
  statusEl.textContent = setupWeb.audio || setupWeb.video ? "Looking for your devices…" : "";
  renderDevices();
  DEVICE_KINDS.map((k) => DEVICE_UI[k]).find((u) => !u.row.hidden)?.select.focus();
  void refreshWebDevices().then(() => {
    if (setupDone) return;
    const missing = (setupWeb.video && !webList.videoIn?.length) || (setupWeb.audio && !nativeList && !webList.audioIn?.length);
    statusEl.textContent = missing ? "Some devices were not found, or Radica is not allowed to use them. Check your system privacy settings." : "";
    // a chosen microphone or speaker that is not connected now: calls would use the default (the camera's preview says it)
    for (const k of ["audioIn", "audioOut"] as const) if (unlisted.has(k) && rowApplies(k)) webFallback.add(k);
    showDeviceNote();
    return startPreview();
  });
}

/** Setup: Save (with the choice) or Cancel. The window closes when the host gets `done`. */
function closeSetup(save: boolean): void {
  if (!setupMode || setupDone) return;
  if (save && devices) post({ ev: "devices", devices });
  setupDone = true;
  stopPreview();
  for (const k of DEVICE_KINDS) DEVICE_UI[k].select.disabled = true;
  $("setup-save").disabled = $("setup-cancel").disabled = true;
  statusEl.textContent = save ? "Saved" : "Closing…";
  post({ ev: "done" });
}

const sanitizeList = (l: unknown): NativeDeviceList => {
  const x = (l ?? {}) as { inputs?: unknown; outputs?: unknown };
  return { inputs: Array.isArray(x.inputs) ? x.inputs : [], outputs: Array.isArray(x.outputs) ? x.outputs : [] };
};

function blur(label: string): void {
  remote.classList.add("call-blurred");
  checkEl.textContent = label;
}

/** TASK-103: the host's `op: "end"` for this call (remote hang-up, decline, timeout, page reload, title-bar close, or
 *  after our own Hang up): release if not done yet, then `ev: "released"` once. Setup windows never get it. */
function hostEnded(id: string): void {
  if (setupMode || !call || id !== call || releaseAnswered) return;
  if (!ended) finish("Call ended");
  releaseAnswered = true;
  void (released ?? Promise.resolve()).then(() => post({ ev: "released", call: id }));
}

window.radicaCall = (m) => {
  // before the `ended` guard: after a local Hang up the window has ended, and the host still waits for `released`
  if (m.op === "end") return hostEnded(m.call);
  if (ended) return;
  if (m.op === "setup") {
    // device setup only in a fresh window (the host never sends it into a call)
    if (!call && !setupMode) openSetup(m);
    return;
  }
  if (setupMode) {
    // setup hears only its refreshed native list (`ev: "list"` after a device change); nothing of a call
    if (m.op === "native_devices" && setupNative && !setupDone) {
      nativeList = sanitizeList(m.list);
      renderDevices();
    }
    return;
  }
  if (m.op === "open") {
    call = m.call;
    media = m.media;
    offer = m.offer;
    p2p = m.p2p;
    role = m.role;
    peerName = m.peer?.name || "";
    $<HTMLElement>("name").textContent = m.peer?.name || "Radica call";
    $<HTMLElement>("stage").dataset.media = media;
    // TASK-099: a host with `devices` sends the choice (an object, `{}` = defaults); without it no menu, as before
    devices = m.devices && typeof m.devices === "object" && !Array.isArray(m.devices) ? parseCallDevices(m.devices) : null;
    hostAudio = !!(m.hostMedia || m.backend === "rust" || m.also?.hostMedia);
    if (windowVideoLeg(m)) wv = createWindowVideo(m, windowVideoDeps);
    if ((m.role === "caller" && m.also) || (m.role === "callee" && m.enable)) {
      report.hidden = hide.hidden = false;
      return m.also ? openDual(m) : openEnable(m);
    }
    // `hostMedia` decides; `backend === "rust"` stays the fallback for a host that does not send it
    if (m.hostMedia || m.backend === "rust") {
      if (!wv) voiceOnly();
    } else if (m.backend === "libp2p")
      rtc = createCallLibp2p({ url: m.node!, token: m.nodeToken, local: m.nodeLocal }, mediaDeps, nodeHooks, deviceOpts());
    else rtc = createCallMedia(mediaDeps, deviceOpts());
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
  } else if (m.op === "native_devices") {
    // may come unasked (a late list meant for a replaced setup window): stored, shown only when the host carries audio
    if (!devices) return;
    nativeList = sanitizeList(m.list);
    renderDevices();
  } else if (m.op === "device_state") {
    // what the host's engine opened, after each open and switch: its fallbacks join the notice
    if (!devices) return;
    const label = (x: unknown) => (typeof x === "string" ? x : null);
    const fallback = ((Array.isArray(m.fallback) ? m.fallback : []) as unknown[]).filter(
      (k): k is DeviceKind => k === "audioIn" || k === "audioOut",
    );
    deviceState = { input: label(m.input), output: label(m.output), fallback };
    nativeFallback = fallback;
    showDeviceNote();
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

devicesBtn.addEventListener("click", () => setPanel(devicesPanel.hidden));
$("setup-save").addEventListener("click", () => closeSetup(true));
$("setup-cancel").addEventListener("click", () => closeSetup(false));

for (const k of DEVICE_KINDS) DEVICE_UI[k].select.addEventListener("change", () => chooseFrom(k));
// setup: a native microphone or speaker plugged in later may not fire the webview's `devicechange`; reaching its select
// asks the host again (at most every few seconds; ALSA enumeration opens every device)
let lastNativeAsk = 0;
for (const k of ["audioIn", "audioOut"] as const)
  DEVICE_UI[k].select.addEventListener("focus", () => {
    if (!setupMode || Date.now() - lastNativeAsk < 5000) return;
    lastNativeAsk = Date.now();
    askNativeDevices();
  });
// Escape on the button or inside the panel closes it, the focus back on the button
const escClose = (e: KeyboardEvent) => {
  if (e.key !== "Escape" || setupMode || devicesPanel.hidden) return;
  e.preventDefault();
  setPanel(false, true);
};
devicesBtn.addEventListener("keydown", escClose);
devicesPanel.addEventListener("keydown", escClose);
// a device plugged in or out: the lists follow (the host's too while the panel shows, and always in setup)
navigator.mediaDevices?.addEventListener?.("devicechange", () => {
  if (!devices || ended || setupDone) return;
  void refreshWebDevices();
  if (setupMode || !devicesPanel.hidden) askNativeDevices();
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
  if (ended || setupMode || media !== "video") return; // setup has no remote video: no frames
  const jpeg = await sampleFrame(remote);
  if (jpeg) post({ ev: "frame", jpeg });
}, FRAME_EVERY_MS);

window.radicaCallStats = () => rtc?.videoStats() ?? wv?.stats() ?? null;

window.radicaCallDevices = () => {
  const tracks = liveTracks();
  const of = (kind: "audio" | "video") => tracks.find((t) => t.kind === kind) ?? null;
  const id = (t: MediaStreamTrack | null) => (t && typeof t.getSettings === "function" ? (t.getSettings().deviceId ?? null) : null);
  const cam = of("video");
  const mic = of("audio");
  return {
    menu: devices !== null,
    setup: setupMode,
    chosen: devices,
    camera: cam?.label ?? null,
    cameraId: id(cam),
    microphone: mic?.label ?? null,
    microphoneId: id(mic),
    state: deviceState,
    fallback: fallbackKinds(),
    note: deviceNote.textContent ?? "",
  };
};

// Debug mode's video counts, while its panel shows
setInterval(() => {
  if (!ended && !$<HTMLElement>("debug").hidden) showVideoStats();
}, 1000);

// last: the host answers with `open`
post({ ev: "ready" });
