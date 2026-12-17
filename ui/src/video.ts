// Post videos. Made on-device: frames sampled and scanned first (a blocked video is never encoded), then transcoded to
// a small fragmented H.264 + AAC MP4 with Mediabunny (WebCodecs). Published like a big chat attachment (sealed FEC chunks
// + manifest, chatMedia.ts) but under its own cap, MAX_VIDEO_FILE_BYTES (128 MiB, ~1 h), so nodes hold ciphertext.
// Readers stream it as it arrives (mediaStream.ts). A post names one as
// "radica-video:<manifest hash>:<key hex>[:<poster hash>]", the poster being the first scanned frame (a JPEG), sealed
// with the same key.
import type { ImageModerationResult } from "./moderation";
import { videoRef } from "./videoRefs.ts";
export { videoRef };
import { createFragmentedMp4Streamer, isFragmentedMp4 } from "./mediaStream.ts";
import { type ChunkProgress, MAX_CHAT_FILE_BYTES, MAX_VIDEO_FILE_BYTES, normalizeVideoMime, resolveChatMediaUrl, forgetChatMediaUrl, publishSealedWithPoster, scanTimes, type ChatMediaItem } from "./chatMedia.ts";

export { scanTimes, isFragmentedMp4 };

export const VIDEO_PREFIX = "radica-video:";
// not isFrameBlocked: its isNSFW clause stops at the model's 0.5, dropping the 0.5..stopAt videos posted as sensitive
export const postFrameBlocked = (res: ImageModerationResult, stopAt: number): boolean => Boolean(res.unverified || res.score >= stopAt);
// The MP4 must fit the post video cap: the longer the video, the lower the bitrate (and height), down to MIN_VIDEO_BPS
// (about 61 min). 10% kept for the MP4 container and encoder overshoot.
const BUDGET_BITS = MAX_VIDEO_FILE_BYTES * 0.9 * 8;
const AUDIO_BPS = 64_000;
const MIN_VIDEO_BPS = 200_000;
const MAX_VIDEO_BPS = 1_200_000;
export const MAX_VIDEO_SEC = Math.floor(BUDGET_BITS / (MIN_VIDEO_BPS + AUDIO_BPS));
/** Frames scanned before encoding: every 2 s up to 20 min, spread wider beyond. */
export const MAX_SCAN_FRAMES = 600;
/** Raw upload without WebCodecs: unencoded, not streamable, 12 frames scanned, so it keeps the old 25 MB / 10 min limits. */
export const RAW_FALLBACK_MAX_SEC = 600;

const VIDEO_EXTS = new Set(["mp4", "m4v", "mov", "webm", "mkv", "3gp", "3gpp", "ogv"]);
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "bmp", "heic", "heif"]);

/** Classify a picked photo or video even when Android content:// providers omit `file.type`. */
export function classifyMomentFile(file: { type?: string; name?: string }): "image" | "video" | null {
  const mime = (file.type || "").split(";")[0].trim().toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  const ext = (file.name || "").split(".").pop()?.toLowerCase() ?? "";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (IMAGE_EXTS.has(ext)) return "image";
  return null;
}

/** Validate raw video fallback eligibility when WebCodecs H.264 transcoding is unavailable. */
export function canFallbackRawVideo(
  rawMime: string,
  filename: string,
  byteLength: number,
  durationSec: number
): { ok: boolean; mime: string | null; reason?: string } {
  const mime = normalizeVideoMime(rawMime, filename);
  if (!mime) return { ok: false, mime: null, reason: "Unsupported video format. Please choose an MP4, MOV, or WebM clip." };
  if (!(byteLength > 0)) return { ok: false, mime, reason: "Video file is empty." };
  if (byteLength > MAX_CHAT_FILE_BYTES) {
    const mb = Math.round((byteLength / 1024 / 1024) * 10) / 10;
    return { ok: false, mime, reason: `Video is ${mb} MB, over the ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB limit when browser encoding is unavailable.` };
  }
  if (Number.isFinite(durationSec) && durationSec > RAW_FALLBACK_MAX_SEC) {
    return { ok: false, mime, reason: `Video is ${Math.round(durationSec)} s, over the ${RAW_FALLBACK_MAX_SEC / 60} min limit when browser encoding is unavailable.` };
  }
  return { ok: true, mime };
}

/** Video bitrate and height for a clip of `duration` s from a `sourceHeight` source; null when it is too long. */
export function videoPlan(duration: number, sourceHeight: number): { bitrate: number; height: number } | null {
  const bitrate = Math.min(MAX_VIDEO_BPS, Math.floor(BUDGET_BITS / duration) - AUDIO_BPS);
  if (!(bitrate >= MIN_VIDEO_BPS)) return null;
  const target = Math.min(sourceHeight, bitrate >= 800_000 ? 720 : bitrate >= 450_000 ? 480 : bitrate >= 280_000 ? 360 : 240);
  const evenHeight = target >= 2 ? (target & ~1) : 2;
  return { bitrate, height: evenHeight };
}

const item = (hash: string, keyHex: string): ChatMediaItem => ({ raw: "", kind: "file", mime: "video/mp4", hash, keyHex });

async function probeVideoDuration(file: Blob): Promise<number> {
  if (typeof document === "undefined") return 0;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "metadata";
    let done = false;
    const finish = (dur: number) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      v.removeAttribute("src");
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
    };
    v.onloadedmetadata = () => finish(v.duration);
    v.onerror = () => finish(0);
    setTimeout(() => finish(0), 4000);
    v.src = url;
  });
}

function subsampleTimes(times: number[], maxSamples = 12): number[] {
  if (times.length <= maxSamples) return times;
  const out: number[] = [];
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.round((i * (times.length - 1)) / (maxSamples - 1));
    out.push(times[idx]);
  }
  return out;
}

async function sampleAndScanFallbackVideo(
  file: Blob,
  scan: (frame: HTMLCanvasElement | OffscreenCanvas) => Promise<ImageModerationResult>,
  stopAt: number,
  onProgress?: (stage: "scan" | "encode", p: number) => void
): Promise<{ durationSec: number; worst: ImageModerationResult; poster: Blob | null; scannedCount: number }> {
  const unverified: ImageModerationResult = { isNSFW: false, score: 0, label: "Check failed", unverified: true };
  if (typeof document === "undefined") {
    return { durationSec: 0, worst: unverified, poster: null, scannedCount: 0 };
  }
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  try {
    const loaded = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      v.onloadeddata = () => done(true);
      v.onerror = () => done(false);
      setTimeout(() => done(v.readyState >= 2), 5000);
      v.src = url;
    });
    if (!loaded || !(v.videoWidth > 0 && v.videoHeight > 0)) {
      return { durationSec: 0, worst: unverified, poster: null, scannedCount: 0 };
    }
    const durationSec = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
    const rawTimes = durationSec > 0 ? scanTimes(Math.min(durationSec, RAW_FALLBACK_MAX_SEC)) : [0];
    const times = subsampleTimes(rawTimes.length ? rawTimes : [0]);

    const maxH = Math.min(512, v.videoHeight);
    const scale = maxH / v.videoHeight;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return { durationSec, worst: unverified, poster: null, scannedCount: 0 };

    let worst: ImageModerationResult = { isNSFW: false, score: 0, label: "Safe" };
    let poster: Blob | null = null;
    let scannedCount = 0;

    for (let i = 0; i < times.length; i++) {
      const target = Math.min(Math.max(0, times[i]), Math.max(0, durationSec - 0.05));
      await new Promise<void>((resolve) => {
        if (Math.abs(v.currentTime - target) < 0.05 && v.readyState >= 2) {
          resolve();
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          v.removeEventListener("seeked", done);
          resolve();
        };
        v.addEventListener("seeked", done, { once: true });
        setTimeout(done, 1500);
        try {
          v.currentTime = target;
        } catch {
          done();
        }
      });
      await new Promise<void>((r) => setTimeout(r, 0));
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      if (!poster) {
        poster = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.8));
      }
      const r = await scan(canvas);
      scannedCount++;
      onProgress?.("scan", (i + 1) / times.length);
      if (r.unverified || r.score > worst.score) worst = r;
      if (postFrameBlocked(r, stopAt)) {
        return { durationSec, worst, poster, scannedCount };
      }
    }

    if (scannedCount === 0) return { durationSec, worst: unverified, poster, scannedCount: 0 };
    return { durationSec, worst, poster, scannedCount };
  } finally {
    URL.revokeObjectURL(url);
    v.removeAttribute("src");
  }
}

/**
 * Scan `file` frame by frame with `scan`; stops at the first unverified or blocked (>= stopAt) frame. When nothing
 * stopped it, transcode it (falling back to scanned raw MP4/WebM bytes if WebCodecs is unavailable).
 * Returns the worst scan, a poster blob, and the MP4/WebM bytes, absent only when `worst.unverified` or
 * `worst.score >= stopAt` (callers refuse to publish on exactly that); every other failure throws.
 */
export async function prepareVideo(
  file: Blob,
  scan: (frame: HTMLCanvasElement | OffscreenCanvas) => Promise<ImageModerationResult>,
  stopAt: number,
  onProgress?: (stage: "scan" | "encode", p: number) => void
): Promise<{ worst: ImageModerationResult; poster: Blob | null; bytes?: Uint8Array; audioDropped?: boolean }> {
  let worst: ImageModerationResult = { isNSFW: false, score: 0, label: "Safe" };
  let poster: Blob | null = null;
  let scannedAllSafe = false;

  try {
    const M = await import("mediabunny");
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    let duration = await input.computeDuration().catch(() => 0);
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("No video track in this file.");
    if (!Number.isFinite(duration) || duration <= 0) {
      duration = await probeVideoDuration(file);
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("Could not read video duration.");
    }
    const plan = videoPlan(duration, track.displayHeight);
    if (!plan) throw new Error(`Video is ${Math.round(duration)} s, over the ${Math.floor(MAX_VIDEO_SEC / 60)} min limit.`);

    const times = scanTimes(duration, MAX_SCAN_FRAMES);
    const sink = new M.CanvasSink(track, { height: Math.min(512, track.displayHeight), fit: "contain" });
    let i = 0;
    let scannedCount = 0;
    for await (const frame of sink.canvasesAtTimestamps(times)) {
      onProgress?.("scan", ++i / times.length);
      if (!frame) continue;
      await new Promise<void>((r) => setTimeout(r, 0));
      const c = frame.canvas;
      if (!poster) poster = c instanceof HTMLCanvasElement ? await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.8)) : await c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
      const r = await scan(c);
      scannedCount++;
      if (r.unverified || r.score > worst.score) worst = r;
      if (postFrameBlocked(r, stopAt)) return { worst, poster };
    }
    if (scannedCount === 0) throw new Error("Could not decode video frames for moderation.");
    scannedAllSafe = true;

    // AAC plays everywhere, but not every browser can encode it (WebCodecs): Opus in MP4 then (Chrome, Firefox, Safari 17+)
    const audioCodec = (await M.canEncodeAudio("aac", { bitrate: AUDIO_BPS })) ? "aac" : "opus";
    const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "fragmented" }), target: new M.BufferTarget() });
    const conversion = await M.Conversion.init({
      input,
      output,
      video: { codec: "avc", bitrate: plan.bitrate, keyFrameInterval: 2, forceTranscode: true, ...(plan.height < track.displayHeight ? { height: plan.height } : {}) },
      audio: { codec: audioCodec, bitrate: AUDIO_BPS, forceTranscode: true },
    });
    if (!conversion.isValid) throw new Error("This browser cannot encode this video (H.264).");
    // the conversion stays valid without its sound: say so instead of posting a silent video unannounced
    const audioDropped = conversion.discardedTracks.some((d) => d.track.isAudioTrack());
    conversion.onProgress = (p) => onProgress?.("encode", p);
    await conversion.execute();
    const bytes = new Uint8Array(output.target.buffer!);
    if (bytes.byteLength > MAX_VIDEO_FILE_BYTES) throw new Error("Encoded video is too big; try a shorter clip.");
    return { worst, poster, bytes, audioDropped };
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    if (msg.includes("over the ") || msg.includes("No video track") || msg.includes("too big")) {
      throw err;
    }

    // Fallback for Android WebView / runtimes where WebCodecs VideoDecoder/VideoEncoder fails
    const filename = typeof File !== "undefined" && file instanceof File ? file.name : "";
    let durationSec = 0;
    if (!scannedAllSafe) {
      const sampled = await sampleAndScanFallbackVideo(file, scan, stopAt, onProgress);
      durationSec = sampled.durationSec;
      worst = sampled.worst;
      if (sampled.poster) poster = sampled.poster;
      if (sampled.scannedCount === 0 || postFrameBlocked(worst, stopAt)) {
        return { worst, poster };
      }
    } else {
      durationSec = await probeVideoDuration(file);
    }

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const check = canFallbackRawVideo(file.type, filename, rawBytes.byteLength, durationSec);
    if (!check.ok) {
      throw new Error(check.reason || msg);
    }
    return { worst, poster, bytes: rawBytes };
  }
}

/** Seal and publish the MP4; returns the post's media_uri. Kept locally so our own post plays at once. */
export async function publishVideo(bytes: Uint8Array, put: (b: Uint8Array) => Promise<unknown>, onProgress?: (done: number, total: number) => void, poster?: Blob | null): Promise<string> {
  const { hash, keyHex, posterHash } = await publishSealedWithPoster({
    bytes,
    kind: "file",
    mime: "video/mp4",
    posterBlob: poster,
    put,
    onProgress,
    maxBytes: MAX_VIDEO_FILE_BYTES,
  });
  return `${VIDEO_PREFIX}${hash}:${keyHex}${posterHash ? `:${posterHash}` : ""}`;
}

/** Drop and revoke the cached decrypted file of the video a media_uri names; no-op for a non-video URI. */
export function forgetVideoUrl(uri?: string): void {
  const ref = videoRef(uri);
  if (ref) forgetChatMediaUrl(ref.hash, ref.keyHex);
}

/** A blob: URL for the poster a media_uri names; null for a video posted without one, or when it is missing. */
export function videoPosterUrl(uri: string, get: (hash: string) => Promise<Uint8Array | null>): Promise<string | null> {
  const ref = videoRef(uri);
  if (!ref?.posterHash) return Promise.resolve(null);
  return resolveChatMediaUrl({ raw: "", kind: "img", mime: "image/jpeg", hash: ref.posterHash, keyHex: ref.keyHex }, get);
}

/**
 * A <video> for the video a media_uri names. A fragmented MP4 (posted since streaming) starts playing as its pieces
 * arrive, through MediaSource; older videos, or a browser without MediaSource for its codecs, play once whole.
 * `onReady` runs once, when the video can be shown; `done` is false when cancelled or when the video could not be fetched.
 */
export function playVideo(
  uri: string,
  get: (hash: string) => Promise<Uint8Array | null>,
  onProgress?: ChunkProgress,
  onReady?: (video: HTMLVideoElement) => void
): { video: HTMLVideoElement; done: Promise<boolean>; cancel: () => void } {
  const video = document.createElement("video");
  Object.assign(video, { controls: true, autoplay: true, playsInline: true });
  const controller = new AbortController();
  let shown = false;
  let cancelled = false;
  const show = () => {
    if (cancelled || shown) return;
    shown = true;
    onReady?.(video);
  };
  const progress: ChunkProgress | undefined = onProgress
    ? (doneN, totalN, missingN) => {
        if (!cancelled) onProgress(doneN, totalN, missingN);
      }
    : undefined;
  const streamer = createFragmentedMp4Streamer(video, {
    onStreamReady: show,
    onFallback: show,
  });
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    controller.abort();
    streamer.cancel();
    video.autoplay = false;
    try {
      video.pause();
    } catch {}
    try {
      video.removeAttribute("src");
      video.load?.();
    } catch {}
  };
  const done = videoUrl(uri, get, progress, streamer.onPart, controller.signal).then((url) =>
    cancelled ? false : streamer.finish(url)
  );
  return { video, done, cancel };
}

/** A blob: URL for the video a media_uri names, or null when missing or cancelled. */
export function videoUrl(
  uri: string,
  get: (hash: string) => Promise<Uint8Array | null>,
  onProgress?: ChunkProgress,
  onPart?: (part: Uint8Array, index: number) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  const ref = videoRef(uri);
  return ref ? resolveChatMediaUrl(item(ref.hash, ref.keyHex), get, onProgress, onPart, signal, MAX_VIDEO_FILE_BYTES) : Promise.resolve(null);
}
