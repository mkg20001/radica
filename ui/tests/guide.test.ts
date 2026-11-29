import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blake3 } from "@noble/hashes/blake3.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const indexPath = path.resolve(here, "../index.html");
const wasmDir = path.resolve(here, "../src/wasm");

function extractGuideModal(html: string): string {
  const start = html.indexOf('<div id="guide-modal"');
  const end = html.indexOf('<div id="updates-modal"', start);
  assert.ok(start >= 0 && end > start, "#guide-modal section must exist before #updates-modal");
  return html.slice(start, end);
}

test("guide-modal: WASM BLAKE3 contract hashes match ui/src/wasm/*.wasm", () => {
  const guide = extractGuideModal(fs.readFileSync(indexPath, "utf8"));
  const wasmFiles = ["contract.wasm", "media.wasm", "log.wasm", "ante-delegate.wasm", "ghostkey.wasm"];
  for (const file of wasmFiles) {
    const hash = Buffer.from(blake3(fs.readFileSync(path.join(wasmDir, file)))).toString("hex");
    const short = `${hash.slice(0, 8)}…${hash.slice(-8)}`;
    assert.ok(guide.includes(short), `Expected #guide-modal to contain BLAKE3 ${short} for ${file}`);
  }
});

test("guide-modal: clean HTML/Markdown and retired River claims removed", () => {
  const html = fs.readFileSync(indexPath, "utf8");
  const guide = extractGuideModal(html);

  // No raw HTML <input> or unrendered Markdown markers inside guide prose
  assert.equal(/<input\b/i.test(guide), false, "#guide-modal must not contain raw <input> tags");
  assert.equal(/\*\*[^*]+\*\*/.test(guide), false, "#guide-modal must not contain raw **bold** Markdown");
  assert.equal(/`[^`]+`/.test(guide), false, "#guide-modal must not contain raw backtick code spans");

  // Retired River claims removed while archive migration & blocklist wording stay intact
  for (const stale of [
    "River contacts",
    "River bridge delegate",
    "River room contract",
    "In River groups",
    "River (chat rooms, pointer",
  ]) {
    assert.equal(guide.includes(stale), false, `#guide-modal must not contain retired claim: ${stale}`);
  }
  assert.ok(guide.includes("🌊 Old River rooms"));
  assert.ok(guide.includes("goes on your <b>public blocklist</b>"));

  // Private room modal leftovers removed
  assert.equal(html.includes("Public River channel"), false);
  assert.equal(html.includes("BEGIN RIVER IDENTITY"), false);
});
