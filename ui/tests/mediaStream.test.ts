import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeChatMediaToken } from "../src/chatMedia.ts";
import {
  createFragmentedMp4Streamer,
  frameBlockReason,
  isFragmentedMp4,
  isFrameBlocked,
} from "../src/mediaStream.ts";
import {
  createChatVoiceController,
  formatWalkieStatusText,
  type ChatVoiceElements,
} from "../src/chatVoiceController.ts";

function asciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function makeFakeElement() {
  const classes = new Set<string>();
  return {
    hidden: false,
    disabled: false,
    textContent: "",
    title: "",
    style: {} as Record<string, string>,
    classList: {
      toggle(name: string, force?: boolean) {
        const next = force ?? !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      add(name: string) {
        classes.add(name);
      },
      remove(name: string) {
        classes.delete(name);
      },
      contains(name: string) {
        return classes.has(name);
      },
    },
    addEventListener() {},
    setAttribute() {},
  } as unknown as HTMLElement;
}

function makeFakeElements(): ChatVoiceElements {
  return {
    walkieBtn: makeFakeElement(),
    walkieBar: makeFakeElement(),
    walkieText: makeFakeElement(),
    walkieResumeBtn: makeFakeElement(),
    walkieOffBtn: makeFakeElement(),
    pttBtn: makeFakeElement(),
    pttBar: makeFakeElement(),
    pttTimer: makeFakeElement(),
    pttHint: makeFakeElement(),
    pttSendBtn: makeFakeElement(),
    pttCancelBtn: makeFakeElement(),
    pttMeterBars: [makeFakeElement(), makeFakeElement()],
  };
}

describe("mediaStream frame moderation & fMP4 helpers", () => {
  it("blocks unverified, flagged NSFW, and above-threshold frames consistently", () => {
    const clean = { isNSFW: false, score: 0.05, label: "safe", unverified: false };
    assert.equal(isFrameBlocked(clean, 0.45), false);
    assert.equal(frameBlockReason(clean, 0.45), null);

    const unverified = { isNSFW: false, score: 0, label: "", unverified: true };
    assert.equal(isFrameBlocked(unverified, 0.45), true);
    assert.match(frameBlockReason(unverified, 0.45) ?? "", /Unverified/);

    const nsfw = { isNSFW: false, score: 0.5, label: "Explicit", unverified: false };
    assert.equal(isFrameBlocked(nsfw, 0.45), true);
    assert.equal(frameBlockReason(nsfw, 0.45), "Explicit");

    const flagged = { isNSFW: true, score: 0.2, label: "Adult", unverified: false };
    assert.equal(isFrameBlocked(flagged, 0.45), true);
    assert.equal(frameBlockReason(flagged, 0.45), "Adult");
  });

  it("detects fragmented MP4 headers when mvex atom is present", () => {
    assert.equal(isFragmentedMp4(asciiBytes("....ftypisom....moov....mvex....")), true);
    assert.equal(isFragmentedMp4(asciiBytes("....ftypisom....moov....mdat....")), false);
    assert.equal(isFragmentedMp4(asciiBytes("webm-header-without-atoms")), false);
  });

  it("falls back cleanly in createFragmentedMp4Streamer when MediaSource is unavailable", async () => {
    let fallbackUrl = "";
    const fakeVideo = {
      src: "",
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLVideoElement;

    const streamer = createFragmentedMp4Streamer(fakeVideo, {
      onFallback: (url) => {
        fallbackUrl = url;
      },
    });
    streamer.onPart(asciiBytes("non-fmp4-part"), 0);
    const assigned = await streamer.finish("blob:fallback-video");
    assert.equal(assigned, true);
    assert.equal(fakeVideo.src, "blob:fallback-video");
    assert.equal(fallbackUrl, "blob:fallback-video");

    const empty = await streamer.finish(null);
    assert.equal(empty, false);
  });
});

// ---------------------------------------------------------------------------
// TASK-121: long videos outgrow the SourceBuffer quota
// ---------------------------------------------------------------------------

/** A tiny real fragmented MP4 (one AAC track) so mediabunny can read its MIME type, as in the app. */
async function tinyFragmentedMp4(): Promise<Uint8Array> {
  const M = await import("mediabunny");
  const out = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "fragmented" }), target: new M.BufferTarget() });
  const src = new M.EncodedAudioPacketSource("aac");
  out.addAudioTrack(src);
  await out.start();
  const decoderConfig = { codec: "mp4a.40.2", sampleRate: 44100, numberOfChannels: 2, description: new Uint8Array([0x12, 0x10]) };
  for (let i = 0; i < 3; i++) await src.add(new M.EncodedPacket(new Uint8Array(20), "key", i * 0.023, 0.023), i === 0 ? { decoderConfig } : undefined);
  await out.finalize();
  return new Uint8Array(out.target.buffer!);
}

type Listener = (...a: unknown[]) => void;
function emitter() {
  const ls = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, cb: Listener, opts?: { once?: boolean }) {
      const wrapped: Listener = opts?.once ? (...a) => (ls.get(type)?.delete(wrapped), cb(...a)) : cb;
      (wrapped as { orig?: Listener }).orig = cb;
      if (!ls.has(type)) ls.set(type, new Set());
      ls.get(type)!.add(wrapped);
    },
    removeEventListener(type: string, cb: Listener) {
      for (const w of ls.get(type) ?? []) if (w === cb || (w as { orig?: Listener }).orig === cb) ls.get(type)!.delete(w);
    },
    emit(type: string) {
      for (const w of [...(ls.get(type) ?? [])]) w();
    },
  };
}

const ranges = (list: Array<[number, number]>) => ({ length: list.length, start: (i: number) => list[i][0], end: (i: number) => list[i][1] });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Fake MediaSource/SourceBuffer/video: appends throw QuotaExceededError while `full` is true; `remove` frees it. */
function fakeMse() {
  const state = { full: false, buffered: [[0, 0]] as Array<[number, number]>, appended: [] as number[], removed: [] as Array<[number, number]>, quotaHits: 0 };
  const sbEvents = emitter();
  const sb = {
    ...sbEvents,
    get buffered() {
      return ranges(state.buffered);
    },
    appendBuffer(part: Uint8Array) {
      if (state.full) {
        state.quotaHits++;
        throw new DOMException("quota", "QuotaExceededError");
      }
      state.appended.push(part.byteLength);
      setTimeout(() => sbEvents.emit("updateend"), 0);
    },
    remove(start: number, end: number) {
      state.removed.push([start, end]);
      state.buffered = [[end, state.buffered[0][1]]];
      state.full = false;
      setTimeout(() => sbEvents.emit("updateend"), 0);
    },
  };
  class FakeMediaSource {
    readyState = "closed";
    ended = false;
    private ev = emitter();
    static isTypeSupported() {
      return true;
    }
    addEventListener(type: string, cb: Listener, opts?: { once?: boolean }) {
      this.ev.addEventListener(type, cb, opts);
      if (type === "sourceopen") setTimeout(() => ((this.readyState = "open"), this.ev.emit("sourceopen")), 0);
    }
    addSourceBuffer() {
      return sb;
    }
    endOfStream() {
      this.ended = true;
    }
  }
  const vEvents = emitter();
  const video = {
    ...vEvents,
    src: "",
    autoplay: true,
    paused: false,
    currentTime: 0,
    get buffered() {
      return ranges(state.buffered);
    },
    pause() {},
    removeAttribute() {},
    load() {},
  };
  return { state, sb, FakeMediaSource, video, emit: vEvents.emit };
}

async function withFakeMse(run: (f: ReturnType<typeof fakeMse>) => Promise<void>) {
  const f = fakeMse();
  const g = globalThis as { MediaSource?: unknown };
  const prevMs = g.MediaSource;
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  g.MediaSource = f.FakeMediaSource;
  URL.createObjectURL = () => "blob:mse";
  URL.revokeObjectURL = () => {};
  try {
    await run(f);
  } finally {
    if (prevMs === undefined) delete g.MediaSource;
    else g.MediaSource = prevMs;
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  }
}

describe("createFragmentedMp4Streamer on a long video (TASK-121)", () => {
  it("drops what was played more than 30 s ago on QuotaExceededError and retries the append", async () => {
    const head = await tinyFragmentedMp4();
    assert.equal(isFragmentedMp4(head), true);
    await withFakeMse(async (f) => {
      let ready = 0;
      const streamer = createFragmentedMp4Streamer(f.video as unknown as HTMLVideoElement, { onStreamReady: () => ready++ });
      streamer.onPart(head, 0);
      f.state.buffered = [[0, 120]];
      f.video.currentTime = 100;
      f.state.full = true;
      streamer.onPart(new Uint8Array(500), 1);
      assert.equal(await streamer.finish("blob:full"), true);
      assert.equal(ready, 1);
      assert.deepEqual(f.state.removed, [[0, 70]]);
      assert.equal(f.state.quotaHits, 1);
      assert.deepEqual(f.state.appended, [head.byteLength, 500]);
      assert.equal(f.video.src, "blob:mse"); // still streaming, no restart from 0
    });
  });

  it("waits for playback (timeupdate) when nothing behind the playhead can be dropped", async () => {
    const head = await tinyFragmentedMp4();
    await withFakeMse(async (f) => {
      const streamer = createFragmentedMp4Streamer(f.video as unknown as HTMLVideoElement);
      streamer.onPart(head, 0);
      f.state.buffered = [[0, 60]];
      f.video.currentTime = 10; // 10 - 30 < 0: nothing to drop
      f.state.full = true;
      streamer.onPart(new Uint8Array(400), 1);
      let finished = false;
      const done = streamer.finish("blob:full").then((ok) => ((finished = true), ok));
      for (let i = 0; i < 5; i++) await tick();
      assert.equal(finished, false); // blocked on the quota, not failed
      assert.deepEqual(f.state.removed, []);
      f.video.currentTime = 50;
      f.emit("timeupdate");
      assert.equal(await done, true);
      assert.deepEqual(f.state.removed, [[0, 20]]);
      assert.deepEqual(f.state.appended, [head.byteLength, 400]);
      assert.equal(f.video.src, "blob:mse");
    });
  });

  it("after finish, a seek into a dropped stretch switches to the full URL at that time", async () => {
    const head = await tinyFragmentedMp4();
    await withFakeMse(async (f) => {
      const streamer = createFragmentedMp4Streamer(f.video as unknown as HTMLVideoElement);
      streamer.onPart(head, 0);
      f.state.buffered = [[0, 120]];
      f.video.currentTime = 100;
      f.state.full = true;
      streamer.onPart(new Uint8Array(500), 1);
      assert.equal(await streamer.finish("blob:full"), true);
      assert.equal(f.video.src, "blob:mse");

      // a seek inside what is still buffered stays on the stream
      f.video.currentTime = 90;
      f.emit("seeking");
      assert.equal(f.video.src, "blob:mse");

      // a seek back before the dropped point plays the whole file from there
      f.video.paused = true;
      f.video.currentTime = 12;
      f.emit("seeking");
      assert.equal(f.video.src, "blob:full");
      assert.equal(f.video.autoplay, false); // was paused: stays paused
      f.video.currentTime = 0; // a new src starts at 0 ...
      f.emit("loadedmetadata");
      assert.equal(f.video.currentTime, 12); // ... and is put back where the reader asked
    });
  });

  it("a stream that never dropped anything keeps the stream on any seek", async () => {
    const head = await tinyFragmentedMp4();
    await withFakeMse(async (f) => {
      const streamer = createFragmentedMp4Streamer(f.video as unknown as HTMLVideoElement);
      streamer.onPart(head, 0);
      streamer.onPart(new Uint8Array(300), 1);
      f.state.buffered = [[0, 40]];
      assert.equal(await streamer.finish("blob:full"), true);
      f.video.currentTime = 500;
      f.emit("seeking");
      assert.equal(f.video.src, "blob:mse");
    });
  });
});

describe("chatVoiceController", () => {
  it("formats Walkie-Talkie status text for autoplay, queued, and live states", () => {
    assert.match(formatWalkieStatusText({ needsGesture: true, pendingCount: 2 }), /blocked autoplay/i);
    assert.match(formatWalkieStatusText({ needsGesture: false, pendingCount: 1 }), /1 voice message queued/);
    assert.match(formatWalkieStatusText({ needsGesture: false, pendingCount: 3 }), /3 voice messages queued/);
    assert.match(formatWalkieStatusText({ needsGesture: false, pendingCount: 0 }), /Auto-playing incoming voice/);
  });

  it("manages Walkie-Talkie state, UI sync, and room ingestion", () => {
    const storageMap = new Map<string, string>();
    const store = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    };
    const elements = makeFakeElements();
    const messagesContainer = makeFakeElement();
    // Keep isVisible false during ingestion so drainWalkieQueue does not dequeue immediately.
    const visible = false;
    const ctrl = createChatVoiceController({
      store,
      elements,
      isVisible: () => visible,
      hasConversation: () => true,
      isComposerDisabled: () => false,
      openRoomId: () => "room-1",
      getShownMessages: () => [],
      getDraftText: () => "",
      focusComposer: () => {},
      getMessagesContainer: () => messagesContainer,
      onStagePrepared: () => {},
      onSendPrepared: async () => {},
      onFallbackAudioPicker: () => {},
      showToast: () => {},
    });

    assert.equal(ctrl.isEnabled(), false);
    assert.equal(ctrl.isRecordingVoice(), false);
    ctrl.syncWalkieUi();
    assert.equal(elements.walkieBar?.hidden, true);

    ctrl.toggleWalkie();
    assert.equal(ctrl.isEnabled(), true);
    assert.equal(elements.walkieBar?.hidden, false);
    assert.match(elements.walkieText?.textContent ?? "", /Auto-playing incoming voice/);

    const me = "a".repeat(64);
    const peer = "b".repeat(64);
    const peerVoiceToken = encodeChatMediaToken({
      kind: "voice",
      mime: "audio/webm",
      hash: "1".repeat(64),
      keyHex: "f".repeat(64),
      durationSec: 4,
    });
    const myVoiceToken = encodeChatMediaToken({
      kind: "voice",
      mime: "audio/webm",
      hash: "2".repeat(64),
      keyHex: "e".repeat(64),
      durationSec: 3,
    });

    ctrl.ingestRoomMessages(
      "room-1",
      [
        { id: "m1", sender: peer, text: peerVoiceToken, createdAt: 100 } as any,
        { id: "m2", sender: me, text: myVoiceToken, createdAt: 101 } as any,
      ],
      me,
      () => false,
      (sender) => sender,
    );
    assert.match(elements.walkieText?.textContent ?? "", /1 voice message queued/);

    ctrl.cancelVoiceRec();
    ctrl.turnOffWalkie();
    assert.equal(ctrl.isEnabled(), false);
    assert.equal(elements.walkieBar?.hidden, true);
  });
});
