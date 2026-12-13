// Post as gerda on a running testnet's GoToSocial (TASK-102 core-6): `npm run testnet:gerda -- <command>`. A developer
// tool for trying the Fediverse tab by hand: gerda posts, replies to a Radica persona's post, likes, and lists her
// notifications. It reads the testnet's state (`<state>/fedlink/status.json` for the GoToSocial URL, gerda's saved
// token in `<state>/fedlink/gts/token.json`) and never creates accounts, changes GoToSocial's config or gerda's
// profile. Only loopback URLs: a GoToSocial or a status URL elsewhere (e.g. the production bridge) is refused.
// Cross-platform Node, no shell. Argument parsing and URL/target resolution are pure exports (unit-testable).
import fs from "node:fs";
import path from "node:path";
import { gtsApi, readToken } from "../testnet/fedlink/gts.mjs";
import { CHECKOUT_ROOT, GERDA, testnetDirOption, testnetPaths } from "./testnet-lib.mjs";

/** The headless harness's testnet state dir, relative to the checkout (`--harness`). */
export const HARNESS_STATE_DIR = path.join(".testnet-harness", "testnet");

/** Where a testnet with fedlink comes from (the "not running" messages). */
export const START_HINT =
  "start a testnet: `nix run .#desktop-testnet` (or `npm run testnet` inside `nix develop .#testnet`); fedlink is on unless it was started with `--no-fedlink`";
export const START_HINT_HARNESS =
  "start the harness testnet: `npm run app:testnet-headless -- run --hold`; fedlink is on unless it was started with `--no-fedlink`";

export const GERDA_USAGE = `Usage: npm run testnet:gerda -- [--harness] <command>

Post as ${GERDA.username} on a running testnet's GoToSocial (fedlink on).
  post "<text>" [--cw "<warning>"] [--sensitive] [--reply <status id|url>]
                       a public status (--reply: in reply to that status)
  reply <status id|url> "<text>" [--cw "<warning>"] [--sensitive]
                       the same as post --reply
  like <status id|url> favourite a status
  notifications [--limit N]
                       gerda's recent notifications (mentions, likes, follows) with status ids to reply to
  whoami               gerda's handle and the address to follow her from Radica

A reply starts with @<author> unless the text names them already (--no-mention: never).
A status is a GoToSocial status id, its URL on this GoToSocial, or another loopback URL (e.g. a Radica post's URL on
the local bridge, looked up through GoToSocial). Non-loopback URLs are refused.
Options: --harness  use the headless harness's testnet (.testnet-harness/testnet) instead of .testnet
Environment: RADICA_TESTNET_DIR (state dir, absolute or relative to the checkout; default .testnet)
Exit: 0 done, 1 no running testnet fedlink / no token / GoToSocial error, 2 bad arguments.`;

/** A bad command line (exit 2). */
export class GerdaUsageError extends Error {}

const COMMANDS = ["post", "reply", "like", "notifications", "whoami"];
const usage = (msg) => new GerdaUsageError(msg);

/** Command line → `{ cmd, text?, target?, cw?, sensitive, mention, limit, harness, help }`; throws GerdaUsageError.
 *  `cmd` is null with `help`. `reply <target> <text>` and `post <text> --reply <target>` give the same result
 *  (`cmd: "post"`, `target`). Words after the text are joined with spaces (a forgotten quote still posts). */
export function parseGerdaArgs(argv) {
  const o = { cmd: null, sensitive: false, mention: true, limit: 20, harness: false, help: false };
  const words = [];
  let reply, limit;
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const name = eq > 0 ? a.slice(0, eq) : a;
    const value = () => {
      if (eq > 0) return a.slice(eq + 1);
      if (i + 1 >= argv.length) throw usage(`${name} needs a value`);
      return argv[++i];
    };
    if (a === "--") {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (["--cw", "--reply", "--limit"].includes(name)) {
      if (seen.has(name)) throw usage(`${name} given twice`);
      seen.add(name);
    }
    if (eq > 0 && !["--cw", "--reply", "--limit"].includes(name)) throw usage(`${name} takes no value`);
    if (name === "--harness") o.harness = true;
    else if (name === "--help" || name === "-h") o.help = true;
    else if (name === "--sensitive") o.sensitive = true;
    else if (name === "--no-mention") o.mention = false;
    else if (name === "--cw") o.cw = value();
    else if (name === "--reply") reply = value();
    else if (name === "--limit") limit = value();
    else if (a.startsWith("-") && a.length > 1) throw usage(`unknown option ${a}`);
    else words.push(a);
  }
  if (o.help) return o; // --help anywhere: the usage, nothing else
  const cmd = words.shift();
  if (cmd === undefined) throw usage("no command");
  if (!COMMANDS.includes(cmd)) throw usage(`unknown command ${cmd} (one of ${COMMANDS.join(", ")})`);
  const writes = cmd === "post" || cmd === "reply";
  if (!writes) {
    for (const [given, flag] of [[o.cw !== undefined, "--cw"], [o.sensitive, "--sensitive"], [reply !== undefined, "--reply"], [!o.mention, "--no-mention"]])
      if (given) throw usage(`${flag} only goes with post or reply`);
  }
  if (limit !== undefined && cmd !== "notifications") throw usage("--limit only goes with notifications");
  if (o.cw !== undefined && o.cw.trim() === "") throw usage("--cw needs a warning text");
  const text = (list) => {
    const t = list.join(" ").trim();
    if (!t) throw usage(`${cmd} needs a text`);
    return t;
  };
  if (cmd === "post") {
    o.cmd = "post";
    o.text = text(words);
    if (reply !== undefined) o.target = nonEmpty(reply, "--reply");
  } else if (cmd === "reply") {
    if (reply !== undefined) throw usage("reply takes the status as its first argument, not --reply");
    o.cmd = "post";
    o.target = nonEmpty(words.shift(), "reply's status");
    o.text = text(words);
  } else if (cmd === "like") {
    o.cmd = "like";
    if (words.length !== 1) throw usage("like takes one status id or URL");
    o.target = nonEmpty(words[0], "like's status");
  } else {
    o.cmd = cmd;
    if (words.length) throw usage(`${cmd} takes no arguments (got ${words.join(" ")})`);
    if (limit !== undefined) {
      if (!/^[1-9][0-9]*$/.test(limit) || Number(limit) > 80) throw usage(`--limit must be 1..80 (got ${limit})`);
      o.limit = Number(limit);
    }
  }
  return o;
}

function nonEmpty(v, what) {
  if (v === undefined || String(v).trim() === "") throw usage(`${what} needs a status id or URL`);
  return String(v).trim();
}

/** The testnet state dir: `--harness` → `<root>/.testnet-harness/testnet`, else RADICA_TESTNET_DIR (as the runner reads
 *  it) or `<root>/.testnet`. Both at once is ambiguous: GerdaUsageError. */
export function gerdaStateDir(opts, env, root = CHECKOUT_ROOT) {
  const fromEnv = testnetDirOption(env.RADICA_TESTNET_DIR, root);
  if (opts.harness && fromEnv !== undefined) throw usage(`--harness and RADICA_TESTNET_DIR (${env.RADICA_TESTNET_DIR}) both name a testnet: use one`);
  if (opts.harness) return path.join(root, HARNESS_STATE_DIR);
  return fromEnv ?? path.join(root, ".testnet");
}

/** A loopback host name: `localhost`, `*.localhost` (RFC 6761: the testnet bridge's persona domains), 127.0.0.0/8, ::1. */
export function isLoopbackHost(hostname) {
  const h = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return !!m && m.slice(1).every((x) => Number(x) <= 255);
}

/** An http(s) URL on a loopback host, parsed, or null. */
export function loopbackUrl(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  return isLoopbackHost(u.hostname) ? u : null;
}

/** The testnet's GoToSocial from its parsed `status.json` (`null`: none) → `{ base, host, port }` or `{ error, reason? }`:
 *  `"no-status"` (fedlink never ran here), `"off"` (status says why), `"bad-status"`, `"not-loopback"` (refused). */
export function gtsFromStatus(status) {
  if (status === null || status === undefined) return { error: "no-status" };
  if (typeof status !== "object") return { error: "bad-status" };
  if (status.ok !== true) return { error: "off", reason: typeof status.reason === "string" ? status.reason : "status.json says fedlink is off" };
  const raw = status.gts?.url;
  if (typeof raw !== "string" || !raw) return { error: "bad-status" };
  const u = loopbackUrl(raw);
  if (!u) return { error: "not-loopback", reason: raw };
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  return { base: u.origin, host: u.host, port };
}

/** The address Radica's Follow field takes for gerda: `gerda@<host:port>`. */
export const followAddress = (host, user = GERDA) => `${user.username}@${host}`;

const STATUS_ID = /^[0-9A-Za-z]{10,40}$/;
const LOCAL_STATUS_PATH = /^\/(?:@[^/]+|users\/[^/]+)\/statuses\/([0-9A-Za-z]{10,40})\/?$/;

/** A status argument → `{ id }` (a GoToSocial id, or a URL of a status on this GoToSocial: `/@user/statuses/<id>` or
 *  `/users/<user>/statuses/<id>`) or `{ url }` (another loopback URL, to look up through GoToSocial's search). Throws
 *  on anything else; never yields a non-loopback URL. `gts`: `gtsFromStatus`'s result. */
export function parseStatusTarget(raw, gts) {
  const s = String(raw ?? "").trim();
  if (STATUS_ID.test(s)) return { id: s };
  if (!/^https?:\/\//i.test(s)) throw new Error(`${JSON.stringify(s)} is neither a status id nor an http(s) URL`);
  const u = loopbackUrl(s);
  if (!u) throw new Error(`refusing ${s}: only loopback URLs (this testnet's GoToSocial or bridge), never another server`);
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const m = LOCAL_STATUS_PATH.exec(u.pathname);
  // the same port on a loopback host is this GoToSocial (localhost:7748 and 127.0.0.1:7748 alike)
  if (m && port === gts.port && !u.hostname.endsWith(".localhost")) return { id: m[1] };
  u.hash = "";
  return { url: u.href };
}

/** The `POST /api/v1/statuses` body: public, optional content warning, sensitive flag and reply. */
export function statusBody({ text, cw, sensitive = false, inReplyToId } = {}) {
  return {
    status: text,
    visibility: "public",
    ...(cw ? { spoiler_text: cw } : {}),
    ...(sensitive ? { sensitive: true } : {}),
    ...(inReplyToId ? { in_reply_to_id: inReplyToId } : {}),
  };
}

/** A reply's text with `@<acct> ` in front, as Mastodon clients do (the author is notified, the bridge delivers it),
 *  unless the text names them already or `acct` is gerda's own. */
export function withMention(text, acct, user = GERDA) {
  const a = String(acct ?? "").replace(/^@/, "");
  if (!a || a.toLowerCase() === user.username.toLowerCase()) return text;
  const re = new RegExp(`(^|[^\\w@])@${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-]*\\w)`, "i");
  return re.test(text) ? text : `@${a} ${text}`;
}

/** A status's HTML content as one line of plain text. */
export function htmlToText(html) {
  return String(html ?? "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>\s*<p[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

const clip = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One notification as printed lines: id, type, time, who; for one with a status, its id (to reply or like), URL, text. */
export function formatNotification(n) {
  const who = n?.account?.acct ? `@${n.account.acct}` : "?";
  const lines = [`${n?.id ?? "?"}  ${String(n?.type ?? "?").padEnd(14)} ${n?.created_at ?? ""}  ${who}`];
  if (n?.status) {
    const s = n.status;
    lines.push(`    status ${s.id}  ${s.url ?? s.uri ?? ""}`);
    const cw = s.spoiler_text ? `[CW: ${s.spoiler_text}] ` : "";
    const body = htmlToText(s.content);
    if (cw || body) lines.push(`    ${clip(cw + body)}`);
  } else if (n?.account?.url) lines.push(`    ${n.account.url}`);
  return lines;
}

/** The "no running testnet fedlink" message for `gtsFromStatus`'s error. */
export function notRunningText(found, { dir, statusFile, harness = false }) {
  const hint = harness ? START_HINT_HARNESS : START_HINT;
  switch (found.error) {
    case "no-status":
      return `No testnet fedlink in ${dir}: ${statusFile} does not exist. ${hint[0].toUpperCase()}${hint.slice(1)}.`;
    case "off":
      return `The testnet's fedlink is off (${statusFile}): ${found.reason}\n${hint[0].toUpperCase()}${hint.slice(1)}.`;
    case "not-loopback":
      return `Refusing GoToSocial at ${found.reason} (${statusFile}): ${GERDA.username} only posts to a loopback GoToSocial.`;
    default:
      return `${statusFile} is not a fedlink status this tool understands. ${hint[0].toUpperCase()}${hint.slice(1)}.`;
  }
}

/** Run the tool: `argv` (after the script), `env`; prints through `io.out` / `io.err`. Resolves with the exit code. */
export async function runGerda(argv, env = process.env, { root = CHECKOUT_ROOT, out = console.log, err = console.error } = {}) {
  let o, dir;
  try {
    o = parseGerdaArgs(argv);
    if (o.help) {
      out(GERDA_USAGE);
      return 0;
    }
    dir = gerdaStateDir(o, env, root);
  } catch (e) {
    err(`${e.message}\n\n${GERDA_USAGE}`);
    return 2;
  }
  const P = testnetPaths(root, dir);
  let status = null;
  if (fs.existsSync(P.fedlinkStatus)) {
    try {
      status = JSON.parse(fs.readFileSync(P.fedlinkStatus, "utf8"));
    } catch {
      status = "unreadable";
    }
  }
  const gts = gtsFromStatus(status);
  if (gts.error) {
    err(notRunningText(gts, { dir, statusFile: P.fedlinkStatus, harness: o.harness }));
    return 1;
  }
  const hint = o.harness ? START_HINT_HARNESS : START_HINT;
  const token = readToken(P.gtsToken);
  if (!token) {
    err(`${GERDA.username} has no saved token (${P.gtsToken}): the testnet's fedlink did not finish seeding her. Restart it, ${hint}.`);
    return 1;
  }
  try {
    const res = await fetch(`${gts.base}/api/v1/instance`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    err(`GoToSocial at ${gts.base} does not answer (${e.cause?.code ?? e.message}): the testnet's fedlink is not running (${P.fedlinkStatus} is from a run that ended?). ${hint[0].toUpperCase()}${hint.slice(1)}.`);
    return 1;
  }
  const api = gtsApi(gts.base, token);
  try {
    let me;
    try {
      me = await api("GET", "/v1/accounts/verify_credentials");
    } catch (e) {
      if (/HTTP 401/.test(e.message)) {
        err(`GoToSocial refused ${GERDA.username}'s saved token (${P.gtsToken}): restart the testnet (it signs her in again).`);
        return 1;
      }
      throw e;
    }
    if (me?.username !== GERDA.username) {
      err(`The token in ${P.gtsToken} belongs to ${me?.username ?? "nobody"}, not ${GERDA.username}: refusing to post.`);
      return 1;
    }
    const resolve = async (raw) => {
      const t = parseStatusTarget(raw, gts);
      if (t.id) return await api("GET", `/v1/statuses/${encodeURIComponent(t.id)}`);
      const q = new URLSearchParams({ q: t.url, resolve: "true", type: "statuses", limit: "1" });
      const found = (await api("GET", `/v2/search?${q}`))?.statuses?.[0];
      if (!found) throw new Error(`GoToSocial found no status at ${t.url}`);
      return found;
    };
    if (o.cmd === "whoami") {
      out(`@${me.username}@${gts.host}${me.display_name ? `  (${me.display_name})` : ""}`);
      out(`follow address: ${followAddress(gts.host)}   (Radica: Identity → Fediverse → Follow)`);
      out(`profile:        ${me.url ?? `${gts.base}/@${me.username}`}`);
      out(`GoToSocial:     ${gts.base}`);
      out(`state:          ${dir}`);
      out(`followers ${me.followers_count ?? "?"}, following ${me.following_count ?? "?"}, statuses ${me.statuses_count ?? "?"}`);
    } else if (o.cmd === "notifications") {
      const list = (await api("GET", `/v1/notifications?limit=${o.limit}`)) ?? [];
      if (!list.length) out(`${GERDA.username} has no notifications yet.`);
      for (const n of list) for (const line of formatNotification(n)) out(line);
    } else if (o.cmd === "like") {
      const s = await resolve(o.target);
      const liked = await api("POST", `/v1/statuses/${encodeURIComponent(s.id)}/favourite`);
      out(`liked ${liked?.id ?? s.id}  ${liked?.url ?? s.url ?? s.uri ?? ""}  by @${s.account?.acct ?? "?"}`);
    } else {
      let text = o.text;
      let parent = null;
      if (o.target) {
        parent = await resolve(o.target);
        if (o.mention) text = withMention(text, parent.account?.acct);
      }
      const s = await api("POST", "/v1/statuses", statusBody({ text, cw: o.cw, sensitive: o.sensitive, inReplyToId: parent?.id }));
      out(`posted ${s.id}  ${s.url ?? s.uri ?? ""}`);
      if (parent) out(`  in reply to ${parent.id} by @${parent.account?.acct ?? "?"}`);
      if (s.spoiler_text) out(`  CW: ${s.spoiler_text}`);
      if (s.sensitive) out("  sensitive");
    }
    return 0;
  } catch (e) {
    err(`${GERDA.username}: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exitCode = await runGerda(process.argv.slice(2));
}
