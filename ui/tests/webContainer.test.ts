// Run with: npm test
// TASK-124 test-1: a heavy web container fetched over the node's WebSocket and unpacked in the page. The trust boundary:
// nothing unpacked is used unless it hashes to the pin; the state framing, the xz stream and the tar are all refused on
// anything a node publishing with `fdev website publish` would not write (fail closed, never a partial result).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { ContractInstanceIdT } from "@freenetorg/freenet-stdlib/common";
import { ContractResponseT, ContractResponseType, ErrorT, HostResponseT, HostResponseType, NotFoundT, StreamChunkT } from "@freenetorg/freenet-stdlib/host-response";
import { CD, cat, containerState, FILES, getResponse, IDLE_MS, inPage, KEYS, node, otherKey, pinOf, st, STATES, tar, webState, xz, type Entry } from "./webContainerFixtures.ts";
import { fingerprintOf } from "../scripts/heavy.mjs";

const { fetchContainerState, unpackWebContainer, verifiedFiles } = await import("../src/webContainer.ts");

const fixture = (name: string) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const within = <T>(p: Promise<T>, ms = 5000): Promise<T> => {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, rej) => (t = st(() => rej(new Error("never settled")), ms)))]).finally(() => clearTimeout(t));
};
const refused = (state: Uint8Array, why: RegExp) => assert.rejects(within(unpackWebContainer(state)), why);

// The Mock Viso's container (main.js, index.html, style.css) as a testnet node stored it after `fdev website publish`
// (cut from the harness store): xz check CRC64, LZMA2 dictionary 8 MiB. Reference: Python's lzma + tarfile.
const VISO = fixture("web-container-viso.bin");
const VISO_SHA = {
  "index.html": "99674504ae417b7f9d096198ec7878f56763f3194dbd17c9313f96d205b22ffc",
  "main.js": "e8265036a6298205378b705378b7552aae3eb6bf83d85370aaba5cad8c71b40d",
  "style.css": "d3879ef1889311c3f323759a8232725fe64a6d76c8104568ac59afec6793492e",
};
const VISO_PIN = "c75a7a18c6ff8cabcfc78f506f114cf82a2a9cc5be26d76a8949cca01f5bf986";
const visoArchive = () => VISO.subarray(8 + 148 + 8);

test("a real web container state unpacks byte-identical to Python's lzma + tarfile", async () => {
  assert.equal(VISO.length, 34836);
  const files = await unpackWebContainer(VISO);
  assert.deepEqual([...files.keys()].sort(), ["index.html", "main.js", "style.css"]); // "." directory skipped
  for (const [rel, want] of Object.entries(VISO_SHA)) assert.equal(sha(files.get(rel)!), want, rel);
  // the same bytes at an offset inside a larger buffer (a flatbuffers view, as stateArray() gives)
  const inside = cat(new Uint8Array(3), VISO, new Uint8Array(5)).subarray(3, 3 + VISO.length);
  assert.deepEqual([...(await unpackWebContainer(inside)).keys()].sort(), ["index.html", "main.js", "style.css"]);
});

test("files, directories, nested paths and a ./ prefix unpack as written", async () => {
  const files = await unpackWebContainer(webState(xz(tar([
    { name: ".", type: "5" },
    { name: "./gifs/", type: "5" },
    { name: "./gifs/a.gif", body: "GIF89a" },
    { name: "translate/w.js", body: "x".repeat(1500) }, // over one 512-byte block
    { name: "empty.txt", body: "" },
    { name: "old.txt", body: "v7", type: "\0" }, // pre-POSIX regular file
  ]))));
  assert.deepEqual([...files.keys()], ["gifs/a.gif", "translate/w.js", "empty.txt", "old.txt"]);
  assert.equal(new TextDecoder().decode(files.get("gifs/a.gif")), "GIF89a");
  assert.equal(files.get("translate/w.js")!.length, 1500);
  assert.equal(files.get("empty.txt")!.length, 0);
});

test("the state framing is refused when truncated, padded or with lengths that do not add up", async () => {
  const good = STATES.assets;
  const n = (x: bigint) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, x);
    return b;
  };
  await refused(new Uint8Array(), /truncated state/);
  await refused(good.subarray(0, 7), /truncated state/);
  await refused(good.subarray(0, 8 + 148 + 4), /truncated state/); // no archive length
  await refused(good.subarray(0, good.length - 1), /bad length/);
  await refused(cat(good, Uint8Array.of(0)), /bad length/); // trailing bytes after the archive
  await refused(cat(n(BigInt(good.length + 1)), good.subarray(8)), /bad length/); // metadata longer than the state
  await refused(cat(n(BigInt(good.length - 8)), good.subarray(8)), /truncated state/); // metadata up to the end
  await refused(cat(n(2n ** 64n - 1n), good.subarray(8)), /bad length/);
  const archive = xz(tar([{ name: "a", body: "a" }]));
  await refused(cat(n(0n), n(BigInt(archive.length - 1)), archive), /bad length/);
  await refused(cat(n(0n), n(BigInt(archive.length + 1)), archive), /bad length/);
  await refused(cat(n(0n), n(2n ** 63n), archive), /bad length/);
  assert.equal((await unpackWebContainer(cat(n(0n), n(BigInt(archive.length)), archive))).size, 1); // empty metadata is fine
});

test("an archive that is not one intact xz stream is refused, never half-read", async () => {
  const plain = tar([{ name: "a.js", body: "alert(1)" }]);
  await assert.rejects(within(unpackWebContainer(webState(plain))));
  await assert.rejects(within(unpackWebContainer(webState(gzipSync(plain)))));
  await assert.rejects(within(unpackWebContainer(webState(new Uint8Array(64)))));
  // the real fixture: truncated halfway (lengths fixed up so only the xz decoder can tell), then one byte flipped
  const archive = visoArchive();
  await assert.rejects(within(unpackWebContainer(webState(archive.subarray(0, archive.length >> 1)))));
  await assert.rejects(within(unpackWebContainer(webState(archive.subarray(0, archive.length - 12))))); // no stream footer
  for (const at of [12, archive.length >> 1, archive.length - 40]) {
    const bad = archive.slice();
    bad[at] ^= 0x40;
    await assert.rejects(within(unpackWebContainer(webState(bad))), `byte ${at}`);
  }
  // a stored chunk whose bytes no longer match the stream's checksum
  const stored = xz(tar([{ name: "a.js", body: "alert(1)" }]));
  const at = stored.indexOf("a".charCodeAt(0), 24); // the tar's first name byte, inside the stored chunk
  stored[at] = "b".charCodeAt(0);
  await assert.rejects(within(unpackWebContainer(webState(stored))));
});

test("an xz bomb is cut at 64 MiB instead of filling the memory", async () => {
  const bomb = fixture("xz-bomb-64mib.xz"); // 9.9 KB of xz: 64 MiB + 512 zero bytes
  assert.ok(bomb.length < 16384);
  await refused(webState(bomb), /archive too large/);
});

test("tar entries that are not plain files or directories, or leave the container, are refused", async () => {
  const withEntry = (e: Entry) => webState(xz(tar([{ name: "ok.js", body: "ok" }, e])));
  for (const name of ["../evil.js", "gifs/../../evil.js", "./../evil.js", "a/..", "..", "/etc/passwd", "/abs.js", "a//b.js", "a/./b.js", "./", "dir/", ".", ""]) {
    await refused(withEntry({ name, body: "x" }), /unsafe path/);
  }
  for (const type of ["1", "2", "3", "4", "6", "7", "L", "K", "x", "g", "S", "V", "M", "N"]) {
    await refused(withEntry({ name: type === "L" ? "././@LongLink" : "link.js", body: "../../outside", type }), /unsupported entry type/);
  }
  // a symlink to a pinned-looking name is refused even with a harmless target
  await refused(withEntry({ name: "moderation/litert/litert_wasm_internal.js", body: "", type: "2" }), /unsupported entry type "2"/);
});

test("a tar that ends early or lies about a size is refused", async () => {
  await refused(webState(xz(tar([{ name: "a.js", body: "a" }], false))), /truncated archive/); // no end-of-archive blocks
  await refused(webState(xz(tar([{ name: "a.js", body: "a", size: "00000001000\0" }], false))), /truncated archive/);
  await refused(webState(xz(new Uint8Array(100))), /truncated archive/);
  await refused(webState(xz(new Uint8Array())), /truncated archive/);
  for (const size of ["zz\0", "\0", "-0000001\0", "00000000009\0", " 1e3\0"]) {
    await refused(webState(xz(tar([{ name: "a.js", body: "a", size }]))), /bad entry size/, size);
  }
});

test("verifiedFiles: only files that hash to the pin, root index.html dropped", async () => {
  const files = await verifiedFiles(VISO, VISO_PIN);
  assert.deepEqual([...files.keys()].sort(), ["main.js", "style.css"]);
  assert.equal(sha(files.get("main.js")!), VISO_SHA["main.js"]);
  for (const pin of ["", "0".repeat(64), VISO_PIN.toUpperCase(), pinOf(FILES.assets)]) {
    await assert.rejects(verifiedFiles(VISO, pin), /files do not match this Radica version/, pin);
  }
  // the pinned files plus one more, or one changed: refused
  await assert.rejects(verifiedFiles(containerState({ ...FILES.assets, "gifs/evil.js": "alert(1)" }), pinOf(FILES.assets)), /files do not match/);
  await assert.rejects(verifiedFiles(containerState({ ...FILES.assets, "gifs/shrug.gif": "GIF89a other" }), pinOf(FILES.assets)), /files do not match/);
  // the root page is not pinned (the split script adds it): any one verifies, none is handed out; a nested one is pinned
  const other = await verifiedFiles(containerState({ ...FILES.assets, "index.html": "<script>alert(1)</script>" }), pinOf(FILES.assets));
  assert.equal(other.has("index.html"), false);
  const nested = { ...FILES.assets, "translate/index.html": "<p>" };
  assert.equal((await verifiedFiles(containerState(nested), pinOf(nested))).has("translate/index.html"), true);
  await assert.rejects(verifiedFiles(containerState(nested), pinOf(FILES.assets)), /files do not match/);
});

test("fingerprintOf equals the split script's former node:crypto fingerprint", () => {
  const files: [string, Uint8Array][] = [
    ["translate/w.wasm", Uint8Array.of(0, 0x61, 0x73, 0x6d, 255, 0)],
    ["gifs/é.gif", new TextEncoder().encode("GIF89a")],
    ["Gifs/B.gif", new Uint8Array()],
    ["gifs/a.gif", new Uint8Array(70000).map((_, i) => i & 255)],
    ["a/index.html", new TextEncoder().encode("<p>")],
  ];
  // as split-freenet-dist.mjs did before TASK-124: sorted names, `rel + "\0" + bytes`, before the root index.html existed
  const reference = (rels: [string, Uint8Array][]) => {
    const hash = createHash("sha256");
    for (const [rel, b] of [...rels].sort(([a], [z]) => (a < z ? -1 : 1))) hash.update(rel + "\0").update(b);
    return hash.digest("hex");
  };
  const want = reference(files);
  assert.equal(fingerprintOf(files), want);
  assert.equal(fingerprintOf([...files].reverse()), want); // order given does not matter
  assert.equal(fingerprintOf(new Map(files)), want);
  assert.equal(fingerprintOf([...files, ["index.html", new TextEncoder().encode("<p>page")]]), want); // root page left out
  assert.notEqual(fingerprintOf([["ab", Uint8Array.of(1)]]), fingerprintOf([["a", Uint8Array.of(0x62, 0, 1)]])); // the NUL separates name and bytes
  assert.equal(fingerprintOf([]), createHash("sha256").digest("hex"));
});

test("the built LiteRT container hashes to its pin in freenet-assets.json", (t) => {
  const ui = new URL("..", import.meta.url).pathname;
  const dir = path.join(ui, "dist", "moderation", "litert");
  if (!fs.existsSync(dir)) return t.skip("ui/dist has no LiteRT files (build first)");
  const pins = JSON.parse(fs.readFileSync(path.join(ui, "freenet-assets.json"), "utf8")).fingerprints;
  const files = fs.readdirSync(dir).map((f): [string, Uint8Array] => [`moderation/litert/${f}`, fs.readFileSync(path.join(dir, f))]);
  assert.equal(fingerprintOf(files), pins.litert);
});

// ---- fetchContainerState over a fake node ----
const fetchHere = (id: string, onProgress?: (f: number) => void) => inPage(CD, () => within(fetchContainerState(id, onProgress)));
const settle = () => new Promise((r) => st(r, 10));

test("fetchContainerState: one GET on a socket of its own to this host, token passed, closed at the end", async () => {
  node.reset();
  node.states.set(KEYS.assets, STATES.assets);
  const progress: number[] = [];
  const state = await fetchHere(KEYS.assets, (f) => progress.push(f));
  assert.deepEqual(state, STATES.assets);
  assert.deepEqual(progress, []); // one frame: no chunks to count
  assert.equal(node.sockets.length, 1);
  const url = new URL(node.sockets[0].url);
  assert.equal(`${url.protocol}//${url.host}${url.pathname}`, "wss://radica.example.org/v1/contract/command");
  assert.equal(url.searchParams.get("authToken"), "tok");
  assert.deepEqual(node.gets, [KEYS.assets]);
  await settle();
  assert.equal(node.sockets[0].closed, true);
  assert.equal(node.open, 0);
});

test("fetchContainerState: a streamed answer is reassembled out of order, progress 0..1", async () => {
  node.reset();
  node.states.set(KEYS.filter, STATES.filter);
  node.chunks = 4;
  const progress: number[] = [];
  assert.deepEqual(await fetchHere(KEYS.filter, (f) => progress.push(f)), STATES.filter);
  assert.deepEqual(progress, [0.25, 0.5, 0.75, 1]);
  await settle();
  assert.equal(node.open, 0);
});

test("fetchContainerState: answers about other contracts are ignored, never taken as the state", async () => {
  node.reset();
  const other = otherKey(9);
  node.custom.set(KEYS.litert, (key, ws) => {
    ws.deliver(getResponse(other, STATES.assets)); // a GET of another tab, or a hostile answer
    ws.deliver(new HostResponseT(HostResponseType.ContractResponse, new ContractResponseT(ContractResponseType.NotFound, new NotFoundT(new ContractInstanceIdT(other.instance!.data)))));
    ws.deliver(getResponse(key, STATES.litert));
  });
  assert.deepEqual(await fetchHere(KEYS.litert), STATES.litert);
  // only someone else's answer: nothing is taken, the wait ends with the idle timeout
  node.reset();
  node.custom.set(KEYS.litert, (_key, ws) => ws.deliver(getResponse(other, STATES.litert)));
  await assert.rejects(fetchHere(KEYS.litert), /no answer from the node/);
  await settle();
  assert.equal(node.open, 0);
});

test("fetchContainerState fails closed: not found, node error, closed, silent, empty, bad chunks", async () => {
  const cases: [string, (key: Parameters<typeof getResponse>[0], ws: import("./webContainerFixtures.ts").FakeWs) => void, RegExp][] = [
    ["missing", (_k, ws) => ws.deliver(new HostResponseT(HostResponseType.Error, new ErrorT("client error: missing contract: x"))), /missing contract/],
    ["not found", (k, ws) => ws.deliver(new HostResponseT(HostResponseType.ContractResponse, new ContractResponseT(ContractResponseType.NotFound, new NotFoundT(new ContractInstanceIdT(k.instance!.data))))), /not found on the node/],
    ["closed", (_k, ws) => ws.close(), /connection closed/],
    ["silent", () => {}, /no answer from the node/],
    ["empty", (k, ws) => ws.deliver(getResponse(k, new Uint8Array())), /empty state/],
    ["too many chunks", (_k, ws) => ws.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(1, 0, 257, [1]))), /bad stream chunk/],
    ["no chunks", (_k, ws) => ws.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(1, 0, 0, [1]))), /bad stream chunk/],
    ["index past total", (_k, ws) => ws.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(1, 2, 2, [1]))), /bad stream chunk/],
    ["chunk twice", (_k, ws) => [0, 0].forEach((i) => ws.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(1, i, 2, [1])))), /bad stream chunk/],
    ["total changes", (_k, ws) => [2, 3].forEach((n, i) => ws.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(1, i, n, [1])))), /bad stream chunk/],
    ["garbage stream", (_k, ws) => [0, 1].forEach((i) => ws.raw(new HostResponseT(HostResponseType.StreamChunk, new StreamChunkT(1, i, 2, [0xff, 0xff, 0xff, 0x7f])))), /./],
  ];
  for (const [what, answer, why] of cases) {
    node.reset();
    node.custom.set(KEYS.assets, answer);
    const started = Date.now();
    await assert.rejects(fetchHere(KEYS.assets), why, what);
    if (what === "silent") assert.ok(Date.now() - started >= IDLE_MS - 20, "waited for the idle timeout");
    await settle();
    assert.equal(node.open, 0, `${what}: socket left open`);
  }
});
