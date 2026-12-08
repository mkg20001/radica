// Image half of the AI helper: scores the images of recent public posts with the same on-device model Radica runs at
// upload. Nothing is sent anywhere; sharp and the model are imported only when a scanner is loaded.
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "./core.js";

export const NSFW_BLOCK = 0.8; // as ui/src/moderation.ts
export const NSFW_LOG = 0.5;
export const MAX_IMAGE_BYTES = 768 * 1024; // media-contract MAX_MEDIA
const MAX_FETCH_FAILURES = 3;
const URI_RE = /^(radica-media:[0-9a-f]{64}|data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+)$/;
const failedFetches = new Map(); // hash -> count, this process only

/** The owner's posts of the last 7 days that carry images: `{ key: "<author>:<id>", uris }`, newest first. */
export function postImages(feedText, author, now = Date.now(), immune = new Set()) {
  if (immune.has(author)) return [];
  let feed;
  try {
    feed = JSON.parse(feedText);
  } catch {
    return [];
  }
  return Object.values(feed?.posts ?? {})
    .filter((p) => p && p.author === author && typeof p.id === "string" && typeof p.media_uri === "string" && now - p.timestamp <= 7 * 864e5)
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((p) => ({ key: `${author}:${p.id}`, uris: p.media_uri.split(" ").filter((u) => URI_RE.test(u)) }))
    .filter((p) => p.uris.length);
}

/**
 * The posts with an image scoring `NSFW_BLOCK` or more: `{ key, score }`. `scores` (`{ <blake3 hex>: score }`, -1 for
 * an image that can never be scanned) is read and filled, so an image is judged once; at most `limit` new images are
 * fetched or scanned. `getBytes(hash)` gives a radica-media image or null; `scan(bytes)` gives a score and throws only
 * when the scanner itself fails.
 */
export async function scanPosts(posts, { scores, getBytes, scan, limit = 10, log = console.log }) {
  const flagged = [];
  let left = limit;
  for (const { key, uris } of posts) {
    let worst = -1;
    for (const uri of uris) {
      const inline = uri.startsWith("data:") ? Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64") : null;
      const hash = inline ? bytesToHex(blake3(inline)) : uri.slice("radica-media:".length);
      if (scores[hash] === undefined) {
        if (left <= 0 || failedFetches.get(hash) >= MAX_FETCH_FAILURES) continue;
        left--;
        try {
          const bytes = inline ?? (await getBytes(hash));
          if (!bytes || (!inline && bytesToHex(blake3(bytes)) !== hash)) {
            failedFetches.set(hash, (failedFetches.get(hash) ?? 0) + 1);
            continue;
          }
          scores[hash] = bytes.length > MAX_IMAGE_BYTES ? -1 : await scan(bytes);
        } catch (e) {
          log("[mod:image] scan failed:", key, e.message || e);
          continue;
        }
        if (scores[hash] >= NSFW_LOG && scores[hash] < NSFW_BLOCK) log("[mod:image] borderline, not reported:", key, scores[hash]);
      }
      worst = Math.max(worst, scores[hash]);
    }
    if (worst >= NSFW_BLOCK) flagged.push({ key, score: worst });
  }
  return flagged;
}

async function load(cacheRoot, timeoutMs, log) {
  let timer;
  try {
    const { default: sharp } = await import("sharp");
    const { Moderator } = await import("@desert-ant-labs/moderator/native");
    const model = await Promise.race([
      Moderator.load({ cacheRoot }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("model load timeout")), timeoutMs); }),
    ]);
    return async (bytes) => {
      let image;
      try {
        // failOn "none": browsers show truncated images, so they must be scanned too
        image = await sharp(bytes, { limitInputPixels: 24e6, failOn: "none" })
          .rotate()
          .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
          .toColourspace("srgb")
          .raw()
          .toBuffer({ resolveWithObject: true });
      } catch {
        return -1; // not an image, or over the pixel cap
      }
      const { score } = await model.analyze(
        { data: image.data, width: image.info.width, height: image.info.height },
        { threshold: NSFW_LOG, policy: "standard", quality: "balanced" },
      );
      return Math.round(score * 100) / 100;
    };
  } catch (e) {
    log("[mod:image] scanner unavailable, images are not checked until restart:", e.message || e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let scanner;
/** `scan(bytes) => score`, or null when the scanner cannot load. Tried once per process. */
export function loadScanner(cacheRoot, { timeoutMs = 120_000, log = console.log } = {}) {
  return (scanner ??= load(cacheRoot, timeoutMs, log));
}
