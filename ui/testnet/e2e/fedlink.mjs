// TASK-105 test-5: follow a GoToSocial account from Radica through a local fedlink bridge (the testnet fediverse).
// A signs in as Alice (Mock Viso), opens Identity → Fediverse, claims `@alice…@radica.localhost:<bridge>`, follows gerda
// on the testnet GoToSocial; gerda posts (GTS API) and the post shows in Alice's feed as a fediverse card with Report
// and Hide author; Alice likes it and replies, both seen on GoToSocial (notifications, status context); Hide author
// removes the card. Skips (best-effort step) when the runner could not start the bridge or GoToSocial.
// TASK-102: fedlink is on by default, so no flag is needed (the harness gives A's runner `--fedlink`):
//   nix run .#desktop-testnet-headless -- run --script ui/testnet/e2e/fedlink.mjs
//   npm run app:testnet-headless -- run --script ui/testnet/e2e/fedlink.mjs    (inside nix develop .#testnet or .#e2e-fedlink)
// TASK-112: phase 6b (a clean reload: the bridge starts again without opening the tab) needs A's storage file without
// fedlink keys at launch, so add `--drop-storage radica_fedlink_` (the CI step `e2e-fedlink` does); without it the phase
// is skipped with a log line and the rest runs:
//   npm run app:testnet-headless -- run --drop-storage radica_fedlink_ --script ui/testnet/e2e/fedlink.mjs
// Never the production bridge: the build points at the local one (status.json `bridge.domain`, `localhost:<port>`), and
// the Fediverse tab names exactly that domain and shows it as connected.
import { clickWhere, log, openFediverseTab, signInViaMock, signedInName, skip, sleep, until } from "./lib.mjs";
import { gtsApi, notifications, postStatus, readToken, statusContext, followers } from "../fedlink/gts.mjs";

const js = (v) => JSON.stringify(v);
const T0 = Date.now();
const secs = () => `${((Date.now() - T0) / 1000).toFixed(0)} s`;
/** How long the bridge may take for a round trip through the node (claim, follow accepted, a post reaching the inbox). */
const BRIDGE_MS = Number(process.env.RADICA_E2E_FEDLINK_MS) || 5 * 60_000;

/** Visible text of an element by id (Radica's frame), or null. */
const textOf = (p, id) => p.eval(`document.getElementById(${js(id)})?.textContent?.trim() ?? null`);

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
  if (!st) skip(h, "the runner wrote no fedlink status.json (was the harness started with --no-fedlink?)");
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
  let p = await h.page("A");
  await openFediverseTab(h, p);
  const domainShown = await textOf(p, "fedi-bridge-domain");
  log(`Fediverse tab: bridge shown as "${domainShown}"`);
  // TASK-102: exactly the runner's local bridge (on by default), never the production one
  if (domainShown !== bridge.domain) throw new Error(`the tab names bridge "${domainShown}", not ${bridge.domain}`);
  if (/freenet-fedlink\.com/i.test(await p.eval(`document.getElementById("identity-panel-fediverse")?.innerText ?? ""`))) throw new Error("the Fediverse tab names the production bridge");
  const connState = await until("A: bridge connected", async () => {
    const s = await p.eval(`document.getElementById("fedi-bridge-status")?.dataset.state`);
    if (s === "unsupported" || s === "unreachable") throw new Error(`bridge ${s}: ${await textOf(p, "fedi-claim-status")}`);
    return s === "connected" && s;
  }, 120_000, 1000);
  const label = await textOf(p, "fedi-bridge-status");
  if (label !== "Connected") throw new Error(`#fedi-bridge-status[data-state=connected] reads "${label}"`);
  log(`bridge ${connState} ("${label}", ${domainShown}) after ${secs()}`);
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

  // ---- 6b. clean reload (TASK-112): the bridge starts with the app, without opening Identity → Fediverse ----
  // What a clean reload has to drop, and how. In the desktop app `safeStorage` hydrates (storage.ts) from:
  // - `window.__radicaNative`: since TASK-114 every new document asks the host for the storage file as it is now
  //   (`loadAll`, `storage-read`), so the fedlink keys written during this run come back unless they leave the file.
  //   This phase writes the blob without them through `setAll` (the host saves it to the file) and turns the old
  //   page's `setAll` into a no-op, so its last sync (`pagehide` flush, a poll's write) cannot put them back.
  //   `--drop-storage radica_fedlink_` (keys stripped from A's storage file before A starts) covers the first load.
  // - `window.name`: it survives the navigation below. Measured on this harness (TASK-112 test-4): the shell's
  //   `navigate` (the path `restart()` takes, whoiam.ts `goTo`) keeps the frame's `window.name`, so the new page got the
  //   fedlink cache back from it. A user's real reload starts a new frame with an empty name. So this phase strips
  //   every `radica_fedlink_*` key (cache AND claim marker: only the node's durable copy may bring the marker back) from
  //   `window.name` through the real setter, then shadows `window.name` on the old page the same way.
  // Both strips and the navigate run in one evaluation.
  // - the `#auth_state` hash: the plain URL has none (and fedlink keys are not hash-safe).
  // The node and its delegate are kept, so the durable marker can come back from the node, and nothing else can.
  const dropsFedlink = (h.dropStorage ?? []).some((pre) => "radica_fedlink_".startsWith(pre));
  if (!dropsFedlink) {
    log(`6b skipped: A's launch storage may hold the fedlink cache (no --drop-storage radica_fedlink_; got ${js(h.dropStorage ?? [])}), so a reload would not be clean`);
  } else {
    const fedKeys = `(() => { const out = { native: [], name: [] }; try { out.native = Object.keys(JSON.parse(window.__radicaNative?.getAll?.() || "{}")).filter((k) => k.startsWith("radica_fedlink_")); } catch (e) { out.native = ["(unreadable: " + e.message + ")"]; } try { const n = String(window.name || ""); out.name = n.startsWith("__radica_store__:") ? Object.keys(JSON.parse(n.slice("__radica_store__:".length))).filter((k) => k.startsWith("radica_fedlink_")) : []; } catch { out.name = ["(unreadable)"]; } return out; })()`;
    // not an assertion by itself: code without the marker (before TASK-112) must fail at the decisive wait below, the
    // bridge not coming back after the reload, not here
    const marker = await until("A: claim marker in page storage", async () => {
      const k = await p.eval(fedKeys);
      return k.native.find((x) => x.startsWith("radica_fedlink_claimed_")) ?? null;
    }, 60_000, 1000).catch(() => null);
    log(marker
      ? `6b: claim marker ${marker.slice(0, 40)}… in page storage; waiting 10 s for the durable save (1.5 s delay) to reach the node`
      : "6b: NO claim marker in page storage after 60 s (code without TASK-112?); reloading anyway, the bridge must still come back");
    await sleep(10_000);
    // leave Identity (a rail page) for Home, so nothing of the old page's tab state is in play
    await p.clickElement("#rail-home-btn").catch(() => p.eval(`document.getElementById("rail-home-btn")?.click()`));
    const radicaUrl = h.urls.radica;
    const stripped = await p.eval(`(() => {
      const PRE = "__radica_store__:";
      const d = Object.getOwnPropertyDescriptor(window, "name") ?? Object.getOwnPropertyDescriptor(Window.prototype, "name");
      const cur = String(d.get.call(window) || "");
      let obj = {};
      try { if (cur.startsWith(PRE)) obj = JSON.parse(cur.slice(PRE.length)); } catch {}
      const dropped = {};
      for (const k of Object.keys(obj)) if (k.startsWith("radica_fedlink_")) { dropped[k] = obj[k]; delete obj[k]; }
      const N = window.__radicaNative;
      if (N?.setAll && N.getAll) {
        let all = {};
        try { all = JSON.parse(N.getAll() || "{}"); } catch {}
        for (const k of Object.keys(all)) if (k.startsWith("radica_fedlink_")) { if (!(k in dropped)) dropped[k] = all[k]; delete all[k]; }
        N.setAll(JSON.stringify(all));
        N.setAll = () => {};
      }
      const clean = cur.startsWith(PRE) ? PRE + JSON.stringify(obj) : cur;
      d.set.call(window, clean);
      Object.defineProperty(window, "name", { configurable: true, get: () => clean, set: () => {} });
      parent.postMessage({ __freenet_shell__: true, type: "navigate", href: ${js(radicaUrl)} }, "*");
      return dropped;
    })()`);
    log(`6b: stripped from the storage file and window.name: ${js(Object.keys(stripped))}; navigating the shell to ${radicaUrl} (clean reload)`);
    const tReload = Date.now();
    await sleep(3000);
    await h.waitForRadica("A", { timeoutMs: 120_000 });
    p = await h.page("A");
    // the new page may write the cache again soon (a restored session starts the bridge), so only a cache value
    // identical to a stripped one proves a leak; anything else is logged as a hint. The claim marker is left out: the
    // node's durable copy brings it back with the same value, which is the point (that window.name itself came back
    // clean was measured on the pre-TASK-112 code, where nothing restores it: first look `{"native":[],"name":[]}`)
    const after = await p.eval(`(() => { const n = String(window.name || ""); let o = {}; try { if (n.startsWith("__radica_store__:")) o = JSON.parse(n.slice("__radica_store__:".length)); } catch {} let a = {}; try { a = JSON.parse(window.__radicaNative?.getAll?.() || "{}"); } catch {} const pick = (x) => Object.fromEntries(Object.entries(x).filter(([k]) => k.startsWith("radica_fedlink_"))); return { keys: ${fedKeys}, values: { ...pick(a), ...pick(o) } }; })()`).catch((e) => ({ error: e.message }));
    log(`6b: first look after the reload, radica_fedlink_* keys: ${js(after.keys ?? after)}`);
    const leaked = Object.keys(stripped).filter((k) => !k.startsWith("radica_fedlink_claimed_") && after.values?.[k] !== undefined && after.values[k] === stripped[k]);
    if (leaked.length) throw new Error(`6b: the old fedlink values came back through the storage file or window.name (${js(leaked)}): not a clean reload`);
    await signInViaMock(h, "A", "Alice (testnet)");
    p = await h.page("A");
    await p.clickElement("#rail-home-btn").catch(() => p.eval(`document.getElementById("rail-home-btn")?.click()`));
    const modalOpen = `(() => { const m = document.getElementById("identity-modal"); return !!m && m.style.display !== "none" && m.style.display !== "" && getComputedStyle(m).display !== "none"; })()`;
    if (await p.eval(modalOpen)) throw new Error("6b: the identity modal is open after the reload (the tab could be what starts the bridge)");
    await h.screenshot("A", "fedi-6b-reloaded");
    let last = null;
    await until("A: bridge connected, handle and gerda's card back after the clean reload (tab never opened)", async () => {
      if (await p.eval(modalOpen)) throw new Error("6b: the identity modal opened while waiting");
      last = await p.eval(`({ state: document.getElementById("fedi-bridge-status")?.dataset.state ?? null, handle: document.getElementById("fedi-handle-val")?.textContent?.trim() ?? null, card: !!${cardWith(text)} })`);
      return last.state === "connected" && handleRe.test(last.handle ?? "") && last.card;
    }, BRIDGE_MS, 2000).catch(async (e) => {
      await h.screenshot("A", "fedi-6b-FAILED").catch(() => {});
      throw new Error(`6b: ${e.message}; last seen ${js(last)}`);
    });
    log(`6b: after the clean reload: bridge ${last.state}, handle ${last.handle}, gerda's card back ${((Date.now() - tReload) / 1000).toFixed(1)} s after the navigate, without opening Identity → Fediverse`);
    await p.eval(`${cardWith(text)}.scrollIntoView({ block: "center" })`);
    await h.screenshot("A", "fedi-6b-after-clean-reload");
  }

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
