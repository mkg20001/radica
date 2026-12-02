import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The composer uses one card for every post type: the Moment tab only toggles the
// moment-fields panel, it does not switch to a separate composer. This guards that
// contract, since a divergent moments composer is exactly what we removed.

const html = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");
const mainActivity = readFileSync(
  fileURLToPath(new URL("../../apps/android/src/main/java/org/freenet/radica/MainActivity.java", import.meta.url)),
  "utf8"
);
const mainTs = readFileSync(fileURLToPath(new URL("../src/main.ts", import.meta.url)), "utf8");

test("composer has a single card shared by thought, moment and event", () => {
  assert.equal((html.match(/class="composer-card"/g) ?? []).length, 1, "one composer card");
  // Only the main composer tabs (thought, moment, event) should share the card
  const mainTabs = (html.match(/data-type="(thought|moment|event)"/g) ?? []).length;
  assert.equal(mainTabs, 3, "three main composer tabs share the card");
});

test("moment fields live inside the shared composer card", () => {
  const card = html.slice(html.indexOf('class="composer-card"'), html.indexOf('class="composer-actions"'));
  assert.ok(card.includes('id="moment-fields"'), "moment fields are inside the shared card");
  assert.ok(card.includes('id="post-caption"'), "the caption textarea is inside the shared card");
});

test("Moments quick post accepts both images and videos", () => {
  assert.match(html, /id="media-file-input"[^>]*accept="image\/\*,video\/\*"/);
});

test("Android MainActivity supports content:// uploads, multi-MIME pickers, ClipData, and camera photos", () => {
  assert.ok(mainActivity.includes("setAllowContentAccess(true)"), "WebView allows reading picked content:// URIs");
  assert.ok(mainActivity.includes("Intent.EXTRA_MIME_TYPES"), "multi-MIME accept types forwarded via EXTRA_MIME_TYPES");
  assert.ok(mainActivity.includes("Intent.EXTRA_ALLOW_MULTIPLE"), "multiple selection forwarded via EXTRA_ALLOW_MULTIPLE");
  assert.ok(mainActivity.includes("getClipData()"), "onActivityResult extracts ClipData URIs");
  assert.ok(mainActivity.includes("MediaStore.ACTION_IMAGE_CAPTURE"), "native camera photo capture supported");
  assert.ok(mainActivity.includes("CameraCaptureProvider.createCaptureTarget"), "uses CameraCaptureProvider URI for photo capture");
});

test("Android Back gesture integrates with Reels back stack and OnBackInvokedCallback", () => {
  assert.ok(mainActivity.includes("OnBackInvokedCallback"), "Android 13+ predictive back callback registered");
  assert.ok(mainActivity.includes("setCanStepBack"), "NativeStorage exposes setCanStepBack");
  assert.ok(mainActivity.includes("radica_native_back"), "Android dispatches radica_native_back event");
  assert.ok(mainTs.includes('pushBackStep("reels")'), "Entering Reels pushes a dedicated back step");
  assert.ok(readFileSync(new URL("../src/mobileNav.ts", import.meta.url), "utf8").includes("radica_native_back"), "mobileNav.ts handles radica_native_back");
});