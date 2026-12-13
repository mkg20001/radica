// Viso identity contract lookups, shared by every caller (badges, profiles, ante, GhostKey). Pure: the fetch is passed in,
// so tests run without a node.
//
// Most personas have no Viso identity contract (local keys, mock personas, most real users); on the real network such a
// lookup only ends with a timeout. So each persona is asked once at a time, and the answer ("none" and failures included)
// is kept for the session (`ttlMs`), instead of every sync pass and every caller asking again.

export interface VisoLookup {
  /** The persona's identity contract state, or null when it has none or the lookup failed. Never rejects. */
  get(pkHex: string): Promise<Uint8Array | null>;
}

const MAX_ENTRIES = 1000; // personas seen in one session; past this the cache starts over

export function createVisoLookup(
  fetch: (pkHex: string) => Promise<Uint8Array | null>,
  { ttlMs = 10 * 60_000, now = Date.now }: { ttlMs?: number; now?: () => number } = {}
): VisoLookup {
  const cache = new Map<string, { at: number; done: boolean; p: Promise<Uint8Array | null> }>();
  return {
    get(pkHex) {
      const hit = cache.get(pkHex);
      if (hit && (!hit.done || now() - hit.at < ttlMs)) return hit.p; // in flight, or answered within ttlMs
      if (cache.size >= MAX_ENTRIES) cache.clear();
      let p: Promise<Uint8Array | null>;
      try {
        p = fetch(pkHex).catch(() => null);
      } catch {
        p = Promise.resolve(null);
      }
      const entry = { at: now(), done: false, p };
      cache.set(pkHex, entry);
      // the ttl counts from the answer: a slow lookup is not asked again as soon as it lands
      void p.then(() => {
        entry.at = now();
        entry.done = true;
      });
      return p;
    },
  };
}
