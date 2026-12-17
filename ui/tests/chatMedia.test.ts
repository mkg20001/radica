import test from "node:test";
import assert from "node:assert/strict";
import {
  encodeChatMediaToken,
  parseChatMedia,
  maskChatMediaTokens,
  summarizeChatMediaText,
  sealChatMedia,
  openChatMedia,
  normalizeAudioMime,
  formatMediaDuration,
  formatBytes,
  fileExtensionIcon,
  defaultWaveform,
  normalizePeaksToBars,
  chatMediaCardsHtml,
  MAX_CHAT_MEDIA_PLAIN,
  MAX_CHAT_MEDIA_SEALED,
  sealChatMediaChunked,
  fetchChatMedia,
  uploadChatMedia,
  sendChatAttachment,
  syncMiniPlayerSlot,
  normalizeVideoMime,
  videoNotePlan,
  canUseLiveMediaCapture,
  canRecordVoice,
  canCaptureVideoNote,
  hasNativeVoiceBridge,
  startVideoNoteRecording,
  startVoiceRecording,
  MAX_CHAT_FILE_BYTES,
  MAX_VIDEO_FILE_BYTES,
  FETCH_PARALLEL,
  isValidFecManifest,
  resolveChatMediaUrl,
  forgetChatMediaUrl,
  revokeChatMediaInText,
  scanTimes,
  sealWithKey,
} from "../src/chatMedia.ts";
import { MAX_FEC_SHARDS, sealFecShards } from "../src/fecWorker.ts";
import { mediaHashOf } from "../src/media.ts";
import { resolveObjectURL } from "node:buffer";
import { forgetVideoUrl } from "../src/video.ts";

test("chatMedia: formatMediaDuration formats seconds properly", () => {
  assert.equal(formatMediaDuration(0), "0:00");
  assert.equal(formatMediaDuration(5), "0:05");
  assert.equal(formatMediaDuration(65), "1:05");
  assert.equal(formatMediaDuration(120), "2:00");
  assert.equal(formatMediaDuration(365), "6:05");
});

test("chatMedia: normalizeAudioMime maps audio formats to safe MIME strings", () => {
  assert.equal(normalizeAudioMime("audio/webm"), "audio/webm");
  assert.equal(normalizeAudioMime("audio/ogg"), "audio/ogg");
  assert.equal(normalizeAudioMime("audio/mp3", "track.mp3"), "audio/mpeg");
  assert.equal(normalizeAudioMime("", "speech.opus"), "audio/ogg");
  assert.equal(normalizeAudioMime("audio/x-wav"), "audio/wav");
  assert.equal(normalizeAudioMime("application/octet-stream", "note.m4a"), "audio/mp4");
  assert.equal(normalizeAudioMime("application/pdf"), null);
});

test("chatMedia: defaultWaveform and normalizePeaksToBars generate valid heights", () => {
  const wf = defaultWaveform("deadbeef12345678", 28);
  assert.equal(wf.length, 28);
  assert.ok(wf.every((v) => v >= 2 && v <= 15));

  const sampled = normalizePeaksToBars([0.1, 0.5, 0.9, 0.2, 0.8, 0.4], 6);
  assert.equal(sampled.length, 6);
  assert.ok(sampled.every((v) => v >= 2 && v <= 15));
});

test("chatMedia: image token encoding, parsing, and caption separation", () => {
  const hash = "a".repeat(64);
  const keyHex = "b".repeat(64);
  const token = encodeChatMediaToken({
    kind: "img",
    mime: "image/webp",
    hash,
    keyHex,
    width: 800,
    height: 600,
  });

  assert.equal(token, `[radica-cm1:img:image/webp:${hash}:${keyHex}:800x600]`);

  const fullMsg = `Look at this sunset!\n${token}\nWhat do you think?`;
  const { items, caption } = parseChatMedia(fullMsg);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "img");
  assert.equal(items[0].mime, "image/webp");
  assert.equal(items[0].hash, hash);
  assert.equal(items[0].keyHex, keyHex);
  assert.equal(items[0].width, 800);
  assert.equal(items[0].height, 600);
  assert.equal(caption, "Look at this sunset!\n\nWhat do you think?");
});

test("chatMedia: voice and audio token encoding, parsing with waveform", () => {
  const hash = "c".repeat(64);
  const keyHex = "d".repeat(64);
  const waveform = [3, 8, 12, 15, 6, 4];
  const token = encodeChatMediaToken({
    kind: "voice",
    mime: "audio/webm",
    hash,
    keyHex,
    durationSec: 14.5,
    waveform,
  });

  assert.equal(token, `[radica-cm1:voice:audio/webm:${hash}:${keyHex}:14.5:38cf64]`);

  const { items, caption } = parseChatMedia(`Here is my voice memo:\n${token}`);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "voice");
  assert.equal(items[0].durationSec, 14.5);
  assert.deepEqual(items[0].waveform, waveform);
  assert.equal(caption, "Here is my voice memo:");
});

test("chatMedia: maskChatMediaTokens protects tokens during regex passes", () => {
  const hash = "e".repeat(64);
  const keyHex = "f".repeat(64);
  const token = `[radica-cm1:img:image/jpeg:${hash}:${keyHex}:640x480]`;
  const text = `Hey call 123-456-7890 ${token}`;

  const { masked, restore } = maskChatMediaTokens(text);
  assert.ok(!masked.includes(token));
  assert.ok(masked.includes("\uE0200\uE021"));

  const censored = masked.replace(/123-456-7890/, "[PHONE]");
  const restored = restore(censored);
  assert.equal(restored, `Hey call [PHONE] ${token}`);
});

test("chatMedia: summarizeChatMediaText creates crisp human preview labels", () => {
  const hash = "1".repeat(64);
  const keyHex = "2".repeat(64);
  const imgToken = `[radica-cm1:img:image/webp:${hash}:${keyHex}:400x300]`;
  const voiceToken = `[radica-cm1:voice:audio/webm:${hash}:${keyHex}:42]`;

  assert.equal(summarizeChatMediaText(imgToken), "📷 Photo");
  assert.equal(summarizeChatMediaText(`Check this out\n${imgToken}`), "📷 Check this out");
  assert.equal(summarizeChatMediaText(voiceToken), "🎙️ Voice message (0:42)");
  assert.equal(summarizeChatMediaText(`Listen to this\n${voiceToken}`), "🎙️ (0:42) Listen to this");
});

test("chatMedia: sealChatMedia and openChatMedia encrypt & decrypt with BLAKE3 verification", async () => {
  const plainText = "Hello Freenet decentralization audio test!";
  const plainBytes = new TextEncoder().encode(plainText);

  const { sealed, hash, keyHex } = await sealChatMedia(plainBytes);
  assert.ok(sealed.byteLength > plainBytes.byteLength);
  assert.equal(hash.length, 64);
  assert.equal(keyHex.length, 64);

  // Successful decryption
  const decrypted = await openChatMedia(sealed, hash, keyHex);
  assert.ok(decrypted);
  assert.equal(new TextDecoder().decode(decrypted!), plainText);

  // Tampered ciphertext fails
  const tampered = new Uint8Array(sealed);
  tampered[15] ^= 0x42;
  const failTamper = await openChatMedia(tampered, hash, keyHex);
  assert.equal(failTamper, null);

  // Wrong key fails
  const wrongKey = "0".repeat(64);
  const failKey = await openChatMedia(sealed, hash, wrongKey);
  assert.equal(failKey, null);
});

test("chatMedia: chatMediaCardsHtml renders valid markup", () => {
  const hash = "9".repeat(64);
  const keyHex = "8".repeat(64);
  const imgHtml = chatMediaCardsHtml([
    {
      raw: "",
      kind: "img",
      mime: "image/webp",
      hash,
      keyHex,
      width: 600,
      height: 400,
    },
  ]);
  assert.ok(imgHtml.includes('class="cm-card cm-img-card"'));
  assert.ok(imgHtml.includes(`data-cm-hash="${hash}"`));

  const audioHtml = chatMediaCardsHtml([
    {
      raw: "",
      kind: "voice",
      mime: "audio/webm",
      hash,
      keyHex,
      durationSec: 18,
      waveform: [5, 10, 15],
    },
  ]);
  assert.ok(audioHtml.includes('class="cm-card cm-audio-card"'));
  // the player bar names the clip by its message's first line, escaped
  const titled = chatMediaCardsHtml([{ raw: "", kind: "audio", mime: "audio/mpeg", hash, keyHex, durationSec: 3 }], "\nSoulwax <NY> Excuse\n#electro");
  assert.ok(titled.includes('data-cm-title="Soulwax &#60;NY&#62; Excuse"'));
  assert.ok(audioHtml.includes('class="cm-waveform"'));
  assert.ok(audioHtml.includes("0:18"));
});

test("chatMedia: formatBytes and fileExtensionIcon", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2 KB");
  assert.equal(formatBytes(1500000), "1.4 MB");

  assert.equal(fileExtensionIcon("document.pdf"), "📕");
  assert.equal(fileExtensionIcon("archive.zip"), "📦");
  assert.equal(fileExtensionIcon("contract.docx"), "📝");
  assert.equal(fileExtensionIcon("report.xlsx"), "📊");
  assert.equal(fileExtensionIcon("song.mp3"), "🎵");
  assert.equal(fileExtensionIcon("notes.txt"), "📄");
  assert.equal(fileExtensionIcon("unknown.bin"), "📎");
});

test("chatMedia: file token encoding, parsing, card html, and summary", () => {
  const hash = "7".repeat(64);
  const keyHex = "6".repeat(64);
  const token = encodeChatMediaToken({
    kind: "file",
    mime: "application/pdf",
    hash,
    keyHex,
    sizeBytes: 45200,
    filename: "whitepaper.pdf",
  });

  assert.ok(token.startsWith("[radica-cm1:file:application/pdf:"));
  assert.ok(token.includes(":45200:"));

  const parsed = parseChatMedia(`Here is the roadmap:\n${token}\nRead carefully.`);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].kind, "file");
  assert.equal(parsed.items[0].mime, "application/pdf");
  assert.equal(parsed.items[0].hash, hash);
  assert.equal(parsed.items[0].keyHex, keyHex);
  assert.equal(parsed.items[0].sizeBytes, 45200);
  assert.equal(parsed.items[0].filename, "whitepaper.pdf");
  assert.equal(parsed.caption, "Here is the roadmap:\n\nRead carefully.");

  const summary = summarizeChatMediaText(token);
  assert.equal(summary, "📄 whitepaper.pdf (44 KB)");

  const fileHtml = chatMediaCardsHtml(parsed.items);
  assert.ok(fileHtml.includes('class="cm-card cm-file-card"'));
  assert.ok(fileHtml.includes("whitepaper.pdf"));
  assert.ok(fileHtml.includes("44 KB"));
  assert.ok(fileHtml.includes("📕"));
  assert.ok(fileHtml.includes("cm-file-download"));
});


test("chatMedia: files over one media contract are chunked and joined back", async () => {
  const big = crypto.getRandomValues(new Uint8Array(65536));
  const plain = new Uint8Array(2 * 1024 * 1024 + 123);
  for (let i = 0; i < plain.length; i += big.length) plain.set(big.subarray(0, Math.min(big.length, plain.length - i)), i);

  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain);
  assert.equal(blobs.length, 6); // 3 data shards + 2 parity shards + manifest
  assert.ok(blobs.every((b) => b.byteLength <= MAX_CHAT_MEDIA_SEALED));

  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  const get = async (h: string) => store.get(h) ?? null;
  assert.deepEqual(await fetchChatMedia(hash, keyHex, get), plain);

  // FEC test: deleting 1 shard (or up to M=2 shards) still successfully reconstructs the exact original file!
  store.delete(mediaHashOf(blobs[1]));
  assert.deepEqual(await fetchChatMedia(hash, keyHex, get), plain);

  // Exceeding parity limit: deleting 3 shards (remaining 2 < K=3) causes recovery to fail
  store.delete(mediaHashOf(blobs[0]));
  store.delete(mediaHashOf(blobs[2]));
  assert.equal(await fetchChatMedia(hash, keyHex, get), null);

  const small = new Uint8Array([1, 2, 3]);
  const one = await sealChatMediaChunked(small);
  assert.equal(one.blobs.length, 1);
  assert.deepEqual(await fetchChatMedia(one.hash, one.keyHex, async () => one.blobs[0]), small);
});

test("chatMedia: uploadChatMedia publishes every blob, retries one failure, reports progress", async () => {
  const blobs = [1, 2, 3, 4, 5].map((n) => new Uint8Array([n]));
  const put: number[] = [];
  let failedOnce = false;
  const progress: string[] = [];
  await uploadChatMedia(
    blobs,
    async (b) => {
      if (b[0] === 3 && !failedOnce) {
        failedOnce = true;
        throw new Error("timeout");
      }
      put.push(b[0]);
    },
    (done, total) => progress.push(`${done}/${total}`)
  );
  assert.deepEqual(put.sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual(progress, ["0/5", "1/5", "2/5", "3/5", "4/5", "5/5"]);

  await assert.rejects(uploadChatMedia([new Uint8Array([9])], async () => { throw new Error("down"); }));
});

test("chatMedia: sendChatAttachment publishes the pieces and returns a token that opens them", async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(65536));
  const store = new Map<string, Uint8Array>();
  const token = await sendChatAttachment(
    { kind: "file", bytes, mime: "application/pdf", label: "", previewUrl: "", sizeBytes: bytes.length, filename: "a.pdf" },
    async (b) => void store.set(mediaHashOf(b), b)
  );
  const [item] = parseChatMedia(token).items;
  assert.equal(item.filename, "a.pdf");
  assert.deepEqual(await fetchChatMedia(item.hash, item.keyHex, async (h) => store.get(h) ?? null), bytes);
});

test("fetchChatMedia reports progress, retries a piece once, counts the missing ones", async () => {
  const plain = new Uint8Array(MAX_CHAT_MEDIA_PLAIN * 2 + 10).map((_, i) => i % 251);
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain);
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  const flaky = mediaHashOf(blobs[0]);
  let flakyAsks = 0;
  const get = async (h: string) => (h === flaky && flakyAsks++ === 0 ? null : store.get(h) ?? null); // first ask fails
  const seen: number[][] = [];
  assert.deepEqual(await fetchChatMedia(hash, keyHex, get, (d, t, m) => seen.push([d, t, m])), plain);
  assert.equal(flakyAsks, 2);
  assert.deepEqual(seen.at(-1), [3, 3, 0]); // K = 3 data shards; parity (M = 2) is not fetched when none is missing

  // FEC tolerates missing shards, but if we delete enough shards to drop below K, it fails
  store.delete(mediaHashOf(blobs[0]));
  store.delete(mediaHashOf(blobs[1]));
  store.delete(mediaHashOf(blobs[2]));
  seen.length = 0;
  assert.equal(await fetchChatMedia(hash, keyHex, async (h) => store.get(h) ?? null, (d, t, m) => seen.push([d, t, m])), null);
  assert.deepEqual(seen.at(-1), [5, 5, 3]);
});

test("fetchChatMedia hands the chunks over in order, whatever order they arrive in", async () => {
  const plain = new Uint8Array(MAX_CHAT_MEDIA_PLAIN * 3 + 5).map((_, i) => i % 249);
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain);
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  const first = mediaHashOf(blobs[0]);
  const get = async (h: string) => {
    if (h === first) await new Promise((r) => setTimeout(r, 30)); // the first chunk comes last
    return store.get(h) ?? null;
  };
  const order: number[] = [];
  const joined: number[] = [];
  assert.deepEqual(await fetchChatMedia(hash, keyHex, get, undefined, (part, i) => (order.push(i), joined.push(part.byteLength))), plain);
  assert.deepEqual(order, [0, 1, 2, 3]);
  assert.equal(joined.reduce((a, b) => a + b, 0), plain.byteLength);
});

test("chatMedia: syncMiniPlayerSlot docks player bar under active header and never covers navigation", () => {
  const bar = { id: "cm-mini-player", parentElement: null as any };
  const playerSlot = { id: "rm-player-slot", appendChild(el: any) { el.parentElement = this; } };
  const inboxSlot = { id: "rm-inbox-player-slot", appendChild(el: any) { el.parentElement = this; } };
  const feedSlot = { id: "feed-player-slot", appendChild(el: any) { el.parentElement = this; } };
  const chatModal = { id: "chat-modal", style: { display: "flex" }, dataset: { chatLayout: "messenger" } };
  const workspace = { id: "rm-workspace", classList: { contains: (c: string) => c === "mobile-thread-open" }, querySelector: () => null };

  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;

  try {
    (globalThis as any).document = {
      getElementById(id: string) {
        if (id === "cm-mini-player") return bar;
        if (id === "rm-player-slot") return playerSlot;
        if (id === "rm-inbox-player-slot") return inboxSlot;
        if (id === "feed-player-slot") return feedSlot;
        if (id === "chat-modal") return chatModal;
        if (id === "rm-workspace") return workspace;
        return null;
      },
    };
    (globalThis as any).window = { innerWidth: 400 };

    // Case 1: Thread open in chat modal -> docks under chat header (#rm-player-slot)
    syncMiniPlayerSlot();
    assert.equal(bar.parentElement, playerSlot);

    // Case 2: Mobile inbox in chat modal -> docks under filter chips (#rm-inbox-player-slot)
    workspace.classList.contains = () => false;
    syncMiniPlayerSlot();
    assert.equal(bar.parentElement, inboxSlot);

    // Case 3: Chat closed -> docks under feed nav (#feed-player-slot)
    chatModal.style.display = "none";
    syncMiniPlayerSlot();
    assert.equal(bar.parentElement, feedSlot);
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
  }
});

test("chatMedia: circular video notes (vnote) normalization, planning, tokens, cards, and poster E2EE", async () => {
  assert.equal(normalizeVideoMime("video/mp4;codecs=avc1"), "video/mp4");
  assert.equal(normalizeVideoMime("video/quicktime", "clip.mov"), "video/mp4");
  assert.equal(normalizeVideoMime("", "bubble.webm"), "video/webm");
  assert.equal(normalizeVideoMime("application/pdf", "doc.pdf"), null);

  const shortPlan = videoNotePlan(12, 720, 1280);
  assert.ok(shortPlan);
  assert.equal(shortPlan!.size, 360);
  assert.equal(shortPlan!.bitrate, 550_000);
  assert.equal(videoNotePlan(65, 360, 360), null); // exceeds 60s cap

  const videoHash = "a".repeat(64);
  const posterHash = "b".repeat(64);
  const keyHex = "c".repeat(64);
  const tokWithPoster = encodeChatMediaToken({
    kind: "vnote",
    mime: "video/mp4",
    hash: videoHash,
    keyHex,
    durationSec: 18.4,
    posterHash,
  });
  assert.equal(tokWithPoster, `[radica-cm1:vnote:video/mp4:${videoHash}:${keyHex}:18.4:${posterHash}]`);

  const tokNoPoster = encodeChatMediaToken({
    kind: "vnote",
    mime: "video/webm",
    hash: videoHash,
    keyHex,
    durationSec: 5,
  });
  assert.equal(tokNoPoster, `[radica-cm1:vnote:video/webm:${videoHash}:${keyHex}:5]`);

  const parsed = parseChatMedia(`Quick update:\n${tokWithPoster}`);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].kind, "vnote");
  assert.equal(parsed.items[0].posterHash, posterHash);
  assert.equal(parsed.items[0].durationSec, 18.4);
  assert.equal(parsed.caption, "Quick update:");

  const { masked, restore } = maskChatMediaTokens(`Number 555-0199 ${tokWithPoster}`);
  assert.ok(!masked.includes(tokWithPoster));
  assert.equal(restore(masked.replace("555-0199", "[REDACTED]")), `Number [REDACTED] ${tokWithPoster}`);

  assert.equal(summarizeChatMediaText(tokWithPoster), "🎥 Video message (0:18)");
  assert.equal(summarizeChatMediaText(`Walkie\n${tokWithPoster}`), "🎥 (0:18) Walkie");

  const html = chatMediaCardsHtml(parsed.items);
  assert.ok(html.includes('class="cm-card cm-vnote-card"'));
  assert.ok(html.includes(`data-cm-poster="${posterHash}"`));
  assert.ok(html.includes('<progress class="cm-vnote-ring"'));
  assert.ok(html.includes('width="208" height="208"'));
  assert.ok(html.includes('preload="none" loading="lazy"'));
  // Ensure no button is nested inside another button
  assert.doesNotMatch(html, /<button\b(?:(?!<\/button>)[\s\S])*<button\b/i);

  // sendChatAttachment seals both video bytes and posterBlob using same keyHex
  const videoBytes = crypto.getRandomValues(new Uint8Array(1024));
  const posterBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/jpeg" });
  const store = new Map<string, Uint8Array>();
  const emitted = await sendChatAttachment(
    {
      kind: "vnote",
      bytes: videoBytes,
      mime: "video/mp4",
      label: "Video message",
      previewUrl: "",
      durationSec: 6,
      sizeBytes: videoBytes.byteLength,
      posterBlob,
    },
    async (b) => void store.set(mediaHashOf(b), b)
  );
  const [emittedItem] = parseChatMedia(emitted).items;
  assert.equal(emittedItem.kind, "vnote");
  assert.ok(emittedItem.posterHash);
  assert.deepEqual(await fetchChatMedia(emittedItem.hash, emittedItem.keyHex, async (h) => store.get(h) ?? null), videoBytes);
  assert.deepEqual(
    await fetchChatMedia(emittedItem.posterHash!, emittedItem.keyHex, async (h) => store.get(h) ?? null),
    new Uint8Array([1, 2, 3, 4])
  );
});

test("chatMedia: canUseLiveMediaCapture & sandbox DOMException capture fallback do not throw TypeError", async () => {
  const prevWin = (globalThis as any).window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevMR = (globalThis as any).MediaRecorder;
  const setNav = (val: any) =>
    Object.defineProperty(globalThis, "navigator", { value: val, configurable: true, writable: true });
  try {
    // 1. Opaque origin (Freenet shell.html sandbox iframe) -> false
    (globalThis as any).window = { isSecureContext: false, origin: "null" };
    setNav({ mediaDevices: { getUserMedia: async () => ({}) } });
    (globalThis as any).MediaRecorder = function () {};
    assert.equal(canUseLiveMediaCapture(), false);

    // 2. Secure non-opaque origin with MediaRecorder + getUserMedia -> true
    (globalThis as any).window = { isSecureContext: true, origin: "http://localhost:5173" };
    assert.equal(canUseLiveMediaCapture(), true);

    // 3. DOMException (which has a read-only getter for .code) must map cleanly to FALLBACK_CAPTURE
    setNav({
      mediaDevices: {
        getUserMedia: async () => {
          throw new DOMException("Permission denied due to SecurityError", "NotAllowedError");
        },
      },
    });
    await assert.rejects(
      () => startVideoNoteRecording({}),
      (err: any) => err instanceof Error && err.code === "FALLBACK_CAPTURE"
    );
    await assert.rejects(
      () => startVoiceRecording({}),
      (err: any) => err instanceof Error && err.code === "FALLBACK_CAPTURE"
    );
  } finally {
    (globalThis as any).window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else delete (globalThis as any).navigator;
    (globalThis as any).MediaRecorder = prevMR;
  }
});

test("chatMedia: native __radicaNative voice bridge records, streams ticks, and hides capture on plain sandboxed desktop", async () => {
  const prevWin = (globalThis as any).window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevNative = (globalThis as any).__radicaNative;
  const setNav = (val: any) =>
    Object.defineProperty(globalThis, "navigator", { value: val, configurable: true, writable: true });
  const listeners = new Set<(ev: any) => void>();

  try {
    // Plain desktop browser inside Freenet shell.html sandbox -> both buttons stay hidden
    (globalThis as any).window = {
      isSecureContext: false,
      origin: "null",
      matchMedia: () => ({ matches: false }),
      addEventListener: (t: string, cb: (ev: any) => void) => t === "message" && listeners.add(cb),
      removeEventListener: (t: string, cb: (ev: any) => void) => t === "message" && listeners.delete(cb),
    };
    setNav({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
    delete (globalThis as any).__radicaNative;

    assert.equal(hasNativeVoiceBridge(), false);
    assert.equal(canRecordVoice(), false);
    assert.equal(canCaptureVideoNote(), false);

    // Desktop native wrapper enables PTT voice even inside sandbox
    let startedMax = 0;
    const emit = (data: any) => {
      for (const cb of listeners) cb({ data });
    };
    (globalThis as any).__radicaNative = {
      canRecordVoice: () => true,
      startVoiceRec: (maxSec: number) => {
        startedMax = maxSec;
        queueMicrotask(() => {
          emit({ type: "radica_native_voice", event: "started" });
          emit({ type: "radica_native_voice", event: "tick", elapsedSec: 0.4, level: 9, approxBytes: 12000, maxSec });
          emit({ type: "radica_native_voice", event: "tick", elapsedSec: 0.8, level: 13, approxBytes: 24000, maxSec });
          emit({ type: "radica_native_voice", event: "tick", elapsedSec: 1.2, level: 6, approxBytes: 36000, maxSec });
          emit({ type: "radica_native_voice", event: "tick", elapsedSec: 1.6, level: 10, approxBytes: 48000, maxSec });
        });
      },
      stopVoiceRec: () => {
        const fakeWavB64 = Buffer.from("RIFF$\x00\x00\x00WAVEfmt ").toString("base64");
        queueMicrotask(() => {
          emit({
            type: "radica_native_voice",
            event: "done",
            mime: "audio/wav",
            base64: fakeWavB64,
            durationSec: 1.6,
          });
        });
      },
      cancelVoiceRec: () => {},
    };

    assert.equal(hasNativeVoiceBridge(), true);
    assert.equal(canRecordVoice(), true);
    assert.equal(canCaptureVideoNote(), false);

    const ticks: number[] = [];
    const session = await startVoiceRecording({
      maxSec: 10,
      onTick: (_sec, level) => ticks.push(level),
    });
    assert.equal(startedMax, 10);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(ticks.length, 4);

    const prep = await session.stop();
    assert.ok(prep);
    assert.equal(prep!.kind, "voice");
    assert.equal(prep!.mime, "audio/wav");
    assert.equal(prep!.durationSec, 1.6);
    assert.equal(prep!.waveform?.length, 28);
  } finally {
    (globalThis as any).window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else delete (globalThis as any).navigator;
    if (prevNative !== undefined) (globalThis as any).__radicaNative = prevNative;
    else delete (globalThis as any).__radicaNative;
  }
});

import { prepareChatImageFile } from "../src/chatMedia.ts";

test("prepareChatImageFile: a flagged image is refused before any canvas work", async () => {
  const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
  // no DOM under Node: reaching compressPostImageFile would throw a different error
  await assert.rejects(prepareChatImageFile(png, async () => ({ isNSFW: true, score: 0.95, label: "porn" })), {
    message: "Image flagged for adult content.",
  });
  await assert.rejects(prepareChatImageFile(png, async () => ({ isNSFW: false, score: 0, label: "", unverified: true })), /scanner is unavailable/);
});

// ---------------------------------------------------------------------------
// TASK-121: post video cap, manifest validation, bounded data-first fetch, sealer limits
// ---------------------------------------------------------------------------

const KEY = "ab".repeat(32);
const hashOf = (i: number) => i.toString(16).padStart(64, "0");

/** A sealed FEC manifest blob for `manifest`, and a getter that counts every GET. */
async function hostileManifest(manifest: unknown) {
  const sealed = await sealWithKey(new TextEncoder().encode("radica-fec1\n" + JSON.stringify(manifest)), KEY);
  const hash = mediaHashOf(sealed);
  const asked: string[] = [];
  const get = async (h: string) => (asked.push(h), h === hash ? sealed : null);
  return { hash, get, asked };
}

function fecFile(k: number, extra = 0) {
  const plain = new Uint8Array(MAX_CHAT_MEDIA_PLAIN * (k - 1) + 1000 + extra);
  for (let i = 0; i < plain.length; i += 4096) plain[i] = (i / 4096) & 0xff;
  plain[plain.length - 1] = 7;
  return plain;
}

test("TASK-121: video cap is larger than the chat cap and under the 256-shard FEC ceiling", () => {
  assert.equal(MAX_CHAT_FILE_BYTES, 25 * 1024 * 1024);
  assert.equal(MAX_VIDEO_FILE_BYTES, 128 * 1024 * 1024);
  const k = Math.ceil(MAX_VIDEO_FILE_BYTES / MAX_CHAT_MEDIA_PLAIN);
  assert.ok(k + Math.min(64, Math.ceil(k * 0.33)) <= MAX_FEC_SHARDS);
  assert.equal(FETCH_PARALLEL, 4);
});

test("TASK-121: the chat cap still applies to chat, the video cap only when asked for", async () => {
  const plain = new Uint8Array(MAX_CHAT_FILE_BYTES + 4096).map((_, i) => (i * 31) & 0xff);
  await assert.rejects(sealChatMediaChunked(plain), /over the 25 MB limit/);
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain, MAX_VIDEO_FILE_BYTES);
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  const asked: string[] = [];
  const get = async (h: string) => (asked.push(h), store.get(h) ?? null);

  // a chat reader refuses it after reading the manifest alone
  assert.equal(await fetchChatMedia(hash, keyHex, get), null);
  assert.deepEqual(asked, [hash]);
  // a video reader gets it back whole
  assert.deepEqual(await fetchChatMedia(hash, keyHex, get, undefined, undefined, undefined, MAX_VIDEO_FILE_BYTES), plain);

  // the blob: URL path joins the parts without decode and gives the same bytes
  const url = await resolveChatMediaUrl({ raw: "", kind: "file", mime: "video/mp4", hash, keyHex }, get, undefined, undefined, undefined, MAX_VIDEO_FILE_BYTES);
  assert.ok(url?.startsWith("blob:"));
  const blob = resolveObjectURL(url!);
  assert.equal(blob?.type, "video/mp4");
  assert.deepEqual(new Uint8Array(await blob!.arrayBuffer()), plain);
  URL.revokeObjectURL(url!);
});

test("TASK-121: hostile FEC manifests are refused before any shard GET", async () => {
  const ok = { k: 2, m: 2, total: 4, shardSize: 1000, originalSize: 1500, hashes: [0, 1, 2, 3].map(hashOf) };
  assert.equal(isValidFecManifest(ok), true);
  const bad: Array<[string, unknown]> = [
    ["null", null],
    ["too many hashes", { ...ok, k: 200, m: 100, total: 300, originalSize: 199 * 1000 + 1, hashes: Array.from({ length: 300 }, (_, i) => hashOf(i)) }],
    ["millions of hashes named", { ...ok, k: 2_000_000, m: 64, total: 2_000_064, originalSize: 2_000_000 * 1000 }],
    ["k + m > 256", { ...ok, k: 200, m: 57, total: 257, originalSize: 199 * 1000 + 1, hashes: Array.from({ length: 257 }, (_, i) => hashOf(i)) }],
    ["bad hex", { ...ok, hashes: [hashOf(0), hashOf(1), hashOf(2), "Z".repeat(64)] }],
    ["upper-case / short hash", { ...ok, hashes: [hashOf(0), hashOf(1), hashOf(2), "ab"] }],
    ["hashes length != total", { ...ok, hashes: ok.hashes.slice(0, 3) }],
    ["total != k + m", { ...ok, total: 5, hashes: [...ok.hashes, hashOf(4)] }],
    ["originalSize too big for k shards", { ...ok, originalSize: 2001 }],
    ["originalSize too small for k shards", { ...ok, originalSize: 1000 }],
    ["shard over one media contract", { ...ok, shardSize: MAX_CHAT_MEDIA_PLAIN + 1, originalSize: MAX_CHAT_MEDIA_PLAIN + 2 }],
    ["fractional k", { ...ok, k: 1.5 }],
    ["string sizes", { ...ok, shardSize: "1000" }],
    ["zero parity", { ...ok, m: 0, total: 2, hashes: ok.hashes.slice(0, 2) }],
  ];
  for (const [name, manifest] of bad) {
    assert.equal(isValidFecManifest(manifest), false, name);
    const { hash, get, asked } = await hostileManifest(manifest);
    assert.equal(await fetchChatMedia(hash, KEY, get), null, name);
    assert.deepEqual(asked, [hash], `${name}: no shard GET`);
  }

  // originalSize over the cap: refused for chat, allowed (by the check) for video
  const k = Math.ceil((MAX_CHAT_FILE_BYTES + 1) / MAX_CHAT_MEDIA_PLAIN);
  const big = { k, m: 2, total: k + 2, shardSize: MAX_CHAT_MEDIA_PLAIN, originalSize: MAX_CHAT_FILE_BYTES + 1, hashes: Array.from({ length: k + 2 }, (_, i) => hashOf(i)) };
  assert.equal(isValidFecManifest(big), false);
  assert.equal(isValidFecManifest(big, MAX_VIDEO_FILE_BYTES), true);
  const huge = { ...big, originalSize: MAX_VIDEO_FILE_BYTES + 1 };
  assert.equal(isValidFecManifest(huge, MAX_VIDEO_FILE_BYTES), false);
  const { hash, get, asked } = await hostileManifest(big);
  assert.equal(await fetchChatMedia(hash, KEY, get), null);
  assert.deepEqual(asked, [hash]);
});

test("TASK-121: a legacy linear manifest naming too many chunks is refused before any GET", async () => {
  const tooMany = Math.ceil(MAX_CHAT_FILE_BYTES / MAX_CHAT_MEDIA_PLAIN) + 1;
  const body = "radica-chunks1\n" + Array.from({ length: tooMany }, (_, i) => hashOf(i)).join("\n");
  const sealed = await sealWithKey(new TextEncoder().encode(body), KEY);
  const hash = mediaHashOf(sealed);
  const asked: string[] = [];
  const get = async (h: string) => (asked.push(h), h === hash ? sealed : null);
  assert.equal(await fetchChatMedia(hash, KEY, get), null);
  assert.deepEqual(asked, [hash]);

  const badHex = await sealWithKey(new TextEncoder().encode("radica-chunks1\n" + hashOf(1) + "\nnot-a-hash"), KEY);
  asked.length = 0;
  const h2 = mediaHashOf(badHex);
  assert.equal(await fetchChatMedia(h2, KEY, async (h) => (asked.push(h), h === h2 ? badHex : null)), null);
  assert.deepEqual(asked, [h2]);
});

test("TASK-121: never more than FETCH_PARALLEL shard GETs in flight, data shards only, in order", async () => {
  const plain = fecFile(12);
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain);
  const k = 12;
  assert.equal(blobs.length, k + 4 + 1); // m = ceil(12 * 0.33) = 4, + manifest
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  const index = new Map(blobs.map((b, i) => [mediaHashOf(b), i]));
  let inFlight = 0;
  let peak = 0;
  const asked: number[] = [];
  const get = async (h: string) => {
    if (h !== hash) asked.push(index.get(h)!);
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 2 + Math.random() * 8));
    inFlight--;
    return store.get(h) ?? null;
  };
  const order: number[] = [];
  const seen: number[][] = [];
  const got = await fetchChatMedia(hash, keyHex, get, (d, t, m) => seen.push([d, t, m]), (_, i) => order.push(i));
  assert.deepEqual(got, plain);
  assert.equal(peak, FETCH_PARALLEL);
  assert.deepEqual([...asked].sort((a, b) => a - b), Array.from({ length: k }, (_, i) => i)); // no parity GET
  assert.deepEqual(asked.slice(0, FETCH_PARALLEL), [0, 1, 2, 3]); // requested in index order
  assert.deepEqual(order, Array.from({ length: k }, (_, i) => i));
  assert.deepEqual(seen[0], [0, k, 0]);
  assert.deepEqual(seen.at(-1), [k, k, 0]);
});

test("TASK-121: a missing data shard pulls just enough parity, recovers, and still streams in order", async () => {
  const plain = fecFile(6, 333);
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain);
  const k = 6; // m = 2
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  const index = new Map(blobs.map((b, i) => [mediaHashOf(b), i]));
  store.delete(mediaHashOf(blobs[2]));
  const asked: number[] = [];
  const get = async (h: string) => (h !== hash && asked.push(index.get(h)!), store.get(h) ?? null);
  const order: number[] = [];
  const parts: Uint8Array[] = [];
  const seen: number[][] = [];
  const got = await fetchChatMedia(hash, keyHex, get, (d, t, m) => seen.push([d, t, m]), (p, i) => (order.push(i), parts.push(p.slice())));
  assert.deepEqual(got, plain);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5]);
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  parts.reduce((off, p) => (joined.set(p, off), off + p.byteLength), 0);
  assert.deepEqual(joined, plain);
  assert.deepEqual(asked.filter((i) => i >= k), [k]); // one parity shard for one lost data shard
  assert.equal(asked.filter((i) => i === 2).length, 2); // the lost one was retried once
  assert.deepEqual(seen.at(-1), [k + 1, k + 1, 1]);

  // two lost data shards: both parity shards, still whole
  store.delete(mediaHashOf(blobs[4]));
  asked.length = 0;
  assert.deepEqual(await fetchChatMedia(hash, keyHex, get), plain);
  assert.deepEqual(asked.filter((i) => i >= k).sort(), [k, k + 1]);

  // a lost data shard and a lost parity shard with no parity left: null, no crash
  store.delete(mediaHashOf(blobs[k]));
  assert.equal(await fetchChatMedia(hash, keyHex, get), null);
});

test("TASK-121: scanTimes widens its step past maxSamples, keeps 2 s below it", () => {
  assert.deepEqual(scanTimes(5), [0, 2, 4, 4.5]);
  assert.deepEqual(scanTimes(10, 2), [0, 5, 9.5]);
  assert.deepEqual(scanTimes(10, 100), [0, 2, 4, 6, 8, 9.5]);
  assert.equal(scanTimes(3600, 600).length, 601);
  assert.deepEqual(scanTimes(0, 600), []);
});

test("TASK-121: the sealer refuses more than 256 FEC shards, and 256 still round-trips", async () => {
  const shard = 64;
  // k = 193 -> m = 64 -> 257 shards
  await assert.rejects(sealFecShards(new Uint8Array(193 * shard), KEY, shard), /257 pieces, over the 256 piece limit/);
  // k = 192 -> m = 64 -> exactly 256: the last Vandermonde rows must still encode correctly
  const plain = new Uint8Array(191 * shard + 5).map((_, i) => (i * 7 + 3) & 0xff);
  const { blobs, hash } = await sealFecShards(plain, KEY, shard);
  assert.equal(blobs.length, 257); // 256 shards + manifest
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  // drop 64 data shards: only the highest parity rows can rebuild them
  for (let i = 0; i < 64; i++) store.delete(mediaHashOf(blobs[i * 3]));
  assert.deepEqual(await fetchChatMedia(hash, KEY, async (h) => store.get(h) ?? null), plain);
});

test("TASK-121: without a Worker (Node) sealChatMediaChunked seals inline and round-trips", async () => {
  assert.equal(typeof (globalThis as { Worker?: unknown }).Worker, "undefined");
  const plain = fecFile(3);
  const copy = plain.slice();
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain, MAX_VIDEO_FILE_BYTES);
  assert.deepEqual(plain, copy); // the caller's bytes are left intact for a retry
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  assert.deepEqual(await fetchChatMedia(hash, keyHex, async (h) => store.get(h) ?? null, undefined, undefined, undefined, MAX_VIDEO_FILE_BYTES), plain);
});

async function cachedFile(seed: number) {
  const plain = new Uint8Array(3000).map((_, i) => (i * seed) & 0xff);
  const { blobs, hash, keyHex } = await sealChatMediaChunked(plain);
  const store = new Map(blobs.map((b) => [mediaHashOf(b), b]));
  let gets = 0;
  const get = async (h: string) => (gets++, store.get(h) ?? null);
  const item = { raw: "", kind: "file" as const, mime: "video/mp4", hash, keyHex };
  return { item, hash, keyHex, get, gets: () => gets, resolve: () => resolveChatMediaUrl(item, get) };
}

test("TASK-122: forgetChatMediaUrl revokes the cached URL and the next resolve fetches again", async () => {
  const f = await cachedFile(7);
  const url = await f.resolve();
  assert.ok(url?.startsWith("blob:"));
  const firstGets = f.gets();
  assert.ok(firstGets > 0);
  // cached: same URL, no fetch
  assert.equal(await f.resolve(), url);
  assert.equal(f.gets(), firstGets);

  forgetChatMediaUrl(f.hash, f.keyHex);
  assert.equal(resolveObjectURL(url!), undefined, "blob URL revoked");
  const again = await f.resolve();
  assert.ok(again?.startsWith("blob:"));
  assert.notEqual(again, url);
  assert.ok(f.gets() > firstGets, "fetched again");

  // nothing cached / unknown: no-op, no throw
  forgetChatMediaUrl(f.hash, f.keyHex);
  forgetChatMediaUrl(f.hash, f.keyHex);
  forgetChatMediaUrl("0".repeat(64), "1".repeat(64));
});

test("TASK-122: revokeChatMediaInText still revokes every attachment a message names, and only those", async () => {
  const a = await cachedFile(11);
  const b = await cachedFile(13);
  const keep = await cachedFile(17);
  const [ua, ub, uk] = [await a.resolve(), await b.resolve(), await keep.resolve()];
  const tok = (f: typeof a) => encodeChatMediaToken({ kind: "file", mime: "video/mp4", hash: f.hash, keyHex: f.keyHex, sizeBytes: 3000, filename: "v.mp4" });
  revokeChatMediaInText(`two files\n${tok(a)}\n${tok(b)}`);
  assert.equal(resolveObjectURL(ua!), undefined);
  assert.equal(resolveObjectURL(ub!), undefined);
  assert.ok(resolveObjectURL(uk!), "an attachment the text does not name stays");
  revokeChatMediaInText("no attachments here");
  revokeChatMediaInText("");
  assert.equal(await keep.resolve(), uk);
  forgetChatMediaUrl(keep.hash, keep.keyHex);
});

test("TASK-122: forgetVideoUrl drops a radica-video: file (with or without poster), no-op on other URIs", async () => {
  const f = await cachedFile(19);
  const url = await f.resolve();
  // other URIs and garbage leave the cache alone
  for (const uri of [undefined, "", "radica-media:" + f.hash, `radica-video:${f.hash}|${f.keyHex}`, `radica-video:${f.hash.toUpperCase()}:${f.keyHex}`, `https://x/${f.hash}`]) {
    forgetVideoUrl(uri);
  }
  assert.ok(resolveObjectURL(url!), "still cached after non-video URIs");
  assert.equal(await f.resolve(), url);

  forgetVideoUrl(`radica-video:${f.hash}:${f.keyHex}:${"e".repeat(64)}`);
  assert.equal(resolveObjectURL(url!), undefined);
  const gets = f.gets();
  const again = await f.resolve();
  assert.ok(f.gets() > gets);
  forgetVideoUrl(`radica-video:${f.hash}:${f.keyHex}`);
  assert.equal(resolveObjectURL(again!), undefined);
  forgetVideoUrl(`radica-video:${f.hash}:${f.keyHex}`);
});
