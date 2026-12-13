// TASK-097 core-4 (the call step of TASK-093 test-9, now on its own so a call failure is never mistaken for a DM
// failure): two apps on one testnet node, A signed in as Alice, B as Bob; A calls B over libp2p with the built-in
// rtc-node: B rings, Accept connects both, A hangs up. The harness gives the apps ALSA's null device and WebKit's mock
// camera and microphone, never your real ones; rtc-node is downloaded once into .testnet-harness/xdg-data.
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/call.mjs            (add --fresh for a new testnet)
// rtc-node not running in time (download refused, e.g. GitHub's 403, or no network) → `skip`: `ci:e2e`'s best-effort
// `e2e-call` step reads "skipped: <reason>". Once rtc-node runs on both, no ring or no connection is a failure.
//   RADICA_E2E_RTC_WAIT_MS=1000 …   forces the skip path (rtc-node wait per app, default 240 s).
import { callAtoB, log, signInViaMock, signedInName, until } from "./lib.mjs";

export default async (h) => {
  const wins = await h.windows();
  if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);
  log(`windows: A "${wins.A.title}", B "${wins.B.title}"`);

  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 60_000);

  await signInViaMock(h, "A", "Alice (testnet)");
  await signInViaMock(h, "B", "Bob (testnet)");
  const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
  if (a !== "Alice (testnet)" || b !== "Bob (testnet)") throw new Error(`signed in as A=${a}, B=${b}`);
  log(`A = ${a}, B = ${b}`);

  await callAtoB(h);
};
