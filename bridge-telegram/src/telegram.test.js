// Telegram client against a fake `fetch`, plus one createBridge dry run (no Telegram, no Freenet node). TASK-071.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { loadTelegramConfig, createTelegramClient, updatesToRooms, telegramHint, TELEGRAM_NET } from "./telegram.js";
import { createBridge, loadKey, publicKeyOf } from "../../bridge-matrix/src/main.js";
import * as R from "../../bridge-matrix/src/relay.js";
import { encryptRoomKeyForPeer, encryptWithSymmetricKey, decryptWithSymmetricKey } from "../../attester/src/roomCrypto.js";
import * as ed from "../../attester/node_modules/@noble/ed25519/index.js";

const TOKEN = "123456:AAsecret_do-not-log";
const BOT_ID = 123456;
const CHAT = "-1001";
const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
const fail = (status, description, parameters) => ({ ok: false, status, json: async () => ({ ok: false, description, parameters }) });
const message = (id, text, extra = {}) => ({ update_id: id, message: { message_id: id, date: Math.ceil(Date.now() / 1000) + 1, chat: { id: Number(CHAT) }, from: { id: 7, first_name: "Tom", last_name: "T" }, text, ...extra } });

/** Client whose fetch answers with `reply(method, params)`. */
function client(reply) {
  const calls = [], logs = [], slept = [];
  const c = createTelegramClient({
    token: TOKEN,
    fetch: async (url, init) => {
      const method = url.split("/").at(-1);
      const params = JSON.parse(init.body);
      calls.push({ method, params });
      return reply(method, params, url);
    },
    sleep: async (ms) => { slept.push(ms); },
    log: (...a) => logs.push(a.join(" ")),
  });
  return { c, calls, logs, slept };
}

describe("config", () => {
  it("bad pair is a warning, never echoes the token; shared Matrix env is ignored", () => {
    const cfg = loadTelegramConfig({
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_ROOMS: `privroom_a=-1001,privroom_b=42,nope=-2,privroom_c=${TOKEN}`,
      DATA_DIR: "/data/telegram", BRIDGE_KEY_FILE: "/data/bridge/bridge.key", BRIDGE_ROOMS: "privroom_z=!x:hs", MATRIX_MAX_PER_MIN: "99",
    });
    assert.deepEqual(cfg.rooms, { privroom_a: "-1001" });
    assert.equal(cfg.warnings.length, 3);
    assert.ok(cfg.warnings.every((w) => /pair ignored/.test(w)));
    assert.equal(cfg.keyFile, join("/data/telegram", "bridge.key"));
    assert.equal(cfg.matrixMaxPerMin, 20);
    assert.equal(cfg.botToken, TOKEN);
    assert.ok(!(inspect(cfg) + JSON.stringify(cfg)).includes(TOKEN));
  });
  it("missing or malformed token throws without echoing it", () => {
    assert.throws(() => loadTelegramConfig({}), /TELEGRAM_BOT_TOKEN is required/);
    assert.throws(() => loadTelegramConfig({ TELEGRAM_BOT_TOKEN: "oops secret" }), (e) => /not a bot token/.test(e.message) && !e.message.includes("oops"));
  });
});

describe("update mapping", () => {
  it("text only, names, chat-scoped event id, leave / kicked / migrate", () => {
    const logs = [];
    const r = updatesToRooms([
      message(1, "> quoted"),
      message(2, "anon", { sender_chat: { id: -5, title: "Admins" } }),
      message(3, "nick", { from: { id: 8, username: "nick8" } }),
      message(4, undefined, { photo: [] }),
      { update_id: 5, my_chat_member: { chat: { id: -2 }, new_chat_member: { status: "kicked" } } },
      { update_id: 6, my_chat_member: { chat: { id: -3 }, new_chat_member: { status: "left" } } },
      { update_id: 7, my_chat_member: { chat: { id: -4 }, new_chat_member: { status: "member" } } },
      { update_id: 8, message: { chat: { id: -6 }, migrate_to_chat_id: -1006 } },
    ], (m) => logs.push(m));
    assert.deepEqual(Object.keys(r.leave).sort(), ["-2", "-3", "-6"]);
    assert.match(logs.join(), /-1006/);
    assert.deepEqual(Object.keys(r.join), [CHAT]);
    const ev = r.join[CHAT].timeline.events;
    assert.deepEqual(ev.map((e) => e.event_id), [`${CHAT}:1`, `${CHAT}:2`, `${CHAT}:3`]);
    assert.deepEqual(r.join[CHAT].state.events.map((e) => e.content.displayname), ["Tom T", "Admins", "nick8"]);
  });
  it("toRadica drops the own bot and empty text, keeps a leading >", () => {
    const ev = (sender, body) => ({ sender, content: { body } });
    assert.equal(TELEGRAM_NET.toRadica(ev(String(BOT_ID), "echo"), String(BOT_ID), "Bot"), null);
    assert.equal(TELEGRAM_NET.toRadica(ev("7", "  "), String(BOT_ID), "Tom"), null);
    assert.equal(TELEGRAM_NET.toRadica(ev("7", "> q"), String(BOT_ID), "Tom"), "[Telegram] Tom: > q");
  });
});

describe("client", () => {
  it("first start takes the position only (offset -1, no events); later syncs advance it", async () => {
    let updates = [message(40, "old")];
    const { c, calls } = client(() => ok(updates));
    assert.deepEqual(await c.sync({ timeout: 0 }), { next_batch: "41", rooms: {} });
    assert.equal(calls[0].params.offset, -1);
    updates = [];
    assert.equal((await c.sync({ timeout: 0 })).next_batch, "0");
    assert.equal((await c.sync({ since: "41", timeout: 5000 })).next_batch, "41");
    assert.deepEqual([calls[2].params.offset, calls[2].params.timeout], [41, 5]);
  });
  it("sendText posts plain text; whoami warns about privacy mode", async () => {
    const { c, calls, logs } = client((m) => ok(m === "getMe" ? { id: BOT_ID, can_read_all_group_messages: false } : { message_id: 9 }));
    assert.deepEqual(await c.whoami(), { user_id: String(BOT_ID) });
    assert.match(logs.join(), /privacy mode/);
    await c.sendText(CHAT, "txn", "a *b*", {});
    assert.deepEqual(calls.at(-1).params, { chat_id: CHAT, text: "a *b*" });
  });
  it("the token is in no error or log; 429 waits retry_after then throws", async () => {
    const replies = [
      (url) => { throw new TypeError(`fetch failed ${url}`); },
      (url) => fail(404, `not found: ${url}`),
      () => fail(429, `slow down ${TOKEN}`, { retry_after: 3 }),
    ];
    const { c, logs, slept } = client((_m, _p, url) => replies.shift()(url));
    for (const status of [0, 404, 429]) {
      await assert.rejects(c.join(CHAT), (e) => e.status === status && !(inspect(e) + e.message).includes(TOKEN));
    }
    assert.deepEqual(slept, [3000]);
    assert.ok(!logs.join().includes(TOKEN));
    assert.ok(telegramHint({ status: 401 }) && telegramHint({ status: 409 }));
    assert.equal(telegramHint({ status: 500 }), "");
  });
});

describe("createBridge dry run with the Telegram client", () => {
  it("consent, both ways, own bot dropped, restart with saved state resends nothing, kick stops", async () => {
    const RID = "privroom_tg";
    const sk = await loadKey(join(await mkdtemp(join(tmpdir(), "tg-")), "bridge.key"));
    const me = publicKeyOf(sk);
    const cSk = crypto.getRandomValues(new Uint8Array(32));
    const creator = Buffer.from(await ed.getPublicKeyAsync(cSk)).toString("hex");
    const key = crypto.getRandomValues(new Uint8Array(32));
    const log = [];
    let n = 0;
    const add = (author, body, ts = Date.now()) => log.push({ author, id: `e${n++}`, ts, body: JSON.stringify(body) });
    add(creator, { type: "private_room", room: { id: RID, creator, members: [creator], encrypted_keys: {} } }, 1);
    const logs = {
      getEntries: async () => Object.fromEntries(log.map((e) => [`${e.author}:${e.id}`, e])),
      append: async (_a, _n, e) => { log.push(e); },
      getFeed: async () => "",
    };
    const pending = [];
    const sent = [];
    const { c } = client((method, p) => {
      if (method === "getMe") return ok({ id: BOT_ID });
      if (method === "getChat") return ok({ id: Number(p.chat_id) });
      if (method === "sendMessage") { sent.push(p.text); return ok({ message_id: sent.length }); }
      return ok(p.offset < 0 ? [] : pending.filter((u) => u.update_id >= p.offset));
    });
    let disk = null;
    const start = async () => {
      const bridge = createBridge({
        config: { app: "/app/", rooms: { [RID]: CHAT }, pollMs: 1, matrixMaxPerMin: 20, radicaMaxPerMin: 20 },
        sk, matrix: c, logs, net: TELEGRAM_NET, state: R.normalizeState(disk && JSON.parse(disk)),
        save: async (s) => { disk = JSON.stringify(s); },
      });
      await bridge.startup({});
      return bridge;
    };
    const mine = () => Promise.all(log.map((e) => ({ e, b: JSON.parse(e.body) })).filter((x) => x.e.author === me && x.b.type === "chat").map((x) => decryptWithSymmetricKey(key, x.b.message.text)));

    let bridge = await start();
    await bridge.tick({});
    assert.equal(bridge.ctxs.get(RID).status, "off", "no room_bridge: no consent");
    assert.deepEqual(await mine(), []);

    add(creator, { type: "room_bridge", roomId: RID, on: true, target: me, encrypted_key: await encryptRoomKeyForPeer(cSk, me, key), inviter_enc_pub: creator }, 2);
    await bridge.tick({});
    assert.deepEqual(await mine(), [TELEGRAM_NET.announcement]);

    await new Promise((r) => setTimeout(r, 2));
    add(creator, { type: "chat", message: { id: "m1", room_id: RID, sender: creator, text: await encryptWithSymmetricKey(key, "hello telegram"), timestamp: Date.now() } });
    pending.push(message(10, "hi radica"), message(11, "echo", { from: { id: BOT_ID, first_name: "Bot" } }));
    await bridge.tick({});
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^[0-9a-f]{8}: hello telegram$/);
    assert.deepEqual((await mine()).slice(1), ["[Telegram] Tom T: hi radica"]);

    bridge = await start();
    await bridge.tick({});
    await bridge.tick({});
    assert.equal(sent.length, 1, "no resend to Telegram");
    assert.equal((await mine()).length, 2, "no duplicate in Radica");

    pending.push({ update_id: 12, my_chat_member: { chat: { id: Number(CHAT) }, new_chat_member: { status: "kicked" } } });
    await bridge.tick({});
    assert.ok(bridge.stopped.has(RID));
  });
});
