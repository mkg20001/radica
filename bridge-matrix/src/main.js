// Radica <-> Matrix bridge loop (tasks/026-matrix-bridge.md). A relay bot with its own Radica key: it bridges a native
// group only with two-party consent (the group owner/moderator added this key with `room_bridge`, AND the operator listed
// the group in BRIDGE_ROOMS). Decisions live in relay.js (pure); this file does the IO. Run: `node src/main.js`.
// `createBridge(deps)` is exported so tests can drive one tick with a fake Matrix client and a fake log API.
import { readFile, writeFile, mkdir, rename, chmod, stat } from "node:fs/promises";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { createMatrixClient, syncFilter, roomEvents, matrixHint } from "./matrix.js";
import * as R from "./relay.js";
import { radicaToMatrix, matrixToRadica, BRIDGE_CONTENT_KEY } from "../../shared/bridge.js";
import { foldRoom } from "../../shared/roomFold.js";
import { RADICA_MAINTAINER, AI_REPORTERS } from "../../shared/protocol.js";
import { openLogs, signPrivateRoomMessage } from "../../attester/src/freenetLog.js";
import { signEntry, bytesToHex, hexToBytes } from "../../attester/src/core.js";
import { decryptRoomKey, decryptWithSymmetricKey, computeRoomJoinProof, verifyProfileEncPub } from "../../attester/src/roomCrypto.js";

const JOIN_RETRY_MS = 5 * 60_000;
const NAME_TTL_MS = 60 * 60_000;
const ERROR_WAIT_MS = 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ed25519 public key (hex) of a 32-byte seed, with node:crypto (the bridge has no dependencies of its own). */
export function publicKeyOf(seed) {
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed)]);
  return bytesToHex(createPublicKey(createPrivateKey({ key: der, format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(-32));
}

/** Load the bridge key seed, or create it (mode 600). Its content is never logged or put in an error message. */
export async function loadKey(file, log = () => {}) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  try {
    await writeFile(file, bytesToHex(randomBytes(32)), { mode: 0o600, flag: "wx" });
    log("created a new bridge key in", file);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  if ((await stat(file)).mode & 0o077) {
    await chmod(file, 0o600);
    log("warning: the bridge key file was readable by others, permissions set to 600:", file);
  }
  const hex = (await readFile(file, "utf8")).trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`bridge key file ${file} is not a 64-hex-char seed`);
  return hexToBytes(hex);
}

async function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp.${process.pid}`;
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await rename(tmp, file);
}

// What differs per network; another bridge passes its own and a client with the same five methods as the Matrix one.
const MATRIX_NET = {
  label: "Matrix",
  toRadica: matrixToRadica,
  announcement: R.ANNOUNCEMENT,
  hint: (e, config) => matrixHint(e, config.homeserver),
  warnOwn: true,
};

/**
 * @param {{config, sk: Uint8Array, matrix, logs: {getEntries, append, getFeed}, state, save: (state)=>Promise<void>,
 *          now?: ()=>number, log?: (...a)=>void, net?: typeof MATRIX_NET}} deps
 * `state` is `R.normalizeState(...)`; `save` persists it. `logs` functions take the Freenet `api` as first argument.
 */
export function createBridge({ config, sk, matrix, logs, state, save, now = Date.now, log = () => {}, net = MATRIX_NET }) {
  const { label } = net;
  const me = publicKeyOf(sk);
  const app = config.app;
  const mxOf = new Map(); // radica room id -> resolved Matrix !room id
  const radOf = new Map(); // resolved Matrix room id -> radica room id
  const joinNext = new Map(); // radica room id -> earliest next join attempt
  const stopped = new Map(); // radica room id -> reason (remote side), until restart
  const ctxs = new Map(); // radica room id -> {status: "on"|"off"|"wait", room?, key?, entries?, why?}
  const lastWhy = new Map();
  const buckets = new Map();
  const names = new Map();
  let botMxid = "";
  let warnedOwn = false;

  const stop = (roomId, why) => {
    if (stopped.has(roomId)) return;
    stopped.set(roomId, why);
    log(`[bridge] ${roomId}: stopped, ${why} (restart the bridge after fixing it)`);
  };
  const appendChat = async (api, roomId, plaintext, key) => {
    const msg = await signPrivateRoomMessage(sk, roomId, plaintext, key);
    await logs.append(api, `room/${roomId}`, await signEntry(sk, `room/${roomId}`, app, { type: "chat", message: msg }));
    return msg.id;
  };

  /** Verified Radica display name, or "" (radicaToMatrix then uses the first 8 hex of the key). */
  async function nameOf(api, pk) {
    const hit = names.get(pk);
    if (hit && now() - hit.at < NAME_TTL_MS) return hit.name;
    let name = "";
    try {
      const raw = await logs.getFeed(api, pk);
      const profile = raw ? JSON.parse(raw)?.profile : null;
      // verifyProfileEncPub returns the enc_pub only when the profile signature (which covers display_name) verifies.
      if (profile && typeof profile.display_name === "string" && (await verifyProfileEncPub(pk, profile, app)) !== pk) name = profile.display_name;
    } catch {}
    names.set(pk, { name, at: now() });
    return name;
  }

  async function startup(api) {
    try {
      botMxid = (await matrix.whoami()).user_id;
    } catch (e) {
      const hint = net.hint(e, config);
      if (hint) e.message += ` (${hint})`;
      throw e;
    }
    log(`[bridge] ${label} bot account:`, botMxid);
    if (net.warnOwn && !warnedOwn) {
      warnedOwn = true;
      log(`[bridge] warning: messages sent from ${botMxid} itself are never relayed (loop guard): use a dedicated Matrix account for the bot`);
    }
    if (!state.since) {
      // First start: take the current sync position and relay nothing from before it.
      const res = await matrix.sync({ timeout: 0, filter: syncFilter([], 0) });
      state.since = res.next_batch;
      await save(state);
    }
  }

  async function joinRooms() {
    for (const [roomId, alias] of Object.entries(config.rooms)) {
      if (mxOf.has(roomId) || stopped.has(roomId) || now() < (joinNext.get(roomId) ?? 0)) continue;
      try {
        const mx = await matrix.join(alias);
        if (await matrix.isEncrypted(mx)) { stop(roomId, `${label} room ${alias} is end-to-end encrypted (not supported in v1)`); continue; }
        mxOf.set(roomId, mx);
        radOf.set(mx, roomId);
        log(`[bridge] joined ${label} room ${alias} for ${roomId}`);
      } catch (e) {
        joinNext.set(roomId, now() + JOIN_RETRY_MS);
        log(`[bridge] cannot join ${label} room ${alias} (${e.message}), retry in 5 min`);
      }
    }
  }

  /** Matrix -> queue. The long-poll also paces the loop (timeout = POLL_MS). */
  async function pullMatrix() {
    const ids = [...radOf.keys()].filter((mx) => !stopped.has(radOf.get(mx)));
    const res = await matrix.sync({ since: state.since, timeout: config.pollMs, filter: syncFilter(ids) });
    for (const mx of R.leftRooms(res)) if (radOf.has(mx)) stop(radOf.get(mx), `the bot left or was removed from the ${label} room`);
    for (const [mx, view] of Object.entries(roomEvents(res))) {
      const roomId = radOf.get(mx);
      if (!roomId || stopped.has(roomId)) continue;
      if (view.encrypted) { stop(roomId, `the ${label} room turned on encryption`); continue; }
      const rs = state.rooms[roomId];
      if (!rs || ctxs.get(roomId)?.status === "off") continue; // not bridged (yet): nothing is relayed, nothing is queued
      if (view.limited) log(`[bridge] ${roomId}: ${label} skipped some events (gap in /sync)`);
      const dropped = R.enqueue(state, R.planInbound(view, rs, botMxid, roomId, net.toRadica));
      if (dropped) log(`[bridge] queue full, dropped ${dropped} oldest ${label} messages`);
    }
    state.since = res.next_batch ?? state.since;
    await save(state); // queue and since together: a crash after this re-sends nothing and loses nothing
  }

  /** Fold each configured room, check consent, open the key; first time: room_join (key_proof) + announcement. */
  async function refreshRooms(api) {
    for (const roomId of Object.keys(config.rooms)) {
      let ctx;
      try {
        const entries = await logs.getEntries(api, `room/${roomId}`);
        // null = timeout or not found (node restarting): neither proves the room is gone, so wait and keep the queue
        if (entries === null) ctx = { status: "wait", why: "cannot read the room log yet" };
        else {
          const room = foldRoom(entries, roomId, { maintainerPk: RADICA_MAINTAINER, aiReporters: AI_REPORTERS });
          const why = R.inactiveReason(room, me);
          const key = why ? null : await decryptRoomKey(sk, me, room);
          ctx = why ? { status: "off", why } : key ? { status: "on", room, key, entries } : { status: "wait", why: "cannot open the room key yet" };
        }
      } catch (e) {
        ctx = { status: "wait", why: `Freenet read failed (${e.message})` };
      }
      ctxs.set(roomId, ctx);
      const label = ctx.status === "on" ? "bridging" : ctx.why;
      if (lastWhy.get(roomId) !== label) { lastWhy.set(roomId, label); log(`[bridge] ${roomId}: ${label}`); }
      if (ctx.status !== "on" || stopped.has(roomId) || !mxOf.has(roomId)) continue;

      const rs = R.roomState(state, roomId, now());
      // A fresh key_proof after every rotation, so an old client's kick (which checks proofs) still re-keys the bridge.
      const proof = computeRoomJoinProof(ctx.key, roomId, me);
      if (rs.keyProof !== proof) {
        await logs.append(api, `room/${roomId}`, await signEntry(sk, `room/${roomId}`, app, {
          type: "room_join", roomId, encrypted_key: ctx.room.encrypted_keys?.[me], key_proof: proof,
        }));
        rs.keyProof = proof;
        await save(state);
      }
      if (!rs.announced) {
        await appendChat(api, roomId, net.announcement, ctx.key);
        rs.announced = true;
        await save(state);
      }
    }
  }

  /** Radica -> Matrix. Stops at the first unsent message so the cursor never passes it. */
  async function pushRadica(api) {
    for (const [roomId, ctx] of ctxs) {
      const mx = mxOf.get(roomId);
      const rs = state.rooms[roomId];
      if (ctx.status !== "on" || !mx || !rs || stopped.has(roomId)) continue;
      const { send, skip } = R.selectOutbound(ctx.entries, ctx.room, rs, me, now());
      let dirty = skip.length > 0;
      for (const id of skip) R.markSkipped(rs, id);
      for (const m of send) {
        const plain = m.text.startsWith("sym:") ? await decryptWithSymmetricKey(ctx.key, m.text) : m.text;
        const line = typeof plain !== "string" ? null : m.bridged ? R.crossRelay(plain, label) : { name: await nameOf(api, m.sender), text: plain };
        const req = line ? radicaToMatrix({ id: m.id, sender: m.sender, text: line.text }, line.name, roomId) : null;
        if (!req) { R.markSkipped(rs, m.id); dirty = true; continue; } // sealed with an older key, empty, or not cross-relayable
        if (!R.takeToken(buckets, `out:${roomId}`, config.matrixMaxPerMin, now())) break;
        try {
          await matrix.sendText(mx, req.txnId, req.content.body, { [BRIDGE_CONTENT_KEY]: req.content[BRIDGE_CONTENT_KEY] });
          R.markSent(rs, m);
        } catch (e) {
          if (e.status === 400 || e.status === 413) { log(`[bridge] ${roomId}: ${label} refused ${m.id} (${e.message}), skipped`); R.markSkipped(rs, m.id); dirty = true; continue; }
          log(`[bridge] ${roomId}: send to ${label} failed (${e.message}), retry next tick`);
          break;
        }
        // Saved per message: not every network deduplicates a resend (Matrix does, by txnId).
        await save(state);
        dirty = false;
      }
      if (dirty) await save(state);
    }
  }

  /** Queue -> Radica, oldest first, per-room rate limit; a failure keeps the item and pauses that room until next tick. */
  async function drainQueue(api) {
    const blocked = new Set();
    for (const item of [...state.queue]) {
      const ctx = ctxs.get(item.room);
      const drop = ctx?.status === "off" || stopped.has(item.room) || !config.rooms[item.room];
      if (!drop && (ctx?.status !== "on" || blocked.has(item.room))) continue;
      if (!drop && !R.takeToken(buckets, `in:${item.room}`, config.radicaMaxPerMin, now())) { blocked.add(item.room); continue; }
      try {
        if (drop) log(`[bridge] ${item.room}: no longer bridged, dropped a queued ${label} message`);
        else if (item.del) await logs.append(api, `room/${item.room}`, await signEntry(sk, `room/${item.room}`, app, { type: "chat_delete", roomId: item.room, messageId: item.del }));
        else R.remember(state.rooms[item.room], item.eventId, await appendChat(api, item.room, item.text, ctx.key));
        state.queue.splice(state.queue.indexOf(item), 1);
        await save(state);
      } catch (e) {
        log(`[bridge] ${item.room}: append failed (${e.message}), retry next tick`);
        blocked.add(item.room);
      }
    }
  }

  async function tick(api) {
    await joinRooms();
    await pullMatrix();
    await refreshRooms(api); // after the long-poll, so the key used below is the newest
    await pushRadica(api);
    await drainQueue(api);
  }

  return { me, startup, tick, get botMxid() { return botMxid; }, stopped, ctxs };
}

export const log = (...a) => console.log(new Date().toISOString(), ...a);

/** Key, persisted state, Freenet logs and the reconnect loop. `keyHint` = where the owner pastes the key. */
export async function run({ config, client, net, keyHint = "group -> Add bridge" }) {
  for (const w of config.warnings) log("[config] warning:", w);
  const sk = await loadKey(config.keyFile, log);
  // Printed before any chat network or Freenet call, so the owner can add the bridge even while those are misconfigured.
  log(`[bridge] Radica bridge key (the group owner pastes it in Radica: ${keyHint}):`, publicKeyOf(sk));
  log(`[bridge] Radica app path: ${config.app} (must match the path you open Radica at)`);
  const stateFile = join(config.dataDir, "bridge.json");
  let raw = null;
  try { raw = JSON.parse(await readFile(stateFile, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const state = R.normalizeState(raw);
  const logs = await openLogs({ nodeWs: config.freenetWs, app: config.app, logWasm: config.logWasm, feedWasm: config.feedWasm, log });
  const bridge = createBridge({ config, sk, matrix: client, net, logs, state, save: (s) => writeJsonAtomic(stateFile, s), log });
  let started = false;
  for (;;) {
    try {
      const api = await logs.connect();
      log("connected to", config.freenetWs);
      if (!started) { await bridge.startup(api); started = true; }
      while (!api.closed) {
        try {
          await bridge.tick(api);
        } catch (e) {
          if (api.closed) break;
          log("tick failed, retrying in 30s:", e.message || e);
          await sleep(ERROR_WAIT_MS);
        }
      }
      log("Freenet WebSocket closed, reconnecting");
    } catch (e) {
      log("error, retrying in 30s:", e.message || e);
      await sleep(ERROR_WAIT_MS);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig(process.env);
  await run({ config, client: createMatrixClient({ homeserver: config.homeserver, accessToken: config.accessToken, log }) });
}
