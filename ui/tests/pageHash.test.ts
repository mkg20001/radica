import test from "node:test";
import assert from "node:assert/strict";
import {
  PAGE_NAMES,
  ROUTE_KEYS,
  pageNameOfHash,
  routeOfHash,
  shellHash,
  withRoute,
  type Route,
} from "../src/pageHash.ts";

const PK = "ab".repeat(32);
const PK2 = "0123456789abcdef".repeat(4);
const PK_UPPER = PK.toUpperCase();

test("PAGE_NAMES lists the 17 rail pages and ROUTE_KEYS the 9 route keys", () => {
  assert.equal(PAGE_NAMES.length, 17);
  assert.equal(new Set(PAGE_NAMES).size, 17);
  for (const n of ["chat", "mail", "notifs", "identity", "settings", "updates", "support", "guide", "greenhouse", "apps", "media", "tree", "communities", "articles", "music", "blocklists", "welcome"]) {
    assert.ok((PAGE_NAMES as readonly string[]).includes(n), n);
  }
  assert.deepEqual([...ROUTE_KEYS], ["page", "user", "wall", "post", "author", "article", "greenhouse", "seed", "board"]);
});

test("routeOfHash: every valid page= name, with and without '#'", () => {
  for (const n of PAGE_NAMES) {
    assert.equal(routeOfHash(`#page=${n}`), `page:${n}`);
    assert.equal(routeOfHash(`page=${n}`), `page:${n}`);
    assert.equal(routeOfHash(`#auth_state=x&page=${n}`), `page:${n}`);
  }
});

test("routeOfHash: unknown, empty or case-mismatched page= → feed", () => {
  assert.equal(routeOfHash("#page=nope"), "feed");
  assert.equal(routeOfHash("#page="), "feed");
  assert.equal(routeOfHash("#page"), "feed");
  assert.equal(routeOfHash("#page=Chat"), "feed");
  assert.equal(routeOfHash("#page=__proto__"), "feed");
  assert.equal(routeOfHash("#page=constructor"), "feed");
});

test("routeOfHash: empty hash → feed", () => {
  assert.equal(routeOfHash(""), "feed");
  assert.equal(routeOfHash("#"), "feed");
  assert.equal(routeOfHash("#auth_state=abc"), "feed");
});

test("routeOfHash: user= / wall= with a 64-hex key, lower-cased", () => {
  assert.equal(routeOfHash(`#user=${PK}`), `user:${PK}`);
  assert.equal(routeOfHash(`user=${PK}`), `user:${PK}`);
  assert.equal(routeOfHash(`#wall=${PK2}`), `user:${PK2}`);
  assert.equal(routeOfHash(`#user=${PK_UPPER}`), `user:${PK}`);
});

test("routeOfHash: malformed user keys → feed", () => {
  assert.equal(routeOfHash(`#user=${PK.slice(1)}`), "feed");
  assert.equal(routeOfHash(`#user=${PK}0`), "feed");
  assert.equal(routeOfHash(`#user=${"g".repeat(64)}`), "feed");
  assert.equal(routeOfHash("#user="), "feed");
  assert.equal(routeOfHash("#user=alice"), "feed");
  assert.equal(routeOfHash(`#wall=${PK}%3Cscript%3E`), "feed");
});

test("routeOfHash: post= links show the feed, even with author/user", () => {
  assert.equal(routeOfHash("#post=abc"), "feed");
  assert.equal(routeOfHash(`#post=abc&author=${PK}`), "feed");
  assert.equal(routeOfHash(`#post=abc&user=${PK}`), "feed");
});

test("routeOfHash: article= + author= → articles page; article alone is not", () => {
  assert.equal(routeOfHash(`#article=a1&author=${PK}`), "page:articles");
  assert.equal(routeOfHash(`#author=${PK}&article=a1`), "page:articles");
  assert.equal(routeOfHash("#article=a1"), "feed");
});

test("routeOfHash: greenhouse links → greenhouse page", () => {
  assert.equal(routeOfHash("#greenhouse"), "page:greenhouse");
  assert.equal(routeOfHash("greenhouse"), "page:greenhouse");
  assert.equal(routeOfHash("#greenhouse&seed=s1"), "page:greenhouse");
  assert.equal(routeOfHash("#greenhouse=s1"), "page:greenhouse");
  assert.equal(routeOfHash("#seed=s1"), "page:greenhouse");
});

test("routeOfHash: board= first with an owner → owner's profile; not first or bad owner → feed", () => {
  assert.equal(routeOfHash(`#board=b1&author=${PK}`), `user:${PK}`);
  assert.equal(routeOfHash(`#board=b1&author=${PK_UPPER}`), `user:${PK}`);
  assert.equal(routeOfHash("#board=b1&author=bad"), "feed");
  assert.equal(routeOfHash("#board=b1"), "feed");
  // board= not first: parseBoardHash ignores it; author alone is no route
  assert.equal(routeOfHash(`#x=1&board=b1&author=${PK}`), "feed");
});

test("routeOfHash: page= wins over other route keys", () => {
  assert.equal(routeOfHash(`#user=${PK}&page=settings`), "page:settings");
  assert.equal(routeOfHash("#post=p&page=mail"), "page:mail");
});

test("pageNameOfHash: valid names only", () => {
  assert.equal(pageNameOfHash("#page=settings"), "settings");
  assert.equal(pageNameOfHash("page=welcome"), "welcome");
  assert.equal(pageNameOfHash("#auth_state=1&page=chat&esk=2"), "chat");
  assert.equal(pageNameOfHash("#page=bogus"), null);
  assert.equal(pageNameOfHash(""), null);
  assert.equal(pageNameOfHash("#"), null);
  assert.equal(pageNameOfHash(`#user=${PK}`), null);
});

test("withRoute: puts the route part first and keeps other parts in order", () => {
  assert.equal(withRoute("#auth_state=s&esk=k", "page:settings"), "#page=settings&auth_state=s&esk=k");
  assert.equal(withRoute("#esk=k&invite=i&auth_state=s", `user:${PK}`), `#user=${PK}&esk=k&invite=i&auth_state=s`);
  assert.equal(withRoute("", "page:chat"), "#page=chat");
  assert.equal(withRoute("#", "page:chat"), "#page=chat");
});

test("withRoute: replaces stale route keys, no accumulation over repeated calls", () => {
  let h = `#auth_state=s&post=p&author=${PK}&esk=k`;
  const seq: Route[] = ["page:chat", "page:settings", `user:${PK}`, `user:${PK2}`, "page:greenhouse", "feed", "page:mail"];
  for (const r of seq) {
    h = withRoute(h, r);
    assert.equal(routeOfHash(h), r);
    const keys = h.replace(/^#/, "").split("&").filter(Boolean).map((p) => p.split("=")[0]);
    const routeKeys = keys.filter((k) => (ROUTE_KEYS as readonly string[]).includes(k));
    assert.ok(routeKeys.length <= 1, `${h}`);
    assert.deepEqual(keys.filter((k) => !(ROUTE_KEYS as readonly string[]).includes(k)), ["auth_state", "esk"]);
  }
  assert.equal(h, "#page=mail&auth_state=s&esk=k");
});

test("withRoute: drops every stale family (wall, board, article, greenhouse bare part, seed)", () => {
  const stale = `#board=b&author=${PK}&wall=${PK}&article=a&greenhouse&seed=s&post=p&auth_state=z`;
  assert.equal(withRoute(stale, "page:settings"), "#page=settings&auth_state=z");
  assert.equal(withRoute(stale, "feed"), "#auth_state=z");
});

test("withRoute: unchanged when the hash already names the route (links kept)", () => {
  const article = `#article=a1&author=${PK}&auth_state=s`;
  assert.equal(withRoute(article, "page:articles"), article);
  const seed = "#greenhouse&seed=s1";
  assert.equal(withRoute(seed, "page:greenhouse"), seed);
  const board = `#board=b1&author=${PK}`;
  assert.equal(withRoute(board, `user:${PK}`), board);
  const post = `#post=p&author=${PK}`;
  assert.equal(withRoute(post, "feed"), post);
  const page = "#page=chat&esk=1";
  assert.equal(withRoute(page, "page:chat"), page);
  assert.equal(withRoute("", "feed"), "");
});

test("withRoute: leaving a link page replaces the link", () => {
  assert.equal(withRoute(`#article=a1&author=${PK}`, "page:chat"), "#page=chat");
  assert.equal(withRoute("#greenhouse&seed=s1", "feed"), "");
  assert.equal(withRoute(`#post=p&author=${PK}`, `user:${PK2}`), `#user=${PK2}`);
});

test("withRoute: feed with nothing else → empty string", () => {
  assert.equal(withRoute("#page=settings", "feed"), "");
  assert.equal(withRoute(`#user=${PK}`, "feed"), "");
  assert.equal(withRoute("#", "feed"), "#");
});

test("withRoute: user routes are lower-cased; invalid routes add nothing", () => {
  assert.equal(withRoute("", `user:${PK_UPPER}`), `#user=${PK}`);
  assert.equal(withRoute("#esk=1", "user:not-a-key" as Route), "#esk=1");
  assert.equal(withRoute("#esk=1", "page:evil" as Route), "#esk=1");
  assert.equal(withRoute("#esk=1&page=chat", "user:<script>" as Route), "#esk=1");
});

test("withRoute: output adds only page names or 64-hex keys", () => {
  const routes: Route[] = [...PAGE_NAMES.map((n) => `page:${n}` as Route), `user:${PK}`, `user:${PK_UPPER}`, "feed"];
  for (const r of routes) {
    const out = withRoute("#auth_state=s", r);
    const added = out.replace(/^#/, "").split("&").filter((p) => p && p !== "auth_state=s");
    for (const p of added) {
      assert.match(p, /^(page=[a-z]+|user=[0-9a-f]{64})$/, p);
      if (p.startsWith("page=")) assert.ok((PAGE_NAMES as readonly string[]).includes(p.slice(5)));
    }
  }
});

test("shellHash: always starts with '#'", () => {
  assert.equal(shellHash(""), "#");
  assert.equal(shellHash("#page=chat"), "#page=chat");
  for (const r of ["feed", "page:chat", `user:${PK}`] as Route[]) {
    assert.ok(shellHash(withRoute("", r)).startsWith("#"));
    assert.ok(shellHash(withRoute("#page=mail", r)).startsWith("#"));
  }
});
