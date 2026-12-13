// TASK-093 test-8/test-9: two apps on one testnet node. A signs in as Alice, B (instance b, its own delegate instance) as
// Bob through the Mock Viso; a direct message goes A→B (the first one at least 5 s after B's sign-in, and it must be
// readable on B) and B→A, each must show live in the running app; optionally a libp2p call A→B; then B is closed and
// the testnet node must keep running for A (the harness's teardown then stops A and the node).
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/two-users.mjs            (add --fresh for a new testnet)
//   RADICA_E2E_CALL=1 …  also the call (built-in rtc-node, downloaded once into .testnet-harness/xdg-data; the
//   harness gives the apps ALSA's null device and WebKit's mock camera and microphone, never your real ones).
import fs from "node:fs";
import path from "node:path";
import { log, openDm, sendDm, signInViaMock, signedInName, sleep, until, waitForDm, clickWhere } from "./lib.mjs";
import { listTargets } from "../../scripts/inspector.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
};

/** Open `w`'s conversation with `peer` unless it is already the open one. (Clicking the same row again would put the
 *  pointer where it already is: the harness's `xdotool mousemove --sync` then waits out its 15 s timeout.) */
async function ensureDm(h, w, peer) {
  const p = await h.page(w);
  const open = await p.eval(`!!document.getElementById("rm-composer-input")?.offsetParent && document.getElementById("rm-header-title")?.textContent?.trim() === ${JSON.stringify(peer)}`);
  if (!open) await openDm(h, w, peer);
}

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

// ---- the call (RADICA_E2E_CALL=1). Self-contained on purpose: TASK-097 core-4 moves it to its own call.mjs. ----

/** Evaluate `js` (an expression, JSON result) in window `w`'s call window (`call.html`, not Radica's page client). */
async function callEval(h, w, js) {
  const port = h.session.instances[w].inspectorPort;
  const target = (await listTargets(port)).find((t) => /\/call\.html(?:[?#]|$)/.test(t.url));
  if (!target) throw new Error(`${w}: no call window target`);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${target.socket}`);
  try {
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error(`${w}: call window inspector did not open`)), { once: true });
    });
    let targetId = null;
    const answers = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method === "Target.targetCreated") targetId = m.params.targetInfo.targetId;
      if (m.method === "Target.dispatchMessageFromTarget") {
        const inner = JSON.parse(m.params.message);
        answers.get(inner.id)?.(inner);
      }
    });
    await until(`${w}: call window page target`, () => targetId, 5000, 50);
    const id = 1;
    const reply = new Promise((resolve) => answers.set(id, resolve));
    ws.send(JSON.stringify({ id, method: "Target.sendMessageToTarget", params: { targetId, message: JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: js, returnByValue: true } }) } }));
    const inner = await Promise.race([reply, sleep(10_000).then(() => ({ error: "timeout" }))]);
    if (inner.error || inner.result?.wasThrown) throw new Error(`${w}: call window eval failed: ${JSON.stringify(inner.error ?? inner.result)}`);
    return inner.result?.result?.value;
  } finally {
    ws.close();
  }
}
const callStatus = (h, w) => callEval(h, w, `document.getElementById("call-status")?.textContent?.trim() ?? null`);
/** Click a call window button with the real pointer (its rect from the page: call.html has no frames). */
async function callClick(h, w, id) {
  const r = await callEval(h, w, `(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e || e.hidden) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  if (!r) throw new Error(`${w}-call: no visible #${id}`);
  await h.click(`${w}-call`, r.x, r.y);
}

/** Press call window button `id` with real input: a pointer click, else (it does not always reach the button on Xvfb
 *  without a window manager) focus it and press Return. `took()` says whether it worked. */
async function callPress(h, w, id, took) {
  const check = () => until(`${w}-call: #${id} took`, took, 3000, 300).then(() => true, () => false);
  await callClick(h, w, id);
  if (await check()) return log(`${w}-call: #${id} pressed (pointer)`);
  await callEval(h, w, `document.getElementById(${JSON.stringify(id)})?.focus()`);
  await h.key(`${w}-call`, "Return");
  if (!(await check())) throw new Error(`${w}-call: neither a click nor Return on #${id} took (status "${await callStatus(h, w).catch(() => "?")}")`);
  log(`${w}-call: #${id} pressed (Return; the pointer click did not reach it)`);
}

/** A row of the Debug view's rtc-node list (`#debug-rtc-dl`: "State", "URL", …), or null. */
const rtcRow = (p, label) =>
  p.eval(`(() => { const dt = [...document.querySelectorAll("#debug-rtc-dl dt")].find((d) => d.textContent.trim() === ${JSON.stringify(label)}); return dt?.nextElementSibling?.textContent?.trim() ?? null; })()`);

export async function call(h) {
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
  // the built-in rtc-node (downloaded on first use) must run on both: read its state from the Debug view's list. The
  // Debug rail button may sit behind "More", so it is clicked through the DOM, not the pointer.
  const nodes = {};
  for (const w of ["A", "B"]) {
    const p = await h.page(w);
    await p.eval(`(() => { const t = document.getElementById("debug-mode-toggle"); if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change")); } })()`);
    await until(`${w}: Debug view`, async () => {
      await p.eval(`document.getElementById("open-debug-btn").click()`);
      return p.eval(`getComputedStyle(document.getElementById("debug-modal")).display !== "none" && !!document.getElementById("debug-rtc-dl")`);
    }, 20_000, 1000);
    let last = null;
    await until(`${w}: rtc-node running`, async () => {
      const state = await rtcRow(p, "State");
      if (state !== last) log(`${w} rtc-node: ${state ?? "(no status yet)"}`);
      last = state;
      if (state === "error") throw new Error(`${w}: rtc-node error: ${await rtcRow(p, "Error")}`);
      return state === "running";
    }, 240_000, 1000).catch((e) => {
      if (/rtc-node error/.test(e.message)) throw e;
      throw new Error(`${w}: rtc-node not running in the Debug view (${e.message})`);
    });
    nodes[w] = { url: await rtcRow(p, "URL"), peer: await rtcRow(p, "Peer id") };
    log(`${w} rtc-node running, ${nodes[w].url}, peer ${String(nodes[w].peer).slice(0, 16)}…`);
    await p.eval(`document.getElementById("debug-close-btn").click()`);
  }

  // A calls B: A's call window opens (no microphone error), B rings, Accept connects both, A hangs up
  const p = await h.page("A");
  await ensureDm(h, "A", "Bob (testnet)");
  await p.clickElement("#rm-btn-call-audio");
  await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000);
  if (/microphone|camera|failed|error/i.test(aStatus)) throw new Error(`A-call: ${aStatus}`);
  log(`A-call open: "${aStatus}"`);
  const rang = Date.now();
  await h.waitForWindow("B-call", { timeoutMs: 90_000 });
  const bStatus = await until("B-call: incoming", async () => {
    const s = await callStatus(h, "B");
    return /^Incoming/.test(s ?? "") && s;
  }, 20_000);
  log(`B rings after ${((Date.now() - rang) / 1000).toFixed(1)} s: "${bStatus}"`);
  await h.screenshot("screen", "call-ringing");
  await callPress(h, "B", "call-accept", async () => !/^Incoming/.test((await callStatus(h, "B")) ?? ""));
  const connected = await until("both call windows Connected", async () => {
    const [a, b] = [await callStatus(h, "A"), await callStatus(h, "B")];
    if (/failed|ended|declined|microphone/i.test(`${a} ${b}`)) throw new Error(`call: A "${a}", B "${b}"`);
    return a === "Connected" && b === "Connected" && { a, b };
  }, 60_000, 1000);
  log(`Accept → A "${connected.a}", B "${connected.b}"`);
  // the harness's WebKit capture devices are the mock ones (RADICA_HARNESS=1), never a real camera or microphone
  await callEval(h, "B", `(window.__e2eDevs = null, navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then((s) => { window.__e2eDevs = s.getTracks().map((t) => t.kind + ":" + t.label); s.getTracks().forEach((t) => t.stop()); }, (e) => { window.__e2eDevs = ["error " + e.name]; }), 0)`);
  const devs = await until("B-call: capture devices", () => callEval(h, "B", `window.__e2eDevs`), 10_000, 300);
  if (!devs.length || !devs.every((d) => /^(audio|video):Mock /.test(d))) throw new Error(`B-call capture devices: ${JSON.stringify(devs)}`);
  log(`B-call capture devices: ${devs.join(", ")}`);
  await sleep(3000);
  await h.screenshot("screen", "call-connected");
  await callPress(h, "A", "call-hangup", async () => !(await h.windows())["A-call"] || /ended/i.test((await callStatus(h, "A").catch(() => "ended")) ?? "ended"));
  await until("the call ends on both sides", async () => {
    const wins = await h.windows();
    const gone = async (w) => !wins[`${w}-call`] || /ended|declined/i.test((await callStatus(h, w).catch(() => "ended")) ?? "ended");
    return (await gone("A")) && (await gone("B"));
  }, 30_000, 1000);
  log(`hung up: both call windows ended or closed`);
  await h.screenshot("screen", "call-ended");
}
