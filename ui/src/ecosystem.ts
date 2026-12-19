// The Freenet apps Radica works with, and how to support its development: a quiet footer in the right panel, a
// card on the Updates page and the Support Radica page. Apps with a known site key open on the reader's own node; the others on their repository.
import type { IconName } from "./icons.ts";
import { FREEPOLLS_SITE } from "./freepolls.ts";
import { FREENAMES_KEY } from "./freenames.ts";
import { DELTA_WEB } from "./delta.ts";
import { VISO_KEY } from "./whoiam.ts";
import { FREETUNES_SITE } from "./freetunes.ts";
import { ASOCIAL_SITE, ASOCIAL_REPO } from "./asocial.ts";
import { FH_SITE, FH_REPO } from "./fh.ts";
import { FREEHOLE_SITE, FREEHOLE_REPO, WORMHOLE_SITE, WORMHOLE_REPO } from "./wormhole.ts";
import { FREETREE_SITE, FREETREE_REPO } from "./freetree.ts";
import { FREENET_MAIL_CONTAINER_KEY } from "./freenetMail.ts";
import { escapeHtml as esc } from "./html.ts";

export const SUPPORT_URL = "https://buymeacoffee.com/scobru";
export const DONATE_URL = "https://scobru.github.io/radica/donate/";
export const ORTO_SITE = "9eBjDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERds4yZ";
export const AULA_SITE = "GbG8dmva2QsVJMqCnv9iTXwwdbVjKMfZcTRCF94oTUes";
export const HIVE_SITE = "AqiX61ZEVgTVWudkbTqDv8w57vsQ24ZhjytEGVwzas7A";
export const ATLAS_SITE = "771DvtPMwt2PumPyrFvsz7fpvU1gogcmb5qtS1yYEEH9";
export const FOLIO_SITE = "pzYToSx8kK9xZmc1a5A4nvwy1npgcMMedA4xj7cLaqK";
export const CLOVER_SEARCH_SITE = "933fpshxJ83kA3CAPRqLqqPJge1bbdbZtqLwDAfZsEvN";
export const CLOVER_READER_SITE = "74GCZ122m8rqodD3NH66jQk6gwYiCQHX9p8H2sfUw2us";
export const FEDLINK_WEB = "https://radica.freenet-fedlink.com";
export const FEDLINK_PORTAL_SITE = "5XYeLigeakxWuvqwm31ejFjvv1Mb1oKFoEfxY7FWT5TM";
export { FREEHOLE_SITE, FREEHOLE_REPO, WORMHOLE_SITE, WORMHOLE_REPO } from "./wormhole.ts";
export { FREETREE_SITE, FREETREE_REPO } from "./freetree.ts";

export type AppGroup = "communication" | "media" | "tools" | "identity";
export type AppFilter = "all" | "pinned" | "node" | "builtin";

export interface CustomAppRecord {
  id: string;
  name: string;
  what: string;
  key: string;
}

export interface EcosystemApp {
  name: string;
  what: string;
  /** Site key on Freenet (opens on the reader's node), when known. */
  key?: string;
  /** Repository, used when there is no site key. */
  repo: string;
  /** Project author or maintainer */
  author?: string;
  /** App relationship: 'integrated' (connected directly in Radica) or 'affiliated' (autonomous sister / companion dApp) */
  category?: "integrated" | "affiliated";
  /** Functional launcher category */
  group?: AppGroup;
  /** Existing SVG icon name from icons.ts */
  icon?: IconName;
  /** Built-in Radica rail button ID when the app also has an integrated in-app view */
  builtInBtn?: string;
  /** User-added custom Freenet site */
  custom?: boolean;
  /** Generic, function-first heading shown ONLY in the Apps launcher grid (e.g. "Mail" for Freenet Mail), with `name`
   *  (the actual product) shown underneath it there. Everywhere else (search, footer, tests) still uses `name`. */
  launcherLabel?: string;
  /** Query string (no leading `?`, e.g. "app=calendar") placed before the hash when opening on the node. */
  query?: string;
  /** Web address of an app that runs on the open web, outside Freenet (used when there is no site key). */
  web?: string;
}

export const ECOSYSTEM: EcosystemApp[] = [
  { name: "River", what: "standalone Freenet group chat app", key: "raAqMhMG7KUpXBU2SxgCQ3Vh4PYjttxdSWd9ftV7RLv", repo: "https://github.com/freenet/river", author: "Freenet core", category: "affiliated", group: "communication", icon: "messageSquare" },
  { name: "Freenet Mail", launcherLabel: "Mail", what: "decentralized post-quantum encrypted email", key: FREENET_MAIL_CONTAINER_KEY, repo: "https://github.com/freenet/mail", author: "Freenet core", category: "integrated", group: "communication", icon: "messageCircle", builtInBtn: "open-mail-btn" },
  { name: "Viso", launcherLabel: "Identity", what: "identity and sign-in", key: VISO_KEY, repo: "https://github.com/scobru/viso", author: "by @scobru", category: "integrated", group: "identity", icon: "shield" },
  { name: "FreeTunes", launcherLabel: "Music", what: "music releases, played inside posts", key: FREETUNES_SITE, repo: "https://github.com/scobru/freetunes", author: "by @scobru", category: "integrated", group: "media", icon: "music", builtInBtn: "open-music-btn" },
  { name: "Spore", launcherLabel: "Radio", what: "desktop app for live peer-to-peer radio; stations linked in Radica show on-air status", repo: "https://github.com/scobru/spore/releases", author: "by @scobru", category: "affiliated", group: "media", icon: "radio" },
  { name: "FreePolls", launcherLabel: "Polls", what: "anonymous polls in posts and chat", key: FREEPOLLS_SITE, repo: "https://github.com/scobru/freepolls", author: "by @scobru", category: "integrated", group: "tools", icon: "barChart2" },
  { name: "FreeNames", launcherLabel: "Names", what: "short names, profile sites and resolved links in posts", key: FREENAMES_KEY, repo: "https://github.com/scobru/freenames", author: "by @scobru", category: "integrated", group: "identity", icon: "globe" },
  { name: "Delta", launcherLabel: "Blog", what: "blogs linked from profiles", key: DELTA_WEB, repo: "https://github.com/freenet/delta", author: "Freenet core", category: "integrated", group: "media", icon: "fileText" },
  { name: "Orto", launcherLabel: "Organizer", what: "encrypted organizer; reads your Radica feed in its Feeds tab", key: ORTO_SITE, repo: "https://github.com/scobru/orto", author: "by @scobru", category: "integrated", group: "tools", icon: "calendar" },
  { name: "Asocial", launcherLabel: "Games", what: "browser & HTML5 games, played inside posts", key: ASOCIAL_SITE, repo: ASOCIAL_REPO, author: "by porky11", category: "integrated", group: "media", icon: "smile" },
  { name: "Fisherman's Horizon", launcherLabel: "Bookmarks", what: "curate & pin Freenet sites; shared bookmark lists", key: FH_SITE, repo: FH_REPO, author: "by @scobru", category: "integrated", group: "tools", icon: "bookmark" },
  { name: "FreeHole", launcherLabel: "File Transfer", what: "sovereign P2P & Freenet file transfer; send & receive files via mnemonic codes", key: FREEHOLE_SITE, repo: FREEHOLE_REPO, author: "by @scobru", category: "integrated", group: "tools", icon: "share2" },
  { name: "Freetree", launcherLabel: "Linktree", what: "decentralized linktree; transforms Delta link pages into profile hubs", key: FREETREE_SITE, repo: FREETREE_REPO, author: "by @scobru", category: "integrated", group: "identity", icon: "link" },
  { name: "Aula", launcherLabel: "Classroom", what: "decentralized classroom & coursework on Freenet (classes, assignments, grades)", key: AULA_SITE, repo: "https://github.com/scobru/aula", author: "by @scobru", category: "affiliated", group: "tools", icon: "layers" },
  { name: "Hive", launcherLabel: "Git", what: "decentralized Git & code collaboration on Freenet", key: HIVE_SITE, repo: "", author: "by @holdmylatte", category: "affiliated", group: "tools", icon: "folder" },
  { name: "Atlas", launcherLabel: "Web App", what: "companion Freenet web app launched directly on your local node", key: ATLAS_SITE, repo: "", category: "affiliated", group: "tools", icon: "globe" },
  { name: "Folio", launcherLabel: "Write Article", what: "account-free Markdown writer: get a radica-article: token to paste into any post", key: FOLIO_SITE, repo: "https://github.com/scobru/folio", author: "by @scobru", category: "integrated", group: "media", icon: "fileText" },
  { name: "Clover Search", launcherLabel: "Search", what: "search engine for Freenet sites", key: CLOVER_SEARCH_SITE, repo: "https://github.com/free-network/clover-search", author: "by clover", category: "affiliated", group: "tools", icon: "search" },
  { name: "Clover Reader", launcherLabel: "Feed Reader", what: "feed reader for Freenet sites and feeds, Radica included", key: CLOVER_READER_SITE, repo: "https://github.com/free-network/clover-reader", author: "by clover", category: "affiliated", group: "tools", icon: "radio" },
  { name: "Fedlink Portal", launcherLabel: "Fediverse Identity", what: "claim an ActivityPub (Mastodon-compatible) identity for your Freenet presence, outside Radica", key: FEDLINK_PORTAL_SITE, repo: "https://github.com/free-network/fedlink", author: "by clover", category: "affiliated", group: "identity", icon: "userCheck" },
  { name: "Fedlink", launcherLabel: "Fediverse Bridge", what: "bridge between Radica and ActivityPub (Mastodon & the Fediverse); a website outside Freenet", web: FEDLINK_WEB, repo: "https://github.com/free-network/fedlink", author: "by clover", category: "affiliated", group: "communication", icon: "share2" },
  { name: "maplesyrup", launcherLabel: "Matrix Bridge", what: "third-party bridge between Matrix and River/Radica; a website outside Freenet that reads bridged messages in clear", web: "https://maplesyrup.space/", repo: "https://github.com/free-network/maplesyrup", category: "affiliated", group: "communication", icon: "share2" },
  { name: "Liliput", launcherLabel: "Android Launcher", what: "minimalist Android launcher with built-in Freenet node, Radica feed, encrypted DMs/calls and Orto sync, alongside Radica and Radica Messenger on Android", repo: "https://github.com/scobru/liliput", author: "by @scobru", category: "affiliated", group: "tools", icon: "home" },
];

export const RADICA_BUILTIN_APPS: EcosystemApp[] = [
  {
    name: "Moments",
    what: "photo & video moments gallery + vertical Reels player (Instagram-style)",
    repo: "https://github.com/scobru/radica",
    author: "Radica built-in",
    category: "integrated",
    group: "media",
    icon: "image",
    builtInBtn: "open-media-btn",
  },
  {
    name: "Communities",
    what: "decentralized r/forums, threads, voting & community hubs (Reddit-style)",
    repo: "https://github.com/scobru/radica",
    author: "Radica built-in",
    category: "integrated",
    group: "communication",
    icon: "users",
    builtInBtn: "open-communities-btn",
  },
  {
    name: "Articles",
    what: "long-form Markdown articles & decentralized newsletters inside Radica",
    repo: "https://github.com/scobru/radica",
    author: "Radica built-in",
    category: "integrated",
    group: "media",
    icon: "fileText",
    builtInBtn: "open-articles-btn",
  },
  {
    name: "Chat",
    what: "end-to-end encrypted DMs, Secret Chats, native private groups & broadcast channels",
    repo: "https://github.com/scobru/radica",
    author: "Radica built-in",
    category: "integrated",
    group: "communication",
    icon: "messageSquare",
    builtInBtn: "open-chat-btn",
  },
];

/** Orto parts that open alone via `?app=` (same identity and data as full Orto). Launcher only, not in ECOSYSTEM. */
const orto = (part: string, query: string, icon: IconName, what: string): EcosystemApp => ({
  name: `Orto ${part}`, launcherLabel: part, what, query, key: ORTO_SITE, repo: "https://github.com/scobru/orto", author: "by @scobru", category: "integrated", group: "tools", icon,
});
export const ORTO_MINI_APPS: EcosystemApp[] = [
  orto("Notes", "app=notes", "edit", "Orto's notes on their own; same sign-in and data as Orto"),
  orto("Calendar", "app=calendar", "calendar", "Orto's calendar on its own; same sign-in and data as Orto"),
  orto("Tasks", "app=tasks", "check", "Orto's tasks on their own; same sign-in and data as Orto"),
  orto("Contacts", "app=contacts", "users", "Orto's contacts on their own; same sign-in and data as Orto"),
  orto("Files", "app=files", "folder", "Orto's files and photos on their own; same sign-in and data as Orto"),
  orto("Secrets", "app=secrets", "lock", "Orto's secrets vault on its own; same sign-in and data as Orto"),
];

export const LAUNCHER_APPS: EcosystemApp[] = [
  ...RADICA_BUILTIN_APPS,
  ...ECOSYSTEM.flatMap((a) => (a.key === ORTO_SITE && !a.query ? [a, ...ORTO_MINI_APPS] : [a])),
];

export const hrefOf = (app: EcosystemApp, origin: string): string =>
  app.key ? `${origin}/v1/contract/web/${app.key}/${app.query ? `?${app.query}` : ""}#/` : app.web || app.repo;

/** Keyed on the contract key; `?query` only when set, so the Organizer card and saved pins keep their id. */
export function appId(app: Pick<EcosystemApp, "name" | "key" | "query">): string {
  if (app.key && app.query) return `${app.key}?${app.query}`;
  return app.key || app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Accepts a bare Base58 contract key or a `/v1/contract/web/<key>` URL and returns the normalized key, or `""` if invalid. */
export function normalizeSiteKey(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const urlMatch = s.match(/\/v1\/contract\/web\/([1-9A-HJ-NP-Za-km-z]{16,80})/);
  if (urlMatch) return urlMatch[1];
  return /^[1-9A-HJ-NP-Za-km-z]{16,80}$/.test(s) ? s : "";
}

export function customRecordToApp(rec: CustomAppRecord): EcosystemApp {
  return {
    name: rec.name,
    what: rec.what || "Custom Freenet site",
    key: rec.key,
    repo: "",
    author: "Custom",
    category: "affiliated",
    group: "tools",
    icon: "globe",
    custom: true,
  };
}

export function filterLauncherApps(
  apps: EcosystemApp[],
  opts: { query?: string; filter?: AppFilter; pinned?: Set<string> } = {}
): EcosystemApp[] {
  const q = (opts.query || "").trim().toLowerCase();
  const filter = opts.filter || "all";
  const pinned = opts.pinned || new Set<string>();
  const filtered = apps.filter((a) => {
    if (filter === "pinned" && !pinned.has(appId(a))) return false;
    if (filter === "node" && !a.key) return false;
    if (filter === "builtin" && !a.builtInBtn) return false;
    if (!q) return true;
    return (
      a.name.toLowerCase().includes(q) ||
      (a.launcherLabel || "").toLowerCase().includes(q) ||
      a.what.toLowerCase().includes(q) ||
      (a.author || "").toLowerCase().includes(q) ||
      (a.key || "").toLowerCase().includes(q)
    );
  });
  return filtered.sort((a, b) => Number(pinned.has(appId(b))) - Number(pinned.has(appId(a))));
}
const link = (href: string, label: string, cls: string, title = "") =>
  `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</a>`;

/** One quiet line under the right panel: the apps, then the support links. */
export function ecosystemFooter(origin: string): string {
  const apps = ECOSYSTEM.map((a) => link(hrefOf(a, origin), a.name, "eco-link", a.what)).join(`<span aria-hidden="true"> · </span>`);
  return `<div>Built on Freenet with ${apps}</div><div><button type="button" class="eco-link eco-supporter" data-open-support>🌱 Become a Supporter</button> <span aria-hidden="true">·</span> ${link(SUPPORT_URL, "\u2615 Support Radica (Coffee)", "eco-link eco-support")}</div>`;
}

/** The longer version for the Updates page: what each app does. */
export function ecosystemCard(origin: string): string {
  const rows = ECOSYSTEM.map((a) => {
    const isScobru = a.author === "by @scobru";
    const badgeCls = isScobru ? "eco-author-badge eco-author-scobru" : "eco-author-badge";
    const authorBadge = a.author ? `<span class="${badgeCls}">${esc(a.author)}</span>` : "";
    const typeBadge = a.category === "affiliated"
      ? `<span class="eco-type-badge eco-type-affiliated" title="Autonomous sovereign dApp in the Freenet ecosystem">Affiliated App</span>`
      : "";
    const webBadge = a.web ? `<span class="eco-type-badge eco-type-web" title="Runs on the open web, not on Freenet: the site sees your IP address like any website">Outside Freenet</span>` : "";
    return `<li>${link(hrefOf(a, origin), a.name, "eco-name")}${authorBadge}${typeBadge}${webBadge} <span class="eco-what">${esc(a.what)}</span></li>`;
  }).join("");
  return `
    <div class="eco-apps-box">
      <h4>Works with &amp; Affiliated Apps</h4>
      <p class="eco-note">Radica connects seamlessly with these decentralized apps on Freenet, alongside affiliated sovereign desktop and companion dApps created by Radica's creator (@scobru) and community contributors:</p>
      <ul class="eco-list">${rows}</ul>
    </div>
  `;
}

/** The Support Radica page: why, where the money goes, how, what you get, transparency. Static text, no amounts. */
export function supportPageHtml(): string {
  return `
    <section class="support-why">
      <h4>Why support Radica</h4>
      <p>Radica has no ads, sells no data and has no company behind it. It is open source and maintained independently. Your support is what keeps it going.</p>
    </section>
    <section class="support-costs">
      <h4>Where the money goes</h4>
      <p>Only real running costs:</p>
      <ul>
        <li><b>Development time</b> on Radica and its companion apps.</li>
        <li><b>A server (VPS)</b> that runs a Freenet node and the attester bot, which checks donations and activates Supporter badges.</li>
        <li><b>A libp2p-rtc relay</b> we run to help devices communicate in <b>libp2p</b> calls.</li>
        <li><b>An AI subscription (OpenRouter)</b> behind the moderation helper <b>🌱 The Gardener</b>.</li>
        <li><b>Viso PoH</b>, the service that makes the anonymous zero-knowledge proofs behind the <b>Verified GitHub</b> and <b>Verified Google</b> badges.</li>
      </ul>
    </section>
    <section class="support-how">
      <h4>How to support</h4>
      <p class="testnet-note">⚠️ <b>In testing.</b> Donations run on a test network (Base Sepolia, free test USDC) for now: badges and receipts made now may be reset when Radica moves to Base mainnet.</p>
      <p><b>🌱 USDC on Base.</b> Donate in USDC on Base and get a zero-knowledge proof. It gives you the Supporter badge without revealing which wallet paid.</p>
      <p>${link(DONATE_URL, "🌱 Donate on Base and get a proof", "btn-primary btn-sm eco-donate-btn")}</p>
      <p><b>☕ Buy me a coffee.</b> A quick card donation, no badge.</p>
      <p>${link(SUPPORT_URL, "\u2615 Buy me a coffee", "btn-secondary btn-sm eco-support-btn")}</p>
    </section>
    <section class="support-perks">
      <h4>What you get</h4>
      <ul>
        <li>The <b>✨ Supporter badge</b> on your profile.</li>
        <li>A vote in the <b>🌱 Greenhouse</b>.</li>
        <li>Instant trust: no anti-bot waiting time.</li>
      </ul>
      <p>A donation is a gift, not a purchase. It is not refundable.</p>
    </section>
    <section class="support-transparency">
      <h4>Transparency</h4>
      <ul>
        <li>Donations go through a contract nobody can change.</li>
        <li>The attester never learns which wallet paid.</li>
        <li>Every badge claim is written to a public log.</li>
        <li>All the code is on ${link("https://github.com/scobru/radica", "GitHub", "eco-link")}.</li>
      </ul>
    </section>
    <section class="support-redeem">
      <h4>Already donated?</h4>
      <p>Paste your proof in Identity: the badge is tied to your key.</p>
      <button type="button" class="btn-secondary btn-sm" id="support-open-identity-btn">Open Identity to paste the proof</button>
    </section>
  `;
}
