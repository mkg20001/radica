// Durable keys (see CONTEXT.md): page-storage keys that must outlive a browser refresh in Freenet's sandboxed shell,
// where only the URL hash survives one. Every write to a durable key is copied to the node's delegate; at sign-in the
// copy fills in what the page lost. The page wins when it already holds a key. Two packages per persona: the shared one
// (all clients) and the device one (per-device keys, read into the page and written only by a client without own storage:
// two clients must not share a Secret Chat device key).

import { safeStorage } from "./storage.ts";
import { DURABLE_PREFIXES, isDurableStorageKey, isPerDeviceStorageKey } from "./storageKeys.ts";
import { rotateSharedDeviceKey } from "./secretChatTransport.ts";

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
const deviceKey = (persona: string) => `durable:${persona}:device`;
const chunkKey = (base: string, index: number) => `${base}:${index}`;
const hasKeysIn = (o: object) => Object.keys(o).length > 0;
const only = (data: Record<string, string>, perDevice: boolean) =>
  Object.fromEntries(Object.entries(data).filter(([k]) => isPerDeviceStorageKey(k) === perDevice));

function parsePackage(raw: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {}
  return {};
}

export interface DurableStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  keys(): string[];
  /** This client keeps its page storage itself (absent: it does not). */
  persistent?(): boolean;
  onWrite?: (key: string) => void;
}

export interface DurableNode {
  /** null: no such value. Throws when the node did not answer. */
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
  // a package is written only once start() has read it: a failed read must never end in an overwrite
  let writeShared = false;
  let writeDevice = false;
  let sharedChunks = 0;
  let deviceChunks = 0;
  let started!: () => void;
  const ready = new Promise<void>((r) => (started = r));

  const clearScheduled = () => {
    clearTimeout(timer);
    timer = undefined;
    pendingFast = false;
    nextSaveAt = 0;
  };

  const clearTailChunks = async (base: string, fromIndex: number, toIndex: number) => {
    if (toIndex < fromIndex) return;
    await Promise.all(
      Array.from({ length: toIndex - fromIndex + 1 }, (_, i) => node.put(chunkKey(base, fromIndex + i), ""))
    );
  };

  /** Write `pkg` under `base`, chunked; returns how many extra chunks it took. */
  const write = async (base: string, pkg: Record<string, string>, prevExtraChunks: number): Promise<number> => {
    const singleJson = JSON.stringify(pkg);
    if (byteLen(singleJson) <= MAX_PACKAGE) {
      await node.put(base, singleJson);
      if (prevExtraChunks > 0) await clearTailChunks(base, 1, prevExtraChunks);
      return 0;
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
        Array.from({ length: extraCount }, (_, i) => node.put(chunkKey(base, i + 1), JSON.stringify(chunks[i + 1])))
      );
    }
    const headObj = extraCount > 0 ? { ...chunks[0], _more: String(extraCount) } : chunks[0];
    await node.put(base, JSON.stringify(headObj));
    if (prevExtraChunks > extraCount) {
      await clearTailChunks(base, extraCount + 1, prevExtraChunks);
    }
    return extraCount;
  };

  const save = async () => {
    const all: Record<string, string> = {};
    for (const k of store.keys().filter(isDurable)) {
      const v = store.getItem(k);
      if (v !== null) all[k] = v;
    }
    if (writeShared) sharedChunks = await write(packageKey(persona), only(all, false), sharedChunks);
    const mine = only(all, true);
    if (writeDevice && hasKeysIn(mine)) deviceChunks = await write(deviceKey(persona), mine, deviceChunks);
  };

  /** A whole package from the node; null when any of its reads failed. */
  const read = async (base: string) => {
    try {
      const head = parsePackage(await node.get(base));
      const moreRaw = Number(head._more);
      const more = Number.isInteger(moreRaw) && moreRaw > 0 ? Math.min(moreRaw, MAX_EXTRA_CHUNKS) : 0;
      const extras = await Promise.all(Array.from({ length: more }, (_, i) => node.get(chunkKey(base, i + 1))));
      const data: Record<string, string> = {};
      for (const part of [head, ...extras.map(parsePackage)])
        for (const [k, v] of Object.entries(part)) if (isDurable(k) && typeof v === "string" && !(k in data)) data[k] = v;
      return { data, more, complete: extras.every(Boolean) };
    } catch (e) {
      console.warn(`[Durable] Could not read ${base}; not overwriting it this session`, e);
      return null;
    }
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
      writeShared = writeDevice = false;
      const shared = await read(packageKey(who));
      const device = await read(deviceKey(who));
      sharedChunks = shared?.more ?? 0;
      deviceChunks = device?.more ?? 0;
      // per-device keys still in the shared package (written before the split): they move to the device package, whoever
      // runs first, and leave the shared one only once the node gives them back
      const legacy = only(shared?.data ?? {}, true);
      let deviceSafe = !!device && device.complete && hasKeysIn(device.data);
      if (device && !deviceSafe && hasKeysIn(legacy)) {
        const copy = { ...legacy, ...device.data };
        try {
          deviceChunks = await write(deviceKey(who), copy, deviceChunks);
          const back = await read(deviceKey(who));
          deviceSafe = !!back && Object.entries(copy).every(([k, v]) => back.data[k] === v);
        } catch (e) {
          console.warn("[Durable] Could not move the device keys", e);
        }
      }
      const own = store.persistent?.() ?? false;
      // own storage holding the very key the node has: copied between clients (before the split), so this one gets its own
      const slot = `radica_secret_device_${who}`;
      const mine = store.getItem(slot);
      if (own && mine && [device?.data[slot], shared?.data[slot]].includes(mine)) rotateSharedDeviceKey(store, who);
      const restore = { ...(own ? {} : { ...legacy, ...only(device?.data ?? {}, true) }), ...only(shared?.data ?? {}, false) };
      for (const [k, v] of Object.entries(restore)) if (store.getItem(k) === null) store.setItem(k, v);
      writeShared = !!shared && (deviceSafe || !hasKeysIn(legacy));
      writeDevice = !own && !!device && (deviceSafe || (!!shared && !hasKeysIn(legacy)));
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
  get: (key) => import("./delegate.ts").then((m) => m.nodeRead(key)),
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

