// Clock-synced FreeTunes radio channels inside Radica (SporeFM-style deterministic schedule, 100% on Freenet).
// Zero DOM dependencies so it can be unit-tested directly in Node.
import { filterFreetunesReleases } from "./audioPlayer.ts";
import type { FtRelease, FtReleaseItem } from "./freetunes.ts";

export type FreeTunesChannelId = "freetunes-mix" | "freetunes-following";

export interface FreeTunesRadioChannel {
  id: FreeTunesChannelId;
  name: string;
  description: string;
  onlyFollowing: boolean;
}

export const FREETUNES_RADIO_CHANNELS: readonly FreeTunesRadioChannel[] = [
  {
    id: "freetunes-mix",
    name: "FreeTunes Mix",
    description: "Same track, same second for everyone across listed FreeTunes releases on Freenet.",
    onlyFollowing: false,
  },
  {
    id: "freetunes-following",
    name: "Following Artists",
    description: "Clock-synced FreeTunes radio from artists you follow.",
    onlyFollowing: true,
  },
];

export interface RadioPlaylistTrack {
  key: string;
  releaseId: string;
  params: string;
  trackIndex: number;
  title: string;
  artist: string;
  releaseTitle: string;
  owner: string;
  coverId?: string;
  durationMs: number;
  chunks: string[];
}

/** Deterministic shuffle (mulberry32 seeded from `seedText`), sorted by `key` first so every listener gets the same order. */
export function shuffleRadioTracks<T extends { key: string }>(tracks: readonly T[], seedText: string): T[] {
  let seed = 0;
  for (const c of seedText) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) | 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const a = [...tracks].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Build a deterministic, shuffled track list for `channelId` from directory items and loaded release metadata. */
export function buildFreeTunesRadioPlaylist(
  items: readonly FtReleaseItem[],
  releasesById: ReadonlyMap<string, FtRelease | null>,
  channelId: string,
): RadioPlaylistTrack[] {
  const tracks: RadioPlaylistTrack[] = [];
  for (const item of items) {
    const rel = releasesById.get(item.id);
    if (!rel?.tracks.length) continue;
    for (let idx = 0; idx < rel.tracks.length; idx++) {
      const tr = rel.tracks[idx];
      if (!tr.chunks.length || !(tr.ms > 0)) continue;
      tracks.push({
        key: `${item.id}:${idx}`,
        releaseId: item.id,
        params: item.params,
        trackIndex: idx,
        title: tr.title || "Untitled",
        artist: rel.artist || item.artist || "Unknown artist",
        releaseTitle: rel.title || item.title || "Untitled",
        owner: item.owner,
        coverId: rel.cover || item.cover,
        durationMs: tr.ms,
        chunks: tr.chunks,
      });
    }
  }
  return shuffleRadioTracks(tracks, channelId);
}

/** Pick the track and second offset currently on air at `nowMs` (`Date.now()`). */
export function onAirRadioTrack(
  playlist: readonly RadioPlaylistTrack[],
  nowMs = Date.now(),
): { index: number; offsetSec: number; track: RadioPlaylistTrack } | null {
  if (!playlist.length) return null;
  const totalSec = playlist.reduce((s, t) => s + t.durationMs / 1000, 0);
  if (!(totalSec > 0)) return null;
  let pos = (((nowMs / 1000) % totalSec) + totalSec) % totalSec;
  for (let i = 0; i < playlist.length; i++) {
    const durSec = playlist[i].durationMs / 1000;
    if (pos < durSec) return { index: i, offsetSec: pos, track: playlist[i] };
    pos -= durSec;
  }
  return { index: 0, offsetSec: 0, track: playlist[0] };
}

/** Load and shuffle a FreeTunes radio channel's playlist from Freenet with bounded concurrency. */
export async function loadFreeTunesRadioPlaylist(
  channel: FreeTunesRadioChannel,
  opts: {
    loadDirectory: () => Promise<FtReleaseItem[]>;
    loadRelease: (id: string) => Promise<FtRelease | null>;
    following?: Set<string>;
    hiddenAuthors?: Set<string>;
    reportedTargets?: Set<string>;
    myPubkey?: string;
    concurrency?: number;
  },
): Promise<RadioPlaylistTrack[]> {
  const dir = await opts.loadDirectory();
  const filtered = filterFreetunesReleases(dir, {
    onlyFollowing: channel.onlyFollowing,
    following: opts.following,
    hiddenAuthors: opts.hiddenAuthors,
    reportedTargets: opts.reportedTargets,
    myPubkey: opts.myPubkey,
  });
  if (!filtered.length) return [];

  const releasesById = new Map<string, FtRelease | null>();
  const concurrency = Math.max(1, opts.concurrency ?? 6);
  let cursor = 0;
  const worker = async () => {
    while (cursor < filtered.length) {
      const item = filtered[cursor++];
      const rel = await opts.loadRelease(item.id).catch(() => null);
      releasesById.set(item.id, rel);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, filtered.length) }, worker));
  return buildFreeTunesRadioPlaylist(filtered, releasesById, channel.id);
}
