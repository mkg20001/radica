import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMatrixClient, MatrixError, matrixHint, backoffMs, retryAfterMs, roomEvents, syncFilter, redactedId } from "./matrix.js";

const TOKEN = "syt_secret";
/** Stub fetch answering from a list of [status, body] (last one repeats), recording calls. */
function stub(replies) {
  const calls = [];
  const sleeps = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    const [status, body, headers = {}] = r;
    return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body };
  };
  const logs = [];
  const client = createMatrixClient({ homeserver: "https://hs.org/", accessToken: TOKEN, fetch, sleep: async (ms) => { sleeps.push(ms); }, maxRetries: 3, log: (...a) => logs.push(a.join(" ")) });
  return { client, calls, sleeps, logs };
}

describe("retry helpers", () => {
  it("backoff doubles from 1 s, capped at 5 min", () => {
    assert.deepEqual([0, 1, 2].map(backoffMs), [1000, 2000, 4000]);
    assert.equal(backoffMs(30), 300_000);
  });
  it("retryAfterMs: body, then header seconds, then backoff", () => {
    assert.equal(retryAfterMs({ retry_after_ms: 1234 }, new Headers({ "retry-after": "9" }), 0), 1234);
    assert.equal(retryAfterMs({}, new Headers({ "retry-after": "2" }), 0), 2000);
    assert.equal(retryAfterMs({}, new Headers(), 2), 4000);
  });
});

describe("createMatrixClient", () => {
  it("token only in the Authorization header", async () => {
    const { client, calls } = stub([[200, { user_id: "@bot:hs" }]]);
    assert.deepEqual(await client.whoami(), { user_id: "@bot:hs" });
    assert.equal(calls[0].url, "https://hs.org/_matrix/client/v3/account/whoami");
    assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  });
  it("429 waits retry_after_ms then succeeds", async () => {
    const { client, calls, sleeps, logs } = stub([[429, { errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 777 }], [200, { event_id: "$e" }]]);
    assert.equal(await client.sendText("!r:hs", "msg_1", "hi"), "$e");
    assert.deepEqual(sleeps, [777]);
    assert.equal(calls.length, 2);
    assert.ok(!logs.join().includes(TOKEN));
  });
  it("5xx and network errors back off exponentially; retries reuse the same txnId URL", async () => {
    const { client, calls, sleeps } = stub([[502, {}], new TypeError("fetch failed"), [503, {}], [200, { event_id: "$e" }]]);
    assert.equal(await client.sendText("!r:hs", "msg/1", "hi", { "org.radica.bridge": { room: "r", msg_id: "msg/1" } }), "$e");
    assert.deepEqual(sleeps, [1000, 2000, 4000]);
    const urls = new Set(calls.map((c) => c.url));
    assert.deepEqual([...urls], ["https://hs.org/_matrix/client/v3/rooms/!r%3Ahs/send/m.room.message/msg%2F1"]);
    assert.ok(calls.every((c) => c.init.method === "PUT"));
    assert.deepEqual(JSON.parse(calls[0].init.body), { msgtype: "m.text", body: "hi", "org.radica.bridge": { room: "r", msg_id: "msg/1" } });
  });
  it("gives up after maxRetries with a MatrixError", async () => {
    const { client, calls } = stub([[500, { errcode: "M_UNKNOWN", error: "x" }]]);
    await assert.rejects(client.whoami(), (e) => e instanceof MatrixError && e.status === 500);
    assert.equal(calls.length, 4);
  });
  it("4xx is not retried and the error has no token", async () => {
    const { client, calls } = stub([[401, { errcode: "M_UNKNOWN_TOKEN", error: "bad" }]]);
    await assert.rejects(client.whoami(), (e) => e.status === 401 && e.errcode === "M_UNKNOWN_TOKEN" && !e.message.includes(TOKEN));
    assert.equal(calls.length, 1);
  });
  it("isEncrypted: 200 true, 404 false, 403 throws", async () => {
    assert.equal(await stub([[200, { algorithm: "m.megolm.v1.aes-sha2" }]]).client.isEncrypted("!r:hs"), true);
    const s = stub([[404, { errcode: "M_NOT_FOUND" }]]);
    assert.equal(await s.client.isEncrypted("!r:hs"), false);
    assert.match(s.calls[0].url, /\/rooms\/!r%3Ahs\/state\/m\.room\.encryption$/);
    await assert.rejects(stub([[403, { errcode: "M_FORBIDDEN" }]]).client.isEncrypted("!r:hs"), (e) => e.status === 403);
  });
  it("join returns the resolved room id; sync sends since/timeout/filter as query", async () => {
    const j = stub([[200, { room_id: "!real:hs" }]]);
    assert.equal(await j.client.join("#alias:hs"), "!real:hs");
    assert.match(j.calls[0].url, /\/join\/%23alias%3Ahs$/);
    const s = stub([[200, { next_batch: "n" }]]);
    await s.client.sync({ since: "s1", timeout: 0, filter: syncFilter(["!r:hs"], 0) });
    const q = new URL(s.calls[0].url).searchParams;
    assert.equal(q.get("since"), "s1");
    assert.equal(q.get("timeout"), "0");
    assert.equal(JSON.parse(q.get("filter")).room.timeline.limit, 0);
    const s2 = stub([[200, {}]]);
    await s2.client.sync({});
    assert.equal(new URL(s2.calls[0].url).searchParams.has("since"), false);
  });
});

describe("room version 12 ids (TASK-101)", () => {
  const V12 = "!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE";
  // encodeURIComponent keeps `!` (a legal path character, as in /rooms/!r%3Ahs/ above) and URL-safe base64 needs no
  // escaping: a v12 id goes into the path verbatim, there is no `:` to escape.
  const ESC = V12;
  it("join, isEncrypted and sendText hit /join/!<id> and /rooms/!<id>/… with no escaping", async () => {
    const j = stub([[200, { room_id: V12 }]]);
    assert.equal(await j.client.join(V12), V12);
    assert.equal(j.calls[0].url, `https://hs.org/_matrix/client/v3/join/${ESC}`);
    const e = stub([[404, { errcode: "M_NOT_FOUND" }]]);
    assert.equal(await e.client.isEncrypted(V12), false);
    assert.equal(e.calls[0].url, `https://hs.org/_matrix/client/v3/rooms/${ESC}/state/m.room.encryption`);
    const s = stub([[200, { event_id: "$e" }]]);
    assert.equal(await s.client.sendText(V12, "msg_1", "hi"), "$e");
    assert.equal(s.calls[0].url, `https://hs.org/_matrix/client/v3/rooms/${ESC}/send/m.room.message/msg_1`);
    assert.equal(encodeURIComponent(V12), ESC);
  });
});

describe("sync parsing", () => {
  it("roomEvents collects names, encryption and limited", () => {
    const v = roomEvents({
      rooms: {
        join: {
          "!a:hs": {
            state: { events: [{ type: "m.room.member", state_key: "@x:hs", content: { displayname: "X" } }] },
            timeline: { limited: true, events: [{ type: "m.room.message", event_id: "$1" }, { type: "m.room.encryption", state_key: "", content: {} }] },
          },
          "!b:hs": {},
        },
      },
    });
    assert.deepEqual(v["!a:hs"].names, { "@x:hs": "X" });
    assert.equal(v["!a:hs"].encrypted, true);
    assert.equal(v["!a:hs"].limited, true);
    assert.equal(v["!a:hs"].events.length, 2);
    assert.deepEqual(v["!b:hs"], { events: [], names: {}, encrypted: false, limited: false });
    assert.deepEqual(roomEvents(undefined), {});
  });
  it("redactedId handles both room versions", () => {
    assert.equal(redactedId({ redacts: "$a" }), "$a");
    assert.equal(redactedId({ content: { redacts: "$b" }, redacts: "$a" }), "$b");
    assert.equal(redactedId({}), null);
  });
});

describe("matrixHint", () => {
  const HS = "https://gitter.im";
  it("404 points at the client API base URL, 401 at the token, else empty", () => {
    const h404 = matrixHint(new MatrixError(404, "", ""), HS);
    assert.match(h404, /MATRIX_HOMESERVER the client API base URL/);
    assert.ok(h404.includes(`${HS}/_matrix/client/versions`));
    assert.ok(h404.includes("/.well-known/matrix/client"));
    assert.equal(matrixHint(new MatrixError(401, "M_UNKNOWN_TOKEN", "Invalid token"), HS), "MATRIX_ACCESS_TOKEN invalid or logged out");
    for (const e of [new MatrixError(500, "", ""), new MatrixError(403, "M_FORBIDDEN", ""), new Error("net"), null, undefined]) assert.equal(matrixHint(e, HS), "");
  });
  it("never includes the token, even when the error carries it", () => {
    const e = Object.assign(new MatrixError(401, "", TOKEN), { token: TOKEN });
    for (const s of [401, 404]) assert.ok(!matrixHint({ ...e, status: s }, HS).includes(TOKEN));
  });
});
