// Keys for fediverse (Mastodon) authors and notes reached through the fedlink bridge (TASK-098).
// A remote author has no persona key: moderation keys it by its ActivityPub actor id instead, so Hide Author, curator
// blocklists, reports, AI holds and the moderators' queue all work on the same strings as for Radica authors.
// Dependency-free on purpose: the moderation plumbing (logfold, moderationPolicy, freenet) imports it without pulling
// the feed or the bridge client in.

/** Prefix of every remote author key and report target: `fedi:<actor id, lowercased>`. A persona key is 64 hex chars, so
 *  the two never collide. */
export const FEDI_PREFIX = "fedi:";

const MAX_ID = 2048;
const MAX_HANDLE = 256;
const URL_RE = /^https?:\/\/[^\s/?#]+[^\s]*$/i;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// `fedi:<actor>:<object>`: the actor is the shortest http(s) URL followed by `:http(s)://` (an actor URL never holds
// `:http` itself; a port is `:<digits>`), the object is the rest.
const TARGET_RE = /^fedi:(https?:\/\/\S+?):(https?:\/\/\S+)$/;

/** Whether `key` names a remote (fediverse) author or target rather than a Radica persona. */
export function isFediKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith(FEDI_PREFIX);
}

/** Remote author key for an actor id (`https://host/users/name`). Lowercased, because curator blocklists
 *  (`foldBlocklist`) lowercase their targets: a block and a local hide must name the same string. */
export function fediAuthorKey(actorId: string): string {
  return FEDI_PREFIX + String(actorId).trim().toLowerCase();
}

/** Report / hold target for a remote note: `<remote author key>:<note id>` (the note id raw, as the bridge gives it).
 *  Same shape as a Radica target (`<author>:<post id>`), so `reportPost(fediAuthorKey(actor), object)` writes it. */
export function fediTarget(actorId: string, object: string): string {
  return fediAuthorKey(actorId) + ":" + String(object).trim();
}

/** Split a remote target into the remote author key and the note id, or null when it is not a well-formed one
 *  (actor and note must be http(s) URLs, the actor lowercased, at most 2048 chars each). */
export function parseFediTarget(target: unknown): { author: string; object: string } | null {
  if (typeof target !== "string" || target.length > 2 * MAX_ID + FEDI_PREFIX.length + 1) return null;
  const m = TARGET_RE.exec(target);
  if (!m) return null;
  const [, actor, object] = m;
  if (actor.length > MAX_ID || object.length > MAX_ID || actor !== actor.toLowerCase()) return null;
  if (CONTROL_RE.test(target)) return null;
  return { author: FEDI_PREFIX + actor, object };
}

/** Whether `target` is a well-formed remote report target (see `parseFediTarget`). */
export function isFediTarget(target: unknown): target is string {
  return parseFediTarget(target) !== null;
}

/** Split any report target into author and post id: `fedi:<actor>:<object>` at the note, otherwise at the first `:`
 *  (`<persona key>:<post id>`). Use it instead of `indexOf(":")`, which cuts a remote target after `fedi`. */
export function splitReportTarget(target: string): { author: string; id: string } {
  const fedi = parseFediTarget(target);
  if (fedi) return { author: fedi.author, id: fedi.object };
  const colon = target.indexOf(":");
  return colon < 0 ? { author: target, id: "" } : { author: target.slice(0, colon), id: target.slice(colon + 1) };
}

/** What a report on a remote note carries for the moderators (`fedi` in the report body): where to open the note and
 *  whose it is, since there is no Radica post or profile to link. */
export interface FediReportMeta {
  /** The note's web URL (or its id), http(s). */
  url: string;
  /** `@user@host` (or the actor id when the bridge gave no handle). */
  handle: string;
}

/** A report body's `fedi` field, checked (anyone can write the `reports` log): an http(s) `url` without spaces or
 *  control characters and a non-empty `handle`, both bounded; anything else is null. */
export function fediReportMeta(raw: unknown): FediReportMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const { url, handle } = raw as { url?: unknown; handle?: unknown };
  if (typeof url !== "string" || typeof handle !== "string") return null;
  const u = url.trim();
  const h = handle.trim();
  if (!u || u.length > MAX_ID || !URL_RE.test(u) || CONTROL_RE.test(u)) return null;
  if (!h || h.length > MAX_HANDLE || /\s/.test(h) || CONTROL_RE.test(h)) return null;
  return { url: u, handle: h };
}
