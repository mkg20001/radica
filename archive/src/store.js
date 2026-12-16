// The archive on disk: verified records merged into one gzip file per contract, removals applied. No network.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { verifyLogEntry } from "../../attester/src/core.js";
import { overlayFeed } from "../../ui/src/feedmerge.ts";
import { sanitizeFeedState } from "../../ui/src/feedVerify.ts";
import { foldBlocklist, foldCommunities, foldReportedMedia, foldReports, isPostDeletedInCommunity } from "../../ui/src/logfold.ts";
import { postMediaHash } from "../../ui/src/moderationPolicy.ts";
import { RADICA_DEFAULT_MODS, RADICA_MAINTAINER } from "../../shared/protocol.js";

const HEX64 = /^[0-9a-f]{64}$/;
const FILE = /^(?:feed-([0-9a-f]{64})|log-([a-z-]+?)(?:-([0-9a-f]{64}))?)\.json\.gz$/;
// the built-in communities, as GENESIS in ui/src/freenet.ts: only who may delete in them matters here
const GENESIS = ["radica", "tech"].map((slug) => ({
  id: `c_${slug}`, slug, creator: "system", moderators: ["system"], members: [], banned_members: [], deleted_post_ids: [],
}));

const emptyFeed = (owner) => ({ owner, posts: {}, following: [] });

export function createStore({ dir, app, maxBytes, log = console.log, maintainer = RADICA_MAINTAINER, defaultMods = RADICA_DEFAULT_MODS }) {
  mkdirSync(dir, { recursive: true });
  const fileOf = (name) => `log-${name.replace("/", "-")}.json.gz`;
  const files = () => readdirSync(dir).filter((f) => FILE.test(f));
  let total = files().reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  let full = false; // the ceiling is logged once per pass
  let cached = null; // the rules, until a log they come from changes
  // posts removed or deleted, for `post-edits`; shortcut: in memory, so refilled from the feeds after a restart
  const gone = new Set();

  const sizeOf = (file) => statSync(join(dir, file), { throwIfNoEntry: false })?.size ?? 0;

  /** `{ json, data }`, null when there is no file, false when it cannot be read (then it is never written). */
  function read(file) {
    try {
      const json = gunzipSync(readFileSync(join(dir, file))).toString();
      const data = JSON.parse(json);
      const box = file.startsWith("feed-") ? data?.posts : data?.entries;
      if (!box || typeof box !== "object") throw new Error("unexpected content");
      return { json, data };
    } catch (e) {
      if (e.code === "ENOENT") return null;
      log(`[archive] ${file} unreadable, left alone:`, e.message);
      return false;
    }
  }

  /** Write when changed. False when the ceiling refused it; a write that does not grow the file always happens. */
  function save(file, data, old, exempt = false) {
    const json = JSON.stringify(data);
    if (old?.json === json) return true;
    const buf = gzipSync(json);
    const before = sizeOf(file);
    if (!exempt && buf.length > before && total - before + buf.length > maxBytes) {
      if (!full) log("[archive] ARCHIVE_MAX_MB reached: nothing more is added");
      full = true;
      return false;
    }
    writeFileSync(join(dir, `${file}.tmp`), buf);
    renameSync(join(dir, `${file}.tmp`), join(dir, file));
    total += buf.length - before;
    return true;
  }

  function remove(file) {
    total -= sizeOf(file);
    rmSync(join(dir, file), { force: true });
  }

  const entriesOf = (name) => Object.values(read(fileOf(name))?.data?.entries ?? {});

  /** What curators removed, from the archive's own logs, so it outlives the network copy. */
  function rules() {
    if (cached) return cached;
    const mine = entriesOf(`blocklist/${maintainer}`);
    const mods = foldBlocklist(mine, maintainer, "mod", defaultMods);
    const curators = new Set([maintainer, ...mods].filter((k) => HEX64.test(k)));
    const reported = new Set(), media = new Set(), blocked = new Set();
    for (const c of curators) {
      const entries = c === maintainer ? mine : entriesOf(`blocklist/${c}`);
      for (const t of foldReports(entries, c).keys()) reported.add(t);
      for (const h of foldReportedMedia(entries, c)) media.add(h);
      for (const k of foldBlocklist(entries, c)) blocked.add(k);
    }
    for (const c of curators) blocked.delete(c); // one moderator cannot erase the lists the rules come from
    const communities = new Map(foldCommunities(entriesOf("communities"), GENESIS).map((c) => [c.id, c]));
    return (cached = { curators, reported, media, blocked, communities });
  }

  const isRuleLog = (name) => name === "communities" || (name.startsWith("blocklist/") && rules().curators.has(name.slice(10)));

  function scrubFeed(feed, owner) {
    const { reported, media, blocked, communities } = rules();
    for (const id of Object.keys(feed.deleted ?? {})) gone.add(`${owner}:${id}`);
    for (const [id, p] of Object.entries(feed.posts)) {
      const hash = media.size ? postMediaHash(p) : null;
      if (reported.has(`${owner}:${id}`) || (hash && media.has(hash)) || isPostDeletedInCommunity(communities.get(p.community_id), p)) {
        delete feed.posts[id];
        gone.add(`${owner}:${id}`);
        continue;
      }
      gone.delete(`${owner}:${id}`); // a withdrawn report
      for (const [key, c] of Object.entries(p.comments ?? {})) if (blocked.has(c.author) || reported.has(key)) delete p.comments[key];
      for (const liker of Object.keys(p.likes ?? {})) if (blocked.has(liker)) delete p.likes[liker];
    }
    return feed;
  }

  function scrubLog(name, entries) {
    if (name.startsWith("blocklist/") && isRuleLog(name)) return entries; // the rules themselves stay
    const { reported, blocked } = rules();
    for (const [key, e] of Object.entries(entries)) {
      let drop = blocked.has(e.author.toLowerCase()) || reported.has(key);
      if (!drop && name === "post-edits") {
        try {
          const post = `${e.author}:${JSON.parse(e.body).post}`; // an edit quotes the post it changes
          drop = reported.has(post) || gone.has(post);
        } catch {} // not an edit
      }
      if (drop) delete entries[key];
    }
    return entries;
  }

  /** Merge the network's state of log `name` (`<author>:<id>` -> entry). Absent entries stay. */
  async function addLog(name, incoming) {
    const file = fileOf(name);
    if (!FILE.test(file)) return;
    const owner = name.split("/")[1];
    const known = read(file)?.data?.entries ?? {};
    const good = [];
    for (const [key, e] of Object.entries(incoming ?? {})) {
      if (JSON.stringify(known[key]) === JSON.stringify(e) || (await verifyLogEntry(name, app, e, key))) good.push([key, e]);
    }
    // from here on synchronous, so concurrent callers cannot interleave
    if (rules().blocked.has(owner)) return remove(file);
    const old = read(file);
    if (old === false) return;
    const entries = { ...old?.data.entries };
    for (const [key, e] of good) {
      const cur = entries[key];
      if (!cur || e.ts > cur.ts || (e.ts === cur.ts && e.sig > cur.sig)) entries[key] = e; // as log-contract
    }
    scrubLog(name, entries);
    if (!old && !Object.keys(entries).length) return;
    const exempt = isRuleLog(name); // a full disk must not stop removals
    if (!save(file, { entries }, old, exempt) && old) save(file, { entries: scrubLog(name, { ...old.data.entries }) }, old);
    if (exempt) cached = null;
  }

  /** Merge the network's state of `owner`'s feed (parsed JSON, not yet verified). */
  async function addFeed(owner, raw) {
    if (!HEX64.test(owner)) return;
    const file = `feed-${owner}.json.gz`;
    const { feed } = await sanitizeFeedState(raw, owner, undefined, { checkCanonical: true });
    if (rules().blocked.has(owner)) return remove(file);
    const old = read(file);
    if (old === false) return;
    const next = scrubFeed(overlayFeed(structuredClone(old?.data ?? emptyFeed(owner)), feed), owner);
    if (!old && !next.profile && !next.following_sig && !next.deleted && !Object.keys(next.posts).length) return;
    if (save(file, next, old) || !old) return;
    // full: still apply the author's deletions to what is already stored, adding no new post or comment
    const posts = {};
    for (const [id, p] of Object.entries(feed.posts)) {
      const had = old.data.posts[id];
      if (had) posts[id] = { ...p, likes: {}, comments: Object.fromEntries(Object.entries(p.comments).filter(([k]) => had.comments?.[k])) };
    }
    save(file, scrubFeed(overlayFeed(old.data, { owner, posts, following: [], deleted: feed.deleted }), owner), old, true);
  }

  /** Apply removals to every stored file (also of authors no longer listed). Ends a pass. */
  function purge() {
    cached = null;
    const all = files().sort(); // feeds first: they say which posts are gone, for `post-edits`
    for (const file of all) {
      const [, feedOwner, base, logOwner] = FILE.exec(file);
      if (rules().blocked.has(feedOwner ?? logOwner)) {
        remove(file);
        continue;
      }
      const old = read(file);
      if (!old) continue;
      const data = structuredClone(old.data);
      if (feedOwner) scrubFeed(data, feedOwner);
      else scrubLog(logOwner ? `${base}/${logOwner}` : base, data.entries);
      save(file, data, old, true); // removals only
    }
    full = false;
  }

  /** Who to fetch: authors of `people` and `directory` entries, and everyone already on disk; never a blocked one. */
  function authors() {
    const out = new Set([...entriesOf("people"), ...entriesOf("directory")].map((e) => e.author.toLowerCase()));
    for (const f of files()) {
      const [, feedOwner, , logOwner] = FILE.exec(f);
      if (feedOwner ?? logOwner) out.add(feedOwner ?? logOwner);
    }
    return [...out].filter((k) => HEX64.test(k) && !rules().blocked.has(k));
  }

  return { addLog, addFeed, purge, authors, curators: () => [...rules().curators] };
}
