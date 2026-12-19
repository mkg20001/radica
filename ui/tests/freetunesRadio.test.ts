import test from "node:test";
import assert from "node:assert/strict";
import {
  FREETUNES_RADIO_CHANNELS,
  buildFreeTunesRadioPlaylist,
  loadFreeTunesRadioPlaylist,
  onAirRadioTrack,
  shuffleRadioTracks,
  type RadioPlaylistTrack,
} from "../src/freetunesRadio.ts";
import type { FtRelease, FtReleaseItem } from "../src/freetunes.ts";

const item = (id: string, owner = "alice", title = "Album", artist = "Artist"): FtReleaseItem => ({
  id,
  params: owner.padEnd(96, "0"),
  owner,
  title,
  artist,
  ts: 1000,
});

const rel = (title: string, artist: string, tracks: FtRelease["tracks"], cover?: string): FtRelease => ({
  title,
  artist,
  cover,
  tracks,
});

test("shuffleRadioTracks: deterministic per seed and independent of input order", () => {
  const tracks = [
    { key: "r1:0", n: 1 },
    { key: "r1:1", n: 2 },
    { key: "r2:0", n: 3 },
    { key: "r3:0", n: 4 },
    { key: "r4:0", n: 5 },
  ];
  const a = shuffleRadioTracks(tracks, "freetunes-mix");
  const b = shuffleRadioTracks([...tracks].reverse(), "freetunes-mix");
  assert.deepEqual(a, b);
  assert.equal(a.length, tracks.length);
  const c = shuffleRadioTracks(tracks, "freetunes-following");
  assert.notDeepEqual(a.map((t) => t.key), c.map((t) => t.key));
});

test("buildFreeTunesRadioPlaylist: skips missing releases, empty chunks, and non-positive durations", () => {
  const items = [item("relA"), item("relB"), item("relMissing")];
  const map = new Map<string, FtRelease | null>([
    [
      "relA",
      rel(
        "Album A",
        "Ada",
        [
          { title: "One", chunks: ["c1"], ms: 120_000 },
          { title: "Empty", chunks: [], ms: 60_000 },
          { title: "Zero", chunks: ["c2"], ms: 0 },
        ],
        "covA",
      ),
    ],
    ["relB", rel("Album B", "Bob", [{ title: "Two", chunks: ["c3", "c4"], ms: 180_000 }])],
    ["relMissing", null],
  ]);

  const pl = buildFreeTunesRadioPlaylist(items, map, "freetunes-mix");
  assert.equal(pl.length, 2);
  assert.deepEqual(
    pl.map((t) => t.key).sort(),
    ["relA:0", "relB:0"],
  );
  const trackA = pl.find((t) => t.key === "relA:0")!;
  assert.equal(trackA.coverId, "covA");
  assert.equal(trackA.releaseTitle, "Album A");
  assert.equal(trackA.artist, "Ada");
});

test("onAirRadioTrack: computes clock-synced track and second offset", () => {
  const track = (key: string, durationMs: number): RadioPlaylistTrack => ({
    key,
    releaseId: key,
    params: "p",
    trackIndex: 0,
    title: key,
    artist: "DJ",
    releaseTitle: "LP",
    owner: "alice",
    durationMs,
    chunks: ["c"],
  });
  assert.equal(onAirRadioTrack([], 10_000), null);
  const pl = [track("a", 60_000), track("b", 120_000)]; // total 180 s

  const s0 = onAirRadioTrack(pl, 0)!;
  assert.equal(s0.index, 0);
  assert.equal(s0.offsetSec, 0);

  const s1 = onAirRadioTrack(pl, 45_000)!;
  assert.equal(s1.index, 0);
  assert.equal(s1.offsetSec, 45);

  const s2 = onAirRadioTrack(pl, 75_000)!;
  assert.equal(s2.index, 1);
  assert.equal(s2.offsetSec, 15);

  // wraps modulo 180 s
  const s3 = onAirRadioTrack(pl, 180_000 + 75_000)!;
  assert.equal(s3.index, 1);
  assert.equal(s3.offsetSec, 15);
});

test("loadFreeTunesRadioPlaylist: filters hidden/reported/following and handles failed release fetches", async () => {
  const dir = [item("r1", "alice"), item("r2", "bob"), item("r3", "carol"), item("r4", "alice")];
  const releases: Record<string, FtRelease | null> = {
    r1: rel("A1", "Alice", [{ title: "T1", chunks: ["c1"], ms: 30_000 }]),
    r2: rel("B1", "Bob", [{ title: "T2", chunks: ["c2"], ms: 40_000 }]),
    r3: rel("C1", "Carol", [{ title: "T3", chunks: ["c3"], ms: 50_000 }]),
  };

  const mix = FREETUNES_RADIO_CHANNELS.find((c) => c.id === "freetunes-mix")!;
  const mixPl = await loadFreeTunesRadioPlaylist(mix, {
    loadDirectory: async () => dir,
    loadRelease: async (id) => {
      if (id === "r4") throw new Error("timeout");
      return releases[id] ?? null;
    },
    hiddenAuthors: new Set(["bob"]),
    reportedTargets: new Set(["carol:r3"]),
    myPubkey: "dave",
  });
  assert.deepEqual(
    mixPl.map((t) => t.releaseId),
    ["r1"],
  );

  const fol = FREETUNES_RADIO_CHANNELS.find((c) => c.id === "freetunes-following")!;
  const folPl = await loadFreeTunesRadioPlaylist(fol, {
    loadDirectory: async () => dir,
    loadRelease: async (id) => releases[id] ?? null,
    following: new Set(["carol"]),
  });
  assert.deepEqual(
    folPl.map((t) => t.releaseId),
    ["r3"],
  );
});
