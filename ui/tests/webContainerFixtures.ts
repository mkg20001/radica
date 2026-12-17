// TASK-124 test fixtures: web container states as `fdev website publish` writes them, built here without an xz encoder
// (stored LZMA2 chunks, which every xz decoder must accept), and a fake node answering GETs on a fake WebSocket.
// Importing this module sets the build's heavy keys and pins (heavyAssets.ts and translate.ts read them when imported:
// import this first) and the `?url` resolve hook network.ts needs in Node (webContainer.ts imports it).
import { register } from "node:module";
import { crc32 } from "node:zlib";
import * as flatbuffers from "flatbuffers"; // freenet-stdlib's own encoder (its dependency, hoisted by npm)
import { ContractKey } from "@freenetorg/freenet-stdlib";
import { ClientRequest, ClientRequestType, ContractRequestType } from "@freenetorg/freenet-stdlib/client-request";
import { ContractResponseT, ContractResponseType, ErrorT, GetResponseT, HostResponse, HostResponseT, HostResponseType, StreamChunkT } from "@freenetorg/freenet-stdlib/host-response";
import { ContractInstanceIdT, ContractKeyT } from "@freenetorg/freenet-stdlib/common";
import { fingerprintOf } from "../scripts/heavy.mjs";

register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.endsWith("?url")) return { url: "data:text/javascript," + encodeURIComponent("export default " + JSON.stringify(s)), shortCircuit: true };
  const r = await next(s, c);
  // pageSession: "?session=N" carried to every src module the page imports
  const q = c.parentURL?.includes("/src/") ? new URL(c.parentURL).searchParams.get("session") : null;
  return q && s.startsWith("./") && r.url.includes("/src/") ? { ...r, url: r.url + "?session=" + q } : r;
}`));
let sessions = 0;
/** `ui/src/<module>` as a new page session would load it: its own instances of every src module it imports (heavyAssets.ts'
 * loads and failures included), evaluated with the globals as they are now. */
export const pageSession = (module: string): Promise<any> => import(new URL(`../src/${module}?session=${++sessions}`, import.meta.url).href);

// The stdlib's 30 s GET timer outlives every test (webContainer.ts reads the answer itself): long timers never keep the
// process open, and webContainer.ts' 120 s idle timeout is IDLE_MS here.
export const IDLE_MS = 300;
export const st = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => {
  const t = st(f, ms === 120_000 ? IDLE_MS : ms, ...a);
  if ((ms ?? 0) >= 2000 && ms !== 120_000) t.unref();
  return t;
}) as typeof setTimeout;

const enc = new TextEncoder();
const bytes = (b: string | Uint8Array): Uint8Array => (typeof b === "string" ? enc.encode(b) : b);
const u32 = (n: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
};
const u64be = (n: number | bigint): Uint8Array => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n));
  return b;
};
const varint = (n: number): number[] => {
  const out: number[] = [];
  for (; n >= 0x80; n = Math.floor(n / 128)) out.push((n & 0x7f) | 0x80);
  return [...out, n];
};
const pad4 = (n: number): Uint8Array => new Uint8Array((4 - (n % 4)) % 4);
export const cat = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

export interface Entry {
  name: string;
  body?: string | Uint8Array;
  /** tar type flag: "0" file (default), "5" directory, "2" symlink, "L" GNU long name... */
  type?: string;
  /** the header's size field, when it must lie */
  size?: string;
}

/** A GNU tar (`ustar  \0`, as fdev writes), ended by two zero blocks unless `end` is false. */
export function tar(entries: Entry[], end = true): Uint8Array {
  const out: Uint8Array[] = [];
  for (const e of entries) {
    const body = bytes(e.body ?? "");
    const h = new Uint8Array(512);
    const put = (at: number, s: string) => h.set(enc.encode(s), at);
    put(0, e.name);
    put(100, "0000644\0");
    put(124, e.size ?? body.length.toString(8).padStart(11, "0") + "\0");
    put(136, "00000000000\0");
    put(148, "        ");
    put(156, e.type ?? "0");
    put(257, "ustar  \0");
    put(148, h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ");
    out.push(h, body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  if (end) out.push(new Uint8Array(1024));
  return cat(...out);
}

/** One xz stream (CRC32 check, one block of uncompressed LZMA2 chunks) holding `data`. */
export function xz(data: Uint8Array): Uint8Array {
  const flags = Uint8Array.of(0, 1);
  const bh = Uint8Array.of(2, 0, 0x21, 1, 0, 0, 0, 0); // 12-byte header: one filter, LZMA2, 4 KiB dictionary, padding
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < data.length; at += 65536) {
    const part = data.subarray(at, at + 65536);
    chunks.push(Uint8Array.of(at ? 2 : 1, (part.length - 1) >> 8, (part.length - 1) & 255), part); // 1: dictionary reset
  }
  const lzma2 = cat(...chunks, Uint8Array.of(0));
  const index = cat(Uint8Array.from([0, ...varint(1), ...varint(12 + lzma2.length + 4), ...varint(data.length)]));
  const indexPadded = cat(index, pad4(index.length));
  const footer = cat(u32(indexPadded.length / 4), flags); // backward size: (index + its CRC) / 4 - 1
  return cat(
    Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0), flags, u32(crc32(flags)),
    bh, u32(crc32(bh)), lzma2, pad4(12 + lzma2.length), u32(crc32(data)),
    indexPadded, u32(crc32(indexPadded)),
    u32(crc32(footer)), footer, enc.encode("YZ"),
  );
}

/** A web container state: u64 BE metadata length | metadata | u64 BE archive length | archive. */
export const webState = (archive: Uint8Array, meta: Uint8Array = new Uint8Array(148)): Uint8Array =>
  cat(u64be(meta.length), meta, u64be(archive.length), archive);

/** The state of a container holding `files` (path -> content), its root index.html included when given. */
export const containerState = (files: Record<string, string | Uint8Array>): Uint8Array =>
  webState(xz(tar([{ name: ".", type: "5" }, ...Object.entries(files).map(([name, body]) => ({ name, body }))])));

export const pinOf = (files: Record<string, string | Uint8Array>): string => fingerprintOf(Object.entries(files).map(([n, b]) => [n, bytes(b)]));

// ---- the containers of a fake Radica build ----
const PAGE = "<!doctype html><p>Files used by Radica.</p>";
export const FILES = {
  assets: { "index.html": PAGE, "gifs/shrug.gif": "GIF89a shrug", "translate/translator-worker.js": "/* worker */", "translate/bergamot-translator-worker.js": "/* engine */", "translate/bergamot-translator-worker.wasm": "\0asm engine" },
  filter: { "index.html": PAGE, "moderation/filter/ModeratorWeb.gz.bin": "gz wasm", "moderation/model/moderator.tflite": "model" },
  litert: { "index.html": PAGE, "moderation/litert/litert_wasm_internal.js": "/* rt */", "moderation/litert/litert_wasm_internal.wasm": "\0asm rt", "moderation/litert/litert_wasm_compat_internal.js": "/* rt */", "moderation/litert/litert_wasm_compat_internal.wasm": "\0asm rt" },
  "lang-it": { "index.html": PAGE, "registry.json": "{}" },
} satisfies Record<string, Record<string, string>>;
export const STATES = Object.fromEntries(Object.entries(FILES).map(([c, f]) => [c, containerState(f)])) as Record<keyof typeof FILES, Uint8Array>;

const instance = (n: number): string => new ContractKey(new Uint8Array(32).fill(n)).encode();
/** Contract ids of this fake build: `es` and `de` are published but not pinned, `fr` pinned but not published. */
export const KEYS = { assets: instance(1), filter: instance(2), litert: instance(3), "lang-it": instance(4), "lang-es": instance(5), "lang-de": instance(6) };
export const PINS: Record<string, string> = { assets: pinOf(FILES.assets), filter: pinOf(FILES.filter), litert: pinOf(FILES.litert), "lang-it": pinOf(FILES["lang-it"]), "lang-fr": "f".repeat(64) };
const g = globalThis as Record<string, unknown>;
g.__RADICA_ASSET_KEYS__ = { assets: KEYS.assets, filter: KEYS.filter, litert: KEYS.litert };
g.__RADICA_LANG_KEYS__ = { it: KEYS["lang-it"], es: KEYS["lang-es"], de: KEYS["lang-de"] };
g.__RADICA_HEAVY_PINS__ = PINS;

// ---- the fake node ----
type Key = ContractKeyT;
const toBuffer = (r: HostResponseT): ArrayBuffer => {
  const b = new flatbuffers.Builder(1024);
  HostResponse.finishHostResponseBuffer(b, r.pack(b));
  return b.asUint8Array().slice().buffer;
};
/** Another contract's key (as the node would name it in an answer). */
export const otherKey = (n: number): ContractKeyT => new ContractKeyT(new ContractInstanceIdT([...new Uint8Array(32).fill(n)]), []);
export const getResponse = (key: Key, state: Uint8Array): HostResponseT =>
  new HostResponseT(HostResponseType.ContractResponse, new ContractResponseT(ContractResponseType.GetResponse, new GetResponseT(key as never, null, [...state])));

export const node = {
  /** what the node holds, by instance id; anything else answers "missing contract" (as freenet 0.2.x) */
  states: new Map<string, Uint8Array>(),
  /** over 1: every answer is streamed in that many chunks, last first */
  chunks: 0,
  /** an instance id answered by this instead */
  custom: new Map<string, (key: Key, ws: FakeWs) => void>(),
  sockets: [] as FakeWs[],
  gets: [] as string[],
  /** most sockets open at once */
  maxOpen: 0,
  get open(): number {
    return this.sockets.filter((s) => !s.closed).length;
  },
  reset() {
    this.states.clear();
    this.custom.clear();
    this.chunks = 0;
    this.sockets = [];
    this.gets = [];
    this.maxOpen = 0;
  },
};

/** The browser WebSocket surface the stdlib uses; never touches the network. */
export class FakeWs {
  binaryType = "blob";
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  closed = false;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    node.sockets.push(this);
    node.maxOpen = Math.max(node.maxOpen, node.open);
    st(() => this.emit("open", {}), 1);
  }
  addEventListener(type: string, f: (ev: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(f);
  }
  removeEventListener(type: string, f: (ev: unknown) => void) {
    this.listeners.get(type)?.delete(f);
  }
  private emit(type: string, ev: unknown) {
    for (const f of this.listeners.get(type) ?? []) f(ev);
  }
  send(b: Uint8Array) {
    if (this.closed) throw new Error("socket closed");
    const req = ClientRequest.getRootAsClientRequest(new flatbuffers.ByteBuffer(b)).unpack();
    if (req.clientRequestType !== ClientRequestType.ContractRequest) return; // Authenticate
    const cr = req.clientRequest as unknown as { contractRequestType: number; contractRequest: { key: Key } };
    if (cr.contractRequestType !== ContractRequestType.Get) return;
    const key = cr.contractRequest.key;
    const inst = new ContractKey(Uint8Array.from(key.instance?.data ?? [])).encode();
    node.gets.push(inst);
    st(() => {
      if (this.closed) return;
      const custom = node.custom.get(inst);
      if (custom) return custom(key, this);
      const state = node.states.get(inst);
      this.deliver(state ? getResponse(key, state) : new HostResponseT(HostResponseType.Error, new ErrorT(`client error: missing contract: ${inst}`)));
    }, 2);
  }
  /** One answer, streamed in `node.chunks` chunks (last first) when over 1. */
  deliver(r: HostResponseT) {
    if (node.chunks <= 1) return this.onmessage?.({ data: toBuffer(r) });
    const all = new Uint8Array(toBuffer(r));
    const size = Math.ceil(all.length / node.chunks);
    for (let i = node.chunks - 1; i >= 0; i--) this.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(7, i, node.chunks, [...all.subarray(i * size, (i + 1) * size)])));
  }
  /** One frame as is. */
  raw(r: HostResponseT) {
    this.onmessage?.({ data: toBuffer(r) });
  }
  /** Closed by the client, or by the node going away. */
  close() {
    if (this.closed) return;
    this.closed = true;
    st(() => this.emit("close", { code: 1006, reason: "gone" }), 1);
  }
}
g.WebSocket = FakeWs;

/** Runs `fn` as if in a page at `href` (undefined: no location, as in Node). */
export async function inPage<T>(href: string | undefined, fn: () => T | Promise<T>): Promise<T> {
  const saved = g.location;
  if (href === undefined) delete g.location;
  else g.location = new URL(href);
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete g.location;
    else g.location = saved;
  }
}
export const CD = "https://radica.example.org/?__sandbox=1&authToken=tok";
