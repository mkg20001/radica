// TASK-093 test-8: closing app B (attached) leaves the testnet node running for A; the harness's teardown then stops A
// and the node (check afterwards: port free, node.pid gone).
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/close-b.mjs
import fs from "node:fs";
import path from "node:path";
import { log, signedInName, sleep, until } from "./lib.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
};

export default async (h) => {
  const wins = await h.windows();
  if (wins.B?.title !== "Radica (testnet B)") throw new Error(`no B window: ${JSON.stringify(wins)}`);
  const before = await signedInName(h, "A");
  const B = h.session.instances.B;
  log(`closing B (app pid ${B.appPid}, runner pid ${B.runnerPid})`);
  process.kill(B.appPid, "SIGTERM");
  await until("B's runner exits", () => !alive(B.runnerPid), 20_000);
  await until("B's window gone", async () => !(await h.windows()).B, 10_000);
  const nodePidFile = path.join(h.session.stateDir, "node.pid");
  const nodePid = Number(fs.readFileSync(nodePidFile, "utf8").trim());
  if (!alive(nodePid)) throw new Error(`the node (pid ${nodePid}) stopped with B`);
  const res = await fetch(h.urls.radica);
  if (res.status !== 200) throw new Error(`the node answers ${res.status} after B closed`);
  await sleep(2000);
  const after = await signedInName(h, "A");
  if (after !== before) throw new Error(`A was ${before}, now ${after}`);
  log(`B closed; node pid ${nodePid} alive, Radica answers 200, A unchanged (${after ?? "signed out"})`);
  log(`screenshot: ${await h.screenshot("screen", "after-b-closed")}`);
};
