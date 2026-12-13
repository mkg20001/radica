// TASK-105 test-1: freenet-migrate pointer records (`src/pointer.ts`, moved out of `delta.ts` by core-2): Delta keeps its
// behaviour, and fedlink's meta pointer (`pointerKey(bridge, "fedlink.meta")`) matches fedlink's own fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as ed from "@noble/ed25519";
import { POINTER_CODE, pointerKey, pointerParams, verifyPointer } from "../src/pointer.ts";
import { pointerKey as deltaPointerKey, verifyPointer as deltaVerifyPointer } from "../src/delta.ts";
import { bytesToHex, hexToBytes } from "../src/crypto.ts";
import { toBase58 } from "../src/base58.ts";
import "../src/fedlinkWire.ts"; // sets noble's sync sha512 (as the app does)

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/fedlink/${name}.json`, import.meta.url), "utf8"));
const keys = fx("keys");
const meta = fx("meta");

const DELTA_AUTHOR = "3c4fb1c726ac4bccc564fea5d1d74100ec5477605bfec868dea60879d9b6d975";
const DELTA_RECORD = "0000000190bc44f4f2e76aeb5aec732920c1d73ffa3d108f6e661ad84474774b246fabe359b78970b1853843340b8862e2330ad946f02fd801e44803d81e1de4a3b583909d74277582215312ccb196e0faadeda0365b4b0b25a9bf32083e5a4b40ca8507";

/** A pointer record signed by `seedHex` (freenet-migrate's layout). */
async function record(seedHex: string, appId: string, version: number, codeHash: Uint8Array): Promise<Uint8Array> {
  const author = bytesToHex(await ed.getPublicKeyAsync(hexToBytes(seedHex)));
  const head = new Uint8Array(36);
  new DataView(head.buffer).setUint32(0, version);
  head.set(codeHash, 4);
  const msg = new Uint8Array([...new TextEncoder().encode("freenet-pointer/state-v1"), ...pointerParams(author, appId), ...head]);
  return new Uint8Array([...head, ...(await ed.signAsync(msg, hexToBytes(seedHex)))]);
}

test("pointer: Delta's pointer through the shared module is unchanged", async () => {
  assert.equal(toBase58(hexToBytes(POINTER_CODE)), "8wnAPaSRY1oYZCz723fdwK6BgzL6q8ozP3buVovXnt6v");
  assert.equal(pointerKey(DELTA_AUTHOR, "delta.site-contract").encode(), deltaPointerKey().encode());
  assert.equal(deltaPointerKey().encode(), "6a8ZBaFft9wVFd1mAWVRRZepXXrnQNzRCD5tqM71hBm5");
  const rec = hexToBytes(DELTA_RECORD);
  const want = { version: 1, codeHash: DELTA_RECORD.slice(8, 72) };
  assert.deepEqual(await verifyPointer(rec, DELTA_AUTHOR, "delta.site-contract"), want);
  assert.deepEqual(await deltaVerifyPointer(rec), want);
  assert.equal(await verifyPointer(rec, DELTA_AUTHOR, "fedlink.meta"), null); // another app id
});

test("pointer: fedlink's meta pointer params, key and signed record (fixture)", async () => {
  const bridge = keys.bridge.public;
  assert.equal(bytesToHex(pointerParams(bridge, meta.pointer.app_id)), meta.pointer.params);
  const key = pointerKey(bridge, "fedlink.meta");
  assert.equal(key.encode(), meta.pointer.instance_id);
  assert.equal(bytesToHex(key.codePart()!), POINTER_CODE);
  assert.deepEqual(await verifyPointer(hexToBytes(meta.pointer.state), bridge, "fedlink.meta"), { version: meta.pointer.version, codeHash: meta.pointer.code_hash });
  // the same record built here is byte-equal to fedlink's `meta_pointer_state(bridge, 1, [9;32])`
  assert.equal(bytesToHex(await record(keys.bridge.seed, "fedlink.meta", 1, new Uint8Array(32).fill(9))), meta.pointer.state);
});

test("pointer: records not signed by the author, for another app id, version 0 or malformed are refused", async () => {
  const bridge = keys.bridge.public;
  const state = hexToBytes(meta.pointer.state);
  assert.equal(await verifyPointer(hexToBytes(meta.foreign_pointer.state), bridge, "fedlink.meta"), null);
  assert.equal(await verifyPointer(state, keys.other.public, "fedlink.meta"), null);
  assert.equal(await verifyPointer(state, bridge, "fedlink.metb"), null);
  const flipped = state.slice();
  flipped[10] ^= 1; // code hash
  assert.equal(await verifyPointer(flipped, bridge, "fedlink.meta"), null);
  assert.equal(await verifyPointer(state.slice(0, 99), bridge, "fedlink.meta"), null);
  assert.equal(await verifyPointer(new Uint8Array([...state, 0]), bridge, "fedlink.meta"), null);
  assert.equal(await verifyPointer(await record(keys.bridge.seed, "fedlink.meta", 0, new Uint8Array(32).fill(9)), bridge, "fedlink.meta"), null);
  // a newer record by the author passes with its own version and code
  assert.deepEqual(await verifyPointer(await record(keys.bridge.seed, "fedlink.meta", 7, new Uint8Array(32).fill(5)), bridge, "fedlink.meta"), { version: 7, codeHash: "05".repeat(32) });
});
