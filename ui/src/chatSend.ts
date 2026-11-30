// Pure helpers for responsive chat sending and per-peer encryption-key freshness caching.

export const KEYS_FRESH_TTL_MS = 60_000;
export const CHAT_COOLDOWN_MS = 120;

/** Returns true when a peer's encryption keys have not been checked within `ttlMs`. */
export function shouldRefreshKeys(
  lastCheckedAt: number | undefined,
  now: number,
  ttlMs = KEYS_FRESH_TTL_MS,
): boolean {
  return lastCheckedAt === undefined || now - lastCheckedAt >= ttlMs;
}

/** Suppresses accidental duplicate double-submits of identical text inside `cooldownMs`, while allowing distinct back-to-back messages. */
export function shouldBlockRapidSend(
  prev: { time: number; text: string } | null,
  next: { time: number; text: string },
  cooldownMs = CHAT_COOLDOWN_MS,
): boolean {
  return Boolean(prev && next.time - prev.time < cooldownMs && prev.text === next.text);
}
