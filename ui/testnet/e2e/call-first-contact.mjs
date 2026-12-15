// TASK-113 regression: a call to someone who never wrote back says why it cannot ring. Two apps on one testnet node,
// A signed in as Alice, B as Carol (testnet) (the seed has no DM between them; Carol follows Alice, so each finds the
// other). A writes to Carol, Carol stays silent; A presses Voice call: a dialog warns "<name> hasn't written to you yet,
// so the call can't ring. Ask them to reply first." with **Call anyway** / **Cancel**. Cancel starts nothing; Call
// anyway calls, Carol never rings (her side drops the invite, TASK-084 "May ring me"), and after the ring timeout A's
// toast says the same reason. Then Carol writes to Alice, A calls again: no warning, Carol rings, Accept connects both,
// A hangs up. B goes back to Bob in any later step (`signInViaMock` switches persona).
//   npm run app:testnet-headless -- --fresh --b --no-fedlink --script ui/testnet/e2e/call-first-contact.mjs
// On a reused testnet where this already ran, the Alice/Carol pair has messages: the script `skip`s (run with --fresh,
// or the ci:e2e sequence from e2e-signin). rtc-node not running in time → `skip` like e2e-call.
import { callStatus, ensureDm, libp2pCallsReady, log, ringAndConnect, sendDm, showChats, signInViaMock, signedInName, skip, sleep, until, waitForDm } from "./lib.mjs";

const ALICE = "Alice (testnet)";
const CAROL = "Carol (testnet)";
// no digit runs in the messages (the payment-card moderation confirm)
const TO_CAROL = "hello Carol, Alice here, are you around";
const TO_ALICE = "hi Alice, Carol here, call me now";
const WARNING = `${CAROL} hasn't written to you yet, so the call can't ring. Ask them to reply first.`;
const RING_TIMEOUT_MS = 60_000; // calls.ts RING_TIMEOUT_MS

const dialogOpen = `[...document.querySelectorAll(".app-dialog")].find((d) => d.offsetParent)`;
const dialogText = `(${dialogOpen})?.querySelector(".app-dialog-message")?.textContent?.trim() ?? null`;
const dialogButton = (attr) => `(${dialogOpen})?.querySelector("[${attr}]")`;

/** The harness's window list; a window closing while it is read (xdotool's BadWindow) is retried. */
async function windows(h) {
  for (let i = 0; ; i++) {
    try {
      return await h.windows();
    } catch (e) {
      if (i >= 5 || !/BadWindow/.test(String(e?.message ?? e))) throw e;
      await sleep(300);
    }
  }
}

/** A presses Voice call in the open DM with Carol. */
async function pressCall(h) {
  await ensureDm(h, "A", CAROL);
  const p = await h.page("A");
  await until("A: Voice call button", () => p.eval(`!!document.getElementById("rm-btn-call-audio")?.offsetParent`), 20_000);
  await p.clickElement("#rm-btn-call-audio");
}

/** A's dialog: its message and button labels once one shows within `ms`, else null. */
async function waitDialog(h, ms) {
  const p = await h.page("A");
  return until("A: call warning dialog", () =>
    p.eval(`(() => { const d = ${dialogOpen}; if (!d) return null; return { text: ${dialogText}, ok: ${dialogButton("data-dialog-ok")}?.textContent?.trim() ?? null, cancel: ${dialogButton("data-dialog-cancel")}?.textContent?.trim() ?? null }; })()`), ms, 200).catch(() => null);
}

async function pressDialog(h, attr) {
  const p = await h.page("A");
  await p.eval(`(() => { const b = ${dialogButton(attr)}; b.setAttribute("data-e2e-target", ""); })()`);
  try {
    await p.clickElement("[data-e2e-target]");
  } finally {
    await p.eval(`document.querySelectorAll("[data-e2e-target]").forEach((e) => e.removeAttribute("data-e2e-target"))`).catch(() => {});
  }
  await until(`A: dialog closed after ${attr}`, async () => !(await p.eval(`!!${dialogOpen}`)), 5000, 200);
}

export default async (h) => {
  const wins = await h.windows();
  if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);

  const pa = await h.page("A");
  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 60_000);

  await signInViaMock(h, "A", ALICE);
  // the pair must be unused: a conversation with Carol in A's list means an earlier run wrote (skip, not a failure)
  await showChats(h, "A");
  await sleep(3000); // the chat list fills from storage and the inbox
  const listed = await pa.eval(`[...document.querySelectorAll(".rm-conv-item")].some((e) => e.innerText.includes(${JSON.stringify(CAROL)}))`);
  if (listed) skip(h, `A (${ALICE}) already has a conversation with ${CAROL}: the pair is used up on this testnet (run with --fresh or the ci:e2e sequence from e2e-signin)`);

  await signInViaMock(h, "B", CAROL);
  const bSignedInAt = Date.now();
  const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
  if (a !== ALICE || b !== CAROL) throw new Error(`signed in as A=${a}, B=${b}`);
  log(`A = ${a}, B = ${b}`);

  // calls on first: Carol's call inbox poll (every 10 s with calls on) also reads Alice's first message. Without it the
  // seeded Carol has no inbox contract yet, so the subscription made at sign-in never fires and a first DM only shows
  // after a reload (a live-DM bug outside TASK-113, reported with it)
  await libp2pCallsReady(h);

  // A writes to Carol (the first DM at least 5 s after B's sign-in, two-users.mjs); Carol gets it live and stays silent
  await ensureDm(h, "A", CAROL);
  const settle = 5000 - (Date.now() - bSignedInAt);
  if (settle > 0) await sleep(settle);
  await sendDm(h, "A", TO_CAROL);
  log(`A wrote to Carol ${((Date.now() - bSignedInAt) / 1000).toFixed(1)} s after B's sign-in`);
  const how = await waitForDm(h, "B", ALICE, TO_CAROL);
  if (how !== "live") throw new Error(`B: "${TO_CAROL}" did not arrive live (only ${how})`);
  log("B got Alice's message live; Carol stays silent");

  // 1. the warning, exact text and labels
  await pressCall(h);
  const d1 = await waitDialog(h, 10_000);
  if (!d1) {
    const win = (await windows(h))["A-call"] ? `A-call opened ("${await callStatus(h, "A").catch(() => "?")}")` : "no call window";
    throw new Error(`A: no warning dialog within 10 s after Voice call to ${CAROL} (${win})`);
  }
  await h.screenshot("A", "a-unheard-warning");
  if (d1.text !== WARNING) throw new Error(`A: warning text ${JSON.stringify(d1.text)}, expected ${JSON.stringify(WARNING)}`);
  if (d1.ok !== "Call anyway" || d1.cancel !== "Cancel") throw new Error(`A: dialog buttons ${JSON.stringify([d1.ok, d1.cancel])}`);
  log(`A: warning "${d1.text}" [${d1.ok}] [${d1.cancel}]`);

  // 2. Cancel starts nothing
  await pressDialog(h, "data-dialog-cancel");
  await sleep(5000);
  if ((await windows(h))["A-call"]) throw new Error("A: a call window opened after Cancel");
  log("A: Cancel → no call window within 5 s");

  // 3. Call anyway: A calls, Carol never rings, the ring timeout says why
  await pressCall(h);
  const d2 = await waitDialog(h, 10_000);
  if (d2?.text !== WARNING) throw new Error(`A: second warning ${JSON.stringify(d2)}`);
  await pressDialog(h, "data-dialog-ok");
  await h.waitForWindow("A-call", { timeoutMs: 30_000 });
  const aStatus = await until("A-call: status", () => callStatus(h, "A"), 10_000);
  if (!/^Calling/.test(aStatus)) throw new Error(`A-call: "${aStatus}", expected "Calling…"`);
  log(`A: Call anyway → A-call "${aStatus}"`);
  const t0 = Date.now();
  await h.screenshot("screen", "unheard-calling");
  let reason = null;
  while (Date.now() - t0 < RING_TIMEOUT_MS + 30_000) {
    if ((await windows(h))["B-call"]) throw new Error(`B rang after ${((Date.now() - t0) / 1000).toFixed(1)} s, though Carol never wrote`);
    reason = await pa.eval(`(() => { const t = document.getElementById("toast-status")?.innerText ?? ""; return t.includes(${JSON.stringify(WARNING)}) ? t.trim() : null; })()`).catch(() => null);
    if (reason) break;
    await sleep(250);
  }
  if (!reason) throw new Error(`A: no toast "${WARNING}" within ${(RING_TIMEOUT_MS + 30_000) / 1000} s of calling`);
  log(`A: toast after ${((Date.now() - t0) / 1000).toFixed(1)} s: "${WARNING}" (B never rang)`);
  await h.screenshot("A", "a-unheard-timeout-toast");
  await until("A-call ends or closes", async () => !(await windows(h))["A-call"] || /ended/i.test((await callStatus(h, "A").catch(() => "ended")) ?? "ended"), 15_000, 500);
  if ((await windows(h))["B-call"]) throw new Error("B rang (a B-call window) after the timeout");
  log("A-call ended; B never rang");

  // 4. Carol writes to Alice; A gets it live; A calls again: no warning, Carol rings, Accept, A hangs up
  await ensureDm(h, "B", ALICE);
  await sendDm(h, "B", TO_ALICE);
  const how2 = await waitForDm(h, "A", CAROL, TO_ALICE);
  if (how2 !== "live") throw new Error(`A: "${TO_ALICE}" did not arrive live (only ${how2})`);
  log("A got Carol's reply live");
  await ensureDm(h, "A", CAROL);
  await until("A: Carol's reply in the open conversation", () => pa.eval(`document.body.innerText.includes(${JSON.stringify(TO_ALICE)})`), 20_000);
  // ringAndConnect presses Voice call; a warning would block the call window, so watch for one alongside it
  let warned = null;
  const watch = (async () => {
    const end = Date.now() + 5000;
    while (Date.now() < end && !warned) {
      warned = await pa.eval(dialogText).catch(() => null);
      await sleep(200);
    }
  })();
  const call = ringAndConnect(h, { bPeer: CAROL, aPeer: ALICE });
  await watch;
  if (warned) {
    await call.catch(() => {});
    throw new Error(`A: warning dialog after Carol wrote: "${warned}"`);
  }
  log("A: no warning within 5 s of calling Carol after her reply");
  await call;
  log("Carol rang, Accept connected both, A hung up");
};
