// TASK-095 test-6: the call matrix of WebRTC and libp2p side by side, A (Alice) calls B (Bob) on one harness testnet.
// Linux: WebRTC is the Rust engine and libp2p the native engine, both voice only and both in the host process, so the
// apps need the debug build's fake audio device (`RADICA_CALL_FAKE_AUDIO=1`: a silent microphone, a discarding speaker;
// the harness has no sound card by design). Cases, each must ring, connect, hang up cleanly and leave nothing behind:
//   both-both       both switches on both sides           → libp2p chosen; Debug mode: each call window's "Me"/"Peer" are
//                                                            the two nodes' PeerIds (Debug view "Peer id"), confirmed,
//                                                            and the Debug view's Current call says the same
//   webrtc-to-both  A WebRTC only → B both                → WebRTC
//   both-to-webrtc  A both → B WebRTC only                → WebRTC; A's losing libp2p leg is gone while the call is up
//   enable-libp2p   A libp2p only → B WebRTC only         → B's window asks "Enable libp2p and answer" (privacy note,
//                                                            Report / Hide Author shown), the click connects over
//                                                            libp2p and B's libp2p switch is on afterwards
// "Nothing behind": both call windows closed, the Debug view's Current call gone, rtc-node's sessions and channels back
// to what they were before the call. The transport is read from both call windows' debug panels and both Debug views'
// Current call. A check that does not stop the call (a debug panel missing) is recorded and the cases go on; the script
// then fails at the end with every such problem (`call-matrix.json` in the run dir has the results and timings).
//   RADICA_CALL_FAKE_AUDIO=1 npm run app:testnet-headless -- --fresh --b --script ui/testnet/e2e/call-matrix.mjs
//   RADICA_E2E_MATRIX=both-both,enable-libp2p …   only these cases (default: all, in the order above)
// `ci:e2e` runs it as the best-effort step `e2e-call-matrix` (with the fake audio set). rtc-node not running in time (its
// download refused or no network) or no fake audio → `skip`; anything after that → a failure.
import fs from "node:fs";
import path from "node:path";
import {
  callPage,
  callPress,
  callShown,
  callStatus,
  callSwitches,
  callText,
  closeDebug,
  debugModeOn,
  debugRows,
  ensureDm,
  hangUp,
  log,
  openDebug,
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

const BOTH = { webrtc: true, libp2p: true };
const WEBRTC = { webrtc: true, libp2p: false };
const LIBP2P = { webrtc: false, libp2p: true };
const NAME = { webrtc: "WebRTC", libp2p: "libp2p" };

export const CASES = [
  { id: "both-both", title: "both ↔ both", a: BOTH, b: BOTH, expect: "libp2p", debug: true },
  { id: "webrtc-to-both", title: "WebRTC-only A → both B", a: WEBRTC, b: BOTH, expect: "webrtc" },
  { id: "both-to-webrtc", title: "both A → WebRTC-only B", a: BOTH, b: WEBRTC, expect: "webrtc", loserGone: "A" },
  { id: "enable-libp2p", title: "libp2p-only A → WebRTC-only B (enable prompt)", a: LIBP2P, b: WEBRTC, expect: "libp2p", enable: "libp2p" },
];

const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));

/** rtc-node's sessions and channels of `w` (Debug view), null where it has none (its node is not running). The view
 *  draws before the host's first status answer: wait up to `ms` for a running node's rows. */
async function nodeLoad(h, w, ms = 12_000) {
  const p = await openDebug(h, w);
  let rows = {};
  try {
    await until(`${w}: rtc-node rows`, async () => {
      rows = await debugRows(p, "debug-rtc-dl");
      return rows.State === "running" && rows.Sessions !== undefined && /^12D3/.test(rows["Peer id"] ?? "");
    }, ms, 1000);
  } catch {}
  await closeDebug(h, w);
  return rows.State === "running" ? { sessions: num(rows.Sessions), channels: num(rows.Channels), peer: rows["Peer id"] } : null;
}

/** The Debug view's Current call of `w` (`{}` when hidden: no call) and its Calls rows. */
async function debugCall(h, w) {
  const p = await openDebug(h, w);
  // the view refreshes every 4 s while open: give it one round
  await sleep(4500);
  const shown = await p.eval(`!document.getElementById("debug-call-section").hidden`);
  const call = shown ? await debugRows(p, "debug-call-dl") : {};
  const calls = await debugRows(p, "debug-calls-dl");
  await closeDebug(h, w);
  return { shown, call, calls };
}

/** The call window's debug panel of `w`: `{ shown, transport, me, peer, confirmed }`. */
const callDebug = async (h, w) =>
  (await callPage(h, w)).eval(`(() => {
    const t = (id) => document.getElementById(id);
    const row = (id) => !t(id + "-row")?.hidden;
    return { shown: !t("call-debug").hidden, transport: t("call-debug-transport").textContent.trim(),
      me: row("call-debug-me") ? t("call-debug-me").textContent.trim() : null,
      peer: row("call-debug-peer") ? t("call-debug-peer").textContent.trim() : null,
      confirmed: !t("call-debug-confirmed").hidden };
  })()`);

/** Wait until rtc-node's load of `w` is back to `before` (sessions and channels), up to `ms`. */
async function loadBack(h, w, before, ms = 30_000) {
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

async function runCase(h, c) {
  const r = { id: c.id, title: c.title, expect: c.expect, timings: {}, checks: [], problems: [] };
  const ok = (what) => {
    r.checks.push(what);
    log(`  ✓ ${what}`);
  };
  /** A failed check that leaves the call usable: recorded, the case goes on, the script fails at the end. */
  const problem = (what) => {
    r.problems.push(what);
    log(`  ✗ ${what}`);
  };
  log(`== ${c.title}`);
  await setCallSwitches(h, "A", c.a);
  await setCallSwitches(h, "B", c.b);
  // the node of every libp2p side must run before the call (a running node is what the switch keeps up, TASK-092)
  const before = {};
  for (const w of ["A", "B"]) {
    if (!c[w.toLowerCase()].libp2p) continue;
    await rtcRunning(h, w);
    before[w] = await nodeLoad(h, w);
  }
  if (c.enable) {
    const b = await nodeLoad(h, "B", 6000).catch(() => null);
    if (b) throw new Error(`B: rtc-node runs with libp2p calls off (${JSON.stringify(b)})`);
    ok("B's rtc-node is not running before the prompt (libp2p off)");
  }

  // A calls B
  await ensureDm(h, "A", "Bob (testnet)");
  const pa = await h.page("A");
  const t0 = Date.now();
  await pa.clickElement("#rm-btn-call-audio");
  await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000);
  if (/microphone|camera|failed|error|cannot/i.test(aStatus)) throw new Error(`A-call: "${aStatus}"`);
  await h.waitForWindow("B-call", { timeoutMs: 120_000 });
  const ringing = c.enable ? `Alice (testnet) is calling you with ${NAME[c.enable]}` : "Incoming voice call";
  const bStatus = await until(`B-call: "${ringing}"`, async () => {
    const s = await callStatus(h, "B");
    return s === ringing && s;
  }, 30_000, 300).catch(async (e) => {
    throw new Error(`${e.message}; B-call says "${await callStatus(h, "B").catch(() => "?")}"`);
  });
  r.timings.ring = Date.now() - t0;
  log(`  B rings after ${secs(r.timings.ring)}: "${bStatus}" (A: "${await callStatus(h, "A")}")`);
  // layer 3 of moderation, in the dual caller's window and in the callee's prompt alike
  for (const w of ["A", "B"])
    for (const id of ["call-report", "call-hide"]) if (!(await callShown(h, w, id))) throw new Error(`${w}-call: no #${id} while ringing`);
  ok("Report and Hide Author shown in both call windows while ringing");
  await h.screenshot("B-call", `${c.id}-B-ringing`);

  let button = "call-accept";
  if (c.enable) {
    button = "call-enable";
    const label = await callText(h, "B", "call-enable");
    const note = await callText(h, "B", "call-enable-note");
    if (label !== `Enable ${NAME[c.enable]} and answer`) throw new Error(`B-call: enable button reads "${label}"`);
    if (!/sees your IP address/.test(note ?? "") || (c.enable === "libp2p" && !/rtc-node/.test(note))) throw new Error(`B-call: enable note "${note}"`);
    if (await callShown(h, "B", "call-accept")) throw new Error("B-call: Accept shown next to the enable prompt");
    if (!(await callShown(h, "B", "call-decline"))) throw new Error("B-call: no Decline on the enable prompt");
    ok(`B's prompt: "${label}" + privacy note, Decline, no Accept`);
  }
  const t1 = Date.now();
  await callPress(h, "B", button, async () => (await callStatus(h, "B")) !== ringing);
  const connected = await until("both call windows Connected", async () => {
    const [a, b] = [await callStatus(h, "A"), await callStatus(h, "B")];
    if (/failed|ended|declined|microphone|not available|cannot/i.test(`${a} ${b}`)) throw new Error(`call: A "${a}", B "${b}"`);
    return a === "Connected" && b === "Connected" && { a, b };
  }, c.enable ? 300_000 : 60_000, 500);
  r.timings.connect = Date.now() - t1;
  log(`  connected ${secs(r.timings.connect)} after ${button}: A "${connected.a}", B "${connected.b}"`);

  // the transport chosen, from each call window's debug panel (Debug mode is on on both) and each Debug view
  const dbg = {};
  for (const w of ["A", "B"]) {
    dbg[w] = await until(`${w}-call debug panel`, async () => {
      const d = await callDebug(h, w);
      return d.shown && d.transport !== "not chosen yet" && (c.expect !== "libp2p" || d.confirmed) && d;
    }, 15_000, 500).catch(async () => callDebug(h, w));
    if (!dbg[w].shown) problem(`${w}-call: no debug panel in a connected ${NAME[c.expect]} call with Debug mode on`);
    else if (dbg[w].transport !== NAME[c.expect]) throw new Error(`${w}-call: debug panel transport ${dbg[w].transport}, expected ${NAME[c.expect]}`);
    else ok(`${w}-call debug panel: transport ${dbg[w].transport}`);
  }
  if (c.expect !== "libp2p")
    for (const w of ["A", "B"]) if (dbg[w].me || dbg[w].peer) throw new Error(`${w}-call: PeerIds shown in a WebRTC call: ${JSON.stringify(dbg[w])}`);
  r.debugPanels = dbg;
  await h.screenshot("A-call", `${c.id}-A-connected`);
  await h.screenshot("B-call", `${c.id}-B-connected`);
  await h.screenshot("screen", `${c.id}-connected`);

  const node = c.expect === "libp2p" ? { A: await nodeLoad(h, "A"), B: await nodeLoad(h, "B") } : null;
  if (node) {
    if (!node.A?.peer || !node.B?.peer) throw new Error(`no node PeerId: ${JSON.stringify(node)}`);
    r.peerIds = { A: node.A.peer, B: node.B.peer };
    for (const [w, other] of [["A", "B"], ["B", "A"]]) {
      if (!dbg[w].shown) continue;
      if (dbg[w].me !== node[w].peer || dbg[w].peer !== node[other].peer || !dbg[w].confirmed)
        throw new Error(`${w}-call debug panel ${JSON.stringify(dbg[w])} vs nodes A ${node.A.peer}, B ${node.B.peer}`);
      ok(`${w}-call debug panel: Me=${node[w].peer.slice(0, 16)}… Peer=${node[other].peer.slice(0, 16)}… (confirmed)`);
    }
  }
  for (const [w, other] of [["A", "B"], ["B", "A"]]) {
    const d = await debugCall(h, w);
    if (!d.shown) throw new Error(`${w}: Debug view has no Current call during the call`);
    const want = node
      ? { Transport: "libp2p", "My PeerId": r.peerIds[w], "Peer's PeerId": `${r.peerIds[other]} (confirmed)` }
      : { Transport: "WebRTC", "My PeerId": "none", "Peer's PeerId": "none" };
    for (const [k, v] of Object.entries(want)) if (d.call[k] !== v) throw new Error(`${w}: Debug view Current call ${k} "${d.call[k]}", expected "${v}"`);
    const dir = w === "A" ? "outgoing" : "incoming";
    if (d.call.With !== `${w === "A" ? "Bob" : "Alice"} (testnet) (${dir}, connected)`) throw new Error(`${w}: Debug view Current call With "${d.call.With}"`);
    r[`debugView${w}`] = d.call;
  }
  r.transport = c.expect;
  ok(`Debug view Current call on both sides: ${NAME[c.expect]}${node ? ", both PeerIds (confirmed)" : ", no PeerIds"}`);
  if (c.debug) {
    await openDebug(h, "A");
    await sleep(4500);
    await h.screenshot("A", `${c.id}-A-debug-view`);
    await closeDebug(h, "A");
  }
  if (c.loserGone) {
    // the losing libp2p leg of a dual caller: its rtc-node session is gone while the WebRTC call is up
    const w = c.loserGone;
    await loadBack(h, w, before[w], 20_000);
    ok(`${w}: losing libp2p leg torn down during the call (rtc-node sessions/channels ${before[w].sessions}/${before[w].channels})`);
    if ((await callStatus(h, "A")) !== "Connected" || (await callStatus(h, "B")) !== "Connected") throw new Error("the call dropped with the losing leg");
  }
  await sleep(2000);

  r.timings.hangup = await hangUp(h, "A");
  log(`  hung up in ${secs(r.timings.hangup)}`);
  // nothing behind: no call window, no Current call, rtc-node back to its load before the call
  const wins = await h.windows();
  await until("both call windows closed", async () => {
    const w = await h.windows();
    return !w["A-call"] && !w["B-call"];
  }, 20_000, 500).catch(() => {
    throw new Error(`call windows still open after hang up: ${Object.keys(wins).join(", ")}`);
  });
  for (const w of ["A", "B"]) {
    const d = await debugCall(h, w);
    if (d.shown) throw new Error(`${w}: Debug view still shows a Current call after hang up: ${JSON.stringify(d.call)}`);
    r[`calls${w}`] = d.calls;
  }
  ok("both call windows closed, no Current call in either Debug view");
  for (const w of ["A", "B"]) {
    if (!before[w]) continue;
    const now = await loadBack(h, w, before[w]);
    ok(`${w}: rtc-node sessions/channels ${now.sessions}/${now.channels} as before the call`);
  }
  if (c.enable) {
    const sw = await callSwitches(h, "B");
    if (!sw[c.enable]) throw new Error(`B: #calls-${c.enable}-toggle is off after "Enable ${NAME[c.enable]} and answer"`);
    if (r.callsB["libp2p calls"] !== "on") throw new Error(`B: Debug view says libp2p calls "${r.callsB["libp2p calls"]}"`);
    ok(`B's libp2p switch stays on (#calls-libp2p-toggle checked, Debug view "libp2p calls: on")`);
    const b = await nodeLoad(h, "B");
    if (!b) throw new Error("B: rtc-node not running after enabling libp2p");
    ok(`B's rtc-node keeps running (sessions/channels ${b.sessions}/${b.channels})`);
  }
  return r;
}

export default async (h) => {
  if (process.env.RADICA_CALL_FAKE_AUDIO !== "1")
    skip(h, "RADICA_CALL_FAKE_AUDIO=1 is not set: the harness has no audio device, and the Rust call engines need the debug build's fake one");
  const only = (process.env.RADICA_E2E_MATRIX ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const cases = only.length ? CASES.filter((c) => only.includes(c.id)) : CASES;
  if (!cases.length) throw new Error(`RADICA_E2E_MATRIX names no case (cases: ${CASES.map((c) => c.id).join(", ")})`);

  const wins = await h.windows();
  if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);
  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 90_000);
  await signInViaMock(h, "A", "Alice (testnet)");
  await signInViaMock(h, "B", "Bob (testnet)");
  const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
  if (a !== "Alice (testnet)" || b !== "Bob (testnet)") throw new Error(`signed in as A=${a}, B=${b}`);
  log(`A = ${a}, B = ${b}`);

  // only people you have written to can ring you: a DM each way (the first one after B's keys reached A)
  const stamp = new Date().toISOString().slice(11, 19);
  await sleep(5000);
  await openDm(h, "A", "Bob (testnet)");
  await sendDm(h, "A", `call matrix: hello Bob ${stamp}`);
  await waitForDm(h, "B", "Alice (testnet)", `call matrix: hello Bob ${stamp}`);
  await ensureDm(h, "B", "Alice (testnet)");
  await sendDm(h, "B", `call matrix: hi Alice ${stamp}`);
  await waitForDm(h, "A", "Bob (testnet)", `call matrix: hi Alice ${stamp}`);
  log("DMs both ways");
  for (const w of ["A", "B"]) await debugModeOn(h, w);

  const results = [];
  const problems = [];
  const out = path.join(h.paths.run, "call-matrix.json");
  const save = () => fs.writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
  for (const c of cases) {
    const t0 = Date.now();
    try {
      const r = await runCase(h, c);
      r.ms = Date.now() - t0;
      results.push(r);
      problems.push(...r.problems.map((p) => `${c.title}: ${p}`));
      log(`== ${c.title}: ${r.problems.length ? `${r.problems.length} problem(s)` : "passed"} in ${secs(r.ms)} (ring ${secs(r.timings.ring)}, connect ${secs(r.timings.connect)}, hang up ${secs(r.timings.hangup)})`);
    } catch (e) {
      results.push({ id: c.id, title: c.title, failed: e.message, ms: Date.now() - t0 });
      save();
      await h.screenshot("screen", `${c.id}-failed`).catch(() => {});
      throw new Error(`${c.title}: ${e.message}`);
    } finally {
      save();
    }
  }
  if (problems.length) throw new Error(`call matrix: every call connected and ended cleanly, but ${problems.length} check(s) failed: ${problems.join("; ")}`);
  log(`call matrix: ${results.length}/${cases.length} cases passed (${path.relative(process.cwd(), out)})`);
};
