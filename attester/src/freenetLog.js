// Freenet log/feed access shared by the attester and bridge-matrix/: connect, read and append log entries, read feeds.
// No top-level side effects: everything is set up by openLogs().
import { readFile } from "node:fs/promises";
import * as ed from "@noble/ed25519";
import { blake3 } from "@noble/hashes/blake3.js";
import {
  ContractContainer, ContractKey, ContractType, DeltaUpdate, FreenetWsApi, GetRequest, PutRequest, UpdateData,
  UpdateDataType, UpdateRequest, WasmContractV1,
} from "@freenetorg/freenet-stdlib";
import { ContractCodeT } from "@freenetorg/freenet-stdlib/common";
import { RelatedContractsT } from "@freenetorg/freenet-stdlib/client-request";
import { bytesToHex, hexToBytes } from "./core.js";
import { encryptWithSymmetricKey } from "./roomCrypto.js";

/** Load log.wasm and contract.wasm and return the Freenet helpers bound to that node, app path and build. */
export async function openLogs({ nodeWs, app, logWasm, feedWasm, mediaWasm, timeoutMs = 45_000, log = console.log }) {
  const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("Freenet request timeout")), timeoutMs))]);

  const code = new Uint8Array(await readFile(logWasm));
  const codeHash = blake3(code);
  const paramsOf = (name) => new TextEncoder().encode(`radica/${name}|${app}`);
  const keyOf = (name) => new ContractKey(blake3(new Uint8Array([...codeHash, ...paramsOf(name)])), codeHash);

  // a persona's feed (contract/): parameters = its 32-byte key || app path, as in ui/src/network.ts
  const feedCode = new Uint8Array(await readFile(feedWasm));
  const feedHash = blake3(feedCode);
  const feedParams = (author) => new Uint8Array([...hexToBytes(author), ...new TextEncoder().encode(app)]);

  // images (media-contract/): parameters = the image's BLAKE3 hash, as in ui/src/network.ts
  const mediaCode = mediaWasm ? await readFile(mediaWasm).catch((e) => (log("[media] no media.wasm:", e.message), null)) : null;
  const mediaCodeHash = mediaCode && blake3(new Uint8Array(mediaCode));

  /** The bytes stored for image `hash` (not verified here), or null when absent. */
  async function getMedia(api, hash) {
    if (!mediaCodeHash) return null;
    try {
      const key = new ContractKey(blake3(new Uint8Array([...mediaCodeHash, ...hexToBytes(hash)])), mediaCodeHash);
      const r = await withTimeout(api.get(new GetRequest(key, false, false)));
      return r.state.length ? Uint8Array.from(r.state) : null;
    } catch {
      return null;
    }
  }

  function connect() {
    return withTimeout(new Promise((resolve, reject) => {
      const api = new FreenetWsApi(new URL(nodeWs), {
        onContractPut() {}, onContractGet() {}, onContractUpdate() {}, onContractUpdateNotification() {},
        onContractNotFound() {}, onDelegateResponse() {},
        onErr: (e) => log("[freenet]", e?.cause ?? e),
        onOpen: () => resolve(api),
        onClose: () => { api.closed = true; reject(new Error("Freenet WebSocket closed")); }, // ponytail: flag closed socket so main loop reconnects after node self-update
      }, "");
    }));
  }

  async function getFeed(api, author) {
    try {
      const r = await withTimeout(api.get(new GetRequest(new ContractKey(blake3(new Uint8Array([...feedHash, ...feedParams(author)])), feedHash), false, false)));
      return new TextDecoder().decode(Uint8Array.from(r.state));
    } catch {
      return ""; // no feed yet, or not reachable now: looked at again next pass
    }
  }

  async function getEntries(api, name) {
    try {
      const r = await withTimeout(api.get(new GetRequest(keyOf(name), false, false)));
      return r.state.length ? JSON.parse(new TextDecoder().decode(Uint8Array.from(r.state))).entries ?? {} : {};
    } catch (e) {
      // a log nobody has written to yet is not on the network: the node may time out instead of saying "not found"
      if (/not found|timeout/i.test(String(e?.message ?? e))) return null;
      throw e;
    }
  }

  async function append(api, name, entry) {
    const bytes = Array.from(new TextEncoder().encode(JSON.stringify({ entries: { [`${entry.author}:${entry.id}`]: entry } })));
    if ((await getEntries(api, name)) === null) {
      const contract = new WasmContractV1(new ContractCodeT(Array.from(code), Array.from(codeHash)), Array.from(paramsOf(name)), keyOf(name));
      await withTimeout(api.put(new PutRequest(new ContractContainer(ContractType.WasmContractV1, contract), bytes, new RelatedContractsT(), true)));
    } else {
      await withTimeout(api.update(new UpdateRequest(keyOf(name), new UpdateData(UpdateDataType.DeltaUpdate, new DeltaUpdate(bytes)))));
    }
  }

  return { connect, getEntries, append, getFeed, getMedia, withTimeout, code, codeHash, paramsOf, keyOf, feedCode, feedHash, feedParams };
}

/** A private-room chat message signed by `sk`, its text sealed with the room key (the `message` of a `chat` entry). */
export async function signPrivateRoomMessage(sk, roomId, plaintext, roomKey) {
  const sender = bytesToHex(await ed.getPublicKeyAsync(sk)).toLowerCase();
  const id = `msg_${Date.now()}_${bytesToHex(crypto.getRandomValues(new Uint8Array(3)))}`;
  const timestamp = Date.now();
  const sigMsg = `${id}:${roomId}:${sender}:privateroom:${plaintext}:${timestamp}`;
  const sig = bytesToHex(await ed.signAsync(new TextEncoder().encode(sigMsg), sk));
  const text = await encryptWithSymmetricKey(roomKey, plaintext);
  return { id, room_id: roomId, private_room_id: roomId, sender, text, timestamp, sig };
}
