// Shared steps of the headless-harness e2e scripts (TASK-094 / TASK-093). Used by `--script` runs:
//   npm run app:testnet-headless -- --fresh --script ui/testnet/e2e/signin-alice.mjs
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/two-users.mjs
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/call.mjs
//   RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- --fresh --b --script ui/testnet/e2e/call-matrix.mjs
// Each step reads the page through the harness's page client (`h.page`) and acts with real pointer/keyboard input
// (`clickElement`, `h.type`, `h.key`). Not part of `npm test`: they need Linux, Xvfb and a testnet (the harness starts
// both). See README "Local testnet (developers)".
// `ci:e2e` (TASK-097) runs them as steps; a script that cannot run its check for a reason outside the app (e.g. a
// download refused) calls `skip(h, reason)`: the step then reads "skipped: <reason>" instead of failing.

import fs from "node:fs";
import path from "node:path";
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

/** Sign window `w` out like a person (TASK-113): Identity → "Access & backup" → Sign Out (`#id-viso-signout-btn` for a
 *  Viso persona, `#id-signout-btn` for a local key, whose "deletes this key" confirm is answered), then wait for the
 *  guest banner of the restarted page. Nothing to do when `w` is not signed in. */
export async function signOut(h, w) {
  const p = await h.page(w);
  const was = await signedInName(h, w).catch(() => null);
  if (!was) {
    log(`${w} is not signed in`);
    return;
  }
  await openIdentityTab(h, p, w, "access");
  const btn = await until(`${w}: Sign Out button`, () =>
    p.eval(`["id-viso-signout-btn", "id-signout-btn"].find((id) => !!document.getElementById(id)?.offsetParent) ?? null`), 20_000);
  await p.clickElement(`#${btn}`);
  if (btn === "id-signout-btn") {
    const ok = `[...document.querySelectorAll("[data-dialog-ok]")].find((b) => b.offsetParent)`;
    await until(`${w}: sign-out confirm`, () => p.eval(`!!${ok}`), 10_000);
    await clickWhere(h, w, ok);
  }
  await until(`${w}: guest banner after signing out ${was}`, async () =>
    !(await signedInName(h, w).catch(() => was)) && (await p.eval(`!!document.getElementById("guest-signin-btn")?.offsetParent`)), 90_000);
  log(`${w} signed out (was ${was})`);
}

/** Sign window `w` in through the Mock Viso as persona `persona` ("Alice (testnet)", …), unless it already is; signed
 *  in as another persona, it signs out first (`signOut`, TASK-113: a step that switches B to Carol, the next one back). */
export async function signInViaMock(h, w, persona) {
  const p = await h.page(w);
  const { radica, mock } = h.urls;
  const now = await signedInName(h, w).catch(() => null);
  if (now === persona) {
    log(`${w} is already signed in as ${persona}`);
    return;
  }
  if (now) {
    log(`${w} is signed in as ${now}: switching to ${persona}`);
    await signOut(h, w);
  }
  // the guest banner shows once the first feed is drawn; a profile signed in before restores its session only after the
  // first check above may have run (TASK-102 test-5: a step right after e2e-signin), so either one ends the wait
  const first = await until(`${w}: guest banner`, async () => {
    const name = await signedInName(h, w).catch(() => null);
    if (name === persona) return "signed-in";
    if (name) return `other:${name}`;
    return (await p.eval(`!!document.getElementById("guest-signin-btn")?.offsetParent`)) && "guest";
  }, 90_000);
  if (first === "signed-in") {
    log(`${w} is already signed in as ${persona} (session restored)`);
    return;
  }
  if (first.startsWith("other:")) {
    // a session restored after the first check, as another persona
    log(`${w} restored the session of ${first.slice(6)}: switching to ${persona}`);
    await signOut(h, w);
  }
  // click it (again) until the identity panel is open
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
  } catch {
    const diag = await p
      .eval(
        `JSON.stringify({ modal: document.getElementById("chat-modal")?.style.display ?? "", header: document.getElementById("rm-header-title")?.textContent?.trim() ?? "", convs: [...document.querySelectorAll(".rm-conv-item")].map((e) => e.textContent?.replace(/\\s+/g, " ").trim().slice(0, 80)) })`,
      )
      .catch((e) => `(diag failed: ${e?.message ?? e})`);
    log(`${w}: waitForDm live timeout (${liveMs / 1000} s) for ${peer}: ${diag}`);
  }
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

// ---- calls (call.mjs: TASK-093 test-9's call step, TASK-097 core-4; call-matrix.mjs: TASK-095 test-6) ----

/** The call window of `w` ("A" / "B"): the harness's page client on its `call.html` (TASK-095 core-10). */
export const callPage = (h, w) => h.page(`${w}-call`);
/** The call window's status line, or null when it has none (or is gone). */
export const callStatus = async (h, w) => (await callPage(h, w)).eval(`document.getElementById("call-status")?.textContent?.trim() ?? null`);
/** Whether element `id` of `w`'s call window is shown (present and not `hidden`). */
export const callShown = async (h, w, id) => (await callPage(h, w)).eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && !e.hidden; })()`);
/** Text of element `id` in `w`'s call window (trimmed), or null. */
export const callText = async (h, w, id) => (await callPage(h, w)).eval(`document.getElementById(${JSON.stringify(id)})?.textContent?.trim() ?? null`);

/** Press call window button `id` of `w` with a real pointer click (`clickElement`: the harness scales the element's CSS
 *  rect by the window's devicePixelRatio, TASK-095 core-10), then wait until `took()` says it worked. */
export async function callPress(h, w, id, took) {
  const p = await callPage(h, w);
  if (!(await callShown(h, w, id))) throw new Error(`${w}-call: no visible #${id} (status "${await callStatus(h, w).catch(() => "?")}")`);
  await p.clickElement(`#${id}`);
  await until(`${w}-call: #${id} took`, took, 5000, 200);
  log(`${w}-call: #${id} pressed`);
}

/** Open Settings in `w` (it stays open; `closeSettings` closes it). */
export async function openSettings(h, w) {
  const p = await h.page(w);
  if (!(await p.eval(`!!document.getElementById("calls-webrtc-toggle")?.offsetParent`))) await p.clickElement("#settings-open-btn");
  await until(`${w}: call settings`, () => p.eval(`!!document.getElementById("calls-webrtc-toggle")?.offsetParent`), 20_000);
  return p;
}
export async function closeSettings(h, w) {
  const p = await h.page(w);
  if (await p.eval(`!!document.getElementById("settings-close-btn")?.offsetParent`)) await p.clickElement("#settings-close-btn");
}

/** The two call switches of `w` as the page shows them (TASK-095: `#calls-webrtc-toggle`, `#calls-libp2p-toggle`). */
export const callSwitches = async (h, w) =>
  (await h.page(w)).eval(`({ webrtc: !!document.getElementById("calls-webrtc-toggle")?.checked, libp2p: !!document.getElementById("calls-libp2p-toggle")?.checked })`);

/** Set `w`'s call switches through Settings like a person: a click on each switch that must change; turning one on
 *  answers its privacy prompt ("Turn on WebRTC calls" / "Turn on libp2p calls"), turning it off asks nothing. libp2p uses
 *  the built-in rtc-node (`#rtc-node-mode-select`). Settings is closed again afterwards. */
export async function setCallSwitches(h, w, want) {
  const p = await openSettings(h, w);
  for (const t of ["webrtc", "libp2p"]) {
    if (want[t] === undefined) continue;
    const id = `calls-${t}-toggle`;
    if ((await p.eval(`document.getElementById(${js(id)}).checked`)) === want[t]) continue;
    await p.clickElement(`#${id}`);
    if (want[t]) {
      const label = t === "webrtc" ? "Turn on WebRTC calls" : "Turn on libp2p calls";
      const pick = `[...document.querySelectorAll("button")].find((b) => b.offsetParent && b.textContent.trim() === ${js(label)})`;
      await until(`${w}: "${label}" prompt`, () => p.eval(`!!${pick}`), 10_000);
      await clickWhere(h, w, pick);
    }
    await until(`${w}: ${t} calls ${want[t] ? "on" : "off"}`, () => p.eval(`document.getElementById(${js(id)}).checked === ${want[t]}`), 10_000);
  }
  if (want.libp2p)
    await p.eval(`(() => { const s = document.getElementById("rtc-node-mode-select"); if (s && s.value !== "builtin") { s.value = "builtin"; s.dispatchEvent(new Event("change")); } })()`);
  await closeSettings(h, w);
  log(`${w}: calls WebRTC ${want.webrtc ? "on" : "off"}, libp2p ${want.libp2p ? "on" : "off"}`);
}

/** Debug mode on in `w` (Settings → Advanced's switch, set as the page would; it shows the Debug rail entry). */
export async function debugModeOn(h, w) {
  const p = await h.page(w);
  await p.eval(`(() => { const t = document.getElementById("debug-mode-toggle"); if (!t.checked) { t.checked = true; t.dispatchEvent(new Event("change")); } })()`);
}

/** Open `w`'s Debug view (its rail button may sit behind "More": clicked through the DOM). */
export async function openDebug(h, w) {
  const p = await h.page(w);
  await until(`${w}: Debug view`, async () => {
    if (!(await p.eval(`getComputedStyle(document.getElementById("debug-modal")).display !== "none"`))) await p.eval(`document.getElementById("open-debug-btn").click()`);
    return p.eval(`getComputedStyle(document.getElementById("debug-modal")).display !== "none" && !!document.getElementById("debug-rtc-dl")`);
  }, 20_000, 1000);
  return p;
}
export const closeDebug = async (h, w) => (await h.page(w)).eval(`document.getElementById("debug-close-btn")?.click()`);

/** The rows of a Debug view list (`#debug-calls-dl`, `#debug-call-dl`, `#debug-rtc-dl`): `{ label: text }`. */
export const debugRows = (p, dl) =>
  p.eval(`Object.fromEntries([...document.querySelectorAll(${js(`#${dl} dt`)})].map((dt) => [dt.textContent.trim(), dt.nextElementSibling?.textContent?.trim() ?? ""]))`);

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

/** libp2p calls ready on A and B (TASK-093 test-9's call step, moved here by TASK-097 core-4, split out by TASK-113):
 *  both turn libp2p calls on (and WebRTC calls off, TASK-095) with the built-in rtc-node; the rtc-node must run on both
 *  (read from the Debug view). rtc-node not running on a side within `rtcWaitMs` (or in its error state for
 *  `RTC_ERROR_MS`) → `skip` (it is downloaded from the rolling nightly release: network, GitHub rate limits). Returns
 *  `{ A: { url, peer }, B: { url, peer } }` (rtc-node URL and peer id). */
export async function libp2pCallsReady(h, { rtcWaitMs = Number(process.env.RADICA_E2E_RTC_WAIT_MS) || 240_000 } = {}) {
  // libp2p alone on both sides (TASK-095: the two switches; WebRTC off so the call can only go over libp2p)
  for (const w of ["A", "B"]) await setCallSwitches(h, w, { webrtc: false, libp2p: true });
  // the built-in rtc-node (downloaded on first use) must run on both: read its state from the Debug view's list
  const nodes = {};
  for (const w of ["A", "B"]) {
    await debugModeOn(h, w);
    const p = await openDebug(h, w);
    await waitRtcRunning(h, w, p, rtcWaitMs);
    nodes[w] = { url: await rtcRow(p, "URL"), peer: await rtcRow(p, "Peer id") };
    log(`${w} rtc-node running, ${nodes[w].url}, peer ${String(nodes[w].peer).slice(0, 16)}…`);
    await closeDebug(h, w);
  }
  return nodes;
}

/** A voice-calls the person B is signed in as (`bPeer`, display name in A's chat list) from their DM: A's call window
 *  opens without a microphone error, B rings, Accept connects both (B's capture devices are WebKit's mock ones), A hangs
 *  up and both call windows end. `aPeer` (A's name as B sees it) is only logged. Calls must be ready
 *  (`libp2pCallsReady`); any step not happening is a plain failure. */
export async function ringAndConnect(h, { bPeer = "Bob (testnet)", aPeer = "Alice (testnet)" } = {}) {
  const p = await h.page("A");
  await ensureDm(h, "A", bPeer);
  await p.clickElement("#rm-btn-call-audio");
  await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000);
  if (/microphone|camera|failed|error/i.test(aStatus)) throw new Error(`A-call: ${aStatus}`);
  log(`A-call open (${aPeer} → ${bPeer}): "${aStatus}"`);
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
  const bc = await callPage(h, "B");
  await bc.eval(`(window.__e2eDevs = null, navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then((s) => { window.__e2eDevs = s.getTracks().map((t) => t.kind + ":" + t.label); s.getTracks().forEach((t) => t.stop()); }, (e) => { window.__e2eDevs = ["error " + e.name]; }), 0)`);
  const devs = await until("B-call: capture devices", () => bc.eval(`window.__e2eDevs`), 10_000, 300);
  if (!devs.length || !devs.every((d) => /^(audio|video):Mock /.test(d))) throw new Error(`B-call capture devices: ${JSON.stringify(devs)}`);
  log(`B-call capture devices: ${devs.join(", ")}`);
  await sleep(3000);
  await h.screenshot("screen", "call-connected");
  await hangUp(h, "A");
  await h.screenshot("screen", "call-ended");
}

/** A calls B (Bob) over libp2p: `libp2pCallsReady`, then `ringAndConnect` with Bob (call.mjs and the other call
 *  scripts; behaviour unchanged by the TASK-113 split). */
export async function callAtoB(h, opts = {}) {
  await libp2pCallsReady(h, opts);
  await ringAndConnect(h, { bPeer: "Bob (testnet)", aPeer: "Alice (testnet)" });
}

/** `w` hangs up; both call windows must end or close. Returns the ms it took. */
export async function hangUp(h, w) {
  const t0 = Date.now();
  await callPress(h, w, "call-hangup", async () => !(await h.windows())[`${w}-call`] || /ended/i.test((await callStatus(h, w).catch(() => "ended")) ?? "ended"));
  await until("the call ends on both sides", async () => {
    const wins = await h.windows();
    const gone = async (x) => !wins[`${x}-call`] || /ended|declined/i.test((await callStatus(h, x).catch(() => "ended")) ?? "ended");
    return (await gone("A")) && (await gone("B"));
  }, 30_000, 500);
  log(`hung up by ${w}: both call windows ended or closed`);
  return Date.now() - t0;
}

/** Wait until `w`'s built-in rtc-node is running, from its Debug view (opened and closed again). */
export async function rtcRunning(h, w, waitMs = Number(process.env.RADICA_E2E_RTC_WAIT_MS) || 240_000) {
  const p = await openDebug(h, w);
  await waitRtcRunning(h, w, p, waitMs);
  const rows = await debugRows(p, "debug-rtc-dl");
  await closeDebug(h, w);
  return rows;
}

// ---- rtc-node load, call video counts, capture device scan (call-matrix.mjs, call-video.mjs: TASK-095 / TASK-096) ----

const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));

/** rtc-node's sessions and channels of `w` (Debug view), null where it has none (its node is not running). The view
 *  keeps its last rows until the host answers its fresh `status`: they are cleared first, so only a status asked for
 *  after this call counts; wait up to `ms` for a running node's rows, looking every `every` ms (call-hangup.mjs polls
 *  faster to time the release). */
export async function nodeLoad(h, w, ms = 12_000, every = 1000) {
  await (await h.page(w)).eval(`document.getElementById("debug-rtc-dl")?.replaceChildren()`);
  const p = await openDebug(h, w);
  let rows = {};
  try {
    await until(`${w}: rtc-node rows`, async () => {
      rows = await debugRows(p, "debug-rtc-dl");
      return rows.State === "running" && rows.Sessions !== undefined && /^12D3/.test(rows["Peer id"] ?? "");
    }, ms, every);
  } catch {}
  await closeDebug(h, w);
  return rows.State === "running" ? { sessions: num(rows.Sessions), channels: num(rows.Channels), peer: rows["Peer id"] } : null;
}

/** Wait until rtc-node's load of `w` is back to `before` (sessions and channels), up to `ms`. */
export async function loadBack(h, w, before, ms = 30_000) {
  if (!before) return null;
  let now = null;
  await until(`${w}: rtc-node sessions/channels back to ${before.sessions}/${before.channels}`, async () => {
    now = await nodeLoad(h, w);
    return now && now.sessions === before.sessions && now.channels === before.channels;
  }, ms, 2000).catch((e) => {
    throw new Error(`${e.message}; now ${JSON.stringify(now)}`);
  });
  return now;
}

/** `w`'s call window video counts (`window.radicaCallStats()`, TASK-096: `{ sent, decoded, keyRequests }`), or null. */
export const callStats = async (h, w) => (await callPage(h, w)).eval(`window.radicaCallStats?.() ?? null`);

/** Capture and sound devices a process may open: cameras, ALSA cards, media controllers, OSS. */
const MEDIA_DEVICE = /^\/dev\/(video|snd\/|media|v4l|dsp)/;

/** Scans `/proc/<pid>/fd` of every process of this run (its environment carries the run's `XDG_RUNTIME_DIR`) every
 *  `everyMs` for a capture or sound device (`/dev/video*`, `/dev/snd/*`, …): the harness must never open real devices
 *  (TASK-093 core-17/18). `stop()` ends it; `report()` → `{ scans, fdsChecked, processes, hits }`. */
export function deviceMonitor(h, everyMs = 100) {
  const runtime = `XDG_RUNTIME_DIR=${h.paths.xdgRuntime}`;
  const seen = new Map();
  const other = new Set(); // processes of someone else: read once
  const hits = [];
  let scans = 0;
  let fdsChecked = 0;
  const read = (f) => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return null;
    }
  };
  const timer = setInterval(() => {
    scans++;
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d) || other.has(d)) continue;
      if (!seen.has(d)) {
        const env = read(`/proc/${d}/environ`);
        if (env === null || !env.split("\0").includes(runtime)) {
          if (env !== null) other.add(d);
          continue;
        }
        seen.set(d, (read(`/proc/${d}/comm`) ?? "?").trim());
      }
      let fds = [];
      try {
        fds = fs.readdirSync(`/proc/${d}/fd`);
      } catch {
        continue;
      }
      for (const fd of fds) {
        let target;
        try {
          target = fs.readlinkSync(`/proc/${d}/fd/${fd}`);
        } catch {
          continue;
        }
        fdsChecked++;
        if (MEDIA_DEVICE.test(target)) hits.push({ at: new Date().toISOString(), pid: Number(d), comm: seen.get(d), fd, target });
      }
    }
  }, everyMs);
  return {
    stop: () => clearInterval(timer),
    report: () => ({ scans, fdsChecked, processes: [...seen].map(([p, c]) => `${p} ${c}`), hits }),
  };
}

/** Open Identity → Fediverse in window `w` (default A) with real clicks (TASK-105; shared since TASK-102): the rail's
 *  Identity button (behind "More" on a short window), else Settings → "Open the Fediverse tab". */
export const openFediverseTab = (h, p, w = "A") => openIdentityTab(h, p, w, "fediverse");

/** Open Identity → tab `tab` ("profile", "access", "devices", "fediverse", "extra") in window `w` (page client `p`) with
 *  real clicks: the rail's Identity button (behind "More" on a short window), else Settings → "Open the Fediverse tab";
 *  then the tab. */
export async function openIdentityTab(h, p, w, tab) {
  const shown = () => p.eval(`(() => { const e = document.getElementById(${JSON.stringify(`identity-panel-${tab}`)}); return !!e && !e.hidden && !!e.offsetParent; })()`);
  if (await shown()) return;
  const visible = (id) => p.eval(`!!document.getElementById(${JSON.stringify(id)})?.offsetParent && document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().height > 0`);
  await until(`${w}: Identity → ${tab}`, async () => {
    if (await shown()) return true;
    if (await visible(`identity-tab-${tab}`)) {
      await p.clickElement(`#identity-tab-${tab}`);
    } else if (await visible("open-identity-btn")) {
      await p.clickElement("#open-identity-btn");
    } else if (await visible("rail-more-btn")) {
      await p.clickElement("#rail-more-btn");
      await sleep(500);
      if (!(await visible("open-identity-btn"))) {
        await p.clickElement("#settings-open-btn").catch(() => {});
        await sleep(800);
        if (await visible("settings-to-fediverse-btn")) await p.clickElement("#settings-to-fediverse-btn");
      }
    } else {
      await p.clickElement("#settings-open-btn").catch(() => {});
      await sleep(800);
      if (await visible("settings-to-fediverse-btn")) await p.clickElement("#settings-to-fediverse-btn");
    }
    await sleep(800);
    return shown();
  }, 45_000, 200);
}

// ---- call devices (call-devices.mjs: TASK-106) ----

/** The call window's selects per device kind (`#call-device-…`). */
export const DEVICE_SELECTS = { videoIn: "call-device-camera", audioIn: "call-device-mic", audioOut: "call-device-speaker" };

/** `w`'s call (or device setup) window's `window.radicaCallDevices()` (TASK-106: `{ menu, setup, chosen, camera,
 *  cameraId, microphone, microphoneId, state, fallback, note }`), or null. */
export const callDevices = async (h, w) => (await callPage(h, w)).eval(`window.radicaCallDevices?.() ?? null`);

/** The option labels of `w`'s call window select for `kind` ("Default" first), and whether its row shows. */
export const deviceOptions = async (h, w, kind) =>
  (await callPage(h, w)).eval(`(() => { const s = document.getElementById(${js(DEVICE_SELECTS[kind])}); const row = s?.closest("[id^=call-device-row]");
    return s ? { shown: !!row && !row.hidden && !!s.offsetParent, disabled: s.disabled, value: s.value, selected: s.selectedOptions[0]?.textContent ?? null, options: [...s.options].map((o) => o.textContent) } : null; })()`);

/** Choose `label` in `w`'s call window select for `kind` as a person would (focus, pick the option, `change`). */
export async function chooseCallDevice(h, w, kind, label) {
  const id = DEVICE_SELECTS[kind];
  const ok = await (await callPage(h, w)).eval(`(() => { const s = document.getElementById(${js(id)});
    const o = s && [...s.options].find((x) => x.textContent === ${js(label)}); if (!o || s.disabled) return false;
    s.focus(); s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  if (!ok) throw new Error(`${w}-call: no "${label}" in #${id} (${JSON.stringify(await deviceOptions(h, w, kind))})`);
  log(`${w}-call: ${kind} → "${label}"`);
}

/** Settings' summary of `w`'s saved device choice (`#calls-devices-summary`, "Camera: … · Microphone: … · Speaker: …").
 *  The page runs in a sandboxed frame (no `localStorage` for the inspector): the stored choice itself shows in the
 *  `chosen` of the next call or setup window, which the page fills from it. */
export const devicesSummary = async (h, w) =>
  (await h.page(w)).eval(`document.getElementById("calls-devices-summary")?.textContent?.trim() ?? null`);

/** Settings → Voice & Video Calls → Choose… in `w`: opens the device setup window (`w`-call); Settings stays open. */
export async function openDeviceSetupWindow(h, w) {
  const p = await openSettings(h, w);
  await until(`${w}: Settings' "Camera and microphone" row`, () => p.eval(`!document.getElementById("calls-devices-block")?.hidden && !!document.getElementById("calls-devices-btn")?.offsetParent`), 10_000);
  await p.clickElement("#calls-devices-btn");
  await h.waitForWindow(`${w}-call`, { timeoutMs: 30_000 });
  await until(`${w}-call: device setup`, async () => (await callDevices(h, w))?.setup === true, 20_000, 300);
  log(`${w}: device setup window open`);
}
