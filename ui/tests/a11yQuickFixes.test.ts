// UX and accessibility quick fixes (TASK-091): IME Enter, empty feed text, toast regions, filter bar roles, contrast.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { feedEmptyText } from "../src/feedEmpty.ts";
import { imeComposing } from "../src/messengerLogic.ts";
import { handleKeyboardShortcut } from "../src/shortcuts.ts";
import { showToast } from "../src/dialogs.ts";
import { readStyleCss } from "./readStyleCss.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const html = read("../index.html").replace(/<!--[\s\S]*?-->/g, "");

test("imeComposing: composing or Safari's 229, not a plain Enter", () => {
  assert.equal(imeComposing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(imeComposing({ isComposing: true }), true);
  assert.equal(imeComposing({ isComposing: false, keyCode: 229 }), true);
  assert.equal(imeComposing({ isComposing: false, keyCode: 13 }), false);
  assert.equal(imeComposing({ isComposing: false }), false);
});

test("imeComposing: every Enter handler of the plan checks it before it acts", () => {
  // [file, text that opens the handler, text of its first action]
  const sites: [string, string, string][] = [
    ["communitiesRail", 'redditThreadsContainer.addEventListener("keydown"', "requestSubmit()"],
    ["communities", 'findCommInput.addEventListener("keydown"', 'e.key !== "Enter"'],
    ["messengerNewChat", 'newChatInputEl.addEventListener("keydown"', "startDmFromInput("],
    ["gifPicker", 'input.addEventListener("keydown"', "submitUrl()"],
    ["dialogs", 'dialog.addEventListener("keydown"', 'e.key === "Tab"'],
    ["shortcuts", "(e.ctrlKey || e.metaKey) && e.key === \"Enter\"", "publishBtn"],
    ["mentionPicker", '"keydown"', "e.key ==="],
    ["messengerMentions", 'composerInputEl.addEventListener("keydown"', "e.key ==="],
    ["main", '"welcome-name-input")!.addEventListener("keydown"', ".click()"],
    ["main", '"welcome-handle-input")?.addEventListener("keydown"', ".click()"],
    ["main", 'closest<HTMLTextAreaElement>("textarea.comment-input")', "requestSubmit()"],
  ];
  for (const [file, open, action] of sites) {
    const src = read(`../src/${file}.ts`);
    const at = src.indexOf(open);
    assert.ok(at >= 0, `${file}: handler not found: ${open}`);
    const end = src.indexOf(action, at);
    assert.ok(end > at, `${file}: action not found: ${action}`);
    assert.match(src.slice(at, end), /imeComposing\(e\b/, `${file}: ${open}`);
  }
});

test("Ctrl+Enter publishes, but not while an IME is composing", () => {
  const previous = (globalThis as any).document;
  let clicks = 0;
  (globalThis as any).document = {
    getElementById: (id: string) => (id === "publish-btn" ? { disabled: false, click: () => clicks++ } : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { getAttribute: () => null },
  };
  try {
    const target = { id: "post-caption", tagName: "TEXTAREA", closest: () => null, getAttribute: () => null };
    const press = (over: object) =>
      handleKeyboardShortcut({ key: "Enter", ctrlKey: true, isComposing: false, keyCode: 13, target, preventDefault() {}, ...over } as any);
    press({ isComposing: true });
    press({ keyCode: 229 });
    assert.equal(clicks, 0);
    assert.equal(press({}), true);
    assert.equal(clicks, 1);
  } finally {
    (globalThis as any).document = previous;
  }
});

test("feedEmptyText: the reason, in order", () => {
  const filtered = "No posts match your search or filter.";
  const offline = "Not connected to a Freenet node.";
  const empty = "No posts here yet.";
  const title = (online: boolean, hasPosts: boolean, hasFilter: boolean) => feedEmptyText({ online, hasPosts, hasFilter }).title;
  assert.equal(title(false, true, true), filtered, "posts on the device hidden by a filter: the node is not the reason");
  assert.equal(title(true, true, true), filtered);
  assert.equal(title(false, false, true), offline, "nothing to filter because there is no node");
  assert.equal(title(false, false, false), offline);
  assert.equal(title(true, false, true), filtered);
  assert.equal(title(true, false, false), empty);
  assert.equal(title(true, true, false), empty, "posts exist, but not in this community or wall");

  assert.equal(feedEmptyText({ online: true, hasPosts: true, hasFilter: true }).hint, "Try other words, or clear the filter.");
  assert.equal(
    feedEmptyText({ online: false, hasPosts: false, hasFilter: false }).hint,
    "Only posts stored on this device can show here. Start your node, then reload the page."
  );
  assert.equal(
    feedEmptyText({ online: true, hasPosts: false, hasFilter: false }).hint,
    "New posts appear as your node receives them. You can also publish the first one."
  );
});

test("toasts: both live regions are static, empty and never display: none", () => {
  assert.match(html, /<div id="toast-status" class="toast-region" role="status" aria-atomic="false"><\/div>/);
  assert.match(html, /<div id="toast-alert" class="toast-region" role="alert" aria-atomic="false"><\/div>/);
  for (const id of ["toast-container", "toast-status", "toast-alert"]) assert.equal(html.split(`id="${id}"`).length, 2, `one #${id}`);
  assert.ok(html.indexOf('id="toast-container"') < html.indexOf('src="/src/main.ts"'), "before the app script");
  for (const [, body] of readStyleCss().matchAll(/(?:\.toast-region|#toast-(?:container|status|alert))[^{}]*\{([^}]*)\}/g)) {
    assert.doesNotMatch(body, /display:\s*none/);
  }
});

test("showToast: errors go to the alert region, the others to the status region", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = (globalThis as any).document;
  const got: string[] = [];
  (globalThis as any).document = {
    getElementById: (id: string) => ({ appendChild: (el: any) => got.push(`${id}: ${el.className} ${el.textContent}`) }),
    createElement: () => ({ classList: { add() {} }, remove() {} }),
  };
  try {
    showToast("a");
    showToast("b", "warning");
    showToast("c", "error");
  } finally {
    (globalThis as any).document = previous;
  }
  assert.deepEqual(got, ["toast-status: toast toast-info a", "toast-status: toast toast-warning b", "toast-alert: toast toast-error c"]);
});

test("roles: only real tabs are a tablist; filter bars are labelled groups of pressed buttons", () => {
  const shell = read("../src/messengerShell.ts");
  const tablists = [...html.matchAll(/<[a-z]+\b[^>]*role="tablist"[^>]*>/g)].map((m) => m[0].match(/\sid="([^"]+)"/)?.[1]);
  assert.deepEqual(tablists.sort(), ["greenhouse-tabs", "identity-tabs"]);
  assert.doesNotMatch(shell, /role="tablist"/);

  const bar = (src: string, find: string) => {
    const at = src.indexOf(find);
    assert.ok(at >= 0, `missing ${find}`);
    const start = src.lastIndexOf("<div", at);
    return src.slice(start, src.indexOf("</div>", at));
  };
  const bars: [string, string, boolean][] = [
    [shell, 'id="rm-filter-bar"', true],
    [html, 'id="articles-filter-tabs"', true],
    [html, 'id="music-filter-tabs"', true],
    [html, 'id="events-view-tabs"', true],
    [html, 'id="uview-tabs"', true],
    [html, 'class="apps-filter-row"', true],
    [html, 'id="comm-page-pills"', false], // buttons drawn at run time
    [html, 'id="trending-tags"', false],
  ];
  for (const [src, find, hasButtons] of bars) {
    const el = bar(src, find);
    assert.match(el, /^<div\b[^>]*role="group"[^>]*aria-label="[^"]+"/, find);
    assert.doesNotMatch(el, /role="tab"|aria-selected/, find);
    const buttons = el.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(buttons.length > 0, hasButtons, find);
    for (const b of buttons) assert.match(b, /aria-pressed="(true|false)"/, b);
    if (hasButtons) assert.equal(buttons.filter((b) => b.includes('aria-pressed="true"')).length, 1, `${find}: one pressed at start`);
  }
  assert.doesNotMatch(readStyleCss(), /\.uview-tabs button\[aria-selected/);
});

// Contrast floor: reads the token values the CSS ships, in every theme and accent.
type Rgba = [number, number, number, number];
type Tokens = Record<string, string>;

const split = (s: string) => {
  const out = [""];
  let depth = 0;
  for (const c of s) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && !depth) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((x) => x.trim());
};
function color(value: string, t: Tokens): Rgba {
  const v = value.trim();
  if (v === "transparent") return [0, 0, 0, 0];
  if (v.startsWith("#")) {
    const h = v.length === 4 ? [...v.slice(1)].map((c) => c + c).join("") : v.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const args = split(v.slice(v.indexOf("(") + 1, -1));
  if (v.startsWith("var(")) {
    assert.ok(t[args[0]], `token ${args[0]} not found`);
    return color(t[args[0]], t);
  }
  if (v.startsWith("rgba(")) return args.map(Number) as Rgba;
  const mix = /^(.+) ([\d.]+)%$/;
  assert.ok(v.startsWith("color-mix(in srgb") && mix.test(args[1]), `colour not understood: ${v}`);
  const [, first, pct] = args[1].match(mix)!;
  const [a, b, p] = [color(first, t), color(args[2], t), Number(pct) / 100];
  const alpha = a[3] * p + b[3] * (1 - p);
  return [0, 1, 2].map((i) => (a[i] * a[3] * p + b[i] * b[3] * (1 - p)) / alpha).concat(alpha) as Rgba;
}
const over = (f: Rgba, b: Rgba): Rgba => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1) as Rgba;
const lum = (c: Rgba) => {
  const [r, g, b] = c.slice(0, 3).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgba, b: Rgba) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

/** Custom properties of every rule whose selector list holds exactly one of `selectors`, later selectors winning. */
function tokens(css: string, selectors: string[], base: Tokens = {}): Tokens {
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    (m) => [m[1].split(",").map((s) => s.trim()), m[2]] as const
  );
  const out = { ...base };
  for (const sel of selectors) {
    for (const [list, body] of rules) {
      if (list.includes(sel)) for (const [, k, v] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[k] = v;
    }
  }
  return out;
}
const baseCss = read("../src/styles/01-base.css");
const chatCss = read("../src/messengerChat.css");
const accents = ["", "ocean", "plum", "cyan", "slate"];
const appTokens = (dark: boolean, accent: string) =>
  tokens(baseCss, [
    ":root",
    ...(dark ? ['[data-theme="dark"]'] : []),
    ...(accent ? ["[data-accent]", `[data-accent="${accent}"]`] : []),
    ...(dark && accent ? ['[data-theme="dark"][data-accent]', `[data-theme="dark"][data-accent="${accent}"]`] : []),
  ]);
const atLeast = (min: number, got: number, what: string) => assert.ok(got >= min, `${what}: ${got.toFixed(2)} < ${min}`);

test("contrast: the maths agrees with known WCAG values", () => {
  assert.equal(ratio([0, 0, 0, 1], [255, 255, 255, 1]), 21);
  assert.equal(ratio(color("#767676", {}), color("#fff", {})).toFixed(2), "4.54");
  assert.deepEqual(color("color-mix(in srgb, #000000 25%, #ffffff)", {}), [191.25, 191.25, 191.25, 1]);
  assert.equal(color("color-mix(in srgb, #366c1b 12%, transparent)", {})[3], 0.12);
});

for (const dark of [false, true]) {
  for (const accent of accents) {
    const name = `${dark ? "dark" : "light"}, ${accent || "no accent"}`;
    const app = appTokens(dark, accent);
    const c = (v: string, t = app) => color(`var(${v})`, t);

    test(`contrast, app tokens: ${name}`, () => {
      for (const s of ["--bg", "--card-bg", "--card-footer-bg"]) {
        const soft = over(c("--primary-soft"), c(s));
        atLeast(4.5, ratio(c("--primary"), soft), `--primary on --primary-soft over ${s}`);
        // cards included: the selected row of the Communities directory is muted text on soft over --card-bg
        if (s !== "--card-footer-bg") atLeast(4.5, ratio(c("--text-muted"), soft), `--text-muted on --primary-soft over ${s}`);
      }
      for (const s of ["--bg", "--card-bg", "--card-footer-bg", "--light"]) {
        atLeast(4.5, ratio(c("--primary"), c(s)), `--primary on ${s}`);
        atLeast(4.5, ratio(c("--text-muted"), c(s)), `--text-muted on ${s}`);
      }
      atLeast(4.5, ratio(c("--on-primary"), c("--primary")), "--on-primary on --primary");
      const ring = app["--focus-ring"].match(/^0 0 0 1px var\(--bg\), 0 0 0 3px (.+)$/);
      assert.ok(ring, "ring: a gap in the page colour, then the accent");
      atLeast(3, ratio(over(color(ring[1], app), c("--bg")), c("--bg")), "--focus-ring on --bg");
    });

    test(`contrast, chat tokens: ${name}`, () => {
      const chat = tokens(
        chatCss,
        [
          "#chat-modal",
          ...(dark ? ['[data-theme="dark"] #chat-modal'] : []),
          ...(accent ? ["html[data-accent] #chat-modal", "[data-accent] #chat-modal"] : []),
          ...(dark && accent ? ['html[data-theme="dark"][data-accent] #chat-modal', '[data-theme="dark"][data-accent] #chat-modal'] : []),
        ],
        app
      );
      for (const s of ["--rm-bg-inbox", "--rm-bg-canvas", "--rm-bg-elevated", "--rm-bg-subtle", "--rm-bg-hover"]) {
        atLeast(4.5, ratio(c("--rm-text-muted", chat), c(s, chat)), `--rm-text-muted on ${s}`);
      }
      atLeast(4.5, ratio(c("--rm-text-muted", chat), over(c("--rm-bg-active", chat), c("--rm-bg-inbox", chat))), "active row");
      const header = over(c("--rm-bg-header", chat), c("--rm-bg-canvas", chat));
      for (const [text, bg] of [["--rm-accent", "--rm-accent-soft"], ["--rm-amber-comm", "--rm-amber-soft"], ["--rm-danger", "--rm-danger-soft"]]) {
        atLeast(4.5, ratio(c(text, chat), over(c(bg, chat), header)), `trust badge ${text}`);
      }
    });
  }
}

// The rules that set tokens on the card with the Signal palette on, weakest first. In dark the accent rules come later in
// the file with the same specificity, so they tint the Signal surfaces; in light Signal wins.
const CARD = "#chat-modal .rm-messenger-card";
const signalTokens = (dark: boolean, accent: string) =>
  tokens(
    chatCss,
    dark
      ? [
          `[data-theme="dark"] ${CARD}`,
          ...(accent ? [`[data-accent] ${CARD}`, `html[data-accent] ${CARD}`] : []),
          `[data-theme="dark"] ${CARD}[data-palette="signal"]`,
          ...(accent ? [`[data-theme="dark"][data-accent] ${CARD}`, `html[data-theme="dark"][data-accent] ${CARD}`] : []),
        ]
      : [`html:not([data-theme="dark"]) ${CARD}[data-palette="signal"]`],
    appTokens(dark, accent)
  );
for (const dark of [false, true]) {
  for (const accent of dark ? accents : [""]) {
    test(`contrast, chat tokens: Signal palette, ${dark ? "dark" : "light"}, ${accent || "no accent"}`, () => {
      const t = signalTokens(dark, accent);
      const c = (v: string) => color(`var(${v})`, t);
      for (const s of ["--rm-bg-inbox", "--rm-bg-canvas", "--rm-bg-elevated", "--rm-bg-subtle", "--rm-bg-hover"]) {
        atLeast(4.5, ratio(c("--rm-text-muted"), c(s)), `--rm-text-muted on ${s}`);
      }
      atLeast(4.5, ratio(c("--rm-text-muted"), over(c("--rm-bg-active"), c("--rm-bg-inbox"))), "active row");
      for (const who of ["mine", "theirs"]) {
        atLeast(4.5, ratio(over(c(`--rm-bubble-${who}-meta`), c(`--rm-bubble-${who}`)), c(`--rm-bubble-${who}`)), `${who} meta`);
      }
      const header = over(c("--rm-bg-header"), c("--rm-bg-canvas"));
      atLeast(4.5, ratio(c("--rm-accent"), over(c("--rm-accent-soft"), header)), "trust badge");
    });
  }
}

test("forced colours: an outline replaces the ring that box-shadow loses", () => {
  assert.match(readStyleCss(), /@media \(forced-colors: active\) \{\s*:focus-visible \{ outline: 2px solid Highlight !important;/);
});
