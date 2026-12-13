// Popups keep the focus, pages announce themselves (TASK-092): titles, dialog and region markup, the guard's place in
// the boot order. The focus behaviour itself needs a browser: e2e/popup-focus.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { documentTitle } from "../src/pageHash.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const html = read("../index.html").replace(/<!--[\s\S]*?-->/g, "");
const shell = read("../src/messengerShell.ts").replace(/<!--[\s\S]*?-->/g, "");

const tagsWithClass = (src: string, ...classes: string[]): string[] =>
  [...src.matchAll(/<div\b[^>]*>/g)].map((m) => m[0]).filter((t) => (attr(t, "class") ?? "").split(" ").some((c) => classes.includes(c)));
const attr = (tag: string, name: string): string | undefined => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

function assertModalDialog(tag: string, src: string) {
  const id = attr(tag, "id");
  assert.equal(attr(tag, "role"), "dialog", `${id}: role`);
  assert.equal(attr(tag, "aria-modal"), "true", `${id}: aria-modal`);
  const by = attr(tag, "aria-labelledby");
  if (by === undefined) return assert.ok(attr(tag, "aria-label")?.trim(), `${id}: no name`);
  const named = [...src.matchAll(new RegExp(`\\sid="${by}"[^>]*>([\\s\\S]*?)</h\\d>`, "g"))];
  assert.equal(src.split(`id="${by}"`).length - 1, 1, `${id}: #${by} must exist once`);
  assert.ok(named[0]?.[1].replace(/<svg[\s\S]*?<\/svg>|<[^>]+>/g, "").trim(), `${id}: #${by} is empty`);
}

test("documentTitle: page first, home on the feed, unread count in front", () => {
  assert.equal(documentTitle("Mail", 0, "Radica", false), "Mail · Radica");
  assert.equal(documentTitle("Mail", 3, "Radica", false), "(3) Mail · Radica");
  assert.equal(documentTitle(null, 0, "Radica: home", false), "Radica: home");
  assert.equal(documentTitle(null, 12, "Radica: home", false), "(12) Radica: home");
});

test("documentTitle: standalone Messenger keeps its own name", () => {
  assert.equal(documentTitle(null, 0, "Radica Messenger", true), "Radica Messenger");
  assert.equal(documentTitle(null, 2, "Radica Messenger", true), "(2) Radica Messenger");
  assert.equal(documentTitle("Settings", 2, "Radica Messenger", true), "(2) Settings · Radica Messenger");
});

test("every popup in index.html is a modal dialog with a name", () => {
  const popups = tagsWithClass(html, "modal-overlay", "article-nl-panel");
  assert.equal(popups.length, 14); // 13 .modal-overlay and the newsletter panel
  for (const tag of popups) assertModalDialog(tag, html);
});

test("the Messenger's three popups are modal dialogs with a name", () => {
  const popups = tagsWithClass(shell, "rm-modal-backdrop");
  assert.deepEqual(popups.map((t) => attr(t, "id")), ["rm-safety-modal", "rm-new-chat-modal", "rm-poll-modal"]);
  for (const tag of popups) assertModalDialog(tag, shell);
});

test("every page is a named region, never modal", () => {
  const pages = tagsWithClass(html, "chat-page", "rail-page");
  assert.equal(pages.length, 19);
  for (const tag of pages) {
    assert.equal(attr(tag, "role"), "region", tag);
    assert.ok(attr(tag, "aria-label")?.trim(), tag);
    assert.equal(attr(tag, "aria-modal"), undefined, tag);
  }
  const labels = pages.map((t) => attr(t, "aria-label"));
  assert.equal(new Set(labels).size, labels.length, "two pages share a title");
});

test("the focus guard starts after the rail observers and before the version check", () => {
  const main = read("../src/main.ts");
  const at = ["\ninitMobileNav(", "\ninstallFocusGuard();", "\nstartVersionCheck();"].map((s) => main.indexOf(s));
  assert.ok(at.every((i) => i >= 0), String(at));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
});

test("the guard finds every popup and page: in the page when it starts, or added to <body> by script", () => {
  // It lists index.html and the Messenger shell once, then only looks at the children of <body> (modals.ts).
  const layer = "(?:modal-overlay|rm-modal-backdrop|article-nl-panel|app-dialog-backdrop|lightbox|rail-page|chat-page)(?![\\w-])";
  const built: string[] = [];
  for (const file of readdirSync(new URL("../src/", import.meta.url), { recursive: true }).map(String).filter((f) => f.endsWith(".ts"))) {
    const src = read(`../src/${file.replaceAll("\\", "/")}`);
    if (file !== "messengerShell.ts")
      assert.doesNotMatch(src, new RegExp(`class=\\\\?["'][^"'>]*\\b${layer}`), `${file}: a popup in a template is missed by the guard`);
    for (const m of src.matchAll(new RegExp(`(\\w+)\\.(?:className\\s*=\\s*|classList\\.add\\(|setAttribute\\("class",\\s*)["'\`][^"'\`]*(?<![\\w-])${layer}`, "g"))) {
      built.push(file);
      assert.match(src.slice(m.index), new RegExp(`document\\.body\\.append(?:Child)?\\(${m[1]}\\)`), `${file}: ${m[1]} must be a child of <body>`);
    }
  }
  assert.deepEqual(built.sort(), ["dialogs.ts", "gifPicker.ts", "main.ts", "main.ts", "messengerChat.ts", "versionCheck.ts", "versionCheck.ts"]);
  assert.ok(html.indexOf("/src/main.ts") > 0 && /<script type="module" src="\/src\/main\.ts">/.test(html)); // runs once the whole page is parsed
  const main = read("../src/main.ts");
  const chat = main.indexOf("\ninitChatGlue({"); // builds the Messenger shell
  assert.ok(chat > 0 && chat < main.indexOf("\ninstallFocusGuard();"));
});
