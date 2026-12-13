// Dry run of createBridge with a fake Matrix client and a fake in-memory log API (no Freenet node, no homeserver).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge, loadKey, publicKeyOf } from "./main.js";
import * as R from "./relay.js";
import { encryptRoomKeyForPeer, encryptWithSymmetricKey, decryptWithSymmetricKey } from "../../attester/src/roomCrypto.js";
// Bare imports only resolve under attester/ (see core-8 note), so noble is imported by path.
import * as ed from "../../attester/node_modules/@noble/ed25519/index.js";

const RID = "privroom_t1";
const MX = "!m:hs";
// A real room version 12 id (MSC4291): `!` + 43 URL-safe base64 characters, no server (tasks/101-bridge-room-v12.md).
const V12 = "!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE";

/** One isolated world: creator, bridge key, room log, fake Matrix. */
async function world({ rooms = { [RID]: "#r:hs" }, encrypted = false, mx = MX } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "br-"));
  const sk = await loadKey(join(dir, "bridge.key"));
  const me = publicKeyOf(sk);
  const cSk = crypto.getRandomValues(new Uint8Array(32));
  const creator = Buffer.from(await ed.getPublicKeyAsync(cSk)).toString("hex");
  const roomKey = crypto.getRandomValues(new Uint8Array(32));
  const log = [];
  let n = 0;
  const add = (author, body, ts = Date.now()) => log.push({ author, id: `e${n++}`, ts, body: JSON.stringify(body) });
  add(creator, { type: "private_room", room: { id: RID, creator, members: [creator], encrypted_keys: {} } }, 1);
  const w = {
    me, creator, roomKey, log, sent: [], syncQ: [], failSend: 0, saves: 0, msgs: [], joined: [], syncRooms: [],
    bodies: () => log.map((e) => JSON.parse(e.body)),
    addBridge: async () => add(creator, { type: "room_bridge", roomId: RID, on: true, target: me, encrypted_key: await encryptRoomKeyForPeer(cSk, me, roomKey), inviter_enc_pub: creator, net: "matrix" }, 2),
    chat: async (sender, text, ts = Date.now()) => add(sender, { type: "chat", message: { id: `msg_${n}`, room_id: RID, sender, text: await encryptWithSymmetricKey(roomKey, text), timestamp: ts } }, ts),
    mine: () => log.filter((e) => e.author === me && JSON.parse(e.body).type === "chat").map((e) => JSON.parse(e.body).message),
  };
  const matrix = {
    whoami: async () => ({ user_id: "@bot:hs" }),
    join: async (room) => { w.joined.push(room); return mx; },
    isEncrypted: async () => encrypted,
    sync: async (opts = {}) => { w.syncRooms.push(opts.filter); return w.syncQ.shift() ?? { next_batch: `s${n}` }; },
    // A real homeserver dedupes by txnId: model it so a retry returns the same event without a second post.
    sendText: async (room, txn, body, extra) => {
      if (w.failSend > 0) { w.failSend--; throw Object.assign(new Error("boom"), { status: 502 }); }
      if (!w.sent.some((s) => s.txn === txn)) w.sent.push({ room, txn, body, extra });
      return `$${txn}`;
    },
  };
  const logs = {
    getEntries: async (_a, name) => (w.down ? null : name === `room/${RID}` ? Object.fromEntries(log.map((e) => [`${e.author}:${e.id}`, e])) : {}),
    append: async (_a, _n, e) => { log.push(e); },
    getFeed: async () => "",
  };
  w.state = R.normalizeState(null);
  w.msgs = [];
  w.bridge = createBridge({
    config: { app: "/app/", rooms, pollMs: 1, matrixMaxPerMin: 30, radicaMaxPerMin: 20 },
    sk, matrix, logs, state: w.state,
    save: async () => { w.saves++; },
    log: (...a) => w.msgs.push(a.join(" ")),
  });
  return w;
}
const inbound = (events, next = `z${Math.random()}`, state = [], mx = MX) => ({ next_batch: next, rooms: { join: { [mx]: { timeline: { events }, state: { events: state } } } } });
const mtext = (id, sender, body, extra = {}) => ({ type: "m.room.message", event_id: id, sender, origin_server_ts: Date.now() + 5, content: { msgtype: "m.text", body, ...extra } });

describe("bridge key file", () => {
  it("is created with mode 600, re-read stable, permissions fixed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bk-"));
    const f = join(dir, "sub", "bridge.key");
    const a = await loadKey(f);
    assert.equal((await stat(f)).mode & 0o777, 0o600);
    assert.deepEqual(await loadKey(f), a);
    await chmod(f, 0o644);
    await loadKey(f);
    assert.equal((await stat(f)).mode & 0o777, 0o600);
    const bad = join(dir, "bad.key");
    await writeFile(bad, "nothex", { mode: 0o600 });
    await assert.rejects(loadKey(bad), /64-hex/);
  });
  it("publicKeyOf matches noble ed25519", async () => {
    const sk = crypto.getRandomValues(new Uint8Array(32));
    assert.equal(publicKeyOf(sk), Buffer.from(await ed.getPublicKeyAsync(sk)).toString("hex"));
  });
});

describe("createBridge dry run", () => {
  it("consent, no backfill, no echo, retry without double post, inbound guards, redaction -> chat_delete, encryption stop", async () => {
    const w = await world();
    await w.chat(w.creator, "old message before bridge", Date.now() - 1000);
    await w.bridge.startup({});
    assert.ok(w.state.since, "first sync position stored");
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.get(RID).status, "off", "no room_bridge -> no owner consent");
    assert.equal(w.mine().length, 0, "no announcement without consent");

    await w.addBridge();
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.get(RID).status, "on");
    assert.ok(w.bodies().some((x) => x.type === "room_join" && /^[0-9a-f]{64}$/.test(x.key_proof)));
    assert.equal(w.mine().length, 1);
    assert.equal(await decryptWithSymmetricKey(w.roomKey, w.mine()[0].text), R.ANNOUNCEMENT);
    assert.equal(w.sent.length, 0, "no backfill, announcement not echoed");
    await w.bridge.tick({});
    assert.equal(w.mine().length, 1, "announced once");
    assert.equal(w.bodies().filter((x) => x.type === "room_join").length, 1, "one key_proof per key");

    await new Promise((r) => setTimeout(r, 2));
    await w.chat(w.creator, "hello matrix");
    const cursor = w.state.rooms[RID].cursor;
    w.failSend = 1;
    await w.bridge.tick({});
    assert.equal(w.sent.length, 0);
    assert.equal(w.state.rooms[RID].cursor, cursor, "cursor not advanced on failure");
    await w.bridge.tick({});
    assert.equal(w.sent.length, 1);
    assert.match(w.sent[0].body, /^[0-9a-f]{8}: hello matrix$/);
    assert.equal(w.sent[0].room, MX);
    assert.deepEqual(w.sent[0].extra["org.radica.bridge"], { room: RID, msg_id: w.sent[0].txn });
    assert.ok(w.state.rooms[RID].cursor > cursor);
    await w.bridge.tick({});
    assert.equal(w.sent.length, 1, "not resent");

    w.syncQ.push(inbound(
      [
        mtext("$a", "@alice:hs", "hi radica"),
        mtext("$b", "@bot:hs", "echo"),
        mtext("$c", "@bob:hs", "x: y", { "org.radica.bridge": {} }),
        { ...mtext("$old", "@bob:hs", "ancient"), origin_server_ts: 5 },
      ],
      "z1",
      [{ type: "m.room.member", state_key: "@alice:hs", content: { displayname: "Alice A" } }],
    ));
    await new Promise((r) => setTimeout(r, 10));
    await w.bridge.tick({});
    const mine = w.mine();
    assert.equal(mine.length, 2);
    assert.equal(await decryptWithSymmetricKey(w.roomKey, mine[1].text), "[Matrix] Alice A: hi radica");
    assert.equal(w.state.rooms[RID].mx2rad.$a, mine[1].id);
    assert.equal(w.state.queue.length, 0);
    assert.equal(w.state.since, "z1");
    await w.bridge.tick({});
    assert.equal(w.sent.length, 1, "relayed Matrix message not sent back");

    w.syncQ.push(inbound([{ type: "m.room.redaction", event_id: "$r", sender: "@alice:hs", origin_server_ts: Date.now(), redacts: "$a", content: {} }]));
    await w.bridge.tick({});
    assert.ok(w.bodies().some((x) => x.type === "chat_delete" && x.messageId === mine[1].id && x.roomId === RID));

    w.syncQ.push(inbound([{ type: "m.room.encryption", event_id: "$e", state_key: "", content: {} }]));
    await w.bridge.tick({});
    assert.ok(w.bridge.stopped.has(RID));
    await w.chat(w.creator, "after stop");
    await w.bridge.tick({});
    assert.equal(w.sent.length, 1);
  });

  it("room not in BRIDGE_ROOMS is never bridged even with bridges[me]", async () => {
    const w = await world({ rooms: {} });
    await w.addBridge();
    await w.bridge.startup({});
    await w.chat(w.creator, "hi");
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.size, 0);
    assert.equal(w.mine().length, 0);
    assert.equal(w.sent.length, 0);
    assert.ok(!w.bodies().some((x) => x.type === "room_join"));
  });

  it("encrypted Matrix room is refused at join", async () => {
    const w = await world({ encrypted: true });
    await w.addBridge();
    await w.bridge.startup({});
    await w.bridge.tick({});
    assert.ok(w.bridge.stopped.has(RID));
    assert.match(w.bridge.stopped.get(RID), /encrypted/);
    await w.chat(w.creator, "hi");
    await w.bridge.tick({});
    assert.equal(w.mine().length, 0, "no announcement into a refused room");
    assert.equal(w.sent.length, 0);
  });

  it("inbound Matrix messages are not queued while the room lacks owner consent", async () => {
    const w = await world();
    await w.bridge.startup({});
    w.syncQ.push(inbound([mtext("$a", "@alice:hs", "early")]));
    await w.bridge.tick({});
    assert.equal(w.state.queue.length, 0);
    assert.equal(w.mine().length, 0);
  });
});

describe("room version 12 ids (TASK-101)", () => {
  it("a v12 id in config.rooms is joined as is, outbound goes to it, inbound from it reaches Radica", async () => {
    const w = await world({ rooms: { [RID]: V12 }, mx: V12 });
    await w.addBridge();
    await w.bridge.startup({});
    await w.bridge.tick({});
    assert.deepEqual(w.joined, [V12], "the configured v12 id is passed to join unchanged");
    assert.ok(w.msgs.some((m) => m.includes(`joined Matrix room ${V12} for ${RID}`)), w.msgs.join("\n"));
    assert.equal(w.bridge.ctxs.get(RID).status, "on");
    assert.equal(w.mine().length, 1);
    assert.equal(await decryptWithSymmetricKey(w.roomKey, w.mine()[0].text), R.ANNOUNCEMENT);

    await new Promise((r) => setTimeout(r, 2));
    await w.chat(w.creator, "hello v12");
    await w.bridge.tick({});
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0].room, V12, "outbound sent to the v12 room id");
    assert.match(w.sent[0].body, /^[0-9a-f]{8}: hello v12$/);

    w.syncQ.push(inbound([mtext("$v", "@alice:hs", "from v12")], "zv", [], V12));
    await new Promise((r) => setTimeout(r, 10));
    await w.bridge.tick({});
    const mine = w.mine();
    assert.equal(mine.length, 2);
    assert.equal(await decryptWithSymmetricKey(w.roomKey, mine[1].text), "[Matrix] alice: from v12");
    assert.equal(w.state.rooms[RID].mx2rad.$v, mine[1].id);
    assert.ok(w.syncRooms.some((f) => f && JSON.stringify(f).includes(V12)), "the sync filter names the v12 room");
  });
});

describe("cross relay", () => {
  it("forwards another bridge's [Telegram] line, skips its other lines; a member's fake relay line stays theirs", async () => {
    const w = await world();
    await w.addBridge();
    const tg = publicKeyOf(crypto.getRandomValues(new Uint8Array(32)));
    w.log.push({ author: w.creator, id: "tgb", ts: 3, body: JSON.stringify({ type: "room_bridge", roomId: RID, on: true, target: tg, encrypted_key: "x", inviter_enc_pub: w.creator, net: "telegram" }) });
    await w.bridge.startup({});
    await w.bridge.tick({});
    await new Promise((r) => setTimeout(r, 2));
    const t = Date.now();
    await w.chat(tg, "[Telegram] alice: hi", t);
    await w.chat(tg, R.ANNOUNCEMENT, t + 1);
    await w.chat(w.creator, "[Telegram] mallory: fake", t + 2);
    await w.bridge.tick({});
    await w.bridge.tick({});
    assert.equal(w.sent.length, 2);
    assert.equal(w.sent[0].body, "alice (Telegram): hi");
    assert.ok(w.sent[0].extra["org.radica.bridge"]);
    assert.match(w.sent[1].body, /^[0-9a-f]{8}: \[Telegram\] mallory: fake$/);
  });
});

describe("unreadable room log (node restarting)", () => {
  it("bridged room waits: queue kept, inbound queued, relayed when it reads again", async () => {
    const w = await world();
    await w.addBridge();
    await w.bridge.startup({});
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.get(RID).status, "on");
    const before = w.mine().length;

    w.down = true;
    await new Promise((r) => setTimeout(r, 10));
    w.syncQ.push(inbound([mtext("$a", "@alice:hs", "one")]));
    await w.bridge.tick({});
    w.syncQ.push(inbound([mtext("$b", "@alice:hs", "two")]));
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.get(RID).status, "wait");
    assert.equal(w.state.queue.length, 2);
    assert.equal(w.mine().length, before);

    w.down = false;
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.get(RID).status, "on");
    assert.equal(w.state.queue.length, 0);
    const texts = await Promise.all(w.mine().slice(before).map((m) => decryptWithSymmetricKey(w.roomKey, m.text)));
    assert.deepEqual(texts, ["[Matrix] alice: one", "[Matrix] alice: two"]);
  });

  it("never bridged room waits: inbound not queued, no announcement", async () => {
    const w = await world();
    await w.addBridge();
    w.down = true;
    await w.bridge.startup({});
    w.syncQ.push(inbound([mtext("$a", "@alice:hs", "early")]));
    await w.bridge.tick({});
    assert.equal(w.bridge.ctxs.get(RID).status, "wait");
    assert.equal(w.state.queue.length, 0);
    assert.equal(w.mine().length, 0);
  });
});

describe("startup", () => {
  /** Bridge whose log API records the names it reads, with a recording log. */
  async function startWorld({ whoami = async () => ({ user_id: "@bot:hs" }) } = {}) {
    const dir = await mkdtemp(join(tmpdir(), "br-"));
    const sk = await loadKey(join(dir, "bridge.key"));
    const w = { me: publicKeyOf(sk), t: 1_000_000, read: [], msgs: [] };
    const logs = {
      getEntries: async (_a, name) => { w.read.push(name); return {}; },
      append: async () => {},
      getFeed: async () => "",
    };
    const matrix = { whoami, join: async () => MX, isEncrypted: async () => false, sync: async () => ({ next_batch: "s" }), sendText: async () => "$e" };
    w.bridge = createBridge({
      config: { app: "/app/", homeserver: "https://gitter.im", rooms: { privroom_ok: "#r:hs" }, pollMs: 1, matrixMaxPerMin: 30, radicaMaxPerMin: 20 },
      sk, matrix, logs, state: R.normalizeState(null), save: async () => {}, now: () => w.t,
      log: (...a) => w.msgs.push(a.join(" ")),
    });
    w.count = (re) => w.msgs.filter((m) => re.test(m)).length;
    return w;
  }

  it("startup and tick never read the bridge inbox or log invites", async () => {
    const w = await startWorld();
    await w.bridge.startup({});
    await w.bridge.tick({});
    w.t += 60_000;
    await w.bridge.tick({});
    assert.ok(w.read.includes("room/privroom_ok"), "configured rooms are still read");
    assert.ok(!w.read.includes(`inbox/${w.me}`));
    assert.equal(w.count(/invited to|bridge inbox/), 0);
  });

  it("whoami 404 gets the homeserver hint; startup retry prints the loop-guard warning once", async () => {
    let fail = true;
    const w = await startWorld({
      whoami: async () => {
        if (fail) throw Object.assign(new Error("Matrix 404 :"), { status: 404 });
        return { user_id: "@bot:hs" };
      },
    });
    await assert.rejects(w.bridge.startup({}), /Matrix 404 : \(is MATRIX_HOMESERVER the client API base URL\? check https:\/\/gitter\.im\/_matrix\/client\/versions or \/\.well-known\/matrix\/client\)/);
    assert.equal(w.count(/Matrix bot account/), 0);
    fail = false;
    await w.bridge.startup({});
    await w.bridge.startup({});
    assert.equal(w.count(/messages sent from @bot:hs itself are never relayed \(loop guard\): use a dedicated Matrix account for the bot/), 1);
  });

  it("401 hint; other errors unchanged", async () => {
    const w = await startWorld({ whoami: async () => { throw Object.assign(new Error("Matrix 401 M_UNKNOWN_TOKEN:"), { status: 401 }); } });
    await assert.rejects(w.bridge.startup({}), /\(MATRIX_ACCESS_TOKEN invalid or logged out\)$/);
    const w2 = await startWorld({ whoami: async () => { throw Object.assign(new Error("Matrix 500 :"), { status: 500 }); } });
    await assert.rejects(w2.bridge.startup({}), (e) => e.message === "Matrix 500 :");
  });
});
