// The testnet build's settings (TASK-093), as the JSON text Vite's `define` puts in place of `__RADICA_TESTNET__`.
// Only the testnet runner sets RADICA_TESTNET_CONFIG (the path of `.testnet/build/config.json`); every other build gets
// "null", so the mock Viso's key, the test PoH issuer, the local fedlink bridge (TASK-105) and the marker string never
// enter a normal `ui/dist`.

export const TESTNET_MARKER = "radica-testnet-build";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,64}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;
const ISSUER_FIELDS = ["keyId", "provider", "tier", "epoch", "spkiDerHex"];
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** `host` or `host:port` of the local fedlink bridge (TASK-105): DNS labels or an IPv4 address, lower case. */
const FEDLINK_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::([1-9][0-9]{0,4}))?$/;

/** True when `s` is canonical base58 (Bitcoin alphabet) of exactly 32 bytes, as a fedlink bridge key. */
export function isBase58Key32(s) {
  if (typeof s !== "string" || !s || s.length > 44) return false;
  let n = 0n;
  for (const ch of s) {
    const d = B58.indexOf(ch);
    if (d < 0) return false;
    n = n * 58n + BigInt(d);
  }
  let len = 0;
  for (let m = n; m > 0n; m >>= 8n) len++;
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  return zeros + len === 32;
}

/** Check a parsed testnet config; returns the canonical object (only the known fields) or throws. */
export function validateTestnetConfig(c) {
  const bad = (why) => {
    throw new Error(`RADICA_TESTNET_CONFIG: ${why}`);
  };
  if (!c || typeof c !== "object" || Array.isArray(c)) bad("not a JSON object");
  if (c.marker !== TESTNET_MARKER) bad(`marker must be "${TESTNET_MARKER}"`);
  if (typeof c.visoKey !== "string" || !BASE58.test(c.visoKey)) bad("visoKey must be a base58 contract key");
  if (!Array.isArray(c.pohIssuers)) bad("pohIssuers must be an array");
  const pohIssuers = c.pohIssuers.map((i, n) => {
    if (!i || typeof i !== "object") bad(`pohIssuers[${n}] is not an object`);
    for (const f of ISSUER_FIELDS) if (typeof i[f] !== "string" || !i[f].trim()) bad(`pohIssuers[${n}].${f} must be a non-empty string`);
    if (!HEX.test(i.spkiDerHex)) bad(`pohIssuers[${n}].spkiDerHex must be lowercase hex`);
    return Object.fromEntries(ISSUER_FIELDS.map((f) => [f, i[f]]));
  });
  const out = { marker: c.marker, visoKey: c.visoKey, pohIssuers };
  // the local fedlink bridge (TASK-105): optional, only when the runner started one
  if (c.fedlink != null) {
    const f = c.fedlink;
    if (typeof f !== "object" || Array.isArray(f)) bad("fedlink must be an object");
    const m = typeof f.domain === "string" ? FEDLINK_DOMAIN.exec(f.domain) : null;
    if (!m || f.domain.split(":")[0].length > 253 || (m[1] && Number(m[1]) > 65535)) bad("fedlink.domain must be host or host:port (lower case)");
    if (!isBase58Key32(f.bridgeKey)) bad("fedlink.bridgeKey must be base58 of 32 bytes");
    out.fedlink = { domain: f.domain, bridgeKey: f.bridgeKey };
  }
  return out;
}

/** `define` value for `__RADICA_TESTNET__`: "null" without RADICA_TESTNET_CONFIG, else the validated config as JSON. */
export function testnetDefine(env, readFile) {
  const file = env.RADICA_TESTNET_CONFIG;
  if (!file) return "null";
  let parsed;
  try {
    parsed = JSON.parse(String(readFile(file, "utf8")));
  } catch (e) {
    throw new Error(`RADICA_TESTNET_CONFIG: cannot read ${file}: ${e instanceof Error ? e.message : e}`);
  }
  return JSON.stringify(validateTestnetConfig(parsed));
}
