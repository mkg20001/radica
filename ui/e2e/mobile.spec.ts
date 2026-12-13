import { test, expect, type Page } from "./offline.ts";

// Run on a phone (playwright.config.ts: the "mobile" project).

async function signIn(page: Page) {
  page.on("dialog", (d) => d.accept());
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

test("on a phone, my picture opens my profile and Communities does not repeat it", async ({ page }) => {
  await signIn(page);
  await page.click("#head-panel-btn");
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".sidebar .profile-preview")).toBeHidden();
  await expect(page.locator(".sidebar .roots-card")).toBeHidden();
  await page.click("#panel-back-btn");
  await page.click("#head-profile-btn");
  await expect(page.locator("#profile-page")).toBeVisible();
});

test("swiping a chat message to the right replies to it, without an @", async ({ page }) => {
  await signIn(page);
  const sender = Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  await page.evaluate(async (sender) => {
    const { freenet } = await import("/src/freenet.ts");
    const f = freenet as unknown as { me: string; getRoomId(a: string, b: string): string };
    const message = { id: `m_${Date.now()}`, room_id: f.getRoomId(f.me, sender), sender, recipient: f.me, text: "hello from a stranger", timestamp: Date.now(), sig: "" };
    (freenet as unknown as { handlePeerEvent(d: unknown): void }).handlePeerEvent({ type: "chat", message });
  }, sender);
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item", { hasText: "hello from a stranger" }).first().click();
  const row = page.locator(".rm-msg-row.theirs", { hasText: "hello from a stranger" }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + 40;
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)!;
    const touch = (cx: number) => [new Touch({ identifier: 1, target: el, clientX: cx, clientY: y })];
    el.dispatchEvent(new TouchEvent("touchstart", { touches: touch(x), bubbles: true }));
    el.dispatchEvent(new TouchEvent("touchmove", { touches: touch(x + 90), bubbles: true }));
    el.dispatchEvent(new TouchEvent("touchend", { touches: [], bubbles: true }));
  }, { x, y });
  await expect(page.locator("#rm-reply-banner")).toHaveClass(/open/);
  await expect(page.locator("#rm-reply-banner-text")).toContainText("hello from a stranger");
  await expect(page.locator("#rm-composer-input")).toHaveValue("");
});

test("swiping a post to the left no longer mentions its author", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `swipe me ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const card = page.locator(".gram-card", { hasText: tag }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  const box = (await card.locator(".gram-card-header").boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width - 60;
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)!;
    const touch = (cx: number) => [new Touch({ identifier: 1, target: el, clientX: cx, clientY: y })];
    el.dispatchEvent(new TouchEvent("touchstart", { touches: touch(x), bubbles: true }));
    el.dispatchEvent(new TouchEvent("touchmove", { touches: touch(x - 90), bubbles: true }));
    el.dispatchEvent(new TouchEvent("touchend", { touches: [], bubbles: true }));
  }, { x, y });
  await expect(card.locator("textarea.comment-input")).toHaveValue("");
});

test("on a phone, Enter inserts a newline without sending and the composer pill stays clean", async ({ page }) => {
  await signIn(page);
  const sender = Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  await page.evaluate(async (sender) => {
    const { freenet } = await import("/src/freenet.ts");
    const f = freenet as unknown as { me: string; getRoomId(a: string, b: string): string };
    const message = { id: `m_${Date.now()}`, room_id: f.getRoomId(f.me, sender), sender, recipient: f.me, text: "hello mobile composer", timestamp: Date.now(), sig: "" };
    (freenet as unknown as { handlePeerEvent(d: unknown): void }).handlePeerEvent({ type: "chat", message });
  }, sender);
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item", { hasText: "hello mobile composer" }).first().click();
  const input = page.locator("#rm-composer-input");
  await expect(input).toBeVisible({ timeout: 20_000 });
  await expect(input).toBeEnabled();

  const metrics = await input.evaluate((el: HTMLTextAreaElement) => ({
    placeholder: el.placeholder,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));

  await input.focus();
  await page.keyboard.type("line one");
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("line one\n");

  await expect(page.locator("#rm-btn-quick-emoji")).toHaveCount(0);
  await expect(page.locator(".rm-input-pill select.draft-translate")).toHaveCount(0);
  await expect(page.locator("#rm-attach-translate select.draft-translate")).toHaveCount(1);

  expect(
    metrics.scrollWidth,
    `placeholder "${metrics.placeholder}" overflows #rm-composer-input (scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth);
});

test("on a phone, Back out of Reels restores the bottom rail", async ({ page }) => {
  await signIn(page);
  const openMedia = page.locator("#open-media-btn");
  if (!(await openMedia.isVisible())) {
    await page.click("#rail-more-btn");
  }
  await openMedia.click();
  await expect(page.locator("#media-modal")).toBeVisible();

  await page.locator('.moments-filter-btn[data-mfilter="reels"]').click();
  await expect(page.locator("body")).toHaveClass(/\breels-fullscreen-mobile\b/);
  await expect(page.locator(".rail")).toBeHidden();

  await page.goBack();
  await expect(page.locator("#media-modal")).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/\breels-fullscreen-mobile\b/);
  await expect(page.locator(".rail")).toBeVisible();

  await page.locator('.moments-filter-btn[data-mfilter="reels"]').click();
  await expect(page.locator("body")).toHaveClass(/\breels-fullscreen-mobile\b/);
  await expect(page.locator(".rail")).toBeHidden();

  await page.goBack();
  await expect(page.locator("#media-modal")).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/\breels-fullscreen-mobile\b/);
  await expect(page.locator(".rail")).toBeVisible();

  await page.goBack();
  await expect(page.locator("#media-modal")).toBeHidden();
  await expect(page.locator(".rail")).toBeVisible();
});

// TASK-092: focus and titles on a phone.

const isField = (page: Page) => page.evaluate(() => !!document.activeElement?.matches("input, textarea, select, [contenteditable]"));
const focusIn = (page: Page, sel: string) => expect.poll(() => page.evaluate((s) => !!document.activeElement?.closest(s), sel), { message: `focus inside ${sel}` }).toBe(true);

test("on a phone, a page opened from More gives the focus back to More and never opens the keyboard", async ({ page }) => {
  await signIn(page);
  for (const [item, modal, name] of [["#settings-open-btn", "#settings-modal", "Settings"], ["#guide-open-btn", "#guide-modal", "Guide"], ["#open-identity-btn", "#identity-modal", "Identity"]]) {
    for (const way of ["Back", "Escape"]) {
      await page.locator("#rail-more-btn").tap();
      await page.locator(item).tap();
      await expect(page.locator(modal)).toBeVisible();
      await focusIn(page, modal);
      expect(await isField(page), `${modal} focused a field`).toBe(false);
      await expect(page).toHaveTitle(new RegExp(`^(\\(\\d+\\) )?${name} · Radica$`));
      if (way === "Back") await page.goBack();
      else await page.keyboard.press("Escape");
      await expect(page.locator(modal)).toBeHidden();
      await expect(page.locator("#rail-more-btn")).toBeFocused();
      await expect(page.locator("[inert]")).toHaveCount(0);
    }
  }
});

test("on a phone, popups focus no field, and Back closes the popup, then the page", async ({ page }) => {
  await signIn(page);
  const ids = await page.evaluate(() => [...document.querySelectorAll(".modal-overlay")].map((m) => `#${m.id}`));
  for (const id of ids) {
    await page.evaluate((s) => void (document.querySelector<HTMLElement>(s)!.style.display = "flex"), id);
    await focusIn(page, id);
    expect(await isField(page), `${id} focused a field`).toBe(false);
    await page.evaluate((s) => void (document.querySelector<HTMLElement>(s)!.style.display = "none"), id);
    await expect(page.locator("[inert]")).toHaveCount(0);
  }
  await page.locator("#open-mail-btn").tap();
  await expect(page.locator("#mail-modal")).toBeVisible();
  await page.locator("#mail-tokens-btn").tap();
  await focusIn(page, "#mail-tokens-modal");
  await page.goBack();
  await expect(page.locator("#mail-tokens-modal")).toBeHidden();
  await expect(page.locator("#mail-modal")).toBeVisible();
  await expect(page.locator("#mail-tokens-btn")).toBeFocused();
  await page.goBack();
  await expect(page.locator("#mail-modal")).toBeHidden();
});

test("standalone Messenger keeps its title at home and names its pages", async ({ page }) => {
  await signIn(page);
  await page.goto("/?app=messenger");
  await expect(page.locator("#chat-modal")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle(/^(\(\d+\) )?Radica Messenger$/);
  expect(await isField(page)).toBe(false);
  await page.locator("#rm-btn-settings").evaluate((b: HTMLElement) => b.click());
  await expect(page.locator("#settings-modal")).toBeVisible();
  await focusIn(page, "#settings-modal");
  await expect(page).toHaveTitle(/^(\(\d+\) )?Settings · Radica Messenger$/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings-modal")).toBeHidden();
  await expect(page).toHaveTitle(/^(\(\d+\) )?Radica Messenger$/);
});

test("on a phone, Comments from Reels return to the feed, and Share opens over it", async ({ page }) => {
  await signIn(page);
  await page.evaluate(async () => {
    const { freenet } = await import("/src/freenet.ts");
    const { solvePoW, postIdWithPow, POST_POW_BITS } = await import("/src/pow.ts");
    const author = "e".repeat(64), ts = Date.now() - 1000;
    const id = postIdWithPow(ts, await solvePoW(author, ts, POST_POW_BITS));
    (freenet as unknown as { handlePeerEvent(d: unknown): void }).handlePeerEvent({ type: "post", post: { id, author, category: "moment", caption: "a reel", media_uri: `radica-video:${"a".repeat(64)}:${"b".repeat(64)}`, timestamp: ts, sig: "", is_nsfw: false, likes: {}, comments: {} } });
  });
  await page.locator("#open-media-btn").evaluate((b: HTMLElement) => b.click());
  await page.locator('.moments-filter-btn[data-mfilter="reels"]').tap();
  await page.locator("#reels-comments-btn").tap();
  await expect(page.locator("#media-modal")).toBeHidden();
  await expect(page.locator("[inert]")).toHaveCount(0);
  expect(await isField(page)).toBe(false);
  await page.locator("#rail-home-btn").evaluate((b: HTMLElement) => b.click()); // the made-up author has no stored feed
  await page.click("#scope-explore-btn");
  const card = page.locator("#posts-container .gram-card", { hasText: "a reel" }).first();
  await expect(card).toBeVisible();
  await card.locator(".share-post-btn").tap();
  await focusIn(page, "#share-post-modal");
  expect(await page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest("#share-post-modal"))).toBe(true);
  expect(await isField(page)).toBe(false);
  await page.locator("#share-post-close-btn").tap();
  await expect(page.locator("#share-post-modal")).toBeHidden();
  await expect(card.locator(".share-post-btn")).toBeFocused();
  await expect(page.locator("[inert]")).toHaveCount(0);
});
