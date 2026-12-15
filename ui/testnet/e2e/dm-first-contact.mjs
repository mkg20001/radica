// TASK-115 regression: a first direct message to someone nobody ever wrote to arrives live. Two apps on one testnet
// node, A signed in as Alice, B as Dave (testnet) (seeded, follows Alice, nobody writes to him in the seed), calls off on
// B so the TASK-088 call inbox poll cannot hide the bug. Dave has no inbox contract at sign-in, so nothing is subscribed;
// Alice's first DM creates it. B must show the message in its chat list, with an unread count, while the chat list stays
// open (the own-inbox poll re-reads it within 10 s and subscribes), without reopening anything.
//   npm run app:testnet-headless -- --fresh --b --no-fedlink --script ui/testnet/e2e/dm-first-contact.mjs
// On a reused testnet where this already ran, the Alice/Dave pair has messages: the script `skip`s (run with --fresh,
// or the ci:e2e sequence from e2e-signin).
import { callSwitches, ensureDm, log, openConversation, sendDm, setCallSwitches, showChats, signInViaMock, signedInName, skip, sleep, until, waitForDm } from "./lib.mjs";

const ALICE = "Alice (testnet)";
const DAVE = "Dave (testnet)";
// no digit runs in the message (the payment-card moderation confirm)
const TO_DAVE = "hello Dave, Alice here, welcome to the testnet";
// the own-inbox poll is 10 s; the read, the Subscribe and the dm/ read take a few seconds more on a busy node
const LIVE_MS = 45_000;

export default async (h) => {
  const wins = await h.windows();
  if (wins.A?.title !== "Radica (testnet)" || wins.B?.title !== "Radica (testnet B)") throw new Error(`window titles: ${JSON.stringify(wins)}`);

  const pa = await h.page("A");
  const pb = await h.page("B");
  await until("B connected to the node", () => pb.eval(`document.body.innerText.includes("Your node is online") && !document.body.innerText.includes("Connecting to Node")`), 60_000);

  await signInViaMock(h, "A", ALICE);
  // the pair must be unused: a conversation with Dave in A's list means an earlier run wrote (skip, not a failure)
  await showChats(h, "A");
  await sleep(3000); // the chat list fills from storage and the inbox
  const listed = await pa.eval(`[...document.querySelectorAll(".rm-conv-item")].some((e) => e.innerText.includes(${JSON.stringify(DAVE)}))`);
  if (listed) skip(h, `A (${ALICE}) already has a conversation with ${DAVE}: the pair is used up on this testnet (run with --fresh or the ci:e2e sequence from e2e-signin)`);

  await signInViaMock(h, "B", DAVE);
  const bSignedInAt = Date.now();
  const [a, b] = [await signedInName(h, "A"), await signedInName(h, "B")];
  if (a !== ALICE || b !== DAVE) throw new Error(`signed in as A=${a}, B=${b}`);
  log(`A = ${a}, B = ${b}`);

  // calls off on B: with calls on, the call inbox poll (TASK-088) would read the new inbox and hide the bug
  const sw = await callSwitches(h, "B");
  if (sw.webrtc || sw.libp2p) await setCallSwitches(h, "B", { webrtc: false, libp2p: false });
  const sw2 = await callSwitches(h, "B");
  if (sw2.webrtc || sw2.libp2p) throw new Error(`B: calls still on ${JSON.stringify(sw2)}`);
  log("B: calls off");
  // B waits on its chat list with its Notes open, so a new conversation with Alice is not the one being read (unread)
  if (!(await openConversation(h, "B", "Notes"))) throw new Error("B: no Notes in the chat list");
  const activity = () => pb.eval(`(() => { const b = document.getElementById("notif-badge"); return b && b.style.display !== "none" ? Number(b.textContent.trim()) || 0 : 0; })()`);

  const activityBefore = await activity();

  // A writes the first DM at least 5 s after B's sign-in (two-users.mjs: B's device key must have reached A)
  await ensureDm(h, "A", DAVE);
  const settle = 5000 - (Date.now() - bSignedInAt);
  if (settle > 0) await sleep(settle);
  await sendDm(h, "A", TO_DAVE);
  const sentAt = Date.now();
  log(`A wrote to Dave ${((sentAt - bSignedInAt) / 1000).toFixed(1)} s after B's sign-in`);

  const how = await waitForDm(h, "B", ALICE, TO_DAVE, { liveMs: LIVE_MS });
  const took = ((Date.now() - sentAt) / 1000).toFixed(1);
  await h.screenshot("B", "b-first-dm");
  if (how !== "live") throw new Error(`B: "${TO_DAVE}" did not arrive live within ${LIVE_MS / 1000} s (only ${how}, ${took} s after sending)`);
  log(`B got Alice's first message live ${took} s after it was sent`);

  // it shows through the normal chat list (the moderation-filtered path), as a conversation with Alice, unread
  const rowState = `(() => { const r = [...document.querySelectorAll(".rm-conv-item")].find((e) => e.innerText.includes(${JSON.stringify(ALICE)})); if (!r) return null; return { pill: r.querySelector(".rm-unread-pill")?.textContent?.trim() ?? null, active: r.classList.contains("active"), preview: r.innerText.includes(${JSON.stringify(TO_DAVE)}) }; })()`;
  const row = await until("B: Alice's conversation unread", async () => { const r = await pb.eval(rowState); return r?.pill ? r : null; }, 15_000).catch(async (e) => {
    throw new Error(`${e.message}; row ${JSON.stringify(await pb.eval(rowState))}, open conversation "${await pb.eval(`document.getElementById("rm-header-title")?.textContent?.trim() ?? ""`)}"`);
  });
  if (!row.preview) throw new Error(`B: Alice's row lacks the message preview`);
  // and as a notification: the Activity badge counts it
  const activityAfter = await until("B: Activity badge up", async () => { const n = await activity(); return n > activityBefore ? n : null; }, 15_000).catch(async () => {
    throw new Error(`B: Activity badge ${await activity()}, was ${activityBefore} before Alice's message`);
  });
  log(`B: chat list row for Alice, unread ${row.pill}, preview shown; Activity badge ${activityBefore} -> ${activityAfter}`);
};
