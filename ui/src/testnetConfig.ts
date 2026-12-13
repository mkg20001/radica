// Settings of a testnet build (TASK-093): the local mock Viso's contract key and the test PoH issuers, put in by Vite's
// `define` only when the testnet runner builds (scripts/testnet-define.mjs). A normal build, and `node --test` (where the
// define does not exist), get `null`: nothing here changes how a published Radica behaves.

export interface TestnetConfig {
  marker: "radica-testnet-build";
  /** the mock Viso's web contract key on the testnet node */
  visoKey: string;
  /** extra trusted PoH issuers (same shape as viso.ts `PohIssuer`) */
  pohIssuers: { keyId: string; provider: string; tier: string; epoch: string; spkiDerHex: string }[];
}

declare const __RADICA_TESTNET__: TestnetConfig | null;

export const TESTNET: TestnetConfig | null = typeof __RADICA_TESTNET__ === "object" ? __RADICA_TESTNET__ : null;
