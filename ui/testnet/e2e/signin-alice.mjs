// TASK-094 test-2: app A signs in through the Mock Viso as Alice, checked through page state, screenshot saved.
//   npm run app:testnet-headless -- --fresh --script ui/testnet/e2e/signin-alice.mjs
// (or: nix run .#desktop-testnet-headless -- --fresh --script ui/testnet/e2e/signin-alice.mjs)
import { log, signInViaMock, signedInName, until } from "./lib.mjs";

export default async (h) => {
  log(`Radica ${h.urls.radica}, Mock Viso ${h.urls.mock}`);
  await signInViaMock(h, "A", "Alice (testnet)");
  const name = await signedInName(h, "A");
  if (name !== "Alice (testnet)") throw new Error(`A is signed in as ${name}`);
  // TASK-108: the seed claims @alice; the sidebar shows it once the handles log is in
  const p = await h.page("A");
  const handle = () => p.eval(`document.querySelector("#sidebar-handle")?.textContent?.trim() ?? null`);
  await until("sidebar shows @alice", async () => (await handle()) === "@alice", 90_000);
  log("sidebar handle: @alice");
  log(`screenshot: ${await h.screenshot("A", "signed-in-alice")}`);
  const ext = h.externalUrls();
  if (ext.length) log(`links the app tried to open (logged, not opened): ${ext.join(" | ")}`);
};
