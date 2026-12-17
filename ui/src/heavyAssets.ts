// The image filter (its gzipped wasm, LiteRT runtime and model), the translation engine and the stock GIFs are ~75 MB that
// almost never change. On Freenet they live in extra web containers (radica-assets, radica-filter, radica-litert; see
// scripts/split-freenet-dist.mjs), so a Radica update re-uploads only the app. Elsewhere (dev server, Electron, a build
// without keys) they ship with the app.
// At a custom domain the node serves only the app's container, so a heavy container (and a radica-lang-<code>) is fetched
// as a contract over the node's WebSocket on first need, checked against the fingerprint pinned in this build, and served
// from blob: URLs for the page session (TASK-124; the sandboxed frame has no storage to keep it in).
import { containerOf } from "../scripts/heavy.mjs";
import { atCustomDomain } from "./nodeAddress.ts";
import { limiter } from "./limit.ts";

declare const __RADICA_ASSET_KEYS__: Record<string, string>;
declare const __RADICA_LANG_KEYS__: Record<string, string>;
declare const __RADICA_HEAVY_PINS__: Record<string, string>;

const KEYS: Record<string, string> = typeof __RADICA_ASSET_KEYS__ === "object" ? __RADICA_ASSET_KEYS__ : {};
const LANG_KEYS: Record<string, string> = typeof __RADICA_LANG_KEYS__ === "object" ? __RADICA_LANG_KEYS__ : {};
const PINS: Record<string, string> = typeof __RADICA_HEAVY_PINS__ === "object" ? __RADICA_HEAVY_PINS__ : {};
const GATEWAY_APP = /^(.*\/contract\/web\/)[^/]+\//;

/** A web container of heavy files: one of scripts/heavy.mjs' CONTAINERS, or a translation language's. */
export type HeavyContainer = "assets" | "filter" | "litert" | `lang-${string}`;

/** Detail of the `radica:heavy` event dispatched on globalThis while a container loads at a custom domain. */
export interface HeavyEvent {
  container: HeavyContainer;
  state: "loading" | "ready" | "failed";
  /** fraction received, 0..1 (only while loading, when the node streams the answer) */
  progress?: number;
  reason?: string;
}

const DEFAULT: HeavyContainer[] = ["assets", "filter", "litert"];
const loads = new Map<HeavyContainer, Promise<boolean>>();
const urls = new Map<HeavyContainer, Map<string, string>>(); // container -> path -> blob: URL
const failures = new Map<HeavyContainer, string>();
const queue = limiter(1); // one container at a time: each is tens of MB in memory while it is unpacked

const keyOf = (c: HeavyContainer): string => (c.startsWith("lang-") ? LANG_KEYS[c.slice(5)] : KEYS[c]) ?? "";

/** Why `c` cannot be loaded at a custom domain before trying, or null. */
function refusal(c: HeavyContainer): string | null {
  if (!keyOf(c)) return "not published for this version of Radica";
  if (!PINS[c]) return "no fingerprint pinned in this version of Radica";
  const memory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory;
  if (memory !== undefined && memory < 2) return "too little memory on this device";
  return null;
}

/** Why the files of `c` are not available here, or null: always null off a custom domain. */
export const heavyReason = (c: HeavyContainer): string | null => (atCustomDomain() ? failures.get(c) ?? refusal(c) : null);

/** Whether the heavy files can be had here: off a custom domain always; at one while the container (no argument: assets,
 * filter and litert) is published, pinned, and has not failed to load. */
export const heavyAvailable = (c?: HeavyContainer): boolean => (c ? [c] : DEFAULT).every((x) => heavyReason(x) === null);

const emit = (detail: HeavyEvent): void => {
  (globalThis as { dispatchEvent?: (e: Event) => boolean }).dispatchEvent?.(new CustomEvent("radica:heavy", { detail }));
};

const TYPES: Record<string, string> = { wasm: "application/wasm", js: "text/javascript", gif: "image/gif", json: "application/json" };

async function load(c: HeavyContainer): Promise<void> {
  emit({ container: c, state: "loading", progress: 0 });
  const { fetchContainerState, verifiedFiles } = await import("./webContainer.ts");
  const files = await verifiedFiles(await fetchContainerState(keyOf(c), (progress) => emit({ container: c, state: "loading", progress })), PINS[c]);
  const map = new Map<string, string>();
  for (const [rel, bytes] of files) map.set(rel, URL.createObjectURL(new Blob([bytes as BlobPart], { type: TYPES[rel.split(".").pop()!] ?? "application/octet-stream" })));
  urls.set(c, map);
}

/** Makes the files of `c` available: at once off a custom domain; at one, the first call downloads, checks and unpacks
 * the container (one at a time), later calls share that result. Resolves false, never rejects, when it cannot be had
 * (`heavyReason` says why); a reload tries again. */
export function ensureHeavy(c: HeavyContainer): Promise<boolean> {
  if (!atCustomDomain()) return Promise.resolve(true);
  let p = loads.get(c);
  if (!p) {
    const refused = refusal(c);
    p = refused
      ? Promise.resolve(false)
      : queue(() => load(c)).then(
          () => (emit({ container: c, state: "ready" }), true),
          (e: unknown) => {
            const reason = e instanceof Error ? e.message : String(e);
            failures.set(c, reason);
            emit({ container: c, state: "failed", reason });
            return false;
          },
        );
    if (!refused) loads.set(c, p);
  }
  return p;
}

/** blob: URL of the file at `rel` ("moderation/litert/x.wasm") in a container loaded by `ensureHeavy`, else undefined. */
export const heavyBlobUrl = (c: HeavyContainer, rel: string): string | undefined => urls.get(c)?.get(rel);

/** URL of a heavy file, given by its path in the app ("moderation/…", "./gifs/…"); other URLs come back unchanged. At a
 * custom domain: its blob: URL once its container is loaded, else the path unchanged. */
export function heavyUrl(path: string): string {
  if (!atCustomDomain()) return heavyUrlFor(path, KEYS, typeof location === "undefined" ? "" : location.href);
  const rel = path.replace(/^\.?\//, "");
  const c = containerOf(rel);
  return (c && heavyBlobUrl(c, rel)) || path;
}

export function heavyUrlFor(path: string, keys: Record<string, string>, pageUrl: string): string {
  const m = GATEWAY_APP.exec(pageUrl);
  const rel = path.replace(/^\.?\//, "");
  const container = containerOf(rel);
  const key = m && container ? keys[container] : "";
  return key ? `${m![1]}${key}/${rel}` : path;
}
