// Run with: npm test
// TASK-093 test-1: the RADICA_WEB_URL override of the Node client (src/nodeAddress.ts) and what follows from it.
import test from "node:test";
import assert from "node:assert/strict";
import { nodeOverride, offNodeHost, parseWebUrl, webUrlError } from "../src/nodeAddress.ts";
import { appPath, RADICA_APP_PATH } from "../src/whoiam.ts";

const KEY = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw"; // same key as target.rs's table
const PREFIX = "Radica: RADICA_WEB_URL must be http://127.0.0.1:<port>/v1/contract/web/<key>/ (got ";

/** Run `fn` with RADICA_WEB_URL set to `value` (undefined: unset), restoring the caller's value. */
function withEnv<T>(value: string | undefined, fn: () => T): T {
  const had = Object.prototype.hasOwnProperty.call(process.env, "RADICA_WEB_URL");
  const old = process.env.RADICA_WEB_URL;
  if (value === undefined) delete process.env.RADICA_WEB_URL;
  else process.env.RADICA_WEB_URL = value;
  try {
    return fn();
  } finally {
    if (had) process.env.RADICA_WEB_URL = old;
    else delete process.env.RADICA_WEB_URL;
  }
}

/** Run `fn` as if in a page served at `href`. */
function inPage<T>(href: string, fn: () => T): T {
  (globalThis as { location?: URL }).location = new URL(href);
  try {
    return fn();
  } finally {
    delete (globalThis as { location?: URL }).location;
  }
}

test("parseWebUrl: loopback contract URLs with an explicit port are accepted (same table as target.rs)", () => {
  const ok = (url: string, host: string) => assert.deepEqual(parseWebUrl(url), { host, appPath: `/v1/contract/web/${KEY}/` }, url);
  ok(`http://127.0.0.1:7510/v1/contract/web/${KEY}/`, "127.0.0.1:7510");
  ok(`http://localhost:7510/v1/contract/web/${KEY}/`, "localhost:7510");
  ok(`http://127.0.0.1:7510/v1/contract/web/${KEY}`, "127.0.0.1:7510"); // trailing slash normalised
  ok(`http://127.0.0.1:1/v1/contract/web/${KEY}/`, "127.0.0.1:1");
  ok(`http://127.0.0.1:65535/v1/contract/web/${KEY}/`, "127.0.0.1:65535");
  // key length bounds: 32 and 64 base58 characters
  assert.equal(parseWebUrl(`http://127.0.0.1:7510/v1/contract/web/${"1".repeat(32)}/`).appPath, `/v1/contract/web/${"1".repeat(32)}/`);
  assert.equal(parseWebUrl(`http://127.0.0.1:7510/v1/contract/web/${"z".repeat(64)}/`).appPath, `/v1/contract/web/${"z".repeat(64)}/`);
});

test("parseWebUrl: everything else is refused with the desktop's error text", () => {
  for (const bad of [
    `http://127.0.0.1/v1/contract/web/${KEY}/`, // missing port
    `http://127.0.0.1:/v1/contract/web/${KEY}/`,
    `http://127.0.0.1:0/v1/contract/web/${KEY}/`,
    `http://127.0.0.1:65536/v1/contract/web/${KEY}/`,
    `http://127.0.0.1:99999/v1/contract/web/${KEY}/`,
    `http://127.0.0.1:07510/v1/contract/web/${KEY}/`, // leading zero
    `http://127.0.0.1:+7510/v1/contract/web/${KEY}/`,
    `https://127.0.0.1:7510/v1/contract/web/${KEY}/`,
    `HTTP://127.0.0.1:7510/v1/contract/web/${KEY}/`,
    `ws://127.0.0.1:7510/v1/contract/web/${KEY}/`,
    `http://127.0.0.2:7510/v1/contract/web/${KEY}/`,
    `http://evil.example:7510/v1/contract/web/${KEY}/`,
    `http://127.0.0.1.evil.example:7510/v1/contract/web/${KEY}/`,
    `http://[::1]:7510/v1/contract/web/${KEY}/`,
    `http://user@127.0.0.1:7510/v1/contract/web/${KEY}/`,
    `http://user:pw@localhost:7510/v1/contract/web/${KEY}/`,
    `http://127.0.0.1:7510/v1/contract/web/${KEY}/?x=1`,
    `http://127.0.0.1:7510/v1/contract/web/${KEY}?x=1`,
    `http://127.0.0.1:7510/v1/contract/web/${KEY}/#p=1`,
    `http://127.0.0.1:7510/v1/contract/web/${KEY}/index.html`,
    `http://127.0.0.1:7510/v1/contract/web/${KEY}//`,
    `http://127.0.0.1:7510/v2/contract/web/${KEY}/`,
    `http://127.0.0.1:7510/v1/contract/web/${KEY}0/`, // 0 is not base58
    `http://127.0.0.1:7510/v1/contract/web/${KEY.replace("E", "l")}/`, // l is not base58
    `http://127.0.0.1:7510/v1/contract/web/${KEY.slice(0, 31)}/`, // too short
    `http://127.0.0.1:7510/v1/contract/web/${"1".repeat(65)}/`, // too long
    ` http://127.0.0.1:7510/v1/contract/web/${KEY}/`, // surrounding space
    `http://127.0.0.1:7510/v1/contract/web/${KEY}/\n`,
    "http://127.0.0.1:7510",
    "",
  ]) {
    assert.throws(() => parseWebUrl(bad), (e: Error) => e.message === webUrlError(bad) && e.message.startsWith(PREFIX), JSON.stringify(bad));
  }
});

test("nodeOverride: null when the variable is unset or empty", () => {
  withEnv(undefined, () => {
    assert.equal(nodeOverride(), null);
    assert.equal(offNodeHost(), "127.0.0.1:7509");
  });
  withEnv("", () => assert.equal(nodeOverride(), null));
});

test("nodeOverride: null inside a page, whatever the variable says (pages never read process.env)", () => {
  withEnv(`http://127.0.0.1:7510/v1/contract/web/${KEY}/`, () => {
    inPage("http://127.0.0.1:7509/v1/contract/web/X/", () => assert.equal(nodeOverride(), null));
    inPage("radica://localhost/index.html", () => assert.equal(nodeOverride(), null));
  });
  // even a malformed value does not throw in a page
  withEnv("https://evil.example/", () => inPage("http://localhost:5173/", () => assert.equal(nodeOverride(), null)));
});

test("nodeOverride: in Node a set variable moves the node host (wsUrl / wsEndpoint read offNodeHost)", () => {
  withEnv(`http://127.0.0.1:7510/v1/contract/web/${KEY}/`, () => {
    assert.deepEqual(nodeOverride(), { host: "127.0.0.1:7510", appPath: `/v1/contract/web/${KEY}/` });
    assert.equal(offNodeHost(), "127.0.0.1:7510");
  });
  withEnv(`http://localhost:7600/v1/contract/web/${KEY}`, () => assert.equal(offNodeHost(), "localhost:7600"));
});

test("nodeOverride: a malformed variable throws instead of falling back to the real node", () => {
  withEnv("http://127.0.0.1:7510/", () => {
    assert.throws(() => nodeOverride(), /RADICA_WEB_URL must be/);
    assert.throws(() => offNodeHost(), /RADICA_WEB_URL must be/);
    assert.throws(() => appPath(), /RADICA_WEB_URL must be/);
  });
});

test("appPath: in Node, the testnet's app path with RADICA_WEB_URL, the published one without", () => {
  withEnv(`http://127.0.0.1:7510/v1/contract/web/${"A".repeat(44)}/`, () => assert.equal(appPath(), `/v1/contract/web/${"A".repeat(44)}/`));
  withEnv(undefined, () => assert.equal(appPath(), RADICA_APP_PATH));
});

test("appPath: in a page the override is ignored (served path / bundled branch unchanged)", () => {
  withEnv(`http://127.0.0.1:7510/v1/contract/web/${"A".repeat(44)}/`, () => {
    assert.equal(inPage("radica://localhost/index.html", appPath), RADICA_APP_PATH);
    assert.equal(inPage(`http://127.0.0.1:7510/v1/contract/web/${KEY}/index.html`, appPath), `/v1/contract/web/${KEY}/`);
    assert.equal(inPage("http://localhost:5173/", appPath), "/");
  });
});

// TASK-123 test-1: custom domain detection and the node the page talks to (atCustomDomain, servedByNode, nodeHost, nodeOrigin).
import { atCustomDomain, nodeHost, nodeOrigin, servedByNode } from "../src/nodeAddress.ts";
import { nodeOrigin as captionNodeOrigin } from "../src/caption.ts";
import { defaultNodeOrigin as deltaOrigin } from "../src/delta.ts";
import { defaultNodeOrigin as freenamesOrigin } from "../src/freenames.ts";
import { defaultNodeOrigin as ortoOrigin } from "../src/orto.ts";

const CD = "https://radica.scobrudot.dev";
const NOT_CUSTOM = [
  `${CD}/v1/contract/web/${KEY}/`, // the node URL of a hosted node
  `${CD}/v1/contract/web/${KEY}/?__sandbox=1&authToken=t`,
  `${CD}/v2/contract/web/${KEY}/`,
  `https://freenet-gateway.scobrudot.dev/v1/contract/web/${KEY}/?__sandbox=1&authToken=t`,
  `http://127.0.0.1:7509/v1/contract/web/${KEY}/`,
  `http://127.0.0.1:7510/v1/contract/web/${KEY}/`, // testnet
  "http://localhost:5173/",
  "http://box.lan:5173/",
  "http://radica.scobrudot.dev/", // no TLS: never a hosted custom domain
  "https://192.168.1.2/",
  "https://10.0.0.1:8443/",
  "https://[::1]/",
  "https://[2001:db8::1]/",
  "https://localhost/",
  "https://localhost:5173/",
  "https://radica.localhost/", // desktop bundle
  "https://a.b.localhost/",
  "https://radica.local/", // Android bundle
  "https://radica.local/index.html",
  "https://single/",
  "radica://localhost/index.html",
  "radica://app/",
];

test("atCustomDomain: true at an https hostname outside /v1|v2/contract/ (any path, query or port)", () => {
  for (const href of [`${CD}/`, `${CD}/about`, `${CD}/?__sandbox=1`, `${CD}/?__sandbox=1&authToken=t#post=x`, `${CD}:8443/`, "https://a.b.c.example/x/y", "https://localhost.example.com/"]) {
    assert.equal(atCustomDomain(new URL(href)), true, href);
    assert.equal(inPage(href, () => atCustomDomain()), true, `${href} (globalThis.location)`);
  }
});

test("atCustomDomain: false on node URLs, the testnet, dev servers, IPs, localhost, bundled origins, single labels", () => {
  for (const href of NOT_CUSTOM) {
    assert.equal(atCustomDomain(new URL(href)), false, href);
    assert.equal(inPage(href, () => atCustomDomain()), false, `${href} (globalThis.location)`);
  }
});

test("atCustomDomain / servedByNode: false with no location (Node) or a partial one", () => {
  assert.equal(atCustomDomain(), false);
  assert.equal(atCustomDomain(undefined), false);
  assert.equal(atCustomDomain({}), false);
  assert.equal(atCustomDomain({ protocol: "https:" }), false); // no hostname
  assert.equal(atCustomDomain({ protocol: "https:", hostname: "radica.scobrudot.dev" }), true); // no pathname: "/"
  assert.equal(servedByNode(), false);
  assert.equal(servedByNode(undefined), false);
  assert.equal(servedByNode({}), false);
});

test("servedByNode: the old rule everywhere but at a custom domain, where it is now true", () => {
  const old = (l: URL) => l.port === "7509" || l.pathname.includes("/v1/contract/"); // the 8 copies it replaced
  for (const href of NOT_CUSTOM) assert.equal(servedByNode(new URL(href)), old(new URL(href)), href);
  for (const href of [`${CD}/`, `${CD}/about`, `${CD}/?__sandbox=1`]) {
    assert.equal(old(new URL(href)), false, `${href}: the bug`);
    assert.equal(servedByNode(new URL(href)), true, href);
  }
});

test("nodeHost / nodeOrigin: the serving host on a node or custom domain, the local node elsewhere", () => {
  withEnv(undefined, () => {
    const at = (href: string) => inPage(href, () => [nodeHost(), nodeOrigin()]);
    assert.deepEqual(at(`http://127.0.0.1:7509/v1/contract/web/${KEY}/`), ["127.0.0.1:7509", "http://127.0.0.1:7509"]);
    assert.deepEqual(at(`http://192.168.1.7:7509/`), ["192.168.1.7:7509", "http://192.168.1.7:7509"]); // a node on the LAN
    assert.deepEqual(at(`http://127.0.0.1:7510/v1/contract/web/${KEY}/`), ["127.0.0.1:7510", "http://127.0.0.1:7510"]); // testnet
    assert.deepEqual(at(`https://freenet-gateway.scobrudot.dev/v1/contract/web/${KEY}/?__sandbox=1&authToken=t`), [
      "freenet-gateway.scobrudot.dev",
      "https://freenet-gateway.scobrudot.dev",
    ]);
    assert.deepEqual(at(`${CD}/?__sandbox=1&authToken=t`), ["radica.scobrudot.dev", CD]); // was 127.0.0.1:7509, the visitor's machine
    assert.deepEqual(at(`${CD}:8443/about`), ["radica.scobrudot.dev:8443", `${CD}:8443`]);
    for (const href of ["http://localhost:5173/", "http://box.lan:5173/", "https://radica.local/index.html", "https://radica.localhost/", "radica://localhost/index.html"]) {
      assert.deepEqual(at(href), ["127.0.0.1:7509", "http://127.0.0.1:7509"], href);
    }
  });
});

test("nodeHost / nodeOrigin in Node (terminal chat, testnet seed): unchanged, RADICA_WEB_URL moves the host only", () => {
  withEnv(undefined, () => {
    assert.equal(nodeHost(), "127.0.0.1:7509");
    assert.equal(nodeOrigin(), "http://127.0.0.1:7509");
  });
  withEnv(`http://127.0.0.1:7510/v1/contract/web/${KEY}/`, () => {
    assert.equal(nodeHost(), "127.0.0.1:7510");
    assert.equal(nodeOrigin(), "http://127.0.0.1:7509"); // links: as before (the 8 copies never read the override)
  });
  withEnv("http://127.0.0.1:7510/", () => assert.throws(() => nodeHost(), /RADICA_WEB_URL must be/));
  // in a page the variable is ignored, a custom domain included
  withEnv(`http://127.0.0.1:7510/v1/contract/web/${KEY}/`, () => {
    assert.equal(inPage(`${CD}/`, nodeHost), "radica.scobrudot.dev");
    assert.equal(inPage("http://localhost:5173/", nodeHost), "127.0.0.1:7509");
  });
});

test("caption, delta, freenames, orto: their node origin is nodeOrigin (callers unchanged)", () => {
  for (const f of [captionNodeOrigin, deltaOrigin, freenamesOrigin, ortoOrigin]) assert.equal(f, nodeOrigin);
  assert.equal(inPage(`${CD}/`, ortoOrigin), CD); // asocial / ecosystem links land on the serving origin
});
