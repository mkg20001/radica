// Run with: npm test
// TASK-102 test-2 (core-6): `npm run testnet:gerda` (scripts/gerda.mjs), posting as gerda on a running testnet's
// GoToSocial. Argument parsing, the state dir, the loopback rules (a GoToSocial or status URL elsewhere, e.g. the
// production bridge, is refused), the request bodies and printed text, and `runGerda` end to end against a fake
// GoToSocial on an ephemeral loopback port (every fetch recorded: nothing ever leaves loopback). No testnet is started.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import {
  GERDA_USAGE,
  GerdaUsageError,
  HARNESS_STATE_DIR,
  START_HINT,
  START_HINT_HARNESS,
  followAddress,
  formatNotification,
  gerdaStateDir,
  gtsFromStatus,
  htmlToText,
  isLoopbackHost,
  loopbackUrl,
  notRunningText,
  parseGerdaArgs,
  parseStatusTarget,
  runGerda,
  statusBody,
  withMention,
} from "../scripts/gerda.mjs";
import { GERDA } from "../scripts/testnet-lib.mjs";

const ROOT = path.join(path.sep, "work", "radica");
const ID = "01JFQ3ZK8T4M6N2P0R5S7V9W1X"; // a GoToSocial ULID
const GTS = { base: "http://localhost:7733", host: "localhost:7733", port: 7733 };

const usageErr = (re: RegExp) => (e: unknown) => e instanceof GerdaUsageError && re.test((e as Error).message);

// ---------------------------------------------------------------- arguments

test("parseGerdaArgs: post with --cw / --sensitive / --reply; words after the text are joined", () => {
  assert.deepEqual(parseGerdaArgs(["post", "hello radica"]), { cmd: "post", text: "hello radica", sensitive: false, mention: true, limit: 20, harness: false, help: false });
  assert.equal(parseGerdaArgs(["post", "hello", "radica", "folks"]).text, "hello radica folks", "a forgotten quote still posts");
  const o = parseGerdaArgs(["post", "spoiler", "--cw", "film ending", "--sensitive", "--reply", ID]);
  assert.deepEqual([o.cmd, o.text, o.cw, o.sensitive, o.target], ["post", "spoiler", "film ending", true, ID]);
  // --name=value form
  const eq = parseGerdaArgs(["post", "x", "--cw=a=b", `--reply=${ID}`]);
  assert.deepEqual([eq.cw, eq.target], ["a=b", ID]);
  // options before the command, --harness anywhere
  assert.equal(parseGerdaArgs(["--harness", "whoami"]).harness, true);
  assert.equal(parseGerdaArgs(["whoami", "--harness"]).harness, true);
  // `--` ends the options: a text that starts with a dash
  assert.equal(parseGerdaArgs(["post", "--", "--sensitive is a flag"]).text, "--sensitive is a flag");
  assert.equal(parseGerdaArgs(["post", "-"]).text, "-", "a lone dash is a word");
  assert.equal(parseGerdaArgs(["post", "  padded  "]).text, "padded");
});

test("parseGerdaArgs: reply <target> <text> equals post <text> --reply <target>", () => {
  const a = parseGerdaArgs(["reply", ID, "nice", "post", "--cw", "cw", "--sensitive"]);
  const b = parseGerdaArgs(["post", "nice post", "--reply", ID, "--cw", "cw", "--sensitive"]);
  assert.deepEqual(a, b);
  assert.equal(a.cmd, "post");
  const url = "http://localhost:7731/users/alice_testnet/statuses/abc";
  assert.equal(parseGerdaArgs(["reply", url, "hi"]).target, url);
  assert.equal(parseGerdaArgs(["reply", ID, "hi", "--no-mention"]).mention, false);
  assert.throws(() => parseGerdaArgs(["reply", ID]), usageErr(/reply needs a text/));
  assert.throws(() => parseGerdaArgs(["reply"]), usageErr(/reply's status needs a status id or URL/));
  assert.throws(() => parseGerdaArgs(["reply", " ", "hi"]), usageErr(/needs a status id or URL/));
  assert.throws(() => parseGerdaArgs(["reply", ID, "hi", "--reply", ID]), usageErr(/reply takes the status as its first argument/));
  assert.throws(() => parseGerdaArgs(["post", "hi", "--reply", " "]), usageErr(/--reply needs a status id or URL/));
});

test("parseGerdaArgs: like, notifications (--limit 1..80), whoami, help", () => {
  assert.deepEqual([parseGerdaArgs(["like", ID]).cmd, parseGerdaArgs(["like", ID]).target], ["like", ID]);
  assert.throws(() => parseGerdaArgs(["like"]), usageErr(/like takes one status id or URL/));
  assert.throws(() => parseGerdaArgs(["like", ID, ID]), usageErr(/like takes one/));
  assert.equal(parseGerdaArgs(["notifications"]).limit, 20);
  assert.equal(parseGerdaArgs(["notifications", "--limit", "5"]).limit, 5);
  assert.equal(parseGerdaArgs(["notifications", "--limit=80"]).limit, 80);
  for (const bad of ["0", "81", "-1", "x", "05", "1.5", ""]) assert.throws(() => parseGerdaArgs(["notifications", "--limit", bad]), usageErr(/--limit must be 1\.\.80/), bad);
  assert.throws(() => parseGerdaArgs(["notifications", "extra"]), usageErr(/notifications takes no arguments \(got extra\)/));
  assert.equal(parseGerdaArgs(["whoami"]).cmd, "whoami");
  assert.throws(() => parseGerdaArgs(["whoami", "me"]), usageErr(/whoami takes no arguments/));
  // --help anywhere wins, even over an unknown command or a missing one
  for (const argv of [["--help"], ["-h"], ["post", "--help"], ["bogus", "-h"]]) {
    const h = parseGerdaArgs(argv);
    assert.deepEqual([h.help, h.cmd], [true, null], argv.join(" "));
  }
});

test("parseGerdaArgs: bad command lines throw GerdaUsageError naming the problem", () => {
  for (const [argv, re] of [
    [[], /no command/],
    [["--harness"], /no command/],
    [["toot", "hi"], /unknown command toot \(one of post, reply, like, notifications, whoami\)/],
    [["post"], /post needs a text/],
    [["post", "   "], /post needs a text/],
    [["post", "hi", "--bogus"], /unknown option --bogus/],
    [["post", "hi", "-x"], /unknown option -x/],
    [["post", "hi", "--cw"], /--cw needs a value/],
    [["post", "hi", "--cw", " "], /--cw needs a warning text/],
    [["post", "hi", "--cw", "a", "--cw", "b"], /--cw given twice/],
    [["post", "hi", "--reply", ID, `--reply=${ID}`], /--reply given twice/],
    [["post", "hi", "--sensitive=yes"], /--sensitive takes no value/],
    [["--harness=1", "whoami"], /--harness takes no value/],
    [["like", ID, "--cw", "x"], /--cw only goes with post or reply/],
    [["like", ID, "--sensitive"], /--sensitive only goes with post or reply/],
    [["whoami", "--reply", ID], /--reply only goes with post or reply/],
    [["notifications", "--no-mention"], /--no-mention only goes with post or reply/],
    [["post", "hi", "--limit", "5"], /--limit only goes with notifications/],
    [["notifications", "--limit", "5", "--limit", "6"], /--limit given twice/],
  ] as const) {
    assert.throws(() => parseGerdaArgs([...argv]), usageErr(re), argv.join(" "));
  }
});

test("gerdaStateDir: .testnet by default, RADICA_TESTNET_DIR as the runner reads it, --harness; both refused", () => {
  assert.equal(gerdaStateDir({ harness: false }, {}, ROOT), path.join(ROOT, ".testnet"));
  assert.equal(gerdaStateDir({ harness: false }, { RADICA_TESTNET_DIR: "" }, ROOT), path.join(ROOT, ".testnet"));
  assert.equal(gerdaStateDir({ harness: true }, {}, ROOT), path.join(ROOT, ".testnet-harness", "testnet"));
  assert.equal(HARNESS_STATE_DIR, path.join(".testnet-harness", "testnet"));
  assert.equal(gerdaStateDir({ harness: false }, { RADICA_TESTNET_DIR: "scratch/tn" }, ROOT), path.join(ROOT, "scratch", "tn"), "relative to the checkout");
  const abs = path.join(path.sep, "tmp", "tn");
  assert.equal(gerdaStateDir({ harness: false }, { RADICA_TESTNET_DIR: abs }, ROOT), abs);
  assert.throws(() => gerdaStateDir({ harness: true }, { RADICA_TESTNET_DIR: abs }, ROOT), usageErr(/--harness and RADICA_TESTNET_DIR .* both name a testnet/));
  // the runner's refusals hold (the checkout itself or a parent)
  assert.throws(() => gerdaStateDir({ harness: false }, { RADICA_TESTNET_DIR: "." }, ROOT), /must not be the checkout/);
  assert.throws(() => gerdaStateDir({ harness: false }, { RADICA_TESTNET_DIR: ".." }, ROOT), /must not be the checkout/);
});

// ---------------------------------------------------------------- loopback rules

test("isLoopbackHost: localhost, *.localhost, 127.0.0.0/8, ::1; nothing else (production bridge included)", () => {
  for (const h of ["localhost", "LOCALHOST", "localhost.", "radica.localhost", "a.b.localhost", "127.0.0.1", "127.1.2.3", "127.255.255.255", "::1", "[::1]", "0:0:0:0:0:0:0:1"])
    assert.equal(isLoopbackHost(h), true, h);
  for (const h of ["freenet-fedlink.com", "radica.freenet-fedlink.com", "localhost.evil.com", "evil-localhost", "mylocalhost", "127.0.0.1.evil.com", "127.0.0.256", "127.0.0", "128.0.0.1", "10.0.0.1", "0.0.0.0", "::", "::2", "::ffff:127.0.0.1", "", undefined, null])
    assert.equal(isLoopbackHost(h as never), false, String(h));
});

test("loopbackUrl: http(s) on a loopback host only, no credentials", () => {
  assert.equal(loopbackUrl("http://localhost:7733/x")?.host, "localhost:7733");
  assert.equal(loopbackUrl("https://127.0.0.1/")?.hostname, "127.0.0.1");
  assert.equal(loopbackUrl("http://[::1]:7731/")?.port, "7731");
  assert.equal(loopbackUrl("http://radica.localhost:7731/users/alice")?.hostname, "radica.localhost");
  // the URL parser's normal forms of 127.0.0.1 are loopback too
  assert.equal(loopbackUrl("http://2130706433:7733/")?.hostname, "127.0.0.1");
  for (const bad of [
    "https://freenet-fedlink.com/",
    "https://radica.freenet-fedlink.com/users/x",
    "http://127.0.0.1@freenet-fedlink.com/", // userinfo trick: the host is the production bridge
    "http://user:pw@localhost:7733/", // credentials refused even on loopback
    "http://localhost.freenet-fedlink.com/",
    "ftp://localhost/",
    "file:///etc/passwd",
    "ws://127.0.0.1:7530/",
    "javascript:alert(1)",
    "localhost:7733",
    "not a url",
    "",
  ])
    assert.equal(loopbackUrl(bad), null, bad);
});

test("gtsFromStatus: base/host/port of a loopback GoToSocial, else no-status / off / bad-status / not-loopback", () => {
  assert.deepEqual(gtsFromStatus({ ok: true, gts: { url: "http://localhost:7733" } }), GTS);
  assert.deepEqual(gtsFromStatus({ ok: true, gts: { url: "http://127.0.0.1:7733/" } }), { base: "http://127.0.0.1:7733", host: "127.0.0.1:7733", port: 7733 });
  assert.equal(gtsFromStatus({ ok: true, gts: { url: "http://localhost" } }).port, 80);
  assert.equal(gtsFromStatus({ ok: true, gts: { url: "https://localhost" } }).port, 443);
  assert.deepEqual(gtsFromStatus(null), { error: "no-status" });
  assert.deepEqual(gtsFromStatus(undefined), { error: "no-status" });
  assert.deepEqual(gtsFromStatus("unreadable"), { error: "bad-status" });
  assert.deepEqual(gtsFromStatus({ ok: false, reason: "gotosocial not found" }), { error: "off", reason: "gotosocial not found" });
  // a partly-off status (TASK-102: the bridge keeps running) is off for gerda: GoToSocial is stopped
  assert.deepEqual(gtsFromStatus({ ok: false, reason: "GTS died", bridge: { domain: "localhost:7731" } }), { error: "off", reason: "GTS died" });
  assert.equal(gtsFromStatus({ ok: false }).reason, "status.json says fedlink is off");
  assert.equal(gtsFromStatus({ ok: "true", gts: { url: "http://localhost:7733" } }).error, "off", "ok must be true exactly");
  for (const bad of [{ ok: true }, { ok: true, gts: {} }, { ok: true, gts: { url: "" } }, { ok: true, gts: { url: 7733 } }]) assert.deepEqual(gtsFromStatus(bad), { error: "bad-status" }, JSON.stringify(bad));
  for (const url of ["https://freenet-fedlink.com", "http://10.0.0.5:7733", "http://user@localhost:7733", "file:///x", "garbage"])
    assert.deepEqual(gtsFromStatus({ ok: true, gts: { url } }), { error: "not-loopback", reason: url }, url);
});

test("parseStatusTarget: an id, a status URL on this GoToSocial → { id }; another loopback URL → { url }; anything else throws", () => {
  assert.deepEqual(parseStatusTarget(ID, GTS), { id: ID });
  assert.deepEqual(parseStatusTarget(` ${ID} `, GTS), { id: ID });
  assert.deepEqual(parseStatusTarget(`http://localhost:7733/@gerda/statuses/${ID}`, GTS), { id: ID });
  assert.deepEqual(parseStatusTarget(`http://127.0.0.1:7733/users/gerda/statuses/${ID}/`, GTS), { id: ID }, "same port on another loopback name");
  // the bridge (another port, or a *.localhost persona domain) is looked up through GoToSocial's search
  const bridge = "http://localhost:7731/users/alice_testnet/statuses/abc#frag";
  assert.deepEqual(parseStatusTarget(bridge, GTS), { url: "http://localhost:7731/users/alice_testnet/statuses/abc" });
  assert.deepEqual(parseStatusTarget(`http://radica.localhost:7733/users/x/statuses/${ID}`, GTS), { url: `http://radica.localhost:7733/users/x/statuses/${ID}` });
  assert.deepEqual(parseStatusTarget(`http://localhost:7733/@gerda`, GTS), { url: "http://localhost:7733/@gerda" });
  // refused: the production bridge, any other server, non-http, credentials
  for (const bad of [
    `https://freenet-fedlink.com/users/alice/statuses/${ID}`,
    `https://radica.freenet-fedlink.com/@alice/statuses/${ID}`,
    `http://127.0.0.1@freenet-fedlink.com/@gerda/statuses/${ID}`,
    `http://mastodon.social/@x/statuses/${ID}`,
    `http://gerda:pw@localhost:7733/@gerda/statuses/${ID}`,
  ])
    assert.throws(() => parseStatusTarget(bad, GTS), /refusing .*only loopback URLs/, bad);
  for (const bad of ["freenet-fedlink.com/users/x/statuses/1", "short", "", "ftp://localhost/x", "has space in it!", undefined])
    assert.throws(() => parseStatusTarget(bad as never, GTS), /neither a status id nor an http\(s\) URL/, String(bad));
});

// ---------------------------------------------------------------- bodies and text

test("statusBody: public, spoiler/sensitive/reply only when given", () => {
  assert.deepEqual(statusBody({ text: "hi" }), { status: "hi", visibility: "public" });
  assert.deepEqual(statusBody({ text: "hi", cw: "cw", sensitive: true, inReplyToId: ID }), { status: "hi", visibility: "public", spoiler_text: "cw", sensitive: true, in_reply_to_id: ID });
  assert.deepEqual(statusBody({ text: "hi", cw: "", sensitive: false, inReplyToId: null as never }), { status: "hi", visibility: "public" });
});

test("withMention: @author in front unless named already or gerda herself", () => {
  const a = "alice_testnet@radica.localhost:7731";
  assert.equal(withMention("nice", a), `@${a} nice`);
  assert.equal(withMention("nice", `@${a}`), `@${a} nice`, "a leading @ in acct");
  assert.equal(withMention(`@${a} nice`, a), `@${a} nice`);
  assert.equal(withMention(`thanks @${a.toUpperCase()}!`, a), `thanks @${a.toUpperCase()}!`, "case-insensitive");
  assert.equal(withMention("cc @alice_testnet@radica.localhost:77310", a), `@${a} cc @alice_testnet@radica.localhost:77310`, "a longer handle is not a mention");
  assert.equal(withMention("x@alice_testnet@radica.localhost:7731", a), `@${a} x@alice_testnet@radica.localhost:7731`, "inside a word is not a mention");
  assert.equal(withMention("hi", "gerda"), "hi");
  assert.equal(withMention("hi", "GERDA"), "hi");
  assert.equal(withMention("hi", ""), "hi");
  assert.equal(withMention("hi", undefined as never), "hi");
  assert.equal(withMention("a+b?", "c.d+e(f)"), "@c.d+e(f) a+b?", "regex characters in acct are literal");
});

test("htmlToText and formatNotification: one plain line per status, ids to reply to", () => {
  assert.equal(htmlToText("<p>Hello <a href='x'>@bob</a></p><p>second&nbsp;</p>"), "Hello @bob second&nbsp;");
  assert.equal(htmlToText("a<br>b<br/>c &lt;3 &amp;&quot;x&quot; it&#39;s &#x27;q&#x27; &apos;"), "a b c <3 &\"x\" it's 'q' '");
  assert.equal(htmlToText("&amp;lt;"), "&lt;", "&amp; decoded last");
  assert.equal(htmlToText(null), "");
  const mention = {
    id: "N1",
    type: "mention",
    created_at: "2026-12-13T10:00:00Z",
    account: { acct: "alice_testnet@radica.localhost:7731" },
    status: { id: ID, url: "http://localhost:7731/s/1", spoiler_text: "cw", content: `<p>${"x".repeat(200)}</p>` },
  };
  const lines = formatNotification(mention);
  assert.equal(lines.length, 3);
  assert.equal(lines[0], `N1  ${"mention".padEnd(14)} 2026-12-13T10:00:00Z  @alice_testnet@radica.localhost:7731`);
  assert.equal(lines[1], `    status ${ID}  http://localhost:7731/s/1`);
  assert.ok(lines[2].startsWith("    [CW: cw] xxx") && lines[2].endsWith("…") && lines[2].length === 4 + 140);
  assert.deepEqual(formatNotification({ id: "N2", type: "follow", created_at: "t", account: { acct: "bob", url: "http://localhost:7731/users/bob" } }), [`N2  ${"follow".padEnd(14)} t  @bob`, "    http://localhost:7731/users/bob"]);
  assert.deepEqual(formatNotification({}), [`?  ${"?".padEnd(14)}   ?`]);
  assert.deepEqual(formatNotification({ id: "N3", type: "favourite", status: { id: "S", uri: "u", content: "" } }).slice(1), ["    status S  u"]);
});

test("followAddress and notRunningText", () => {
  assert.equal(followAddress("localhost:7733"), "gerda@localhost:7733");
  assert.equal(followAddress("h", { ...GERDA, username: "x" }), "x@h");
  const ctx = { dir: "/s", statusFile: "/s/fedlink/status.json" };
  assert.match(notRunningText({ error: "no-status" }, ctx), /^No testnet fedlink in \/s: \/s\/fedlink\/status\.json does not exist\. Start a testnet/);
  assert.match(notRunningText({ error: "off", reason: "gotosocial not found" }, ctx), /fedlink is off \(\/s\/fedlink\/status\.json\): gotosocial not found\nStart/);
  assert.match(notRunningText({ error: "not-loopback", reason: "https://freenet-fedlink.com" }, ctx), /^Refusing GoToSocial at https:\/\/freenet-fedlink\.com .*only posts to a loopback GoToSocial\.$/);
  assert.match(notRunningText({ error: "bad-status" }, ctx), /is not a fedlink status this tool understands/);
  assert.ok(notRunningText({ error: "no-status" }, { ...ctx, harness: true }).includes(START_HINT_HARNESS.slice(1)));
  assert.ok(notRunningText({ error: "no-status" }, ctx).includes(START_HINT.slice(1)));
  assert.match(GERDA_USAGE, /post .*--cw.*--sensitive.*--reply/);
  assert.match(GERDA_USAGE, /Non-loopback URLs are refused/);
});

test("START_HINT / START_HINT_HARNESS (TASK-104): plain commands, no bare --fedlink, --no-fedlink only as the reason", () => {
  const bareFedlink = /(?<!no-)--fedlink/;
  for (const [name, hint] of [["START_HINT", START_HINT], ["START_HINT_HARNESS", START_HINT_HARNESS]] as const) {
    assert.doesNotMatch(hint, bareFedlink, `${name} still tells people to pass --fedlink`);
    assert.ok(hint.includes("`--no-fedlink`"), `${name} names --no-fedlink as why fedlink may be off`);
    assert.match(hint, /fedlink is on unless/, name);
  }
  assert.ok(START_HINT.includes("`nix run .#desktop-testnet`"), "START_HINT names the plain nix command");
  assert.ok(START_HINT.includes("`npm run testnet`"), "START_HINT names the plain npm command");
  assert.ok(START_HINT_HARNESS.includes("`npm run app:testnet-headless -- run --hold`"), "START_HINT_HARNESS names the plain harness command");
  // every message built from them stays free of a bare --fedlink
  const ctx = { dir: "/s", statusFile: "/s/fedlink/status.json" };
  for (const error of ["no-status", "off", "bad-status"])
    for (const harness of [false, true]) assert.doesNotMatch(notRunningText({ error, reason: "r" }, { ...ctx, harness }), bareFedlink);
});

// ---------------------------------------------------------------- runGerda end to end (fake GoToSocial)

type Req = { method: string; url: string; auth?: string; body?: unknown };

/** A fake GoToSocial on 127.0.0.1:<ephemeral>: the routes gerda.mjs uses, every request recorded. */
async function fakeGts(opts: { me?: unknown; credsStatus?: number } = {}) {
  const reqs: Req[] = [];
  const me = opts.me ?? { id: "A1", username: "gerda", display_name: "Gerda (GoToSocial)", url: "", followers_count: 1, following_count: 2, statuses_count: 3 };
  const alice = { acct: "alice_testnet@radica.localhost:7731" };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      reqs.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
      const json = (code: number, v: unknown) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(v));
      };
      const u = req.url!;
      if (u === "/api/v1/instance") return json(200, { uri: "localhost" });
      if (u === "/api/v1/accounts/verify_credentials") return opts.credsStatus ? json(opts.credsStatus, { error: "no" }) : json(200, me);
      if (req.method === "GET" && u === `/api/v1/statuses/${ID}`) return json(200, { id: ID, url: `http://x/${ID}`, account: alice });
      if (req.method === "GET" && u.startsWith("/api/v2/search?")) {
        const q = new URL(u, "http://h").searchParams.get("q");
        return json(200, { statuses: q?.includes("missing") ? [] : [{ id: "S2", url: q, account: alice }] });
      }
      if (req.method === "POST" && u === "/api/v1/statuses") {
        const b = JSON.parse(raw);
        return json(200, { id: "NEW", url: "http://localhost/@gerda/statuses/NEW", spoiler_text: b.spoiler_text ?? "", sensitive: !!b.sensitive });
      }
      if (req.method === "POST" && /^\/api\/v1\/statuses\/[^/]+\/favourite$/.test(u)) return json(200, { id: u.split("/")[4], url: "liked-url" });
      if (u.startsWith("/api/v1/notifications")) return json(200, [{ id: "N1", type: "mention", created_at: "t", account: alice, status: { id: ID, url: "su", content: "<p>hi gerda</p>" } }]);
      json(404, { error: "not found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { reqs, port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A state dir with status.json (`status`, or none with `undefined`) and gerda's token (`token`, or none). */
function stateDir(status: unknown, token: string | null = "TOK") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "radica-gerda-test-"));
  mkdirSync(path.join(dir, "fedlink", "gts"), { recursive: true });
  if (status !== undefined) writeFileSync(path.join(dir, "fedlink", "status.json"), typeof status === "string" ? status : JSON.stringify(status));
  if (token !== null) writeFileSync(path.join(dir, "fedlink", "gts", "token.json"), JSON.stringify({ token, user: "gerda" }));
  return dir;
}

/** runGerda with captured output; every fetch URL recorded (and asserted loopback). */
async function run(argv: string[], dir: string) {
  const out: string[] = [];
  const err: string[] = [];
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    fetched.push(url);
    if (!loopbackUrl(url)) throw new Error(`test: non-loopback fetch ${url}`);
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const code = await runGerda(argv, { RADICA_TESTNET_DIR: dir }, { root: ROOT, out: (s: string) => out.push(s), err: (s: string) => err.push(s) });
    return { code, out: out.join("\n"), err: err.join("\n"), fetched };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("runGerda: bad arguments exit 2 with the usage, --help exits 0; nothing is fetched", async () => {
  const dir = stateDir(undefined);
  try {
    const bad = await run(["toot"], dir);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /unknown command toot[\s\S]*Usage: npm run testnet:gerda/);
    const help = await run(["--help"], dir);
    assert.deepEqual([help.code, help.out], [0, GERDA_USAGE]);
    assert.deepEqual([...bad.fetched, ...help.fetched], []);
    // --harness with RADICA_TESTNET_DIR set is ambiguous
    assert.equal((await run(["--harness", "whoami"], dir)).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runGerda: no / off / unreadable / non-loopback status.json, no token, a dead GoToSocial → exit 1, never off loopback", async () => {
  const cases: [unknown, string | null, RegExp][] = [
    [undefined, "TOK", /No testnet fedlink in .*status\.json does not exist/],
    [{ ok: false, reason: "gotosocial not found" }, "TOK", /fedlink is off .*gotosocial not found/],
    ["{not json", "TOK", /not a fedlink status this tool understands/],
    [{ ok: true, gts: { url: "https://freenet-fedlink.com" } }, "TOK", /Refusing GoToSocial at https:\/\/freenet-fedlink\.com/],
    [{ ok: true, gts: { url: "http://localhost:7733" } }, null, /gerda has no saved token .*Restart it, start a testnet: `nix run \.#desktop-testnet`.*unless it was started with `--no-fedlink`\.$/],
  ];
  for (const [status, token, re] of cases) {
    const dir = stateDir(status, token);
    try {
      const r = await run(["whoami"], dir);
      assert.equal(r.code, 1, String(re));
      assert.match(r.err, re);
      assert.doesNotMatch(r.err, /(?<!no-)--fedlink/, "no bare --fedlink in the hint");
      assert.deepEqual(r.fetched, [], "refused before any request");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // a status.json from a run that ended: the GoToSocial port does not answer
  const gone = http.createServer();
  await new Promise<void>((r) => gone.listen(0, "127.0.0.1", r));
  const port = (gone.address() as AddressInfo).port;
  await new Promise<void>((r) => gone.close(() => r()));
  const dir = stateDir({ ok: true, gts: { url: `http://127.0.0.1:${port}` } });
  try {
    const r = await run(["whoami"], dir);
    assert.equal(r.code, 1);
    assert.match(r.err, /does not answer .*the testnet's fedlink is not running/);
    assert.deepEqual(r.fetched, [`http://127.0.0.1:${port}/api/v1/instance`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runGerda: a refused token (401) or another user's token → exit 1, nothing posted", async () => {
  for (const [opts, re] of [
    [{ credsStatus: 401 }, /GoToSocial refused gerda's saved token .*: restart the testnet \(it signs her in again\)\.$/],
    [{ me: { username: "admin" } }, /belongs to admin, not gerda: refusing to post/],
  ] as const) {
    const gts = await fakeGts(opts);
    const dir = stateDir({ ok: true, gts: { url: `http://127.0.0.1:${gts.port}` } });
    try {
      const r = await run(["post", "hi"], dir);
      assert.equal(r.code, 1);
      assert.match(r.err, re);
      assert.ok(!gts.reqs.some((q) => q.method === "POST"), "no write");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await gts.close();
    }
  }
});

test("runGerda: whoami, post, reply (mention + in_reply_to_id), like by URL, notifications against a loopback GoToSocial", async () => {
  const gts = await fakeGts();
  const base = `http://127.0.0.1:${gts.port}`;
  const dir = stateDir({ ok: true, gts: { url: base } });
  try {
    const who = await run(["whoami"], dir);
    assert.equal(who.code, 0, who.err);
    assert.match(who.out, new RegExp(`^@gerda@127\\.0\\.0\\.1:${gts.port}  \\(Gerda \\(GoToSocial\\)\\)`));
    assert.match(who.out, new RegExp(`follow address: gerda@127\\.0\\.0\\.1:${gts.port}`));
    assert.match(who.out, /followers 1, following 2, statuses 3/);

    const post = await run(["post", "hello", "--cw", "test", "--sensitive"], dir);
    assert.equal(post.code, 0, post.err);
    assert.match(post.out, /^posted NEW /);
    assert.match(post.out, /CW: test/);
    assert.match(post.out, /sensitive/);
    let sent = gts.reqs.filter((q) => q.method === "POST" && q.url === "/api/v1/statuses").at(-1)!;
    assert.deepEqual(sent.body, { status: "hello", visibility: "public", spoiler_text: "test", sensitive: true });
    assert.equal(sent.auth, "Bearer TOK", "gerda's saved token");

    const reply = await run(["reply", ID, "nice post"], dir);
    assert.equal(reply.code, 0, reply.err);
    sent = gts.reqs.filter((q) => q.method === "POST" && q.url === "/api/v1/statuses").at(-1)!;
    assert.deepEqual(sent.body, { status: "@alice_testnet@radica.localhost:7731 nice post", visibility: "public", in_reply_to_id: ID });
    assert.match(reply.out, new RegExp(`in reply to ${ID} by @alice_testnet@radica\\.localhost:7731`));

    const plain = await run(["reply", ID, "nice", "--no-mention"], dir);
    assert.equal(plain.code, 0);
    assert.equal((gts.reqs.filter((q) => q.url === "/api/v1/statuses").at(-1)!.body as { status: string }).status, "nice");

    // a Radica post's URL on the bridge: looked up through GoToSocial's search, then liked
    const bridgeUrl = "http://localhost:7731/users/alice_testnet/statuses/abc";
    const like = await run(["like", bridgeUrl], dir);
    assert.equal(like.code, 0, like.err);
    const search = gts.reqs.find((q) => q.url.startsWith("/api/v2/search?"))!;
    const sp = new URL(search.url, "http://h").searchParams;
    assert.deepEqual([sp.get("q"), sp.get("resolve"), sp.get("type"), sp.get("limit")], [bridgeUrl, "true", "statuses", "1"]);
    assert.ok(gts.reqs.some((q) => q.method === "POST" && q.url === "/api/v1/statuses/S2/favourite"));
    assert.match(like.out, /^liked S2 /);
    // gerda only talks to GoToSocial: the bridge URL itself is never fetched
    assert.ok(!like.fetched.some((u) => u.startsWith("http://localhost:7731")));

    const missing = await run(["like", "http://localhost:7731/missing"], dir);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /GoToSocial found no status at http:\/\/localhost:7731\/missing/);

    const notes = await run(["notifications", "--limit", "3"], dir);
    assert.equal(notes.code, 0, notes.err);
    assert.ok(gts.reqs.some((q) => q.url === "/api/v1/notifications?limit=3"));
    assert.match(notes.out, new RegExp(`status ${ID}  su\\n    hi gerda`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await gts.close();
  }
});

test("runGerda: a production-bridge status URL is refused (exit 1) before anything is posted", async () => {
  const gts = await fakeGts();
  const dir = stateDir({ ok: true, gts: { url: `http://127.0.0.1:${gts.port}` } });
  try {
    for (const argv of [
      ["reply", `https://freenet-fedlink.com/users/alice/statuses/${ID}`, "hi"],
      ["like", `https://radica.freenet-fedlink.com/@alice/statuses/${ID}`],
      ["post", "hi", "--reply", `http://127.0.0.1@freenet-fedlink.com/@x/statuses/${ID}`],
    ]) {
      const r = await run(argv, dir);
      assert.equal(r.code, 1, argv.join(" "));
      assert.match(r.err, /^gerda: refusing .*only loopback URLs/);
      assert.ok(r.fetched.every((u) => u.startsWith(`http://127.0.0.1:${gts.port}/`)), "only the loopback GoToSocial");
    }
    assert.ok(!gts.reqs.some((q) => q.method === "POST"), "nothing posted or liked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await gts.close();
  }
});
