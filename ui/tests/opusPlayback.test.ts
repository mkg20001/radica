import test from "node:test";
import assert from "node:assert/strict";
import { opusSupported, schedule } from "../src/opusPlayback.ts";

const g = globalThis as any;

test("schedule: chains buffers back to back while within the window", () => {
  assert.deepEqual(schedule(10.1, 10, 0.02, 0.25, 1), { at: 10.1, next: 10.12 });
  assert.deepEqual(schedule(10, 10, 0.02, 0.25, 1), { at: 10, next: 10.02 }, "exactly now is not behind");
  assert.deepEqual(schedule(11, 10, 0.02, 0.25, 1), { at: 11, next: 11.02 }, "exactly maxAheadS ahead still plays");
});

test("schedule: behind (a gap) restarts leadS ahead of now", () => {
  const s = schedule(9, 10, 0.02, 0.25, 1);
  assert.equal(s.at, 10.25);
  assert.ok(Math.abs(s.next - 10.27) < 1e-9);
  assert.deepEqual(schedule(0, 3, 0.02, 0.06, 0.3).at, 3.06, "the first buffer of a call");
});

test("schedule: over maxAheadS ahead (a burst) drops the buffer and keeps the cursor", () => {
  assert.deepEqual(schedule(11.01, 10, 0.02, 0.25, 1), { at: null, next: 11.01 });
  // a lead beyond the window drops even after a gap
  assert.deepEqual(schedule(0, 10, 0.02, 2, 1), { at: null, next: 12 });
});

test("opusSupported: false without WebCodecs or when the check throws, else what the decoder says", async (t) => {
  const old = g.AudioDecoder;
  t.after(() => (g.AudioDecoder = old));
  delete g.AudioDecoder;
  assert.equal(await opusSupported(2), false);
  const asked: unknown[] = [];
  g.AudioDecoder = { isConfigSupported: async (c: { numberOfChannels: number }) => (asked.push(c), { supported: c.numberOfChannels === 1 }) };
  assert.equal(await opusSupported(1), true);
  assert.equal(await opusSupported(2), false);
  assert.deepEqual(asked[0], { codec: "opus", sampleRate: 48_000, numberOfChannels: 1 });
  g.AudioDecoder = { isConfigSupported: async () => { throw new Error("NotSupported"); } };
  assert.equal(await opusSupported(2), false);
});
