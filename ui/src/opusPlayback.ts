// Opus packets -> WebCodecs AudioDecoder -> AudioBufferSourceNodes scheduled into a MediaStream destination. Shared by
// libp2p calls (mono, tight jitter) and Spore radio in the Music player (stereo, looser jitter; TASK-113).

/** Where the next buffer starts, or `at: null` to drop it. Behind (a gap): restart `leadS` ahead; over `maxAheadS`
 *  ahead (a burst): drop, to keep latency low; else play right after the previous one. */
export function schedule(next: number, now: number, duration: number, leadS: number, maxAheadS: number): { at: number | null; next: number } {
  if (next < now) next = now + leadS;
  if (next > now + maxAheadS) return { at: null, next };
  return { at: next, next: next + duration };
}

export interface OpusSinkOptions {
  channels: number;
  leadS: number;
  maxAheadS: number;
  onError: (e: unknown) => void;
}

export interface OpusSink {
  /** One raw Opus packet. Without `timestamp` (µs) it advances 20 ms per packet. */
  push(data: Uint8Array, timestamp?: number): void;
  close(): void;
  readonly state: CodecState;
}

export function opusSink(ctx: BaseAudioContext, out: AudioNode, { channels, leadS, maxAheadS, onError }: OpusSinkOptions): OpusSink {
  let next = 0;
  let ts = 0;
  const decoder = new AudioDecoder({
    output: (data) => {
      const buffer = ctx.createBuffer(channels, data.numberOfFrames, data.sampleRate);
      // WebKitGTK hands out interleaved f32: the explicit planar format makes it convert per channel
      for (let c = 0; c < channels; c++) data.copyTo(buffer.getChannelData(c), { planeIndex: c, format: "f32-planar" });
      data.close();
      const s = schedule(next, ctx.currentTime, buffer.duration, leadS, maxAheadS);
      next = s.next;
      if (s.at === null) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(out);
      source.start(s.at);
    },
    error: onError,
  });
  decoder.configure({ codec: "opus", sampleRate: 48_000, numberOfChannels: channels });
  return {
    push(data, timestamp) {
      if (decoder.state !== "configured") return;
      decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: timestamp ?? ts, data }));
      ts += 20_000;
    },
    close: () => decoder.state !== "closed" && decoder.close(),
    get state() {
      return decoder.state;
    },
  };
}

/** WebCodecs can decode 48 kHz Opus with `channels` here (false without AudioDecoder). */
export async function opusSupported(channels: number): Promise<boolean> {
  try {
    return typeof AudioDecoder !== "undefined" && (await AudioDecoder.isConfigSupported({ codec: "opus", sampleRate: 48_000, numberOfChannels: channels })).supported === true;
  } catch {
    return false;
  }
}
