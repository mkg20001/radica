// TASK-093 test-8: two apps on one testnet node. A signs in as Alice, B (instance b, its own delegate instance) as Bob
// through the Mock Viso; a direct message goes A→B and B→A; optionally a libp2p call A→B; then B is closed and the
// testnet node must keep running for A (the harness's teardown then stops A and the node).
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/two-users.mjs            (add --fresh for a new testnet)
//   RADICA_E2E_CALL=1 …  also tries the call (built-in rtc-node, downloaded once into $XDG_DATA_HOME/radica/rtc-node;
//   point XDG_DATA_HOME at a scratch dir to keep it out of your profile, and give the apps an audio device, e.g.
//   ALSA_CONFIG_PATH=<file with `pcm.!default { type null }`>: the harness cuts the apps off from your PipeWire).
import fs from "node:fs";
import path from "node:path";
import { log, openDm, sendDm, signInViaMock, signedInName, sleep, until, waitForDm, clickWhere } from "./lib.mjs";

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
  if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);
  log(`windows: A "${wins.A.title}" at ${wins.A.x},${wins.A.y}; B "${wins.B.title}" at ${wins.B.x},${wins.B.y}`);

  // B must get past "Connecting to Node…" (TASK-093 core-13: delegate requests with the instance params)
  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 60_000);

  await signInViaMock(h, "A", "Alice (testnet)");
  await signInViaMock(h, "B", "Bob (testnet)");
  const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
  if (a !== "Alice (testnet)" || b !== "Bob (testnet)") throw new Error(`signed in as A=${a}, B=${b}`);
  log(`A = ${a}, B = ${b}`);
  await h.screenshot("screen", "both-signed-in");

  const stamp = new Date().toISOString().slice(11, 19);
  const toBob = `hello Bob from Alice ${stamp}`;
  const toAlice = `hi Alice from Bob ${stamp}`;
  await openDm(h, "A", "Bob (testnet)");
  await sendDm(h, "A", toBob);
  log(`A→B arrived ${await waitForDm(h, "B", "Alice (testnet)", toBob)}`);
  await h.screenshot("B", "b-got-message");
  await openDm(h, "B", "Alice (testnet)");
  await sendDm(h, "B", toAlice);
  log(`B→A arrived ${await waitForDm(h, "A", "Bob (testnet)", toAlice)}`);
  await h.screenshot("A", "a-got-message");

  // a delegate refusal in the node log means a request went out without its instance params (core-13)
  const logs = path.join(h.session.stateDir, "node", "logs");
  const refused = fs.existsSync(logs)
    ? fs.readdirSync(logs).flatMap((f) => fs.readFileSync(path.join(logs, f), "utf8").split("\n")).filter((l) => l.includes("Delegate request refused"))
    : [];
  if (refused.length) throw new Error(`node log: ${refused.length}× "Delegate request refused", e.g. ${refused[0]}`);
  log(`node log: no "Delegate request refused"`);

  if (process.env.RADICA_E2E_CALL === "1") await call(h);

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

async function call(h) {
  for (const w of ["A", "B"]) {
    const p = await h.page(w);
    await p.clickElement("#settings-open-btn");
    await until(`${w}: call settings`, () => p.eval(`!!document.getElementById("calls-toggle")?.offsetParent`), 20_000);
    if (!(await p.eval(`document.getElementById("calls-toggle").checked`))) {
      await p.clickElement("#calls-toggle");
      await until(`${w}: privacy confirm`, () => p.eval(`[...document.querySelectorAll("button")].some((b) => b.offsetParent && b.textContent.trim() === "Turn on calls")`), 10_000);
      await clickWhere(h, w, `[...document.querySelectorAll("button")].find((b) => b.offsetParent && b.textContent.trim() === "Turn on calls")`);
    }
    // a native <select> popup cannot be driven on Xvfb without a window manager: set the value as the page would
    await p.eval(`(() => { const s = document.getElementById("call-backend-select"); s.value = "libp2p"; s.dispatchEvent(new Event("change")); })()`);
    await p.eval(`(() => { const s = document.getElementById("rtc-node-mode-select"); if (s) { s.value = "builtin"; s.dispatchEvent(new Event("change")); } })()`);
  }
  // the built-in rtc-node is downloaded on first use: wait for it in the Debug view
  for (const w of ["A", "B"]) {
    const p = await h.page(w);
    await p.eval(`(() => { const t = document.getElementById("debug-mode-toggle"); if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change")); } })()`);
    await p.clickElement("#open-debug-btn");
    await until(`${w}: rtc-node running`, () => p.eval(`/State\\s*running/.test(document.body.innerText)`), 240_000, 2000);
  }
  const p = await h.page("A");
  await p.eval(`window.__e2eAdds = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) { const t = (n.textContent || "").trim(); if (t) window.__e2eAdds.push(t.slice(0, 200)); } }).observe(document.body, { childList: true, subtree: true })`);
  await openDm(h, "A", "Bob (testnet)");
  await p.clickElement("#rm-btn-call-audio");
  try {
    await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  } catch {
    const said = await p.eval(`window.__e2eAdds.filter((t) => /call|microphone|rtc|backend/i.test(t)).slice(-3)`);
    throw new Error(`no call window on A after "Voice call"${said.length ? `: ${said.join(" | ")}` : ""}`);
  }
  await h.waitForWindow("B-call", { timeoutMs: 90_000 });
  await h.screenshot("screen", "call-ringing");
  // ringing: Accept is the first focusable control of the call window
  await h.key("B-call", "Tab", "Return");
  await sleep(15_000);
  await h.screenshot("screen", "call-after-accept");
  for (const w of ["A", "B"]) {
    const q = await h.page(w);
    await q.clickElement("#open-debug-btn").catch(() => {});
    await sleep(5000);
    log(`${w} rtc-node: ${await q.eval(`(document.body.innerText.match(/rtc-node[\\s\\S]*?Channels\\s*\\d+/) || [""])[0].replace(/\\s+/g, " ").slice(0, 300)`)}`);
  }
}
