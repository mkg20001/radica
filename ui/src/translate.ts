// On-device post translation with Bergamot (Mozilla's Firefox Translations engine, WebAssembly). The engine lives in
// radica-assets; the models (~22 MB per direction) live in one web container per language, radica-lang-<code>, holding
// <code>→en and en→<code> (other pairs go through English). Nothing is downloaded until someone presses Translate.
// Off the gateway (dev server) they come from ui/translation-models; shortcut: Electron has none, ship them if it needs it.
// At a custom domain the engine and each language needed are downloaded over the node's WebSocket (heavyAssets.ts).
import { ensureHeavy, heavyAvailable, heavyBlobUrl, heavyReason, heavyUrl, type HeavyContainer } from "./heavyAssets.ts";
import { safeStorage } from "./storage.ts";
import { atCustomDomain } from "./nodeAddress.ts";

declare const __RADICA_LANG_KEYS__: Record<string, string>;

export const LANGS: Record<string, string> = { en: "English", it: "Italiano", es: "Español", de: "Deutsch", fr: "Français", pt: "Português" };

// Words frequent in one language and rare in the others (shared ones like "que", "la", "con" left out)
const STOP: [string, Set<string>][] = Object.entries({
  en: "the and is are you that this with have not was but what if there it of to be they we my your from about just isn hello thanks here anyone someone today know think really yes will like would could should can been has how why who",
  it: "che non per sono della gli anche questo più ho sei perché nel alla il di è ma mi ci cosa questa quando ancora tutto ciao grazie sto poi già bene oggi qualcuno tutti siamo siete hanno",
  es: "el los las por pero más muy está también hay porque del yo es eso esto nada tengo ya hola gracias soy estoy eres tiene bueno aquí alguien hoy",
  de: "der die und das ist nicht ich ein eine mit auch auf sie zu wir aber haben sind noch nur dass hallo jetzt schon sonst mal doch gibt bin bist ihr euch uns mein dein kein keine gut danke heute",
  fr: "les et est des une pas pour dans sur avec je ce vous du au mais nous très aussi rien bonjour merci suis ici oui salut ça êtes sommes avez",
  pt: "não os em é você está muito uma isso mas foi também eu ele ela agora ainda olá obrigado sou estou aqui alguém hoje tem bom",
}).map(([k, v]) => [k, new Set(v.split(" "))]);

/** The post's language among LANGS, or null when it is too short or unclear to tell. */
export function detectLang(text: string): string | null {
  const words = text.toLowerCase().match(/\p{L}+/gu);
  if (!words || words.length < 2) return null;
  const scores = STOP.map(([lang, stop]) => {
    let n = 0;
    for (let i = 0; i < words.length; i++) if (stop.has(words[i])) n++;
    return [lang, n] as const;
  });
  scores.sort((a, b) => b[1] - a[1]);
  const [[lang, best], [, next]] = scores;
  // a short text (a quick comment) may hold only one listed word: enough when no other language has any
  const enough = best >= 2 || (best === 1 && words.length >= 2 && words.length <= 6);
  return enough && best > next ? lang : null;
}

const LANG_KEYS: Record<string, string> = typeof __RADICA_LANG_KEYS__ === "object" ? __RADICA_LANG_KEYS__ : {};
const gateway = () => (typeof location === "undefined" ? null : /^(.*\/contract\/web\/)[^/]+\//.exec(location.href)?.[1] ?? null);

let cachedGw: string | null | undefined;
let cachedAvail: string[] = [];

/** Languages we can translate between here: on the gateway, English plus those with a published radica-lang; at a
 * custom domain, those also pinned in this build and not failed to load (with the engine's container). */
export function availableLangs(): string[] {
  if (atCustomDomain()) return ["en", ...(heavyAvailable("assets") ? Object.keys(LANG_KEYS).filter((l) => LANGS[l] && heavyAvailable(`lang-${l}`)) : [])];
  const gw = gateway();
  if (gw !== cachedGw) {
    cachedGw = gw;
    cachedAvail = gw ? ["en", ...Object.keys(LANG_KEYS).filter((l) => LANG_KEYS[l] && LANGS[l])] : Object.keys(LANGS);
  }
  return cachedAvail;
}

/** Storage key of the language the reader picked on the Identity page. */
export const READER_LANG_KEY = "radica_lang";

/** The reader's language (their pick, else the browser's), when we can translate into it; otherwise English. */
export function readerLang(): string {
  const l = (safeStorage.getItem(READER_LANG_KEY) || (typeof navigator === "undefined" ? "en" : navigator.language) || "en").slice(0, 2).toLowerCase();
  return availableLangs().includes(l) ? l : "en";
}

/** Whether to offer Translate on a post: its language is known, available, and not the reader's. */
export function translatableFrom(text: string): string | null {
  const from = detectLang(text);
  return from && from !== readerLang() && availableLangs().includes(from) ? from : null;
}

type Registry = { from: string; to: string; files: Record<string, { name: string; expectedSha256Hash: string }> }[];

/** Languages the registry lists: at a custom domain only those downloaded so far (translateText loads them first). */
const registryLangs = (): string[] => availableLangs().filter((l) => l !== "en" && (!atCustomDomain() || !!heavyBlobUrl(`lang-${l}`, "registry.json")));

/**
 * Model list with absolute file URLs: on the gateway from each radica-lang container; at a custom domain from their
 * blob: URLs; elsewhere from the models downloaded into ui/translation-models (served by the dev server; Mozilla's
 * bucket allows no browser downloads).
 */
async function loadRegistry(): Promise<Registry> {
  const gw = gateway();
  const socket = atCustomDomain();
  const sources = registryLangs().map((l): ((name: string) => string | undefined) => {
    if (socket) return (name) => heavyBlobUrl(`lang-${l}`, name);
    const base = gw ? `${gw}${LANG_KEYS[l]}/` : new URL(`translation-models/${l}/`, document.baseURI).href;
    return (name) => `${base}${name}`;
  });
  const out: Registry = [];
  for (const url of sources) {
    // a language not downloaded/published is skipped (the dev server answers it with the app's page)
    const res = await fetch(url("registry.json")!, { credentials: "omit" }).catch(() => null);
    const reg: Record<string, Registry[number]["files"]> | null = res?.ok ? await res.json().catch(() => null) : null;
    if (!reg) continue;
    for (const [pair, files] of Object.entries(reg)) {
      const [from, to] = [pair.slice(0, 2), pair.slice(2, 4)];
      if (!LANGS[from] || !LANGS[to]) continue;
      const abs = Object.fromEntries(Object.entries(files).map(([part, f]) => [part, { ...f, name: url(`${pair}/${f.name}`) ?? "" }]));
      if (Object.values(abs).some((f) => !f.name)) continue; // a model file missing from its container
      out.push({ from, to, files: abs });
    }
  }
  if (!out.length) throw new Error(gw ? "no translation models published" : "no models here: run node ui/scripts/fetch-translation-models.mjs <lang>");
  return out;
}

let translator: Promise<{ translate: (r: { from: string; to: string; text: string; html: boolean }) => Promise<{ target: { text: string } }> }> | null = null;
let backing: { registry: Promise<Registry> } | null = null;
let registryRead = ""; // registryLangs() when the translator's registry was last read

/** At a custom domain the worker's engine files are blob: URLs, which cannot be a base: the worker gets this one, and its
 * fetch and importScripts map it to them. */
const HEAVY_BASE = "https://radica-heavy.invalid/translate/";
const ENGINE = ["translator-worker.js", "bergamot-translator-worker.js", "bergamot-translator-worker.wasm"];

/** The worker boot script: where the engine is, and at a custom domain the blob: URLs standing for that place. */
function workerBoot(): string {
  if (!atCustomDomain()) return `self.__bergamotBase=${JSON.stringify(new URL(heavyUrl("translate/"), document.baseURI).href)};`;
  const map = Object.fromEntries(ENGINE.map((f) => [HEAVY_BASE + f, heavyBlobUrl("assets", `translate/${f}`) ?? missingEngine(f)]));
  // in a function: top-level names here would clash with the engine scripts' own
  return `(()=>{const m=${JSON.stringify(map)},f=self.fetch.bind(self),i=self.importScripts.bind(self);` +
    `self.fetch=(u,o)=>f(m[String(u)]??u,o);self.importScripts=(...u)=>i(...u.map((x)=>m[String(x)]??x));})();` +
    `self.__bergamotBase=${JSON.stringify(HEAVY_BASE)};`;
}
const missingEngine = (f: string): never => {
  throw new Error(`translate/${f} missing from its container`);
};

function getTranslator() {
  // at a custom domain the registry lists only the languages downloaded so far: read it again when one is added
  // (the backing reads `registry` on every model lookup; the translator and its worker stay)
  const langs = registryLangs().join();
  if (backing && langs !== registryRead) backing.registry = loadRegistry();
  registryRead = langs;
  return (translator ??= (async () => {
    const { BatchTranslator, TranslatorBacking } = await import("@browsermt/bergamot-translator/translator.js");
    // The app runs in an opaque-origin iframe: a worker must come from a blob: URL, which then loads the engine by
    // absolute URL (vite.config.ts rewrites the worker to read self.__bergamotBase).
    const boot = URL.createObjectURL(new Blob([`${workerBoot()}importScripts(self.__bergamotBase+"translator-worker.js");`], { type: "text/javascript" }));
    class RadicaBacking extends TranslatorBacking {
      loadModelRegistery() {
        return loadRegistry();
      }
      loadWorker() {
        const Real = globalThis.Worker;
        globalThis.Worker = class extends Real {
          constructor() {
            super(boot);
          }
        };
        try {
          return super.loadWorker(); // creates its Worker synchronously, before its first await
        } finally {
          globalThis.Worker = Real;
        }
      }
    }
    const options = { pivotLanguage: "en", downloadTimeout: 0 };
    const b = new RadicaBacking(options);
    backing = b as unknown as { registry: Promise<Registry> };
    return new BatchTranslator(options, b);
  })().catch((err) => {
    translator = null;
    backing = null;
    throw err;
  }));
}

/** Plain text translated on this device; the first use downloads the engine and the models it needs. At a custom domain
 * the engine and the languages needed are downloaded first; throws with the reason when one cannot be had. */
export async function translateText(text: string, from: string, to: string): Promise<string> {
  for (const c of ["assets", ...[from, to].filter((l) => l !== "en").map((l) => `lang-${l}`)] as HeavyContainer[]) {
    if (!(await ensureHeavy(c))) throw new Error(`Translation is not available here: ${heavyReason(c)}`);
  }
  const t = await getTranslator();
  return (await t.translate({ from, to, text, html: false })).target.text;
}
