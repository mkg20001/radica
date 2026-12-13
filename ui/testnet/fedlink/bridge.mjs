// The testnet fedlink bridge's admin API (TASK-098 core-10), for the runner (scripts/testnet.mjs --fedlink) and e2e
// scripts. The admin API is unauthenticated and answers only to a loopback Host: it listens on 127.0.0.1:<admin port>.
// fedlink b30cb92: GET /api/status → { domain, bridge_key, sources: [{ config, handle, accounts: [{ handle, author, … }],
// last_error, … }], portal: { settings: { mode }, pending: [{ app_key, id, … }], appeals, … } }; POST /api/sources and
// PUT /api/sources/<name> take a SourceConfig; POST /api/sync syncs now. fedlink 1a39f1b: PUT /api/portal/settings
// { mode: "manual" | "llm" | "allow" } (stored in the bridge's DB, no fedlink.toml key), POST
// /api/portal/requests/<app_key>/<id> { approve, reason } decides a waiting request.
import { FEDLINK_SOURCE, RADICA_LOG_KIND, mirroredHandles } from "../../scripts/testnet-lib.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The admin API's base URL. */
export const adminUrl = (ports) => `http://127.0.0.1:${ports.admin}`;
/** The bridge's public base URL (debug mode: plain HTTP, the domain carries the port). */
export const bridgeUrl = (ports) => `http://localhost:${ports.bridge}`;

async function call(base, method, p, body, ms = 10_000) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  });
  const text = await res.text().catch(() => "");
  return { status: res.status, ok: res.ok, text };
}

/** `GET /api/status`, or null (not up, not JSON). */
export async function bridgeStatus(base, ms = 3000) {
  try {
    const r = await call(base, "GET", "/api/status", undefined, ms);
    return r.ok ? JSON.parse(r.text) : null;
  } catch {
    return null;
  }
}

/** Wait until the admin API answers with a bridge key; `alive()` false (the process exited) stops early. */
export async function waitForBridge(base, { timeoutMs = 60_000, alive = () => true } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!alive()) throw new Error("the bridge exited before its admin API answered");
    const s = await bridgeStatus(base, 1000);
    if (s && typeof s.bridge_key === "string") return s;
    await sleep(300);
  }
  throw new Error(`the bridge's admin API did not answer within ${Math.round(timeoutMs / 1000)} s`);
}

/** Make the bridge mirror Radica's directory log `contract` as source `name` (an extractor on `name.<domain>`):
 *  created, or updated when it names another contract. Retries while the bridge cannot read the log yet (422). */
export async function ensureRadicaSource(base, contract, { name = FEDLINK_SOURCE, timeoutMs = 120_000 } = {}) {
  const config = { name, contract, kind: RADICA_LOG_KIND, enabled: true };
  const end = Date.now() + timeoutMs;
  for (;;) {
    const status = await bridgeStatus(base);
    const have = status?.sources?.find((s) => s?.config?.name === name);
    if (have && have.config.contract === contract && have.config.enabled) return "unchanged";
    const r = have ? await call(base, "PUT", `/api/sources/${name}`, config, 60_000) : await call(base, "POST", "/api/sources", config, 60_000);
    if (r.ok) return have ? "updated" : "created";
    if (Date.now() >= end || (r.status !== 422 && r.status !== 500)) throw new Error(`fedlink ${have ? "PUT" : "POST"} source ${name}: HTTP ${r.status} ${r.text.trim()}`);
    await sleep(3000);
  }
}

/** The approval mode of the testnet bridge (TASK-102, maintainer decision 2026-12-13): fedlink's "always allow", so new
 *  subdomains and accounts are carried out at once and a local test never waits on an admin or an LLM. Production
 *  bridges are never touched by the testnet runner. */
export const TESTNET_APPROVAL_MODE = "allow";

/** The approval mode a `GET /api/status` answer reports (`portal.settings.mode`), or null (no portal, no answer). */
export const approvalMode = (status) => {
  const m = status?.portal?.settings?.mode;
  return typeof m === "string" ? m : null;
};

/** The requests waiting for a decision in a `GET /api/status` answer (`portal.pending` and `portal.appeals`). */
export const waitingRequests = (status) =>
  [...(status?.portal?.pending ?? []), ...(status?.portal?.appeals ?? [])].filter((r) => typeof r?.app_key === "string" && typeof r?.id === "string");

/** Set the bridge's approval mode to `mode` (default TESTNET_APPROVAL_MODE) unless it is already, read it back, then
 *  approve whatever still waits (a request an earlier run left pending under another mode). Idempotent: a re-run with the
 *  mode set and nothing waiting changes nothing (no PUT, so no new meta config version). → `{ mode, changed, approved }`;
 *  throws when the bridge has no portal, refuses the mode or reports another one afterwards. */
export async function ensureApprovalMode(base, mode = TESTNET_APPROVAL_MODE) {
  const before = await bridgeStatus(base);
  if (!before?.portal) throw new Error("the bridge reports no portal (GET /api/status has no portal): cannot set its approval mode");
  let changed = false;
  if (approvalMode(before) !== mode) {
    const r = await call(base, "PUT", "/api/portal/settings", { mode });
    if (!r.ok) throw new Error(`fedlink PUT /api/portal/settings {mode: ${mode}}: HTTP ${r.status} ${r.text.trim()}`);
    changed = true;
  }
  const after = changed ? await bridgeStatus(base) : before;
  const now = approvalMode(after);
  if (now !== mode) throw new Error(`the bridge's approval mode is ${now ?? "unknown"} after setting it to ${mode}`);
  let approved = 0;
  for (const req of waitingRequests(after)) {
    const r = await call(base, "POST", `/api/portal/requests/${encodeURIComponent(req.app_key)}/${encodeURIComponent(req.id)}`, { approve: true, reason: null }, 60_000);
    if (!r.ok && r.status !== 404) throw new Error(`fedlink approving request ${req.id}: HTTP ${r.status} ${r.text.trim()}`);
    if (r.ok) approved++;
  }
  return { mode: now, changed, approved };
}

/** `POST /api/sync`: sync every source now (best-effort). */
export async function syncNow(base) {
  await call(base, "POST", "/api/sync", undefined, 5000).catch(() => null);
}

/** Wait until the bridge mirrors at least `min` personas of source `name`; resolves with their handles. `problem()`: a
 *  known reason it never will (from its log), checked while nothing is mirrored: throws with it at once. */
export async function waitForMirror(base, { name = FEDLINK_SOURCE, min = 1, timeoutMs = 180_000, alive = () => true, problem = () => null } = {}) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    if (!alive()) throw new Error("the bridge exited");
    const status = await bridgeStatus(base);
    const handles = mirroredHandles(status, name);
    if (handles.length >= min) return handles;
    const known = handles.length ? null : problem();
    if (known) throw new Error(known);
    last = status?.sources?.find((s) => s?.config?.name === name)?.last_error ?? last;
    await sleep(2000);
  }
  throw new Error(`the bridge mirrored no Radica persona within ${Math.round(timeoutMs / 1000)} s${last ? ` (last error: ${last})` : ""}`);
}
