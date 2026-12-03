// TASK-050: mentions, the new-chat modal, the room drawer and the inbox moved out of messengerChat.ts. They are DOM factories (their logic is
// covered by messengerLogic tests); what the move must keep is listener order, pinned here on the source text.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const chat = readFileSync(new URL("../src/messengerChat.ts", import.meta.url), "utf8");
const mentions = readFileSync(new URL("../src/messengerMentions.ts", import.meta.url), "utf8");
const newChat = readFileSync(new URL("../src/messengerNewChat.ts", import.meta.url), "utf8");
const drawer = readFileSync(new URL("../src/messengerDrawer.ts", import.meta.url), "utf8");
const inbox = readFileSync(new URL("../src/messengerInbox.ts", import.meta.url), "utf8");

function at(src: string, needle: string): number {
  const i = src.indexOf(needle);
  assert.notEqual(i, -1, `missing: ${needle}`);
  return i;
}

test("createMentions is called before the Enter rule, so mention Enter/Tab wins over send", () => {
  assert.ok(at(chat, "createMentions(") < at(chat, "enterSends("));
});

test("mention Enter/Tab branch stops the later Enter-to-send listener", () => {
  const branch = mentions.slice(at(mentions, 'e.key === "Enter" || e.key === "Tab"'));
  const end = branch.indexOf("}");
  assert.match(branch.slice(0, end), /stopImmediatePropagation\(\)/);
});

test("new-chat listeners bind at the old spot: after createNewChat, before the TTL selector", () => {
  const create = at(chat, "createNewChat(");
  const bind = at(chat, "bindNewChatEvents();");
  assert.ok(create < bind);
  assert.ok(bind < at(chat, `querySelector("#rm-btn-ttl-selector")?.addEventListener("click"`));
});

test("new-chat module writes mobileShowThread only through S (the factory let)", () => {
  assert.equal(newChat.match(/S\.mobileShowThread = true;/g)?.length, 4);
  assert.doesNotMatch(newChat.replace(/S\.mobileShowThread/g, ""), /mobileShowThread\s*=/);
});

test("drawer listeners bind at the old spot: after createDrawer, before the pinned bar listener", () => {
  const create = at(chat, "createDrawer(");
  const bind = at(chat, "bindDrawerEvents();");
  assert.ok(create < bind);
  assert.ok(bind < at(chat, "// Pinned bar interactions"));
});

test("drawer module only reads drawerOpen through S; setDrawer in messengerChat.ts stays the only writer", () => {
  assert.match(drawer, /S\.drawerOpen/);
  assert.doesNotMatch(drawer, /drawerOpen\s*=[^=]/);
});

test("inbox listeners bind at the old spot: after createInbox and the Escape handler, before the conv long-press", () => {
  const create = at(chat, "createInbox(");
  const bind = at(chat, "bindInboxEvents();");
  assert.ok(create < bind);
  assert.ok(at(chat, 'if (e.key === "Escape") closeMenus();') < bind);
  assert.ok(bind < at(chat, "// Long press (touch or mouse)"));
});

test("messengerChat.ts reaches inbox state only through I", () => {
  const bare = chat.replace(/\bI\.(lastConvs|isInboxMomentum|inboxIdleTimer)\b/g, "");
  assert.doesNotMatch(bare, /\bisInboxMomentum\s*=/);
  assert.doesNotMatch(bare, /\binboxIdleTimer\s*=/);
  assert.doesNotMatch(bare, /\blastConvs\b/);
});

test("inbox module exposes setters for the scroll state and leaves the scroll listener to messengerChat.ts", () => {
  assert.match(inbox, /set isInboxMomentum\(/);
  assert.match(inbox, /set inboxIdleTimer\(/);
  assert.doesNotMatch(inbox, /addEventListener\("scroll"/);
});
