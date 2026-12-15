// The fedlink bridge Radica talks to (TASK-105, Plan §2): a domain and the bridge's Ed25519 key, set per device in
// Settings → Fediverse bridge, with the maintainer's instance as the default (a testnet build: the local bridge from
// `TESTNET.fedlink`, else no bridge at all: a testnet build never uses the production bridge, TASK-102). The bridge key is the trust anchor: its pointer, meta contract and inbox shards are checked against
// it; the domain is only compared with the bridge's own signed config. Also the per-device picture switch and the
// per-persona cache key names and the durable claim marker. Validators are pure; the load/save helpers go through `safeStorage`.
import { fromBase58, toBase58 } from "./base58.ts";
import { bytesToHex } from "./crypto.ts";
import { safeStorage } from "./storage.ts";
import { TESTNET, type TestnetConfig } from "./testnetConfig.ts";

export interface FedlinkBridge {
  /** `host` (a published build) or `host[:port]` (a testnet build), lower case */
  domain: string;
  /** the bridge's Ed25519 public key, base58 (32 bytes) */
  key: string;
}

/** Storage: the chosen bridge `{domain, key}` (absent = the default). Per device, not sensitive. */
export const FEDLINK_BRIDGE_KEY = "radica_fedlink_bridge";
/** Storage: "1" = load fediverse pictures without asking (default off). Per device, not sensitive. */
export const FEDLINK_MEDIA_KEY = "radica_fedlink_media";
/** Storage prefix of the settings above and of the per-persona cache `radica_fedlink_<persona>_<bridge key>`. */
export const FEDLINK_PREFIX = "radica_fedlink_";

/** The maintainer's instance (`fedlink-bridge.service`, read from its admin `/api/status` on 2026-12-13). */
export const DEFAULT_FEDLINK_BRIDGE: Readonly<FedlinkBridge> = Object.freeze({
  domain: "freenet-fedlink.com",
  key: "DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg",
});

/** The default bridge of this build: the maintainer's in a normal build; in a testnet build its local bridge
 *  (`TESTNET.fedlink`), or null when it has none (a testnet never falls back to the production bridge). */
export function defaultFedlinkBridge(testnet: TestnetConfig | null = TESTNET): FedlinkBridge | null {
  if (!testnet) return { ...DEFAULT_FEDLINK_BRIDGE };
  const f = testnet.fedlink;
  return f ? { domain: f.domain, key: f.bridgeKey } : null;
}

/** What a testnet build without a bridge shows in Identity → Fediverse and Settings (one line, no production domain). */
export const TESTNET_NO_BRIDGE_TEXT =
  "This testnet has no fediverse bridge: start it with `nix run .#desktop-testnet` or `npm run app:testnet` (without --no-fedlink); <testnet dir>/fedlink/status.json says why it did not start.";

/** The host of a bridge domain as typed or stored: trimmed, lower case, without scheme, trailing `/` and port. */
function bridgeHost(domain: unknown): string {
  if (typeof domain !== "string") return "";
  return domain
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:[0-9]*$/, "");
}

/** The production bridge, by its key or its domain (exact host, any port; a subdomain is another bridge). */
export function isProductionFedlinkBridge(b: { domain?: unknown; key?: unknown } | null | undefined): boolean {
  if (!b) return false;
  const key = typeof b.key === "string" ? b.key.trim() : "";
  return key === DEFAULT_FEDLINK_BRIDGE.key || bridgeHost(b.domain) === DEFAULT_FEDLINK_BRIDGE.domain;
}

/** Defence in depth for the client wiring (`fedlink.ts` `appFedlinkDeps`): a testnet build never talks to the production
 *  bridge. Throws then; a normal build passes everything. */
export function assertFedlinkBridgeAllowed(b: FedlinkBridge, testnetBuild: boolean = !!TESTNET): void {
  if (testnetBuild && isProductionFedlinkBridge(b)) throw new Error("fedlink: a testnet build never uses the production bridge");
}

/** A bridge key as typed: trimmed canonical base58 of exactly 32 bytes, else null. */
export function validFedlinkKey(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!s || s.length > 44) return null;
  try {
    const b = fromBase58(s);
    return b.length === 32 && toBase58(b) === s ? s : null;
  } catch {
    return null;
  }
}

/** The bridge key's 32 bytes as hex (for `pointerKey(hex, "fedlink.meta")` and signature checks). Throws on a bad key. */
export function fedlinkKeyHex(key: string): string {
  const k = validFedlinkKey(key);
  if (!k) throw new Error("fedlink: not a bridge key");
  return bytesToHex(fromBase58(k));
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);

/** A bridge domain as typed: lower-cased, an `https://` (or, testnet, `http://`) prefix and a trailing `/` tolerated.
 *  `host` with at least two labels; with `allowPort` (a testnet build) also a single label and `host:port`. Else null. */
export function validFedlinkDomain(input: unknown, allowPort: boolean = !!TESTNET): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim().toLowerCase();
  s = s.replace(allowPort ? /^https?:\/\// : /^https:\/\//, "").replace(/\/$/, "");
  const m = /^([^:]+)(?::([0-9]+))?$/.exec(s);
  if (!m) return null;
  const [, host, port] = m;
  if (host.length > 253 || !HOST.test(host)) return null;
  if (port !== undefined) {
    if (!allowPort || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return null;
  } else if (!allowPort && !host.includes(".")) return null;
  return s;
}

export type FedlinkBridgeError = "domain" | "key" | "production";
export type FedlinkBridgeCheck = { ok: true; bridge: FedlinkBridge } | { ok: false; error: FedlinkBridgeError };

/** Validate a `{domain, key}` pair (the Settings form). A bad domain or key wins; then, in a testnet build
 *  (`testnetBuild`), the production bridge (its key or domain) is refused with `error: "production"`. */
export function validateFedlinkBridge(
  input: { domain?: unknown; key?: unknown },
  allowPort: boolean = !!TESTNET,
  testnetBuild: boolean = !!TESTNET,
): FedlinkBridgeCheck {
  const domain = validFedlinkDomain(input?.domain, allowPort);
  if (!domain) return { ok: false, error: "domain" };
  const key = validFedlinkKey(input?.key);
  if (!key) return { ok: false, error: "key" };
  const bridge = { domain, key };
  if (testnetBuild && isProductionFedlinkBridge(bridge)) return { ok: false, error: "production" };
  return { ok: true, bridge };
}

/** The stored bridge, or (a copy of) `fallback` when nothing, or nothing valid in this build, is stored (a testnet
 *  build ignores a stored production bridge). `fallback` null: no bridge. Pure. */
export function parseStoredBridge(
  raw: string | null,
  fallback: FedlinkBridge | null,
  allowPort: boolean = !!TESTNET,
  testnetBuild: boolean = !!TESTNET,
): FedlinkBridge | null {
  const dflt = fallback ? { ...fallback } : null;
  if (!raw) return dflt;
  try {
    const r = validateFedlinkBridge(JSON.parse(raw), allowPort, testnetBuild);
    return r.ok ? r.bridge : dflt;
  } catch {
    return dflt;
  }
}

export const sameFedlinkBridge = (a: FedlinkBridge, b: FedlinkBridge): boolean => a.domain === b.domain && a.key === b.key;

/** The domain the bridge's signed config names, when it differs from the configured one ("the bridge says it is <domain>"),
 *  else null. Compared case-insensitively, `host[:port]` as stored. */
export function fedlinkDomainMismatch(bridge: FedlinkBridge, configDomain: string): string | null {
  return configDomain.trim().toLowerCase() === bridge.domain.toLowerCase() ? null : configDomain;
}

/** The bridge this device uses, or null (a testnet build without a bridge, and nothing valid stored). */
export function loadFedlinkBridge(): FedlinkBridge | null {
  return parseStoredBridge(safeStorage.getItem(FEDLINK_BRIDGE_KEY), defaultFedlinkBridge());
}

/** `b` is this build's default bridge (never true when the build has none). */
export function isDefaultFedlinkBridge(b: FedlinkBridge | null): boolean {
  const d = defaultFedlinkBridge();
  return !!b && !!d && sameFedlinkBridge(b, d);
}

/** Save the Settings form. The default is stored as "nothing" (so a new default reaches this device). A different bridge
 *  key drops every fedlink cache. Returns the check result and whether the bridge changed. A testnet build refuses the
 *  production bridge (`error: "production"`). */
export function saveFedlinkBridge(input: { domain?: unknown; key?: unknown }): FedlinkBridgeCheck & { changed?: boolean } {
  const r = validateFedlinkBridge(input);
  if (!r.ok) return r;
  const before = loadFedlinkBridge();
  if (isDefaultFedlinkBridge(r.bridge)) safeStorage.removeItem(FEDLINK_BRIDGE_KEY);
  else safeStorage.setItem(FEDLINK_BRIDGE_KEY, JSON.stringify(r.bridge));
  if (before?.key !== r.bridge.key) dropFedlinkCache();
  return { ...r, changed: !before || !sameFedlinkBridge(before, r.bridge) };
}

/** Back to the default bridge, or to none in a testnet build without one: removes the stored value (drops the caches if
 *  the key changes). Returns the bridge now in use. */
export function resetFedlinkBridge(): FedlinkBridge | null {
  const before = loadFedlinkBridge();
  safeStorage.removeItem(FEDLINK_BRIDGE_KEY);
  const after = loadFedlinkBridge();
  if (before?.key !== after?.key) dropFedlinkCache();
  return after;
}

/** Load fediverse pictures without asking (default off: they load on tap). */
export const fedlinkMediaAuto = (): boolean => safeStorage.getItem(FEDLINK_MEDIA_KEY) === "1";
export function setFedlinkMediaAuto(on: boolean): void {
  if (on) safeStorage.setItem(FEDLINK_MEDIA_KEY, "1");
  else safeStorage.removeItem(FEDLINK_MEDIA_KEY);
}

/** The cache of one persona on one bridge (persona state, inbox version and entries, outbox versions): public data. */
export const fedlinkCacheKey = (persona: string, bridgeKey: string): string => `${FEDLINK_PREFIX}${persona}_${bridgeKey}`;

/** Storage prefix of the claim marker `radica_fedlink_claimed_<persona>_<bridge key>` (TASK-112): durable (shared
 *  package), so a persona that claimed a handle on a bridge starts it at boot after a reload that lost page storage.
 *  A persona hex never equals `claimed`, so a marker never collides with a cache key. */
export const FEDLINK_CLAIMED_PREFIX = `${FEDLINK_PREFIX}claimed_`;

/** Where the claim marker of one persona on one bridge lives. */
export const fedlinkClaimKey = (persona: string, bridgeKey: string): string => `${FEDLINK_CLAIMED_PREFIX}${persona}_${bridgeKey}`;

/** What `readFedlinkClaim` / `writeFedlinkClaim` need from storage (`safeStorage` in the app). */
export interface FedlinkClaimStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** The marker's stored value: `{"v":1,"handle":"@…"}`. */
export const fedlinkClaimValue = (handle: string): string => JSON.stringify({ v: 1, handle });

/** Parse a stored marker (pure): `{ handle }` when it is `v: 1` with a string `handle`, else null (none, damaged, other). */
export function parseFedlinkClaim(raw: string | null | undefined): { handle: string } | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as { v?: unknown; handle?: unknown } | null;
    return m && typeof m === "object" && m.v === 1 && typeof m.handle === "string" ? { handle: m.handle } : null;
  } catch {
    return null;
  }
}

/** This persona claimed a handle on this bridge (the durable marker), or null. The handle is for logs only. */
export function readFedlinkClaim(persona: string, bridgeKey: string, store: Pick<FedlinkClaimStore, "getItem"> = safeStorage): { handle: string } | null {
  try {
    return parseFedlinkClaim(store.getItem(fedlinkClaimKey(persona, bridgeKey)));
  } catch {
    return null;
  }
}

/** Set the marker to `handle` (written only when the stored value differs: a durable write rewrites the node package),
 *  or remove it (`null`). Returns whether storage was touched. Storage errors are swallowed (the marker is a hint). */
export function writeFedlinkClaim(persona: string, bridgeKey: string, handle: string | null, store: FedlinkClaimStore = safeStorage): boolean {
  const key = fedlinkClaimKey(persona, bridgeKey);
  try {
    const cur = store.getItem(key);
    if (handle === null) {
      if (cur === null) return false;
      store.removeItem(key);
      return true;
    }
    const value = fedlinkClaimValue(handle);
    if (cur === value) return false;
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** A fedlink cache key or claim marker (not one of the two settings). With `persona`, only that persona's caches and
 *  markers. */
export function isFedlinkCacheKey(k: string, persona?: string): boolean {
  if (!k.startsWith(FEDLINK_PREFIX) || k === FEDLINK_BRIDGE_KEY || k === FEDLINK_MEDIA_KEY) return false;
  return persona === undefined || k.startsWith(`${FEDLINK_PREFIX}${persona}_`) || k.startsWith(`${FEDLINK_CLAIMED_PREFIX}${persona}_`);
}

/** Remove the fedlink caches and claim markers (all, or one persona's: sign-out). The settings stay. Returns how many
 *  were removed. */
export function dropFedlinkCache(persona?: string): number {
  const keys = safeStorage.keys().filter((k) => isFedlinkCacheKey(k, persona));
  for (const k of keys) safeStorage.removeItem(k);
  return keys.length;
}
