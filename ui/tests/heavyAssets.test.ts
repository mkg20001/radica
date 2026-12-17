import "./webContainerFixtures.ts"; // first: this build's heavy keys and pins, read by heavyAssets.ts when imported
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { gzipSync } from "node:zlib";
import { ensureHeavy, heavyAvailable, heavyBlobUrl, heavyReason, heavyUrl, heavyUrlFor, type HeavyContainer, type HeavyEvent } from "../src/heavyAssets.ts";
import { CD, containerState, FILES, KEYS as IDS, inPage, node, pageSession, st, STATES } from "./webContainerFixtures.ts";
import { filterWasmResponse } from "../src/filterWasm.ts";

const KEYS = { assets: "ASSETS", filter: "FILTER", litert: "LITERT" };
const APP = "http://127.0.0.1:7509/v1/contract/web/APPKEY/?__sandbox=1";
const GW = "http://127.0.0.1:7509/v1/contract/web/";

test("each heavy file loads from its own container on the gateway only", () => {
  assert.equal(heavyUrlFor("./gifs/shrug.gif", KEYS, APP), `${GW}ASSETS/gifs/shrug.gif`);
  assert.equal(heavyUrlFor("translate/", KEYS, APP), `${GW}ASSETS/translate/`);
  assert.equal(heavyUrlFor("moderation/litert/", KEYS, APP), `${GW}LITERT/moderation/litert/`);
  assert.equal(heavyUrlFor("moderation/model/", KEYS, APP), `${GW}FILTER/moderation/model/`);
  assert.equal(heavyUrlFor("moderation/filter/ModeratorWeb.gz.bin", KEYS, APP), `${GW}FILTER/moderation/filter/ModeratorWeb.gz.bin`);
  assert.equal(heavyUrlFor("https://x.org/a.gif", KEYS, APP), "https://x.org/a.gif");
  assert.equal(heavyUrlFor("assets/river-x.wasm", KEYS, APP), "assets/river-x.wasm"); // the app's own file
  assert.equal(heavyUrlFor("./gifs/shrug.gif", {}, APP), "./gifs/shrug.gif"); // no keys: shipped with the app
  assert.equal(heavyUrlFor("moderation/litert/", { assets: "ASSETS" }, APP), "moderation/litert/"); // that container has no key
  assert.equal(heavyUrlFor("./gifs/shrug.gif", KEYS, "http://localhost:5173/"), "./gifs/shrug.gif"); // dev, Electron
});

test("only what the app can live without leaves it: River's and GhostKey's wasm stay", async () => {
  const { containerOf, isHeavy } = await import("../scripts/heavy.mjs");
  assert.equal(containerOf("moderation/filter/ModeratorWeb.gz.bin"), "filter");
  assert.equal(containerOf("moderation/model/moderator.tflite"), "filter");
  assert.equal(containerOf("moderation/litert/litert_wasm_internal.wasm"), "litert");
  assert.equal(containerOf("gifs/shrug.gif"), "assets");
  assert.equal(containerOf("translate/bergamot-translator-worker.wasm"), "assets");
  for (const f of ["assets/ghostkey-D-1.wasm", "assets/ghostkey-8d3x.js", "assets/contract-C.wasm", "assets/log--X.wasm", "assets/identity-T.wasm", "index.html"]) assert.equal(isHeavy(f), false, f);
});

test("the filter's wasm is unpacked into the Response the package expects, whoever decoded it", async () => {
  const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  const fake = (body: BodyInit, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  for (const served of [gzipSync(wasm), wasm]) {
    // gzipped as published, or already decoded by a server that sent Content-Encoding
    const res = await filterWasmResponse("x", fake(served));
    assert.equal(res.headers.get("Content-Type"), "application/wasm");
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), wasm);
  }
  // a node that cannot open the container answers with text: the filter is reported unavailable, naming that
  await assert.rejects(filterWasmResponse("x", fake("failed unpacking contract")), /not a wasm file \(failed unpacking contract\)/);
  await assert.rejects(filterWasmResponse("x", fake("no", 500)), /HTTP 500/);
});

// ---- TASK-124 test-2: heavy containers over the node's WebSocket at a custom domain ----
const events: HeavyEvent[] = [];
(globalThis as { dispatchEvent?: (e: Event) => boolean }).dispatchEvent = (e) => (events.push((e as CustomEvent<HeavyEvent>).detail), true);
let blobs = 0;
const createObjectURL = URL.createObjectURL;
URL.createObjectURL = (b: Blob) => (blobs++, createObjectURL(b));
const blobText = async (url: string | undefined) => {
  const b = url ? resolveObjectURL(url) : undefined;
  return b ? [b.type, await b.text()] : null;
};
const settle = () => new Promise((r) => st(r, 10));
const fresh = () => {
  node.reset();
  events.length = 0;
  blobs = 0;
};
/** Another page session: heavyAssets.ts evaluated again with the build's globals changed by `edit`. */
async function session(edit: (g: Record<string, unknown>) => void = () => {}): Promise<typeof import("../src/heavyAssets.ts")> {
  const g = globalThis as Record<string, unknown>;
  const saved = ["__RADICA_ASSET_KEYS__", "__RADICA_LANG_KEYS__", "__RADICA_HEAVY_PINS__"].map((k) => [k, g[k]] as const);
  edit(g);
  try {
    return await pageSession("heavyAssets.ts");
  } finally {
    for (const [k, v] of saved) g[k] = v;
  }
}
const ALL: HeavyContainer[] = ["assets", "filter", "litert", "lang-it", "lang-es", "lang-fr", "lang-pt"];

test("off a custom domain ensureHeavy is true at once, loads nothing, and heavyUrl is unchanged", async () => {
  fresh();
  const keys = (globalThis as { __RADICA_ASSET_KEYS__?: Record<string, string> }).__RADICA_ASSET_KEYS__!;
  const pages = [`http://127.0.0.1:7509/v1/contract/web/${"A".repeat(44)}/`, `https://gw.example.org/v1/contract/web/${"A".repeat(44)}/?__sandbox=1`, "http://localhost:5173/", "https://radica.local/", undefined];
  Object.defineProperty(globalThis.navigator, "deviceMemory", { value: 0.5, configurable: true }); // the guard is the custom domain's only
  try {
    for (const href of pages) {
      await inPage(href, async () => {
        for (const c of ALL) {
          assert.equal(await ensureHeavy(c), true, `${href} ${c}`);
          assert.equal(heavyAvailable(c), true);
          assert.equal(heavyReason(c), null);
        }
        assert.equal(heavyAvailable(), true);
        for (const p of ["./gifs/shrug.gif", "moderation/litert/", "translate/", "assets/app.js"]) assert.equal(heavyUrl(p), heavyUrlFor(p, keys, href ?? ""), `${href} ${p}`);
      });
    }
  } finally {
    delete (globalThis.navigator as { deviceMemory?: number }).deviceMemory;
  }
  assert.equal(node.sockets.length, 0);
  assert.equal(events.length, 0);
  assert.equal(blobs, 0);
});

test("at a custom domain a container without key or pin is unavailable with its reason; nothing is loaded", async () => {
  fresh();
  await inPage(CD, async () => {
    assert.equal(heavyReason("lang-es"), "no fingerprint pinned in this version of Radica"); // published, not pinned
    assert.equal(heavyReason("lang-fr"), "not published for this version of Radica"); // pinned, not published
    assert.equal(heavyReason("lang-pt"), "not published for this version of Radica");
    for (const c of ["lang-es", "lang-fr", "lang-pt"] as HeavyContainer[]) {
      assert.equal(heavyAvailable(c), false);
      assert.equal(await ensureHeavy(c), false);
    }
    // a build without pins (made before TASK-124, or with freenet-assets.json lacking them) and one without keys
    const noPins = await session((g) => delete g.__RADICA_HEAVY_PINS__);
    const noKeys = await session((g) => (delete g.__RADICA_ASSET_KEYS__, delete g.__RADICA_LANG_KEYS__));
    for (const [h, reason] of [[noPins, "no fingerprint pinned in this version of Radica"], [noKeys, "not published for this version of Radica"]] as const) {
      assert.equal(h.heavyAvailable(), false);
      for (const c of ALL) {
        assert.equal(h.heavyAvailable(c), false, c);
        assert.equal(h.heavyReason(c), c === "lang-fr" || c === "lang-pt" ? "not published for this version of Radica" : reason, c);
        assert.equal(await h.ensureHeavy(c), false);
      }
      for (const p of ["./gifs/shrug.gif", "moderation/filter/ModeratorWeb.gz.bin", "moderation/litert/litert_wasm_internal.js", "translate/"]) assert.equal(h.heavyUrl(p), p);
    }
  });
  assert.equal(node.sockets.length, 0);
  assert.equal(events.length, 0); // a refusal is no load
  assert.equal(blobs, 0);
});

test("at a custom domain a low-memory device is not offered the heavy files and loads none", async () => {
  fresh();
  const nav = globalThis.navigator as { deviceMemory?: number };
  await inPage(CD, async () => {
    for (const memory of [1, 0.5, 0]) {
      Object.defineProperty(nav, "deviceMemory", { value: memory, configurable: true });
      assert.equal(heavyAvailable("assets"), false);
      assert.equal(heavyReason("assets"), "too little memory on this device");
      assert.equal(await ensureHeavy("assets"), false);
    }
    Object.defineProperty(nav, "deviceMemory", { value: 2, configurable: true });
    assert.equal(heavyReason("assets"), null); // not kept as a failure
    delete nav.deviceMemory; // unknown (Firefox, Safari): allowed
    assert.equal(heavyAvailable("assets"), true);
  });
  assert.equal(node.sockets.length, 0);
});

test("at a custom domain a pinned container is downloaded once, verified, and served from blob: URLs", async () => {
  fresh();
  node.states.set(IDS.assets, STATES.assets);
  node.chunks = 3;
  await inPage(CD, async () => {
    assert.equal(heavyUrl("./gifs/shrug.gif"), "./gifs/shrug.gif"); // not loaded yet: the path
    const [a, b] = await Promise.all([ensureHeavy("assets"), ensureHeavy("assets")]);
    assert.equal(a && b, true);
    assert.equal(await ensureHeavy("assets"), true);
    assert.deepEqual(node.gets, [IDS.assets]); // one download per page session
    assert.deepEqual(events.map((e) => [e.container, e.state, e.progress]), [
      ["assets", "loading", 0], ["assets", "loading", 1 / 3], ["assets", "loading", 2 / 3], ["assets", "loading", 1], ["assets", "ready", undefined],
    ]);
    const gif = heavyBlobUrl("assets", "gifs/shrug.gif");
    assert.match(gif ?? "", /^blob:/);
    assert.deepEqual(await blobText(gif), ["image/gif", FILES.assets["gifs/shrug.gif"]]);
    assert.deepEqual(await blobText(heavyBlobUrl("assets", "translate/bergamot-translator-worker.wasm")), ["application/wasm", FILES.assets["translate/bergamot-translator-worker.wasm"]]);
    assert.deepEqual(await blobText(heavyBlobUrl("assets", "translate/translator-worker.js")), ["text/javascript", FILES.assets["translate/translator-worker.js"]]);
    assert.equal(heavyBlobUrl("assets", "index.html"), undefined); // the unpinned root page is never served
    assert.equal(blobs, 4);
    for (const p of ["./gifs/shrug.gif", "gifs/shrug.gif", "/gifs/shrug.gif"]) assert.equal(heavyUrl(p), gif, p);
    for (const p of ["./gifs/missing.gif", "https://x.org/a.gif", "moderation/litert/litert_wasm_internal.wasm", "index.html", "assets/app.js"]) assert.equal(heavyUrl(p), p, p);
    assert.equal(heavyAvailable("assets"), true);
  });
  await settle();
  assert.equal(node.open, 0);
});

test("a container that does not match its pin is refused: no blob: URL, the reason kept, no retry, never a rejection", async () => {
  fresh();
  node.states.set(IDS.filter, containerState({ ...FILES.filter, "moderation/model/moderator.tflite": "a swapped model" }));
  await inPage(CD, async () => {
    assert.equal(await ensureHeavy("filter"), false);
    assert.equal(blobs, 0);
    assert.deepEqual(events.at(-1), { container: "filter", state: "failed", reason: "files do not match this Radica version" });
    assert.equal(heavyReason("filter"), "files do not match this Radica version");
    assert.equal(heavyAvailable("filter"), false);
    assert.equal(heavyAvailable(), false); // the no-argument form (TASK-123 callers) covers the filter
    assert.equal(heavyBlobUrl("filter", "moderation/model/moderator.tflite"), undefined);
    assert.equal(heavyUrl("moderation/filter/ModeratorWeb.gz.bin"), "moderation/filter/ModeratorWeb.gz.bin");
    node.states.set(IDS.filter, STATES.filter); // fixed on the node meanwhile: a reload retries, not this page
    assert.equal(await ensureHeavy("filter"), false);
    assert.deepEqual(node.gets, [IDS.filter]);
  });
  await settle();
  assert.equal(node.open, 0);
});

test("every load failure resolves false with the node's reason: missing, closed, corrupt, too large", async () => {
  fresh();
  const h = await session();
  const bomb = (await import("node:fs")).readFileSync(new URL("./fixtures/xz-bomb-64mib.xz", import.meta.url));
  const { webState } = await import("./webContainerFixtures.ts");
  node.custom.set(IDS.filter, (_k, ws) => ws.close());
  node.states.set(IDS.litert, STATES.litert.slice(0, -1)); // truncated
  node.states.set(IDS["lang-it"], webState(new Uint8Array(bomb)));
  await inPage(CD, async () => {
    const results = await Promise.all((["assets", "filter", "litert", "lang-it"] as HeavyContainer[]).map((c) => h.ensureHeavy(c)));
    assert.deepEqual(results, [false, false, false, false]);
    assert.match(h.heavyReason("assets") ?? "", /missing contract/);
    assert.equal(h.heavyReason("filter"), "connection closed");
    assert.match(h.heavyReason("litert") ?? "", /bad length/);
    assert.match(h.heavyReason("lang-it") ?? "", /archive too large/);
  });
  assert.equal(node.maxOpen, 1); // one container at a time
  assert.deepEqual(node.gets, [IDS.assets, IDS.filter, IDS.litert, IDS["lang-it"]]);
  assert.equal(blobs, 0);
  for (const e of events) if (e.progress !== undefined) assert.ok(e.progress >= 0 && e.progress <= 1);
  assert.deepEqual(events.filter((e) => e.state !== "loading").map((e) => [e.container, e.state]), [["assets", "failed"], ["filter", "failed"], ["litert", "failed"], ["lang-it", "failed"]]);
  await settle();
  assert.equal(node.open, 0);
});
