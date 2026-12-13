// Which Freenet node the client talks to when it is not served by one (Node: the terminal chat, the testnet seed).
// `RADICA_WEB_URL` (the contract URL of a Radica published on another node, e.g. the local testnet on 7510) moves both
// the node address and the app path, so the contracts written are the ones the app served there reads. Same rule as the
// desktop's parser (apps/desktop/src/target.rs): loopback http only, explicit port, a base58 contract key, nothing else.

export interface NodeOverride {
  /** `host:port` of the node, as given ("127.0.0.1:7510" or "localhost:7510") */
  host: string;
  /** `/v1/contract/web/<key>/`: the app path every contract's parameters are bound to */
  appPath: string;
}

const WEB_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):([1-9][0-9]{0,4})\/v1\/contract\/web\/([1-9A-HJ-NP-Za-km-z]{32,64})\/?$/;

export const webUrlError = (got: string): string =>
  `Radica: RADICA_WEB_URL must be http://127.0.0.1:<port>/v1/contract/web/<key>/ (got ${got})`;

/** Parse a testnet/override contract URL; throws `webUrlError` on anything else. */
export function parseWebUrl(s: string): NodeOverride {
  const m = WEB_URL_RE.exec(s);
  const port = m ? Number(m[2]) : 0;
  if (!m || port < 1 || port > 65535) throw new Error(webUrlError(s));
  return { host: `${m[1]}:${port}`, appPath: `/v1/contract/web/${m[3]}/` };
}

/** The override from `RADICA_WEB_URL`, only outside a page (no `location`); `null` when unset. Throws when malformed. */
export function nodeOverride(): NodeOverride | null {
  if (typeof (globalThis as { location?: unknown }).location !== "undefined") return null;
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.RADICA_WEB_URL;
  return raw ? parseWebUrl(raw) : null;
}

/** The node host the client uses off-node: the override's, else the default local node. */
export const offNodeHost = (): string => nodeOverride()?.host ?? "127.0.0.1:7509";
