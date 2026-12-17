import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SCAN_FRAMES, MAX_VIDEO_SEC, RAW_FALLBACK_MAX_SEC, canFallbackRawVideo, classifyMomentFile, isFragmentedMp4, playVideo, postFrameBlocked, scanTimes, videoPlan, videoRef } from "../src/video.ts";
import { createFragmentedMp4Streamer, isFrameBlocked } from "../src/mediaStream.ts";
import { NSFW_BLOCK } from "../src/moderation.ts";
import { MAX_CHAT_FILE_BYTES, MAX_VIDEO_FILE_BYTES, fetchChatMedia, sealWithKey } from "../src/chatMedia.ts";
import { mediaHashOf } from "../src/media.ts";

test("videoRef reads hash and key, rejects anything else", () => {
  const h = "a".repeat(64), k = "b".repeat(64);
  assert.deepEqual(videoRef(`radica-video:${h}:${k}`), { hash: h, keyHex: k });
  assert.equal(videoRef(`radica-media:${h}`), null);
  assert.equal(videoRef(`radica-video:${h}`), null);
  assert.equal(videoRef(`radica-video:${h}:${k}"><x`), null);
  assert.deepEqual(videoRef(`radica-video:${h}:${k}:${"c".repeat(64)}`), { hash: h, keyHex: k, posterHash: "c".repeat(64) });
});

test("scanTimes samples every 2 s and the end", () => {
  assert.deepEqual(scanTimes(5), [0, 2, 4, 4.5]);
  assert.deepEqual(scanTimes(4.2), [0, 2, 4]);
  assert.deepEqual(scanTimes(0), []);
});

test("videoPlan fits any allowed length in the 128 MiB post video cap, lowering quality as it grows", () => {
  const budget = MAX_VIDEO_FILE_BYTES * 0.9;
  const fits = (sec: number) => ((videoPlan(sec, 1080)!.bitrate + 64_000) * sec) / 8 <= budget;
  assert.ok(MAX_VIDEO_SEC >= 3600 && MAX_VIDEO_SEC <= 3700);
  assert.deepEqual(videoPlan(60, 1080), { bitrate: 1_200_000, height: 720 });
  assert.deepEqual(videoPlan(60, 360), { bitrate: 1_200_000, height: 360 });
  // a clip that fitted the old 25 MB cap (285 s, 480p) now keeps the top bitrate
  assert.deepEqual(videoPlan(285, 1080), { bitrate: 1_200_000, height: 720 });
  // the rungs: 720p to ~18 min, 480p to ~31, 360p to ~47, 240p to the cap
  assert.equal(videoPlan(18 * 60, 1080)?.height, 720);
  assert.equal(videoPlan(19 * 60, 1080)?.height, 480);
  assert.equal(videoPlan(31 * 60, 1080)?.height, 480);
  assert.equal(videoPlan(32 * 60, 1080)?.height, 360);
  assert.equal(videoPlan(46 * 60, 1080)?.height, 360);
  assert.equal(videoPlan(48 * 60, 1080)?.height, 240);
  assert.equal(videoPlan(60 * 60, 1080)?.height, 240);
  assert.equal(videoPlan(MAX_VIDEO_SEC, 1080)?.height, 240);
  assert.ok(videoPlan(MAX_VIDEO_SEC, 1080)!.bitrate >= 200_000);
  for (const sec of [60, 285, 764, 1118, 1880, 2809, 3600, MAX_VIDEO_SEC]) assert.ok(fits(sec), `${sec} s fits`);
  assert.equal(videoPlan(MAX_VIDEO_SEC + 5, 1080), null);
  assert.equal(videoPlan(2 * 3600, 1080), null);
  // a small source is never upscaled
  assert.equal(videoPlan(60 * 60, 144)?.height, 144);
});

test("videoPlan bitrate never drops as a clip gets shorter", () => {
  let prev = 0;
  for (let sec = MAX_VIDEO_SEC; sec >= 10; sec -= 37) {
    const p = videoPlan(sec, 1080)!;
    assert.ok(p.bitrate >= prev);
    prev = p.bitrate;
  }
});

test("isFragmentedMp4 spots the mvex box of a streamable MP4", () => {
  const box = (type: string) => new TextEncoder().encode(`\0\0\0\x08${type}`);
  const join = (...a: Uint8Array[]) => Uint8Array.from(a.flatMap((x) => [...x]));
  assert.equal(isFragmentedMp4(join(box("ftyp"), box("moov"), box("mvex"))), true);
  assert.equal(isFragmentedMp4(join(box("ftyp"), box("moov"), box("mdat"))), false);
});

test("classifyMomentFile handles empty or generic MIME types using file extensions", () => {
  assert.equal(classifyMomentFile({ type: "image/jpeg", name: "photo.jpg" }), "image");
  assert.equal(classifyMomentFile({ type: "video/mp4", name: "clip.mp4" }), "video");
  assert.equal(classifyMomentFile({ type: "", name: "VID_20261129.mp4" }), "video");
  assert.equal(classifyMomentFile({ type: "application/octet-stream", name: "IMG_001.HEIC" }), "image");
  assert.equal(classifyMomentFile({ type: "", name: "clip.mov" }), "video");
  assert.equal(classifyMomentFile({ type: "", name: "clip.webm" }), "video");
  assert.equal(classifyMomentFile({ type: "", name: "pic.webp" }), "image");
  assert.equal(classifyMomentFile({ type: "application/pdf", name: "notes.pdf" }), null);
});

test("canFallbackRawVideo enforces safe MIME, size cap, and duration limit", () => {
  assert.deepEqual(canFallbackRawVideo("video/mp4", "a.mp4", 1024, 15), { ok: true, mime: "video/mp4" });
  assert.deepEqual(canFallbackRawVideo("", "a.mov", 2048, 10), { ok: true, mime: "video/mp4" });
  assert.deepEqual(canFallbackRawVideo("video/webm", "a.webm", 1024, 10), { ok: true, mime: "video/webm" });
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", 0, 5).ok, false);
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", 26 * 1024 * 1024, 5).ok, false);
  // raw fallback keeps the old chat limits (25 MB, 10 min): its 12-frame scan never covers an hour
  assert.equal(RAW_FALLBACK_MAX_SEC, 600);
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", MAX_CHAT_FILE_BYTES, 600).ok, true);
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", MAX_CHAT_FILE_BYTES + 1, 5).ok, false);
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", 1024, 601).ok, false);
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", 1024, MAX_VIDEO_SEC).ok, false);
  assert.equal(canFallbackRawVideo("video/x-msvideo", "a.avi", 1024, 5).ok, false);
});

test("videoPlan returns even H.264 heights", () => {
  const odd = videoPlan(60, 719)!;
  assert.equal(odd.height % 2, 0);
  for (const sec of [60, 1500, 2500, MAX_VIDEO_SEC]) for (const h of [143, 239, 359, 479, 1081]) assert.equal(videoPlan(sec, h)!.height % 2, 0);
});

test("scanTimes caps a long video at MAX_SCAN_FRAMES, short clips still every 2 s", () => {
  assert.equal(MAX_SCAN_FRAMES, 600);
  const t20 = scanTimes(20 * 60, MAX_SCAN_FRAMES);
  assert.equal(t20[1] - t20[0], 2);
  const t60 = scanTimes(60 * 60, MAX_SCAN_FRAMES);
  assert.ok(t60.length <= MAX_SCAN_FRAMES + 1);
  assert.equal(t60[1], 6);
  assert.equal(t60.at(-1), 60 * 60 - 0.5); // the end is still scanned
});

test("fetchChatMedia stops and returns null when AbortSignal aborts", async () => {
  const keyHex = "cd".repeat(32);
  const manifestBytes = new TextEncoder().encode("radica-chunks1\n" + "11".repeat(32) + "\n" + "22".repeat(32));
  const sealedManifest = await sealWithKey(manifestBytes, keyHex);
  const manifestHash = mediaHashOf(sealedManifest);

  const ac = new AbortController();
  const fetchedHashes: string[] = [];
  const res = await fetchChatMedia(
    manifestHash,
    keyHex,
    async (h) => {
      fetchedHashes.push(h);
      if (h === manifestHash) return sealedManifest;
      ac.abort();
      return null;
    },
    undefined,
    undefined,
    ac.signal,
  );
  assert.equal(res, null);
  // Aborted during first chunk wave: second-attempt retry must not run for chunk hashes
  assert.equal(fetchedHashes.filter((h) => h !== manifestHash).length <= 2, true);
});

test("createFragmentedMp4Streamer.cancel() blocks fallback src assignment and silences video", async () => {
  let paused = false;
  let clearedSrc = false;
  const fakeVideo = {
    autoplay: true,
    src: "",
    pause() {
      paused = true;
    },
    removeAttribute(attr: string) {
      if (attr === "src") {
        clearedSrc = true;
        this.src = "";
      }
    },
    load() {},
  } as unknown as HTMLVideoElement;

  let readyCount = 0;
  let fallbackCount = 0;
  const streamer = createFragmentedMp4Streamer(fakeVideo, {
    onStreamReady: () => readyCount++,
    onFallback: () => fallbackCount++,
  });

  streamer.cancel();
  streamer.onPart(new Uint8Array([0, 1, 2, 3]), 0);
  const ok = await streamer.finish("blob:should-not-attach");

  assert.equal(ok, false);
  assert.equal(paused, true);
  assert.equal(clearedSrc, true);
  assert.equal(fakeVideo.autoplay, false);
  assert.equal(fakeVideo.src, "");
  assert.equal(readyCount, 0);
  assert.equal(fallbackCount, 0);
});

test("playVideo().cancel() aborts fetch, never fires onReady, and resolves done=false", async () => {
  const h = "aa".repeat(32);
  const k = "bb".repeat(32);
  let paused = false;
  const fakeVideo = {
    controls: false,
    autoplay: true,
    playsInline: false,
    src: "",
    pause() {
      paused = true;
    },
    removeAttribute(attr: string) {
      if (attr === "src") this.src = "";
    },
    load() {},
  } as unknown as HTMLVideoElement;

  const prevDoc = (globalThis as { document?: unknown }).document;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => fakeVideo },
  });

  try {
    let resolveManifest: (b: Uint8Array | null) => void = () => {};
    let readyCalls = 0;
    const { video, done, cancel } = playVideo(
      `radica-video:${h}:${k}`,
      () => new Promise<Uint8Array | null>((r) => {
        resolveManifest = r;
      }),
      undefined,
      () => {
        readyCalls++;
      },
    );
    assert.equal(video, fakeVideo);

    cancel();
    resolveManifest(new Uint8Array([1, 2, 3]));
    const ok = await done;

    assert.equal(ok, false);
    assert.equal(paused, true);
    assert.equal(fakeVideo.autoplay, false);
    assert.equal(readyCalls, 0);
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.defineProperty(globalThis, "document", { configurable: true, value: prevDoc });
  }
});

test("post video frames stop only when unverified or at/above stopAt (TASK-125)", () => {
  // the maintainer's clip: the model's isNSFW is score >= 0.5, so it is true at 0.56
  const reported = { isNSFW: true, score: 0.56, label: "NSFW (Explicit)" };
  assert.equal(postFrameBlocked(reported, NSFW_BLOCK), false);
  assert.equal(postFrameBlocked({ isNSFW: true, score: 0.79, label: "NSFW (Explicit)" }, NSFW_BLOCK), false);
  assert.equal(postFrameBlocked({ isNSFW: true, score: 0.8, label: "NSFW (Explicit)" }, NSFW_BLOCK), true);
  assert.equal(postFrameBlocked({ isNSFW: false, score: 0, label: "Unmoderated", unverified: true }, NSFW_BLOCK), true);
  // chat video notes and calls keep their stricter gate
  assert.equal(isFrameBlocked(reported, NSFW_BLOCK), true);
});
