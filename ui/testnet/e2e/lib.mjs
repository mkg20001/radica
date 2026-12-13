// Shared steps of the headless-harness e2e scripts (TASK-094 / TASK-093). Used by `--script` runs:
//   npm run app:testnet-headless -- --fresh --script ui/testnet/e2e/signin-alice.mjs
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/two-users.mjs
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/call.mjs
// Each step reads the page through the harness's page client (`h.page`) and acts with real pointer/keyboard input
// (`clickElement`, `h.type`, `h.key`). Not part of `npm test`: they need Linux, Xvfb and a testnet (the harness starts
// both). See README "Local testnet (developers)".
// `ci:e2e` (TASK-097) runs them as steps; a script that cannot run its check for a reason outside the app (e.g. a
// download refused) calls `skip(h, reason)`: the step then reads "skipped: <reason>" instead of failing.

import fs from "node:fs";
import path from "node:path";
import { listTargets } from "../../scripts/inspector.mjs";
import { SKIP_FILE } from "../../scripts/ci-e2e-lib.mjs";

export { SKIP_FILE };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (m) => console.log(`[e2e] ${m}`);

/** Poll `fn` until it returns something truthy; throws with the last value or error after `ms`. */
export async function until(what, fn, ms = 60_000, every = 500) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    await sleep(every);
  }
  throw new Error(`${what}: timed out after ${Math.round(ms / 1000)} s (last: ${JSON.stringify(last)})`);
}

export const keyOf = (url) => /\/v1\/contract\/web\/([^/]+)\//.exec(url)[1];
const js = (v) => JSON.stringify(v);

/** The signed-in name of window `w` (`#sidebar-name`), or null when signed out ("Guest" / "Anonymous Persona"). */
export async function signedInName(h, w) {
  const p = await h.page(w);
  const name = await p.eval(`document.querySelector("#sidebar-name")?.textContent?.trim() ?? null`);
  return name && !/^(Guest|Anonymous Persona)$/.test(name) ? name : null;
}

/** Click an element found by `pick` (a JS expression returning an element, evaluated in Radica's frame). */
export async function clickWhere(h, w, pick) {
  const p = await h.page(w);
  const ok = await p.eval(`(() => { const e = ${pick}; if (!e) return false; e.setAttribute("data-e2e-target", ""); return true; })()`);
  if (!ok) throw new Error(`${w}: nothing to click for ${pick}`);
  try {
    await p.clickElement("[data-e2e-target]");
  } finally {
    await p.eval(`document.querySelectorAll("[data-e2e-target]").forEach((e) => e.removeAttribute("data-e2e-target"))`).catch(() => {});
  }
}

/** Sign window `w` in through the Mock Viso as persona `persona` ("Alice (testnet)", …), unless it already is. */
export async function signInViaMock(h, w, persona) {
  const p = await h.page(w);
  const { radica, mock } = h.urls;
  if ((await signedInName(h, w).catch(() => null)) === persona) {
    log(`${w} is already signed in as ${persona}`);
    return;
  }
  // the guest banner shows once the first feed is drawn; click it (again) until the identity panel is open
  await until(`${w}: guest banner`, () => p.eval(`!!document.getElementById("guest-signin-btn")?.offsetParent`), 90_000);
  const visoUrl = await until(`${w}: identity panel`, async () => {
    const v = await p.eval(`!!document.getElementById("viso-signin-btn")?.offsetParent && document.getElementById("viso-url-input").value`);
    if (!v) {
      await p.clickElement("#guest-signin-btn").catch(() => {});
      await sleep(1500);
    }
    return v;
  }, 30_000);
  if (!visoUrl.includes(keyOf(mock))) throw new Error(`${w}: the Viso address is not the Mock Viso (${visoUrl})`);
  await p.clickElement("#viso-signin-btn");
  // a non-empty list: an empty array is truthy, and the Mock Viso URL loads before its main.js fills #personas
  const t0 = Date.now();
  const names = await until(`${w}: Mock Viso personas`, async () => {
    const n = await p.eval(`location.href.includes(${js(keyOf(mock))}) ? [...document.querySelectorAll("#personas .persona-name")].map((e) => e.textContent.trim()).filter(Boolean) : null`);
    return n?.length ? n : null;
  }).catch(async (e) => {
    const seen = await p
      .eval(`JSON.stringify({ url: location.href, readyState: document.readyState, personas: (document.getElementById("personas")?.innerText ?? "(no #personas)").replace(/\\s+/g, " ").trim().slice(0, 200), body: (document.body?.innerText ?? "(no body)").replace(/\\s+/g, " ").trim().slice(0, 200) })`)
      .catch((err) => `(page not readable: ${err.message})`);
    throw new Error(`${e.message}; page: ${seen}`);
  });
  log(`${w}: Mock Viso personas after ${Date.now() - t0} ms (${names.join(", ")})`);
  const i = names.indexOf(persona);
  if (i < 0) throw new Error(`${w}: no persona ${persona} in the Mock Viso (${names.join(", ")})`);
  await h.screenshot(w, `${w}-mock-viso`);
  await p.clickElement(`#personas li:nth-child(${i + 1}) button`);
  await until(`${w}: signed in as ${persona}`, () =>
    p.eval(`location.href.includes(${js(keyOf(radica))}) && document.querySelector("#sidebar-name")?.textContent?.trim() === ${js(persona)}`), 90_000);
  log(`${w} signed in as ${persona} (page state #sidebar-name)`);
}

/** Show the chat page of window `w` (the conversation list), opening it from the rail when it is not shown. */
export async function showChats(h, w) {
  const p = await h.page(w);
  const shown = () => p.eval(`!!document.getElementById("rm-inbox-search")?.offsetParent`);
  if (await shown()) return;
  await until(`${w}: chat page`, async () => {
    if (await shown()) return true;
    await p.clickElement("#open-chat-btn").catch(() => {});
    await sleep(1500);
    return shown();
  }, 30_000, 100);
}

/** Open the conversation with `peer` from the chat list of `w`; false when it is not listed. */
export async function openConversation(h, w, peer) {
  const p = await h.page(w);
  await showChats(h, w);
  const pick = `[...document.querySelectorAll(".rm-conv-item")].find((e) => e.innerText.includes(${js(peer)}))`;
  if (!(await p.eval(`!!${pick}`))) return false;
  await clickWhere(h, w, pick);
  await until(`${w}: composer`, () => p.eval(`!!document.getElementById("rm-composer-input")?.offsetParent`), 20_000);
  return true;
}

/** Open the direct chat of window `w` with `peer` (display name): from the chat list, else from the peer's profile
 *  ("Send Message", the profile opened from one of the peer's posts in the feed). */
export async function openDm(h, w, peer) {
  if (await openConversation(h, w, peer)) return;
  const p = await h.page(w);
  await p.clickElement("#rail-home-btn").catch(() => {}); // back to the feed
  const post = `[...document.querySelectorAll(".author-clickable")].find((e) => e.textContent.trim() === ${js(peer)} && e.offsetParent)`;
  await until(`${w}: ${peer} in the feed`, () => p.eval(`!!${post}`), 60_000);
  await clickWhere(h, w, post);
  await until(`${w}: Send Message`, async () => {
    if (await p.eval(`!!document.getElementById("uview-talk-btn")?.offsetParent`)) return true;
    await clickWhere(h, w, post).catch(() => {});
    await sleep(1500);
    return false;
  }, 30_000);
  await p.clickElement("#uview-talk-btn");
  await until(`${w}: composer`, () => p.eval(`!!document.getElementById("rm-composer-input")?.offsetParent`), 20_000);
}

/** Type `text` into the open chat of `w` (real key events) and send it with Return. */
export async function sendDm(h, w, text) {
  const p = await h.page(w);
  await p.clickElement("#rm-composer-input");
  await h.type(w, text);
  await h.key(w, "Return");
  await until(`${w}: own message shown`, () => p.eval(`document.body.innerText.includes(${js(text)})`), 15_000);
}

/** Wait until window `w` shows `text` (a running session, no restart): `liveMs` with the chat list open, then
 *  `reopenMs` after reopening the conversation. Returns "live" or "after reopening the chat"; throws otherwise (a message
 *  that only appears after the app restarts is a failure: the person would not see it). */
export async function waitForDm(h, w, peer, text, { liveMs = 60_000, reopenMs = 30_000 } = {}) {
  const p = await h.page(w);
  const has = () => p.eval(`document.body.innerText.includes(${js(text)})`);
  await showChats(h, w);
  try {
    await until(`${w}: "${text}" live`, has, liveMs, 1000);
    return "live";
  } catch {}
  await openConversation(h, w, peer);
  await until(`${w}: "${text}" (not live within ${liveMs / 1000} s, nor after reopening the chat)`, has, reopenMs, 1000);
  return "after reopening the chat";
}

/** End the script as skipped: writes `reason` to `<run dir>/e2e-skip.txt` (`SKIP_FILE`, read by `ci:e2e`: a
 *  best-effort step becomes "skipped: <reason>", a required one fails) and throws, so the harness stops the run. Only
 *  for causes outside the app under test (a download refused, a tool missing); a wrong result is a failure. */
export function skip(h, reason) {
  const why = String(reason).replace(/\s+/g, " ").trim() || "no reason given";
  fs.mkdirSync(h.paths.run, { recursive: true });
  fs.writeFileSync(path.join(h.paths.run, SKIP_FILE), why + "\n");
  log(`skipped: ${why}`);
  throw new Error(`skipped: ${why}`);
}

/** Open `w`'s conversation with `peer` unless it is already the open one. (Clicking the same row again would put the
 *  pointer where it already is: the harness's `xdotool mousemove --sync` then waits out its 15 s timeout.) */
export async function ensureDm(h, w, peer) {
  const p = await h.page(w);
  const open = await p.eval(`!!document.getElementById("rm-composer-input")?.offsetParent && document.getElementById("rm-header-title")?.textContent?.trim() === ${JSON.stringify(peer)}`);
  if (!open) await openDm(h, w, peer);
}

// ---- the libp2p call (call.mjs; TASK-093 test-9's call step, TASK-097 core-4) ----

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

/** How long the rtc-node may stay in its error state before `callAtoB` gives up on it (a start that failed, e.g. the
 *  download refused, stays failed until the call settings change). */
export const RTC_ERROR_MS = 15_000;

/** Wait until `w`'s built-in rtc-node is "running" in the open Debug view (page client `p`); `skip` when it is not
 *  within `waitMs`, or stays in its error state for `RTC_ERROR_MS`, with the state and error the Debug view shows. */
async function waitRtcRunning(h, w, p, waitMs) {
  const t0 = Date.now();
  let last = null;
  let errorSince = null;
  let seen = { state: null, error: null };
  try {
    await until(`${w}: rtc-node running`, async () => {
      const state = await rtcRow(p, "State");
      if (state !== last) log(`${w} rtc-node: ${state ?? "(no status yet)"}`);
      last = state;
      seen = { state, error: state === "error" ? await rtcRow(p, "Error") : seen.error };
      if (state === "error") {
        errorSince ??= Date.now();
        if (Date.now() - errorSince >= RTC_ERROR_MS) return "error";
      } else errorSince = null;
      return state === "running";
    }, waitMs, 1000);
  } catch {}
  if (last === "running") return;
  const secs = Math.round((Date.now() - t0) / 1000);
  const shown = [seen.state && `state "${seen.state}"`, seen.error && `error "${seen.error}"`].filter(Boolean).join(", ") || "no status";
  await h.screenshot(w, `${w}-rtc-node-not-running`).catch(() => {});
  skip(h, `${w}: rtc-node not running after ${secs} s (built-in rtc-node download from the nightly release; Debug view: ${shown})`);
}

/** A calls B over libp2p (TASK-093 test-9's call step, moved here by TASK-097 core-4): both turn calls on with the
 *  libp2p backend and the built-in rtc-node; the rtc-node must run on both (read from the Debug view); then A's call
 *  window opens without a microphone error, B rings, Accept connects both (B's capture devices are WebKit's mock ones),
 *  A hangs up and both call windows end. rtc-node not running on a side within `rtcWaitMs` (or in its error state
 *  for `RTC_ERROR_MS`) → `skip` (it is downloaded from the rolling nightly release: network, GitHub rate limits);
 *  anything after both run (no B-call window, no ring, Accept not connecting) → a plain failure. */
export async function callAtoB(h, { rtcWaitMs = Number(process.env.RADICA_E2E_RTC_WAIT_MS) || 240_000 } = {}) {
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
    await waitRtcRunning(h, w, p, rtcWaitMs);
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
