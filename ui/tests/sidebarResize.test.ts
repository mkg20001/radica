import test from "node:test";
import assert from "node:assert/strict";
import { sidebarKey, sidebarWidth } from "../src/sidebarResize.ts";
import { STORAGE_KEY_RULES } from "../src/storageKeys.ts";

test("sidebarResize: below 200 snaps to the avatar rail, above clamps to 260..480", () => {
  for (const raw of [-50, 0, 76, 199.9]) assert.equal(sidebarWidth(raw, 1200), 76);
  assert.equal(sidebarWidth(200, 1200), 260);
  assert.equal(sidebarWidth(330, 1200), 330);
  assert.equal(sidebarWidth(9999, 1200), 480);
});

test("sidebarResize: a small workspace leaves 400px to the thread, never below 260", () => {
  assert.equal(sidebarWidth(480, 800), 400);
  assert.equal(sidebarWidth(480, 600), 260);
  assert.equal(sidebarWidth(480, 0), 260); // chat not visible yet
  assert.equal(sidebarWidth(76, 600), 76);
});

test("sidebarResize: arrows step 16px and cross into and out of the rail", () => {
  assert.equal(sidebarKey("ArrowLeft", 332, 1200), 316);
  assert.equal(sidebarKey("ArrowLeft", 268, 1200), 260);
  assert.equal(sidebarKey("ArrowLeft", 260, 1200), 76);
  assert.equal(sidebarKey("ArrowLeft", 76, 1200), 76);
  assert.equal(sidebarKey("ArrowRight", 76, 1200), 260);
  assert.equal(sidebarKey("ArrowRight", 332, 1200), 348);
  assert.equal(sidebarKey("ArrowRight", 480, 1200), 480);
});

test("sidebarResize: Home is the rail, End the widest, other keys are ignored", () => {
  assert.equal(sidebarKey("Home", 400, 1200), 76);
  assert.equal(sidebarKey("End", 76, 1200), 480);
  assert.equal(sidebarKey("End", 76, 700), 300);
  for (const key of ["Tab", "Enter", "ArrowUp", "a"]) assert.equal(sidebarKey(key, 300, 1200), null);
});

test("sidebarResize: the saved width is durable", () => {
  assert.ok(STORAGE_KEY_RULES.some((r) => r.prefix === "radica_chat_sidebar_w" && r.durable));
});
