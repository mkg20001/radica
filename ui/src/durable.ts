// Durable keys (see CONTEXT.md): page-storage keys that must outlive a browser refresh in Freenet's sandboxed shell,
// where only the URL hash survives one. Every write to a durable key is copied to the node's delegate, all of them in
// one package per persona; at sign-in the package fills in what the page lost. The page wins when it already holds a key.

import { safeStorage } from "./storage.ts";
import { DURABLE_PREFIXES, isDurableStorageKey } from "./storageKeys.ts";

export { DURABLE_PREFIXES };

/** The delegate refuses values over 256 KB. */
const MAX_PACKAGE = 256 * 1024;
const CHUNK0_LIMIT = MAX_PACKAGE - 32; // reserve headroom for `"_more":"16"`
const MAX_EXTRA_CHUNKS = 16;
const SAVE_DELAY_MS = 1500;
export const FAST_SAVE_DELAY_MS = 100;

const utf8 = new TextEncoder();
const byteLen = (s: string) => utf8.encode(s).byteLength;

const CRITICAL_PREFIXES = [
  "radica_secret_sessions",
  "radica_secret_active_ttl_",
  "radica_secret_peers_",
  "radica_secret_removed_",
  "radica_secret_burned_",
  "radica_secret_failed_",
  "radica_secret_device_",
  "radica_hidden_users",
  "radica_trusted_blocklists",
  "freenet_room_key_",
  "radica_pinned_chats_",
] as const;

const isCriticalKey = (k: string) => CRITICAL_PREFIXES.some((p) => k.startsWith(p));
const isFastSaveKey = (k: string) => k.startsWith("radica_secret_sessions") || k.startsWith("radica_secret_plain_") || k.startsWith("radica_secret_device_");

export const isDurable = isDurableStorageKey;
const packageKey = (persona: string) => `durable:${persona}`;
const chunkKey = (persona: string, index: number) => `durable:${persona}:${index}`;

export interface DurableStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  keys(): string[];
  onWrite?: (key: string) => void;
}

export interface DurableNode {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export function createDurable(store: DurableStore, node: DurableNode, delayMs = SAVE_DELAY_MS) {
  let persona = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingFast = false;
  let nextSaveAt = 0;
  let inFlight: Promise<void> | null = null;
  let dirtyWhileSaving = false;
  let prevExtraChunks = 0;
  let started!: () => void;
  const ready = new Promise<void>((r) => (started = r));

  const clearScheduled = () => {
    clearTimeout(timer);
    timer = undefined;
    pendingFast = false;
    nextSaveAt = 0;
  };

  const clearTailChunks = async (fromIndex: number, toIndex: number) => {
    if (toIndex < fromIndex) return;
    await Promise.all(
      Array.from({ length: toIndex - fromIndex + 1 }, (_, i) => node.put(chunkKey(persona, fromIndex + i), ""))
    );
  };

  const save = async () => {
    const pkg: Record<string, string> = {};
    for (const k of store.keys().filter(isDurable)) {
      const v = store.getItem(k);
      if (v !== null) pkg[k] = v;
    }
    const singleJson = JSON.stringify(pkg);
    if (byteLen(singleJson) <= MAX_PACKAGE) {
      await node.put(packageKey(persona), singleJson);
      if (prevExtraChunks > 0) {
        await clearTailChunks(1, prevExtraChunks);
        prevExtraChunks = 0;
      }
      return;
    }

    const entries = Object.entries(pkg).sort(([ka, va], [kb, vb]) => {
      const ca = isCriticalKey(ka) ? 0 : 1;
      const cb = isCriticalKey(kb) ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return byteLen(ka) + byteLen(va) - (byteLen(kb) + byteLen(vb));
    });

    const chunks: Record<string, string>[] = [{}];
    const chunkBytes = [2];
    const chunkHasKeys = [false];

    for (const [k, v] of entries) {
      const pairBytes = byteLen(JSON.stringify(k)) + 1 + byteLen(JSON.stringify(v));
      if (2 + pairBytes > CHUNK0_LIMIT) {
        console.warn(`[Durable] Skipping oversized key "${k}" (${2 + pairBytes} bytes > ${CHUNK0_LIMIT})`);
        continue;
      }
      const idx = chunks.length - 1;
      const limit = idx === 0 ? CHUNK0_LIMIT : MAX_PACKAGE;
      const addBytes = (chunkHasKeys[idx] ? 1 : 0) + pairBytes;
      if (chunkBytes[idx] + addBytes <= limit) {
        chunks[idx][k] = v;
        chunkBytes[idx] += addBytes;
        chunkHasKeys[idx] = true;
      } else {
        if (chunks.length - 1 >= MAX_EXTRA_CHUNKS) {
          console.warn(`[Durable] Exceeded ${MAX_EXTRA_CHUNKS} extra chunks; skipping remaining keys`);
          break;
        }
        chunks.push({ [k]: v });
        chunkBytes.push(2 + pairBytes);
        chunkHasKeys.push(true);
      }
    }

    const extraCount = chunks.length - 1;
    if (extraCount > 0) {
      await Promise.all(
        Array.from({ length: extraCount }, (_, i) => node.put(chunkKey(persona, i + 1), JSON.stringify(chunks[i + 1])))
      );
    }
    const headObj = extraCount > 0 ? { ...chunks[0], _more: String(extraCount) } : chunks[0];
    await node.put(packageKey(persona), JSON.stringify(headObj));
    if (prevExtraChunks > extraCount) {
      await clearTailChunks(extraCount + 1, prevExtraChunks);
    }
    prevExtraChunks = extraCount;
  };

  const runSave = (): Promise<void> => {
    if (!persona) return Promise.resolve();
    if (inFlight) {
      dirtyWhileSaving = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        dirtyWhileSaving = false;
        await save();
      } while (dirtyWhileSaving);
    })().finally(() => {
      inFlight = null;
      dirtyWhileSaving = false;
    });
    return inFlight;
  };

  const scheduleSave = (fast = false) => {
    const wait = fast ? Math.min(delayMs, FAST_SAVE_DELAY_MS) : delayMs;
    const targetAt = Date.now() + wait;
    if (timer !== undefined) {
      if (pendingFast && !fast) return;
      if (fast && !pendingFast && nextSaveAt <= targetAt) {
        pendingFast = true;
        return;
      }
      clearTimeout(timer);
    }
    pendingFast = fast;
    nextSaveAt = targetAt;
    timer = setTimeout(() => {
      timer = undefined;
      pendingFast = false;
      nextSaveAt = 0;
      void runSave().catch((e) => console.warn("[Durable] Could not save to the node", e));
    }, wait);
  };

  return {
    /** At sign-in: bring back the durable keys the page lost, then copy every later write of one to the node. */
    async start(who: string): Promise<void> {
      persona = who;
      let saved: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse((await node.get(packageKey(who))) || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed as Record<string, unknown>;
      } catch {}
      const moreRaw = Number(saved._more);
      const more = Number.isInteger(moreRaw) && moreRaw > 0 ? Math.min(moreRaw, MAX_EXTRA_CHUNKS) : 0;
      prevExtraChunks = more;
      if (more > 0) {
        const extraRaw = await Promise.all(
          Array.from({ length: more }, (_, i) => node.get(chunkKey(who, i + 1)).catch(() => null))
        );
        for (const raw of extraRaw) {
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
                if (isDurable(k) && !(k in saved)) saved[k] = v;
              }
            }
          } catch {}
        }
      }
      for (const [k, v] of Object.entries(saved))
        if (isDurable(k) && typeof v === "string" && store.getItem(k) === null) store.setItem(k, v);
      store.onWrite = (key) => isDurable(key) && scheduleSave(isFastSaveKey(key));
      const durableKeys = store.keys().filter(isDurable);
      if (durableKeys.length > 0) scheduleSave(durableKeys.some(isFastSaveKey)); // what was written before sign-in reaches the node too
      started();
    },

    /** Resolves once start() brought back what the node kept. */
    ready,

    /** Save now instead of after the delay (tests, page hide). */
    flush: () => {
      clearScheduled();
      return runSave();
    },
  };
}

export const durable = createDurable(safeStorage, {
  get: (key) => import("./delegate.ts").then((m) => m.nodeGet(key), () => null),
  put: (key, value) => import("./delegate.ts").then((m) => m.nodePut(key, value), () => {}),
});

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void durable.flush());
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void durable.flush();
    });
  }
}

