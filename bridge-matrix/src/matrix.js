// Minimal Matrix Client-Server API client for the bridge bot (tasks/026-matrix-bridge.md), Node 20+ fetch, no SDK.
// Endpoints: /account/whoami, /join, /sync (filtered long-poll), PUT /send/m.room.message/{txnId}, GET /state/m.room.encryption.
// Retries: 429 waits retry_after_ms (or Retry-After); 5xx, network errors and timeouts back off 1 s, 2 s … capped at 5 min.
// The access token only goes in the Authorization header: it is never part of a URL, an error message or a log line.

const API = "/_matrix/client/v3";
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

export class MatrixError extends Error {
  constructor(status, errcode, message) {
    super(`Matrix ${status} ${errcode || ""}: ${message || ""}`.trim());
    this.status = status;
    this.errcode = errcode;
  }
}

/** Setup hint for a Matrix error, or "". Pure; never includes the access token. */
export function matrixHint(err, homeserver) {
  if (err?.status === 404) return `is MATRIX_HOMESERVER the client API base URL? check ${homeserver}/_matrix/client/versions or /.well-known/matrix/client`;
  if (err?.status === 401) return "MATRIX_ACCESS_TOKEN invalid or logged out";
  return "";
}

/** Delay before retry `attempt` (0-based): 1 s, 2 s, 4 s … capped at 5 min. */
export const backoffMs = (attempt) => Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);

/** How long a 429 asks us to wait: body `retry_after_ms` (older spec), else `Retry-After` seconds (spec v1.10+), else backoff. */
export function retryAfterMs(body, headers, attempt) {
  if (Number.isFinite(body?.retry_after_ms)) return Math.max(0, body.retry_after_ms);
  const h = headers?.get?.("retry-after");
  const secs = h ? Number(h) : NaN; // missing header is null, and Number(null) === 0 would hot-loop
  return Number.isFinite(secs) && secs > 0 ? secs * 1000 : backoffMs(attempt);
}

/**
 * Sync filter for the bridged rooms: messages, redactions and encryption changes in the timeline,
 * member state (lazy) so senders' display names are known, nothing else. `limit: 0` for the first, no-backfill sync.
 */
export function syncFilter(roomIds, limit = 50) {
  const none = { types: [] };
  return {
    presence: none,
    account_data: none,
    room: {
      rooms: roomIds,
      timeline: { types: ["m.room.message", "m.room.redaction", "m.room.encryption", "m.room.member"], limit },
      state: { types: ["m.room.member", "m.room.encryption"], lazy_load_members: true },
      ephemeral: none,
      account_data: none,
    },
  };
}

/** Redacted event id: `content.redacts` in room v11+, top-level `redacts` before. */
export const redactedId = (ev) => ev?.content?.redacts ?? ev?.redacts ?? null;

/**
 * Pure view of a /sync response for the joined rooms:
 * { [roomId]: { events, names: {mxid: displayName}, encrypted, limited } }.
 * `limited` means the server skipped events (gap): the relay may want to log it.
 */
export function roomEvents(sync) {
  const out = {};
  for (const [roomId, room] of Object.entries(sync?.rooms?.join || {})) {
    const state = room.state?.events || [];
    const events = room.timeline?.events || [];
    const names = {};
    let encrypted = false;
    for (const ev of [...state, ...events]) {
      if (ev.type === "m.room.member" && ev.state_key && typeof ev.content?.displayname === "string") names[ev.state_key] = ev.content.displayname;
      if (ev.type === "m.room.encryption") encrypted = true;
    }
    out[roomId] = { events, names, encrypted, limited: !!room.timeline?.limited };
  }
  return out;
}

/**
 * @param {{homeserver: string, accessToken: string, fetch?: typeof fetch, sleep?: (ms:number)=>Promise<void>, maxRetries?: number, log?: (...a:any[])=>void}} opts
 */
export function createMatrixClient({ homeserver, accessToken, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxRetries = 10, log = () => {} }) {
  const base = homeserver.replace(/\/+$/, "") + API;
  const enc = encodeURIComponent;

  async function request(method, path, { query, body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const qs = query ? "?" + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])) : "";
    for (let attempt = 0; ; attempt++) {
      let res, json;
      try {
        res = await fetch(base + path + qs, {
          method,
          headers: { authorization: `Bearer ${accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
        json = await res.json().catch(() => ({}));
      } catch (e) {
        // Network error or timeout: transient.
        if (attempt >= maxRetries) throw e;
        const wait = backoffMs(attempt);
        log(`matrix ${method} ${path} failed (${e.name}), retry in ${wait} ms`);
        await sleep(wait);
        continue;
      }
      if (res.ok) return json;
      const transient = res.status === 429 || res.status >= 500;
      if (!transient || attempt >= maxRetries) throw new MatrixError(res.status, json.errcode, json.error);
      const wait = res.status === 429 ? retryAfterMs(json, res.headers, attempt) : backoffMs(attempt);
      log(`matrix ${method} ${path} -> ${res.status}, retry in ${wait} ms`);
      await sleep(wait);
    }
  }

  return {
    request,
    /** -> {user_id, device_id?}; also the token check at startup (401 M_UNKNOWN_TOKEN throws). */
    whoami: () => request("GET", "/account/whoami"),
    /** Join by room id or alias -> resolved `!room_id`. Joining a room we are already in is a no-op. */
    join: async (roomIdOrAlias) => (await request("POST", `/join/${enc(roomIdOrAlias)}`, { body: {} })).room_id,
    /** true when the room has an `m.room.encryption` state event (the bridge must refuse it in v1). */
    async isEncrypted(roomId) {
      try {
        // unsure: empty state key written without the trailing slash; the spec allows both, Synapse accepts both.
        await request("GET", `/rooms/${enc(roomId)}/state/m.room.encryption`);
        return true;
      } catch (e) {
        if (e instanceof MatrixError && e.status === 404) return false;
        throw e;
      }
    },
    /** Long-poll /sync. `filter` is a filter object (sent inline as JSON) or a filter id. First run: {timeout: 0, filter: syncFilter(ids, 0)}. */
    sync: ({ since, timeout = 30_000, filter } = {}) =>
      request("GET", "/sync", {
        query: { since, timeout, filter: filter && typeof filter === "object" ? JSON.stringify(filter) : filter },
        timeoutMs: timeout + REQUEST_TIMEOUT_MS,
      }),
    /**
     * Send m.text. `txnId` = Radica message id: the homeserver answers a repeated txnId (same token) with the first event_id,
     * so a retry never double-posts. `extra` is merged into content (e.g. {"org.radica.bridge": {room, msg_id}}). -> event_id.
     */
    sendText: async (roomId, txnId, body, extra = {}) =>
      (await request("PUT", `/rooms/${enc(roomId)}/send/m.room.message/${enc(txnId)}`, { body: { msgtype: "m.text", body, ...extra } })).event_id,
  };
}
