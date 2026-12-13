// TASK-106 test-5: choosing the camera, microphone and speaker for calls, on Linux through the headless harness. The
// camera is WebKit's mock capture (the call window's window video: "Mock video device 1/2"), the microphone and speaker
// the native libp2p engine's (`RADICA_CALL_FAKE_AUDIO=1`: the debug build's "Fake microphone 1/2", "Fake speaker 1/2";
// the harness has no sound card by design). No real camera or sound device is ever opened. Checks:
//   - A: Settings → Voice & Video Calls → "Camera and microphone" → Choose… opens the device setup window: setup mode,
//     Report / Hide Author and the remote video not shown, no `frame` posted, the camera preview plays; the selects list
//     the 2 mock cameras (labels after the window's own camera grant) and the fake native microphones and speakers (no
//     webview microphone on Linux: the host carries audio); WebKit's mock set itself has 4 microphones / 2 cameras once
//     each kind is granted; a camera change restarts the preview; Cancel closes it and saves nothing
//   - Choose… again: "Mock video device 2", "Fake microphone 2", "Fake speaker 2", Save → the window closes, the page saves
//     `radica_call_devices` (native ids 16 lowercase hex, nothing else), Settings' summary names them
//   - a libp2p video call A → B opens with them: A's `radicaCallDevices()` camera "Mock video device 2", the host's
//     `device_state` "Fake microphone 2" / "Fake speaker 2"; B (no choice) on the defaults; both Connected, video both ways;
//     Settings' Choose… during the call is refused with its notice (no setup window)
//   - A's Devices menu mid-call (real click): Report / Hide Author still shown and not covered; camera → "Mock video device
//     1" (A's local track switches, A sent and B decoded keep growing), microphone → "Fake microphone 1" (the host's
//     `device_state` follows), the call stays Connected, the page saves each change
//   - A hangs up: both windows close, rtc-node's sessions/channels back to their pre-call values
//   - a stored camera and microphone that do not exist (posted through a setup window like a Save from another day): the
//     next call opens the defaults, says "Your chosen camera is not available: using the default camera." and the same
//     for the microphone (`device_state.fallback`), connects, B decodes, the choice stays saved; hang-up cleans up again
//   - no `/dev/video*`, `/dev/snd/*`, `/dev/media*` opened by any process of the run (a `/proc/*/fd` scan every 100 ms)
// Results and timings in `call-devices.json` in the run dir.
//   RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- --fresh --b --script ui/testnet/e2e/call-devices.mjs
// `ci:e2e` runs it as the best-effort step `e2e-call-devices` (with the fake audio set). rtc-node not running in time or
// no fake audio → `skip`; anything after that → a failure.
import fs from "node:fs";
import path from "node:path";
import {
  callDevices,
  callPage,
  callPress,
  callShown,
  callStats,
  callStatus,
  chooseCallDevice,
  closeSettings,
  debugModeOn,
  devicesSummary,
  deviceMonitor,
  deviceOptions,
  ensureDm,
  hangUp,
  loadBack,
  log,
  nodeLoad,
  openDeviceSetupWindow,
  openDm,
  openSettings,
  rtcRunning,
  sendDm,
  setCallSwitches,
  signInViaMock,
  signedInName,
  skip,
  sleep,
  until,
  waitForDm,
} from "./lib.mjs";

const CAM = ["Mock video device 1", "Mock video device 2"];
const MIC = ["Fake microphone 1", "Fake microphone 2"];
const SPK = ["Fake speaker 1", "Fake speaker 2"];
const NATIVE_ID = /^[0-9a-f]{16}$/;
const GONE = "Your chosen camera is not available: using the default camera.";
const GONE_MIC = "Your chosen microphone is not available: using the default microphone.";
const BUSY_SETUP = "Hang up first: during a call, choose devices in the call window's Devices menu.";
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const DEFAULTS = "Camera: Default · Microphone: Default · Speaker: Default";

/** The saved choice as the page sends it: checks a window's `chosen` (from `radica_call_devices`) — the camera by
 *  webview id, microphone and speaker by native ids (16 lowercase hex), labels as expected, nothing else. */
function checkChosen(what, c, want) {
  const kinds = Object.keys(c ?? {});
  if (!same(kinds.sort(), Object.keys(want).sort())) throw new Error(`${what}: kinds ${JSON.stringify(c)}`);
  for (const [k, label] of Object.entries(want)) {
    const ref = c[k];
    if (ref.label !== label) throw new Error(`${what}: ${k} ${JSON.stringify(ref)}`);
    if (Object.keys(ref).some((f) => !["label", "web", "native"].includes(f))) throw new Error(`${what}: extra fields ${JSON.stringify(ref)}`);
    if (k === "videoIn" && (!ref.web || ref.native)) throw new Error(`${what}: camera ids ${JSON.stringify(ref)}`);
    if (k !== "videoIn" && (!NATIVE_ID.test(ref.native ?? "") || ref.web)) throw new Error(`${what}: ${k} ids ${JSON.stringify(ref)}`);
  }
}

/** What `w`'s call window shows of moderation, setup and video. */
const windowState = async (h, w) =>
  (await callPage(h, w)).eval(`(() => {
    const $ = (id) => document.getElementById(id);
    const visible = (id) => { const e = $(id); return !!e && !e.hidden && getComputedStyle(e).display !== "none" && !!e.offsetParent; };
    return { setupClass: document.body.classList.contains("call-setup"), title: document.title,
      setupTitle: visible("call-setup-title"), save: visible("call-setup-save"), cancel: visible("call-setup-cancel"),
      report: visible("call-report"), hide: visible("call-hide"), remote: visible("call-remote"), panel: visible("call-devices"),
      devicesBtn: visible("call-devices-btn"), expanded: $("call-devices-btn")?.getAttribute("aria-expanded"),
      local: { width: $("call-local").videoWidth, height: $("call-local").videoHeight, playing: !!$("call-local").srcObject && !$("call-local").paused },
      status: $("call-status")?.textContent?.trim() ?? null, note: $("call-device-note")?.textContent ?? null };
  })()`);

/** Whether the element `id` of `w`'s call window is on top at its own middle (not covered by the Devices panel). */
const onTop = async (h, w, id) =>
  (await callPage(h, w)).eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return false;
    const r = e.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!t && (t === e || e.contains(t)); })()`);

/** Records what `w`'s call window posts to the host (`window.ipc.postMessage`), when the bridge can be wrapped. */
const recordPosts = async (h, w) =>
  (await callPage(h, w)).eval(`(() => { try { const ipc = window.ipc; if (!ipc || ipc.__e2e) return !!ipc?.__e2e; const orig = ipc.postMessage.bind(ipc);
    window.__e2ePosts = []; ipc.postMessage = (m) => { window.__e2ePosts.push(String(m).slice(0, 160)); return orig(m); }; ipc.__e2e = true;
    return ipc.postMessage !== orig; } catch (e) { return false; } })()`);

/** The labelled devices of a kind as WebKit lists them to `w`'s call window (granting `kind` first when asked). */
const webkitDevices = async (h, w, grant) => {
  const p = await callPage(h, w);
  await p.eval(`(window.__e2eDevs = null, (async () => {
    const md = navigator.mediaDevices;
    ${grant ? `const s = await md.getUserMedia({ ${grant}: true }); s.getTracks().forEach((t) => t.stop());` : ""}
    const d = await md.enumerateDevices();
    window.__e2eDevs = d.map((x) => x.kind + ":" + x.label);
  })().catch((e) => { window.__e2eDevs = ["error " + e.name]; }), 0)`);
  return until(`${w}-call: enumerateDevices`, () => p.eval(`window.__e2eDevs`), 10_000, 300);
};

/** Video call A → B, B accepts, both Connected; returns the ms from Accept to Connected. */
async function videoCall(h) {
  await ensureDm(h, "A", "Bob (testnet)");
  const pa = await h.page("A");
  await pa.clickElement("#rm-btn-call-video");
  await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000);
  if (/microphone|camera|failed|error|cannot/i.test(aStatus)) throw new Error(`A-call: "${aStatus}"`);
  await h.waitForWindow("B-call", { timeoutMs: 120_000 });
  const bStatus = await until(`B-call: "Incoming video call"`, async () => {
    const s = await callStatus(h, "B");
    return /^Incoming/.test(s ?? "") && s;
  }, 30_000, 300);
  if (bStatus !== "Incoming video call") throw new Error(`B-call rings as "${bStatus}"`);
  const t = Date.now();
  await callPress(h, "B", "call-accept", async () => !/^Incoming/.test((await callStatus(h, "B")) ?? ""));
  await until("both call windows Connected", async () => {
    const [x, y] = [await callStatus(h, "A"), await callStatus(h, "B")];
    if (/failed|ended|declined|microphone|not available|cannot/i.test(`${x} ${y}`)) throw new Error(`call: A "${x}", B "${y}"`);
    return x === "Connected" && y === "Connected";
  }, 60_000, 500);
  return Date.now() - t;
}

/** Frames A sends and B decodes over `ms` (window video counts), with the call still Connected on both. */
async function flowing(h, ms, what) {
  const s0 = { A: await callStats(h, "A"), B: await callStats(h, "B") };
  await sleep(ms);
  const s1 = { A: await callStats(h, "A"), B: await callStats(h, "B") };
  const d = { sent: (s1.A?.sent ?? 0) - (s0.A?.sent ?? 0), decoded: (s1.B?.decoded ?? 0) - (s0.B?.decoded ?? 0) };
  const [a, b] = [await callStatus(h, "A"), await callStatus(h, "B")];
  if (a !== "Connected" || b !== "Connected") throw new Error(`${what}: A "${a}", B "${b}"`);
  if (d.sent <= 0 || d.decoded <= 0) throw new Error(`${what}: A sent ${d.sent}, B decoded ${d.decoded} in ${secs(ms)} (${JSON.stringify(s1)})`);
  return d;
}

/** Hang up from A; both windows closed, rtc-node back to `before` on both. */
async function hangUpClean(h, before, ok) {
  let ms;
  try {
    ms = await hangUp(h, "A");
    await until("both call windows closed", async () => {
      const w = await h.windows();
      return !w["A-call"] && !w["B-call"];
    }, 20_000, 500);
  } catch (e) {
    // `hangUp` reads a call window that no longer answers as ended: say which window froze
    const w = await h.windows();
    const answers = async (x) => (w[`${x}-call`] ? (await callPage(h, x)).eval(`document.getElementById("call-status")?.textContent?.trim() ?? null`, { timeoutMs: 5000 }).then((v) => `"${v}"`, (err) => `no answer (${err.message})`) : "closed");
    throw new Error(`${e.message}; after Hang up: A-call ${await answers("A")}, B-call ${await answers("B")}`);
  }
  ok(`hung up in ${secs(ms)}: both call windows closed`);
  for (const w of ["A", "B"]) {
    const now = await loadBack(h, w, before[w]);
    ok(`${w}: rtc-node sessions/channels ${now.sessions}/${now.channels} as before the call`);
  }
}

export default async (h) => {
  if (process.env.RADICA_CALL_FAKE_AUDIO !== "1")
    skip(h, "RADICA_CALL_FAKE_AUDIO=1 is not set: the harness has no audio device, and the native libp2p engine needs the debug build's fake one");
  const r = { checks: [], notes: [], timings: {} };
  const out = path.join(h.paths.run, "call-devices.json");
  const save = () => fs.writeFileSync(out, JSON.stringify(r, null, 2) + "\n");
  const ok = (what) => {
    r.checks.push(what);
    log(`  ✓ ${what}`);
  };
  const note = (what) => {
    r.notes.push(what);
    log(`  · ${what}`);
  };
  const devices = deviceMonitor(h);
  try {
    const wins = await h.windows();
    if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);
    const pb = await h.page("B");
    await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 90_000);
    await signInViaMock(h, "A", "Alice (testnet)");
    await signInViaMock(h, "B", "Bob (testnet)");
    const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
    if (a !== "Alice (testnet)" || b !== "Bob (testnet)") throw new Error(`signed in as A=${a}, B=${b}`);

    // only people you have written to can ring you: a DM each way
    const stamp = new Date().toISOString().slice(11, 19);
    await sleep(5000);
    await openDm(h, "A", "Bob (testnet)");
    await sendDm(h, "A", `call devices: hello Bob ${stamp}`);
    await waitForDm(h, "B", "Alice (testnet)", `call devices: hello Bob ${stamp}`);
    await ensureDm(h, "B", "Alice (testnet)");
    await sendDm(h, "B", `call devices: hi Alice ${stamp}`);
    await waitForDm(h, "A", "Bob (testnet)", `call devices: hi Alice ${stamp}`);
    log("DMs both ways");

    // libp2p only on both (the native engine carries the audio on Linux), the built-in rtc-node running on both
    const before = {};
    for (const w of ["A", "B"]) {
      await setCallSwitches(h, w, { webrtc: false, libp2p: true });
      await debugModeOn(h, w);
    }
    for (const w of ["A", "B"]) {
      await rtcRunning(h, w);
      before[w] = await nodeLoad(h, w);
      if (!before[w]) throw new Error(`${w}: no rtc-node load in the Debug view`);
    }
    r.before = before;
    ok(`libp2p only on both, rtc-node running (sessions/channels A ${before.A.sessions}/${before.A.channels}, B ${before.B.sessions}/${before.B.channels})`);
    let summary0 = await devicesSummary(h, "A");
    if (summary0 !== DEFAULTS) {
      // a choice left by an earlier run on this testnet profile: back to the defaults through the setup window
      note(`A starts with a saved choice ("${summary0}"): reset to Default first`);
      await openDeviceSetupWindow(h, "A");
      await until("A setup: selects filled", async () => (await deviceOptions(h, "A", "audioIn"))?.options.length >= 3, 20_000, 300);
      for (const k of ["videoIn", "audioIn", "audioOut"]) if ((await deviceOptions(h, "A", k))?.selected !== "Default") await chooseCallDevice(h, "A", k, "Default");
      await (await callPage(h, "A")).clickElement("#call-setup-save");
      await until("A setup window closed after the reset", async () => !(await h.windows())["A-call"], 15_000, 300);
      summary0 = await until("A: defaults again", async () => (await devicesSummary(h, "A")) === DEFAULTS && DEFAULTS, 10_000, 300);
    }
    if (summary0 !== DEFAULTS) throw new Error(`A: Settings summary before any choice: "${summary0}"`);

    // ---- device setup #1: what it lists, then Cancel ----
    const t0 = Date.now();
    await openDeviceSetupWindow(h, "A");
    const posts = await recordPosts(h, "A");
    const lists = await until("A setup: cameras, microphones and speakers listed", async () => {
      const l = { videoIn: await deviceOptions(h, "A", "videoIn"), audioIn: await deviceOptions(h, "A", "audioIn"), audioOut: await deviceOptions(h, "A", "audioOut") };
      return l.videoIn?.options.length >= 3 && l.audioIn?.options.length >= 3 && l.audioOut?.options.length >= 3 && l;
    }, 20_000, 300);
    r.timings.setupLists = Date.now() - t0;
    r.setupLists = lists;
    if (!same(lists.videoIn.options, ["Default", ...CAM])) throw new Error(`setup cameras: ${JSON.stringify(lists.videoIn)}`);
    if (!same(lists.audioIn.options, ["Default", ...MIC])) throw new Error(`setup microphones: ${JSON.stringify(lists.audioIn)}`);
    if (!same(lists.audioOut.options, ["Default", ...SPK])) throw new Error(`setup speakers: ${JSON.stringify(lists.audioOut)}`);
    for (const k of ["videoIn", "audioIn", "audioOut"]) if (!lists[k].shown || lists[k].selected !== "Default") throw new Error(`setup ${k}: ${JSON.stringify(lists[k])}`);
    ok(`setup lists after ${secs(r.timings.setupLists)}: cameras ${CAM.join(", ")}; microphones ${MIC.join(", ")}; speakers ${SPK.join(", ")} (all on Default)`);
    const st = await until("A setup: camera preview plays", async () => {
      const s = await windowState(h, "A");
      return s.local.width > 0 && s.local.playing && s;
    }, 15_000, 300);
    r.setupState = st;
    if (!st.setupClass || !st.setupTitle || !st.save || !st.cancel || st.title !== "Camera and microphone") throw new Error(`setup window: ${JSON.stringify(st)}`);
    if (st.report || st.hide || st.remote || st.devicesBtn) throw new Error(`setup window shows call parts: ${JSON.stringify(st)}`);
    const d0 = await callDevices(h, "A");
    if (!d0.setup || !d0.menu || !same(d0.chosen, {}) || d0.camera !== CAM[0] || d0.microphone !== null || d0.note !== "" || d0.fallback.length) throw new Error(`setup radicaCallDevices: ${JSON.stringify(d0)}`);
    ok(`setup window: "Camera and microphone", Save/Cancel, preview ${st.local.width}x${st.local.height} from "${d0.camera}", no Report/Hide/remote video/Devices button, no webview microphone opened`);
    await h.screenshot("A-call", "devices-setup");
    // WebKit's mock set: 2 cameras labelled after the window's camera grant; 4 microphones once audio is granted
    const before4 = await webkitDevices(h, "A");
    const cams = before4.filter((d) => /^videoinput:Mock video device \d$/.test(d));
    const masked = before4.filter((d) => d === "audioinput:");
    const after4 = await webkitDevices(h, "A", "audio");
    const mics = after4.filter((d) => /^audioinput:Mock audio device \d$/.test(d));
    r.webkit = { beforeAudioGrant: before4, afterAudioGrant: after4 };
    if (cams.length !== 2 || mics.length !== 4) throw new Error(`WebKit mock devices: ${JSON.stringify(r.webkit)}`);
    ok(`WebKit mock capture: ${cams.length} cameras labelled (microphones masked until granted: ${masked.length} masked entry), ${mics.length} microphones after an audio grant (the probe's, not the app's)`);
    // a camera change restarts the preview on that camera
    await chooseCallDevice(h, "A", "videoIn", CAM[1]);
    await until(`A setup: preview on "${CAM[1]}"`, async () => (await callDevices(h, "A")).camera === CAM[1], 10_000, 300);
    ok(`setup preview restarted on "${CAM[1]}"`);
    // Cancel: the window closes, nothing saved
    await (await callPage(h, "A")).clickElement("#call-setup-cancel");
    await until("A setup window closed after Cancel", async () => !(await h.windows())["A-call"], 15_000, 300);
    await sleep(1000);
    if ((await devicesSummary(h, "A")) !== DEFAULTS) throw new Error(`Cancel saved a choice: "${await devicesSummary(h, "A")}"`);
    ok(`Cancel closes the setup window, Settings still says "${DEFAULTS}"`);
    if (posts) {
      // the posts of a closed window are gone with it: read them before Cancel next time; here only that wrapping worked
      note("setup window's ipc bridge can be wrapped: frame posts checked in setup #2");
    } else note("setup window's ipc bridge cannot be wrapped (frozen): no-frame check by the sampler's code path only");

    // ---- device setup #2: choose and Save ----
    await openDeviceSetupWindow(h, "A");
    const chosen0 = (await callDevices(h, "A")).chosen;
    if (!same(chosen0, {})) throw new Error(`setup #2 opened with a choice after Cancel: ${JSON.stringify(chosen0)}`);
    ok("setup #2 opens with no choice: Cancel saved nothing");
    const posts2 = await recordPosts(h, "A");
    await until("A setup: lists again", async () => (await deviceOptions(h, "A", "audioOut"))?.options.length >= 3 && (await deviceOptions(h, "A", "videoIn"))?.options.length >= 3, 20_000, 300);
    await chooseCallDevice(h, "A", "videoIn", CAM[1]);
    await chooseCallDevice(h, "A", "audioIn", MIC[1]);
    await chooseCallDevice(h, "A", "audioOut", SPK[1]);
    await until(`A setup: preview on "${CAM[1]}"`, async () => (await callDevices(h, "A")).camera === CAM[1], 10_000, 300);
    const chosen = (await callDevices(h, "A")).chosen;
    await sleep(3500); // longer than the frame sampler's period: a setup window posts no frame
    if (posts2) {
      const sent = await (await callPage(h, "A")).eval(`window.__e2ePosts`);
      r.setupPosts = sent;
      if (sent.some((m) => /"ev":"(frame|report|hide|offer)"/.test(m))) throw new Error(`setup window posted call events: ${JSON.stringify(sent)}`);
      ok(`setup window posted no frame/report/hide/offer in ${secs(3500)} (${sent.length} posts: ${[...new Set(sent.map((m) => /"ev":"(\w+)"/.exec(m)?.[1]))].join(", ") || "none"})`);
    }
    await h.screenshot("A-call", "devices-setup-chosen");
    await (await callPage(h, "A")).clickElement("#call-setup-save");
    await until("A setup window closed after Save", async () => !(await h.windows())["A-call"], 15_000, 300);
    checkChosen("setup choice before Save", chosen, { videoIn: CAM[1], audioIn: MIC[1], audioOut: SPK[1] });
    r.saved = chosen;
    const summary = await until("A: Settings summary names the saved choice", async () => {
      const s = await devicesSummary(h, "A");
      return s === `Camera: ${CAM[1]} · Microphone: ${MIC[1]} · Speaker: ${SPK[1]}` && s;
    }, 10_000, 300).catch(async (e) => {
      throw new Error(`${e.message}; summary "${await devicesSummary(h, "A")}"`);
    });
    ok(`Save: the page saved camera "${chosen.videoIn.label}" (webview id), microphone "${chosen.audioIn.label}" (native ${chosen.audioIn.native}), speaker "${chosen.audioOut.label}" (native ${chosen.audioOut.native}); Settings summary "${summary}"`);
    await h.screenshot("A", "devices-settings-summary");
    await closeSettings(h, "A");

    // ---- call 1: opens with the chosen devices ----
    r.timings.connect1 = await videoCall(h);
    ok(`video call A → B Connected ${secs(r.timings.connect1)} after Accept`);
    const da = await until(`A-call: camera "${CAM[1]}" and the host's device_state "${MIC[1]}"`, async () => {
      const d = await callDevices(h, "A");
      return d?.camera === CAM[1] && d.state?.input === MIC[1] && d.state?.output === SPK[1] && d;
    }, 15_000, 300).catch(async (e) => {
      throw new Error(`${e.message}; A ${JSON.stringify(await callDevices(h, "A"))}`);
    });
    r.call1A = da;
    if (!same(da.chosen, chosen)) throw new Error(`A-call open.devices ${JSON.stringify(da.chosen)} is not the saved choice ${JSON.stringify(chosen)}`);
    if (!da.menu || da.setup || da.fallback.length || da.note !== "" || da.state.fallback.length) throw new Error(`A-call devices: ${JSON.stringify(da)}`);
    ok(`A-call's open carries the saved choice (same ids); opened with it: camera "${da.camera}", host device_state input "${da.state.input}", output "${da.state.output}", no fallback`);
    const db = await until("B-call: defaults", async () => {
      const d = await callDevices(h, "B");
      return d?.camera && d.state?.input && d;
    }, 15_000, 300);
    r.call1B = db;
    if (db.camera !== CAM[0] || db.state.input !== MIC[0] || db.state.output !== SPK[0] || db.fallback.length || !db.menu) throw new Error(`B-call devices: ${JSON.stringify(db)}`);
    ok(`B-call (no choice) on the defaults: camera "${db.camera}", input "${db.state.input}", output "${db.state.output}"`);
    const f1 = await flowing(h, 4000, "video before switching");
    ok(`video flows: A sent ${f1.sent}, B decoded ${f1.decoded} frames in 4 s`);

    // Choose… during a call is refused with a notice, no setup window
    const pa = await openSettings(h, "A");
    const callWid = (await h.windows())["A-call"]?.id;
    await pa.clickElement("#calls-devices-btn");
    await until("A: busy notice", () => pa.eval(`document.body.innerText.includes(${JSON.stringify(BUSY_SETUP)})`), 10_000, 300);
    await sleep(1500);
    const stillCall = await callDevices(h, "A");
    if ((await h.windows())["A-call"]?.id !== callWid || stillCall?.setup || (await callStatus(h, "A")) !== "Connected") throw new Error(`Choose… during the call: ${JSON.stringify(stillCall)}`);
    ok(`Choose… during the call: "${BUSY_SETUP}", the call window stays the call`);
    await closeSettings(h, "A");

    // ---- the Devices menu mid-call ----
    const pac = await callPage(h, "A");
    await pac.clickElement("#call-devices-btn");
    const panel = await until("A-call: Devices panel open with its lists", async () => {
      const s = await windowState(h, "A");
      const cam = await deviceOptions(h, "A", "videoIn");
      const mic = await deviceOptions(h, "A", "audioIn");
      const spk = await deviceOptions(h, "A", "audioOut");
      return s.panel && s.expanded === "true" && cam?.options.length >= 3 && mic?.options.length >= 3 && spk?.options.length >= 3 && { s, cam, mic, spk };
    }, 15_000, 300);
    r.panel = panel;
    if (!same(panel.cam.options, ["Default", ...CAM]) || panel.cam.selected !== CAM[1]) throw new Error(`call cameras: ${JSON.stringify(panel.cam)}`);
    if (!same(panel.mic.options, ["Default", ...MIC]) || panel.mic.selected !== MIC[1]) throw new Error(`call microphones: ${JSON.stringify(panel.mic)}`);
    if (!same(panel.spk.options, ["Default", ...SPK]) || panel.spk.selected !== SPK[1]) throw new Error(`call speakers: ${JSON.stringify(panel.spk)}`);
    ok(`Devices panel (aria-expanded true): camera "${panel.cam.selected}", microphone "${panel.mic.selected}", speaker "${panel.spk.selected}" of ${panel.cam.options.length - 1}/${panel.mic.options.length - 1}/${panel.spk.options.length - 1}`);
    for (const id of ["call-report", "call-hide"]) {
      if (!(await callShown(h, "A", id)) || !(await onTop(h, "A", id))) throw new Error(`A-call: #${id} hidden or covered with the Devices panel open`);
    }
    ok("Report and Hide Author shown and not covered with the Devices panel open");
    await h.screenshot("A-call", "devices-menu");

    // camera → device 1: the local track switches, video keeps flowing
    const sw0 = Date.now();
    await chooseCallDevice(h, "A", "videoIn", CAM[0]);
    const dc = await until(`A-call: camera "${CAM[0]}"`, async () => {
      const d = await callDevices(h, "A");
      return d.camera === CAM[0] && d;
    }, 10_000, 200);
    r.timings.cameraSwitch = Date.now() - sw0;
    // frames per second after the switch (the new camera starts, then a key frame), for the record
    const perSecond = [];
    let prev = { A: await callStats(h, "A"), B: await callStats(h, "B") };
    for (let i = 0; i < 6; i++) {
      await sleep(1000);
      const cur = { A: await callStats(h, "A"), B: await callStats(h, "B") };
      perSecond.push({ sent: (cur.A?.sent ?? 0) - (prev.A?.sent ?? 0), decoded: (cur.B?.decoded ?? 0) - (prev.B?.decoded ?? 0) });
      prev = cur;
    }
    r.afterCameraPerSecond = perSecond;
    note(`after the camera switch, per second: A sent ${perSecond.map((x) => x.sent).join("/")}, B decoded ${perSecond.map((x) => x.decoded).join("/")}`);
    const f2 = await flowing(h, 4000, "video after the camera switch");
    r.afterCamera = { devices: dc, flow: f2 };
    ok(`camera switched to "${dc.camera}" in ${secs(r.timings.cameraSwitch)}: A sent ${f2.sent}, B decoded ${f2.decoded} frames in the next 4 s, both Connected`);
    // microphone → fake 1: the host's engine reopens it
    const sw1 = Date.now();
    await chooseCallDevice(h, "A", "audioIn", MIC[0]);
    const dm = await until(`A-call: device_state input "${MIC[0]}"`, async () => {
      const d = await callDevices(h, "A");
      return d.state?.input === MIC[0] && d;
    }, 10_000, 200).catch(async (e) => {
      throw new Error(`${e.message}; A ${JSON.stringify(await callDevices(h, "A"))}`);
    });
    r.timings.micSwitch = Date.now() - sw1;
    if (dm.state.output !== SPK[1] || dm.state.fallback.length || dm.note !== "") throw new Error(`after the microphone switch: ${JSON.stringify(dm)}`);
    const f3 = await flowing(h, 3000, "after the microphone switch");
    ok(`microphone switched: host device_state input "${dm.state.input}" in ${secs(r.timings.micSwitch)} (output still "${dm.state.output}"), call Connected, B decoded ${f3.decoded} more frames`);
    const midCall = `Camera: ${CAM[0]} · Microphone: ${MIC[0]} · Speaker: ${SPK[1]}`;
    await until("A: the page saved the mid-call choice", async () => (await devicesSummary(h, "A")) === midCall, 10_000, 300).catch(async (e) => {
      throw new Error(`${e.message}; summary "${await devicesSummary(h, "A")}"`);
    });
    ok(`the page saved each mid-call change: Settings summary "${midCall}"`);
    await h.screenshot("A-call", "devices-switched");
    // Escape closes the panel and gives the focus back to the Devices button
    await h.key("A-call", "Escape");
    const esc = await until("A-call: panel closed by Escape", async () => {
      const s = await windowState(h, "A");
      const focus = await pac.eval(`document.activeElement?.id ?? null`);
      return !s.panel && s.expanded === "false" && { focus };
    }, 5000, 200).catch(() => null);
    if (esc) ok(`Escape closes the Devices panel (focus on #${esc.focus})`);
    else note("Escape did not close the Devices panel from the harness's key event");

    await hangUpClean(h, before, ok);

    // ---- a stored camera and microphone that do not exist: defaults with the notice ----
    await openDeviceSetupWindow(h, "A");
    const chosen3 = (await callDevices(h, "A")).chosen;
    checkChosen("setup #3's saved choice", chosen3, { videoIn: CAM[0], audioIn: MIC[0], audioOut: SPK[1] });
    ok(`the mid-call choice was saved with its ids: setup opens with ${JSON.stringify(chosen3)}`);
    const gone = { videoIn: { label: "Unplugged camera", web: "e2e-unplugged-camera" }, audioIn: { label: "Unplugged microphone", native: "0123456789abcdef" } };
    const st3 = await windowState(h, "A");
    if (!st3.setupClass) throw new Error(`setup #3: ${JSON.stringify(st3)}`);
    await (await callPage(h, "A")).eval(`window.ipc.postMessage("cw:" + JSON.stringify({ v: 1, call: "setup", ev: "devices", devices: ${JSON.stringify(gone)} }))`);
    await (await callPage(h, "A")).clickElement("#call-setup-cancel");
    await until("A setup window closed", async () => !(await h.windows())["A-call"], 15_000, 300);
    const goneSummary = `Camera: ${gone.videoIn.label} · Microphone: ${gone.audioIn.label} · Speaker: Default`;
    await until("A: the unknown devices saved", async () => (await devicesSummary(h, "A")) === goneSummary, 10_000, 300).catch(async (e) => {
      throw new Error(`${e.message}; summary "${await devicesSummary(h, "A")}"`);
    });
    ok(`stored choice of devices that do not exist (a setup window's devices event): Settings summary "${goneSummary}"`);

    r.timings.connect2 = await videoCall(h);
    ok(`video call A → B with the unknown devices Connected ${secs(r.timings.connect2)} after Accept`);
    const dg = await until("A-call: defaults with the fallback notice", async () => {
      const d = await callDevices(h, "A");
      return d?.camera === CAM[0] && d.state?.input === MIC[0] && d.note.includes(GONE) && d.note.includes(GONE_MIC) && d;
    }, 15_000, 300).catch(async (e) => {
      throw new Error(`${e.message}; A ${JSON.stringify(await callDevices(h, "A"))}`);
    });
    r.fallback = dg;
    if (!same(dg.chosen, gone)) throw new Error(`A-call open.devices ${JSON.stringify(dg.chosen)}, saved ${JSON.stringify(gone)}`);
    if (!dg.fallback.includes("videoIn") || !dg.fallback.includes("audioIn") || !dg.state.fallback.includes("audioIn") || dg.state.fallback.includes("audioOut"))
      throw new Error(`fallback kinds: ${JSON.stringify(dg)}`);
    const shownNote = (await windowState(h, "A")).note;
    if (shownNote !== dg.note) throw new Error(`#call-device-note "${shownNote}" vs "${dg.note}"`);
    ok(`unknown devices → defaults: camera "${dg.camera}", host input "${dg.state.input}" (device_state fallback ${JSON.stringify(dg.state.fallback)}), notice "${dg.note}"`);
    const f4 = await flowing(h, 4000, "video with the fallback camera");
    ok(`the call goes on: A sent ${f4.sent}, B decoded ${f4.decoded} frames in 4 s, both Connected`);
    for (const w of ["A", "B"]) for (const id of ["call-report", "call-hide"]) if (!(await callShown(h, w, id))) throw new Error(`${w}-call: no #${id}`);
    ok("Report and Hide Author shown in both call windows");
    await h.screenshot("A-call", "devices-fallback");
    if ((await devicesSummary(h, "A")) !== goneSummary) throw new Error(`the choice did not stay saved: "${await devicesSummary(h, "A")}"`);
    ok("the unavailable choice stays saved (call window's choice and Settings summary unchanged) for when the devices come back");
    await hangUpClean(h, before, ok);
  } finally {
    devices.stop();
    r.devices = devices.report();
    save();
  }
  if (r.devices.hits.length) throw new Error(`capture or sound devices opened: ${JSON.stringify(r.devices.hits.slice(0, 5))}`);
  ok(`no /dev/video*, /dev/snd/*, /dev/media* opened (${r.devices.scans} scans, ${r.devices.fdsChecked} fds, ${r.devices.processes.length} processes)`);
  save();
  log(`call devices: ${r.checks.length} checks passed (${path.relative(process.cwd(), out)})`);
};
