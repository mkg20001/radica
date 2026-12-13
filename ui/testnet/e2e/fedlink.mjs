// TASK-098 test-5: follow a GoToSocial account from Radica through a local fedlink bridge (the testnet fediverse).
// A signs in as Alice (Mock Viso), opens Identity → Fediverse, claims `@alice…@radica.localhost:<bridge>`, follows gerda
// on the testnet GoToSocial; gerda posts (GTS API) and the post shows in Alice's feed as a fediverse card with Report
// and Hide author; Alice likes it and replies, both seen on GoToSocial (notifications, status context); Hide author
// removes the card. Skips (best-effort step) when the runner could not start the bridge or GoToSocial.
//   npm run app:testnet-headless -- --fedlink --script ui/testnet/e2e/fedlink.mjs    (inside nix develop .#e2e-fedlink)
// Never the production bridge: the build points at the local one (status.json `bridge.domain`, `localhost:<port>`).
import { clickWhere, log, signInViaMock, signedInName, skip, sleep, until } from "./lib.mjs";
import { gtsApi, notifications, postStatus, readToken, statusContext, followers } from "../fedlink/gts.mjs";

const js = (v) => JSON.stringify(v);
const T0 = Date.now();
const secs = () => `${((Date.now() - T0) / 1000).toFixed(0)} s`;
/** How long the bridge may take for a round trip through the node (claim, follow accepted, a post reaching the inbox). */
const BRIDGE_MS = Number(process.env.RADICA_E2E_FEDLINK_MS) || 5 * 60_000;

/** Visible text of an element by id (Radica's frame), or null. */
const textOf = (p, id) => p.eval(`document.getElementById(${js(id)})?.textContent?.trim() ?? null`);

/** Open Identity → Fediverse in A with real clicks: the rail's Identity button (behind "More" on a short window), else
 *  Settings → "Open the Fediverse tab". */
async function openFediverseTab(h, p) {
  const shown = () => p.eval(`(() => { const e = document.getElementById("identity-panel-fediverse"); return !!e && !e.hidden && !!e.offsetParent; })()`);
  if (await shown()) return;
  const visible = (id) => p.eval(`!!document.getElementById(${js(id)})?.offsetParent && document.getElementById(${js(id)}).getBoundingClientRect().height > 0`);
  await until("A: Identity → Fediverse", async () => {
    if (await shown()) return true;
    if (await visible("identity-tab-fediverse")) {
      await p.clickElement("#identity-tab-fediverse");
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

/** Type `text` into the field `pick` (a JS expression returning it) with real key events, then wait until the field
 *  holds all of it: xdotool returns before WebKit has handled every key, so clicking a button right after `type` would
 *  act on a half-typed value. */
async function typeInto(h, p, pick, text) {
  await until(`A: focus for "${text}"`, async () => {
    await clickWhere(h, "A", pick).catch(() => {});
    return p.eval(`document.activeElement === (${pick})`);
  }, 15_000, 300);
  await h.type("A", text);
  await until(`A: typed "${text}"`, () => p.eval(`(${pick})?.value === ${js(text)}`), 20_000, 200);
}

/** Press `pick` (a JS expression) until `done()` holds: the feed rebuilds a card when its signature changes (the
 *  "1m ago" label, a like coming back from the outbox), which can replace the element between marking and clicking it. */
async function pressUntil(h, p, what, pick, done, ms = 30_000) {
  await until(what, async () => {
    if (await done()) return true;
    await clickWhere(h, "A", pick).catch(() => {});
    await sleep(700);
    return done();
  }, ms, 300);
}

/** The feed card whose text includes `text` (a JS expression for `clickWhere`). */
const cardWith = (text) => `[...document.querySelectorAll(".fedi-card")].find((c) => c.querySelector(".fedi-text")?.textContent.includes(${js(text)}))`;

export default async (h) => {
  // ---- the testnet fediverse must be up (best-effort: tools, resolver, clover pins are the runner's business) ----
  const st = await until("fedlink status.json", () => h.fedlinkStatus(), 120_000).catch(() => null);
  if (!st) skip(h, "the runner wrote no fedlink status.json (was the harness started with --fedlink?)");
  if (!st.ok) skip(h, `testnet fediverse off: ${st.reason}`);
  const { bridge, gts, gerda } = st;
  if (!/^localhost:\d+$/.test(bridge.domain) || /freenet-fedlink\.com/.test(JSON.stringify(st))) throw new Error(`not a local bridge: ${js(bridge)}`);
  log(`bridge ${bridge.domain} (key ${bridge.key.slice(0, 8)}…), GoToSocial ${gts.url}, gerda ${gerda.handle}; mirrored: ${(bridge.mirrored ?? []).join(", ")}`);
  const token = readToken(gerda.tokenFile);
  if (!token) throw new Error(`no GoToSocial token in ${gerda.tokenFile}`);
  const api = gtsApi(gts.url, token);

  // ---- 1. Alice signs in, opens Identity → Fediverse: the local bridge is connected ----
  await signInViaMock(h, "A", "Alice (testnet)");
  if ((await signedInName(h, "A")) !== "Alice (testnet)") throw new Error("A is not Alice");
  const p = await h.page("A");
  await openFediverseTab(h, p);
  const domainShown = await textOf(p, "fedi-bridge-domain");
  log(`Fediverse tab: bridge shown as "${domainShown}"`);
  if (!String(domainShown).includes(bridge.domain)) throw new Error(`the tab names bridge "${domainShown}", not ${bridge.domain}`);
  const connState = await until("A: bridge connected", async () => {
    const s = await p.eval(`document.getElementById("fedi-bridge-status")?.dataset.state`);
    if (s === "unsupported" || s === "unreachable") throw new Error(`bridge ${s}: ${await textOf(p, "fedi-claim-status")}`);
    return s === "connected" && s;
  }, 120_000, 1000);
  log(`bridge ${connState} after ${secs()}`);
  await h.screenshot("A", "fedi-1-tab-connected");

  // ---- 2. claim the mirrored account ----
  const handleRe = /^@alice[^@\s]*@radica\.localhost:\d+$/;
  let handle = await textOf(p, "fedi-handle-val");
  if (!handleRe.test(handle ?? "")) {
    await until("A: Claim enabled", () => p.eval(`!document.getElementById("fedi-claim-btn").disabled`), 60_000, 1000);
    const tClaim = Date.now();
    await p.clickElement("#fedi-claim-btn");
    await h.screenshot("A", "fedi-2-claim-sent");
    handle = await until("A: handle claimed", async () => {
      const t = await textOf(p, "fedi-handle-val");
      const status = await p.eval(`(() => { const e = document.getElementById("fedi-claim-status"); return e?.dataset.tone === "error" ? e.textContent.trim() : null; })()`);
      if (status && !/pending|waiting/i.test(status)) throw new Error(`claim refused: ${status}`);
      return handleRe.test(t ?? "") && t;
    }, BRIDGE_MS, 2000);
    log(`claimed ${handle} in ${((Date.now() - tClaim) / 1000).toFixed(1)} s`);
  } else log(`already claimed: ${handle}`);
  if (!handle.endsWith(`@radica.localhost:${bridge.ports.bridge}`)) throw new Error(`handle ${handle} is not on the local bridge ${bridge.ports.bridge}`);
  await h.screenshot("A", "fedi-3-claimed");

  // ---- 3. follow gerda (privacy note confirmed once) ----
  const target = `gerda@localhost:${gts.port}`;
  const followingRow = `[...document.querySelectorAll("#fedi-following-list .fedi-account-row")].find((r) => { const t = r.textContent.toLowerCase(); return t.includes(${js(`gerda@localhost:${gts.port}`)}) || t.includes(${js(gerda.url?.toLowerCase() ?? "\0")}) || t.includes(${js(`localhost:${gts.port}/users/gerda`)}); })`;
  if (!(await p.eval(`!!${followingRow}`))) {
    await until("A: follow box enabled", () => p.eval(`!document.getElementById("fedi-follow-input").disabled`), 60_000, 1000);
    await typeInto(h, p, `document.getElementById("fedi-follow-input")`, target);
    await p.clickElement("#fedi-follow-btn");
    const dialog = await until("A: privacy confirm or follow sent", () =>
      p.eval(`document.querySelector(".app-dialog-ok") ? "dialog" : document.getElementById("fedi-follow-input").value === "" ? "sent" : null`), 20_000, 300);
    if (dialog === "dialog") {
      const msg = await p.eval(`document.querySelector(".app-dialog-message")?.textContent ?? ""`);
      if (!/publishes your fediverse handle/.test(msg)) throw new Error(`unexpected dialog: ${msg}`);
      await h.screenshot("A", "fedi-4-privacy-confirm");
      await p.clickElement(".app-dialog-ok");
    }
    const err = await until("A: follow written", async () => {
      const e = await p.eval(`(() => { const e = document.getElementById("fedi-follow-error"); return e && !e.hidden ? e.textContent.trim() : null; })()`);
      if (e) return { error: e };
      return (await p.eval(`!!${followingRow}`)) && { ok: true };
    }, 60_000, 500);
    if (err.error) throw new Error(`follow refused: ${err.error}`);
    log(`follow for ${target} written (${secs()})`);
  }
  const tFollow = Date.now();
  const accepted = await until("A: gerda followed (accepted)", async () => {
    const accountErr = await p.eval(`(() => { const e = document.getElementById("fedi-account-error"); return e && !e.hidden ? e.textContent.trim() : null; })()`);
    if (accountErr) throw new Error(`bridge: ${accountErr}`);
    const state = await p.eval(`${followingRow}?.querySelector(".fedi-account-state")?.textContent?.trim() ?? null`);
    return state === "Following" && state;
  }, BRIDGE_MS, 2000);
  const gerdaFollowers = await followers(api, gerda.id);
  const aliceOnGts = gerdaFollowers.find((a) => /^alice/i.test(a.username) && String(a.acct).includes("radica.localhost"));
  if (!aliceOnGts) throw new Error(`GoToSocial does not list Alice among gerda's followers: ${gerdaFollowers.map((a) => a.acct).join(", ")}`);
  log(`Following gerda: ${accepted} after ${((Date.now() - tFollow) / 1000).toFixed(1)} s; GTS lists follower ${aliceOnGts.acct}`);
  await h.screenshot("A", "fedi-5-following-gerda");

  // ---- 4. gerda posts; the post shows as a fediverse card in Alice's feed ----
  const stamp = new Date().toISOString().slice(11, 19);
  const text = `Hello Radica from GoToSocial ${stamp} #fedlinktest`;
  const status = await postStatus(api, text);
  log(`gerda posted ${status.id} (${status.uri})`);
  await p.clickElement("#rail-home-btn").catch(() => p.eval(`document.getElementById("rail-home-btn")?.click()`));
  const tPost = Date.now();
  let refreshed = 0;
  await until("A: gerda's post as a fediverse card", async () => {
    if (await p.eval(`!!${cardWith(text)}`)) return true;
    // the client polls every 60 s; nudge it with Refresh in the Fediverse tab every 90 s
    if (Date.now() - tPost > (refreshed + 1) * 90_000) {
      refreshed++;
      await openFediverseTab(h, p);
      await p.clickElement("#fedi-refresh-btn").catch(() => {});
      await sleep(3000);
      await p.clickElement("#rail-home-btn").catch(() => {});
    }
    return false;
  }, BRIDGE_MS, 2000);
  log(`card shown ${((Date.now() - tPost) / 1000).toFixed(1)} s after the post (${refreshed} refreshes)`);
  const card = await p.eval(`(() => { const c = ${cardWith(text)}; return {
    badge: !!c.querySelector(".fedi-badge"), handle: c.querySelector('[data-fedi-slot="handle"]')?.textContent.trim(),
    name: c.querySelector('[data-fedi-slot="name"]')?.textContent.trim(), original: c.querySelector('[data-fedi-slot="original"]')?.href ?? null,
    report: !!c.querySelector('[data-fedi-act="report"]'), hide: !!c.querySelector('[data-fedi-act="hide"]'),
    like: !!c.querySelector('[data-fedi-act="like"]'), reply: !!c.querySelector('[data-fedi-act="reply"]'),
    radicaClasses: !!c.querySelector(".like-btn, .report-post-btn") }; })()`);
  log(`card: ${js(card)}`);
  if (!card.badge || !card.report || !card.hide || !card.like || !card.reply) throw new Error(`card is missing parts: ${js(card)}`);
  if (card.radicaClasses) throw new Error("the fediverse card carries Radica post classes");
  if (!/^@gerda@localhost:\d+$/.test(card.handle ?? "")) throw new Error(`card handle ${card.handle}`);
  await p.eval(`${cardWith(text)}.scrollIntoView({ block: "center" })`);
  await h.screenshot("A", "fedi-6-card-in-feed");

  // ---- 5. like → a favourite from Alice on GoToSocial ----
  const tLike = Date.now();
  const liked = () => p.eval(`${cardWith(text)}?.querySelector('[data-fedi-act="like"]')?.getAttribute("aria-pressed") === "true"`);
  await pressUntil(h, p, "A: Like pressed", `${cardWith(text)}?.querySelector('[data-fedi-act="like"]:not([disabled])')`, async () => (await liked()) || p.eval(`!!${cardWith(text)}?.querySelector('[data-fedi-act="like"][disabled]')`));
  await until("A: Like pressed", liked, 60_000, 500);
  log(`Like pressed (written to the outbox) ${((Date.now() - tLike) / 1000).toFixed(1)} s after the click`);
  await h.screenshot("A", "fedi-7-liked");
  const fav = await until("GTS: favourite from Alice", async () => {
    const list = await notifications(api, ["favourite"]);
    return list.find((n) => n.status?.id === status.id && /^alice/i.test(n.account?.username ?? ""));
  }, BRIDGE_MS, 3000);
  log(`GTS favourite from ${fav.account.acct} ${((Date.now() - tLike) / 1000).toFixed(1)} s after the click`);

  // ---- 6. reply → a descendant from Alice in the status context ----
  const replyText = `Hi gerda, Alice here via fedlink ${stamp}`;
  await pressUntil(h, p, "A: reply composer", `${cardWith(text)}?.querySelector('[data-fedi-act="reply"]')`, () => p.eval(`!!${cardWith(text)}?.querySelector(".fedi-reply-input")`));
  await typeInto(h, p, `${cardWith(text)}?.querySelector(".fedi-reply-input")`, replyText);
  await h.screenshot("A", "fedi-8-reply-typed");
  const tReply = Date.now();
  const sentOrBusy = () => p.eval(`(() => { const c = ${cardWith(text)}; return !c?.querySelector(".fedi-reply-input") || c.querySelector('[data-fedi-act="reply-send"]')?.getAttribute("aria-busy") === "true" || !!document.querySelector(".app-dialog-ok"); })()`);
  await pressUntil(h, p, "A: Send pressed", `${cardWith(text)}?.querySelector('[data-fedi-act="reply-send"]')`, sentOrBusy);
  // the analyzer may ask about the text (it should not for this one): a dialog here is a failure to look at
  await until("A: reply sent (listed under the card)", async () => {
    if (await p.eval(`!!document.querySelector(".app-dialog-ok")`)) throw new Error(`dialog after Send: ${await p.eval(`document.querySelector(".app-dialog-message")?.textContent`)}`);
    return p.eval(`[...(${cardWith(text)}?.querySelectorAll(".fedi-reply") ?? [])].some((r) => r.textContent.includes(${js(replyText)}))`);
  }, 60_000, 500);
  log(`reply listed under the card ${((Date.now() - tReply) / 1000).toFixed(1)} s after Send`);
  await h.screenshot("A", "fedi-9-replied");
  const desc = await until("GTS: Alice's reply in the status context", async () => {
    const ctx = await statusContext(api, status.id);
    return ctx.descendants.find((d) => /^alice/i.test(d.account?.username ?? "") && String(d.content).includes(replyText.slice(0, 20)));
  }, BRIDGE_MS, 3000);
  log(`GTS descendant ${desc.id} from ${desc.account.acct} ${((Date.now() - tReply) / 1000).toFixed(1)} s after Send: ${String(desc.content).replace(/<[^>]+>/g, "").slice(0, 120)}`);
  const mention = await until("GTS: mention notification", async () => (await notifications(api, ["mention"])).find((n) => n.status?.id === desc.id), 60_000, 3000).catch(() => null);
  log(mention ? `GTS mention notification for gerda (${mention.id})` : "no mention notification for gerda (the bridge's mention may be missing)");
  if (!mention) throw new Error("gerda got no mention notification for Alice's reply");

  // ---- 7. Hide author removes the card ----
  await pressUntil(h, p, "A: hide confirm", `${cardWith(text)}?.querySelector('[data-fedi-act="hide"]')`, () => p.eval(`!!document.querySelector(".app-dialog-ok")`));
  await h.screenshot("A", "fedi-10-hide-confirm");
  await p.clickElement(".app-dialog-ok");
  await until("A: card gone after Hide author", () => p.eval(`!${cardWith(text)}`), 20_000, 500);
  // nothing of gerda's is left in the feed, and it stays so after the next render (Explore re-opened)
  const gerdaCards = `[...document.querySelectorAll(".fedi-card")].filter((c) => c.querySelector('[data-fedi-slot="handle"]')?.textContent.includes("@gerda@")).length`;
  if ((await p.eval(gerdaCards)) !== 0) throw new Error("a card of gerda's is still shown after Hide author");
  await p.clickElement("#rail-home-btn").catch(() => {});
  await sleep(2000);
  if ((await p.eval(`!!${cardWith(text)} || ${gerdaCards} > 0`))) throw new Error("gerda's card came back after a re-render");
  log("Hide author: gerda's card gone and stays gone after a re-render");
  await h.screenshot("A", "fedi-11-hidden");
  const ext = h.externalUrls();
  if (ext.length) log(`links the app tried to open (logged, not opened): ${ext.join(" | ")}`);
  log(`done in ${secs()}`);
};
