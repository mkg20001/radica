// Page route in the URL hash (TASK-080): which page is on screen, read from and written to `location.hash`.
// Pure: no DOM, testable with `node --experimental-strip-types`. Only page names and 64-hex public keys ever enter the
// hash through `withRoute`: nothing private (requirement 5).
import { parseGreenhouseHash } from "./greenhouse.ts";

/** Rail pages that have a `page=<name>` route. `welcome` is written, never applied from a link; `debug` opens only with
 *  Debug mode on (main.ts). */
export const PAGE_NAMES = [
  "chat",
  "mail",
  "notifs",
  "identity",
  "settings",
  "updates",
  "support",
  "guide",
  "greenhouse",
  "apps",
  "media",
  "tree",
  "communities",
  "articles",
  "music",
  "tube",
  "blocklists",
  "debug",
  "welcome",
] as const;
export type PageName = (typeof PAGE_NAMES)[number];

/** What the hash says is on screen: the feed, a rail page, or someone's profile. */
export type Route = "feed" | `page:${PageName}` | `user:${string}`;

/** Hash keys that name what is on screen: replaced (never accumulated) when the route changes. */
export const ROUTE_KEYS = ["page", "user", "wall", "post", "author", "article", "greenhouse", "seed", "board"] as const;

const PUBKEY_RE = /^[0-9a-f]{64}$/i;
const isPageName = (v: string | null | undefined): v is PageName => !!v && (PAGE_NAMES as readonly string[]).includes(v);
const stripHash = (h: string) => (h || "").replace(/^#/, "");
const keyOf = (part: string) => {
  const i = part.indexOf("=");
  return i < 0 ? part : part.slice(0, i);
};

/** The `page=` value of a hash when it names a known page, else null. */
export function pageNameOfHash(hash: string): PageName | null {
  const clean = stripHash(hash);
  if (!clean) return null;
  const v = new URLSearchParams(clean).get("page")?.trim();
  return isPageName(v) ? v : null;
}

/**
 * The route a hash names. Same precedence as `checkUrlPostHash` in main.ts (after `page=`, which is routed first):
 * article+author, greenhouse/seed, board+author, post, user/wall. Unknown or malformed → "feed".
 */
export function routeOfHash(hash: string): Route {
  const clean = stripHash(hash);
  if (!clean) return "feed";
  const page = pageNameOfHash(clean);
  if (page) return `page:${page}`;
  const params = new URLSearchParams(clean);
  if (params.get("article") && params.get("author")) return "page:articles";
  if (parseGreenhouseHash(clean).isGreenhouse) return "page:greenhouse";
  // Same rule as `parseBoardHash` in boards.ts (not imported: it pulls storage.ts and moderation.ts): `board=` must be
  // the first part, and only a board with an owner opens a profile.
  if (clean.startsWith("board=") && params.get("board")?.trim()) {
    const owner = params.get("author")?.trim();
    if (owner && PUBKEY_RE.test(owner)) return `user:${owner.toLowerCase()}`;
    if (owner) return "feed";
  }
  if (params.get("post")) return "feed";
  const userKey = params.get("user") || params.get("wall");
  if (userKey && PUBKEY_RE.test(userKey)) return `user:${userKey.toLowerCase()}`;
  return "feed";
}

function routePart(route: Route): string {
  if (route === "feed") return "";
  if (route.startsWith("page:")) {
    const name = route.slice(5);
    return isPageName(name) ? `page=${name}` : "";
  }
  const pk = route.slice(5);
  return PUBKEY_RE.test(pk) ? `user=${pk.toLowerCase()}` : "";
}

/**
 * The hash with `route` in it. Unchanged when it already names that route (keeps `article=`, `seed=`, `board=`, `post=`
 * links while their page is shown); else every route key is dropped, the route part goes first and the other parts
 * (`auth_state=`, `esk=`, invite params) stay in order. Returns "#…" or "".
 */
export function withRoute(hash: string, route: Route): string {
  if (routeOfHash(hash) === route) return hash;
  const rest = stripHash(hash)
    .split("&")
    .filter((p) => p && !(ROUTE_KEYS as readonly string[]).includes(keyOf(p)));
  const head = routePart(route);
  const parts = head ? [head, ...rest] : rest;
  return parts.length ? `#${parts.join("&")}` : "";
}

/**
 * True when boot routes the hash through `checkUrlPostHash` and it may still wait for the network (post, profile,
 * article, Greenhouse, board links): boot must not rewrite it yet. A `page=<name>` link, a plain feed hash or an
 * unknown `page=` value → false. Accepts with or without `#`.
 */
export function isWaitingLink(hash: string): boolean {
  if (pageNameOfHash(hash)) return false;
  if (routeOfHash(hash) !== "feed") return true;
  const clean = stripHash(hash);
  return !!clean && !!new URLSearchParams(clean).get("post");
}

/** The Freenet shell applies a hash only when it starts with `#`: an empty hash is sent as "#". */
export function shellHash(h: string): string {
  return h || "#";
}

/** Tab title: the open page first, `home` on the feed (or the Messenger chat); the unread count goes in front. */
export function documentTitle(page: string | null, unread: number, home: string, messenger: boolean): string {
  const title = page ? `${page} · ${messenger ? "Radica Messenger" : "Radica"}` : home;
  return unread ? `(${unread}) ${title}` : title;
}
