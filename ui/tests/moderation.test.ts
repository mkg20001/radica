import "./webContainerFixtures.ts"; // first: this build's heavy keys and pins (TASK-124), read by heavyAssets.ts when imported
import test from "node:test";
import assert from "node:assert/strict";
import { censorTextAndPII, analyzeTextContent } from "../src/moderation.ts";

test("moderation: redacts sensitive PII (Credit Card, IBAN, Email, Codice Fiscale, Phone)", () => {
  // 1. Credit Card
  const ccText = "My card number is 4532-1488-9021-3456 please charge it.";
  const ccRes = censorTextAndPII(ccText);
  assert.equal(ccRes.hasCensoredPII, true);
  assert.ok(ccRes.censoredText.includes("[💳 CARD DATA REDACTED]"));
  assert.ok(!ccRes.censoredText.includes("4532-1488-9021-3456"));
  assert.ok(ccRes.details.includes("Credit card / payment details"));

  // 2. IBAN
  const ibanText = "Send the wire transfer to IT60X0542811101000000123456 immediately.";
  const ibanRes = censorTextAndPII(ibanText);
  assert.equal(ibanRes.hasCensoredPII, true);
  assert.ok(ibanRes.censoredText.includes("[🏦 IBAN REDACTED]"));
  assert.ok(!ibanRes.censoredText.includes("IT60X0542811101000000123456"));
  assert.ok(ibanRes.details.includes("Bank IBAN number"));

  // 3. Email
  const emailText = "Reach out to me at alice.freenet@example.org for inquiries.";
  const emailRes = censorTextAndPII(emailText);
  assert.equal(emailRes.hasCensoredPII, true);
  assert.ok(emailRes.censoredText.includes("[📧 EMAIL REDACTED]"));
  assert.ok(!emailRes.censoredText.includes("alice.freenet@example.org"));
  assert.ok(emailRes.details.includes("Email address"));

  // 4. Italian Codice Fiscale
  const cfText = "My tax identification number is RSSMRA85M01H501Z.";
  const cfRes = censorTextAndPII(cfText);
  assert.equal(cfRes.hasCensoredPII, true);
  assert.ok(cfRes.censoredText.includes("[🪪 TAX ID REDACTED]"));
  assert.ok(!cfRes.censoredText.includes("RSSMRA85M01H501Z"));
  assert.ok(cfRes.details.includes("Tax ID / Codice Fiscale"));

  // 5. Phone numbers
  const phoneText = "Call me directly at +39 349 123 4567 or 06 12345678.";
  const phoneRes = censorTextAndPII(phoneText);
  assert.equal(phoneRes.hasCensoredPII, true);
  assert.ok(phoneRes.censoredText.includes("[📱 PHONE NUMBER REDACTED]"));
  assert.ok(!phoneRes.censoredText.includes("349 123 4567"));
  assert.ok(phoneRes.details.includes("Phone number"));
});

test("moderation: censors profanities and hate speech in Italian and English", () => {
  // Italian profanities
  const itText = "Che cazzo stai dicendo pezzo di merda";
  const itRes = censorTextAndPII(itText);
  assert.equal(itRes.hasCensoredProfanity, true);
  assert.ok(!itRes.censoredText.toLowerCase().includes("cazzo"));
  assert.ok(!itRes.censoredText.toLowerCase().includes("merda"));
  assert.ok(itRes.censoredText.includes("*****"));
  assert.ok(itRes.details.includes("Inappropriate language / profanity"));

  // English profanities
  const enText = "This is fucking bullshit what an asshole";
  const enRes = censorTextAndPII(enText);
  assert.equal(enRes.hasCensoredProfanity, true);
  assert.ok(!enRes.censoredText.toLowerCase().includes("fucking"));
  assert.ok(!enRes.censoredText.toLowerCase().includes("asshole"));
  assert.ok(enRes.censoredText.includes("*******"));
  assert.ok(enRes.details.includes("Inappropriate language / profanity"));
});

test("moderation: preserves safe content and provides correct analyzeTextContent flags", () => {
  const cleanPost = "Radica is an awesome decentralized social network built on Freenet with end-to-end privacy!";
  const cleanRes = censorTextAndPII(cleanPost);
  assert.equal(cleanRes.censoredText, cleanPost);
  assert.equal(cleanRes.hasCensoredPII, false);
  assert.equal(cleanRes.hasCensoredProfanity, false);
  assert.equal(cleanRes.details.length, 0);

  const analysis = analyzeTextContent(cleanPost);
  assert.equal(analysis.isToxic, false);
  assert.equal(analysis.containsPII, false);
  assert.equal(analysis.warnings.length, 0);

  const flaggedPost = "Contact secret@corp.com or I will fuck this up";
  const flaggedAnalysis = analyzeTextContent(flaggedPost);
  assert.equal(flaggedAnalysis.isToxic, true);
  assert.equal(flaggedAnalysis.containsPII, true);
  assert.equal(flaggedAnalysis.warnings.length, 2);
  assert.ok(flaggedAnalysis.warnings.includes("Email address"));
  assert.ok(flaggedAnalysis.warnings.includes("Inappropriate language / profanity"));
});

test("moderation: leaves links and room invite fragments alone even when keys contain long hex/digit runs", () => {
  const url = "https://www.yahoo.com/news/world/articles/black-october-why-bugs-discovered-180131955.html";
  const res = censorTextAndPII(`${url} e www.example.com/a/1234567890123`);
  assert.equal(res.hasCensoredPII, false);
  assert.equal(res.censoredText, `${url} e www.example.com/a/1234567890123`);
  // a bare number next to a link is still redacted
  assert.ok(censorTextAndPII(`${url} chiama 349 123 4567`).censoredText.includes("[📱 PHONE NUMBER REDACTED]"));
  const bareInvite = `#join_room=privroom_123&key=${"1234567890abcdef".repeat(4)}&name=fuck`;
  const inviteRes = censorTextAndPII(`Join ${bareInvite}`);
  assert.equal(inviteRes.hasCensoredPII, false);
  assert.equal(inviteRes.hasCensoredProfanity, false);
  assert.equal(inviteRes.censoredText, `Join ${bareInvite}`);
});

test("personal data is listed for the author's warning; bad words are not", async () => {
  const { personalDataIn } = await import("../src/moderation.ts");
  assert.deepEqual(personalDataIn("write me at alice@example.org, you idiota"), ["Email address"]);
  assert.deepEqual(personalDataIn("che cazzo"), []);
});

test("moderation: index.html provides a single header refresh button for blocklists and moderation", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="blocklists-refresh-btn"/, "blocklists modal must have a header refresh button");
  assert.doesNotMatch(html, /id="mod-refresh-btn"/, "duplicate queue refresh button should not exist");
});

import { checkUploadImage, NSFW_BLOCK } from "../src/moderation.ts";

test("checkUploadImage: blocks at NSFW_BLOCK and above, passes below, fails closed", async () => {
  const img = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const stub = (r: { score: number; unverified?: boolean } | Error) => async () => {
    if (r instanceof Error) throw r;
    return { isNSFW: r.score >= 0.5, label: "x", ...r };
  };
  assert.equal(NSFW_BLOCK, 0.8);
  assert.deepEqual(await checkUploadImage(img, stub({ score: 0.9 })), { block: "Image flagged for adult content.", score: 0.9 });
  assert.equal((await checkUploadImage(img, stub({ score: 0.8 }))).block, "Image flagged for adult content.");
  assert.deepEqual(await checkUploadImage(img, stub({ score: 0.3 })), { block: null, score: 0.3 });
  assert.match((await checkUploadImage(img, stub({ score: 0, unverified: true }))).block ?? "", /scanner is unavailable/);
  assert.match((await checkUploadImage(img, stub(new Error("model missing")))).block ?? "", /scanner is unavailable/);
});

// ---- TASK-124 test-2: at a custom domain the filter's files come over the node's WebSocket; any failure fails closed ----
import { CD, containerState, FILES, KEYS as IDS, inPage, node, pageSession, STATES } from "./webContainerFixtures.ts";

test("custom domain: getModerator() is null and uploads are blocked when the filter or LiteRT cannot be had", async () => {
  const g = globalThis as { __radicaFilterWasm?: unknown };
  const img = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const cases: [string, () => void, string[]][] = [
    // the filter does not match its pin: LiteRT is not even downloaded
    ["filter swapped", () => (node.states.set(IDS.filter, containerState({ ...FILES.filter, "moderation/model/moderator.tflite": "other model" })), node.states.set(IDS.litert, STATES.litert)), [IDS.filter]],
    // the filter is fine, LiteRT does not match its pin
    ["litert swapped", () => (node.states.set(IDS.filter, STATES.filter), node.states.set(IDS.litert, containerState({ ...FILES.litert, "moderation/litert/litert_wasm_internal.js": "evil()" }))), [IDS.filter, IDS.litert]],
    // LiteRT is not on the node
    ["litert missing", () => node.states.set(IDS.filter, STATES.filter), [IDS.filter, IDS.litert]],
  ];
  for (const [what, setup, gets] of cases) {
    node.reset();
    setup();
    delete g.__radicaFilterWasm;
    const m: typeof import("../src/moderation.ts") = await pageSession("moderation.ts");
    await inPage(CD, async () => {
      assert.equal(await m.getModerator(), null, what);
      assert.equal(g.__radicaFilterWasm, undefined, `${what}: the loader never started`);
      assert.deepEqual(await m.analyzeImageFile(img), { isNSFW: false, score: 0, label: "Unmoderated", unverified: true }, what);
      assert.match((await m.checkUploadImage(img)).block ?? "", /cannot be verified/, what);
      assert.equal(await m.getModerator(), null, `${what}: still null, not cached as a moderator`);
    });
    assert.deepEqual(node.gets, gets, `${what}: one download each per page session`);
  }
});
