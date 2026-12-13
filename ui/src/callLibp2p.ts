// The libp2p backend's media (TASK-084), behind the same interface as `callMedia.ts`: WebCodecs VP8 and Opus over two
// rtc-node channels each way, framed as in libp2p-rtc's examples/call/media.js. Runs in the call window on Windows (on
// Linux and macOS the host's native engine, `call_libp2p.rs`, carries audio only with the same audio wire). Each side
// sends on the channels it opens and plays the ones the other opens, all with `live` framing (rtc-node drops old frames
// rather than queue them while the peer is behind). Codecs are fixed, so the example's config message is neither sent
// nor read.
import { changedInputs, openCapture, type CallDevices, type DeviceKind } from "./callDevices.ts";
import { serialQueue, withoutDevice, type CallMedia, type CallMediaDeps, type CallVideoStats } from "./callMedia.ts";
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
/** A video-only session whose protocol is still held (the previous call window's session not gone yet) tries again once. */
const TAKEN_RETRY_MS = 1000;
/** A **key request** (TASK-096): one byte `3` sent back on a video channel we receive, after the peer's node dropped
 *  messages (`gap`): the sender's next chunk is a keyframe. Old peers never read their sending channel and still send a
 *  key every 40 frames. Never a chunk (`parseChunk` wants more than 9 bytes). */
export const KEY_REQUEST = 3;
const KEY_REQUEST_MS = 1000;
const DETECT_TIMEOUT_MS = 2000;
/** What window video encodes: `detectCallVideo` asks for exactly this. */
const VIDEO_ENCODER_CONFIG = { codec: VIDEO.codec, ...FRAME_MAX, bitrate: VIDEO.bitrate, framerate: VIDEO.framerate, latencyMode: "realtime" } as const;
const VIDEO_DECODER_CONFIG = { codec: VIDEO.codec, optimizeForLatency: true } as const;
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

/** Whether this webview can do window video (TASK-096): WebCodecs VP8 encode (640x360, 600 kbps, 20 fps, realtime)
 *  and decode supported, `VideoFrame`, `canvas.captureStream()` and `getUserMedia` there. False on any doubt, and after
 *  2 s without an answer. The camera itself is checked only at capture (receive-only when it fails). */
export async function detectCallVideo(env: any = globalThis): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fn = (x: unknown) => typeof x === "function";
    if (!fn(env.VideoEncoder?.isConfigSupported) || !fn(env.VideoDecoder?.isConfigSupported) || !fn(env.VideoFrame)) return false;
    if (!fn(env.HTMLCanvasElement?.prototype?.captureStream) || !fn(env.navigator?.mediaDevices?.getUserMedia)) return false;
    const check = Promise.all([env.VideoEncoder.isConfigSupported(VIDEO_ENCODER_CONFIG), env.VideoDecoder.isConfigSupported(VIDEO_DECODER_CONFIG)]).then(
      ([e, d]) => e?.supported === true && d?.supported === true,
      () => false,
    );
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), DETECT_TIMEOUT_MS)));
    return await Promise.race([check, late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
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
  /** Video-only mode: video stopped or went receive-only, the call goes on. `camera`: no camera (missing, refused, busy,
   *  or its preview never played): receive-only. `encoder`: our encoder failed: receive-only. `node`: the session to
   *  rtc-node closed: no video either way. */
  onVideoError?(reason: CallVideoError): void;
}

export type CallVideoError = "camera" | "encoder" | "node";

export interface CallLibp2pOptions {
  /** The call window's own preview (`#call-local`, already in the DOM). Without `MediaStreamTrackProcessor` (WebKit) the
   *  camera plays in it and frames are drawn from it on a timer; the module sets its `srcObject` then. */
  preview?: HTMLVideoElement;
  /** false: **window video** (TASK-096, Linux/macOS): the host's native engine carries the audio, this one only video.
   *  Camera only (`getUserMedia({video})`), no `AudioContext`, registers, opens and takes only `/radica/call/video/1`,
   *  never calls `onState` (the host reports the call's connection), reports through `hooks.onVideoError`. */
  audio?: boolean;
  /** TASK-099: the device choice capture opens (absent: the defaults); `setDevices` changes it later. */
  devices?: CallDevices | null;
}

/** The camera constraints of both capture paths (the choice's `deviceId` is added to them). */
const CAMERA = { ...FRAME_MAX, frameRate: VIDEO.framerate };
const MICROPHONE = { channelCount: 1 };

export function createCallLibp2p(
  access: CallNodeAccess,
  { onState, onRemoteStream, onDeviceFallback }: CallMediaDeps,
  hooks: CallLibp2pHooks = {},
  opts: CallLibp2pOptions = {},
): CallMedia {
  let node: RtcNode | null = null;
  let local: MediaStream | null = null;
  let audio: { ctx: AudioContext; out: MediaStreamAudioDestinationNode } | null = null;
  let kind: CallMediaKind = "audio";
  let closed = false;
  /** `release`'s promise, once released; `late`: the close of a session that connected after the hang-up. */
  let released: Promise<void> | null = null;
  let late: Promise<void> | null = null;
  const noop = () => {};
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
  const videoOnly = opts.audio === false;
  let receiveOnly = false; // video-only: no camera (or no encoder), we still see them
  let connecting: Promise<CallDescription> | null = null;
  const stats: CallVideoStats = { sent: 0, decoded: 0, keyRequests: 0 };
  let devices: CallDevices = opts.devices ?? {};
  /** The track each kind's encode loop runs on: a loop whose track is no longer this one ends (a device switch). */
  const live: Partial<Record<Kind, MediaStreamTrack>> = {};
  /** Element capture's timestamps count from the first loop's start, so a switch's new loop keeps them increasing. */
  let videoEpoch: number | null = null;
  let lastVideoTs = -1;
  const queue = serialQueue("device switch");

  const alive = () => {
    if (closed) throw new Error("The call has ended");
  };
  const fail = (e: unknown) => {
    if (closed) return;
    console.warn("[Calls] libp2p media:", e);
    if (videoOnly) return stopVideo("node");
    onState("failed");
  };
  /** Our video failed: video-only goes receive-only, a whole call fails. */
  const sendFailed = (e: unknown) => {
    if (!videoOnly) return fail(e);
    if (closed || receiveOnly) return;
    console.warn("[Calls] libp2p video:", e);
    goReceiveOnly("encoder");
  };
  const lost = () => {
    if (videoOnly || closed || lostTimer) return;
    onState("disconnected");
    lostTimer = setTimeout(() => onState("failed"), LOST_TIMEOUT_MS);
  };
  const connected = () => {
    if (videoOnly) return;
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
            if (!needKey) stats.sent++;
          },
          error: sendFailed,
        }),
      );
    if (encodedSize !== `${width}x${height}`) {
      if (encodedSize) needKey = true;
      encodedSize = `${width}x${height}`;
      videoEncoder.configure({ ...VIDEO_ENCODER_CONFIG, width, height });
    }
    return videoEncoder;
  }

  const applyToggles = () => {
    for (const t of local?.getAudioTracks() ?? []) t.enabled = !muted;
    for (const t of local?.getVideoTracks() ?? []) t.enabled = !cameraOff;
  };

  async function capture(media: CallMediaKind): Promise<void> {
    if (videoOnly) return captureVideo();
    alive();
    kind = media;
    const used = devices;
    const { stream, fallback } = await openCapture(navigator.mediaDevices, { audio: MICROPHONE, video: media === "video" ? CAMERA : false, devices: used });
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
    for (const track of stream.getTracks()) run(track, element);
    captured(used, fallback);
  }

  /** Starts the send loop of `track` (element capture for video on WebKit) and watches it for an unplug. */
  function run(track: MediaStreamTrack, element: boolean): void {
    const video = track.kind === "video";
    live[video ? "video" : "audio"] = track;
    watchTrack(track);
    void (element && video ? grabFrames(track) : encode(track)).catch(video ? sendFailed : fail);
  }

  /** After capture: tell the kinds that fell back, and switch to what was chosen while the devices were opening. */
  function captured(used: CallDevices, fallback: readonly DeviceKind[]): void {
    fellBack(fallback);
    for (const k of changedInputs(used, devices)) void queue(() => switchKind(k === "audioIn" ? "audio" : "video", false));
  }

  const fellBack = (kinds: readonly DeviceKind[]) => {
    if (!closed) for (const k of kinds) onDeviceFallback?.(k);
  };

  /** An unplugged device ends its track: that kind goes to the default, said only when it was a choice. */
  function watchTrack(t: MediaStreamTrack): void {
    t.addEventListener?.("ended", () => {
      const k = t.kind as Kind;
      if (closed || live[k] !== t) return;
      void queue(() => switchKind(k, true));
    });
  }

  /** TASK-099: opens the device for `k` (the choice, or the default after an unplug) and moves its send loop onto it:
   *  audio gets a new loop (and its own encoder); video a new loop on the same encoder with a keyframe next (MSTP: sized
   *  from its first frame, reconfigured when that differs; element capture: the new camera takes the old one's place in
   *  `local`, which the preview plays again first). Then the old track stops. Receive-only and voice-only calls open no
   *  camera. Video-only: a camera unplugged with no default to take over leaves the call receive-only. */
  async function switchKind(k: Kind, toDefault: boolean): Promise<void> {
    const old = live[k];
    const usable = () => !closed && !!local && live[k] === old && (k === "audio" ? !videoOnly : kind === "video" && !receiveOnly);
    if (!old || !usable()) return;
    const dk: DeviceKind = k === "audio" ? "audioIn" : "videoIn";
    let stream: MediaStream;
    let fallback: DeviceKind[];
    try {
      ({ stream, fallback } = await openCapture(navigator.mediaDevices, { [k]: k === "audio" ? MICROPHONE : CAMERA, devices: toDefault ? withoutDevice(devices, dk) : devices }));
    } catch (e) {
      if (toDefault && k === "video" && videoOnly && usable()) {
        console.warn("[Calls] camera:", e);
        return goReceiveOnly("camera");
      }
      throw e;
    }
    const track = stream.getTracks().find((t) => t.kind === k);
    const drop = () => stream.getTracks().forEach((t) => t.stop());
    if (!track || !usable()) return drop();
    const element = k === "video" && !hasTrackProcessor();
    if (element) {
      // One stream in the preview, `local` itself: the new camera takes the old one's place in it and plays first; the
      // old camera stops only once it is in no stream a <video> plays (WebKitGTK froze the window on Hang up when the
      // preview played a second stream holding `local`'s track, TASK-099).
      const shown = local!;
      shown.removeTrack(old);
      shown.addTrack(track);
      applyToggles();
      try {
        await showPreview(shown);
      } catch (e) {
        detachPreview();
        drop();
        if (!usable()) {
          old.stop(); // hung up (or video gone) meanwhile: the old camera, out of `local`, goes too
          throw e;
        }
        shown.removeTrack(track);
        shown.addTrack(old);
        applyToggles();
        if (toDefault && videoOnly) {
          console.warn("[Calls] camera:", e);
          return goReceiveOnly("camera");
        }
        // back to the camera still on
        opts.preview!.srcObject = shown;
        void opts.preview!.play().catch(() => {});
        throw e;
      }
      if (!usable()) {
        old.stop();
        return drop();
      }
      needKey = true;
      old.stop();
    } else {
      if (k === "video") needKey = true;
      old.stop();
      local!.removeTrack(old);
      local!.addTrack(track);
      applyToggles();
    }
    run(track, element);
    fellBack(toDefault ? (devices[dk] ? [dk] : []) : fallback);
  }

  /** Video-only mode: the camera alone (asking for audio too fails on a machine without a microphone). A camera that
   *  fails leaves us receive-only; only a hang-up throws. */
  async function captureVideo(): Promise<void> {
    alive();
    kind = "video";
    if (receiveOnly || local) return;
    try {
      const used = devices;
      const { stream, fallback } = await openCapture(navigator.mediaDevices, { video: CAMERA, devices: used });
      if (closed) stream.getTracks().forEach((t) => t.stop()); // hung up while the camera was opening
      alive();
      local = stream;
      applyToggles();
      const element = !hasTrackProcessor();
      if (element) await showPreview(stream);
      for (const track of stream.getVideoTracks()) run(track, element);
      captured(used, fallback);
    } catch (e) {
      alive();
      console.warn("[Calls] camera:", e);
      goReceiveOnly("camera");
    }
  }

  /** Video-only mode: stop sending (camera off and out, encoder closed), keep showing the other side. */
  function goReceiveOnly(reason: "camera" | "encoder"): void {
    receiveOnly = true;
    dropSending();
    detachPreview();
    local?.getTracks().forEach((t) => t.stop());
    local = null;
    delete live.audio;
    delete live.video;
    hooks.onVideoError?.(reason);
  }

  /** Element capture: the preview lets go of the camera (paused, no stream) before its tracks stop, so no <video> plays
   *  a stopped camera (WebKitGTK could freeze the call window on Hang up, TASK-099). With `MediaStreamTrackProcessor`
   *  the window owns the preview: untouched. */
  function detachPreview(): void {
    const preview = opts.preview;
    if (!preview || hasTrackProcessor() || !preview.srcObject) return;
    try {
      preview.pause?.();
    } catch {
      /* a preview that cannot pause still lets go of its stream */
    }
    preview.srcObject = null;
  }

  /** Our video encoder and sending channel, gone. */
  function dropSending(): void {
    if (videoEncoder && videoEncoder.state !== "closed") videoEncoder.close();
    if (videoEncoder) codecs.delete(videoEncoder);
    videoEncoder = null;
    encodedSize = "";
    sending.video?.reset();
    delete sending.video;
  }

  /** Video-only mode: the session is gone, so is video both ways; the call goes on. */
  function stopVideo(reason: CallVideoError): void {
    if (closed) return;
    void release();
    hooks.onVideoError?.(reason);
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
    const epoch = (videoEpoch ??= t0);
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
      const timestamp = (lastVideoTs = Math.max(Math.round((performance.now() - epoch) * 1000), lastVideoTs + 1));
      const frame = new VideoFrame(canvas, { timestamp });
      try {
        encoder.encode(frame, { keyFrame: needKey || frames++ % VIDEO.keyEvery === 0 });
      } finally {
        frame.close();
      }
    };
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (closed || kind !== "video" || receiveOnly || track.readyState === "ended" || live.video !== track) return resolve();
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
    let sized = false;
    // a loop that ends while the call goes on (a device switch) closes its own audio encoder
    const done = () => {
      if (!audioEncoder || closed) return;
      if (audioEncoder.state !== "closed") audioEncoder.close();
      codecs.delete(audioEncoder);
    };
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (ended) return done();
      try {
        if (closed || live[track.kind as Kind] !== track || (track.kind === "video" && (kind !== "video" || receiveOnly))) {
          done();
          return void reader.cancel().catch(() => {});
        }
        if (track.kind === "audio") {
          if (!audioEncoder) {
            audioEncoder = keep(new AudioEncoder({ output: (c) => void sending.audio?.send(packChunk(c)), error: fail }));
            audioEncoder.configure({ codec: "opus", sampleRate: value.sampleRate, numberOfChannels: value.numberOfChannels, bitrate: AUDIO_BITRATE });
          }
          audioEncoder.encode(value);
        } else {
          // configured from each loop's first frame's size, as before element capture (WebView2's camera keeps it); a
          // switched camera's loop reconfigures when its size differs
          const encoder = sized && videoEncoder ? videoEncoder : videoEncoderFor(value.displayWidth, value.displayHeight);
          sized = true;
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

  /** Asks the sender of `channel` (the video we receive) for a keyframe, at most once a second. */
  let keyAsked: ReturnType<typeof setTimeout> | undefined;
  function askKey(channel: RtcChannel): void {
    if (keyAsked || closed || receiving.video !== channel || !channel.send(new Uint8Array([KEY_REQUEST]))) return;
    stats.keyRequests++;
    keyAsked = setTimeout(() => (keyAsked = undefined), KEY_REQUEST_MS);
  }

  /** The other side's video, drawn on a canvas that feeds `remote`. `skip()`: frames were lost, wait for a keyframe. */
  function videoSink(askKey: () => void): { play(chunk: Chunk): void; skip(): void } {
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
            stats.decoded++;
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
      d.configure(VIDEO_DECODER_CONFIG);
      return d;
    };
    let decoder = fresh();
    const play = (c: Chunk) => {
      if (decoder.state === "closed") {
        decoder = fresh(); // after an error: start over at the next keyframe
        wantKey = true;
        askKey();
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
    return {
      play,
      skip() {
        wantKey = true;
        askKey();
      },
    };
  }

  const gate = createPeerGate<RtcChannel>((channel) => {
    const k: Kind = channel.protocol === VIDEO_PROTOCOL ? "video" : "audio";
    const unwanted = videoOnly ? k !== "video" : !audio || (k === "video" && kind !== "video");
    if (closed || channel.closed || unwanted) return channel.reset();
    receiving[k]?.reset();
    receiving[k] = channel;
    const sink = k === "video" ? videoSink(() => askKey(channel)) : { play: audioSink(), skip() {} };
    channel.addEventListener("message", (e) => {
      const chunk = receiving[k] === channel && !closed ? parseChunk((e as CustomEvent<Uint8Array>).detail) : null;
      if (chunk) sink.play(chunk);
    });
    // the peer's node dropped some of its video (we were behind): deltas until the next key are useless
    if (k === "video") channel.addEventListener("gap", () => receiving.video === channel && !closed && sink.skip());
    watch(channel, () => receiving[k] === channel);
    // video-only: `remote` has no track before the first picture (the video sink tells it then)
    if (videoOnly) return;
    onRemoteStream(remote);
    connected();
  });

  /** One session per call: `prepare` makes it, `answer`/`offer` reuse it. */
  function connect(): Promise<CallDescription> {
    return (connecting ??= openSession());
  }

  /** Registers `protocol`; video-only tries once more after a second when it is still taken. */
  async function register(n: RtcNode, protocol: string): Promise<void> {
    try {
      await n.register(protocol, gate.offer, { framing: CALL_FRAMING });
    } catch (e) {
      if (!videoOnly || (e as { code?: unknown })?.code !== "protocol_taken") throw e;
      await new Promise((r) => setTimeout(r, TAKEN_RETRY_MS));
      alive();
      await n.register(protocol, gate.offer, { framing: CALL_FRAMING });
    }
  }

  async function openSession(): Promise<CallDescription> {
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
    if (closed) late = n.close(); // hung up while connecting: `release` waits for this close
    alive();
    node = n;
    n.addEventListener("close", () => fail("the connection to rtc-node closed"));
    await register(n, VIDEO_PROTOCOL);
    if (!videoOnly) await register(n, AUDIO_PROTOCOL);
    return { p2p: { peerId: n.peerId, hint: n.hint } };
  }

  /** The callee took our video call as voice only: camera off and out, no video sent or played. */
  function downgrade(): void {
    if (kind !== "video") return;
    kind = "audio";
    audioOnly = true;
    dropSending();
    detachPreview(); // element capture: no camera left to show
    for (const t of local?.getVideoTracks() ?? []) {
      t.stop();
      local!.removeTrack(t);
    }
    delete live.video;
    receiving.video?.reset();
    delete receiving.video;
  }

  /** Opens our sending channels to `peer`, retrying until it works or the call ends. */
  const sends = (k: Kind): boolean => (k === "video" ? kind === "video" && !receiveOnly : !videoOnly);

  function openTo({ peerId, hint }: P2pInfo): void {
    for (const k of (["audio", "video"] as Kind[]).filter(sends)) {
      void (async () => {
        let h = hint;
        while (!closed) {
          try {
            const channel = await node!.open(peerId, k === "video" ? VIDEO_PROTOCOL : AUDIO_PROTOCOL, { hint: h, framing: CALL_FRAMING });
            if (closed || !sends(k)) return channel.reset();
            sending[k] = channel;
            if (k === "video") {
              needKey = true;
              // the receiver lost frames and asks for a key (old receivers never do)
              channel.addEventListener("message", (e) => {
                const b = (e as CustomEvent<Uint8Array>).detail;
                if (sending.video === channel && b.length === 1 && b[0] === KEY_REQUEST) needKey = true;
              });
            }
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

  /** Hang up: devices, codecs, channels and the session released. Resolves once the session's socket closed (one
   *  still connecting included, a refused one at once); never rejects. A later call releases again (anything a late
   *  async step left) and returns the first call's promise. */
  function release(): Promise<void> {
    closed = true;
    clearTimeout(lostTimer);
    clearTimeout(keyAsked);
    detachPreview();
    local?.getTracks().forEach((t) => t.stop());
    local = null;
    delete live.audio;
    delete live.video;
    for (const c of codecs) if (c.state !== "closed") c.close();
    codecs.clear();
    videoEncoder = null;
    for (const channel of [...Object.values(sending), ...Object.values(receiving)]) channel.reset();
    const n = node;
    node = null;
    void audio?.ctx.close();
    audio = null;
    const done = n?.close();
    released ??= done ?? (connecting ? connecting.then(noop, noop).then(() => late ?? undefined) : Promise.resolve());
    return released;
  }

  return {
    async offer(media: CallMediaKind): Promise<CallDescription> {
      await capture(media);
      return connect();
    },
    /** A dual call's leg (TASK-095), and window video before its verdict: connects and registers, no device opened;
     *  `accept` (caller) or `answer` (callee) opens them, on the same session. */
    async prepare(media: CallMediaKind): Promise<CallDescription> {
      alive();
      kind = videoOnly ? "video" : media;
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
    /** `media: "audio"`: the callee took our video call as voice only (video-only mode: no video at all, it releases). */
    async accept(answer: CallDescription & { media?: CallMediaKind }): Promise<void> {
      if (!node || !answer.p2p) throw new Error("The call has no answer");
      if (videoOnly) {
        if (answer.media === "audio") {
          audioOnly = true;
          void release(); // not waiting for the socket's close
          return;
        }
        await captureVideo();
      } else if (prepared && !local) {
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
    /** TASK-099: a new device choice. Before capture it is stored (capture opens it); live, each changed input kind
     *  switches its send loop (`switchKind`); video-only ignores the microphone. Never rejects. */
    setDevices(d: CallDevices): Promise<void> {
      const changed = changedInputs(devices, d).filter((k) => k === "videoIn" || !videoOnly);
      devices = d;
      if (!local || closed) return Promise.resolve();
      return Promise.all(changed.map((k) => queue(() => switchKind(k === "audioIn" ? "audio" : "video", false)))).then(() => {});
    },
    get localStream(): MediaStream | null {
      return local;
    },
    /** A video call that turned out to be voice only. Known after `accept`. */
    get audioOnly(): boolean {
      return audioOnly;
    },
    /** Video chunks sent, frames decoded, key requests sent (counts only), for the e2e and the debug panel. */
    videoStats(): CallVideoStats {
      return { ...stats };
    },
    close: release,
  };
}
