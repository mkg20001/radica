// TASK-128: link-preview crawlers (Twitterbot, Mastodon, Telegram, Discord, ...) read only the first HTML response's
// <head>, run no JS and fetch og:image from the URL as written. This pins the card meta in index.html and its image.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const ORIGIN = "https://radica.scobrudot.dev/";
const DESCRIPTION = "Posts, communities and chat on Freenet. No servers, no company, no account.";
const ALT = "Radica logo: a green sprout on a dark background";
const CARD: Record<string, string> = {
  description: DESCRIPTION,
  "og:type": "website",
  "og:site_name": "Radica",
  "og:title": "Radica - Decentralized Social Network on Freenet",
  "og:description": DESCRIPTION,
  "og:image": `${ORIGIN}icon-512.png`,
  "og:image:alt": ALT,
  "twitter:card": "summary",
  "twitter:image:alt": ALT,
};

/** Every `<meta>` in `<head>` (comments dropped) as [name-or-property, content]. */
function headMeta(html: string): Array<[string, string]> {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  const out: Array<[string, string]> = [];
  for (const [tag] of head.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<meta\b[^>]*>/gi)) {
    const attr = (n: string) => tag.match(new RegExp(`\\s${n}\\s*=\\s*"([^"]*)"`, "i"))?.[1];
    const key = attr("property") ?? attr("name");
    if (key) out.push([key, attr("content") ?? ""]);
  }
  return out;
}

/** Width and height from a PNG's IHDR (bytes 16..23), or null when `bytes` is not a PNG starting with IHDR. */
function pngSize(bytes: Buffer): { w: number; h: number } | null {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(sig) || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
}

const meta = headMeta(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
const card = meta.filter(([k]) => k === "description" || k.startsWith("og:") || k.startsWith("twitter:"));

test("index.html <head> carries each card meta exactly once, with its text", () => {
  for (const [key, content] of Object.entries(CARD)) {
    const hits = meta.filter(([k]) => k === key);
    assert.equal(hits.length, 1, `${key}: ${hits.length} tags`);
    assert.equal(hits[0][1], content, key);
  }
});

test("twitter:card is summary (square image, no 1200x630 asset)", () => {
  assert.deepEqual(card.filter(([k]) => k === "twitter:card"), [["twitter:card", "summary"]]);
});

test("no og:url: Facebook would re-scrape it and land on freenet-core's shell", () => {
  assert.deepEqual(card.filter(([k]) => k === "og:url"), []);
});

test("every URL in the card meta is on Radica's own domain (no third-party host)", () => {
  const urls = card.flatMap(([, c]) => c.match(/[a-z][a-z0-9+.-]*:\/\/\S+|^\/\/\S+/gi) ?? []);
  assert.ok(urls.length >= 1, "og:image must be an absolute URL");
  for (const u of urls) assert.ok(u.startsWith(ORIGIN), `${u} is not under ${ORIGIN}`);
  for (const [k, c] of card.filter(([k]) => /^(og|twitter):image(:url|:secure_url|:src)?$/.test(k))) {
    assert.ok(c.startsWith(ORIGIN), `${k} must be absolute under ${ORIGIN}: ${c}`);
  }
});

test("og:image is a file in ui/public/, a square PNG of 144..4096 px", () => {
  const [, image] = card.find(([k]) => k === "og:image") ?? [];
  assert.ok(image?.startsWith(ORIGIN), "og:image");
  const rel = image.slice(ORIGIN.length);
  assert.match(rel, /^[\w.-]+(\/[\w.-]+)*\.png$/, `og:image path ${rel}`);
  const file = new URL(`../public/${rel}`, import.meta.url);
  assert.ok(existsSync(file), `ui/public/${rel} missing`);
  const size = pngSize(readFileSync(file));
  assert.ok(size, `ui/public/${rel} is not a PNG`);
  assert.equal(size.w, size.h, "square");
  assert.ok(size.w >= 144 && size.w <= 4096, `${size.w} px outside 144..4096`);
});

test("pngSize reads the IHDR and rejects what is not a PNG", () => {
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "latin1");
  png.writeUInt32BE(300, 16);
  png.writeUInt32BE(200, 20);
  assert.deepEqual(pngSize(png), { w: 300, h: 200 });
  assert.equal(pngSize(Buffer.from("GIF89a....................")), null);
  assert.equal(pngSize(png.subarray(0, 20)), null);
});

test("headMeta ignores commented-out meta and reads name or property", () => {
  const html = `<html><head><!-- <meta property="og:url" content="x" /> --><meta name="a" content="1"><meta property="b" content="2" /></head><body><meta name="c" content="3"></body></html>`;
  assert.deepEqual(headMeta(html), [["a", "1"], ["b", "2"]]);
});
