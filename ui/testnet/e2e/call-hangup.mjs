// TASK-103 test-4: every way a libp2p video call ends releases both call windows' rtc-node sessions promptly (Window
// release: the host tells a window with its `open` `op:"end"` and closes it on `ev:"released"`, at most `CLOSE_GRACE`
// 1 s later). Runs on Linux through the headless harness with the debug build's fake native audio
// (`RADICA_CALL_FAKE_AUDIO=1`) and WebKit's mock camera: no real camera or sound device is ever opened. Rounds:
//   - 10× A video-calls B, B accepts, both Connected with frames decoded both ways, then A hangs up (B is the remote side,
//     the case TASK-099's tester saw leak a session on B for 30 s+)
//   - 3× the same with B hanging up (A remote)
//   - 2× A calls and B declines (A's ringing window video, opened at once by a caller, must go too)
// Each round: both call windows closed ≤ 2 s after the click (`CLOSED_MS`), and both sides' rtc-node sessions/channels
// back to their values before any call ≤ 5 s after the click (`BACK_MS`). Each window's `op:"end"` and `released`, as far
// as they can be seen before the window goes, are recorded (diagnostics, not checked: the window is destroyed right
// after `released`). A failure names the round and the side; the rounds go on while the app recovers, so one run gives
// every round's numbers. No `/dev/video*`, `/dev/snd/*`, `/dev/media*` opened by any process of the run.
// Per-round timings and counts in `call-hangup.json` in the run dir.
//   RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- run --fresh --b --port 7718 --script ui/testnet/e2e/call-hangup.mjs
// `ci:e2e` runs it as the best-effort step `e2e-call-hangup` (with the fake audio set). rtc-node not running in time or
// no fake audio → `skip`; anything after that → a failure. `RADICA_E2E_HANGUP_ROUNDS=a,b,d` overrides the round counts
// (A hangs up, B hangs up, B declines; default 10,3,2).
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { titlePattern, windowTitle } from "../../scripts/harness-lib.mjs";
import {
  callPage,
  callPress,
  callShown,
  callStats,
  callStatus,
  closeSettings,
  debugModeOn,
  deviceMonitor,
  ensureDm,
  log,
  nodeLoad,
  openDeviceSetupWindow,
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

/** Both call windows must be gone this long after the click. */
const CLOSED_MS = 2000;
/** Both sides' rtc-node sessions/channels must be back this long after the click. */
const BACK_MS = 5000;
/** How long a round waits for a late window or session before it gives up on the app recovering. */
const RECOVER_MS = 45_000;
/** Frames decoded each way before the hang-up (video really flowing over both window sessions). */
const MIN_DECODED = 10;
const secs = (ms) => (ms === null || ms === undefined ? "–" : `${(ms / 1000).toFixed(2)} s`);
const same = (a, b) => !!a && !!b && a.sessions === b.sessions && a.channels === b.channels;
const other = (w) => (w === "A" ? "B" : "A");

function roundPlan() {
  const raw = process.env.RADICA_E2E_HANGUP_ROUNDS;
  const [a, b, d] = raw ? raw.split(",").map((x) => Math.max(0, Number(x) || 0)) : [10, 3, 2];
  return [
    ...Array.from({ length: a }, () => ({ by: "A", kind: "hangup" })),
    ...Array.from({ length: b }, () => ({ by: "B", kind: "hangup" })),
    ...Array.from({ length: d }, () => ({ by: "B", kind: "decline" })),
  ];
}

/** Key in a call window's `localStorage` where `watchRelease` keeps its trace: the window is destroyed right after its
 *  `released`, often before the inspector reads it again, so the next call window of the same app reads it back. */
const TRACE = "__e2eRelease";

/** Wraps `w`'s call window's host bridge both ways for round `n`: when the host's `op:"end"` came in, when the window
 *  posted `ev:"released"`, and every status line change (window clock, the same machine's). Kept in the page
 *  (`window.__e2eRel`) and in `localStorage[TRACE]`. Returns which directions could be wrapped. */
const watchRelease = async (h, w, n) =>
  (await callPage(h, w)).eval(`(() => {
    if (window.__e2eRel) return { again: true };
    const r = (window.__e2eRel = { endAt: null, releasedAt: null });
    const trace = (k) => { try { const l = JSON.parse(localStorage.getItem(${JSON.stringify(TRACE)}) || "[]"); l.push({ round: ${n}, k, at: Date.now() });
      localStorage.setItem(${JSON.stringify(TRACE)}, JSON.stringify(l.slice(-40))); } catch {} };
    // wry freezes window.ipc and calls window.webkit.messageHandlers.ipc.postMessage through it: wrap the handler
    const seenPost = (m) => { const ev = /"ev":"([a-z_]+)"/.exec(String(m).slice(0, 200))?.[1];
      if (ev === "released") r.releasedAt ??= Date.now(); if (ev && ev !== "frame" && ev !== "stats") trace("ev:" + ev); };
    let posts = false;
    try {
      const hd = window.webkit?.messageHandlers?.ipc;
      if (hd) { const orig = hd.postMessage.bind(hd); const wrapped = (m) => { seenPost(m); return orig(m); };
        try { hd.postMessage = wrapped; } catch {}
        if (window.webkit.messageHandlers.ipc.postMessage !== wrapped) { try { Object.defineProperty(hd, "postMessage", { value: wrapped, configurable: true, writable: true }); } catch {} }
        posts = window.webkit.messageHandlers.ipc.postMessage === wrapped; }
    } catch {}
    const rc = window.radicaCall;
    if (typeof rc === "function") window.radicaCall = (m) => { if (m && m.op === "end") r.endAt ??= Date.now(); if (m && m.op && m.op !== "verdict") trace("op:" + m.op + (m.op === "state" ? " " + m.state : "")); return rc(m); };
    const st = document.getElementById("call-status");
    if (st) new MutationObserver(() => trace("status:" + st.textContent.trim())).observe(st, { childList: true, characterData: true, subtree: true });
    trace("watch");
    return { posts, ops: typeof rc === "function" };
  })()`);

/** The trace a previous call window of `w`'s app left (`watchRelease`), cleared after reading. */
const readTrace = async (h, w) =>
  (await callPage(h, w)).eval(`(() => { try { const l = JSON.parse(localStorage.getItem(${JSON.stringify(TRACE)}) || "[]"); localStorage.removeItem(${JSON.stringify(TRACE)}); return l; } catch (e) { return { error: String(e) }; } })()`);

/** A round's trace entries as `{ side: [ "+ms k", … ] }` relative to its click. */
function traceOf(round, traces) {
  const outOf = {};
  for (const w of ["A", "B"]) {
    const l = Array.isArray(traces[w]) ? traces[w].filter((e) => e.round === round.round) : [];
    outOf[w] = l.map((e) => `${round.t0 ? e.at - round.t0 : e.at}ms ${e.k}`);
  }
  return outOf;
}

/** From a round's trace and window close times: per side, when `op:"end"` came in, when `released` was posted (when the
 *  window got to record it), and how the window went: `released` (closed well before `CLOSE_GRACE`, 1 s, after its
 *  `op:"end"`), `grace` (closed ≥ 1 s after it: the host's deadline), or `unknown` (no `op:"end"` recorded). */
function releaseOf(round) {
  const res = {};
  for (const w of ["A", "B"]) {
    const l = round.trace?.[w] ?? [];
    const at = (k) => {
      const e = l.find((x) => x.endsWith(` ${k}`));
      return e ? Number.parseInt(e, 10) : null;
    };
    const endMs = at("op:end");
    const releasedMs = at("ev:released");
    const closedMs = round.closedMs?.[w] ?? null;
    const via = endMs === null || closedMs === null ? "unknown" : closedMs - endMs >= 1000 ? "grace" : "released";
    res[w] = { endMs, releasedMs, closedMs, via };
  }
  return res;
}

/** Reads the traces the windows of `rounds` left (only rounds without one), into each round's `trace` and `release`. */
async function collectTraces(h, rounds, traces) {
  for (const x of rounds) {
    if (x.trace) continue;
    x.trace = traceOf(x, traces);
    x.release = releaseOf(x);
    log(`round ${x.round} windows: A ${x.release.A.via} (op:end ${secs(x.release.A.endMs)}, closed ${secs(x.release.A.closedMs)}), B ${x.release.B.via} (op:end ${secs(x.release.B.endMs)}, closed ${secs(x.release.B.closedMs)})`);
  }
}

/** Polls the already-connected call window client `c` every 40 ms until it stops answering: the last status and what
 *  `watchRelease` saw, relative to `t0`. */
async function followWindow(c, t0) {
  const seen = { status: null, endMs: null, releasedMs: null, lastSeenMs: null };
  let misses = 0;
  while (misses < 3 && Date.now() - t0 < RECOVER_MS) {
    try {
      const s = await c.eval(`({ status: document.getElementById("call-status")?.textContent?.trim() ?? null, rel: window.__e2eRel ?? null })`, { timeoutMs: 400 });
      seen.status = s.status;
      if (s.rel?.endAt) seen.endMs = s.rel.endAt - t0;
      if (s.rel?.releasedAt) seen.releasedMs = s.rel.releasedAt - t0;
      seen.lastSeenMs = Date.now() - t0;
      misses = 0;
    } catch {
      misses++;
    }
    await sleep(40);
  }
  return seen;
}

/** Whether `w`'s call window is mapped on the harness's own Xvfb display (never the user's): `xdotool search` for its
 *  exact title. Only its output counts: a window destroyed during the search makes xdotool print X errors (the harness's
 *  `h.windows()` then reports every window as missing). */
const callWindowShown = (h, w) =>
  new Promise((resolve) =>
    execFile("xdotool", ["search", "--onlyvisible", "--name", titlePattern(windowTitle({ instance: w, call: true }))],
      { env: { PATH: process.env.PATH, DISPLAY: `:${h.display}` }, timeout: 5000, encoding: "utf8" },
      (_e, out) => resolve(/\d/.test(out ?? "")),
    ),
  );

/** Ms after `t0` at which each call window was gone (polled every 50 ms; gone = not found twice in a row, the first of
 *  those counts), up to `RECOVER_MS`; null when still there. */
async function windowsGone(h, t0) {
  const gone = { A: null, B: null };
  const firstMiss = { A: null, B: null };
  while ((gone.A === null || gone.B === null) && Date.now() - t0 < RECOVER_MS) {
    await Promise.all(
      ["A", "B"].filter((w) => gone[w] === null).map(async (w) => {
        const shown = await callWindowShown(h, w);
        const at = Date.now() - t0;
        if (shown) firstMiss[w] = null;
        else if (firstMiss[w] === null) firstMiss[w] = at;
        else gone[w] = firstMiss[w];
      }),
    );
    if (gone.A === null || gone.B === null) await sleep(50);
  }
  return gone;
}

/** Samples `w`'s rtc-node load (fast polling) until it equals `before`: `{ backMs, sampleMs, now, samples }`, the ms after
 *  `t0` at which the matching sample returned, and when it was asked for. Gives up after `RECOVER_MS`. */
async function loadBackAfter(h, w, before, t0) {
  const samples = [];
  let now = null;
  while (Date.now() - t0 < RECOVER_MS) {
    const asked = Date.now() - t0;
    now = await nodeLoad(h, w, 4000, 150).catch(() => null);
    const at = Date.now() - t0;
    samples.push({ askedMs: asked, ms: at, sessions: now?.sessions ?? null, channels: now?.channels ?? null });
    if (same(now, before)) return { backMs: at, sampleMs: asked, now, samples };
    await sleep(100);
  }
  return { backMs: null, sampleMs: null, now, samples };
}

/** A presses Video call in the chat with Bob; both windows open, B rings "Incoming video call". Returns the ring ms. */
async function ring(h) {
  await ensureDm(h, "A", "Bob (testnet)");
  const pa = await h.page("A");
  const t = Date.now();
  await pa.clickElement("#rm-btn-call-video");
  await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000, 200);
  if (/microphone|camera|failed|error|cannot/i.test(aStatus)) throw new Error(`A-call: "${aStatus}"`);
  await h.waitForWindow("B-call", { timeoutMs: 120_000 });
  const bStatus = await until(`B-call: "Incoming video call"`, async () => {
    const s = await callStatus(h, "B");
    return /^Incoming/.test(s ?? "") && s;
  }, 30_000, 200);
  if (bStatus !== "Incoming video call") throw new Error(`B-call rings as "${bStatus}"`);
  return Date.now() - t;
}

export default async (h) => {
  if (process.env.RADICA_CALL_FAKE_AUDIO !== "1")
    skip(h, "RADICA_CALL_FAKE_AUDIO=1 is not set: the harness has no audio device, and the native libp2p engine needs the debug build's fake one");
  const plan = roundPlan();
  const r = { limits: { closedMs: CLOSED_MS, backMs: BACK_MS, minDecoded: MIN_DECODED }, plan: plan.map((p) => `${p.by} ${p.kind}`), before: null, rounds: [], failures: [], checks: [], notes: [] };
  const out = path.join(h.paths.run, "call-hangup.json");
  const save = () => fs.writeFileSync(out, JSON.stringify(r, null, 2) + "\n");
  const ok = (what) => {
    r.checks.push(what);
    log(`  ✓ ${what}`);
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
    await sendDm(h, "A", `call hangup: hello Bob ${stamp}`);
    await waitForDm(h, "B", "Alice (testnet)", `call hangup: hello Bob ${stamp}`);
    await ensureDm(h, "B", "Alice (testnet)");
    await sendDm(h, "B", `call hangup: hi Alice ${stamp}`);
    await waitForDm(h, "A", "Bob (testnet)", `call hangup: hi Alice ${stamp}`);
    log("DMs both ways");

    // libp2p only on both, the built-in rtc-node running; Debug mode for the window's video counts and rtc-node's load
    for (const w of ["A", "B"]) {
      await setCallSwitches(h, w, { webrtc: false, libp2p: true });
      await debugModeOn(h, w);
    }
    const before = {};
    for (const w of ["A", "B"]) {
      await rtcRunning(h, w);
      before[w] = await nodeLoad(h, w);
      if (!before[w]) throw new Error(`${w}: no rtc-node load in the Debug view`);
    }
    r.before = { A: { sessions: before.A.sessions, channels: before.A.channels }, B: { sessions: before.B.sessions, channels: before.B.channels } };
    ok(`libp2p only on both, rtc-node running (sessions/channels before any call: A ${before.A.sessions}/${before.A.channels}, B ${before.B.sessions}/${before.B.channels})`);
    save();

    for (let i = 0; i < plan.length; i++) {
      const { by, kind } = plan[i];
      const n = i + 1;
      const label = `round ${n} (${kind === "decline" ? "B declines" : `${by} hangs up`})`;
      const round = { round: n, by, kind, ringMs: null, connectMs: null, decoded: null, during: null, closedMs: null, backMs: null, load: null, window: null, failures: [] };
      r.rounds.push(round);
      const fail = (side, what) => {
        const m = `${label}: ${side}: ${what}`;
        round.failures.push(m);
        r.failures.push(m);
        log(`  ✗ ${m}`);
      };
      log(`---- ${label} ----`);
      // the round starts from no call window and the load of before
      const start = await h.windows();
      if (start["A-call"] || start["B-call"]) throw new Error(`${label}: a call window is still open before the call (${Object.keys(start).join(", ")})`);

      round.ringMs = await ring(h);
      // what the previous round's windows recorded until they were destroyed (their op:end, released, status lines)
      const traces = { A: await readTrace(h, "A").catch((e) => ({ error: e.message })), B: await readTrace(h, "B").catch((e) => ({ error: e.message })) };
      await collectTraces(h, r.rounds.slice(0, -1), traces);
      save();
      if (kind === "decline") {
        // A's window video opens its session at once while ringing (a caller), the one a decline must release
        round.during = { A: await nodeLoad(h, "A", 6000, 150) };
        if (!(round.during.A?.sessions > before.A.sessions)) {
          r.notes.push(`${label}: A's rtc-node shows no extra session while ringing: ${JSON.stringify(round.during.A)}`);
          log(`  · ${r.notes.at(-1)}`);
        }
      }
      let clickId;
      if (kind === "hangup") {
        const t1 = Date.now();
        await callPress(h, "B", "call-accept", async () => !/^Incoming/.test((await callStatus(h, "B")) ?? ""));
        await until("both call windows Connected", async () => {
          const [x, y] = [await callStatus(h, "A"), await callStatus(h, "B")];
          if (/failed|ended|declined|microphone|not available|cannot/i.test(`${x} ${y}`)) throw new Error(`${label}: call: A "${x}", B "${y}"`);
          return x === "Connected" && y === "Connected";
        }, 60_000, 250);
        round.connectMs = Date.now() - t1;
        let last = null;
        await until(`${label}: decoded >= ${MIN_DECODED} each way`, async () => {
          last = { A: await callStats(h, "A"), B: await callStats(h, "B") };
          return [last.A, last.B].every((s) => s && s.sent > 0 && s.decoded >= MIN_DECODED);
        }, 20_000, 250).catch((e) => {
          throw new Error(`${e.message}; stats ${JSON.stringify(last)}`);
        });
        round.decoded = { A: last.A.decoded, B: last.B.decoded, sentA: last.A.sent, sentB: last.B.sent };
        if (n === 1 || (by === "B" && i > 0 && plan[i - 1].by === "A")) {
          round.during = { A: await nodeLoad(h, "A", 6000, 150), B: await nodeLoad(h, "B", 6000, 150) };
          for (const w of ["A", "B"])
            if (!(round.during[w]?.sessions > before[w].sessions)) fail(w, `no call session in rtc-node during the call: ${JSON.stringify(round.during[w])}`);
          await h.screenshot("screen", `hangup-r${n}-connected`);
        }
        clickId = "call-hangup";
      } else {
        for (const id of ["call-report", "call-hide"]) if (!(await callShown(h, "B", id))) fail("B", `no #${id} while ringing`);
        clickId = "call-decline";
      }

      // the click that ends the call; both windows followed until they are gone
      const clients = { A: await callPage(h, "A"), B: await callPage(h, "B") };
      round.watch = { A: await watchRelease(h, "A", n).catch(() => false), B: await watchRelease(h, "B", n).catch(() => false) };
      if (!(await callShown(h, by, clickId))) throw new Error(`${label}: ${by}-call: no visible #${clickId} (status "${await callStatus(h, by)}")`);
      const t0 = Date.now();
      round.t0 = t0;
      await clients[by].clickElement(`#${clickId}`);
      round.clickMs = Date.now() - t0;
      const [gone, follow] = await Promise.all([windowsGone(h, t0), Promise.all([followWindow(clients.A, t0), followWindow(clients.B, t0)])]);
      round.closedMs = gone;
      round.window = { A: follow[0], B: follow[1] };
      for (const w of ["A", "B"]) {
        if (gone[w] === null) fail(w, `call window still open ${RECOVER_MS / 1000} s after the click`);
        else if (gone[w] > CLOSED_MS) fail(w, `call window closed ${secs(gone[w])} after the click (limit ${secs(CLOSED_MS)})`);
      }
      if (gone.A === null || gone.B === null) {
        await h.screenshot("screen", `hangup-r${n}-window-left`).catch(() => {});
        save();
        throw new Error(r.failures.at(-1));
      }

      // rtc-node's load back to before on both sides, sampled in parallel
      const [la, lb] = await Promise.all([loadBackAfter(h, "A", before.A, t0), loadBackAfter(h, "B", before.B, t0)]);
      round.backMs = { A: la.backMs, B: lb.backMs };
      round.backAskedMs = { A: la.sampleMs, B: lb.sampleMs };
      round.load = { A: la.now && { sessions: la.now.sessions, channels: la.now.channels }, B: lb.now && { sessions: lb.now.sessions, channels: lb.now.channels } };
      round.samples = { A: la.samples, B: lb.samples };
      for (const [w, l] of [["A", la], ["B", lb]]) {
        if (l.backMs === null) fail(w, `rtc-node sessions/channels not back to ${before[w].sessions}/${before[w].channels} within ${RECOVER_MS / 1000} s (now ${JSON.stringify(round.load[w])})`);
        else if (l.backMs > BACK_MS) fail(w, `rtc-node sessions/channels back to ${before[w].sessions}/${before[w].channels} only ${secs(l.backMs)} after the click (limit ${secs(BACK_MS)}; samples ${JSON.stringify(l.samples.slice(-4))})`);
      }
      const remote = kind === "decline" ? "A" : other(by);
      log(
        `${label}: windows closed A ${secs(gone.A)}, B ${secs(gone.B)}; rtc-node back A ${secs(la.backMs)}, B ${secs(lb.backMs)}; ` +
          `${remote} is the remote side` +
          (round.decoded ? `; decoded A ${round.decoded.A}, B ${round.decoded.B}` : ""),
      );
      if (!round.failures.length) ok(`${label}: both windows closed ≤ ${secs(Math.max(gone.A, gone.B))}, rtc-node back on both ≤ ${secs(Math.max(la.backMs, lb.backMs))}`);
      else await h.screenshot("screen", `hangup-r${n}-failed`).catch(() => {});
      save();
      await sleep(1000);
    }

    // the last round's traces: read back through each app's device setup window (Settings → Choose…, then Cancel)
    try {
      const traces = {};
      for (const w of ["A", "B"]) {
        await openDeviceSetupWindow(h, w);
        traces[w] = await readTrace(h, w);
        await callPress(h, w, "call-setup-cancel", async () => !(await callWindowShown(h, w)));
        await closeSettings(h, w);
      }
      await collectTraces(h, r.rounds, traces);
    } catch (e) {
      r.notes.push(`last round's window traces not read: ${e.message}`);
      log(`  · ${r.notes.at(-1)}`);
    }

    // a summary per kind of round
    const stat = (xs) => (xs.length ? { min: Math.min(...xs), max: Math.max(...xs), median: [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)] } : null);
    r.summary = {};
    for (const key of ["A hangup", "B hangup", "B decline"]) {
      const rs = r.rounds.filter((x) => `${x.by} ${x.kind}` === key);
      if (!rs.length) continue;
      r.summary[key] = {
        rounds: rs.length,
        passed: rs.filter((x) => !x.failures.length).length,
        closedMs: stat(rs.flatMap((x) => [x.closedMs?.A, x.closedMs?.B]).filter((v) => typeof v === "number")),
        backMs: stat(rs.flatMap((x) => [x.backMs?.A, x.backMs?.B]).filter((v) => typeof v === "number")),
        // how each window went (see releaseOf): every one should be "released", none "grace"
        via: rs.flatMap((x) => ["A", "B"].map((w) => x.release?.[w]?.via ?? "unknown")).reduce((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {}),
        remoteOpEndToClosedMs: stat(rs.map((x) => x.release?.[x.kind === "decline" ? "A" : other(x.by)]).filter((v) => v && v.endMs !== null && v.closedMs !== null).map((v) => v.closedMs - v.endMs)),
      };
    }
  } finally {
    devices.stop();
    r.devices = devices.report();
    save();
  }
  if (r.devices.hits.length) throw new Error(`capture or sound devices opened: ${JSON.stringify(r.devices.hits.slice(0, 5))}`);
  ok(`no /dev/video*, /dev/snd/*, /dev/media* opened (${r.devices.scans} scans, ${r.devices.fdsChecked} fds, ${r.devices.processes.length} processes)`);
  save();
  if (r.failures.length) throw new Error(`${r.failures.length} failure(s): ${r.failures.join(" | ")}`);
  log(`call hangup: ${r.rounds.length} rounds passed (${path.relative(process.cwd(), out)})`);
};
