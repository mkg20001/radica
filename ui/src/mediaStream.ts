// Shared video moderation policy & progressive fragmented-MP4 MediaSource streaming
// shared by Feed videos (`video.ts`) and Circular Video Messages (`chatMedia.ts`).
import type { ImageModerationResult } from "./moderation.ts";

/** Whether an MP4's first bytes declare movie fragments ("mvex" in its moov): playable progressively. */
export function isFragmentedMp4(head: Uint8Array): boolean {
  const n = Math.min(head.byteLength, 1 << 16);
  for (let i = 0; i + 4 <= n; i++) {
    if (head[i] === 0x6d && head[i + 1] === 0x76 && head[i + 2] === 0x65 && head[i + 3] === 0x78) return true;
  }
  return false;
}

/** True when a sampled video frame must block encoding/upload (unverified, flagged NSFW, or >= stopAt). */
export function isFrameBlocked(res: ImageModerationResult, stopAt: number): boolean {
  return Boolean(res.unverified || res.isNSFW || res.score >= stopAt);
}

/** Human-readable reason a sampled video frame was blocked, or null when safe. */
export function frameBlockReason(res: ImageModerationResult, stopAt: number): string | null {
  if (!isFrameBlocked(res, stopAt)) return null;
  if (res.unverified) return "Unverified (moderation model unavailable)";
  return res.label || "Sensitive content";
}

export interface FragmentedMp4Streamer {
  onPart(part: Uint8Array, index: number): void;
  finish(fullUrl: string | null): Promise<boolean>;
  cancel(): void;
}

/** Seconds of already-played video kept in the SourceBuffer when its quota is full. */
const KEEP_BEHIND_SEC = 30;

/**
 * Progressively stream fragmented-MP4 chunks into `video` via `MediaSource`, falling back cleanly to
 * assigning `fullUrl` when the runtime lacks `MediaSource` support, the clip isn't fragmented, or append fails.
 * A long video outgrows the SourceBuffer quota: what was played more than 30 s ago is dropped, and when nothing can be
 * dropped the append waits for playback to move on. After `finish`, a seek into a dropped stretch switches to `fullUrl`.
 */
export function createFragmentedMp4Streamer(
  video: HTMLVideoElement,
  opts: {
    onStreamReady?: () => void;
    onFallback?: (url: string) => void;
  } = {},
): FragmentedMp4Streamer {
  let ms: MediaSource | null = null;
  let msUrl = "";
  let sb: SourceBuffer | null = null;
  let streaming = typeof MediaSource !== "undefined";
  let cancelled = false;
  let queue = Promise.resolve();
  let wakeUp: (() => void) | null = null;
  let evicted = false;

  const revokeMsUrl = () => {
    if (!msUrl) return;
    try {
      URL.revokeObjectURL(msUrl);
    } catch {}
    msUrl = "";
  };

  const silenceVideo = () => {
    video.autoplay = false;
    try {
      video.pause();
    } catch {}
    try {
      video.removeAttribute("src");
      video.load?.();
    } catch {}
  };

  const startStream = async (head: Uint8Array) => {
    if (cancelled) throw new Error("cancelled");
    if (typeof MediaSource === "undefined" || !isFragmentedMp4(head)) throw new Error("not streamable");
    const M = await import("mediabunny");
    if (cancelled) throw new Error("cancelled");
    const mime = await new M.Input({ source: new M.BufferSource(head), formats: [M.MP4] }).getMimeType();
    if (cancelled) throw new Error("cancelled");
    if (!MediaSource.isTypeSupported(mime)) throw new Error(`no MediaSource for ${mime}`);
    ms = new MediaSource();
    msUrl = URL.createObjectURL(ms);
    if (cancelled) {
      revokeMsUrl();
      throw new Error("cancelled");
    }
    video.src = msUrl;
    await new Promise((r) => ms!.addEventListener("sourceopen", r, { once: true }));
    if (cancelled || !ms || ms.readyState !== "open") throw new Error("cancelled");
    sb = ms.addSourceBuffer(mime);
    if (!cancelled) opts.onStreamReady?.();
  };

  // runs a SourceBuffer operation (appendBuffer / remove throw synchronously on quota) and waits for it to end
  const sbOp = (op: (b: SourceBuffer) => void) =>
    new Promise<void>((resolve, reject) => {
      if (cancelled || !sb) return reject(new Error("cancelled"));
      op(sb);
      sb.addEventListener("updateend", () => resolve(), { once: true });
      sb.addEventListener("error", () => reject(new Error("append failed")), { once: true });
    });

  // drop what was played more than KEEP_BEHIND_SEC ago; false when there is nothing (at least 1 s) to drop
  const evictPlayed = async (): Promise<boolean> => {
    const end = video.currentTime - KEEP_BEHIND_SEC;
    if (!sb || !sb.buffered.length || !(end - sb.buffered.start(0) >= 1)) return false;
    await sbOp((b) => b.remove(0, end));
    evicted = true;
    return true;
  };

  const waitForPlayback = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        video.removeEventListener("timeupdate", done);
        wakeUp = null;
        resolve();
      };
      wakeUp = done;
      video.addEventListener("timeupdate", done);
    });

  const appendPart = async (part: Uint8Array) => {
    for (;;) {
      try {
        return await sbOp((b) => b.appendBuffer(part as BufferSource));
      } catch (err) {
        if (cancelled || (err as DOMException)?.name !== "QuotaExceededError") throw err;
        if (await evictPlayed()) continue;
        // seeked back into a dropped stretch: nothing to append into, stop streaming (finish plays the whole file there)
        if (!inBuffered(video.currentTime)) throw err;
        await waitForPlayback();
      }
    }
  };

  const inBuffered = (t: number) => {
    const r = video.buffered;
    for (let i = 0; i < r.length; i++) if (r.start(i) <= t + 0.1 && t <= r.end(i) + 0.1) return true;
    return false;
  };

  // the whole file instead of the stream; once playback moved, at the same point and play/pause state
  const switchToFull = (fullUrl: string) => {
    const t = video.currentTime;
    if (t > 0) {
      video.autoplay = !video.paused;
      video.addEventListener("loadedmetadata", () => (video.currentTime = t), { once: true });
    }
    revokeMsUrl();
    video.src = fullUrl;
  };

  // after the stream ended, a seek into a dropped stretch plays the whole file from that point instead
  const fallBackOnSeek = (fullUrl: string) => {
    const check = () => {
      if (cancelled || inBuffered(video.currentTime)) return;
      video.removeEventListener("seeking", check);
      switchToFull(fullUrl);
    };
    video.addEventListener("seeking", check);
    check();
  };

  return {
    onPart(part: Uint8Array, index: number) {
      if (cancelled) return;
      queue = queue
        .then(async () => {
          if (cancelled || !streaming) return;
          if (index === 0) await startStream(part);
          if (cancelled) return;
          await appendPart(part);
        })
        .catch(() => {
          streaming = false;
        });
    },
    async finish(fullUrl: string | null): Promise<boolean> {
      await queue;
      if (cancelled || !fullUrl) {
        revokeMsUrl();
        if (cancelled) silenceVideo();
        return false;
      }
      if (streaming && sb && ms?.readyState === "open") {
        try {
          ms.endOfStream();
        } catch {}
        if (evicted) fallBackOnSeek(fullUrl);
      } else {
        revokeMsUrl();
        if (cancelled) {
          silenceVideo();
          return false;
        }
        switchToFull(fullUrl);
        opts.onFallback?.(fullUrl);
      }
      return !cancelled;
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      streaming = false;
      wakeUp?.();
      silenceVideo();
      if (ms?.readyState === "open") {
        try {
          ms.endOfStream();
        } catch {}
      }
      revokeMsUrl();
    },
  };
}
