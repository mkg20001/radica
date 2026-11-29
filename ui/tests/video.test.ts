import test from "node:test";
import assert from "node:assert/strict";
import { MAX_VIDEO_SEC, canFallbackRawVideo, classifyMomentFile, isFragmentedMp4, scanTimes, videoPlan, videoRef } from "../src/video.ts";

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

test("videoPlan fits any allowed length in the cap, lowering quality as it grows", () => {
  assert.deepEqual(videoPlan(60, 1080), { bitrate: 1_200_000, height: 720 });
  assert.deepEqual(videoPlan(60, 360), { bitrate: 1_200_000, height: 360 });
  const p = videoPlan(285, 1080)!;
  assert.equal(p.height, 480);
  assert.ok(((p.bitrate + 64_000) * 285) / 8 < 25 * 1024 * 1024 * 0.9);
  assert.ok(MAX_VIDEO_SEC >= 590 && MAX_VIDEO_SEC <= 610);
  assert.equal(videoPlan(MAX_VIDEO_SEC, 1080)?.height, 360);
  assert.equal(videoPlan(MAX_VIDEO_SEC + 5, 1080), null);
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
  assert.equal(canFallbackRawVideo("video/mp4", "a.mp4", 1024, MAX_VIDEO_SEC + 10).ok, false);
  assert.equal(canFallbackRawVideo("video/x-msvideo", "a.avi", 1024, 5).ok, false);
});

test("videoPlan returns even H.264 heights", () => {
  const odd = videoPlan(60, 719)!;
  assert.equal(odd.height % 2, 0);
});
