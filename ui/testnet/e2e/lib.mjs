// Shared steps of the headless-harness e2e scripts (TASK-094 / TASK-093). Used by `--script` runs:
//   npm run app:testnet-headless -- --fresh --script ui/testnet/e2e/signin-alice.mjs
//   npm run app:testnet-headless -- --b --script ui/testnet/e2e/two-users.mjs
// Each step reads the page through the harness's page client (`h.page`) and acts with real pointer/keyboard input
// (`clickElement`, `h.type`, `h.key`). Not part of `npm test`: they need Linux, Xvfb and a testnet (the harness starts
// both). See README "Local testnet (developers)".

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
  const names = await until(`${w}: Mock Viso personas`, () =>
    p.eval(`location.href.includes(${js(keyOf(mock))}) && [...document.querySelectorAll("#personas .persona-name")].map((e) => e.textContent.trim())`)
  );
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
