// The call window's webview media (TASK-084): one `RTCPeerConnection`, offer and answer gathered whole (no trickle ICE,
// each travels once over the DM). Runs in `call.html`, never in the page: its sandboxed iframe has no `getUserMedia`.
import { changedInputs, openCapture, type CallDevices, type DeviceKind } from "./callDevices.ts";
import type { CallDescription, CallMediaKind } from "./calls.ts";

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }]; // spore's; no TURN
const GATHER_TIMEOUT_MS = 4000;
const LOST_TIMEOUT_MS = 15_000;
const FRAME_MAX_PX = 320;

/** Whether `sdp` takes video. The `rust` backend's offers and answers do not: that call is audio only. */
export const sdpHasVideo = (sdp: string): boolean => /^m=video [1-9]/m.test(sdp);

/** A call's video counts (`videoStats()`): chunks sent, frames decoded, key requests sent. No content. */
export type CallVideoStats = { sent: number; decoded: number; keyRequests: number };

export interface CallMediaDeps {
  /** The connection's state; "failed" also after 15 s of "disconnected": end the call then. */
  onState(state: RTCPeerConnectionState): void;
  /** The other side's audio and video (called once per track, with the same stream). */
  onRemoteStream(stream: MediaStream): void;
  /** TASK-106: the chosen device of `kind` could not be opened (at capture or a switch) or went away mid-call: the
   *  default is used now (the choice stays). Not called for a kind left at the default. */
  onDeviceFallback?(kind: DeviceKind): void;
}

/** TASK-106: the device choice the media opens (absent: the defaults). `setDevices` changes it later. */
export type CallMediaOptions = { devices?: CallDevices | null };

type TrackKind = "audio" | "video";
const DEVICE_OF: Readonly<Record<TrackKind, "audioIn" | "videoIn">> = { audio: "audioIn", video: "videoIn" };
const TRACK_OF: Readonly<Record<"audioIn" | "videoIn", TrackKind>> = { audioIn: "audio", videoIn: "video" };

/** `devices` without `kind`'s choice (that kind's default). */
export const withoutDevice = (devices: CallDevices, kind: DeviceKind): CallDevices => {
  const out = { ...devices };
  delete out[kind];
  return out;
};

/** Runs `fn`s one after another; a failure is logged and does not stop the next. */
export function serialQueue(tag: string): (fn: () => Promise<void>) => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  return (fn) =>
    (last = last.then(fn).catch((e) => {
      console.warn(`[Calls] ${tag}:`, e);
    }));
}

export function createCallMedia({ onState, onRemoteStream, onDeviceFallback }: CallMediaDeps, opts: CallMediaOptions = {}) {
  let pc: RTCPeerConnection | null = null;
  let local: MediaStream | null = null;
  let lost: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let muted = false;
  let cameraOff = false;
  let audioOnly = false;
  let devices: CallDevices = opts.devices ?? {};
  const queue = serialQueue("device switch");

  const fellBack = (kinds: readonly DeviceKind[]) => {
    if (!closed) for (const k of kinds) onDeviceFallback?.(k);
  };

  /** An unplugged device ends its track: that kind goes to the default, said only when it was a choice. */
  const watchTrack = (t: MediaStreamTrack) => {
    t.addEventListener?.("ended", () => {
      if (closed || !local?.getTracks().includes(t)) return;
      void queue(() => switchTrack(t.kind as TrackKind, true));
    });
  };

  /** Opens the device for `kind` (the choice, or the default after an unplug), puts it on that kind's sender (prepared
   *  or not: `replaceTrack`, no renegotiation), then stops the old track. Toggles kept; no camera in a voice-only call. */
  async function switchTrack(kind: TrackKind, toDefault: boolean): Promise<void> {
    const old = local?.getTracks().find((t) => t.kind === kind);
    if (closed || !local || !old || (kind === "video" && audioOnly)) return;
    const k = DEVICE_OF[kind];
    const { stream, fallback } = await openCapture(navigator.mediaDevices, { [kind]: true, devices: toDefault ? withoutDevice(devices, k) : devices });
    const track = stream.getTracks().find((t) => t.kind === kind);
    const drop = () => stream.getTracks().forEach((t) => t.stop());
    if (closed || !local || !track || !local.getTracks().includes(old)) return drop();
    const sender =
      senders?.[kind] ??
      pc?.getSenders().find((s) => s.track === old) ??
      pc?.getTransceivers().find((t) => t.receiver.track?.kind === kind)?.sender;
    await sender?.replaceTrack(track);
    if (closed || !local) return drop();
    old.stop();
    local.removeTrack(old);
    local.addTrack(track);
    applyToggles();
    watchTrack(track);
    fellBack(toDefault ? (devices[k] ? [k] : []) : fallback);
  }

  const applyToggles = () => {
    for (const t of local?.getAudioTracks() ?? []) t.enabled = !muted;
    for (const t of local?.getVideoTracks() ?? []) t.enabled = !cameraOff;
  };

  const alive = () => {
    if (closed) throw new Error("The call has ended");
  };

  /** A new connection, its events wired. */
  function connection(): RTCPeerConnection {
    const p = (pc = new RTCPeerConnection({ iceServers: ICE_SERVERS }));
    p.ontrack = (e) => onRemoteStream(e.streams[0] ?? new MediaStream([e.track]));
    p.onconnectionstatechange = () => {
      clearTimeout(lost);
      if (p.connectionState === "disconnected") lost = setTimeout(() => onState("failed"), LOST_TIMEOUT_MS);
      onState(p.connectionState);
    };
    return p;
  }

  /** The microphone (and camera) on. */
  async function open(media: CallMediaKind): Promise<MediaStream> {
    alive();
    const used = devices;
    const { stream, fallback } = await openCapture(navigator.mediaDevices, { audio: true, video: media === "video", devices: used });
    if (closed) stream.getTracks().forEach((t) => t.stop()); // hung up while the devices were opening
    alive();
    local = stream;
    applyToggles();
    stream.getTracks().forEach(watchTrack);
    fellBack(fallback);
    // chosen again while the devices were opening
    for (const k of changedInputs(used, devices)) void queue(() => switchTrack(TRACK_OF[k], false));
    return stream;
  }

  /** Microphone (and camera) on, in a new connection. */
  async function capture(media: CallMediaKind): Promise<RTCPeerConnection> {
    const stream = await open(media);
    const p = connection();
    for (const t of stream.getTracks()) p.addTrack(t, stream);
    return p;
  }

  /** `prepare`'s senders, filled at `accept`; null when the call was not prepared. */
  let senders: Partial<Record<CallMediaKind, RTCRtpSender>> | null = null;
  let prepared: CallMediaKind = "audio";

  async function describe(p: RTCPeerConnection, desc: RTCSessionDescriptionInit): Promise<CallDescription> {
    await p.setLocalDescription(desc);
    if (p.iceGatheringState !== "complete")
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, GATHER_TIMEOUT_MS);
        p.addEventListener("icegatheringstatechange", () => {
          if (p.iceGatheringState !== "complete") return;
          clearTimeout(timer);
          resolve();
        });
      });
    alive();
    return { sdp: p.localDescription!.sdp };
  }

  return {
    async offer(media: CallMediaKind): Promise<CallDescription> {
      const p = await capture(media);
      return describe(p, await p.createOffer());
    },
    /** The callee's side: call it only after Accept, it turns the devices on. */
    async answer(media: CallMediaKind, offer: CallDescription): Promise<CallDescription> {
      if (!offer.sdp) throw new Error("The call has no offer");
      audioOnly = media === "video" && !sdpHasVideo(offer.sdp);
      const p = await capture(audioOnly ? "audio" : media);
      await p.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      return describe(p, await p.createAnswer());
    },
    /** A dual call's leg (TASK-095): the offer without opening any device. One sendrecv transceiver per kind on one empty
     *  stream (the other side gets a single stream); `accept` opens the devices, if this leg is the chosen one. */
    async prepare(media: CallMediaKind): Promise<CallDescription> {
      alive();
      const p = connection();
      const stream = new MediaStream();
      prepared = media;
      senders = {};
      for (const kind of media === "video" ? (["audio", "video"] as const) : (["audio"] as const))
        senders[kind] = p.addTransceiver(kind, { direction: "sendrecv", streams: [stream] }).sender;
      return describe(p, await p.createOffer());
    },
    /** `media` is the callee's (libp2p's audio downgrade); this backend reads the answer's SDP instead. */
    async accept(answer: CallDescription & { media?: CallMediaKind }): Promise<void> {
      if (!pc || !answer.sdp) throw new Error("The call has no answer");
      await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
      if (senders) {
        // prepared: the devices open only now, and only what the answer takes
        const video = prepared === "video" && answer.media !== "audio" && sdpHasVideo(answer.sdp);
        audioOnly = prepared === "video" && !video;
        const stream = await open(video ? "video" : "audio");
        for (const t of stream.getTracks()) await senders[t.kind as CallMediaKind]?.replaceTrack(t);
        return;
      }
      // my video was refused: no reason to keep the camera on
      if (!sdpHasVideo(answer.sdp))
        for (const t of local?.getVideoTracks() ?? []) {
          audioOnly = true;
          t.stop();
          local!.removeTrack(t);
        }
    },
    setMuted(on: boolean): void {
      muted = on;
      applyToggles();
    },
    setCameraOff(on: boolean): void {
      cameraOff = on;
      applyToggles();
    },
    /** TASK-106: a new device choice. Before capture it is stored (capture opens it); live, each changed input kind is
     *  switched (`replaceTrack`). Resolves when done; never rejects (a failed switch keeps the old device). */
    setDevices(d: CallDevices): Promise<void> {
      const changed = changedInputs(devices, d);
      devices = d;
      if (!local || closed) return Promise.resolve();
      return Promise.all(changed.map((k) => queue(() => switchTrack(TRACK_OF[k], false)))).then(() => {});
    },
    get localStream(): MediaStream | null {
      return local;
    },
    /** A video call that turned out to be voice only: say so. Known after `answer` or `accept`. */
    get audioOnly(): boolean {
      return audioOnly;
    },
    /** WebRTC keeps its counts in `getStats()`; only the libp2p backend counts here. */
    videoStats(): CallVideoStats | null {
      return null;
    },
    /** Hang up and release the microphone and camera. The promise (TASK-103: what the call window waits for before
     *  it is destroyed) resolves at once here, since `pc.close()` is synchronous; libp2p's waits for its rtc-node
     *  session. Never rejects. */
    close(): Promise<void> {
      closed = true;
      clearTimeout(lost);
      local?.getTracks().forEach((t) => t.stop());
      local = null;
      pc?.close();
      pc = null;
      return Promise.resolve();
    },
  };
}

/** What `createCallLibp2p` (`callLibp2p.ts`) also is. */
export type CallMedia = ReturnType<typeof createCallMedia>;

/** The current frame of `video` as a base64 JPEG (no `data:` prefix), at most 320 px; null before it has a picture. */
export async function sampleFrame(video: HTMLVideoElement): Promise<string | null> {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) return null;
  const scale = Math.min(1, FRAME_MAX_PX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.7).split(",")[1] || null;
}
