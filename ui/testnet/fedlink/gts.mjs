// The testnet GoToSocial (TASK-105 core-10): seeding the test user gerda (created, signed in, API token through GTS's
// OAuth pages with an out-of-band code, unlocked so follows need no approval) and API helpers for the runner
// (scripts/testnet.mjs --fedlink) and e2e scripts. As fedlink's scripts/local-federation.sh (b30cb92), in Node.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GERDA } from "../../scripts/testnet-lib.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OOB = "urn:ietf:wg:oauth:2.0:oob";

/** GoToSocial's base URL (its `host` is `localhost:<port>`). */
export const gtsUrl = (ports) => `http://localhost:${ports.gts}`;

/** Thrown when gerda cannot sign in (a half-made account from a first run): the runner wipes GTS once and retries. */
export class GtsSignInError extends Error {}

/** Wait until `GET /api/v1/instance` answers; `alive()` false (the process exited) stops early. */
export async function waitForGts(base, { timeoutMs = 120_000, alive = () => true } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!alive()) throw new Error("GoToSocial exited before answering");
    try {
      const res = await fetch(`${base}/api/v1/instance`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return await res.json();
    } catch {}
    await sleep(500);
  }
  throw new Error(`GoToSocial did not answer within ${Math.round(timeoutMs / 1000)} s`);
}

/** `gotosocial --config-path <config> admin account create …`: `{ code, out }` (an existing account fails: fine). */
export function createAccount(bin, config, user, env = process.env) {
  if (!user?.password) throw new Error("createAccount: user.password is required");
  return new Promise((resolve) => {
    execFile(
      bin,
      ["--config-path", config, "admin", "account", "create", "--username", user.username, "--email", user.email, "--password", user.password],
      { env, timeout: 120_000 },
      (err, stdout, stderr) => resolve({ code: err ? err.code ?? 1 : 0, out: `${stdout}${stderr}` })
    );
  });
}

/** A fetch that keeps cookies (GTS's sign-in session) and never follows redirects (the oob code is in a Location). */
function cookieFetch() {
  const jar = new Map();
  return async (url, init = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetch(url, { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const kv = c.split(";")[0];
      const i = kv.indexOf("=");
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    return res;
  };
}

const form = (o) => new URLSearchParams(o);

/** An API token for `user` through GTS's OAuth pages: app → authorize → sign in → authorize → oob code → token. */
export async function oauthToken(base, user) {
  if (!user?.password) throw new Error("oauthToken: user.password is required");
  const f = cookieFetch();
  const appRes = await f(`${base}/api/v1/apps`, { method: "POST", body: form({ client_name: "radica-testnet", redirect_uris: OOB, scopes: "read write" }) });
  if (!appRes.ok) throw new Error(`GTS POST /api/v1/apps: HTTP ${appRes.status}`);
  const app = await appRes.json();
  const auth = `${base}/oauth/authorize?${form({ client_id: app.client_id, redirect_uri: OOB, response_type: "code", scope: "read write" })}`;
  await f(auth);
  const signIn = await f(`${base}/auth/sign_in`, { method: "POST", body: form({ username: user.email, password: user.password }) });
  if (signIn.status !== 302 && signIn.status !== 303) throw new GtsSignInError(`GoToSocial refused ${user.username}'s sign-in (HTTP ${signIn.status})`);
  await f(auth);
  const granted = await f(`${base}/oauth/authorize`, { method: "POST", body: form({}) });
  const code = /[?&]code=([^&]+)/.exec(granted.headers.get("location") ?? "")?.[1];
  if (!code) throw new GtsSignInError(`GoToSocial gave no authorization code (HTTP ${granted.status}, location ${granted.headers.get("location")})`);
  const tokRes = await fetch(`${base}/oauth/token`, {
    method: "POST",
    body: form({ grant_type: "authorization_code", client_id: app.client_id, client_secret: app.client_secret, redirect_uri: OOB, code: decodeURIComponent(code) }),
    signal: AbortSignal.timeout(30_000),
  });
  const tok = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok || typeof tok.access_token !== "string") throw new Error(`GTS POST /oauth/token: HTTP ${tokRes.status}`);
  return tok.access_token;
}

/** A client of GoToSocial's API with `token`: `api(method, path, body?)` → parsed JSON; throws on an HTTP error. */
export function gtsApi(base, token) {
  return async (method, p, body) => {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`GTS ${method} ${p}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}

/** The cached token (`gts/token.json`), or null. */
export function readToken(file) {
  try {
    const t = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof t?.token === "string" ? t.token : null;
  } catch {
    return null;
  }
}

/** gerda's password for this testnet: read from `file`, or made (random) and saved there 0600. Never committed. */
export function gerdaPassword(file) {
  try {
    const p = JSON.parse(fs.readFileSync(file, "utf8"))?.password;
    if (typeof p === "string" && p.length >= 16) return p;
  } catch {}
  const password = randomBytes(24).toString("base64url");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ password }) + "\n", { mode: 0o600 });
  return password;
}

/** gerda, ready for e2e: account created (idempotent), a working token (cached in `tokenFile`, 0600), unlocked and
 *  named. Resolves with `{ token, account: { id, acct, url, locked } }`; throws GtsSignInError when she cannot sign in. */
export async function seedGerda({ bin, config, base, tokenFile, passwordFile, user = { ...GERDA, password: gerdaPassword(passwordFile) }, env = process.env, log = () => {} }) {
  let token = readToken(tokenFile);
  let me = null;
  if (token) me = await gtsApi(base, token)("GET", "/v1/accounts/verify_credentials").catch(() => null);
  if (!me || me.username !== user.username) {
    const made = await createAccount(bin, config, user, env);
    log(made.code === 0 ? `GoToSocial user ${user.username} created` : `GoToSocial user ${user.username}: admin account create exited ${made.code} (exists already?)`);
    token = await oauthToken(base, user);
    fs.writeFileSync(tokenFile, JSON.stringify({ token, user: user.username }) + "\n", { mode: 0o600 });
    me = await gtsApi(base, token)("GET", "/v1/accounts/verify_credentials");
  }
  // new GTS accounts are locked: a follow would wait for gerda's approval
  const api = gtsApi(base, token);
  const after = me.locked || me.display_name !== user.displayName ? await api("PATCH", "/v1/accounts/update_credentials", { locked: false, display_name: user.displayName }) : me;
  if (after.locked) throw new Error(`GoToSocial kept ${user.username} locked`);
  return { token, account: { id: after.id, acct: after.acct, url: after.url, locked: after.locked } };
}

/** Post a public status as the token's user; resolves with the status (`id`, `uri`, `url`, `content`). */
export const postStatus = (api, text) => api("POST", "/v1/statuses", { status: text, visibility: "public" });

/** Resolve a remote account (`@user@host`) through GTS: WebFinger, then a signed fetch of the actor. The account, or null. */
export async function resolveAccount(api, handle) {
  const q = new URLSearchParams({ q: handle, resolve: "true", type: "accounts", limit: "1" });
  const r = await api("GET", `/v2/search?${q}`);
  return r?.accounts?.[0] ?? null;
}

/** The token user's notifications of `types` (e.g. ["favourite", "mention", "follow"]). */
export const notifications = (api, types = []) => api("GET", `/v1/notifications${types.length ? `?${types.map((t) => `types[]=${encodeURIComponent(t)}`).join("&")}` : ""}`);

/** A status's context (`ancestors`, `descendants`). */
export const statusContext = (api, id) => api("GET", `/v1/statuses/${id}/context`);

/** The accounts following the token user (`followers` of `accountId`). */
export const followers = (api, accountId) => api("GET", `/v1/accounts/${accountId}/followers`);
