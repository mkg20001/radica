// Settings of a testnet build (TASK-093): the local mock Viso's contract key and the test PoH issuers, put in by Vite's
// `define` only when the testnet runner builds (scripts/testnet-define.mjs). A normal build, and `node --test` (where the
// define does not exist), get `null`: nothing here changes how a published Radica behaves.

export interface TestnetConfig {
  marker: "radica-testnet-build";
  /** the mock Viso's web contract key on the testnet node */
  visoKey: string;
  /** extra trusted PoH issuers (same shape as viso.ts `PohIssuer`) */
  pohIssuers: { keyId: string; provider: string; tier: string; epoch: string; spkiDerHex: string }[];
  /** the local fedlink bridge (TASK-098), only when the runner started one: `host[:port]` and its base58 key */
  fedlink?: { domain: string; bridgeKey: string };
}

declare const __RADICA_TESTNET__: TestnetConfig | null;

export const TESTNET: TestnetConfig | null = typeof __RADICA_TESTNET__ === "object" ? __RADICA_TESTNET__ : null;

/** A testnet instance name (desktop `RADICA_TESTNET_INSTANCE`, `target.rs` `is_instance_name`): 1 to 8 of a-z, 0-9. */
export function validTestnetInstance(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9]{1,8}$/.test(value) ? value : null;
}

/** Which app this is on a shared testnet node (the desktop's `__radicaNative.testnetInstance`, "b" for the second app),
 *  or null. Always null outside a testnet build, whatever the page sees, so a normal build keeps the one identity
 *  delegate it always had (delegate.ts `identityParams`). */
export function testnetInstance(): string | null {
  if (!TESTNET) return null;
  const native = (globalThis as { __radicaNative?: { testnetInstance?: unknown } }).__radicaNative;
  return validTestnetInstance(native?.testnetInstance);
}
