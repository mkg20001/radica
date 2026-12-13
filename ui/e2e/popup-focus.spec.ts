import { test, expect, type Page } from "./offline.ts";

// TASK-092: a popup keeps the focus and hides the page behind it, closing it gives the focus back, pages name the tab.

const post = (p: Page) => p.locator("#single-post-modal");
const focused = (p: Page) => p.evaluate(() => document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName || "");
/** Nothing may be left dead once every popup is closed. */
const expectAllAlive = (p: Page) => expect(p.locator("[inert]")).toHaveCount(0);
const expectFocusIn = (p: Page, sel: string) => expect.poll(() => p.evaluate((s) => !!document.activeElement?.closest(s), sel), { message: `focus inside ${sel}` }).toBe(true);
const show = (p: Page, sel: string, display = "flex") => p.evaluate(([s, d]) => void (document.querySelector<HTMLElement>(s)!.style.display = d), [sel, display]);

async function signIn(page: Page) {
  await page.goto("/");
  const guestSignIn = page.locator("#guest-signin-btn");
  const createKey = page.getByRole("button", { name: "Create New Keypair" });
  await expect(guestSignIn.or(createKey)).toBeVisible();
  if (await guestSignIn.isVisible()) await guestSignIn.click();
  await createKey.click();
  await expect(page.locator("#identity-modal")).toBeHidden({ timeout: 20_000 });
  await page.click("#welcome-skip-btn");
  await expect(page.locator("#welcome-modal")).toBeHidden({ timeout: 15_000 });
}

/** A post by someone else, as the network would deliver it; returns its card in the feed. */
async function strangerPost(page: Page, media_uri?: string) {
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.evaluate(async ({ tag, media_uri }) => {
    const { freenet } = await import("/src/freenet.ts");
    const { solvePoW, postIdWithPow, POST_POW_BITS } = await import("/src/pow.ts");
    const author = Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
    const ts = Date.now() - 1000;
    const f = freenet as unknown as { handlePeerEvent(d: unknown): void; knownPeers: Record<string, unknown> };
    f.knownPeers[author] = { display_name: "Zelda Quill" };
    const id = postIdWithPow(ts, await solvePoW(author, ts, POST_POW_BITS));
    f.handlePeerEvent({ type: "post", post: { id, author, category: media_uri ? "moment" : "thought", caption: `stranger ${tag}`, media_uri, timestamp: ts, sig: "", is_nsfw: false, likes: {}, comments: {} } });
  }, { tag, media_uri });
  const card = page.locator("#posts-container .gram-card", { hasText: tag }).first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

async function openDetail(page: Page, card: Awaited<ReturnType<typeof strangerPost>>) {
  await card.locator(".post-more summary").click();
  await card.locator(".open-single-post-btn").click();
  await expect(post(page).locator(".gram-card")).toBeVisible();
  await expectFocusIn(page, "#single-post-modal");
}

/** An item of the detail's ⋯ menu, by mouse: the action row must fit in the card. */
async function detailMenu(page: Page, item: string) {
  const more = post(page).locator(".post-more");
  if (!(await more.evaluate((d: HTMLDetailsElement) => d.open))) await more.locator("summary").click();
  await more.locator(item).click();
}

test("every popup takes the focus, keeps Tab inside and gives the focus back however it closes", async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page);
  const ids = await page.evaluate(() => [...document.querySelectorAll(".modal-overlay")].map((m) => `#${m.id}`));
  expect(ids.length).toBe(13);
  const opener = page.locator("#open-mail-btn");
  for (const id of ids) {
    await opener.focus();
    await show(page, id);
    await expectFocusIn(page, id);
    // every stop of the focus; <body>, the browser's own stop between the last control and the first, fires no focusin
    await page.evaluate(() => {
      const w = window as unknown as { stops: Element[] };
      if (!w.stops) document.addEventListener("focusin", (e) => w.stops.push(e.target as Element), true);
      w.stops = [];
    });
    for (const key of ["Tab", "Shift+Tab"]) for (let i = 0; i < 30; i++) await page.keyboard.press(key);
    const outside = await page.evaluate((s) => (window as unknown as { stops: Element[] }).stops.filter((e) => !e.closest(s)).map((e) => e.id || e.className || e.tagName), id);
    expect(outside, id).toEqual([]);

    const closers: [string, () => Promise<unknown>][] = [
      ["code", () => show(page, id, "none")],
      ["Escape", () => page.keyboard.press("Escape")],
      ["button", () => page.locator(`${id} :is([id$="-close-btn"], [id$="-cancel-btn"])`).first().click()],
      ["outside", () => page.mouse.click(3, 3)],
    ];
    for (const [way, close] of closers) {
      if (await page.locator(id).isHidden()) {
        await opener.focus();
        await show(page, id);
        await expectFocusIn(page, id);
      }
      await close();
      await expect(page.locator(id), `${id} closed by ${way}`).toBeHidden();
      await expect(opener, `${id} closed by ${way}`).toBeFocused();
      await expectAllAlive(page);
    }
  }
});

test("before the page behind is inert (first paint), the popup already keeps the focus and leaves nothing behind", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => {
    const w = window as unknown as { held: FrameRequestCallback[]; release(): Promise<void> };
    const real = window.requestAnimationFrame;
    const hold = (cb: FrameRequestCallback) => w.held.push(cb);
    w.held = [];
    window.requestAnimationFrame = hold;
    w.release = async () => {
      for (const cb of w.held.splice(0)) cb(performance.now());
      await new Promise<void>((r) => real(() => setTimeout(r, 20)));
    };
  });
  const release = () => page.evaluate(() => (window as unknown as { release(): Promise<void> }).release());
  const opener = page.locator("#open-mail-btn");
  const inert = page.locator("[inert]");

  for (const key of ["Tab", "Shift+Tab"]) {
    await opener.focus();
    await show(page, "#shortcuts-modal");
    await expectFocusIn(page, "#shortcuts-modal");
    await expect(inert).toHaveCount(0); // the gap is really open
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(key);
      expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement!.closest("#shortcuts-modal")), key).toBe(true);
    }
    expect(await inert.count()).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    await release();
    await expectAllAlive(page);
  }

  // closed before it was applied
  await show(page, "#shortcuts-modal");
  await expectFocusIn(page, "#shortcuts-modal");
  await show(page, "#shortcuts-modal", "none");
  await expect(opener).toBeFocused();
  await release();
  await expectAllAlive(page);

  // a second popup over the first
  await show(page, "#single-post-modal");
  await expectFocusIn(page, "#single-post-modal");
  await show(page, "#board-picker-modal");
  await expectFocusIn(page, "#board-picker-modal");
  await expect(inert).toHaveCount(0);
  await release();
  await expect(page.locator("#single-post-modal")).toHaveAttribute("inert");
  expect(await page.locator("#board-picker-modal").evaluate((m) => !!m.closest("[inert]"))).toBe(false);
  await show(page, "#board-picker-modal", "none");
  await expect(page.locator("#single-post-modal")).not.toHaveAttribute("inert");
  await expectFocusIn(page, "#single-post-modal");
  await release();
  expect(await opener.evaluate((o) => !!o.closest("[inert]"))).toBe(true);
  await show(page, "#single-post-modal", "none");
  await expect(opener).toBeFocused();
  await release();
  await expectAllAlive(page);

  // code moves the focus to the page behind
  await show(page, "#shortcuts-modal");
  await expectFocusIn(page, "#shortcuts-modal");
  await page.locator("#post-caption").evaluate((t: HTMLElement) => t.focus());
  await release();
  await expectFocusIn(page, "#shortcuts-modal");
});

test("a confirm, a toast, the GIF picker and the version dialogs work above a popup", async ({ page }) => {
  await signIn(page);
  await openDetail(page, await strangerPost(page));

  // in-app confirm: Cancel has the focus when it is a dangerous one, the popup below is out of reach
  const answer = page.evaluate(async () => { const d = await import("/src/dialogs.ts"); d.showToast("a toast over a popup", "info", 60_000); return d.confirmDialog("Sure?", { danger: true }); });
  await expect(page.locator("[data-dialog-cancel]")).toBeFocused();
  expect(await post(page).evaluate((m: HTMLElement) => m.inert)).toBe(true);
  expect(await page.locator("#toast-container").evaluate((t) => !!t.closest("[inert]"))).toBe(false);
  await expect(page.getByText("a toast over a popup")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await answer).toBe(false);
  await expect(post(page)).toBeVisible();
  await expectFocusIn(page, "#single-post-modal");

  await page.evaluate(async () => (await import("/src/gifPicker.ts")).openGifPicker({ onSelect() {} }));
  await expect(page.locator(".gif-picker-overlay input").first()).toBeFocused();
  expect(await page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest(".gif-picker-overlay"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".gif-picker-overlay")).toHaveCount(0);
  await expect(post(page)).toBeVisible();
  await expectFocusIn(page, "#single-post-modal");

  // a new web build, found while the reader types: Enter must not reload, Escape closes only the dialog
  await page.route("**/version.json*", (r) => r.fulfill({ json: { build: "newer", updates: [] } }));
  await page.evaluate(() => ((window as unknown as { alive: boolean }).alive = true));
  await post(page).locator("textarea.comment-input").focus();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#version-modal")).toBeVisible();
  await expectFocusIn(page, "#version-modal");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { alive?: boolean }).alive)).toBe(true);
  await expect(page.locator("#version-modal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#version-modal")).toHaveCount(0);
  await expect(post(page)).toBeVisible();
  await expect(post(page).locator("textarea.comment-input")).toBeFocused();

  await page.evaluate(async () => (await import("/src/versionCheck.ts")).showNativeUpdateModal("9.9.9", "https://example.invalid"));
  await expectFocusIn(page, "#native-update-modal");
  await page.keyboard.press("Escape");
  await expect(page.locator("#native-update-modal")).toHaveCount(0);
  await expect(post(page)).toBeVisible();
});

test("stacked over the post detail: board picker, Share and a photo close one at a time", async ({ page }) => {
  await signIn(page);
  await openDetail(page, await strangerPost(page, "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="));
  const centreIn = (sel: string) => page.evaluate((s) => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest(s), sel);

  for (const way of ["Escape", "Back"]) {
    await detailMenu(page, ".save-to-board-btn");
    await expectFocusIn(page, "#board-picker-modal");
    expect(await centreIn("#board-picker-modal")).toBe(true);
    if (way === "Escape") await page.keyboard.press("Escape");
    else {
      await page.evaluate(() => history.pushState({ radica: "page" }, "")); // as when a page is open underneath: popups add no step
      await page.goBack();
    }
    await expect(page.locator("#board-picker-modal")).toBeHidden();
    await expect(post(page)).toBeVisible();
    await expectFocusIn(page, "#single-post-modal");
    await expect(post(page)).not.toHaveAttribute("inert");
  }

  await post(page).locator(".share-post-btn").click();
  await expectFocusIn(page, "#share-post-modal");
  expect(await centreIn("#share-post-modal")).toBe(true);
  await page.click("#share-post-done-btn");
  await expect(page.locator("#share-post-modal")).toBeHidden();
  await expect(post(page).locator(".share-post-btn")).toBeFocused();

  await post(page).locator(".gram-media img").first().click();
  await expect(page.getByRole("dialog", { name: "Photo" })).toBeVisible();
  await expectFocusIn(page, ".lightbox");
  expect(await centreIn(".lightbox")).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".lightbox")).toHaveCount(0);
  await expect(post(page)).toBeVisible();
  await expectFocusIn(page, "#single-post-modal");

  await page.keyboard.press("Escape");
  await expect(post(page)).toBeHidden();
  await expectAllAlive(page);
});

test("a video opens over Moments as a named dialog, with its Close button in reach", async ({ page }) => {
  test.setTimeout(120_000); // two or three posts and many steps
  await signIn(page);
  await strangerPost(page, `radica-video:${"a".repeat(64)}:${"b".repeat(64)}`);
  await page.click("#open-media-btn");
  const play = page.locator("#media-grid-container .video-load").first();
  for (const way of ["button", "Escape", "Back"]) {
    await play.click();
    await expect(page.getByRole("dialog", { name: "Video" })).toBeVisible();
    await expectFocusIn(page, ".lightbox");
    await page.keyboard.press("Tab");
    await expect(page.locator(".video-lightbox-close")).toBeFocused();
    if (way === "button") await page.keyboard.press("Enter");
    else if (way === "Escape") await page.keyboard.press("Escape");
    else await page.goBack();
    await expect(page.locator(".lightbox")).toHaveCount(0);
    await expect(page.locator("#media-modal")).toBeVisible();
    await expectAllAlive(page);
    await expectFocusIn(page, "#media-modal");
  }
});

test("the @ list, Report and Hide work from the post detail", async ({ page }) => {
  test.setTimeout(120_000); // two or three posts and many steps
  await signIn(page);
  const card = await strangerPost(page);
  await openDetail(page, card);
  const box = post(page).locator("textarea.comment-input");
  await box.click();
  await page.keyboard.type("hi @zel");
  const option = page.locator(".mention-menu .mention-option").first();
  await expect(option).toHaveText("Zelda Quill");
  expect(await option.evaluate((o) => { const r = o.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === o; })).toBe(true);
  await option.click();
  await expect(box).toHaveValue("hi @Zelda Quill ");
  await expect(box).toBeFocused();

  // Cancel first: back on the post, nothing hidden
  await detailMenu(page, ".report-post-btn");
  await expect(page.locator(".app-dialog-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".app-dialog")).toHaveCount(0);
  await expect(post(page)).toBeVisible();
  await expectFocusIn(page, "#single-post-modal .post-more"); // Report, or the button of its menu if that closed

  await detailMenu(page, ".report-post-btn");
  await page.locator(".app-dialog-input").fill("spam");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Post reported.")).toBeVisible({ timeout: 20_000 });
  await expect(card).toHaveCount(0);
  await expect(post(page)).toContainText("hidden");
  // the report redraws the detail under the focus, which drops to <body>: Tab may pass the browser's own stop, never the page
  const stops: string[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    stops.push(await page.evaluate(() => (document.activeElement!.closest("#single-post-modal") ? "popup" : document.activeElement!.id || document.activeElement!.tagName)));
  }
  expect(stops).toContain("popup");
  expect(stops.filter((s) => s !== "popup" && s !== "BODY")).toEqual([]);
  await page.keyboard.press("Escape");
  await expectAllAlive(page);

  const other = await strangerPost(page);
  await openDetail(page, other);
  await detailMenu(page, ".hide-user-btn");
  await page.locator("[data-dialog-ok]").click();
  await expect(other).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(post(page)).toBeHidden();
  await expectAllAlive(page);
  expect(await focused(page)).not.toBe("BODY"); // its card is gone: the feed takes the focus
});

test("the focus finds its way back when the opener was redrawn, or the popup opened another", async ({ page }) => {
  await signIn(page);
  const card = await strangerPost(page);
  await openDetail(page, card);
  await page.evaluate(() => { const c = document.querySelector("#posts-container")!; c.innerHTML = c.innerHTML; });
  await page.keyboard.press("Escape");
  await expect(post(page)).toBeHidden();
  await expectFocusIn(page, "#posts-container .gram-card");

  // closed by the code that opens the next one
  await page.locator("#open-mail-btn").focus();
  await show(page, "#milestones-modal");
  await expectFocusIn(page, "#milestones-modal");
  await page.locator("#milestones-close-btn").focus();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#milestones-modal")!.style.display = "none";
    document.querySelector<HTMLElement>("#shortcuts-modal")!.style.display = "flex";
  });
  await expectFocusIn(page, "#shortcuts-modal");
  await page.keyboard.press("Escape");
  await expect(page.locator("#open-mail-btn")).toBeFocused();
  await expectAllAlive(page);
});

test("pages take the focus, name the tab, and give both back", async ({ page }) => {
  await signIn(page);
  const home = (await page.title()).replace(/^\(\d+\) /, "");
  const titled = (s: string) => expect(page).toHaveTitle(new RegExp(`^(\\(\\d+\\) )?${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  const rail: [string, string, string][] = [
    ["#open-chat-btn", "#chat-modal", "Chat"], ["#open-mail-btn", "#mail-modal", "Mail"], ["#open-notifs-btn", "#notifs-modal", "Activity"],
    ["#open-media-btn", "#media-modal", "Moments"], ["#open-tree-btn", "#tree-modal", "Tree"], ["#open-communities-btn", "#communities-modal", "Communities"],
    ["#open-articles-btn", "#articles-modal", "Articles"], ["#open-music-btn", "#music-modal", "Music"],
  ];
  for (const [i, [btn, modal, name]] of rail.entries()) {
    await page.locator(btn).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(modal)).toBeVisible({ timeout: 20_000 });
    await titled(`${name} · Radica`);
    await expectFocusIn(page, modal);
    await expectAllAlive(page); // a page is not modal
    if (i % 2) await page.goBack();
    else await page.keyboard.press("Escape");
    await expect(page.locator(modal)).toBeHidden();
    await titled(home);
    await expect(page.locator(btn)).toBeFocused();
  }

  // from page to page, then to the feed
  await page.click("#open-mail-btn");
  await page.click("#open-notifs-btn");
  await titled("Activity · Radica");
  await expectFocusIn(page, "#notifs-modal");
  await page.keyboard.press("Escape");
  await titled(home);
  await expect(page.locator("#open-notifs-btn")).toBeFocused();
});

test("the unread count stays in front of the page name", async ({ page }) => {
  await signIn(page);
  await page.evaluate(async () => {
    const { freenet } = await import("/src/freenet.ts");
    const f = freenet as unknown as { me: string; getRoomId(a: string, b: string): string; handlePeerEvent(d: unknown): void };
    const sender = "cd".repeat(32);
    f.handlePeerEvent({ type: "chat", message: { id: "m_unread", room_id: f.getRoomId(f.me, sender), sender, recipient: f.me, text: "unread", timestamp: Date.now(), sig: "" } });
  });
  await expect(page).toHaveTitle(/^\(\d+\) /, { timeout: 20_000 });
  await page.click("#open-mail-btn");
  await expect(page).toHaveTitle(/^\(\d+\) Mail · Radica$/);
  await page.keyboard.press("Escape");
  await expect(page).toHaveTitle(/^\(\d+\) (?!Mail)/);
});

test("a contact saved from Mail leaves the cursor in Subject", async ({ page }) => {
  await signIn(page);
  await page.click("#open-mail-btn");
  await page.click("#mail-new-btn");
  await page.click("#mail-import-contact-btn");
  await expectFocusIn(page, "#mail-contact-modal");
  await page.fill("#mail-contact-name-input", "Ann");
  await page.fill("#mail-contact-addr-input", "a1".repeat(32));
  await page.click("#mail-contact-modal-save-btn");
  await expect(page.locator("#mail-contact-modal")).toBeHidden();
  await expect(page.locator("#mail-subject-input")).toBeFocused();
  await expectAllAlive(page);
});

test("popups inside a page: the newsletter panel and the Messenger's own", async ({ page }) => {
  await signIn(page);
  await page.click("#open-articles-btn");
  await expect(page.locator("#articles-modal")).toBeVisible({ timeout: 20_000 });
  const opener = page.locator("#articles-modal button:visible").first();
  await opener.focus();
  await show(page, "#article-newsletter-panel");
  await expectFocusIn(page, "#article-newsletter-panel");
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement!.closest("#article-newsletter-panel"))).toBe(true);
  }
  await page.click("#article-newsletter-cancel-btn");
  await expect(opener).toBeFocused();
  await expectAllAlive(page);

  await page.click("#open-chat-btn");
  await expect(page.locator("#chat-modal")).toBeVisible();
  for (const [id, close] of [["#rm-safety-modal", "#rm-safety-modal-close"], ["#rm-new-chat-modal", "#rm-new-chat-close"], ["#rm-poll-modal", "#rm-poll-cancel"]]) {
    for (const way of id === "#rm-safety-modal" ? ["button", "outside", "Back"] : ["button", "outside"]) { // one Back step per open page
      await page.evaluate((s) => document.querySelector(s)!.classList.add("open"), id);
      await expectFocusIn(page, id);
      expect(await page.locator("#open-chat-btn").evaluate((b) => !!b.closest("[inert]"))).toBe(true);
      if (way === "button") await page.click(close);
      else if (way === "outside") await page.locator(id).click({ position: { x: 4, y: 4 } });
      else await page.goBack();
      await expect(page.locator(id)).not.toHaveClass(/\bopen\b/);
      await expect(page.locator("#chat-modal")).toBeVisible();
      await expectFocusIn(page, "#chat-modal");
      await expectAllAlive(page);
    }
  }
  // a page opened over one of them, and the switch to Messenger with one open: neither may end up dead
  await page.evaluate(() => document.querySelector("#rm-new-chat-modal")!.classList.add("open"));
  await page.evaluate(() => window.postMessage({ type: "radica_set_app_mode", mode: "messenger" }, "*"));
  await expect(page).toHaveTitle(/^(\(\d+\) )?Radica Messenger$/);
  await show(page, "#settings-modal");
  await expectFocusIn(page, "#settings-modal");
  expect(await page.locator("#settings-modal").evaluate((m) => !!m.closest("[inert]"))).toBe(false);
  await expect(page).toHaveTitle(/^(\(\d+\) )?Settings · Radica Messenger$/);
});

test("opening and closing does not scroll the feed, and only controls show a ring", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => {
    document.getElementById("feed-view")!.append(Object.assign(document.createElement("div"), { style: "height: 3000px" }));
    document.documentElement.style.overflowAnchor = "none"; // a post from another test page must not count as a jump
    window.scrollTo(0, 700);
  });
  const ring = () => page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return s.boxShadow !== "none" || s.outlineStyle !== "none"; });
  await page.keyboard.press("?");
  await expect(page.locator("#shortcuts-modal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#shortcuts-modal")).toBeHidden();
  expect(await page.evaluate(() => scrollY)).toBe(700);

  await page.locator("#open-mail-btn").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  expect(await ring()).toBe(true);
  await show(page, "#mail-tokens-modal");
  await expectFocusIn(page, "#mail-tokens-modal");
  expect(await page.evaluate(() => document.activeElement!.classList.contains("focus-spot"))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe("none");
  expect(await page.evaluate(() => scrollY)).toBe(700);
  await page.keyboard.press("Tab");
  expect(await ring()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("#open-mail-btn")).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(700);
});

test("the first sign-in and the welcome page take the focus and name the tab", async ({ page }) => {
  await page.goto("/");
  const guestSignIn = page.locator("#guest-signin-btn");
  await expect(guestSignIn.or(page.getByRole("button", { name: "Create New Keypair" }))).toBeVisible();
  if (await guestSignIn.isVisible()) await guestSignIn.click();
  await expectFocusIn(page, "#identity-modal");
  await expect(page).toHaveTitle("Identity · Radica");
  await page.getByRole("button", { name: "Create New Keypair" }).click();
  await expect(page.locator("#welcome-modal")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle(/^(\(\d+\) )?Welcome · Radica$/);
  await expectFocusIn(page, "#welcome-modal");
  await page.click("#welcome-skip-btn");
  await expect(page.locator("#welcome-modal")).toBeHidden();
  await expectAllAlive(page);
  expect(await focused(page)).not.toBe("BODY");
});
