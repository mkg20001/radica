// FEC encode + seal of a big attachment (TASK-121). chatMedia.ts runs it in a Vite inline worker (one blob: URL, like
// pow.ts, so it also works in Freenet's sandboxed page) and inline where no Worker works (Node tests, odd WebViews).
// Kept free of DOM and storage imports: it is the worker's whole bundle.
// @ts-expect-error untyped subpath: the package root would also pull freenet-stdlib into the worker bundle
import { encodeFEC as encodeFECUntyped } from "freenet-blob/fec";
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

const encodeFEC: typeof import("freenet-blob").encodeFEC = encodeFECUntyped;

export const CHUNK_MANIFEST_FEC_MAGIC = "radica-fec1\n";
/** Reed-Solomon over GF(2^8): past 256 shards (K + M) freenet-blob encodes garbage without an error. */
export const MAX_FEC_SHARDS = 256;

export async function sealWithKey(plainBytes: Uint8Array, keyHex: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey("raw", hexToBytes(keyHex) as BufferSource, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, cryptoKey, plainBytes as BufferSource);
  const sealed = new Uint8Array(12 + cipherBuf.byteLength);
  sealed.set(iv, 0);
  sealed.set(new Uint8Array(cipherBuf), 12);
  return sealed;
}

/** FEC-encode `plainBytes` in `shardSize` shards, seal each and the manifest with `keyHex`; the manifest is the last blob. */
export async function sealFecShards(
  plainBytes: Uint8Array,
  keyHex: string,
  shardSize: number,
): Promise<{ blobs: Uint8Array[]; hash: string }> {
  const k = Math.max(1, Math.ceil(plainBytes.byteLength / shardSize));
  const m = k <= 1 ? 1 : Math.min(64, Math.max(2, Math.ceil(k * 0.33))); // freenet-blob's default parity count
  if (k + m > MAX_FEC_SHARDS) throw new Error(`File needs ${k + m} pieces, over the ${MAX_FEC_SHARDS} piece limit.`);
  const fec = encodeFEC(plainBytes, { shardSize, parityCount: m });
  const blobs: Uint8Array[] = [];
  const hashes: string[] = [];
  for (const shard of fec.shards) {
    const sealed = await sealWithKey(shard.data, keyHex);
    blobs.push(sealed);
    hashes.push(bytesToHex(blake3(sealed)));
  }
  const manifestData = JSON.stringify({
    k: fec.k,
    m: fec.m,
    total: fec.totalShards,
    shardSize: fec.shardSize,
    originalSize: fec.originalSize,
    hashes,
  });
  const manifest = await sealWithKey(new TextEncoder().encode(CHUNK_MANIFEST_FEC_MAGIC + manifestData), keyHex);
  blobs.push(manifest);
  return { blobs, hash: bytesToHex(blake3(manifest)) };
}

// Worker entry: only inside a worker, so importing this module on the page or in Node does nothing.
const g = globalThis as unknown as { WorkerGlobalScope?: unknown; postMessage: (msg: unknown, transfer?: Transferable[]) => void; onmessage: unknown };
if (typeof g.WorkerGlobalScope === "function" && globalThis instanceof (g.WorkerGlobalScope as typeof Object)) {
  g.onmessage = async (e: MessageEvent<{ bytes: Uint8Array; keyHex: string; shardSize: number }>) => {
    try {
      const res = await sealFecShards(e.data.bytes, e.data.keyHex, e.data.shardSize);
      g.postMessage(res, res.blobs.map((b) => b.buffer as ArrayBuffer));
    } catch (err) {
      g.postMessage({ error: (err as Error)?.message || String(err) });
    }
  };
  g.postMessage({ ready: true }); // tells the page the worker loaded at all (some sandboxed WebViews never start it)
}
