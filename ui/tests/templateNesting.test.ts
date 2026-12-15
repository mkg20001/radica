// The chat views are big HTML strings. A tag closed in the wrong place, or a <button> inside a <button>, is not an
// error for the browser: it repairs the tree by moving whole panels out of the layout (it happened, see #166).
// This test does the check the browser does not report.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readStyleCss } from "./readStyleCss.ts";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** What a browser would have to repair in `html`: misnested or unclosed tags, and buttons inside buttons. */
function nestingProblems(html: string): string[] {
  const problems: string[] = [];
  const stack: string[] = [];
  const body = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  for (const [tag, close, rawName] of body.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g)) {
    const name = rawName.toLowerCase();
    if (VOID.has(name) || tag.endsWith("/>")) continue;
    if (!close) {
      if (name === "button" && stack.includes("button")) problems.push(`<button> inside <button>: ${tag.slice(0, 80)}`);
      stack.push(name);
    } else if (stack[stack.length - 1] === name) stack.pop();
    else problems.push(`</${name}> closes <${stack[stack.length - 1] ?? "nothing"}> (open: ${stack.slice(-4).join(" > ")})`);
  }
  if (stack.length) problems.push(`left open: ${stack.join(" > ")}`);
  return problems;
}

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("templates: the Messenger shell nests its tags correctly", () => {
  const shell = read("../src/messengerShell.ts").match(/return `([\s\S]*?)`;/)?.[1];
  assert.ok(shell, "Messenger shell template not found");
  assert.deepEqual(nestingProblems(shell.replace(/\$\{[^}]*\}/g, "")), []);
});

test("templates: index.html nests its tags correctly", () => {
  assert.deepEqual(nestingProblems(read("../index.html")), []);
});

test("templates: the check catches a button inside a button and a misplaced close", () => {
  assert.equal(nestingProblems("<div><button><button>x</button></button></div>").length, 1);
  assert.equal(nestingProblems("<main><div></main></div>").length > 0, true);
  assert.deepEqual(nestingProblems('<div><img src="a"><svg><path d="M0"/></svg><br></div>'), []);
});

test("layout: an open post-more menu lifts content-visibility paint containment on .gram-card", () => {
  const css = readStyleCss();
  assert.match(css, /\.gram-card:has\(\.post-more\[open\]\)\s*\{[^}]*content-visibility:\s*visible;[^}]*z-index:/);
});

test("layout: mobile comment form lets input shrink so Send button never clips off-screen", () => {
  const css = readStyleCss();
  assert.match(css, /\.comment-input-wrap\s*\{[^}]*min-width:\s*0;/);
  assert.match(css, /\.comment-input-wrap\s+\.comment-input\s*\{[^}]*min-width:\s*0;/);
  assert.match(css, /\.comment-submit-btn\s*\{[^}]*flex-shrink:\s*0;/);
});

test("layout: mobile & fullscreen chat tracks visualViewport so keyboard never covers input while keeping HTML5 fullscreen intact", () => {
  const chatCss = read("../src/messengerChat.css");
  assert.match(chatCss, /#chat-modal\.fullscreen\s*\{[^}]*min\(var\(--rm-vvh,\s*calc\(100dvh \/ var\(--ui-zoom, 1\)\)\),\s*calc\(100dvh \/ var\(--ui-zoom, 1\)\)\)/);
  assert.match(chatCss, /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?#chat-modal\s*\{[^}]*min\(var\(--rm-vvh,\s*calc\(100dvh \/ var\(--ui-zoom, 1\)\)\),\s*calc\(100dvh \/ var\(--ui-zoom, 1\)\)\)/);
  const mainTs = read("../src/main.ts");
  const mobileNavTs = read("../src/mobileNav.ts");
  assert.match(mobileNavTs, /syncMobileViewport/);
  assert.doesNotMatch(mainTs, /exitFullscreen\(\)[\s\S]*?exitingFullscreenForInput/);
  assert.doesNotMatch(mobileNavTs, /exitFullscreen\(\)[\s\S]*?exitingFullscreenForInput/);
  const storageTs = read("../src/storage.ts");
  assert.equal(storageTs.includes("replaceState(null,"), false, "safeStorage must preserve history.state for mobile Back navigation");
});

test("layout: community banner actions wrap and never clip off-screen on mobile", () => {
  const css = readStyleCss();
  assert.match(css, /\.comm-banner-actions\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(css, /\.community-header-banner\s*\{[^}]*overflow:\s*hidden;/);
});

test("layout: full width mode expands container and preserves messenger chat responsiveness", () => {
  const css = readStyleCss();
  assert.match(css, /html\[data-fullwidth="true"\]\s+\.container\s*\{[^}]*max-width:\s*100%/);
  const chatCss = read("../src/messengerChat.css");
  assert.match(chatCss, /html\[data-fullwidth="true"\]\s+#chat-modal\s+\.rm-messages-track/);
  const prefsTs = read("../src/preferences.ts");
  assert.match(prefsTs, /radica_fullwidth/);
  assert.match(prefsTs, /export function applyFullWidth/);
  const chatGlueTs = read("../src/chatGlue.ts");
  assert.match(chatGlueTs, /applyFullWidth/);
});

test("layout: mobile mail is full screen and hides bottom rail like chat", () => {
  const mailCss = read("../src/mail.css");
  assert.match(mailCss, /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?#mail-modal\s*\{[^}]*position:\s*fixed/);
  assert.match(mailCss, /#mail-modal\s*\{[^}]*min\(var\(--rm-vvh,\s*calc\(100dvh \/ var\(--ui-zoom, 1\)\)\),\s*calc\(100dvh \/ var\(--ui-zoom, 1\)\)\)/);
  const styleCss = readStyleCss();
  assert.match(styleCss, /body\.mail-open\s+\.rail\s*\{[^}]*display:\s*none\s*!important/);
  const mainTs = read("../src/main.ts");
  assert.match(mainTs, /document\.body\.classList\.toggle\("mail-open",\s*mailOpen\)/);
});

test("typography: headings consistently render in Fraunces display font across all child elements", () => {
  const styleCss = readStyleCss();
  assert.match(styleCss, /--font-serif:\s*var\(--font-display\);/);
  assert.match(styleCss, /h1\s*\*,[\s\S]*?h2\s*\*,[\s\S]*?h3\s*\*[\s\S]*?font-family:\s*inherit/);
  assert.match(styleCss, /\.mail-title[\s\S]*?font-family:\s*var\(--font-display\)/);
  const mailCss = read("../src/mail.css");
  assert.match(mailCss, /\.mail-title\s*\{[\s\S]*?font-family:\s*var\(--font-display\)/);
});

function extractSvgInner(html: string, markerRegex: RegExp): string {
  const match = html.match(markerRegex);
  assert.ok(match, `Missing expected section matching ${markerRegex}`);
  const tail = html.slice(match.index!);
  const svgMatch = tail.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/);
  assert.ok(svgMatch, `Missing <svg> after ${markerRegex}`);
  return svgMatch[1].replace(/\s+/g, " ").trim();
}

test("ui consistency: sidebar rail icons match page and modal headers", () => {
  const indexHtml = read("../index.html");
  const messengerTs = read("../src/messengerShell.ts");
  const mainTs = read("../src/main.ts");

  const pairs: Array<[string, RegExp, string, RegExp]> = [
    ["notifs", /id="open-notifs-btn"/, "notifs-modal", /id="notifs-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["identity", /id="open-identity-btn"/, "identity-modal", /id="identity-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["media", /id="open-media-btn"/, "media-modal", /id="media-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["tree", /id="open-tree-btn"/, "tree-modal", /id="tree-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["communities", /id="open-communities-btn"/, "communities-modal", /id="communities-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["updates", /id="updates-open-btn"/, "updates-modal", /id="updates-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["greenhouse", /id="greenhouse-open-btn"/, "greenhouse-modal", /id="greenhouse-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["blocklists", /id="blocklists-open-btn"/, "blocklists-modal", /id="blocklists-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["guide", /id="guide-open-btn"/, "guide-modal", /id="guide-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["settings", /id="settings-open-btn"/, "settings-modal", /id="settings-modal"[\s\S]{0,600}?<(?:h2|h3)\b/],
    ["mail", /id="open-mail-btn"/, "mail-modal", /id="mail-modal"[\s\S]{0,600}?class="mail-title"/],
  ];

  for (const [name, railRe, modalLabel, headerRe] of pairs) {
    const railSvg = extractSvgInner(indexHtml, railRe);
    const headerSvg = extractSvgInner(indexHtml, headerRe);
    assert.equal(headerSvg, railSvg, `Rail icon for '${name}' does not match '${modalLabel}' header icon`);
  }

  // Messenger chat header matches rail chat icon
  const chatRailSvg = extractSvgInner(indexHtml, /id="open-chat-btn"/);
  const chatHeaderSvg = extractSvgInner(messengerTs, /class="rm-inbox-title"/);
  assert.equal(chatHeaderSvg, chatRailSvg, "Messenger chat header icon does not match rail chat button icon");

  // Modals without rail counterparts still include header SVG icons
  for (const modalId of ["profile-modal", "milestones-modal", "create-comm-modal", "welcome-modal"]) {
    const re = new RegExp(`id="${modalId}"[\\s\\S]{0,600}?<(?:h2|h3)\\b`);
    const svg = extractSvgInner(indexHtml, re);
    assert.ok(svg.length > 0, `${modalId} header is missing an SVG icon`);
  }

  // Dynamic title updates preserve header <svg> via inner <span>
  assert.match(indexHtml, /id="blocklists-modal-title"[^>]*>[\s\S]*?<svg[\s\S]*?<span[^>]*id="blocklists-modal-title-text"/);
  assert.match(indexHtml, /id="create-comm-title"[^>]*>[\s\S]*?<svg[\s\S]*?<span[^>]*id="create-comm-title-text"/);
  assert.match(mainTs, /blocklistsModalTitle\.querySelector\("span"\)/);
  assert.match(read("../src/communities.ts"), /createCommTitle\.querySelector\("span"\)/);
});

test("moments: header, composer, filter toolbar, and card grid styling", () => {
  const indexHtml = read("../index.html");
  const styleCss = readStyleCss();
  const mainTs = read("../src/main.ts");

  assert.match(indexHtml, /id="media-modal"[\s\S]*?class="moments-header"/);
  assert.match(indexHtml, /id="moments-count-pill"/);
  assert.match(indexHtml, /id="media-quick-post"[^>]*class="moments-composer"/);
  assert.match(indexHtml, /id="moments-toolbar"[\s\S]*?data-mfilter="all"[\s\S]*?data-mfilter="photos"[\s\S]*?data-mfilter="videos"[\s\S]*?data-mfilter="following"/);

  for (const selector of [
    /\.moments-header\s*\{/,
    /\.moments-composer\s*\{/,
    /\.moments-toolbar\s*\{/,
    /#media-grid-container\.media-grid\s*\{/,
    /\.media-multi-badge\s*\{/,
    /\.media-author-row\s*\{/,
    /\.media-caption-snippet\s*\{/,
    /\.media-footer-bar\s*\{/,
    /\.media-empty\s*\{/,
  ]) {
    assert.match(styleCss, selector, `Expected ${selector} in style.css`);
  }

  assert.match(mainTs, /currentMomentsFilter/);
  assert.match(mainTs, /media-author-row/);
  assert.match(mainTs, /media-caption-snippet/);
  assert.match(mainTs, /media-multi-badge/);
  assert.match(mainTs, /media-empty/);
});

test("layout: desktop rail caps max-height across all tabs, prevents button flex-shrink, and groups utility pages", () => {
  const indexHtml = read("../index.html");
  const styleCss = readStyleCss();
  const mainTs = read("../src/main.ts");

  // Desktop rail cap & scrolling apply universally (not gated to body.chat-open / body.mail-open)
  assert.match(
    styleCss,
    /@media\s*\(min-width:\s*769px\)\s*\{[\s\S]*?\.rail\s*\{[^}]*max-height:\s*calc\(calc\(100dvh \/ var\(--ui-zoom, 1\)\)\s*-\s*36px\);[^}]*overflow-y:\s*auto;/
  );
  assert.doesNotMatch(styleCss, /body\.chat-open\s+\.rail\s*\{[^}]*max-height/);
  assert.match(styleCss, /\.rail-btn\s*\{[^}]*flex-shrink:\s*0;/);

  // Utility/illustrative buttons live inside #rail-utility-group
  const utilityMatch = indexHtml.match(/id="rail-utility-group"([\s\S]*?)<!-- phones only/);
  assert.ok(utilityMatch, "Expected #rail-utility-group container inside index.html");
  for (const id of ["open-identity-btn", "blocklists-open-btn", "updates-open-btn", "guide-open-btn"]) {
    assert.ok(utilityMatch[1].includes(`id="${id}"`), `Expected #${id} inside #rail-utility-group`);
  }

  // Settings modal provides the quick-navigation hub to those four sections (with unique IDs)
  for (const id of [
    "settings-to-identity-btn",
    "settings-to-blocklists-btn",
    "settings-to-updates-btn",
    "settings-to-guide-btn",
  ]) {
    const matches = indexHtml.match(new RegExp(`id="${id}"`, "g")) ?? [];
    assert.equal(matches.length, 1, `Expected #settings-modal to contain unique #${id}`);
  }
  assert.match(read("../src/identity.ts"), /settings-to-blocklists-btn/);
  assert.match(read("../src/identity.ts"), /settings-to-updates-btn/);
  assert.match(read("../src/identity.ts"), /settings-to-guide-btn/);
});

test("layout: user profile modal puts the feed-style Wall first and includes Share Wall / View in Feed controls", () => {
  const indexHtml = read("../index.html");
  const styleCss = readStyleCss();
  const mainTs = read("../src/main.ts");

  const wallColIdx = indexHtml.indexOf('class="uview-wall-col"');
  const asideColIdx = indexHtml.indexOf('class="uview-aside-col"');
  assert.ok(wallColIdx > 0 && asideColIdx > wallColIdx, "Expected .uview-wall-col before .uview-aside-col inside #user-profile-modal");

  for (const id of ["uview-share-wall-btn", "uview-open-wall-feed-btn", "pp-share-wall-btn"]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `Expected #${id} in index.html`);
  }

  assert.match(styleCss, /\.uview-layout\s*\{[^}]*grid-template-columns:/);
  assert.match(styleCss, /@media\s*\(\s*max-width:\s*1200px\s*\)[^{]*\{[\s\S]*\.uview-modal-card/);
  // the 🔗 Connections tab swaps the aside in full-width the same way on every screen width, not only mobile
  assert.match(styleCss, /\.uview-tab-connections\s*\{[^}]*display:\s*inline-flex/);
  assert.match(styleCss, /\.uview-layout:not\(\.uview-show-connections\)\s*\.uview-aside-col\s*\{[^}]*display:\s*none/);
  assert.match(styleCss, /\.uview-layout\.uview-show-connections\s*#uview-posts-gallery\s*\{[^}]*display:\s*none/);
  assert.match(mainTs, /copyUserWallLink/);
  assert.match(mainTs, /openAuthorWallInFeed/);
});

test("mail: contacts folder button, address book view, and contact management controls", () => {
  const indexHtml = read("../index.html");
  const mainTs = read("../src/main.ts");
  const mailCss = read("../src/mail.css");

  for (const id of [
    "mail-folder-contacts-btn",
    "mail-contacts-badge",
    "mail-contacts-view",
    "mail-contacts-list",
    "mail-contacts-add-btn",
    "mail-contacts-mobile-back-btn",
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `Expected #${id} in index.html`);
  }

  assert.match(read("../src/mailGlue.ts"), /renderMailContacts/);
  assert.match(read("../src/mailGlue.ts"), /deleteMailContact/);
  assert.match(mailCss, /\.mail-contact-card/);
  assert.match(mailCss, /\.mail-contact-del-btn/);
  assert.match(mailCss, /\.mail-suggestion-del-btn/);
});

test("ui improvements: clean Mail header, camera input, smooth tree, Markdown profile bio, Single Post View, and anchored deep links", () => {
  const indexHtml = read("../index.html");
  const styleCss = readStyleCss();
  const mailCss = read("../src/mail.css");
  const mainTs = read("../src/main.ts");
  const treePageTs = read("../src/treePage.ts");

  // 1. Mail header uses "Mail" without Post-Quantum E2EE badge
  assert.ok(!indexHtml.includes("mail-pq-badge"), "Expected .mail-pq-badge removed from index.html");
  assert.ok(!mailCss.includes(".mail-pq-badge"), "Expected .mail-pq-badge rules removed from mail.css");
  assert.match(indexHtml, /class="mail-title"[\s\S]*?>\s*<span>Mail<\/span>/);

  // 2. Moments mobile native camera capture input & fallback
  assert.ok(indexHtml.includes('id="media-camera-input"'));
  assert.ok(indexHtml.includes('capture="environment"'));
  assert.match(mainTs, /triggerNativeCameraCapture/);

  // 3. Living Tree pan/zoom mutates viewBox + CSS GPU transform instead of rebuilding SVG
  assert.match(treePageTs, /applySvgViewBoxOnly/);
  assert.match(treePageTs, /translate3d\(/);
  assert.match(styleCss, /@media\s*\(max-width:\s*768px\),\s*\(pointer:\s*coarse\)[\s\S]*?\.tree-pulse[\s\S]*?animation:\s*none/);

  // 4. Single Post View modal and entry points from Communities + Feed
  for (const id of ["single-post-modal", "single-post-back-btn", "single-post-body", "single-post-jump-feed-btn"]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `Expected #${id} in index.html`);
  }
  assert.match(mainTs, /function\s+openSinglePostModal/);
  assert.match(read("../src/communitiesRail.ts"), /data-raction="open-single"/);

  // 5. Markdown + preserved newlines in profile bio (#pp-bio, #sidebar-bio, #uview-bio)
  assert.ok(indexHtml.includes('id="pp-bio"'));
  assert.match(styleCss, /\.pp-bio\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.match(styleCss, /\.profile-bio\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.match(mainTs, /function\s+setProfileBio/);

  // 5b. TASK-119: My profile header is a grid, actions one row under the info, stacked on narrow screens
  assert.match(styleCss, /\.profile-page-head\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)/);
  assert.match(styleCss, /\.pp-actions\s*\{[^}]*grid-column:\s*2/);
  assert.match(styleCss, /@media\s*\(max-width:\s*600px\)\s*\{[^@]*\.pp-actions\s*\{[^}]*grid-column:\s*1/);
  assert.match(indexHtml, /<div class="pp-actions">/, ".pp-actions must not carry an inline style");
  const head = indexHtml.slice(indexHtml.indexOf('class="profile-page-head"'));
  const headHtml = head.slice(0, head.indexOf('id="pp-edit-btn"') + 20);
  for (const id of ["pp-avatar", "pp-name", "pp-poh-badge", "pp-meta", "pp-bio", "pp-wallets", "pp-posts-count",
    "pp-roots-count", "pp-share-wall-btn", "pp-view-public-btn", "pp-edit-btn"]) {
    assert.ok(headHtml.includes(`id="${id}"`), `Expected #${id} inside .profile-page-head`);
  }

  // 6. Anchored scroll in showMyPost
  assert.match(mainTs, /anchorElementInViewport\s*\(\(\)\s*=>\s*document\.getElementById/);
});

test("mobile polish: no sticky touch hover/active highlights and smooth mobile scrolling", () => {
  const chatCss = read("../src/messengerChat.css");
  const styleCss = readStyleCss();
  const mainTs = read("../src/main.ts");

  assert.match(
    chatCss,
    /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*#chat-modal\s+\.rm-conv-item:hover\s*\{[^}]*background:\s*var\(--rm-bg-hover\)/
  );
  assert.match(
    chatCss,
    /#chat-modal\s+\.rm-workspace:not\(\.mobile-thread-open\)\s+\.rm-conv-item\.active\s*\{\s*background:\s*transparent;/
  );
  // TASK-036: no content-visibility on conversation rows (it made the desktop scrollbar jump)
  assert.doesNotMatch(chatCss, /\.rm-conv-item\s*\{[^}]*content-visibility/);

  assert.doesNotMatch(styleCss, /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.rail\s*\{[^}]*backdrop-filter:/);
  assert.match(
    styleCss,
    /@media\s*\(max-width:\s*768px\),\s*\(pointer:\s*coarse\)[\s\S]*?\.gram-card[\s\S]*?content-visibility:\s*visible;/
  );

  const syncFn = read("../src/mobileNav.ts").match(/function\s+syncMobileViewport\(\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.ok(syncFn.length > 0, "Expected syncMobileViewport() in mobileNav.ts");
  assert.match(syncFn, /currentUiZoom/);
  assert.doesNotMatch(syncFn, /getComputedStyle\s*\(/);

  // Mobile feed header gives .feed-sub ("Your node is online · N roots 🌿") its own full-width grid row
  assert.match(styleCss, /\.status-dot\s*\{[^}]*flex-shrink:\s*0;/);
  assert.match(styleCss, /\.feed-tree-chip\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(
    styleCss,
    /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.feed-head\s*\{[^}]*display:\s*grid;[\s\S]*?\.feed-head\s*>\s*div:first-child\s*\{\s*display:\s*contents;[\s\S]*?\.feed-head\s+\.feed-sub\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;[^}]*white-space:\s*nowrap;/
  );
  assert.match(
    styleCss,
    /\.sort-btn:focus-visible[\s\S]*?@media\s*\(max-width:\s*768px\)\s*\{\s*\.feed-sort-nav\s*\{[^}]*flex-wrap:\s*nowrap;/
  );
});

test("standalone messenger mode exposes identity, profile & settings menu items and hides social chrome", () => {
  const messengerTs = read("../src/messengerChat.ts");
  const shellTs = read("../src/messengerShell.ts");
  const chatCss = read("../src/messengerChat.css");
  const mainTs = read("../src/main.ts");

  for (const id of ["rm-btn-identity", "rm-btn-edit-profile", "rm-btn-settings"]) {
    assert.ok(shellTs.includes(`id="${id}"`), `Expected #${id} in messengerShell.ts`);
  }
  assert.match(messengerTs, /onOpenIdentity/);
  assert.match(messengerTs, /onOpenEditProfile/);
  assert.match(messengerTs, /onOpenSettings/);

  assert.match(mainTs, /data-app-mode",\s*"messenger"/);
  assert.match(mainTs, /getNativeAppMode/);
  assert.match(read("../src/platformBridge.ts"), /getAppMode/);
  assert.match(mainTs, /function\s+openExternalViaNative/);
  assert.match(mainTs, /a\[target="_blank"\]\[href\]/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+\.rail/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+#chat-modal\s*\{[^}]*display:\s*flex\s*!important;/s);

  // Messenger-mode branding, .messenger-hide / .messenger-only rules, and .rail-page stacking/centering
  assert.match(shellTs, /rm-title-icon-messenger/);
  assert.match(shellTs, /<span class="rm-title-text-full">Messages<\/span><span class="rm-title-text-messenger">Radica<\/span>/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+#chat-modal\s+\.rm-title-icon-full/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+#chat-modal\s+\.rm-title-text-messenger/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+\.messenger-hide\s*\{[^}]*display:\s*none\s*!important;/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+\.messenger-only\s*\{[^}]*display:\s*inline;/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+body\.page-open\s+\.main-feed\s*\{[^}]*grid-column:\s*1\s*\/\s*-1\s*!important;/);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+\.rail-page\s*\{[^}]*z-index:\s*600\s*!important;/s);
  assert.match(chatCss, /html\[data-app-mode="messenger"\]\s+\.rail-page\s*>\s*\.modal-card\s*\{[^}]*max-width:\s*680px\s*!important;/);

  // Identity modal handles section & Messenger-tailored modal sections
  const indexHtml = read("../index.html");
  for (const id of ["identity-handle-section", "identity-handle-val", "identity-copy-handle-btn", "identity-handle-input", "identity-handle-claim-btn"]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `Expected #${id} in index.html`);
  }

  const extrasBlock = indexHtml.match(/<div id="profile-social-extras" class="messenger-hide">([\s\S]*?)<\/div>\s*<div style="display: flex; justify-content: flex-end/)?.[1] ?? "";
  assert.ok(extrasBlock.length > 0, "Expected #profile-social-extras.messenger-hide wrapper in #profile-modal");
  for (const id of [
    "modal-delta-input",
    "modal-orto-input",
    "modal-asocial-input",
    "modal-freetunes-input",
    "modal-fh-input",
    "modal-freetree-input",
    "modal-wallets",
    "modal-avatar-input",
  ]) {
    assert.ok(extrasBlock.includes(`id="${id}"`), `Expected #${id} inside #profile-social-extras`);
  }

  for (const id of [
    "identity-fmail-section",
    "supporter-section",
    "settings-rail-shortcuts-section",
    "settings-layout-width-section",
    "settings-to-updates-btn",
    "settings-to-guide-btn",
    "blocklists-tabs",
    "pane-moderation",
  ]) {
    assert.match(
      indexHtml,
      new RegExp(`(?:id="${id}"[^>]*class="[^"]*messenger-hide|class="[^"]*messenger-hide[^"]*"[^>]*id="${id}")`),
      `Expected #${id} to carry .messenger-hide`
    );
  }

  assert.match(mainTs, /const\s+isMessengerMode\s*=\s*\(/);
  assert.match(mainTs, /if\s*\(!isMessengerMode\(\)\)\s*\{[\s\S]*?modalDeltaInput\.value/);
  assert.match(mainTs, /const\s+messengerOnly\s*=\s*isMessengerMode\(\);/);
  assert.match(read("../src/identity.ts"), /if\s*\(!isMessengerMode\(\)\s*&&\s*(?:S\.)?currentIdentity/);
  assert.match(mainTs, /if\s*\(!currentIdentity\s*\|\|\s*isMessengerMode\(\)\)\s*return;/);
  assert.match(mainTs, /const\s+hasReports\s*=\s*!isMessengerMode\(\)/);

  // Android build config & messenger flavor check
  const buildGradle = read("../../apps/android/build.gradle.kts");
  const mainActivity = read("../../apps/android/src/main/java/org/freenet/radica/MainActivity.java");
  assert.match(buildGradle, /buildConfigField\("boolean",\s*"IS_MESSENGER",\s*"true"\)/);
  assert.match(mainActivity, /BuildConfig\.IS_MESSENGER/);
});

test("walkie-talkie push-to-talk and circular video message controls, styles, and Android permissions", () => {
  const shellTs = read("../src/messengerShell.ts");
  const mainTs = read("../src/main.ts");
  const chatCss = read("../src/messengerChat.css");
  const androidManifest = read("../../apps/android/src/main/AndroidManifest.xml");
  const mainActivity = read("../../apps/android/src/main/java/org/freenet/radica/MainActivity.java");

  for (const id of ["rm-btn-walkie", "rm-walkie-bar", "rm-btn-ptt", "rm-btn-vnote", "rm-vnote-recorder", "rm-file-video"]) {
    assert.ok(shellTs.includes(`id="${id}"`), `Expected #${id} in messengerShell.ts`);
  }

  assert.match(read("../src/chatGlue.ts"), /setVoiceEndedHandler/);
  assert.match(chatCss, /@property\s+--value/);
  assert.match(chatCss, /progress\.cm-vnote-ring/);
  assert.match(chatCss, /@supports\s+not\s*\(background-clip:\s*border-area\)/);
  assert.match(chatCss, /@media\s*\(forced-colors:\s*active\)[\s\S]*?forced-color-adjust:\s*none/);

  assert.match(androidManifest, /android\.permission\.CAMERA/);
  assert.match(mainActivity, /RESOURCE_VIDEO_CAPTURE/);
  assert.match(mainActivity, /canRecordVoice/);
  assert.match(mainActivity, /startVoiceRec/);
  assert.match(mainActivity, /ACTION_VIDEO_CAPTURE/);

  const desktopWeb = read("../../apps/desktop/src/web.rs");
  const desktopAudio = read("../../apps/desktop/src/audio.rs");
  const desktopWorkflow = read("../../.github/workflows/desktop.yml");
  const ciWorkflow = read("../../.github/workflows/nodejs.yml");
  assert.match(desktopWeb, /canRecordVoice/);
  assert.match(desktopWeb, /voice:start:/);
  assert.match(desktopWeb, /is_radica_url\(&origin_uri\)/);
  assert.match(desktopAudio, /NativeVoiceController/);
  assert.match(desktopWorkflow, /libasound2-dev/);
  assert.match(desktopWorkflow, /NSMicrophoneUsageDescription/);
  assert.match(ciWorkflow, /libasound2-dev/);
});
