import "./webContainerFixtures.ts"; // first: this build's heavy keys and pins (TASK-124), read when translate.ts is imported
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectLang } from "../src/translate.ts";
import { CD, containerState, FILES, KEYS as IDS, inPage, node, pageSession, STATES } from "./webContainerFixtures.ts";

test("detectLang tells the supported languages apart and declines short or unclear text", () => {
  assert.equal(detectLang("Oggi sono andato al mare e non c'era nessuno, anche perché pioveva"), "it");
  assert.equal(detectLang("The weather is nice and you should come with us, but not today"), "en");
  assert.equal(detectLang("Hoy hace mucho calor y no hay nadie en la playa porque está lloviendo"), "es");
  assert.equal(detectLang("Ich habe heute keine Zeit, aber das ist nicht schlimm und sie kommt auch"), "de");
  assert.equal(detectLang("Je pense que les gens sont pas prêts pour une vraie liberté sur internet"), "fr");
  assert.equal(detectLang("Eu não sei se você está muito ocupado, mas isso foi também bom"), "pt");
  assert.equal(detectLang("I wonder if there's anything important happening in the world today ..."), "en");
  assert.equal(detectLang("Hallo, sonst noch deutsche hier?"), "de");
  assert.equal(detectLang("Zumindest ich jetzt"), "de");
  assert.equal(detectLang("i will fix"), "en");
  assert.equal(detectLang("is fixed i thnk"), "en");
  assert.equal(detectLang("Looks like it's holding"), "en");
  assert.equal(detectLang("grazie mille"), "it");
  assert.equal(detectLang("ciao"), null);
  assert.equal(detectLang("#freenet 🚀"), null);
});

// TASK-124 test-2: at a custom domain each language is a container fetched over the node's WebSocket on Translate.
// This build: it is published and pinned, es and de published only, fr pinned only, pt neither.
test("custom domain: a language is offered only with both its key and its pin, and while it and the engine load", async () => {
  const nav = globalThis.navigator as { deviceMemory?: number };
  await inPage(CD, async () => {
    const t: typeof import("../src/translate.ts") = await pageSession("translate.ts");
    assert.deepEqual(t.availableLangs(), ["en", "it"]);
    Object.defineProperty(nav, "deviceMemory", { value: 1, configurable: true });
    assert.deepEqual(t.availableLangs(), ["en"]);
    delete nav.deviceMemory;

    node.reset();
    node.states.set(IDS.assets, STATES.assets);
    await assert.rejects(t.translateText("hola", "es", "en"), /^Error: Translation is not available here: no fingerprint pinned in this version of Radica$/);
    await assert.rejects(t.translateText("hello", "en", "fr"), /^Error: Translation is not available here: not published for this version of Radica$/);
    assert.deepEqual(node.gets, [IDS.assets]); // the engine, once; no unpinned language asked for
    node.states.set(IDS["lang-it"], containerState({ ...FILES["lang-it"], "registry.json": '{"iten":{}}' }));
    await assert.rejects(t.translateText("ciao", "it", "en"), /^Error: Translation is not available here: files do not match this Radica version$/);
    assert.deepEqual(t.availableLangs(), ["en"]); // a language that failed is no longer offered
  });

  // the engine's container failing takes every language away
  node.reset();
  await inPage(CD, async () => {
    const t: typeof import("../src/translate.ts") = await pageSession("translate.ts");
    await assert.rejects(t.translateText("ciao", "it", "en"), /Translation is not available here: client error: missing contract/);
    assert.deepEqual(t.availableLangs(), ["en"]);
  });
  assert.deepEqual(node.gets, [IDS.assets]);
});
