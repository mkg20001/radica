// TASK-093 test-8/test-9: two apps on one testnet node. A signs in as Alice, B (instance b, its own delegate instance) as
// Bob through the Mock Viso; a direct message goes A→B (the first one at least 5 s after B's sign-in, and it must be
// readable on B) and B→A, each must show live in the running app; then B is closed and the testnet node must keep
// running for A (the harness's teardown then stops A and the node). The libp2p call is its own script, call.mjs
// (TASK-097 core-4), so a call failure is never mistaken for a DM failure.
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/two-users.mjs            (add --fresh for a new testnet)
import fs from "node:fs";
import path from "node:path";
import { ensureDm, log, openDm, sendDm, signInViaMock, signedInName, sleep, until, waitForDm } from "./lib.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
};

/** `text` must show in `w`'s running session without reopening anything (live), then read as itself in the open
 *  conversation: no "[Encrypted message - unable to decrypt]". */
async function liveDm(h, w, peer, text) {
  const t0 = Date.now();
  const how = await waitForDm(h, w, peer, text);
  if (how !== "live") throw new Error(`${w}: "${text}" did not arrive live (only ${how})`);
  log(`${w} got "${text}" live in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await ensureDm(h, w, peer);
  const p = await h.page(w);
  await until(`${w}: "${text}" readable in the conversation`, () => p.eval(`document.getElementById("rm-composer-input")?.offsetParent && document.body.innerText.includes(${JSON.stringify(text)})`), 20_000);
  if (await p.eval(`document.body.innerText.includes("[Encrypted message")`)) throw new Error(`${w}: the conversation shows "[Encrypted message…" next to "${text}"`);
}

export default async (h) => {
  const wins = await h.windows();
  if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);
  log(`windows: A "${wins.A.title}" at ${wins.A.x},${wins.A.y}; B "${wins.B.title}" at ${wins.B.x},${wins.B.y}`);

  // B must get past "Connecting to Node…" (TASK-093 core-13: delegate requests with the instance params)
  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 60_000);

  await signInViaMock(h, "A", "Alice (testnet)");
  await signInViaMock(h, "B", "Bob (testnet)");
  const bSignedInAt = Date.now();
  const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
  if (a !== "Alice (testnet)" || b !== "Bob (testnet)") throw new Error(`signed in as A=${a}, B=${b}`);
  log(`A = ${a}, B = ${b}`);
  await h.screenshot("screen", "both-signed-in");

  const stamp = new Date().toISOString().slice(11, 19);
  const toBob = `hello Bob from Alice ${stamp}`;
  const toAlice = `hi Alice from Bob ${stamp}`;
  await openDm(h, "A", "Bob (testnet)");
  // the first DM after B's new-device sign-in: sealed to the keys A has by then (B's profile and device key must have
  // reached A live, "Reality check: live DMs" cause 3), so wait until B's sign-in is at least 5 s old
  const settle = 5000 - (Date.now() - bSignedInAt);
  if (settle > 0) await sleep(settle);
  await sendDm(h, "A", toBob);
  log(`A→B first DM sent ${((Date.now() - bSignedInAt) / 1000).toFixed(1)} s after B's sign-in`);
  await liveDm(h, "B", "Alice (testnet)", toBob);
  await h.screenshot("B", "b-got-message");
  await ensureDm(h, "B", "Alice (testnet)");
  await sendDm(h, "B", toAlice);
  await liveDm(h, "A", "Bob (testnet)", toAlice);
  await h.screenshot("A", "a-got-message");

  // a delegate refusal in the node log means a request went out without its instance params (core-13)
  const logs = path.join(h.session.stateDir, "node", "logs");
  const refused = fs.existsSync(logs)
    ? fs.readdirSync(logs).flatMap((f) => fs.readFileSync(path.join(logs, f), "utf8").split("\n")).filter((l) => l.includes("Delegate request refused"))
    : [];
  if (refused.length) throw new Error(`node log: ${refused.length}× "Delegate request refused", e.g. ${refused[0]}`);
  log(`node log: no "Delegate request refused"`);

  // close B: its runner ends only B's app, the node keeps serving A
  const B = h.session.instances.B;
  log(`closing B (app pid ${B.appPid})`);
  process.kill(B.appPid, "SIGTERM");
  await until("B's runner exits", () => !alive(B.runnerPid), 20_000);
  const nodePid = Number(fs.readFileSync(path.join(h.session.stateDir, "node.pid"), "utf8").trim());
  if (!alive(nodePid)) throw new Error(`the node (pid ${nodePid}) stopped with B`);
  const res = await fetch(h.urls.radica);
  if (res.status !== 200) throw new Error(`the node answers ${res.status} after B closed`);
  await sleep(2000);
  if ((await signedInName(h, "A")) !== "Alice (testnet)") throw new Error("A lost its session after B closed");
  log(`B closed; node pid ${nodePid} alive, Radica answers 200, A still Alice`);
  await h.screenshot("A", "a-after-b-closed");
};
