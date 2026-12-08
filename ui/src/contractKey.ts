// Contract addresses as a Freenet node derives them, and the floor of a signed pointer record (a Freenet app that
// re-keys its contracts publishes a record naming the current code hash, e.g. Delta's FREENET.md).
import { blake3 } from "@noble/hashes/blake3.js";
import { ContractKey, type GetResponse } from "@freenetorg/freenet-stdlib";
import { hexToBytes } from "./crypto.ts";

/** A contract instance id: `BLAKE3(code hash || params)`, as a node derives it. */
export const instanceOf = (codeHash: string, params: Uint8Array): Uint8Array => blake3(new Uint8Array([...hexToBytes(codeHash), ...params]));

/** The full key (the code hash kept: an update needs it, a get does not). */
export const keyOf = (codeHash: string, params: Uint8Array): ContractKey => new ContractKey(instanceOf(codeHash, params), hexToBytes(codeHash));

/** Extract a `ContractKey` (preserving a 32-byte `codePart` when present on the key or returned contract) from a
 *  `GetResponse`, falling back to `r.key` (when it carries a 32-byte instance id) or `fallback`. */
export function contractKeyFromGetResponse(r: GetResponse, fallback: ContractKey): ContractKey {
  const rInst = r.key?.bytes?.();
  const instance = rInst?.length === 32 ? rInst : fallback.bytes();
  const keyCode = r.key?.codePart?.();
  if (keyCode?.length === 32) {
    return rInst?.length === 32 && r.key instanceof ContractKey ? r.key : new ContractKey(instance, Uint8Array.from(keyCode));
  }
  const contract = r.contract?.contract;
  const cKeyCode = contract?.key?.code;
  if (cKeyCode?.length === 32) return new ContractKey(instance, Uint8Array.from(cKeyCode));
  const codeHash = contract?.data?.codeHash;
  if (codeHash?.length === 32) return new ContractKey(instance, Uint8Array.from(codeHash));
  const wasm = contract?.data?.data;
  if (wasm?.length) return new ContractKey(instance, blake3(Uint8Array.from(wasm)));
  if (rInst?.length === 32) return r.key instanceof ContractKey ? r.key : new ContractKey(rInst);
  return fallback;
}

export type Floor = { version: number; codeHash: string };

/** What a verified record does to the floor: a lower version never wins; at an equal version the lower code hash
 *  does, as in the pointer contract's own merge, so every install converges on one answer. */
export function nextFloor(floor: Floor | null, rec: Floor | null): Floor | null {
  if (!rec) return floor;
  if (!floor || rec.version > floor.version) return rec;
  if (rec.version === floor.version && rec.codeHash < floor.codeHash) return rec;
  return floor;
}
