import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

/** The gate must appear between the handler anchor and the first use of the file. */
function gatedBefore(file: string, anchor: string, use: string) {
  const code = src(file);
  const start = code.indexOf(anchor);
  assert.ok(start >= 0, `${file}: anchor ${anchor} not found`);
  const gate = code.indexOf("checkUploadImage(", start);
  const used = code.indexOf(use, start);
  assert.ok(used > start, `${file}: ${use} not found after ${anchor}`);
  assert.ok(gate > start && gate < used, `${file}: ${anchor} uses ${use} before checkUploadImage(`);
}

test("uploadScan: every image upload handler scans before compressing or staging", () => {
  gatedBefore("main.ts", 'modalAvatarFileInput.addEventListener("change"', "compressAvatarFile(");
  gatedBefore("main.ts", "async function stageCommentFile(", "stagedCommentMedia.set(");
  gatedBefore("roomModals.ts", 'privroomAvatarInput.addEventListener("change"', "compressAvatarFile(");
  gatedBefore("messengerDrawer.ts", 'avatarFileInput.addEventListener("change"', "compressAvatarFile(");
  gatedBefore("articlesPage.ts", "composeCoverInput.files?.[0]", "compressCoverImage(");
  gatedBefore("chatMedia.ts", "export async function prepareChatImageFile(", "compressPostImageFile(");
  gatedBefore("communitiesRail.ts", 'redditPostFile.addEventListener("change"', "redditStagedFile = file");
});

test("uploadScan: video-note scan threshold is NSFW_BLOCK, not a literal", () => {
  assert.ok(!src("messengerChat.ts").includes("stopAt: 0.8"), "messengerChat.ts: literal stopAt: 0.8");
  assert.ok(!src("chatMedia.ts").includes("?? 0.8"), "chatMedia.ts: literal ?? 0.8");
});

test("uploadScan: every file that compresses an avatar also runs the upload gate", () => {
  const dir = new URL("../src/", import.meta.url);
  const users = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "avatar.ts" && src(f).includes("compressAvatarFile("));
  assert.ok(users.length >= 3);
  for (const f of users) assert.ok(src(f).includes("checkUploadImage("), `${f} calls compressAvatarFile( without checkUploadImage(`);
});
