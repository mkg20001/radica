// The fedlink bridge Radica talks to (TASK-098, Plan §2): a domain and the bridge's Ed25519 key, set per device in
// Settings → Fediverse bridge, with the maintainer's instance as the default (a testnet build: the local bridge from
// `TESTNET.fedlink`). The bridge key is the trust anchor: its pointer, meta contract and inbox shards are checked against
// it; the domain is only compared with the bridge's own signed config. Also the per-device picture switch and the
// per-persona cache key names. Validators are pure; the load/save helpers go through `safeStorage`.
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

/** The default bridge of this build: the testnet's local bridge in a testnet build that has one, else the maintainer's. */
export function defaultFedlinkBridge(testnet: TestnetConfig | null = TESTNET): FedlinkBridge {
  const f = testnet?.fedlink;
  return f ? { domain: f.domain, key: f.bridgeKey } : { ...DEFAULT_FEDLINK_BRIDGE };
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

export type FedlinkBridgeCheck = { ok: true; bridge: FedlinkBridge } | { ok: false; error: "domain" | "key" };

/** Validate a `{domain, key}` pair (the Settings form). */
export function validateFedlinkBridge(input: { domain?: unknown; key?: unknown }, allowPort: boolean = !!TESTNET): FedlinkBridgeCheck {
  const domain = validFedlinkDomain(input?.domain, allowPort);
  if (!domain) return { ok: false, error: "domain" };
  const key = validFedlinkKey(input?.key);
  if (!key) return { ok: false, error: "key" };
  return { ok: true, bridge: { domain, key } };
}

/** The stored bridge, or `fallback` when nothing (or nothing valid in this build) is stored. Pure. */
export function parseStoredBridge(raw: string | null, fallback: FedlinkBridge, allowPort: boolean = !!TESTNET): FedlinkBridge {
  if (!raw) return { ...fallback };
  try {
    const r = validateFedlinkBridge(JSON.parse(raw), allowPort);
    return r.ok ? r.bridge : { ...fallback };
  } catch {
    return { ...fallback };
  }
}

export const sameFedlinkBridge = (a: FedlinkBridge, b: FedlinkBridge): boolean => a.domain === b.domain && a.key === b.key;

/** The domain the bridge's signed config names, when it differs from the configured one ("the bridge says it is <domain>"),
 *  else null. Compared case-insensitively, `host[:port]` as stored. */
export function fedlinkDomainMismatch(bridge: FedlinkBridge, configDomain: string): string | null {
  return configDomain.trim().toLowerCase() === bridge.domain.toLowerCase() ? null : configDomain;
}

/** The bridge this device uses. */
export function loadFedlinkBridge(): FedlinkBridge {
  return parseStoredBridge(safeStorage.getItem(FEDLINK_BRIDGE_KEY), defaultFedlinkBridge());
}

export const isDefaultFedlinkBridge = (b: FedlinkBridge): boolean => sameFedlinkBridge(b, defaultFedlinkBridge());

/** Save the Settings form. The default is stored as "nothing" (so a new default reaches this device). A different bridge
 *  key drops every fedlink cache. Returns the check result and whether the bridge changed. */
export function saveFedlinkBridge(input: { domain?: unknown; key?: unknown }): FedlinkBridgeCheck & { changed?: boolean } {
  const r = validateFedlinkBridge(input);
  if (!r.ok) return r;
  const before = loadFedlinkBridge();
  if (isDefaultFedlinkBridge(r.bridge)) safeStorage.removeItem(FEDLINK_BRIDGE_KEY);
  else safeStorage.setItem(FEDLINK_BRIDGE_KEY, JSON.stringify(r.bridge));
  if (before.key !== r.bridge.key) dropFedlinkCache();
  return { ...r, changed: !sameFedlinkBridge(before, r.bridge) };
}

/** Back to the default bridge (drops the caches if the key changes). */
export function resetFedlinkBridge(): FedlinkBridge {
  const r = saveFedlinkBridge(defaultFedlinkBridge());
  return r.ok ? r.bridge : defaultFedlinkBridge();
}

/** Load fediverse pictures without asking (default off: they load on tap). */
export const fedlinkMediaAuto = (): boolean => safeStorage.getItem(FEDLINK_MEDIA_KEY) === "1";
export function setFedlinkMediaAuto(on: boolean): void {
  if (on) safeStorage.setItem(FEDLINK_MEDIA_KEY, "1");
  else safeStorage.removeItem(FEDLINK_MEDIA_KEY);
}

/** The cache of one persona on one bridge (persona state, inbox version and entries, outbox versions): public data. */
export const fedlinkCacheKey = (persona: string, bridgeKey: string): string => `${FEDLINK_PREFIX}${persona}_${bridgeKey}`;

/** A fedlink cache key (not one of the two settings). With `persona`, only that persona's caches. */
export function isFedlinkCacheKey(k: string, persona?: string): boolean {
  if (!k.startsWith(FEDLINK_PREFIX) || k === FEDLINK_BRIDGE_KEY || k === FEDLINK_MEDIA_KEY) return false;
  return persona === undefined || k.startsWith(`${FEDLINK_PREFIX}${persona}_`);
}

/** Remove the fedlink caches (all, or one persona's: sign-out). The settings stay. Returns how many were removed. */
export function dropFedlinkCache(persona?: string): number {
  const keys = safeStorage.keys().filter((k) => isFedlinkCacheKey(k, persona));
  for (const k of keys) safeStorage.removeItem(k);
  return keys.length;
}
