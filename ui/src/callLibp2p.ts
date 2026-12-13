// The libp2p backend's media (TASK-084), behind the same interface as `callMedia.ts`: WebCodecs VP8 and Opus over two
// rtc-node channels each way, framed as in libp2p-rtc's examples/call/media.js. Runs in the call window on Windows (on
// Linux and macOS the host's native engine, `call_libp2p.rs`, carries audio only with the same audio wire). Each side
// sends on the channels it opens and plays the ones the other opens, all with `live` framing (rtc-node drops old frames
// rather than queue them while the peer is behind). Codecs are fixed, so the example's config message is neither sent
// nor read.
import type { CallMedia, CallMediaDeps } from "./callMedia.ts";
import type { CallDescription, CallMediaKind, P2pInfo } from "./calls.ts";
import { RtcNode, type Framing, type RtcChannel } from "./rtcNode.ts";

export const VIDEO_PROTOCOL = "/radica/call/video/1";
export const AUDIO_PROTOCOL = "/radica/call/audio/1";
const VIDEO = { codec: "vp8", framerate: 20, bitrate: 600_000, keyEvery: 40 };
/** The largest picture element capture sends; the camera is asked for this size too. */
export const FRAME_MAX = { width: 640, height: 360 };
const FRAME_MS = 1000 / VIDEO.framerate;
const PLAY_TIMEOUT_MS = 5000;
const AUDIO_BITRATE = 32_000;
const MAX_CHUNK_BYTES = 512 * 1024;
const MAX_HELD_CHANNELS = 8;
const LOST_TIMEOUT_MS = 15_000;
const RETRY_MS = 2000;
/** Every call channel, both ways (contract 7 of TASK-092). */
export const CALL_FRAMING: Framing = "live";

declare class MediaStreamTrackProcessor<T> {
  constructor(init: { track: MediaStreamTrack });
  readonly readable: ReadableStream<T>;
}

export type Chunk = { type: "key" | "delta"; timestamp: number; data: Uint8Array };

/** `1` key or `2` delta, the f64 timestamp, the encoded data. */
export function packChunk(chunk: { type: "key" | "delta"; timestamp: number; byteLength: number; copyTo(into: Uint8Array): void }): Uint8Array {
  const bytes = new Uint8Array(9 + chunk.byteLength);
  bytes[0] = chunk.type === "key" ? 1 : 2;
  new DataView(bytes.buffer).setFloat64(1, chunk.timestamp);
  chunk.copyTo(bytes.subarray(9));
  return bytes;
}

/** A chunk from a peer's message, or null: wrong type, empty, oversized or with no usable timestamp. */
export function parseChunk(bytes: Uint8Array): Chunk | null {
  if (bytes.length <= 9 || bytes.length > MAX_CHUNK_BYTES || (bytes[0] !== 1 && bytes[0] !== 2)) return null;
  const timestamp = new DataView(bytes.buffer, bytes.byteOffset).getFloat64(1);
  if (!Number.isSafeInteger(Math.trunc(timestamp))) return null;
  return { type: bytes[0] === 1 ? "key" : "delta", timestamp, data: bytes.subarray(9) };
}

/** Lets through only channels of the PeerId named in the sealed signal. Until that is known (the caller waits for the
 *  answer, and the callee's channels may arrive first) they are held, unread. */
export function createPeerGate<C extends { peer: string; reset(): void }>(accept: (channel: C) => void) {
  let peer = "";
  const held: C[] = [];
  const offer = (channel: C): void => {
    if (peer && channel.peer === peer) accept(channel);
    else if (!peer && held.length < MAX_HELD_CHANNELS) held.push(channel);
    else channel.reset();
  };
  return {
    offer,
    verify(peerId: string): void {
      peer = peerId;
      held.splice(0).forEach(offer);
    },
  };
}

type Kind = "audio" | "video";

/** The size element capture draws a `w`x`h` camera picture at: fit in 640x360, aspect kept, never enlarged, both sides
 *  even (VP8 encoders want that) and at least 2; null before the element has a picture. Pure. */
export function fitFrame(w: number, h: number): { width: number; height: number } | null {
  if (!(w > 0 && h > 0)) return null;
  const scale = Math.min(1, FRAME_MAX.width / w, FRAME_MAX.height / h);
  const even = (x: number) => Math.max(2, 2 * Math.floor((x * scale) / 2));
  return { width: even(w), height: even(h) };
}

/** Element capture's pacing: after grab `n` (counted from 1) of a loop that started at `t0`, the next grab's number and
 *  how long to wait for it (ms). Slots already missed (a throttled timer) are skipped, not caught up. Pure. */
export function nextGrab(t0: number, n: number, now: number): { n: number; delay: number } {
  let next = n + 1;
  if (t0 + next * FRAME_MS < now) next = Math.floor((now - t0) / FRAME_MS) + 1;
  return { n: next, delay: Math.max(0, t0 + next * FRAME_MS - now) };
}

/** `p`, or a rejection named `name` after `ms`. */
function within<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${name} timed out`), { name })), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Whether this webview reads track frames itself (Chromium: WebView2); else element capture (WebKit). */
const hasTrackProcessor = (): boolean => typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === "function";

/** How to reach rtc-node: the host's `open` fields `node`, `nodeToken` and `nodeLocal`. */
export type CallNodeAccess = { url: string; token?: string; local?: boolean };

export interface CallLibp2pHooks {
  /** A local node asks its user to approve Radica: open `ui` (the host does, in the system browser). */
  onApproval?(ui: string): void;
  /** The local node's grant for this window: a new token to keep, or null to forget the stored one (refused). */
  onToken?(token: string | null): void;
}

export interface CallLibp2pOptions {
  /** The call window's own preview (`#call-local`, already in the DOM). Without `MediaStreamTrackProcessor` (WebKit) the
   *  camera plays in it and frames are drawn from it on a timer; the module sets its `srcObject` then. */
  preview?: HTMLVideoElement;
}

export function createCallLibp2p(
  access: CallNodeAccess,
  { onState, onRemoteStream }: CallMediaDeps,
  hooks: CallLibp2pHooks = {},
  opts: CallLibp2pOptions = {},
): CallMedia {
  let node: RtcNode | null = null;
  let local: MediaStream | null = null;
  let audio: { ctx: AudioContext; out: MediaStreamAudioDestinationNode } | null = null;
  let kind: CallMediaKind = "audio";
  let closed = false;
  let muted = false;
  let cameraOff = false;
  let audioOnly = false; // a video call the callee took as voice only
  let prepared = false; // `prepare`d: no device opened before `accept`
  let videoEncoder: VideoEncoder | null = null;
  let needKey = true; // our video: the next chunk sent must be a keyframe
  let lostTimer: ReturnType<typeof setTimeout> | undefined;
  const sending: Partial<Record<Kind, RtcChannel>> = {};
  const receiving: Partial<Record<Kind, RtcChannel>> = {};
  const codecs = new Set<{ state: CodecState; close(): void }>();
  const remote = new MediaStream();

  const alive = () => {
    if (closed) throw new Error("The call has ended");
  };
  const fail = (e: unknown) => {
    if (closed) return;
    console.warn("[Calls] libp2p media:", e);
    onState("failed");
  };
  const lost = () => {
    if (closed || lostTimer) return;
    onState("disconnected");
    lostTimer = setTimeout(() => onState("failed"), LOST_TIMEOUT_MS);
  };
  const connected = () => {
    clearTimeout(lostTimer);
    lostTimer = undefined;
    onState("connected");
  };
  const watch = (channel: RtcChannel, current: () => boolean) => {
    for (const event of ["stalled", "eof", "closed"]) channel.addEventListener(event, () => current() && lost());
    channel.addEventListener("resumed", () => current() && connected());
  };
  const keep = <T extends { state: CodecState; close(): void }>(codec: T): T => {
    codecs.add(codec);
    return codec;
  };

  /** Our video encoder (made once, configured for `width`x`height`; a new size reconfigures it and asks a keyframe). */
  let encodedSize = "";
  function videoEncoderFor(width: number, height: number): VideoEncoder {
    if (!videoEncoder)
      videoEncoder = keep(
        new VideoEncoder({
          output: (c) => {
            if (!sending.video || (needKey && c.type !== "key")) return;
            needKey = !sending.video.send(packChunk(c)); // no credit: the other side is behind
          },
          error: fail,
        }),
      );
    if (encodedSize !== `${width}x${height}`) {
      if (encodedSize) needKey = true;
      encodedSize = `${width}x${height}`;
      videoEncoder.configure({ codec: VIDEO.codec, width, height, bitrate: VIDEO.bitrate, framerate: VIDEO.framerate, latencyMode: "realtime" });
    }
    return videoEncoder;
  }

  const applyToggles = () => {
    for (const t of local?.getAudioTracks() ?? []) t.enabled = !muted;
    for (const t of local?.getVideoTracks() ?? []) t.enabled = !cameraOff;
  };

  async function capture(media: CallMediaKind): Promise<void> {
    alive();
    kind = media;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1 },
      video: media === "video" ? { ...FRAME_MAX, frameRate: VIDEO.framerate } : false,
    });
    if (closed) stream.getTracks().forEach((t) => t.stop()); // hung up while the devices were opening
    alive();
    local = stream;
    applyToggles();
    const ctx = new AudioContext({ sampleRate: 48_000 });
    void ctx.resume();
    audio = { ctx, out: ctx.createMediaStreamDestination() };
    remote.addTrack(audio.out.stream.getAudioTracks()[0]);
    const element = !hasTrackProcessor() && stream.getVideoTracks().length > 0;
    if (element) await showPreview(stream);
    for (const track of stream.getTracks()) void (element && track.kind === "video" ? grabFrames(track) : encode(track)).catch(fail);
  }

  /** Element capture: the camera plays in the preview (it must be in the DOM before `srcObject`, or `play()` hangs). */
  async function showPreview(stream: MediaStream): Promise<void> {
    const preview = opts.preview;
    if (!preview) throw Object.assign(new Error("No preview element to capture the camera from"), { name: "NotReadableError" });
    preview.muted = true;
    preview.srcObject = stream;
    await within(preview.play(), PLAY_TIMEOUT_MS, "PlayTimeout");
    alive();
  }

  /** Element capture: draws the preview into a canvas every 50 ms (paced against the start, not a drifting interval) and
   *  encodes that, until the track ends, video is dropped or the call ends. Camera off: the track is disabled, the
   *  preview turns black and black frames go out, as on Windows. */
  async function grabFrames(track: MediaStreamTrack): Promise<void> {
    const preview = opts.preview!;
    const canvas = document.createElement("canvas");
    const paint = canvas.getContext("2d");
    if (!paint) throw new Error("No 2D canvas for the camera");
    const t0 = performance.now();
    let frames = 0;
    let n = 0;
    const grab = () => {
      if (preview.readyState < 2) return; // no picture yet
      const size = fitFrame(preview.videoWidth, preview.videoHeight);
      if (!size) return;
      if (canvas.width !== size.width || canvas.height !== size.height) Object.assign(canvas, size);
      paint.drawImage(preview, 0, 0, size.width, size.height);
      const encoder = videoEncoderFor(size.width, size.height);
      if (encoder.encodeQueueSize > 2) return;
      const frame = new VideoFrame(canvas, { timestamp: Math.round((performance.now() - t0) * 1000) });
      try {
        encoder.encode(frame, { keyFrame: needKey || frames++ % VIDEO.keyEvery === 0 });
      } finally {
        frame.close();
      }
    };
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (closed || kind !== "video" || track.readyState === "ended") return resolve();
        try {
          grab();
        } catch (e) {
          return reject(e);
        }
        const next = nextGrab(t0, n, performance.now());
        n = next.n;
        setTimeout(tick, next.delay);
      };
      tick();
    });
  }

  /** Encodes one local track onto the channel we opened for it, until the track stops. */
  async function encode(track: MediaStreamTrack): Promise<void> {
    const reader = new MediaStreamTrackProcessor<any>({ track }).readable.getReader();
    let audioEncoder: AudioEncoder | null = null;
    let frames = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      try {
        if (closed || (track.kind === "video" && kind !== "video")) return void reader.cancel().catch(() => {});
        if (track.kind === "audio") {
          if (!audioEncoder) {
            audioEncoder = keep(new AudioEncoder({ output: (c) => void sending.audio?.send(packChunk(c)), error: fail }));
            audioEncoder.configure({ codec: "opus", sampleRate: value.sampleRate, numberOfChannels: value.numberOfChannels, bitrate: AUDIO_BITRATE });
          }
          audioEncoder.encode(value);
        } else {
          // configured from the first frame's size, as before element capture (WebView2's camera keeps it)
          const encoder = videoEncoder ?? videoEncoderFor(value.displayWidth, value.displayHeight);
          if (encoder.encodeQueueSize <= 2) encoder.encode(value, { keyFrame: needKey || frames++ % VIDEO.keyEvery === 0 });
        }
      } finally {
        value.close();
      }
    }
  }

  /** The other side's audio, with a small jitter buffer (media.js). */
  function audioSink(): (chunk: Chunk) => void {
    const { ctx, out } = audio!;
    let next = 0;
    const decoder = keep(
      new AudioDecoder({
        output: (data) => {
          const buffer = ctx.createBuffer(1, data.numberOfFrames, data.sampleRate);
          data.copyTo(buffer.getChannelData(0), { planeIndex: 0, format: "f32-planar" });
          data.close();
          // behind (a gap): restart 60 ms ahead; far ahead (a burst): drop, to keep latency low
          if (next < ctx.currentTime) next = ctx.currentTime + 0.06;
          if (next > ctx.currentTime + 0.3) return;
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(out);
          source.start(next);
          next += buffer.duration;
        },
        error: fail,
      }),
    );
    decoder.configure({ codec: "opus", sampleRate: 48_000, numberOfChannels: 1 });
    return (c) => {
      if (decoder.state === "configured") decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: c.timestamp, data: c.data }));
    };
  }

  /** The other side's video, drawn on a canvas that feeds `remote`. */
  function videoSink(): (chunk: Chunk) => void {
    const canvas = document.createElement("canvas");
    const paint = canvas.getContext("2d")!;
    let shown = false;
    let wantKey = true;
    const fresh = () => {
      const d = keep(
        new VideoDecoder({
          output: (frame) => {
            const scale = Math.min(1, 640 / Math.max(frame.displayWidth, frame.displayHeight));
            const w = Math.max(1, Math.round(frame.displayWidth * scale));
            const h = Math.max(1, Math.round(frame.displayHeight * scale));
            if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
            // the track exists only from the first real picture: a blank one would pass the filter and unblur
            const first = !shown && !closed;
            if (first) remote.addTrack(canvas.captureStream().getVideoTracks()[0]);
            paint.drawImage(frame, 0, 0, w, h);
            frame.close();
            if (first) {
              shown = true;
              onRemoteStream(remote);
            }
          },
          error: (e) => console.warn("[Calls] video decoder:", e),
        }),
      );
      d.configure({ codec: VIDEO.codec, optimizeForLatency: true });
      return d;
    };
    let decoder = fresh();
    return (c) => {
      if (decoder.state === "closed") {
        decoder = fresh(); // after an error: start over at the next keyframe
        wantKey = true;
      }
      // falling behind: skip to the next keyframe rather than show old video
      if (c.type !== "key" && (wantKey || decoder.decodeQueueSize > 10)) {
        wantKey = true;
        return;
      }
      wantKey = false;
      try {
        decoder.decode(new EncodedVideoChunk(c));
      } catch {
        wantKey = true;
      }
    };
  }

  const gate = createPeerGate<RtcChannel>((channel) => {
    const k: Kind = channel.protocol === VIDEO_PROTOCOL ? "video" : "audio";
    if (closed || channel.closed || !audio || (k === "video" && kind !== "video")) return channel.reset();
    receiving[k]?.reset();
    receiving[k] = channel;
    const play = k === "video" ? videoSink() : audioSink();
    channel.addEventListener("message", (e) => {
      const chunk = receiving[k] === channel && !closed ? parseChunk((e as CustomEvent<Uint8Array>).detail) : null;
      if (chunk) play(chunk);
    });
    watch(channel, () => receiving[k] === channel);
    onRemoteStream(remote);
    connected();
  });

  async function connect(): Promise<CallDescription> {
    const n = await RtcNode.connect(access.url, {
      token: access.token || undefined,
      statusScope: false,
      // only a local node asks its user; the built-in one knows our token
      onPermission: access.local
        ? (ui) => {
            if (access.token) hooks.onToken?.(null); // a challenge means the stored grant is no good
            if (!closed) hooks.onApproval?.(ui);
          }
        : undefined,
    });
    if (access.local && n.token) hooks.onToken?.(n.token);
    if (closed) n.close();
    alive();
    node = n;
    n.addEventListener("close", () => fail("the connection to rtc-node closed"));
    await n.register(VIDEO_PROTOCOL, gate.offer, { framing: CALL_FRAMING });
    await n.register(AUDIO_PROTOCOL, gate.offer, { framing: CALL_FRAMING });
    return { p2p: { peerId: n.peerId, hint: n.hint } };
  }

  /** The callee took our video call as voice only: camera off and out, no video sent or played. */
  function downgrade(): void {
    if (kind !== "video") return;
    kind = "audio";
    audioOnly = true;
    if (videoEncoder && videoEncoder.state !== "closed") videoEncoder.close();
    if (videoEncoder) codecs.delete(videoEncoder);
    videoEncoder = null;
    encodedSize = "";
    for (const t of local?.getVideoTracks() ?? []) {
      t.stop();
      local!.removeTrack(t);
    }
    sending.video?.reset();
    delete sending.video;
    receiving.video?.reset();
    delete receiving.video;
  }

  /** Opens our sending channels to `peer`, retrying until it works or the call ends. */
  function openTo({ peerId, hint }: P2pInfo): void {
    for (const k of (kind === "video" ? ["audio", "video"] : ["audio"]) as Kind[]) {
      void (async () => {
        let h = hint;
        while (!closed) {
          try {
            const channel = await node!.open(peerId, k === "video" ? VIDEO_PROTOCOL : AUDIO_PROTOCOL, { hint: h, framing: CALL_FRAMING });
            if (closed || (k === "video" && kind !== "video")) return channel.reset();
            sending[k] = channel;
            if (k === "video") needKey = true;
            return watch(channel, () => sending[k] === channel);
          } catch (e) {
            console.warn("[Calls] libp2p open:", e);
            h = ""; // a stale or refused hint: let the node look the peer up
            await new Promise((r) => setTimeout(r, RETRY_MS));
          }
        }
      })();
    }
  }

  return {
    async offer(media: CallMediaKind): Promise<CallDescription> {
      await capture(media);
      return connect();
    },
    /** A dual call's leg (TASK-095): connects and registers, no device opened; `accept` opens them if this leg is the
     *  chosen one. */
    async prepare(media: CallMediaKind): Promise<CallDescription> {
      kind = media;
      prepared = true;
      return connect();
    },
    /** Call only after Accept: it turns the devices on. */
    async answer(media: CallMediaKind, offer: CallDescription): Promise<CallDescription> {
      if (!offer.p2p) throw new Error("The call has no offer");
      await capture(media);
      const mine = await connect();
      gate.verify(offer.p2p.peerId);
      openTo(offer.p2p);
      return mine;
    },
    /** `media: "audio"`: the callee took our video call as voice only. */
    async accept(answer: CallDescription & { media?: CallMediaKind }): Promise<void> {
      if (!node || !answer.p2p) throw new Error("The call has no answer");
      if (prepared && !local) {
        // prepared: the devices open only now, and no camera for a call taken as voice only
        if (answer.media === "audio" && kind === "video") audioOnly = true;
        await capture(answer.media === "audio" ? "audio" : kind);
      } else if (answer.media === "audio") downgrade();
      gate.verify(answer.p2p.peerId);
      openTo(answer.p2p);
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
    /** A video call that turned out to be voice only. Known after `accept`. */
    get audioOnly(): boolean {
      return audioOnly;
    },
    close(): void {
      closed = true;
      clearTimeout(lostTimer);
      local?.getTracks().forEach((t) => t.stop());
      local = null;
      for (const c of codecs) if (c.state !== "closed") c.close();
      codecs.clear();
      videoEncoder = null;
      for (const channel of [...Object.values(sending), ...Object.values(receiving)]) channel.reset();
      node?.close();
      node = null;
      void audio?.ctx.close();
      audio = null;
    },
  };
}
