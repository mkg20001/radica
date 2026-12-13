// TASK-096 test-5: a libp2p **video** call between A (Alice) and B (Bob) on Linux, window video's first live run. The
// audio stays in each host's native engine (`RADICA_CALL_FAKE_AUDIO=1`: the debug build's fake microphone and speaker,
// the harness has no sound card by design); the video runs in each call window over its own rtc-node session, VP8 from
// WebKit's mock camera (the harness's media isolation: no real camera or sound device is ever opened). Checks:
//   - libp2p only on both (WebRTC off), the built-in rtc-node running on both; A presses Video call, B rings ("Incoming
//     video call"), Report / Hide Author in both windows, B accepts
//   - both windows "Connected", stage `data-media="video"`, no "Audio only", no video note
//   - `window.radicaCallStats()` on both: `sent` > 0 and `decoded` >= 40 within 10 s of Connected, each way; fps over
//     10 s; `#call-remote` plays (videoWidth > 0); the page's frame verdict reaches both windows, and the video is
//     unblurred where the image filter loads (the harness testnet lacks its heavy containers: there the verdict is the
//     fail-closed "could not check" one, recorded with the filter files' statuses)
//   - camera off on A keeps the call (both Connected, B still decodes: black frames), camera on again
//   - A's call window minimized: the fps B still decodes (a known limit of the timer-paced capture, note only)
//   - A hangs up: both call windows close, rtc-node's sessions/channels back to their pre-call values on both
//   - no `/dev/video*`, `/dev/snd/*`, `/dev/media*` opened by any process of the run (a `/proc/*/fd` scan every 100 ms)
// Results and timings in `call-video.json` in the run dir.
//   RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- --fresh --b --script ui/testnet/e2e/call-video.mjs
// `ci:e2e` runs it as the best-effort step `e2e-call-video` (with the fake audio set). rtc-node not running in time or no
// fake audio → `skip`; anything after that → a failure.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  callPage,
  callPress,
  callShown,
  callStats,
  callStatus,
  callText,
  debugModeOn,
  deviceMonitor,
  ensureDm,
  hangUp,
  loadBack,
  log,
  nodeLoad,
  openDm,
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

/** Frames each way within `FIRST_MS` of Connected (40 = 2 s of 20 fps video). */
const MIN_DECODED = 40;
const FIRST_MS = 10_000;
const FPS_MS = 10_000;
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** `w`'s call window's video state: stage, notes, the remote `<video>`, its blur. */
const videoState = async (h, w) =>
  (await callPage(h, w)).eval(`(() => {
    const $ = (id) => document.getElementById(id);
    const r = $("call-remote");
    return { media: $("call-stage").dataset.media, audioOnly: !$("call-audio-only").hidden,
      note: $("call-video-note").hidden ? null : $("call-video-note").textContent.trim(),
      remote: { width: r.videoWidth, height: r.videoHeight, playing: !!r.srcObject && !r.paused, blurred: r.classList.contains("call-blurred") },
      check: $("call-check").textContent.trim(), camera: !$("call-camera").hidden && $("call-camera").getAttribute("aria-pressed"),
      local: { width: $("call-local").videoWidth, height: $("call-local").videoHeight },
      debugVideo: $("call-debug-video-row").hidden ? null : $("call-debug-video").textContent.trim(),
      webcodecs: typeof VideoEncoder === "function" && typeof VideoDecoder === "function", trackProcessor: typeof MediaStreamTrackProcessor === "function" };
  })()`);

/** Stats of both windows. */
const bothStats = async (h) => ({ A: await callStats(h, "A"), B: await callStats(h, "B"), at: Date.now() });

/** Frames per second between two `bothStats` samples. */
const fps = (a, b) => {
  const dt = (b.at - a.at) / 1000;
  const r = (w, k) => Math.round((10 * ((b[w]?.[k] ?? 0) - (a[w]?.[k] ?? 0))) / dt) / 10;
  return { A: { sent: r("A", "sent"), decoded: r("A", "decoded") }, B: { sent: r("B", "sent"), decoded: r("B", "decoded") }, seconds: Math.round(dt * 10) / 10 };
};

/** xdotool on the harness's own Xvfb display (never the user's). */
const xdo = (h, ...args) =>
  new Promise((resolve, reject) =>
    execFile("xdotool", args, { env: { PATH: process.env.PATH, DISPLAY: `:${h.display}` }, timeout: 15_000, encoding: "utf8" }, (e, out, err) =>
      e ? reject(new Error(`xdotool ${args.join(" ")}: ${(err || e.message).trim()}`)) : resolve(out.trim()),
    ),
  );

export default async (h) => {
  if (process.env.RADICA_CALL_FAKE_AUDIO !== "1")
    skip(h, "RADICA_CALL_FAKE_AUDIO=1 is not set: the harness has no audio device, and the native libp2p engine needs the debug build's fake one");
  const r = { checks: [], notes: [], timings: {} };
  const out = path.join(h.paths.run, "call-video.json");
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
    await sendDm(h, "A", `call video: hello Bob ${stamp}`);
    await waitForDm(h, "B", "Alice (testnet)", `call video: hello Bob ${stamp}`);
    await ensureDm(h, "B", "Alice (testnet)");
    await sendDm(h, "B", `call video: hi Alice ${stamp}`);
    await waitForDm(h, "A", "Bob (testnet)", `call video: hi Alice ${stamp}`);
    log("DMs both ways");

    // libp2p only on both, the built-in rtc-node running on both; Debug mode for the windows' video counts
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

    // A video-calls B
    await ensureDm(h, "A", "Bob (testnet)");
    const pa = await h.page("A");
    if (!(await pa.eval(`!!document.getElementById("rm-btn-call-video")?.offsetParent`))) throw new Error("A: no Video call button in the chat with Bob");
    const t0 = Date.now();
    await pa.clickElement("#rm-btn-call-video");
    await h.waitForWindow("A-call", { timeoutMs: 30_000 });
    const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000);
    if (/microphone|camera|failed|error|cannot/i.test(aStatus)) throw new Error(`A-call: "${aStatus}"`);
    await h.waitForWindow("B-call", { timeoutMs: 120_000 });
    const bStatus = await until(`B-call: "Incoming video call"`, async () => {
      const s = await callStatus(h, "B");
      return /^Incoming/.test(s ?? "") && s;
    }, 30_000, 300);
    r.timings.ring = Date.now() - t0;
    if (bStatus !== "Incoming video call") throw new Error(`B-call rings as "${bStatus}": the invite is not a video one (A: ${JSON.stringify(await videoState(h, "A"))})`);
    ok(`B rings "${bStatus}" after ${secs(r.timings.ring)} (A: "${await callStatus(h, "A")}")`);
    for (const w of ["A", "B"])
      for (const id of ["call-report", "call-hide"]) if (!(await callShown(h, w, id))) throw new Error(`${w}-call: no #${id} while ringing`);
    ok("Report and Hide Author shown in both call windows while ringing");
    r.ringingA = await videoState(h, "A");
    if (r.ringingA.media !== "video" || r.ringingA.audioOnly) throw new Error(`A-call while ringing: ${JSON.stringify(r.ringingA)}`);
    await h.screenshot("B-call", "video-B-ringing");

    // B accepts: both Connected, video both ways
    const t1 = Date.now();
    await callPress(h, "B", "call-accept", async () => !/^Incoming/.test((await callStatus(h, "B")) ?? ""));
    const connected = await until("both call windows Connected", async () => {
      const [x, y] = [await callStatus(h, "A"), await callStatus(h, "B")];
      if (/failed|ended|declined|microphone|not available|cannot/i.test(`${x} ${y}`)) throw new Error(`call: A "${x}", B "${y}"`);
      return x === "Connected" && y === "Connected" && { a: x, b: y };
    }, 60_000, 500);
    r.timings.connect = Date.now() - t1;
    ok(`both Connected ${secs(r.timings.connect)} after Accept`);

    let last = null;
    const first = await until(`radicaCallStats: sent > 0 and decoded >= ${MIN_DECODED} each way within ${FIRST_MS / 1000} s`, async () => {
      last = await bothStats(h);
      const each = (w) => last[w] && last[w].sent > 0 && last[w].decoded >= MIN_DECODED;
      return each("A") && each("B") && last;
    }, FIRST_MS, 250).catch(async (e) => {
      r.stalled = { stats: last, A: await videoState(h, "A").catch(() => null), B: await videoState(h, "B").catch(() => null) };
      throw new Error(`${e.message}; A ${JSON.stringify(r.stalled.A)}, B ${JSON.stringify(r.stalled.B)}`);
    });
    r.timings.video = first.at - t1 - r.timings.connect;
    r.firstStats = first;
    ok(`video both ways ${secs(Math.max(0, r.timings.video))} after Connected: A sent ${first.A.sent}/decoded ${first.A.decoded}, B sent ${first.B.sent}/decoded ${first.B.decoded}`);

    for (const w of ["A", "B"]) {
      const s = await videoState(h, w);
      r[`state${w}`] = s;
      if (s.media !== "video" || s.audioOnly || s.note) throw new Error(`${w}-call: ${JSON.stringify(s)}`);
      if (!s.webcodecs || s.trackProcessor) note(`${w}-call: WebCodecs ${s.webcodecs}, MediaStreamTrackProcessor ${s.trackProcessor}`);
    }
    ok('both stages data-media="video", no "Audio only", no video note');
    const remote = await until("#call-remote plays on both", async () => {
      const s = { A: await videoState(h, "A"), B: await videoState(h, "B") };
      return s.A.remote.width > 0 && s.B.remote.width > 0 && s;
    }, 10_000, 500);
    ok(`#call-remote plays: A ${remote.A.remote.width}x${remote.A.remote.height}, B ${remote.B.remote.width}x${remote.B.remote.height} (local preview A ${remote.A.local.width}x${remote.A.local.height})`);
    // moderation layer 1: the page checks frames of the window-video stream (every 3 s) and its verdict reaches the
    // window. Unblurred when the filter clears them; the harness testnet does not publish the filter's heavy containers
    // (radica-filter / radica-litert), so there the verdict is the fail-closed one and the video stays blurred
    const tb = Date.now();
    const verdict = await until("the page's frame verdict in both windows", async () => {
      const s = { A: await videoState(h, "A"), B: await videoState(h, "B") };
      const told = (x) => !x.remote.blurred || (x.check && x.check !== "Blurred until checked on this device");
      return told(s.A) && told(s.B) && s;
    }, 30_000, 500).catch(async (e) => {
      throw new Error(`${e.message}; A check "${await callText(h, "A", "call-check")}", B check "${await callText(h, "B", "call-check")}"`);
    });
    r.timings.verdict = Date.now() - tb;
    const unblurred = await until("remote video unblurred on both", async () => {
      const s = { A: await videoState(h, "A"), B: await videoState(h, "B") };
      return !s.A.remote.blurred && !s.B.remote.blurred && s;
    }, 15_000, 500).catch(() => null);
    if (unblurred) ok(`remote video unblurred on both (${secs(Date.now() - tb)} after it played)`);
    else {
      const FAIL_CLOSED = "Blurred: the on-device filter could not check this video";
      const now = { A: await videoState(h, "A"), B: await videoState(h, "B") };
      if (now.A.check !== FAIL_CLOSED || now.B.check !== FAIL_CLOSED) throw new Error(`remote video still blurred: A "${now.A.check}", B "${now.B.check}"`);
      // why: the filter's files as the page asked for them, and what the node answers for them
      const pa2 = await h.page("A");
      await pa2.eval(`(window.__e2eFilter = null, (async () => {
        const urls = [...new Set(performance.getEntriesByType("resource").map((e) => e.name).filter((u) => /moderation\\//.test(u)))];
        const got = [];
        for (const u of urls.slice(0, 4)) got.push([u.replace(/^.*\\/contract\\/web\\//, ""), await fetch(u, { method: "HEAD" }).then((x) => x.status, (e) => String(e))]);
        window.__e2eFilter = got;
      })(), 0)`);
      r.filter = await until("A: filter file statuses", () => pa2.eval(`window.__e2eFilter`), 20_000, 500).catch((e) => e.message);
      note(`remote video stays blurred: the page's verdict came back for window-video frames (${secs(r.timings.verdict)}), fail-closed "${FAIL_CLOSED}" in both windows; the filter's files on the harness testnet: ${JSON.stringify(r.filter)}`);
    }
    ok(`moderation layer 1: the page's frame verdict reached both windows ${secs(r.timings.verdict)} after the video played`);
    for (const w of ["A", "B"])
      for (const id of ["call-report", "call-hide"]) if (!(await callShown(h, w, id))) throw new Error(`${w}-call: no #${id} during the call`);
    ok("Report and Hide Author shown in both call windows during the call");
    const dbg = { A: (await videoState(h, "A")).debugVideo, B: (await videoState(h, "B")).debugVideo };
    if (dbg.A && dbg.B) ok(`Debug panels: A "Video: ${dbg.A}", B "Video: ${dbg.B}"`);
    else note(`Debug panel video row: A ${JSON.stringify(dbg.A)}, B ${JSON.stringify(dbg.B)}`);
    await h.screenshot("A-call", "video-A-connected");
    await h.screenshot("B-call", "video-B-connected");
    await h.screenshot("screen", "video-connected");

    // fps over 10 s, and rtc-node's load while the call is up (the window's own session on each side)
    const s0 = await bothStats(h);
    await sleep(FPS_MS);
    const s1 = await bothStats(h);
    r.fps = fps(s0, s1);
    ok(`fps over ${r.fps.seconds} s: A sends ${r.fps.A.sent}, decodes ${r.fps.A.decoded}; B sends ${r.fps.B.sent}, decodes ${r.fps.B.decoded}; key requests A ${s1.A.keyRequests}, B ${s1.B.keyRequests}`);
    r.during = { A: await nodeLoad(h, "A"), B: await nodeLoad(h, "B") };
    for (const w of ["A", "B"])
      if (!(r.during[w]?.sessions > before[w].sessions && r.during[w]?.channels > before[w].channels))
        throw new Error(`${w}: rtc-node shows no call sessions/channels during the call: ${JSON.stringify(r.during[w])} (before ${JSON.stringify(before[w])})`);
    ok(`rtc-node during the call (native engine's and window's sessions): A ${r.during.A.sessions}/${r.during.A.channels}, B ${r.during.B.sessions}/${r.during.B.channels} (before ${before.A.sessions}/${before.A.channels}, ${before.B.sessions}/${before.B.channels})`);

    // camera off on A: the call goes on, black frames still go out and B still decodes
    await callPress(h, "A", "call-camera", async () => (await callPage(h, "A")).eval(`document.getElementById("call-camera").getAttribute("aria-pressed") === "true"`));
    const c0 = await bothStats(h);
    await sleep(4000);
    const c1 = await bothStats(h);
    const [ca, cb] = [await callStatus(h, "A"), await callStatus(h, "B")];
    if (ca !== "Connected" || cb !== "Connected") throw new Error(`camera off: A "${ca}", B "${cb}"`);
    r.cameraOff = fps(c0, c1);
    if (r.cameraOff.B.decoded <= 0) throw new Error(`camera off: B decodes nothing from A (${JSON.stringify(r.cameraOff)})`);
    ok(`camera off on A keeps the call: both Connected, A sends ${r.cameraOff.A.sent} fps, B decodes ${r.cameraOff.B.decoded} fps`);
    await h.screenshot("B-call", "video-B-camera-off");
    await callPress(h, "A", "call-camera", async () => (await callPage(h, "A")).eval(`document.getElementById("call-camera").getAttribute("aria-pressed") === "false"`));
    ok("camera on again");

    // known limit: A's call window hidden (minimized, else unmapped: Xvfb has no window manager) throttles its capture
    try {
      const wid = (await h.windows())["A-call"]?.id;
      if (!wid) throw new Error("no A-call window id");
      await xdo(h, "windowminimize", wid).catch(() => {});
      await sleep(500);
      let how = "minimized";
      if ((await h.windows())["A-call"]) {
        how = "unmapped (no window manager to minimize it)";
        await xdo(h, "windowunmap", "--sync", wid);
      }
      const m0 = await bothStats(h);
      await sleep(FPS_MS);
      const m1 = await bothStats(h);
      await xdo(h, "windowmap", "--sync", wid);
      await h.waitForWindow("A-call", { timeoutMs: 10_000 });
      r.hidden = { how, ...fps(m0, m1) };
      note(`A's call window ${how}: A sends ${r.hidden.A.sent} fps, B decodes ${r.hidden.B.decoded} fps (visible: ${r.fps.A.sent} / ${r.fps.B.decoded})`);
    } catch (e) {
      note(`A's call window hidden: not measured (${e.message})`);
    }
    if ((await callStatus(h, "A")) !== "Connected" || (await callStatus(h, "B")) !== "Connected") throw new Error("the call dropped after the hidden-window measurement");
    await sleep(1000);

    // A hangs up: both windows close, rtc-node back to its load before the call
    r.timings.hangup = await hangUp(h, "A");
    await until("both call windows closed", async () => {
      const w = await h.windows();
      return !w["A-call"] && !w["B-call"];
    }, 20_000, 500);
    ok(`hung up in ${secs(r.timings.hangup)}: both call windows closed`);
    for (const w of ["A", "B"]) {
      const now = await loadBack(h, w, before[w]);
      ok(`${w}: rtc-node sessions/channels ${now.sessions}/${now.channels} as before the call`);
    }
  } finally {
    devices.stop();
    r.devices = devices.report();
    save();
  }
  if (r.devices.hits.length) throw new Error(`capture or sound devices opened: ${JSON.stringify(r.devices.hits.slice(0, 5))}`);
  ok(`no /dev/video*, /dev/snd/*, /dev/media* opened (${r.devices.scans} scans, ${r.devices.fdsChecked} fds, ${r.devices.processes.length} processes)`);
  save();
  log(`call video: ${r.checks.length} checks passed (${path.relative(process.cwd(), out)})`);
};
