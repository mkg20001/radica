// Probe: A writes to B, B has never written to A, then A calls B. Does B ring?
//   npm run app:testnet-headless -- --fresh --b --no-fedlink --script ui/testnet/e2e/call-first-contact.mjs
import { callAtoB, log, openDm, sendDm, signInViaMock, signedInName, until } from "./lib.mjs";

export default async (h) => {
  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 60_000);
  await signInViaMock(h, "A", "Alice (testnet)");
  await signInViaMock(h, "B", "Bob (testnet)");
  log(`A = ${await signedInName(h, "A")}, B = ${await signedInName(h, "B")}`);
  await openDm(h, "A", "Bob (testnet)");
  await new Promise((r) => setTimeout(r, 5000)); // B's keys reach A (two-users.mjs)
  await sendDm(h, "A", "hello Bob, Alice here");
  log("A wrote to B; B never wrote to A");
  await callAtoB(h);
};
