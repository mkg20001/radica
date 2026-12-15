import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readRtcEvent, requestRadio } from "../src/rtcHost.ts";
import { listenInApp } from "../src/sporeRadio.ts";

const g = globalThis as any;
const win = { parent: {} };
const read = (msg: unknown, source: unknown = win.parent) => readRtcEvent({ data: { type: "radica_rtc", msg }, source }, win);
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

test("readRtcEvent: radio states and routes", () => {
  assert.deepEqual(read({ v: 1, ev: "radio", state: "playing", route: "relay", error: null }), { v: 1, ev: "radio", state: "playing", route: "relay", error: null });
  assert.equal(read({ v: 1, ev: "radio", state: "playing", route: "direct" })!.ev, "radio");
  assert.deepEqual(read({ v: 1, ev: "radio", state: "ended", route: "tor", error: "idle" }), { v: 1, ev: "radio", state: "ended", route: null, error: "idle" });
  assert.deepEqual((read({ v: 1, ev: "radio", state: "error", error: "x".repeat(257) }) as any).error, null, "an oversized error is dropped");
  for (const state of ["paused", "", undefined, 1]) assert.equal(read({ v: 1, ev: "radio", state }), null, String(state));
  assert.equal(read({ v: 2, ev: "radio", state: "playing" }), null);
  assert.equal(read({ v: 1, ev: "radio", state: "playing" }, {}), null, "another frame");
});

test("readRtcEvent: radio_audio takes 1 to 10 base64 packets and decodes them", () => {
  assert.deepEqual(read({ v: 1, ev: "radio_audio", p: [b64([1, 2, 3]), b64([255])] }), { v: 1, ev: "radio_audio", packets: [new Uint8Array([1, 2, 3]), new Uint8Array([255])] });
  assert.equal((read({ v: 1, ev: "radio_audio", p: Array(10).fill("YQ==") }) as any).packets.length, 10);
  assert.ok(read({ v: 1, ev: "radio_audio", p: ["A".repeat(2000)] }), "the largest packet");
  for (const p of [
    [],
    Array(11).fill("YQ=="),
    [5],
    ["YQ==", null],
    ["not base64!"],
    ["YQ==\n"],
    ["A".repeat(2004)],
    ["abcde"], // not a multiple of 4
    "YQ==",
    undefined,
  ])
    assert.equal(read({ v: 1, ev: "radio_audio", p }), null, JSON.stringify(p));
});

/** A window that delivers `message` events, and a bridge whose `rtc` answers through it. */
function host(answer?: (m: any, post: (msg: unknown) => void) => void) {
  const listeners = new Set<(e: any) => void>();
  const w: any = {
    parent: {},
    addEventListener: (_: string, f: (e: any) => void) => listeners.add(f),
    removeEventListener: (_: string, f: (e: any) => void) => listeners.delete(f),
  };
  const post = (msg: unknown) => [...listeners].forEach((f) => f({ data: { type: "radica_rtc", msg }, source: w.parent }));
  const sent: any[] = [];
  g.window = w;
  g.__radicaNative = {
    rtc: (json: string) => {
      const m = JSON.parse(json);
      sent.push(m);
      answer?.(m, post);
    },
  };
  return { sent, listeners, post };
}

const invite = { peer: "12D3KooWAbcdefghijkmnopqrstuvwxyzABCDEFGHJKLMN", hint: "", stream: "rts1.a" };
const radio = (state: string, route: string | null = null, error: string | null = null) => ({ v: 1, ev: "radio", state, route, error });

test("requestRadio: the first playing or error answer, ended and audio ignored", async (t) => {
  t.after(() => (delete g.window, (g.__radicaNative = undefined)));
  let h = host((_, post) =>
    queueMicrotask(() => {
      post(radio("ended", null, "old station"));
      post({ v: 1, ev: "radio_audio", p: ["YQ=="] });
      post(radio("playing", "relay"));
    }),
  );
  assert.deepEqual(await requestRadio(invite), radio("playing", "relay"));
  assert.deepEqual(h.sent, [{ v: 1, op: "radio", ...invite }]);
  assert.equal(h.listeners.size, 0);
  h = host((_, post) => queueMicrotask(() => post(radio("error", null, "not_found"))));
  assert.deepEqual(await requestRadio(invite), radio("error", null, "not_found"));
});

test("requestRadio: null on timeout and without a bridge", async (t: TestContext) => {
  t.after(() => (delete g.window, (g.__radicaNative = undefined)));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host();
  const waiting = requestRadio(invite);
  t.mock.timers.tick(30_000);
  assert.equal(await waiting, null);
  assert.equal(h.listeners.size, 0);
  g.__radicaNative = {};
  assert.equal(await requestRadio(invite), null);
  g.__radicaNative = undefined;
  assert.equal(await requestRadio(invite), null);
});

// ---- listenInApp (sporeRadio.ts) over the same bridge, with fake Web Audio and WebCodecs ----

function fakeAudio(t: TestContext) {
  const saved = ["AudioContext", "AudioDecoder", "EncodedAudioChunk"].map((k) => [k, g[k]] as const);
  t.after(() => saved.forEach(([k, v]) => (g[k] = v)));
  const log = { decoded: 0, decoderClosed: false, ctxClosed: false };
  g.AudioContext = class {
    currentTime = 0;
    resume = async () => {};
    close = async () => void (log.ctxClosed = true);
    createMediaStreamDestination = () => ({ stream: { id: "live" } });
  };
  g.AudioDecoder = class {
    state = "unconfigured";
    configure() { this.state = "configured"; }
    decode() { log.decoded++; }
    close() { this.state = "closed"; log.decoderClosed = true; }
  };
  g.EncodedAudioChunk = class {};
  return log;
}

const lp2p = (o: object) => "lp2p:" + Buffer.from(JSON.stringify(o)).toString("base64");

test("listenInApp: plays through relay, keeps playing when the host falls back to direct, stop is idempotent", async (t) => {
  t.after(() => (delete g.window, (g.__radicaNative = undefined)));
  const log = fakeAudio(t);
  const h = host((m, post) => m.op === "radio" && queueMicrotask(() => post(radio("playing", "relay"))));
  const r = await listenInApp(lp2p(invite));
  assert.ok("stream" in r, JSON.stringify(r));
  assert.equal(r.route, "relay");
  assert.deepEqual(r.stream, { id: "live" });
  h.post({ v: 1, ev: "radio_audio", p: ["YQ==", "Yg=="] });
  // relay -> direct: a second `playing`, the same station; audio keeps flowing into the same stream
  h.post(radio("playing", "direct"));
  h.post({ v: 1, ev: "radio_audio", p: ["Yw=="] });
  assert.equal(log.decoded, 3);
  assert.equal(log.decoderClosed, false, "the route change does not end it");
  assert.ok(!h.sent.some((m) => m.op === "radio_stop"));
  r.stop();
  r.stop();
  assert.deepEqual(h.sent.filter((m) => m.op === "radio_stop"), [{ v: 1, op: "radio_stop" }]);
  assert.ok(log.decoderClosed && log.ctxClosed);
  h.post({ v: 1, ev: "radio_audio", p: ["ZA=="] });
  assert.equal(log.decoded, 3, "nothing after stop");
});

test("listenInApp: a bad invite never reaches the host; an error answer stops and frees the audio", async (t) => {
  t.after(() => (delete g.window, (g.__radicaNative = undefined)));
  const log = fakeAudio(t);
  let h = host();
  assert.ok("error" in (await listenInApp(lp2p({ ...invite, ticket: "secret" }))));
  assert.ok("error" in (await listenInApp("lp2p:@@")));
  assert.deepEqual(h.sent, []);
  h = host((m, post) => m.op === "radio" && queueMicrotask(() => post(radio("error", null, "not_found"))));
  assert.deepEqual(await listenInApp(lp2p(invite)), { error: "not_found" });
  assert.deepEqual(h.sent.map((m) => m.op), ["radio", "radio_stop"]);
  assert.ok(log.decoderClosed && log.ctxClosed);
});
