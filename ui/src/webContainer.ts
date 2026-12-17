// A Freenet web container's state, fetched as a contract over the node's WebSocket and unpacked in the page (TASK-124):
// at a custom domain the node serves no other container's files, so the heavy ones (heavyAssets.ts) come this way.
// Imported only dynamically (xz decoder included), so none of it is in the main chunk.
// State format written by `fdev website publish`: u64 BE metadata length | metadata (CBOR: version, signature, which the
// node checked against the contract's key) | u64 BE archive length | archive = one xz stream holding a tar.
import { ContractKey, FreenetWsApi, GetRequest } from "@freenetorg/freenet-stdlib";
import { ContractResponse, ContractResponseType, Error as HostError, GetResponse, HostResponse, HostResponseType, NotFound, StreamChunk } from "@freenetorg/freenet-stdlib/host-response";
import { ByteBuffer } from "flatbuffers"; // freenet-stdlib's own decoder (its dependency, hoisted by npm)
import * as xzModule from "xz-decompress";
import { fingerprintOf } from "../scripts/heavy.mjs";
import { pageAuthToken, wsUrl } from "./network.ts";

// a webpack UMD bundle: Vite exposes its named export, Node only its module.exports as default
const { XzReadableStream } = (xzModule as unknown as { default?: typeof xzModule }).default ?? xzModule;

/** Over what a node unpacks for one container (48 MiB, 4096 entries): anything bigger is not a container of ours. */
const MAX_TAR = 64 * 1048576;
const MAX_CHUNKS = 256; // the stdlib's cap: 256 chunks of 256 KiB
const IDLE_MS = 120_000;

/** xz-decodes the whole stream, refusing output over MAX_TAR (an xz bomb would otherwise fill the memory). */
async function unxz(archive: Uint8Array): Promise<Uint8Array> {
  const input = new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(archive), c.close()) });
  const reader = new XzReadableStream(input).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    size += r.value.length;
    if (size > MAX_TAR) {
      await reader.cancel();
      throw new Error("web container: archive too large");
    }
    parts.push(r.value);
  }
  const out = new Uint8Array(size);
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

/** A NUL-terminated tar header field. */
const field = (b: Uint8Array): string => new TextDecoder().decode(b.indexOf(0) < 0 ? b : b.subarray(0, b.indexOf(0)));

/** The files of a web container state, by path ("moderation/litert/x.wasm"). Throws on anything but plain files and
 * directories, on a path that leaves the container, and on a truncated or malformed state. */
export async function unpackWebContainer(state: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength);
  const lengthAt = (at: number): number => {
    if (at + 8 > state.length) throw new Error("web container: truncated state");
    const n = view.getBigUint64(at);
    if (n > BigInt(state.length)) throw new Error("web container: bad length");
    return Number(n);
  };
  const archiveAt = 8 + lengthAt(0);
  const archiveLength = lengthAt(archiveAt);
  if (archiveAt + 8 + archiveLength !== state.length) throw new Error("web container: bad length");
  const tar = await unxz(state.subarray(archiveAt + 8));

  const files = new Map<string, Uint8Array>();
  for (let at = 0; ; ) {
    if (at + 512 > tar.length) throw new Error("web container: truncated archive");
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) return files; // end of archive
    const name = field(header.subarray(0, 100)).replace(/^\.\//, "");
    const sizeField = field(header.subarray(124, 136)).trim();
    if (!/^[0-7]+$/.test(sizeField)) throw new Error("web container: bad entry size");
    const size = parseInt(sizeField, 8);
    const type = String.fromCharCode(header[156]);
    const start = at + 512;
    if (start + size > tar.length) throw new Error("web container: truncated archive");
    at = start + Math.ceil(size / 512) * 512;
    if (type === "5") continue; // a directory ("." included)
    if (type !== "0" && type !== "\0") throw new Error(`web container: unsupported entry type ${JSON.stringify(type)}`);
    if (!name || name.startsWith("/") || name.split("/").some((s) => s === "" || s === "." || s === "..")) throw new Error(`web container: unsafe path ${JSON.stringify(name)}`);
    files.set(name, tar.subarray(start, start + size));
  }
}

/** The container's files when they hash to `fingerprint` (scripts/heavy.mjs), else throws: nothing of it may be used.
 * The root index.html is not covered by the fingerprint, so it is dropped. */
export async function verifiedFiles(state: Uint8Array, fingerprint: string): Promise<Map<string, Uint8Array>> {
  const files = await unpackWebContainer(state);
  if (!fingerprint || fingerprintOf(files) !== fingerprint) throw new Error("files do not match this Radica version");
  files.delete("index.html");
  return files;
}

const sameBytes = (a: Uint8Array | null | undefined, b: Uint8Array): boolean => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The state of the contract `instanceId`, fetched with one GET on a socket of its own, closed at the end: the feed's
 * socket keeps its queue and 30 s timeouts, and the answer (up to tens of MB) is read from the frames without the
 * stdlib's copy into a JS array. `onProgress` gets the fraction received (0..1) when the node streams it in chunks.
 * Rejects when the node has no such contract, answers an error, closes, or sends nothing for 120 s.
 */
export async function fetchContainerState(instanceId: string, onProgress?: (fraction: number) => void): Promise<Uint8Array> {
  const wanted = ContractKey.fromInstanceId(instanceId);
  const wantedId = wanted.bytes();
  return new Promise((resolve, reject) => {
    let settled = false;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const streams = new Map<number, { parts: (Uint8Array | undefined)[]; got: number }>();
    let api: FreenetWsApi | undefined;
    const ws = (): WebSocket | undefined => (api as unknown as { ws?: WebSocket } | undefined)?.ws;
    const finish = (err: Error | null, state?: Uint8Array): void => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      streams.clear();
      ws()?.close();
      if (err) reject(err);
      else resolve(state!);
    };
    const arm = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => finish(new Error("no answer from the node")), IDLE_MS);
    };
    const handle = (buf: Uint8Array): void => {
      const res = HostResponse.getRootAsHostResponse(new ByteBuffer(buf));
      switch (res.responseType()) {
        case HostResponseType.StreamChunk: {
          const chunk: StreamChunk = res.response(new StreamChunk());
          const [id, index, total] = [chunk.streamId(), chunk.index(), chunk.total()];
          if (total < 1 || total > MAX_CHUNKS || index >= total) throw new Error("bad stream chunk");
          const s = streams.get(id) ?? { parts: new Array<Uint8Array | undefined>(total), got: 0 };
          streams.set(id, s);
          if (s.parts.length !== total || s.parts[index]) throw new Error("bad stream chunk");
          s.parts[index] = chunk.dataArray() ?? new Uint8Array();
          onProgress?.(++s.got / total);
          if (s.got < total) return;
          streams.delete(id);
          const whole = new Uint8Array(s.parts.reduce((n, p) => n + p!.length, 0));
          s.parts.reduce((at, p) => (whole.set(p!, at), at + p!.length), 0);
          return handle(whole);
        }
        case HostResponseType.ContractResponse: {
          const cr: ContractResponse = res.response(new ContractResponse());
          if (cr.contractResponseType() === ContractResponseType.GetResponse) {
            const get: GetResponse = cr.contractResponse(new GetResponse());
            if (!sameBytes(get.key()?.instance()?.dataArray(), wantedId)) return; // not the contract asked for
            const state = get.stateArray();
            if (!state?.length) throw new Error("empty state");
            return finish(null, state);
          }
          if (cr.contractResponseType() === ContractResponseType.NotFound) {
            const nf: NotFound = cr.contractResponse(new NotFound());
            if (sameBytes(nf.instanceId()?.dataArray(), wantedId)) finish(new Error("not found on the node"));
          }
          return;
        }
        case HostResponseType.Error:
          return finish(new Error((res.response(new HostError()) as HostError).msg() ?? "node error"));
      }
    };
    arm();
    try {
      api = new FreenetWsApi(wsUrl(), {
        onContractPut() {},
        onContractGet() {},
        onContractUpdate() {},
        onContractUpdateNotification() {},
        onContractNotFound() {},
        onDelegateResponse() {},
        onErr() {},
        onOpen: () => {
          // the stdlib's own promise times out at 30 s: the answer is read below instead
          api!.get(new GetRequest(wanted, false, false)).catch(() => {});
        },
        onClose: () => finish(new Error("connection closed")),
      }, pageAuthToken());
      ws()!.onmessage = (ev: MessageEvent) => {
        if (settled) return;
        arm();
        try {
          handle(new Uint8Array(ev.data as ArrayBuffer));
        } catch (e) {
          finish(e instanceof Error ? e : new Error(String(e)));
        }
      };
    } catch (e) {
      finish(e instanceof Error ? e : new Error(String(e)));
    }
  });
}
