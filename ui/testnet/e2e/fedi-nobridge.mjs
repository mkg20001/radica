// TASK-102 test-4: a testnet without a fediverse bridge (`--no-fedlink`) says so plainly and never falls back to the
// production bridge. A signs in as Alice, opens Identity → Fediverse: "No bridge" (`data-state="none"`), the bridge
// domain "none", TESTNET_NO_BRIDGE_TEXT in the status line, Refresh / Claim / Follow disabled and described by it, and
// (TASK-104) Claim, Follow and the follow input look disabled (computed opacity < 1, cursor not-allowed); then
// Settings → Fediverse Bridge: empty inputs, the same sentence. Nothing in the tab or Settings names freenet-fedlink.com,
// the build config has no `fedlink`, no status.json was written, and nothing the page loaded or tried to open (nor the
// runner's and the node's logs) mentions the production bridge.
//   npm run app:testnet-headless -- run --no-fedlink --script ui/testnet/e2e/fedi-nobridge.mjs
//   (ci:e2e step e2e-fedi-nobridge, after e2e-close-b: reuses the harness testnet, A alone)
import fs from "node:fs";
import path from "node:path";
import { log, openFediverseTab, signInViaMock, signedInName, sleep, until } from "./lib.mjs";

const js = (v) => JSON.stringify(v);
const PROD = /freenet-fedlink\.com/i;

/** TASK-102's sentence, read from the source (`fedlinkConfig.ts` is TypeScript; the harness runs plain Node). */
function noBridgeText(root) {
  const src = fs.readFileSync(path.join(root, "ui", "src", "fedlinkConfig.ts"), "utf8");
  const m = /export const TESTNET_NO_BRIDGE_TEXT =\s*"((?:[^"\\]|\\.)*)";/.exec(src);
  if (!m) throw new Error("TESTNET_NO_BRIDGE_TEXT not found in ui/src/fedlinkConfig.ts");
  return JSON.parse(`"${m[1]}"`);
}

/** Every file under `dir` (recursively), `[]` when missing. */
function filesUnder(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name));
}

export default async (h) => {
  const root = h.paths.root;
  const T = h.session.stateDir;
  const TEXT = noBridgeText(root);
  log(`no-bridge text: ${TEXT}`);

  // ---- the runner started no fedlink: no status.json, a build without `fedlink` ----
  if (h.fedlinkStatus() !== null) throw new Error(`fedlink/status.json exists on a --no-fedlink run: ${js(h.fedlinkStatus())}`);
  const config = JSON.parse(fs.readFileSync(path.join(T, "build", "config.json"), "utf8"));
  if (config.marker !== "radica-testnet-build") throw new Error(`not a testnet build config: ${js(config)}`);
  if ("fedlink" in config) throw new Error(`the build carries a fedlink bridge on a --no-fedlink run: ${js(config.fedlink)}`);
  log("build config: testnet, no fedlink");

  // ---- 1. Alice signs in, opens Identity → Fediverse ----
  await signInViaMock(h, "A", "Alice (testnet)");
  if ((await signedInName(h, "A")) !== "Alice (testnet)") throw new Error("A is not Alice");
  const p = await h.page("A");
  await openFediverseTab(h, p);
  const tab = await until("A: No bridge", async () => {
    const t = await p.eval(`(() => {
      const $ = (id) => document.getElementById(id);
      const st = $("fedi-bridge-status");
      return {
        state: st?.dataset.state, label: st?.textContent.trim(), role: st?.getAttribute("role"),
        domain: $("fedi-bridge-domain")?.textContent.trim(),
        claimStatus: $("fedi-claim-status")?.textContent.trim(),
        disabled: Object.fromEntries(["fedi-refresh-btn", "fedi-claim-btn", "fedi-follow-input", "fedi-follow-btn"].map((id) => [id, !!$(id)?.disabled])),
        look: Object.fromEntries(["fedi-claim-btn", "fedi-follow-btn", "fedi-follow-input"].map((id) => {
          const cs = $(id) ? getComputedStyle($(id)) : null;
          return [id, { opacity: cs ? Number(cs.opacity) : null, cursor: cs?.cursor ?? null }];
        })),
        describedBy: Object.fromEntries(["fedi-refresh-btn", "fedi-claim-btn", "fedi-follow-input", "fedi-follow-btn"].map((id) => [id, ($(id)?.getAttribute("aria-describedby") ?? "").split(/\\s+/)])),
        text: $("identity-panel-fediverse")?.innerText ?? "",
        attrs: [...($("identity-panel-fediverse")?.querySelectorAll("input, a, [title], [placeholder]") ?? [])].map((e) => [e.getAttribute("placeholder"), e.getAttribute("title"), e.getAttribute("href"), e.value].filter(Boolean).join(" ")).join(" | "),
      };
    })()`);
    return t.state === "none" ? t : null;
  }, 60_000, 500);
  log(`tab: ${js({ ...tab, text: undefined, attrs: undefined })}`);
  await h.screenshot("A", "nobridge-1-fediverse-tab");
  const fail = [];
  if (tab.label !== "No bridge") fail.push(`status label "${tab.label}"`);
  if (tab.role !== "status") fail.push(`status role ${tab.role}`);
  if (tab.domain !== "none") fail.push(`bridge domain "${tab.domain}"`);
  if (tab.claimStatus !== TEXT) fail.push(`claim status "${tab.claimStatus}"`);
  for (const [id, d] of Object.entries(tab.disabled)) if (!d) fail.push(`${id} enabled`);
  // TASK-104: disabled controls look disabled (faded, not-allowed cursor)
  for (const [id, l] of Object.entries(tab.look)) {
    if (!(typeof l.opacity === "number" && l.opacity < 1)) fail.push(`${id} not faded (opacity ${l.opacity})`);
    if (l.cursor !== "not-allowed") fail.push(`${id} cursor "${l.cursor}", not not-allowed`);
  }
  for (const [id, ids] of Object.entries(tab.describedBy)) if (!ids.includes("fedi-claim-status")) fail.push(`${id} not described by the reason (${ids.join(" ")})`);
  if (!/no bridge/i.test(tab.text)) fail.push("the tab's visible text lacks \"No bridge\""); // the badge is upper-cased by CSS
  if (PROD.test(tab.text) || PROD.test(tab.attrs)) fail.push("the tab names freenet-fedlink.com");
  if (fail.length) throw new Error(`Fediverse tab without a bridge: ${fail.join("; ")}`);
  log(`Fediverse tab: "No bridge", domain "none", the no-bridge sentence, 4 controls disabled and described by it, claim/follow faded with a not-allowed cursor (${js(tab.look)})`);

  // ---- 2. Settings → Fediverse Bridge: empty inputs, the same sentence, no production domain ----
  const settingsShown = () => p.eval(`!!document.getElementById("settings-fedi-section")?.offsetParent`);
  await until("A: Settings", async () => {
    if (await settingsShown()) return true;
    if (await p.eval(`!!document.getElementById("fedi-open-settings-btn")?.offsetParent`)) await p.clickElement("#fedi-open-settings-btn").catch(() => {});
    else await p.clickElement("#settings-open-btn").catch(() => {});
    await sleep(1000);
    return settingsShown();
  }, 30_000, 300);
  await p.eval(`document.getElementById("settings-fedi-section").scrollIntoView({ block: "center" })`);
  await sleep(500);
  const set = await until("A: Settings bridge message", async () => {
    const s = await p.eval(`(() => {
      const $ = (id) => document.getElementById(id);
      const sec = $("settings-fedi-section");
      return {
        domain: $("fedi-bridge-domain-input")?.value, key: $("fedi-bridge-key-input")?.value,
        domainPh: $("fedi-bridge-domain-input")?.placeholder, msg: $("fedi-bridge-msg")?.textContent.trim(),
        text: sec?.innerText ?? "",
        attrs: [...(sec?.querySelectorAll("input, a, [title], [placeholder]") ?? [])].map((e) => [e.getAttribute("placeholder"), e.getAttribute("title"), e.getAttribute("href"), e.value].filter(Boolean).join(" ")).join(" | "),
      };
    })()`);
    return s.msg ? s : null;
  }, 20_000, 300);
  log(`settings: ${js({ domain: set.domain, key: set.key, domainPh: set.domainPh, msg: set.msg })}`);
  await h.screenshot("A", "nobridge-2-settings");
  const sFail = [];
  if (set.domain !== "" || set.key !== "") sFail.push(`inputs not empty (${js([set.domain, set.key])})`);
  if (set.msg !== TEXT) sFail.push(`message "${set.msg}"`);
  if (PROD.test(set.text) || PROD.test(set.attrs) || PROD.test(set.domainPh ?? "")) sFail.push("Settings names freenet-fedlink.com");
  if (sFail.length) throw new Error(`Settings without a bridge: ${sFail.join("; ")}`);
  log("Settings: empty bridge inputs, the no-bridge sentence, no production domain");

  // ---- 3. nothing contacted (or tried to open) the production bridge ----
  const loaded = await p.eval(`performance.getEntriesByType("resource").map((e) => e.name)`);
  const hit = loaded.filter((u) => PROD.test(u));
  if (hit.length) throw new Error(`the page loaded from the production bridge: ${hit.join(" | ")}`);
  const ext = h.externalUrls();
  if (ext.some((u) => PROD.test(u))) throw new Error(`the app tried to open the production bridge: ${ext.join(" | ")}`);
  if (ext.length) log(`links the app tried to open (logged, not opened): ${ext.join(" | ")}`);
  const logs = [h.paths.logs.a, path.join(T, "node", "freenet.out"), ...filesUnder(path.join(T, "node", "logs"))].filter((f) => f && fs.existsSync(f));
  const inLogs = logs.filter((f) => PROD.test(fs.readFileSync(f, "utf8")));
  if (inLogs.length) throw new Error(`freenet-fedlink.com in the logs: ${inLogs.join(", ")}`);
  log(`no request to freenet-fedlink.com: ${loaded.length} page resources, ${ext.length} external links, ${logs.length} log files checked`);
};
