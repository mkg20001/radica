// The testnet build's settings (TASK-093), as the JSON text Vite's `define` puts in place of `__RADICA_TESTNET__`.
// Only the testnet runner sets RADICA_TESTNET_CONFIG (the path of `.testnet/build/config.json`); every other build gets
// "null", so the mock Viso's key, the test PoH issuer and the marker string never enter a normal `ui/dist`.

export const TESTNET_MARKER = "radica-testnet-build";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,64}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;
const ISSUER_FIELDS = ["keyId", "provider", "tier", "epoch", "spkiDerHex"];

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
  return { marker: c.marker, visoKey: c.visoKey, pohIssuers };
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
