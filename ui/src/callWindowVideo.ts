// Window video (TASK-096). On Linux and macOS a libp2p video call keeps its audio in the host's native engine
// (`call_libp2p.rs`) and carries its video here, in the call window: a video-only `createCallLibp2p` (WebCodecs VP8,
// wire-identical to Windows) on the window's own rtc-node v3 session, which registers and opens only
// `/radica/call/video/1` (one node, one PeerId: the peer reaches this session with the PeerId of the sealed signal).
// Before the engine's offer (caller) or answer (callee) reaches the page, the window posts its **video verdict**
// `{ev: "video", ok}` once per call: codecs supported and the session registered within 4 s. The host holds that offer
// or answer for it and marks it voice (`media: "audio"`) when it is no. A camera that fails later leaves the call
// receive-only, not voice. Imports only types (and `callLegs.ts`'s pure `nodeAccess`): the media factory and the
// detection come in through deps, so `ui/tests` drives it with fakes.
import type { CallDevices, DeviceKind } from "./callDevices.ts";
import { nodeAccess } from "./callLegs.ts";
import type { CallNodeAccess, CallVideoError } from "./callLibp2p.ts";
import type { CallMedia, CallMediaDeps, CallVideoStats } from "./callMedia.ts";
import type { CallDescription, CallMediaKind, CallTransport, WindowOpen } from "./calls.ts";

/** Without a registered session this long after detection began, the verdict is no (a local node's first approval
 *  takes longer: that call is voice, the next one has the grant). */
export const VERDICT_TIMEOUT_MS = 4000;

const noop = () => {};

/** The window-video leg of an `open`. `role`: a caller (single or dual) starts at once, a callee at Accept, an enabling
 *  callee at its "Enable libp2p and answer" click. `access`: the window's node access, or null until `op: "node"`. */
export type WindowVideoLeg = { role: "caller" | "callee" | "enable"; access: CallNodeAccess | null };

/** The window-video leg of `open`, or null: a video call whose libp2p leg (the open itself, or a dual caller's `also`)
 *  is carried by the host (`hostMedia`) with `windowVideo`. Pure. */
export function windowVideoLeg(open: WindowOpen): WindowVideoLeg | null {
  if (open.media !== "video") return null;
  const leg = open.role === "caller" && open.also ? open.also : open;
  if (leg.backend !== "libp2p" || !leg.hostMedia || !leg.windowVideo) return null;
  return { role: open.role === "caller" ? "caller" : open.enable ? "enable" : "callee", access: nodeAccess(leg) };
}

/** Why the window shows less video. `voice`: the verdict was no, the call is voice only (both sides). `camera`: our
 *  camera (or encoder) failed: receive-only, we still see them. `video`: video stopped mid-call (session gone, accept
 *  failed); the call goes on. */
export type WindowVideoUnavailable = "voice" | "camera" | "video";

export interface WindowVideoDeps {
  /** The video-only libp2p media: `createCallLibp2p(access, d, { ...nodeHooks, onVideoError: d.onVideoError },
   *  { audio: false, preview: local })`. */
  media(access: CallNodeAccess, deps: CallMediaDeps & { onVideoError(reason: CallVideoError): void }): CallMedia;
  /** `detectCallVideo()`. */
  detect(): Promise<boolean>;
  /** Window -> host (`cw:`); the window adds `v` and `call`. */
  post(msg: Record<string, unknown>): void;
  /** The other side's video, from its first picture (for `#call-remote`). */
  onRemoteStream(stream: MediaStream): void;
  /** Our camera, once it plays (already in `#call-local` on WebKit: do not reassign it). */
  onLocalStream(stream: MediaStream): void;
  onUnavailable(reason: WindowVideoUnavailable): void;
  /** TASK-106: the chosen camera could not be opened or went away: the default is used (the window's notice). */
  onDeviceFallback?(kind: DeviceKind): void;
}

export function createWindowVideo(open: WindowOpen, deps: WindowVideoDeps) {
  const leg = windowVideoLeg(open);
  let access = leg?.access ?? null;
  let media: CallMedia | null = null;
  /** null until posted. */
  let verdict: boolean | null = null;
  /** A caller starts at once; a callee at Accept, an enabling callee at its click. */
  let wanted = leg?.role === "caller";
  let started = false;
  let closed = false;
  let cameraOff = false;
  /** TASK-106: a choice made in the window before the media exists (null: none; the factory's own applies). */
  let devices: CallDevices | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The caller's answer from the host, if it comes before the verdict. */
  let answered: (CallDescription & { media?: CallMediaKind }) | null = null;
  let going = false;
  /** TASK-103: the media's close once asked (settled on a failure too), for `close()` to wait on. */
  let releasing: Promise<void> | null = null;

  /** Closes the media (if any) and keeps its close; the caller clears `media`. */
  function closeMedia(m: CallMedia | null): void {
    if (m) releasing = Promise.resolve(m.close()).then(noop, noop);
  }

  const mediaDeps = {
    onState() {}, // the host reports the call's connection
    onRemoteStream(stream: MediaStream) {
      if (!closed) deps.onRemoteStream(stream);
    },
    onDeviceFallback(kind: DeviceKind) {
      if (!closed) deps.onDeviceFallback?.(kind);
    },
    onVideoError(reason: CallVideoError) {
      if (closed || verdict !== true) return; // before the verdict a failure is the verdict's
      if (reason !== "node") return deps.onUnavailable("camera");
      media = null;
      deps.onUnavailable("video");
    },
  };

  /** Detect, then the session (no device): the verdict. */
  function begin(): void {
    if (!leg || !wanted || !access || started || closed) return;
    started = true;
    const at = access;
    timer = setTimeout(() => decide(false), VERDICT_TIMEOUT_MS);
    deps.detect().then(
      (ok) => {
        if (!ok) return decide(false);
        if (closed || verdict !== null) return;
        const m = (media = deps.media(at, mediaDeps));
        m.setCameraOff(cameraOff);
        if (devices) void m.setDevices(devices); // before capture: stored, the camera opens with it
        m.prepare("video").then(
          () => decide(true),
          (e) => {
            console.warn("[Calls] window video:", e);
            decide(false);
          },
        );
      },
      () => decide(false),
    );
  }

  /** Posts the verdict, once: after a no nothing more starts. */
  function decide(ok: boolean): void {
    if (closed || verdict !== null) return;
    verdict = ok;
    clearTimeout(timer);
    deps.post({ ev: "video", ok });
    if (!ok) {
      closeMedia(media);
      media = null;
      return deps.onUnavailable("voice");
    }
    go();
  }

  /** Verdict yes: the camera now (a caller at the host's answer, a callee at once: it already pressed Accept). */
  function go(): void {
    const m = media;
    if (!m || going || closed || verdict !== true) return;
    if (leg!.role === "caller" && !answered) return;
    going = true;
    const ready = leg!.role === "caller" ? m.accept(answered!) : m.answer("video", { p2p: open.p2p }).then(() => {});
    ready.then(
      () => {
        if (closed || media !== m) return;
        if (m.localStream) deps.onLocalStream(m.localStream);
      },
      (e) => {
        if (closed || media !== m) return;
        console.warn("[Calls] window video:", e);
        closeMedia(m);
        media = null;
        deps.onUnavailable("video");
      },
    );
  }

  /** Hang up: camera and session released. Resolves once the media's close settled (also one asked earlier, a
   *  failed one included; no media: at once); never rejects. A second call does not close the media again. */
  function close(): Promise<void> {
    closed = true;
    clearTimeout(timer);
    closeMedia(media);
    media = null;
    return releasing ?? Promise.resolve();
  }

  begin();

  return {
    /** The callee's Accept click (after the window posted `accept`). */
    accept(): void {
      if (leg?.role !== "callee") return;
      wanted = true;
      begin();
    },
    /** The enabling callee's "Enable libp2p and answer" click; its node access follows in `op: "node"`. */
    enable(): void {
      if (leg?.role !== "enable") return;
      wanted = true;
      begin();
    },
    /** The host's `op: "node"`: the window's node access, when `open` had none. */
    node(m: { node?: string; nodeToken?: string; nodeLocal?: true }): void {
      if (access || closed) return;
      access = nodeAccess(m);
      begin();
    },
    /** The host's `answer` (caller): libp2p taken as video opens the camera; WebRTC chosen or voice only: no window video. */
    answer(t: CallTransport, m: CallDescription & { media?: CallMediaKind }): void {
      if (leg?.role !== "caller" || closed || answered) return;
      if (t !== "libp2p" || m.media === "audio") return void close();
      answered = m;
      go();
    },
    /** The host's `op: "drop"`: the libp2p leg is out. */
    drop(t: CallTransport): void {
      if (t === "libp2p") void close();
    },
    /** Kept until the media exists, then applied. */
    setCameraOff(on: boolean): void {
      cameraOff = on;
      media?.setCameraOff(on);
    },
    /** TASK-106: kept until the media exists, then applied (a live camera switches; the microphone is the host's). */
    setDevices(d: CallDevices): Promise<void> {
      devices = d;
      return media ? media.setDevices(d) : Promise.resolve();
    },
    /** The verdict posted: true, false, or null not yet. */
    get verdict(): boolean | null {
      return verdict;
    },
    /** Our camera, once it plays. */
    get localStream(): MediaStream | null {
      return media?.localStream ?? null;
    },
    stats(): CallVideoStats | null {
      return media?.videoStats() ?? null;
    },
    /** Hang up: camera and session released; the promise settles when they are (never rejects). */
    close,
  };
}

export type WindowVideo = ReturnType<typeof createWindowVideo>;
