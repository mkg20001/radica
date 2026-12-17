// Run with: npm test
// TASK-123 test-2: Radica at a Freenet custom domain (https://radica.scobrudot.dev/): same app path, so the same
// network and the same Viso delegation check; heavy containers, translation and the image filter reported unavailable.
import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import { bytesToHex } from "@noble/hashes/utils.js";
import { appPath, canonicalBase, connectMessage, linkBase, officialViso, RADICA_APP_PATH, VISO_KEY } from "../src/whoiam.ts";
import { verifyAuthorSignature } from "../src/crypto.ts";
import { heavyAvailable } from "../src/heavyAssets.ts";
import { availableLangs, readerLang, translatableFrom } from "../src/translate.ts";
import { draftTranslateHtml } from "../src/composeTranslate.ts";
import { analyzeImageFile, checkUploadImage, getModerator } from "../src/moderation.ts";
import { repostCaption, repostLink, repostRef } from "../src/repost.ts";

const KEY = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
const CD = "https://radica.scobrudot.dev";

/** Run `fn` as if in a page served at `href` (undefined: Node, no location). */
async function inPage<T>(href: string | undefined, fn: () => T | Promise<T>): Promise<T> {
  const g = globalThis as { location?: URL };
  const saved = g.location;
  if (href === undefined) delete g.location;
  else g.location = new URL(href);
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete g.location;
    else g.location = saved;
  }
}

test("appPath / linkBase / canonicalBase: the published app path at a custom domain, whatever its path", async () => {
  for (const href of [`${CD}/`, `${CD}/about`, `${CD}/?__sandbox=1&authToken=t`, `${CD}/#post=x`]) {
    await inPage(href, () => {
      assert.equal(appPath(), RADICA_APP_PATH, href); // was "/": an empty, separate network
      assert.equal(linkBase(), `${CD}${RADICA_APP_PATH}`, href); // served by the domain (mapped contract), same path as canonicalBase
      assert.equal(canonicalBase(), `http://127.0.0.1:7509${RADICA_APP_PATH}`, href);
      assert.equal(officialViso(), `${CD}/v1/contract/web/${VISO_KEY}/`, href); // top-level load: the node redirects it to its public origin
    });
  }
  assert.equal(`${CD}${RADICA_APP_PATH}`, `${CD}/v1/contract/web/${KEY}/`);
});

test("appPath: unchanged on node URLs, the testnet, bundled origins, dev servers and in Node", async () => {
  const OTHER = "A".repeat(44);
  const cases: [string | undefined, string][] = [
    [`http://127.0.0.1:7509/v1/contract/web/${KEY}/`, RADICA_APP_PATH],
    [`http://127.0.0.1:7509/v1/contract/web/${KEY}/index.html`, RADICA_APP_PATH],
    [`https://freenet-gateway.scobrudot.dev/v1/contract/web/${KEY}/?__sandbox=1&authToken=t`, RADICA_APP_PATH],
    [`${CD}/v1/contract/web/${OTHER}/`, `/v1/contract/web/${OTHER}/`], // a fork on the same host keeps its own path
    [`http://127.0.0.1:7510/v1/contract/web/${OTHER}/`, `/v1/contract/web/${OTHER}/`], // testnet
    ["https://radica.local/index.html", RADICA_APP_PATH],
    ["https://radica.localhost/", RADICA_APP_PATH],
    ["radica://localhost/index.html", RADICA_APP_PATH],
    ["http://localhost:5173/", "/"],
    ["http://box.lan:5173/sub/", "/sub/"],
    ["https://192.168.1.2/x/", "/x/"],
    [undefined, RADICA_APP_PATH],
  ];
  for (const [href, want] of cases) assert.equal(await inPage(href, appPath), want, String(href));
});

test("Viso delegations: at a custom domain a certificate for another app path is refused", async () => {
  const personaSk = ed.utils.randomPrivateKey();
  const personaPub = await ed.getPublicKeyAsync(personaSk);
  const personaPk = bytesToHex(personaPub);
  const appSk = ed.utils.randomPrivateKey();
  const challenge = `wd1.${bytesToHex(await ed.getPublicKeyAsync(appSk))}.cafe`;
  const msg = "radica/log/v2|custom-domain";
  const sig = bytesToHex(await ed.signAsync(new TextEncoder().encode(msg), appSk));
  const certFor = async (base: string) => {
    const ts = Date.now();
    return { base, challenge, ts, sig: bytesToHex(await ed.signAsync(connectMessage(personaPub, base, challenge, ts), personaSk)) };
  };
  const good = await certFor(`http://127.0.0.1:7509${RADICA_APP_PATH}`);
  const onDomain = await certFor(`${CD}${RADICA_APP_PATH}`); // an old Viso that signed linkBase: same path, accepted
  const rootCert = await certFor(`${CD}/`); // the bug: appPath "/" skipped the base check, any certificate passed
  const otherApp = await certFor(`http://127.0.0.1:7509/v1/contract/web/${"B".repeat(44)}/`);

  await inPage(`${CD}/?__sandbox=1`, async () => {
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, good), true);
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, onDomain), true);
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, rootCert), false);
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, otherApp), false);
  });
  // the same certificates on the node URL: same verdicts
  await inPage(`http://127.0.0.1:7509${RADICA_APP_PATH}`, async () => {
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, good), true);
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, rootCert), false);
    assert.equal(await verifyAuthorSignature(msg, sig, personaPk, otherApp), false);
  });
});

test("repost permalinks made at a custom domain carry the published app path and parse back", async () => {
  const ref = { id: "p1", author: "ab".repeat(32) };
  const link = await inPage(`${CD}/`, () => repostLink(appPath(), ref));
  assert.equal(link, `${RADICA_APP_PATH}#post=p1&author=${ref.author}`);
  assert.deepEqual(repostRef(repostCaption("hi", link)), ref);
});

test("heavyAvailable: false only at a custom domain", async () => {
  assert.equal(await inPage(`${CD}/`, heavyAvailable), false);
  assert.equal(await inPage(`${CD}/about?x=1`, heavyAvailable), false);
  for (const href of [`http://127.0.0.1:7509${RADICA_APP_PATH}`, `https://freenet-gateway.scobrudot.dev${RADICA_APP_PATH}`, "http://localhost:5173/", "https://radica.local/", "radica://localhost/index.html", undefined]) {
    assert.equal(await inPage(href, heavyAvailable), true, String(href));
  }
});

test("translation: English only and no draft menu at a custom domain; the dev server still offers every language", async () => {
  await inPage(`${CD}/`, () => {
    assert.deepEqual(availableLangs(), ["en"]);
    assert.equal(draftTranslateHtml("box"), "");
    assert.equal(readerLang(), "en");
    assert.equal(translatableFrom("Oggi sono andato al mare e non c'era nessuno, anche perché pioveva"), null); // no Translate button
  });
  await inPage("http://localhost:5173/", () => {
    assert.ok(availableLangs().length > 1);
    assert.match(draftTranslateHtml("box"), /class="draft-translate" data-for="box"/);
  });
  // back at the custom domain after the cache was filled elsewhere
  await inPage(`${CD}/`, () => assert.deepEqual(availableLangs(), ["en"]));
});

test("image filter at a custom domain: not loaded, nothing fetched, uploads fail closed", async () => {
  const g = globalThis as { fetch?: unknown; __radicaFilterWasm?: unknown };
  const realFetch = g.fetch;
  let fetched = 0;
  g.fetch = async () => (fetched++, new Response("", { status: 404 }));
  try {
    await inPage(`${CD}/`, async () => {
      assert.equal(await getModerator(), null);
      assert.equal(g.__radicaFilterWasm, undefined); // the loader never started
      const res = await analyzeImageFile(new Blob([new Uint8Array([1, 2, 3])]));
      assert.equal(res.unverified, true);
      assert.equal(res.isNSFW, false);
      const gate = await checkUploadImage(new Blob([new Uint8Array([1])]));
      assert.match(gate.block ?? "", /cannot be verified/);
    });
    assert.equal(fetched, 0);
  } finally {
    g.fetch = realFetch;
  }
});
