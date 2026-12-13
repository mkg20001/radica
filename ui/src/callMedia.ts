// The call window's webview media (TASK-084): one `RTCPeerConnection`, offer and answer gathered whole (no trickle ICE,
// each travels once over the DM). Runs in `call.html`, never in the page: its sandboxed iframe has no `getUserMedia`.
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
}

export function createCallMedia({ onState, onRemoteStream }: CallMediaDeps) {
  let pc: RTCPeerConnection | null = null;
  let local: MediaStream | null = null;
  let lost: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let muted = false;
  let cameraOff = false;
  let audioOnly = false;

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
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: media === "video" });
    if (closed) stream.getTracks().forEach((t) => t.stop()); // hung up while the devices were opening
    alive();
    local = stream;
    applyToggles();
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
    /** Hang up and release the microphone and camera. */
    close(): void {
      closed = true;
      clearTimeout(lost);
      local?.getTracks().forEach((t) => t.stop());
      local = null;
      pc?.close();
      pc = null;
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
