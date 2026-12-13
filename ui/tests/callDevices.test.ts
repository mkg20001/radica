// Run with: npm test
// TASK-099 test-1: the call device choice (callDevices.ts). Parsing and its limits (the host's `devices_of` applies the
// same), resolving a stored choice in a device space, merging the webview and native lists by label, the Settings
// summary, `openCapture`'s exact ids with the fallback to the default, and `listWebDevices`' one permission prompt. A fake
// `mediaDevices` stands in for WebKit's mock capture devices: no camera, microphone or window.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEVICE_KINDS,
  DEVICE_KIND_NAMES,
  changedInputs,
  chooseDevice,
  deviceSummary,
  isDefaultDevices,
  listWebDevices,
  mergeDeviceLists,
  openCapture,
  parseCallDevices,
  resolveDevice,
  sameDevice,
  type CallDevices,
  type DeviceRef,
  type MediaDevicesLike,
} from "../src/callDevices.ts";

const HEX = "0123456789abcdef";
const HEX2 = "fedcba9876543210";

// ---- parseCallDevices ----

test("callDevices: parse keeps the three kinds with their label and valid ids", () => {
  const d = { videoIn: { label: "Mock video device 2", web: "cam2" }, audioIn: { label: "Fake microphone 2", native: HEX, web: "mic2" }, audioOut: { label: "Fake speaker 1", native: HEX2 } };
  assert.deepEqual(parseCallDevices(d), d);
  assert.deepEqual(parseCallDevices({ audioIn: { label: "  Mic  " } }), { audioIn: { label: "Mic" } }, "label stored trimmed");
  assert.deepEqual(DEVICE_KINDS, ["videoIn", "audioIn", "audioOut"]);
});

test("callDevices: parse never throws and reads junk as the defaults", () => {
  for (const x of [null, undefined, 5, "videoIn", true, [], [{ label: "x" }], {}, () => {}]) assert.deepEqual(parseCallDevices(x), {}, String(x));
  // a kind that is not an object, or has no usable label, is dropped
  for (const ref of [null, 5, "Mic", [], ["Mic"], {}, { label: "" }, { label: "   " }, { label: 7 }, { web: "id" }, { label: "x".repeat(129) }])
    assert.deepEqual(parseCallDevices({ audioIn: ref }), {}, JSON.stringify(ref)?.slice(0, 40));
  assert.deepEqual(parseCallDevices({ audioIn: { label: ` ${"x".repeat(128)} ` } }), { audioIn: { label: "x".repeat(128) } }, "128 after trim is the limit");
  // unknown kinds and fields, inherited kinds
  assert.deepEqual(parseCallDevices({ screen: { label: "s" }, audioIn: { label: "m", node: "ws://evil", extra: 1 } }), { audioIn: { label: "m" } });
  assert.deepEqual(parseCallDevices(Object.create({ audioIn: { label: "inherited" } })), {});
});

test("callDevices: parse drops a bad id field alone and keeps the label", () => {
  const bad = (field: "web" | "native", v: unknown) => parseCallDevices({ videoIn: { label: "Cam", [field]: v } });
  for (const v of ["", "x".repeat(257), "café", "a\nb", "tab\there", 5, null, {}]) assert.deepEqual(bad("web", v), { videoIn: { label: "Cam" } }, `web ${JSON.stringify(v)}`);
  assert.deepEqual(bad("web", "x".repeat(256)), { videoIn: { label: "Cam", web: "x".repeat(256) } }, "256 printable ASCII");
  assert.deepEqual(bad("web", " ~ "), { videoIn: { label: "Cam", web: " ~ " } }, "printable ASCII includes space and tilde");
  for (const v of [HEX.toUpperCase(), HEX.slice(1), `${HEX}0`, "g".repeat(16), ` ${HEX.slice(1)}`, 1234567890123456, ""])
    assert.deepEqual(bad("native", v), { videoIn: { label: "Cam" } }, `native ${JSON.stringify(v)}`);
  assert.deepEqual(bad("native", HEX), { videoIn: { label: "Cam", native: HEX } });
});

test("callDevices: isDefaultDevices and sameDevice", () => {
  assert.equal(isDefaultDevices({}), true);
  assert.equal(isDefaultDevices({ audioOut: { label: "s" } }), false);
  assert.equal(sameDevice(undefined, undefined), true);
  assert.equal(sameDevice({ label: "a" }, undefined), false);
  assert.equal(sameDevice({ label: "a", web: "1" }, { label: "a", web: "1" }), true);
  assert.equal(sameDevice({ label: "a", web: "1" }, { label: "a", web: "2" }), false);
  assert.equal(sameDevice({ label: "a", native: HEX }, { label: "a" }), false);
  assert.equal(sameDevice({ label: "a" }, { label: "A" }), false, "exact, not the lenient label match");
});

// ---- resolveDevice ----

test("callDevices: resolveDevice takes the id in that space, else the same label under a new id, else null", () => {
  const list: DeviceRef[] = [
    { label: "Mock video device 1", web: "cam1" },
    { label: "Mock video device 2", web: "cam2-new" },
    { label: "Fake microphone 1", native: HEX },
  ];
  assert.equal(resolveDevice({ label: "Mock video device 1", web: "cam1" }, list, "web"), "cam1", "id match");
  assert.equal(resolveDevice({ label: "renamed", web: "cam1" }, list, "web"), "cam1", "the id wins over the label");
  assert.equal(resolveDevice({ label: "Mock video device 2", web: "cam2-old" }, list, "web"), "cam2-new", "the label under a new id");
  assert.equal(resolveDevice({ label: "  mock VIDEO device 2 " }, list, "web"), "cam2-new", "trimmed, case-insensitive, no id needed");
  assert.equal(resolveDevice({ label: "Mock video device 3", web: "cam3" }, list, "web"), null, "missing: the default");
  assert.equal(resolveDevice({ label: "Fake microphone 1" }, list, "web"), null, "listed, but without an id in this space");
  assert.equal(resolveDevice({ label: "fake microphone 1", native: HEX2 }, list, "native"), HEX);
  assert.equal(resolveDevice({ label: "x", native: HEX }, list, "native"), HEX);
  assert.equal(resolveDevice(null, list, "web"), null);
  assert.equal(resolveDevice(undefined, list, "web"), null);
  assert.equal(resolveDevice({ label: "Mock video device 1", web: "cam1" }, [], "web"), null, "an empty list");
});

// ---- mergeDeviceLists ----

test("callDevices: mergeDeviceLists joins by label, webview order first, native-only appended, cameras webview only", () => {
  const web = {
    videoIn: [{ label: "Mock video device 1", web: "cam1" }, { label: "Mock video device 2", web: "cam2" }],
    audioIn: [{ label: "Built-in Microphone", web: "mic1" }, { label: "USB Headset", web: "mic2" }],
    audioOut: [{ label: "Speakers", web: "out1" }],
  };
  const native = {
    inputs: [{ id: HEX, label: "usb headset" }, { id: HEX2, label: "pipewire" }],
    outputs: [{ id: "1111111111111111", label: "Speakers " }],
  };
  assert.deepEqual(mergeDeviceLists(web, native), {
    videoIn: web.videoIn,
    audioIn: [{ label: "Built-in Microphone", web: "mic1" }, { label: "USB Headset", web: "mic2", native: HEX }, { label: "pipewire", native: HEX2 }],
    audioOut: [{ label: "Speakers", web: "out1", native: "1111111111111111" }],
  });
  assert.deepEqual(mergeDeviceLists(null, null), { videoIn: [], audioIn: [], audioOut: [] });
  assert.deepEqual(mergeDeviceLists(null, native).audioIn, [{ label: "usb headset", native: HEX }, { label: "pipewire", native: HEX2 }], "Linux: native microphones only");
  assert.deepEqual(mergeDeviceLists({ videoIn: web.videoIn }, null).audioIn, []);
});

test("callDevices: mergeDeviceLists skips bad and repeated entries and joins one native device per option", () => {
  const merged = mergeDeviceLists(
    {
      audioIn: [
        { label: "  Mic  ", web: "m1" },
        { label: "", web: "m2" }, // no label
        { label: "Mic copy", web: "m1" }, // repeated id
        { label: "Mic", web: "m3" }, // same label as the first, another id
        { label: "bad id", web: "café" },
      ],
    },
    {
      inputs: [
        { id: HEX, label: "mic" },
        { id: HEX2, label: "MIC" }, // a second native "Mic": the next option without one
        { id: HEX, label: "again" }, // repeated id
        { id: "not-hex", label: "x" },
        { id: "2222222222222222", label: " " },
      ],
      outputs: [],
    },
  );
  assert.deepEqual(merged.audioIn, [{ label: "Mic", web: "m1", native: HEX }, { label: "Mic", web: "m3", native: HEX2 }]);
});

// ---- chooseDevice, changedInputs, deviceSummary ----

test("callDevices: chooseDevice sets or clears one kind in a new object, sanitized", () => {
  const before: CallDevices = { audioIn: { label: "Mic", web: "m1" } };
  const frozen = JSON.stringify(before);
  const cam = { label: " Cam 2 ", web: "cam2", native: "nope", extra: true } as DeviceRef;
  const after = chooseDevice(before, "videoIn", cam);
  assert.deepEqual(after, { audioIn: { label: "Mic", web: "m1" }, videoIn: { label: "Cam 2", web: "cam2" } });
  assert.notEqual(after, before);
  assert.notEqual(after.audioIn, before.audioIn, "a copy, not the caller's ref");
  assert.equal(JSON.stringify(before), frozen, "the input is not changed");
  assert.deepEqual(chooseDevice(after, "audioIn", null), { videoIn: { label: "Cam 2", web: "cam2" } }, "null: back to the default");
  assert.deepEqual(chooseDevice(after, "audioIn", { label: "  " }), { videoIn: { label: "Cam 2", web: "cam2" } }, "an unusable option is the default");
  assert.deepEqual(chooseDevice({ junk: 1, audioOut: { label: "" } } as never, "audioOut", { label: "Spk", native: HEX }), { audioOut: { label: "Spk", native: HEX } }, "junk already there is dropped");
});

test("callDevices: changedInputs names the input kinds that differ, never the speaker", () => {
  const a: CallDevices = { videoIn: { label: "Cam", web: "c1" }, audioIn: { label: "Mic", web: "m1" }, audioOut: { label: "S" } };
  assert.deepEqual(changedInputs(a, structuredClone(a)), []);
  assert.deepEqual(changedInputs({}, {}), []);
  assert.deepEqual(changedInputs(a, { ...a, audioOut: { label: "Other" } }), [], "the speaker is not an input");
  assert.deepEqual(changedInputs(a, { ...a, videoIn: { label: "Cam", web: "c2" } }), ["videoIn"]);
  assert.deepEqual(changedInputs(a, { ...a, audioIn: { label: "Mic 2", web: "m1" } }), ["audioIn"]);
  assert.deepEqual(changedInputs(a, {}), ["audioIn", "videoIn"], "both back to the default");
  assert.deepEqual(changedInputs({}, { videoIn: { label: "Cam" } }), ["videoIn"]);
});

test("callDevices: deviceSummary for Settings, Default for a kind not chosen", () => {
  assert.deepEqual(DEVICE_KIND_NAMES, { videoIn: "Camera", audioIn: "Microphone", audioOut: "Speaker" });
  assert.equal(deviceSummary({}), "Camera: Default · Microphone: Default · Speaker: Default");
  assert.equal(deviceSummary({ audioIn: { label: "Mock audio device 2", web: "m2" } }), "Camera: Default · Microphone: Mock audio device 2 · Speaker: Default");
  assert.equal(deviceSummary({ videoIn: { label: "Cam" }, audioOut: { label: "Spk" } }, ["audioOut", "videoIn"]), "Speaker: Spk · Camera: Cam", "the kinds asked, in that order");
  assert.equal(deviceSummary({ videoIn: { label: "Cam" } }, []), "");
});

// ---- openCapture ----

type Info = { kind: string; deviceId: string; label: string };
type FakeTrack = { kind: string; deviceId: string; label: string; stopped: boolean; stop(): void };
const gone = (name: string) => Object.assign(new Error(`${name}!`), { name });

/** WebKit's capture as probed (TASK-099 reality check): an exact unknown id rejects (`OverconstrainedError` by default),
 *  no id opens the first device of the kind. `fail` overrides the next answers. */
function fakeDevices(list: Info[], o: { error?: string; enumerate?: false | "throw" } = {}) {
  const asked: MediaStreamConstraints[] = [];
  const tracks: FakeTrack[] = [];
  let enumerations = 0;
  const fail: unknown[] = [];
  const md: MediaDevicesLike = {
    async getUserMedia(c) {
      asked.push(structuredClone(c));
      if (fail.length) throw fail.shift();
      const out: FakeTrack[] = [];
      for (const kind of ["audio", "video"] as const) {
        const want = c[kind];
        if (!want) continue;
        const exact = typeof want === "object" ? (want.deviceId as { exact?: string } | undefined)?.exact : undefined;
        const of = list.filter((d) => d.kind === `${kind}input`);
        const dev = exact ? of.find((d) => d.deviceId === exact) : of[0];
        if (!dev) throw gone(o.error ?? "OverconstrainedError");
        out.push({ kind, deviceId: dev.deviceId, label: dev.label, stopped: false, stop() { this.stopped = true; } });
      }
      tracks.push(...out);
      return { getTracks: () => out } as unknown as MediaStream;
    },
  };
  if (o.enumerate !== false)
    md.enumerateDevices = async () => {
      enumerations++;
      if (o.enumerate === "throw") throw new Error("no");
      return list.map((d) => ({ ...d }));
    };
  const opened = (r: { stream: MediaStream }) => (r.stream.getTracks() as unknown as FakeTrack[]).map((t) => `${t.kind}:${t.label}`);
  return { md, asked, tracks, fail, list, opened, enumerations: () => enumerations };
}

const MOCK: Info[] = [
  { kind: "audioinput", deviceId: "default", label: "Default" },
  { kind: "audioinput", deviceId: "mic1", label: "Mock audio device 1" },
  { kind: "audioinput", deviceId: "mic2", label: "Mock audio device 2" },
  { kind: "videoinput", deviceId: "cam1", label: "Mock video device 1" },
  { kind: "videoinput", deviceId: "cam2", label: "Mock video device 2" },
  { kind: "audiooutput", deviceId: "out1", label: "Speakers" },
];
const CAMERA = { width: 640, height: 360, frameRate: 20 };

test("openCapture: without a choice the constraints go out unchanged and nothing is listed", async () => {
  for (const devices of [undefined, null, {}]) {
    const f = fakeDevices(MOCK);
    const r = await openCapture(f.md, { audio: { channelCount: 1 }, video: CAMERA, devices });
    assert.deepEqual(f.asked, [{ audio: { channelCount: 1 }, video: CAMERA }], String(devices));
    assert.deepEqual([r.fallback, f.enumerations()], [[], 0]);
    assert.deepEqual(f.opened(r), ["audio:Default", "video:Mock video device 1"]);
  }
  const f = fakeDevices(MOCK);
  await openCapture(f.md, { audio: true, video: false });
  assert.deepEqual(f.asked, [{ audio: true, video: false }], "false is kept as given");
  // a choice for a kind not captured changes nothing either
  const v = fakeDevices(MOCK);
  const r = await openCapture(v.md, { video: CAMERA, devices: { audioIn: { label: "Mock audio device 2", web: "mic2" }, audioOut: { label: "Speakers" } } });
  assert.deepEqual([v.asked, r.fallback, v.enumerations()], [[{ video: CAMERA }], [], 0]);
});

test("openCapture: a chosen web id goes out exact, on top of the caller's constraints", async () => {
  const f = fakeDevices(MOCK);
  const r = await openCapture(f.md, { audio: { channelCount: 1 }, video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" }, audioIn: { label: "Mock audio device 2", web: "mic2" } } });
  assert.deepEqual(f.asked, [{ audio: { channelCount: 1, deviceId: { exact: "mic2" } }, video: { ...CAMERA, deviceId: { exact: "cam2" } } }]);
  assert.deepEqual([f.opened(r), r.fallback, f.enumerations()], [["audio:Mock audio device 2", "video:Mock video device 2"], [], 0], "the id is trusted: no listing");
  const t = fakeDevices(MOCK);
  await openCapture(t.md, { audio: true, devices: { audioIn: { label: "x", web: "mic1" } } });
  assert.deepEqual(t.asked, [{ audio: { deviceId: { exact: "mic1" } } }], "true becomes an object with only the id");
});

test("openCapture: a choice without a web id is found by label (never a pseudo device), else the default with fallback", async () => {
  const f = fakeDevices(MOCK);
  const r = await openCapture(f.md, { audio: true, devices: { audioIn: { label: "mock AUDIO device 2 ", native: HEX } } });
  assert.deepEqual([f.asked, r.fallback, f.opened(r)], [[{ audio: { deviceId: { exact: "mic2" } } }], [], ["audio:Mock audio device 2"]]);

  const d = fakeDevices(MOCK);
  const rd = await openCapture(d.md, { audio: true, devices: { audioIn: { label: "Default", native: HEX } } });
  assert.deepEqual([d.asked, rd.fallback], [[{ audio: true }], ["audioIn"]], "Chromium's \"default\" is no chosen device");

  const m = fakeDevices(MOCK);
  const rm = await openCapture(m.md, { audio: true, video: CAMERA, devices: { audioIn: { label: "Fake microphone 2", native: HEX }, videoIn: { label: "Mock video device 2" } } });
  assert.deepEqual(m.asked, [{ audio: true, video: { ...CAMERA, deviceId: { exact: "cam2" } } }], "a native-only microphone: the webview default");
  assert.deepEqual([rm.fallback, m.enumerations()], [["audioIn"], 1], "listed once for both kinds");

  for (const enumerate of [false, "throw"] as const) {
    const n = fakeDevices(MOCK, { enumerate });
    const rn = await openCapture(n.md, { video: CAMERA, devices: { videoIn: { label: "Mock video device 2" } } });
    assert.deepEqual([n.asked, rn.fallback], [[{ video: CAMERA }], ["videoIn"]], `enumerateDevices ${enumerate}`);
  }
});

test("openCapture: a gone id (Overconstrained or NotFound) re-lists and takes the same label under a new id", async () => {
  for (const error of ["OverconstrainedError", "NotFoundError"]) {
    // the profile salt changed: every id is new, the labels are the same
    const f = fakeDevices(MOCK.map((d) => ({ ...d, deviceId: d.deviceId === "default" ? "default" : `${d.deviceId}-new` })), { error });
    const r = await openCapture(f.md, { video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" } } });
    assert.deepEqual(f.asked, [{ video: { ...CAMERA, deviceId: { exact: "cam2" } } }, { video: { ...CAMERA, deviceId: { exact: "cam2-new" } } }], error);
    assert.deepEqual([r.fallback, f.opened(r)], [[], ["video:Mock video device 2"]], `${error}: no notice, it is the same device`);
  }
});

test("openCapture: a gone device opens that kind's default and names it in fallback; the other kind keeps its choice", async () => {
  for (const error of ["OverconstrainedError", "NotFoundError"]) {
    const f = fakeDevices(MOCK.filter((d) => d.deviceId !== "cam2"), { error });
    const r = await openCapture(f.md, { audio: { channelCount: 1 }, video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" }, audioIn: { label: "Mock audio device 2", web: "mic2" } } });
    assert.deepEqual(f.asked.at(-1), { audio: { channelCount: 1, deviceId: { exact: "mic2" } }, video: CAMERA }, error);
    assert.equal(f.asked.length, 2);
    assert.deepEqual([r.fallback, f.opened(r)], [["videoIn"], ["audio:Mock audio device 2", "video:Mock video device 1"]], error);
  }
  // both gone: both defaults, in DEVICE_KINDS order
  const both = fakeDevices(MOCK.filter((d) => d.deviceId !== "cam2" && d.deviceId !== "mic2"));
  const r = await openCapture(both.md, { audio: true, video: true, devices: { audioIn: { label: "Mock audio device 2", web: "mic2" }, videoIn: { label: "Mock video device 2", web: "cam2" } } });
  assert.deepEqual([both.asked.at(-1), r.fallback], [{ audio: true, video: true }, ["videoIn", "audioIn"]]);
});

test("openCapture: refused or busy rejects as before, without a retry; a gone error with nothing chosen rejects too", async () => {
  const f = fakeDevices(MOCK);
  f.fail.push(gone("NotAllowedError"));
  await assert.rejects(openCapture(f.md, { video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" } } }), { name: "NotAllowedError" });
  assert.equal(f.asked.length, 1);
  const n = fakeDevices([]);
  await assert.rejects(openCapture(n.md, { video: CAMERA }), { name: "OverconstrainedError" }, "no camera at all, no choice");
  assert.deepEqual([n.asked.length, n.enumerations()], [1, 0]);
  // a choice that fell back before the first try is a plain default open: its failure is the default's, as before
  const fb = fakeDevices([]);
  await assert.rejects(openCapture(fb.md, { video: CAMERA, devices: { videoIn: { label: "not listed" } } }), { name: "OverconstrainedError" });
  assert.deepEqual(fb.asked, [{ video: CAMERA }]);
});

test("openCapture: still listed but failing (busy as Overconstrained) or failing again: the defaults, with fallback", async () => {
  const f = fakeDevices(MOCK);
  f.fail.push(gone("OverconstrainedError"));
  const r = await openCapture(f.md, { audio: true, video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" }, audioIn: { label: "Mock audio device 2", web: "mic2" } } });
  assert.deepEqual(f.asked.map((c) => [!!(c.audio as any)?.deviceId, !!(c.video as any)?.deviceId]), [[true, true], [false, false]]);
  assert.deepEqual(r.fallback, ["videoIn", "audioIn"]);

  // the id changed, the new one fails too: third try with the defaults
  const g = fakeDevices(MOCK.map((d) => (d.deviceId === "cam2" ? { ...d, deviceId: "cam2-new" } : d)));
  g.fail.push(gone("NotFoundError"), gone("OverconstrainedError"));
  const rg = await openCapture(g.md, { video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" } } });
  assert.deepEqual(g.asked.map((c) => (c.video as any).deviceId?.exact ?? null), ["cam2", "cam2-new", null]);
  assert.deepEqual([rg.fallback, g.opened(rg)], [["videoIn"], ["video:Mock video device 1"]]);

  // and a refusal on the retry still rejects
  const h = fakeDevices(MOCK.filter((d) => d.deviceId !== "cam2"));
  h.fail.push(gone("NotFoundError"), gone("NotAllowedError"));
  await assert.rejects(openCapture(h.md, { video: CAMERA, devices: { videoIn: { label: "Mock video device 2", web: "cam2" } } }), { name: "NotAllowedError" });
});

// ---- listWebDevices ----

/** WebKit before and after a grant: one masked entry per input kind until that kind is granted (no id, no label). */
function webkit(o: { refuse?: boolean; outputs?: Info[] } = {}) {
  const granted = new Set<string>();
  const asked: MediaStreamConstraints[] = [];
  const stopped: string[] = [];
  const all: Info[] = [...MOCK.filter((d) => d.kind !== "audiooutput"), ...(o.outputs ?? [])];
  const md: MediaDevicesLike = {
    async enumerateDevices() {
      const out: Info[] = [];
      for (const kind of ["audioinput", "videoinput"]) {
        if (granted.has(kind)) out.push(...all.filter((d) => d.kind === kind));
        else out.push({ kind, deviceId: "", label: "" });
      }
      return [...out, ...all.filter((d) => d.kind === "audiooutput")];
    },
    async getUserMedia(c) {
      asked.push(structuredClone(c));
      if (o.refuse) throw gone("NotAllowedError");
      const tracks = (["audio", "video"] as const).filter((k) => c[k]).map((k) => {
        granted.add(`${k}input`);
        return { kind: k, stop: () => stopped.push(k) };
      });
      return { getTracks: () => tracks } as unknown as MediaStream;
    },
  };
  return { md, asked, stopped, granted };
}

const CAMS = [{ label: "Mock video device 1", web: "cam1" }, { label: "Mock video device 2", web: "cam2" }];
const MICS = [{ label: "Mock audio device 1", web: "mic1" }, { label: "Mock audio device 2", web: "mic2" }];

test("listWebDevices: one prompt for exactly the masked kinds wanted, tracks stopped, pseudo devices left out", async () => {
  const w = webkit();
  assert.deepEqual(await listWebDevices(w.md, ["videoIn", "audioIn"]), { videoIn: CAMS, audioIn: MICS });
  assert.deepEqual([w.asked, w.stopped.sort()], [[{ audio: true, video: true }], ["audio", "video"]]);

  const cam = webkit();
  assert.deepEqual(await listWebDevices(cam.md, ["videoIn"]), { videoIn: CAMS }, "Linux: cameras only");
  assert.deepEqual([cam.asked, cam.stopped], [[{ video: true }], ["video"]], "never the microphone");

  // already granted: no prompt at all; a granted kind is not asked again
  assert.deepEqual(await listWebDevices(w.md, ["videoIn", "audioIn"]), { videoIn: CAMS, audioIn: MICS });
  assert.equal(w.asked.length, 1);
  await listWebDevices(cam.md, ["videoIn", "audioIn"]);
  assert.deepEqual(cam.asked.at(-1), { audio: true }, "only the kind still masked");
});

test("listWebDevices: a refusal leaves those kinds empty and never rejects", async () => {
  const w = webkit({ refuse: true });
  assert.deepEqual(await listWebDevices(w.md, ["videoIn", "audioIn"]), { videoIn: [], audioIn: [] });
  assert.equal(w.asked.length, 1);
  assert.deepEqual(await listWebDevices({ getUserMedia: async () => { throw new Error("x"); } }, ["videoIn"]), { videoIn: [] }, "no enumerateDevices");
  assert.deepEqual(await listWebDevices({ getUserMedia: async () => { throw new Error("x"); }, enumerateDevices: async () => { throw new Error("y"); } }, ["audioIn", "audioOut"], { output: true }), { audioIn: [], audioOut: [] });
  assert.deepEqual(await listWebDevices(w.md, []), {});
});

test("listWebDevices: speakers only when asked and setSinkId exists; they never cause a prompt", async () => {
  const outputs = [{ kind: "audiooutput", deviceId: "default", label: "Default" }, { kind: "audiooutput", deviceId: "communications", label: "Communications" }, { kind: "audiooutput", deviceId: "out1", label: "Speakers" }];
  const w = webkit({ outputs });
  assert.deepEqual(await listWebDevices(w.md, ["audioOut"]), {}, "no output: no speaker list");
  assert.deepEqual(await listWebDevices(w.md, ["audioOut"], { output: true }), { audioOut: [{ label: "Speakers", web: "out1" }] });
  assert.deepEqual(await listWebDevices(w.md, ["videoIn"], { output: true }), { videoIn: CAMS }, "not in kinds: not listed");
  assert.deepEqual(w.asked, [{ video: true }], "only the camera prompt, never one for speakers");
  const masked = webkit({ outputs: [{ kind: "audiooutput", deviceId: "", label: "" }] });
  assert.deepEqual(await listWebDevices(masked.md, ["audioOut"], { output: true }), { audioOut: [] });
  assert.deepEqual(masked.asked, [], "masked speakers: no prompt");
});

test("listWebDevices: labels trimmed and capped, bad and repeated ids skipped", async () => {
  const list: Info[] = [
    { kind: "videoinput", deviceId: "cam1", label: "  Cam  " },
    { kind: "videoinput", deviceId: "cam1", label: "Cam again" },
    { kind: "videoinput", deviceId: "x".repeat(257), label: "long id" },
    { kind: "videoinput", deviceId: "café", label: "non-ascii id" },
    { kind: "videoinput", deviceId: "cam2", label: "y".repeat(200) },
    { kind: "videoinput", deviceId: "cam3", label: "   " },
  ];
  const r = await listWebDevices({ getUserMedia: async () => { throw new Error("not asked"); }, enumerateDevices: async () => list }, ["videoIn"]);
  assert.deepEqual(r, { videoIn: [{ label: "Cam", web: "cam1" }, { label: "y".repeat(128), web: "cam2" }] });
});
