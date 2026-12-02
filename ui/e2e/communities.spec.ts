import { test, expect, type Page } from "@playwright/test";

// The r/slug page (TASK-041): a thread posted there is published, and a stranger's thread card has Hide and Report.
// Offline: publishPost keeps the post in the local feed, putMedia keeps the image bytes locally.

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

/** The on-device scanner model can't run in the e2e build (fail closed = every image refused): serve a moderation.ts
 *  whose analyzeImageFile returns `score`. e2e only; the production gate is untouched. */
async function stubScan(page: Page, score: number) {
  await page.route(/\/src\/moderation\.ts(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace(
      "export async function analyzeImageFile(",
      `export async function analyzeImageFile() { return { isNSFW: ${score} >= 0.5, score: ${score}, label: "stub" }; }\nasync function realAnalyzeImageFile(`,
    );
    await route.fulfill({ response: res, body });
  });
}

const hex = () => Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
const tagOf = () => Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");

async function openRadicaCommunity(page: Page) {
  await page.click("#open-communities-btn");
  await page.locator("#reddit-post-comm-select").selectOption("c_radica");
}

/** Posts in my local feed (where publishPost saves them offline) whose caption has `tag`. */
async function localPostsWith(page: Page, tag: string) {
  return page.evaluate(async (tag) => {
    const { freenet } = await import("/src/freenet.ts");
    const f = freenet as unknown as { me: string; getFeed(pk: string): Promise<{ posts: Record<string, { caption: string; media_uri?: string }> }> };
    return Object.values((await f.getFeed(f.me)).posts).filter((p) => p.caption.includes(tag));
  }, tag);
}

test("a thread posted from an r/ page is published and shown once", async ({ page }) => {
  await signIn(page);
  await openRadicaCommunity(page);
  const tag = tagOf();
  await page.fill("#reddit-post-title", `rail thread ${tag}`);
  await page.click("#reddit-publish-btn");
  await expect(page.locator(".reddit-post-card", { hasText: tag })).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => localPostsWith(page, tag).then((p) => p.length), { timeout: 10_000 }).toBe(1);
});

// a 1x1 PNG
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("a thread with an image posted from an r/ page carries the uploaded media", async ({ page }) => {
  await stubScan(page, 0.1);
  await signIn(page);
  await openRadicaCommunity(page);
  const tag = tagOf();
  await page.setInputFiles("#reddit-post-file", { name: "dot.png", mimeType: "image/png", buffer: png });
  await page.fill("#reddit-post-title", `rail image ${tag}`);
  await expect(page.locator("#reddit-publish-btn")).toBeEnabled({ timeout: 20_000 });
  await page.click("#reddit-publish-btn");
  await expect(page.locator(".reddit-post-card", { hasText: tag })).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(async () => (await localPostsWith(page, tag))[0]?.media_uri ?? "", { timeout: 10_000 }).toMatch(/^radica-media:[0-9a-f]{64}$/);
});

test("a flagged image is refused in the r/ composer and removed from the box", async ({ page }) => {
  await stubScan(page, 0.95);
  await signIn(page);
  await openRadicaCommunity(page);
  await page.setInputFiles("#reddit-post-file", { name: "dot.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("Image flagged for adult content.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#reddit-post-preview")).toBeHidden();
  await expect(page.locator("#reddit-post-file")).toHaveValue("");
});

test("a stranger's thread card has Hide (drops it at once) and Report (asks why)", async ({ page }) => {
  await signIn(page);
  const ts = Date.now() - 60_000;
  const [gone, kept] = [tagOf(), tagOf()];
  for (const [id, tag] of [[`post_${ts}_aaaaaa`, gone], [`post_${ts + 1}_bbbbbb`, kept]] as const) {
    await page.evaluate(async (p) => {
      const { freenet } = await import("/src/freenet.ts");
      (freenet as unknown as { handlePeerEvent(d: unknown): void }).handlePeerEvent({ type: "post", post: p });
    }, { id, author: hex(), category: "thought", caption: `stranger thread ${tag}`, timestamp: ts, sig: "", is_nsfw: false, likes: {}, comments: {}, community_id: "c_radica" });
  }
  await openRadicaCommunity(page);

  const goneCard = page.locator(".reddit-post-card", { hasText: gone });
  await goneCard.locator('[data-raction="hide-author"]').click({ timeout: 20_000 });
  await expect(goneCard).toHaveCount(0);

  const keptCard = page.locator(".reddit-post-card", { hasText: kept });
  await keptCard.locator('[data-raction="report"]').click();
  await expect(page.locator("[data-dialog-ok]")).toBeVisible();
});
