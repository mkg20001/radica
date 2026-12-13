import { test, expect, type Page } from "./offline.ts";
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const chat = (p: Page) => p.locator("#chat-modal");

/** A fresh identity made on the page, so the app leaves the sign-in screen. */
async function signIn(page: Page) {
  page.on("dialog", (d) => d.accept());
  await page.goto("/");
  const guestSignIn = page.locator("#guest-signin-btn");
  const createKey = page.getByRole("button", { name: "Create New Keypair" });
  await expect(guestSignIn.or(createKey)).toBeVisible();
  if (await guestSignIn.isVisible()) await guestSignIn.click();
  await createKey.click();
  await expect(page.locator("#identity-modal")).toBeHidden({ timeout: 20_000 });
  await page.click("#welcome-skip-btn"); // a new identity is welcomed first
  await expect(page.locator("#welcome-modal")).toBeHidden({ timeout: 15_000 });
}

test("signing in with a new key leaves the identity page", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("#post-caption")).toBeVisible();
});

test("chat opens in the page, not full screen, and Escape closes it", async ({ page }) => {
  await signIn(page);
  await page.click("#open-chat-btn");
  await expect(chat(page)).toBeVisible();
  await expect(chat(page)).not.toHaveClass(/\bfullscreen\b/);
  await page.keyboard.press("Escape");
  await expect(chat(page)).toBeHidden();
});

test("Back closes an open page and returns to the feed, without leaving Radica", async ({ page }) => {
  await signIn(page);
  const url = page.url();
  await page.click("#open-chat-btn");
  await expect(chat(page)).toBeVisible();
  await page.goBack();
  await expect(chat(page)).toBeHidden();
  await expect(page.locator("#post-caption")).toBeVisible();
  expect(page.url()).toBe(url);
});

test("a long chat scrolls its messages, not the page", async ({ page }) => {
  await signIn(page);
  await page.click("#open-chat-btn");
  await expect(chat(page)).toBeVisible();
  const r = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("#chat-modal .rm-messages-scroller")!;
    for (let i = 0; i < 80; i++) scroller.appendChild(Object.assign(document.createElement("div"), { style: "height: 30px; flex-shrink: 0" }));
    return { page: document.documentElement.scrollHeight, view: innerHeight, inside: scroller.scrollHeight > scroller.clientHeight };
  });
  expect(r.page).toBeLessThanOrEqual(r.view);
  expect(r.inside).toBe(true);
});

test("Escape leaves full screen first, then closes the chat", async ({ page }) => {
  await signIn(page);
  await page.click("#open-chat-btn");
  await page.locator("#chat-fullscreen-btn").evaluate((b: HTMLElement) => b.click()); // its button may be hidden in the messenger layout
  await expect(chat(page)).toHaveClass(/\bfullscreen\b/);
  await page.keyboard.press("Escape");
  await expect(chat(page)).toBeVisible();
  await expect(chat(page)).not.toHaveClass(/\bfullscreen\b/);
  await page.keyboard.press("Escape");
  await expect(chat(page)).toBeHidden();
});

test("the moment composer accepts videos", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("#post-file-picker")).toHaveAttribute("accept", /video\/\*/);
});

test("a thought is planted in the feed", async ({ page }) => {
  await signIn(page);
  const text = `e2e thought ${Math.random().toString(36).slice(2, 8).replace(/\d/g, "x")}`; // no long digit runs: the composer masks them as card numbers
  await page.fill("#post-caption", text);
  await page.getByRole("button", { name: "Plant post" }).click();
  await expect(page.locator(".gram-card", { hasText: text }).first()).toBeVisible({ timeout: 30_000 });
});

test("the supporter panel answers a bad receipt", async ({ page }) => {
  await signIn(page);
  await page.click("#rail-more-btn"); // Identity lives behind More on desktop too
  await page.click("#open-identity-btn");
  await page.click("#identity-tab-extra"); // supporter panel lives on the Extra tab
  await page.fill("#redeem-receipt-input", "RADICA-RECEIPT-V1:not-a-receipt");
  await page.click("#redeem-receipt-btn");
  await expect(page.locator("#redeem-receipt-msg")).not.toHaveText(/^(|Verifying receipt\.\.\.)$/);
  await expect(page.locator("#supporter-active-badge-card")).toBeHidden();
});

test("my post can be edited, and Cancel leaves it as it was", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `before ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const first = page.locator(".gram-card", { hasText: `before ${tag}` }).first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  const card = page.locator(`#${await first.getAttribute("id")}`); // by id: while editing, the text is in a textarea

  await card.locator(".edit-post-btn").click();
  await card.locator(".edit-post-input").fill("discarded");
  await card.locator(".edit-post-cancel").click();
  await expect(card.locator(".edit-post-input")).toHaveCount(0);
  await expect(card.locator(".gram-caption")).toHaveText(`before ${tag}`);

  await card.locator(".edit-post-btn").click();
  await card.locator(".edit-post-input").fill(`after ${tag}`);
  await card.locator(".edit-post-save").click();
  await expect(card.locator(".gram-caption")).toHaveText(`after ${tag}`);
  await expect(card.locator(".gram-edited")).toBeVisible();
  await expect(page.locator(".gram-card", { hasText: `before ${tag}` })).toHaveCount(0);
});

test("the guide opens from the rail and Escape closes it", async ({ page }) => {
  await signIn(page);
  await page.click("#rail-more-btn"); // Guide lives behind More on desktop too
  await page.click("#guide-open-btn");
  await expect(page.locator("#guide-modal")).toBeVisible();
  await page.getByText("🚫 Hide, block and report").click();
  await expect(page.locator("#guide-modal").getByText("goes on your public blocklist")).toBeVisible(); // not the Moderation page's own note
  await page.keyboard.press("Escape");
  await expect(page.locator("#guide-modal")).toBeHidden();
});

test("a post in another language offers Translate", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `Oggi non sono uscito perché pioveva anche questo pomeriggio ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const card = page.locator(".gram-card", { hasText: tag }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.locator(".translate-btn")).toHaveText("Translate from Italiano");
});

test("a post in my language offers no Translate", async ({ page }) => {
  await signIn(page); // a new identity per post: newcomers wait 15 s between posts
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `The weather is nice and you should come with us ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const mine = page.locator(".gram-card", { hasText: tag }).first();
  await expect(mine).toBeVisible({ timeout: 30_000 });
  await expect(mine.locator(".translate-btn")).toHaveCount(0);
});

test("a saved post shows under Saved, and unsaving removes it", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `keep this ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const card = page.locator(".gram-card", { hasText: tag }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.locator(".post-more summary").click(); // Save sits in the post's ⋯ menu
  await card.locator(".save-post-btn").click();
  await expect(card.locator(".save-post-btn")).toHaveAttribute("aria-pressed", "true");
  await page.click("#scope-saved-btn");
  await expect(page.locator("#scope-saved-count")).toHaveText("1");
  const saved = page.locator(".gram-card", { hasText: tag }).first();
  await expect(saved).toBeVisible();
  await saved.locator(".post-more summary").click();
  await saved.locator(".save-post-btn").click();
  await expect(page.locator(".gram-card", { hasText: tag })).toHaveCount(0);
  await expect(page.getByText("Nothing saved yet")).toBeVisible();
});

test("a new identity is welcomed: name, people, first post, and not again", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  await page.goto("/");
  const guestSignIn = page.locator("#guest-signin-btn");
  const createKey = page.getByRole("button", { name: "Create New Keypair" });
  await expect(guestSignIn.or(createKey)).toBeVisible();
  if (await guestSignIn.isVisible()) await guestSignIn.click();
  await createKey.click();
  const welcome = page.locator("#welcome-modal");
  await expect(welcome).toBeVisible({ timeout: 20_000 });
  await page.fill("#welcome-name-input", "Ada");
  await page.click("#welcome-name-btn");
  await expect(page.locator("#welcome-suggestions")).toBeVisible();
  await expect(page.locator("[data-welcome-follow]").first()).toBeVisible(); // Radica's maintainer at least
  await page.click("#welcome-people-btn");
  await page.click("#welcome-post-btn");
  await expect(welcome).toBeHidden();
  await expect(page.locator("#post-caption")).toBeFocused();
  await expect(page.locator("#sidebar-name")).toHaveText("Ada");
  await page.reload();
  await expect(page.locator("#post-caption")).toBeVisible();
  await expect(welcome).toBeHidden();
});

test("an unpublished post survives a reload, and publishing clears it", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `half written ${tag}`);
  await page.waitForTimeout(700); // the draft is saved shortly after typing stops
  await page.goto("/"); // not reload(): the browser itself would restore the textarea
  await expect(page.locator("#post-caption")).toHaveValue(`half written ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  await expect(page.locator(".gram-card", { hasText: tag }).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000); // page storage is written shortly after a change
  await page.goto("/"); // not reload(): the browser itself would restore the textarea
  await expect(page.locator("#post-caption")).toHaveValue("");
});

test("a timed chat message shows once as its countdown redraws", async ({ page }) => {
  await page.goto("/");
  const rows = await page.evaluate(async () => {
    const { reconcileRows } = await import("/src/messengerChat.ts");
    const track = document.createElement("div");
    const row = (secs: number) => `<div class="rm-msg-row" data-msg-id="a">hi <span data-burn-at="${Date.now() + secs * 1000}">${secs}s</span></div>`;
    for (const s of [300, 299, 298]) reconcileRows(track, [{ key: "msg:a", html: row(s) }, { key: "msg:b", html: `<div class="rm-msg-row">b</div>` }]);
    return track.querySelectorAll(".rm-msg-row").length;
  });
  expect(rows).toBe(2);
});

test("opening another conversation removes the timed messages at once, without the burn effect", async ({ page }) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { reconcileRows } = await import("/src/messengerChat.ts");
    const track = document.createElement("div");
    const timed = (id: string, at: number) => `<div class="rm-msg-row" data-msg-id="${id}">x <span data-burn-at="${at}">1s</span></div>`;
    reconcileRows(track, [{ key: "msg:live", html: timed("live", Date.now() + 3600_000) }, { key: "msg:due", html: timed("due", Date.now() - 1000) }]);
    reconcileRows(track, [{ key: "msg:other", html: `<div class="rm-msg-row">other chat</div>` }]);
    const rows = [...track.querySelectorAll<HTMLElement>(".rm-msg-row")];
    return { live: rows.some((n) => n.dataset.msgId === "live"), due: rows.some((n) => n.dataset.msgId === "due") };
  });
  expect(r.live).toBe(false); // gone at once: it was not burning
  expect(r.due).toBe(true); // a burned one stays for its animation
});

test("a comment can span lines: Shift+Enter breaks the line, Enter sends", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `lines ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const card = page.locator(".gram-card", { hasText: tag }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  const box = card.locator(".comment-input");
  await box.click();
  await page.keyboard.type("first line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  await expect(box).toHaveValue("first line\nsecond line"); // Shift+Enter did not send
  await page.keyboard.press("Enter");
  const text = card.locator(".comment-text", { hasText: "second line" });
  await expect(text).toBeVisible({ timeout: 15_000 });
  expect(await text.evaluate((el) => (el as HTMLElement).innerText)).toContain("first line\nsecond line");
  await expect(box).toHaveValue("");
});

test("beside the feed, the right panel's card is the one way to my profile", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("#head-profile-btn")).toBeHidden();
  await expect(page.locator(".sidebar .profile-preview")).toBeVisible();
});

test("the feed size panel stays hidden while the feed is small", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("#feed-size-panel")).toBeHidden();
});

test("a post can be reposted with my own words, and my profile grows a plant", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `original ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const original = page.locator(".gram-card", { hasText: tag }).first();
  await expect(original).toBeVisible({ timeout: 30_000 });

  await original.locator(".repost-btn").click();
  await expect(page.locator("#composer-repost .repost-card")).toContainText(tag); // the composer shows what is shared
  await page.fill("#post-caption", "worth a second look");
  await page.getByRole("button", { name: "Plant post" }).click(); // waits out the pause between posts
  const repost = page.locator(".gram-card", { hasText: "worth a second look" }).first();
  await expect(repost.locator(".repost-card")).toContainText(tag, { timeout: 30_000 });
  await expect(repost.locator(".gram-caption")).toHaveText("worth a second look"); // the link itself is not shown
  await expect(page.locator("#composer-repost")).toBeHidden();

  await repost.locator(".gram-author-name").click();
  await page.locator('#uview-tabs [data-tab="connections"]').click(); // Linfa & connected apps: a tab, not a sidebar
  await expect(page.locator("#uview-linfa .linfa-plant")).toBeVisible();
  await expect(page.locator("#uview-linfa .linfa-stage")).toHaveText("Seedling"); // a first post wakes the seed
  await expect(page.locator('#uview-tabs [data-tab="reposts"]')).toHaveText("Reposts (1)", { timeout: 30_000 });
});

test("My Circle Only moves the feed from Explore to Following, and Home keeps it there", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("#scope-explore-btn")).toHaveClass(/\bactive\b/);
  await page.locator("#circle-only-toggle").evaluate((el: HTMLInputElement) => {
    el.checked = true;
    el.dispatchEvent(new Event("change"));
  });
  await expect(page.locator("#scope-following-btn")).toHaveClass(/\bactive\b/);
  await page.click("#rail-home-btn");
  await expect(page.locator("#scope-following-btn")).toHaveClass(/\bactive\b/);
  await expect(page.locator("#scope-explore-btn")).not.toHaveClass(/\bactive\b/);
});

test("editing a chat message with a photo shows the photo it keeps, and Cancel hides it", async ({ page }) => {
  await signIn(page);
  const peer = Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  await page.evaluate(async (peer) => {
    const { freenet } = await import("/src/freenet.ts");
    const { encodeChatMediaToken } = await import("/src/chatMedia.ts");
    const f = freenet as unknown as { me: string; getRoomId(a: string, b: string): string; handlePeerEvent(d: unknown): void };
    const photo = encodeChatMediaToken({ kind: "img", mime: "image/webp", hash: "a".repeat(64), keyHex: "b".repeat(64), width: 40, height: 40 });
    const text = `holiday pics\n${photo}`;
    const message = { id: `m_${Date.now()}`, room_id: f.getRoomId(f.me, peer), sender: f.me, recipient: peer, text, timestamp: Date.now(), sig: "" };
    f.handlePeerEvent({ type: "chat", message });
  }, peer);
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item").first().click();
  const row = page.locator(".rm-msg-row", { hasText: "holiday pics" }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.hover();
  await row.locator("[data-edit-msg]").click({ force: true });
  await expect(page.locator("#rm-composer-input")).toHaveValue("holiday pics"); // the caption only
  await expect(page.locator("#rm-edit-media .cm-img-card")).toHaveCount(1);
  await page.click("#rm-edit-banner-cancel");
  await expect(page.locator("#rm-edit-media")).toBeHidden();
});

test("an edit can drop one of the message's photos with its ✕, and the message keeps the other", async ({ page }) => {
  await signIn(page);
  const peer = Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  await page.evaluate(async (peer) => {
    const { freenet } = await import("/src/freenet.ts");
    const { encodeChatMediaToken } = await import("/src/chatMedia.ts");
    const f = freenet as unknown as { me: string; getRoomId(a: string, b: string): string; handlePeerEvent(d: unknown): void };
    const photo = (c: string) => encodeChatMediaToken({ kind: "img", mime: "image/webp", hash: c.repeat(64), keyHex: "b".repeat(64), width: 40, height: 40 });
    const message = { id: `m_${Date.now()}`, room_id: f.getRoomId(f.me, peer), sender: f.me, recipient: peer, text: `two pics\n${photo("c")}\n${photo("d")}`, timestamp: Date.now(), sig: "" };
    f.handlePeerEvent({ type: "chat", message });
  }, peer);
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item").first().click();
  const row = page.locator(".rm-msg-row", { hasText: "two pics" }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.hover();
  await row.locator("[data-edit-msg]").click({ force: true });
  await expect(page.locator("#rm-edit-media .cm-img-card")).toHaveCount(2);
  await page.locator("#rm-edit-media [data-edit-remove]").first().click();
  await expect(page.locator("#rm-edit-media .cm-img-card")).toHaveCount(1);
  await expect(page.locator(`#rm-edit-media .cm-card[data-cm-hash="${"d".repeat(64)}"]`)).toHaveCount(1);
  // what the edit sends (the made-up peer has no key to seal a DM to, so catch it before it goes out)
  await page.evaluate(async () => {
    const { freenet } = await import("/src/freenet.ts");
    const w = window as unknown as { editedText?: string };
    (freenet as unknown as { editChatMessage(r: string, id: string, t: string): Promise<void> }).editChatMessage = async (_r, _id, t) => void (w.editedText = t);
  });
  await page.locator("#rm-composer-input").press("Enter");
  await expect(page.locator("#rm-edit-media")).toBeHidden();
  const sent = await page.waitForFunction(() => (window as unknown as { editedText?: string }).editedText).then((h) => h.jsonValue());
  expect(sent).toContain("two pics");
  expect(sent).toContain("d".repeat(64));
  expect(sent).not.toContain("c".repeat(64));
});

test("an old River room opens as a read-only archive its owner can migrate", async ({ page }) => {
  await signIn(page);
  await page.evaluate(async () => {
    const { freenet } = await import("/src/freenet.ts");
    const { safeStorage } = await import("/src/storage.ts");
    const f = freenet as unknown as { me: string; notifyListeners(): void };
    const id = "privroom_river_" + "ab".repeat(8);
    safeStorage.setItem("freenet_private_rooms", JSON.stringify([{ id, creator: f.me, name_encrypted: "", members: [f.me], encrypted_keys: {}, created_at: Date.now(), sig: "", river: { owner: "cd".repeat(32) } }]));
    safeStorage.setItem(`radica_river_archive_${id}`, JSON.stringify([{ id: "m1", room_id: id, private_room_id: id, sender: f.me, text: "saved before River left", timestamp: Date.now() - 1000, sig: "" }]));
    f.notifyListeners();
  });
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item", { hasText: "River archive" }).first().click();
  await expect(page.locator(".rm-bubble-text", { hasText: "saved before River left" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("this is a read-only archive")).toBeVisible();
  await expect(page.locator("[data-migrate-river]")).toBeVisible();
  await expect(page.locator("#rm-composer-input")).toBeHidden();

  // Migrate asks for a name, then shows a spinner while the node works
  await page.evaluate(async () => {
    const { freenet } = await import("/src/freenet.ts");
    const w = window as unknown as { finishMigrate?: () => void; migrateName?: string };
    (freenet as unknown as { migrateRiverRoom(i: unknown, r: string, n: string): Promise<never> }).migrateRiverRoom = (_i, _r, n) =>
      new Promise((_, reject) => ((w.migrateName = n), (w.finishMigrate = () => reject(new Error("stopped by the test")))));
  });
  await page.locator("[data-migrate-river]").click();
  await page.locator(".app-dialog-input").fill("New Home"); // the in-app prompt (TASK-012)
  await page.locator("[data-dialog-ok]").click();
  await expect(page.locator("[data-migrate-river] .busy-spinner")).toBeVisible();
  await expect(page.locator("[data-migrate-river]")).toHaveText("Migrating…");
  expect(await page.evaluate(() => (window as unknown as { migrateName?: string }).migrateName)).toBe("New Home");
  await page.evaluate(() => (window as unknown as { finishMigrate: () => void }).finishMigrate());
  await expect(page.locator("[data-migrate-river]")).toHaveText("Migrate");
});

test("a sent message shows at once, and its mark says whether it reached the network", async ({ page }) => {
  await signIn(page);
  const peer = bytesToHex(ed25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)))); // a real key: a random one may not be a curve point, and sealing to it fails
  await page.evaluate(async (peer) => {
    const { freenet } = await import("/src/freenet.ts");
    const f = freenet as unknown as { me: string; getRoomId(a: string, b: string): string; handlePeerEvent(d: unknown): void };
    f.handlePeerEvent({ type: "chat", message: { id: `m_${Date.now()}`, room_id: f.getRoomId(f.me, peer), sender: peer, recipient: f.me, text: "hi", timestamp: Date.now(), sig: "" } });
  }, peer);
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item").first().click();
  await expect(page.locator(".rm-msg-row", { hasText: "hi" }).first()).toBeVisible({ timeout: 20_000 }); // the conversation is open
  await page.locator("#rm-composer-input").fill("on its way");
  await page.locator("#rm-composer-input").press("Enter");
  const row = page.locator(".rm-msg-row", { hasText: "on its way" }).first();
  await expect(row).toBeVisible({ timeout: 3_000 }); // no wait on the network before it shows
  // no node in this test: signed and kept here, waiting to be published (one ✓, not ✓✓)
  await expect(row.locator(".rm-checks.queued")).toBeVisible({ timeout: 15_000 });
  await expect(row.locator(".rm-checks")).toHaveText("✓");
});

test("Notes: a conversation with myself, listed from the start, that wipes in one go", async ({ page }) => {
  await signIn(page);
  await page.click("#open-chat-btn");
  await page.locator(".rm-conv-item", { hasText: "Notes" }).first().click();
  await expect(page.getByText("Keep links, photos, files and reminders here")).toBeVisible({ timeout: 15_000 });
  await page.locator("#rm-composer-input").fill("remember the milk");
  await page.locator("#rm-composer-input").press("Enter");
  await expect(page.locator(".rm-msg-row", { hasText: "remember the milk" }).first()).toBeVisible({ timeout: 10_000 });

  await page.click("#rm-header-peer-trigger");
  await page.locator("[data-wipe-notes]").click();
  await page.locator("[data-dialog-ok]").click(); // the in-app danger confirm
  await expect(page.locator(".rm-msg-row", { hasText: "remember the milk" })).toHaveCount(0, { timeout: 15_000 });
});

test("Notes is listed when chat opens after startup has settled", async ({ page }) => {
  test.slow();
  await signIn(page);
  await page.waitForTimeout(20_000); // while startup still notifies, the list is redrawn anyway
  await page.click("#open-chat-btn");
  await expect(page.locator(".rm-conv-item", { hasText: "Notes" })).toBeVisible({ timeout: 10_000 });
});

test("my comment can be edited in place, and keeps its place", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.fill("#post-caption", `edit test ${tag}`);
  await page.getByRole("button", { name: "Plant post" }).click();
  const card = page.locator(".gram-card", { hasText: tag }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.locator("textarea.comment-input").fill("frist comment");
  await card.locator("textarea.comment-input").press("Enter");
  const comment = card.locator(".comment-item", { hasText: "frist comment" }).first();
  await expect(comment.locator(".comment-edit-btn")).toBeVisible({ timeout: 20_000 }); // once the real comment is back
  await comment.locator(".comment-edit-btn").click();
  const box = card.locator("textarea.comment-edit-input");
  await expect(box).toHaveValue("frist comment");
  await box.fill("first comment");
  await card.locator(".comment-edit-save").click();
  await expect(card.locator(".comment-item", { hasText: "first comment" })).toBeVisible({ timeout: 20_000 });
  await expect(card.locator("textarea.comment-edit-input")).toHaveCount(0);
  // stored, not just drawn: a fresh page shows the edited text
  await page.reload();
  const again = page.locator(".gram-card", { hasText: tag }).first();
  await expect(again.locator(".comment-item", { hasText: "first comment" })).toBeVisible({ timeout: 30_000 });
  await expect(again.locator(".comment-item", { hasText: "frist comment" })).toHaveCount(0);
});

test("read-only guest mode browses public posts, gates write actions, hides authors locally, and signs in", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#guest-banner")).toBeVisible();
  await expect(page.locator("#identity-modal")).toBeHidden();
  await expect(page.locator("body")).toHaveClass(/\bguest-mode\b/);
  await expect(page.locator("#post-caption")).toBeHidden();
  await expect(page.locator("#scope-following-btn")).toBeHidden();

  const tag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  const commTag = Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");
  await page.evaluate(
    async ({ tag, commTag }) => {
      const { freenet } = await import("/src/freenet.ts");
      const { solvePoW, postIdWithPow, POST_POW_BITS } = await import("/src/pow.ts");
      const f = freenet as unknown as { handlePeerEvent(d: unknown): void };
      const hex = (c: string) => c.repeat(64);
      const ts = Date.now() - 10_000;
      const authorA = hex("a");
      const authorB = hex("b");
      const pubId = postIdWithPow(ts, await solvePoW(authorA, ts, POST_POW_BITS));
      const commId = postIdWithPow(ts + 1, await solvePoW(authorB, ts + 1, POST_POW_BITS));
      f.handlePeerEvent({
        type: "post",
        post: {
          id: pubId,
          author: authorA,
          category: "thought",
          caption: `guest public post ${tag}`,
          timestamp: ts,
          sig: "",
          is_nsfw: false,
          likes: {},
          comments: {},
        },
      });
      f.handlePeerEvent({
        type: "post",
        post: {
          id: commId,
          author: authorB,
          category: "thought",
          caption: `guest community post ${commTag}`,
          community_id: "c_radica",
          timestamp: ts + 1,
          sig: "",
          is_nsfw: false,
          likes: {},
          comments: {},
        },
      });
    },
    { tag, commTag },
  );

  const pubCard = page.locator("#posts-container .gram-card", { hasText: `guest public post ${tag}` }).first();
  const commCard = page.locator("#posts-container .gram-card", { hasText: `guest community post ${commTag}` }).first();
  await expect(pubCard).toBeVisible({ timeout: 20_000 });
  await expect(commCard).toBeVisible({ timeout: 20_000 });

  // Clicking a private/write entry point opens #identity-modal, and #id-browse-readonly-btn returns to guest mode
  await page.click("#open-chat-btn");
  await expect(page.locator("#identity-modal")).toBeVisible();
  await expect(page.locator("#id-browse-readonly-btn")).toBeVisible();
  await page.click("#id-browse-readonly-btn");
  await expect(page.locator("#identity-modal")).toBeHidden();
  await expect(page.locator("#guest-banner")).toBeVisible();

  // Clicking a write button on a card (.like-btn) also gates to #identity-modal
  await pubCard.locator(".like-btn").click();
  await expect(page.locator("#identity-modal")).toBeVisible();
  await page.click("#id-browse-readonly-btn");
  await expect(page.locator("#identity-modal")).toBeHidden();

  // Local Hide author works in guest mode without requiring an identity
  await pubCard.locator(".post-more summary").click();
  await pubCard.locator(".hide-user-btn").click();
  await page.locator("[data-dialog-ok]").click();
  await expect(page.locator("#posts-container .gram-card", { hasText: `guest public post ${tag}` })).toHaveCount(0);
  await expect(commCard).toBeVisible();

  // Signing in from #guest-banner transitions out of guest mode
  await page.click("#guest-signin-btn");
  await expect(page.locator("#identity-modal")).toBeVisible();
  await page.getByRole("button", { name: "Create New Keypair" }).click();
  await expect(page.locator("#identity-modal")).toBeHidden({ timeout: 20_000 });
  await expect(page.locator("#welcome-modal")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#guest-banner")).toBeHidden();
  await expect(page.locator("body")).not.toHaveClass(/\bguest-mode\b/);
});

test("desktop sidebar (.rail) stays at the same coordinates across Feed, Chat, Mail, and Feed", async ({ page }) => {
  await signIn(page);
  const rail = page.locator(".rail");
  await expect(rail).toBeVisible();
  const rectOf = () => rail.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top };
  });

  const onFeed = await rectOf();

  // Inject tall content so the feed scrolls, scroll down 400px, and verify sticky .rail keeps the same left & top
  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.id = "e2e-scroll-spacer";
    spacer.style.height = "2000px";
    document.getElementById("feed-view")?.appendChild(spacer);
    window.scrollTo(0, 400);
  });
  const onFeedScrolled = await rectOf();
  expect(Math.abs(onFeedScrolled.left - onFeed.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(onFeedScrolled.top - onFeed.top)).toBeLessThanOrEqual(1);

  await page.click("#open-chat-btn");
  await expect(chat(page)).toBeVisible();
  const onChat = await rectOf();
  expect(Math.abs(onChat.left - onFeed.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(onChat.top - onFeed.top)).toBeLessThanOrEqual(1);

  await page.click("#open-mail-btn");
  await expect(page.locator("#mail-modal")).toBeVisible();
  const onMail = await rectOf();
  expect(Math.abs(onMail.left - onFeed.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(onMail.top - onFeed.top)).toBeLessThanOrEqual(1);

  await page.click(".rail-brand");
  await expect(page.locator("#mail-modal")).toBeHidden();
  await expect(page.locator("#post-caption")).toBeVisible();
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const scrollAfterHome = await page.evaluate(() => window.scrollY);
  expect(scrollAfterHome).toBe(0);
  const backOnFeed = await rectOf();
  expect(Math.abs(backOnFeed.left - onFeed.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(backOnFeed.top - onFeed.top)).toBeLessThanOrEqual(1);
});

test("More → Support opens the Support page, Escape closes it", async ({ page }) => {
  await signIn(page);
  await page.click("#rail-more-btn");
  await page.click("#open-support-btn");
  const support = page.locator("#support-page");
  await expect(support).toBeVisible();
  await expect(support.getByText("Where the money goes")).toBeVisible();
  await expect(page.locator("#support-open-identity-btn")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(support).toBeHidden();
});

test("the Updates teaser opens the Support page and closes Updates", async ({ page }) => {
  await signIn(page);
  await page.click("#rail-more-btn");
  await page.click("#updates-open-btn");
  await expect(page.locator("#updates-modal")).toBeVisible();
  await page.click("#updates-teaser-open-eco-btn");
  await expect(page.locator("#support-page")).toBeVisible();
  await expect(page.locator("#updates-modal")).toBeHidden();
});

test("the Support page is readable in the dark theme", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.locator("#open-support-btn").evaluate((b: HTMLElement) => b.click());
  const section = page.locator("#support-page-body section").first();
  await expect(section).toBeVisible();
  const lum = (c: string) => { const [r, g, b] = c.match(/\d+/g)!.map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const { bg, fg } = await section.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, fg: getComputedStyle(el.querySelector("h4")!).color }));
  expect(lum(bg)).toBeLessThan(80);
  expect(lum(fg)).toBeGreaterThan(160);
});

test("in Messenger mode the Support page hides the Identity button", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => document.documentElement.setAttribute("data-app-mode", "messenger"));
  await page.locator("#open-support-btn").evaluate((b: HTMLElement) => b.click());
  await expect(page.locator("#support-page")).toBeVisible();
  await expect(page.locator("#support-open-identity-btn")).toBeHidden();
});
