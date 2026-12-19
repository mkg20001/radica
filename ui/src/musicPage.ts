// SoundCloud-style FreeTunes Stream (#music-modal) & Persistent Global Mini-Player (#global-audio-player) — TASK-008.
import { escapeHtml as esc } from "./html.ts";
import {
  createAudioQueueState,
  enqueueInQueue,
  filterFreetunesReleases,
  formatAudioTime,
  nextQueueIndex,
  playInQueue,
  prevQueueIndex,
  type AudioQueueState,
  type AudioQueueTrack,
} from "./audioPlayer.ts";
import {
  freetunesReleaseHref,
  loadCachedRelease,
  loadCoverUrl,
  streamFreetunesTrack,
  type FtRelease,
  type FtReleaseItem,
  type FtTrack,
} from "./freetunes.ts";
import {
  loadFreeTunesRadioPlaylist,
  onAirRadioTrack,
  type FreeTunesChannelId,
  type FreeTunesRadioChannel,
  type RadioPlaylistTrack,
} from "./freetunesRadio.ts";
import { analyzeTextContent, maskProfanity } from "./moderation.ts";
import { defaultNodeOrigin } from "./orto.ts";
import { withBusy } from "./busy.ts";
import { confirmDialog } from "./dialogs.ts";
import { fractionAt, pseudoPeaks, wavePath } from "./waveform.ts";
import { clampAt, formatAt, layoutAvatars, parseAt } from "./waveComments.ts";

/** A folded timed comment (`foldTrackComments` output, TASK-082); `at` (ms) missing = untimed. */
export interface WaveComment { key: string; author: string; id: string; track: string; at?: number; text: string; ts: number }
export type TrackCommentsResult = Map<string, WaveComment[]> | Record<string, WaveComment[]> | WaveComment[];

const AVATAR_PX = 22;

export interface MusicPageDeps {
  loadDirectory: () => Promise<FtReleaseItem[]>;
  getRawContract: (id: string) => Promise<Uint8Array | null>;
  getMyPubkey: () => string;
  getHiddenAuthors: () => Set<string>;
  getReportedTargets?: () => Set<string>;
  getFollowing: () => Set<string>;
  shouldMaskBadWords: () => boolean;
  openUserWall: (pubkey: string) => void;
  toggleFollow: (pubkey: string) => Promise<boolean>;
  shareReleaseToFeed: (release: FtReleaseItem) => void;
  reportRelease?: (owner: string, releaseId: string, title: string) => Promise<void> | void;
  hideAuthor: (pubkey: string) => void;
  requireIdentity: (action: string) => boolean;
  getAuthorName: (pubkey: string) => string;
  getAuthorAvatar: (pubkey: string) => string;
  getAiHeld: () => Set<string>;
  trackComments: (releaseId: string, params: string) => TrackCommentsResult;
  refreshTrackComments: (releaseId: string, params: string) => Promise<unknown>;
  postTrackComment: (releaseId: string, params: string, track: string, at: number | undefined, text: string) => Promise<unknown>;
  removeTrackComment: (releaseId: string, params: string, target: string) => Promise<unknown>;
  reportComment: (author: string, id: string, label: string) => Promise<void> | void;
  showToast: (msg: string, isError?: boolean) => void;
  closeModal: () => void;
}

export function createMusicPage(deps: MusicPageDeps) {
  const modal = document.getElementById("music-modal") as HTMLElement | null;
  const countPill = document.getElementById("music-count-pill") as HTMLElement | null;
  const closeBtn = document.getElementById("music-close-btn") as HTMLButtonElement | null;
  const refreshBtn = document.getElementById("music-refresh-btn") as HTMLButtonElement | null;
  const searchInput = document.getElementById("music-search-input") as HTMLInputElement | null;
  const tabsEl = document.getElementById("music-filter-tabs") as HTMLElement | null;
  const listEl = document.getElementById("music-releases-list") as HTMLElement | null;
  const releaseLink = document.getElementById("music-release-link") as HTMLAnchorElement | null;
  if (releaseLink) releaseLink.href = freetunesReleaseHref(""); // no params: FreeTunes' home, where artists publish

  // Global Persistent Mini-Player elements
  const playerBar = document.getElementById("global-audio-player") as HTMLElement | null;
  const audioEl = document.getElementById("global-audio-el") as HTMLAudioElement | null;
  const coverEl = document.getElementById("gap-cover") as HTMLElement | null;
  const titleEl = document.getElementById("gap-title") as HTMLElement | null;
  const artistEl = document.getElementById("gap-artist") as HTMLElement | null;
  const playBtn = document.getElementById("gap-play-btn") as HTMLButtonElement | null;
  const prevBtn = document.getElementById("gap-prev-btn") as HTMLButtonElement | null;
  const nextBtn = document.getElementById("gap-next-btn") as HTMLButtonElement | null;
  const seekInput = document.getElementById("gap-seek") as HTMLInputElement | null;
  const timeEl = document.getElementById("gap-time") as HTMLElement | null;
  const volInput = document.getElementById("gap-volume") as HTMLInputElement | null;
  const queuePill = document.getElementById("gap-queue-pill") as HTMLElement | null;
  const closePlayerBtn = document.getElementById("gap-close-btn") as HTMLButtonElement | null;

  let directoryItems: FtReleaseItem[] = [];
  let onlyFollowing = false;
  let loadedDir = false;
  let state: AudioQueueState = createAudioQueueState();
  let playGen = 0;
  let isSeeking = false;
  let streamProgressText = "";

  const cleanText = (t: string) => (deps.shouldMaskBadWords() ? maskProfanity(t) : t);

  function effectiveDuration(): number {
    if (audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
      return audioEl.duration;
    }
    const track = state.queue[state.currentIndex];
    return track?.durationMs ? track.durationMs / 1000 : 0;
  }

  function syncTrackRows() {
    if (!listEl) return;
    const cur = state.queue[state.currentIndex];
    const isPlaying = Boolean(audioEl && !audioEl.paused);
    listEl.querySelectorAll<HTMLElement>(".music-track-row").forEach((row) => {
      const rid = row.dataset.releaseId;
      const idx = Number(row.dataset.idx);
      const active = Boolean(cur && cur.releaseId === rid && cur.trackIndex === idx);
      row.classList.toggle("is-active", active);
      if (active) {
        const it = directoryItems.find((r) => r.id === rid);
        if (it) ensureComments(it); // lazy: the first play of a track of a release loads its comments
      } else {
        row.querySelector<HTMLElement>(".music-wave")?.style.setProperty("--p", "0%");
      }
      const btn = row.querySelector<HTMLButtonElement>(".music-play-track-btn");
      if (btn) {
        btn.textContent = active && isPlaying ? "❚❚" : "▶";
        btn.setAttribute("aria-label", active && isPlaying ? "Pause" : "Play");
      }
    });
    syncWave();
  }

  /** Move the played part of the active row's waveform. */
  function syncWave() {
    const w = listEl?.querySelector<HTMLElement>(".music-track-row.is-active .music-wave");
    if (!w || !audioEl) return;
    const dur = effectiveDuration();
    const f = dur > 0 ? Math.min(1, Math.max(0, audioEl.currentTime / dur)) : 0;
    w.style.setProperty("--p", `${f * 100}%`);
    w.setAttribute("aria-valuenow", String(Math.round(f * 100)));
    w.setAttribute("aria-valuetext", formatAt(audioEl.currentTime * 1000));
  }

  function seekAbs(target: number) {
    const dur = effectiveDuration();
    if (!audioEl || dur <= 0) return;
    target = Math.max(0, target);
    if (audioEl.seekable.length > 0) {
      const maxSeek = audioEl.seekable.end(audioEl.seekable.length - 1);
      if (Number.isFinite(maxSeek) && target > maxSeek) target = maxSeek;
    }
    audioEl.currentTime = target;
    if (timeEl) timeEl.textContent = `${formatAudioTime(target)} / ${formatAudioTime(dur)}`;
    syncWave();
  }

  function syncPlayerBar() {
    if (!playerBar || !audioEl) return;
    const track = state.queue[state.currentIndex];
    if (!track) {
      playerBar.style.display = "none";
      document.body.classList.remove("has-global-audio-player");
      syncTrackRows();
      return;
    }
    playerBar.style.display = "flex";
    document.body.classList.add("has-global-audio-player");
    if (titleEl) titleEl.textContent = cleanText(track.title);
    if (artistEl) artistEl.textContent = cleanText(`${track.artist} · ${track.releaseTitle}`);
    if (playBtn) playBtn.textContent = audioEl.paused ? "▶" : "❚❚";
    if (prevBtn) prevBtn.disabled = state.currentIndex <= 0;
    if (nextBtn) nextBtn.disabled = nextQueueIndex(state) === -1;
    if (queuePill) queuePill.textContent = `${state.currentIndex + 1}/${state.queue.length}`;
    // a live station has no queue position, no seek and no length
    const isLive = Boolean(track.live || track.isRadio);
    for (const el of [prevBtn, nextBtn, queuePill]) if (el) el.hidden = isLive;
    if (seekInput) seekInput.disabled = isLive;
    if (timeEl) {
      timeEl.classList.toggle("gap-live", isLive);
      if (isLive) timeEl.textContent = "LIVE";
    }
    if (coverEl) {
      coverEl.innerHTML = "♪";
      if (track.coverId) {
        void loadCoverUrl(track.coverId, deps.getRawContract).then((url) => {
          if (url && state.queue[state.currentIndex]?.coverId === track.coverId) {
            coverEl.innerHTML = `<img src="${esc(url)}" alt="" />`;
          }
        });
      }
    }
    syncTrackRows();
  }

  async function startCurrentTrack() {
    if (!audioEl) return;
    const track = state.queue[state.currentIndex];
    if (!track) return;
    const gen = ++playGen;
    if (audioEl.src.startsWith("blob:")) URL.revokeObjectURL(audioEl.src);
    audioEl.pause();
    audioEl.srcObject = null;
    audioEl.removeAttribute("src");
    audioEl.load();
    if (seekInput) seekInput.value = "0";
    if (live && track.releaseId !== `spore:${live.room}`) endLive();
    if (!track.isRadio) clearLiveRadio();
    streamProgressText = "Loading…";
    syncPlayerBar();
    if (timeEl) timeEl.textContent = streamProgressText;

    // Pause any inline feed FreeTunes players
    document.querySelectorAll<HTMLAudioElement>(".ft-card audio, .ft-profile-card audio, #cm-shared-audio").forEach((a) => {
      a.pause();
    });

    if (track.live) {
      streamProgressText = "";
      audioEl.srcObject = track.live;
      syncPlayerBar();
      void audioEl.play().catch(() => {});
      return;
    }

    try {
      await streamFreetunesTrack(
        audioEl,
        track.chunks,
        deps.getRawContract,
        (d, n) => {
          if (gen !== playGen) return;
          streamProgressText = track.isRadio
            ? (d < n ? `Syncing ${d}/${n}` : "")
            : (d < n ? `Loading ${d}/${n}` : "");
          if (timeEl && d < n && audioEl.paused) {
            timeEl.textContent = streamProgressText;
          }
        },
        () => gen === playGen,
        track.radioOffsetSec || 0,
      );
      if (gen === playGen) {
        if (liveRadio) liveRadio.fails = 0;
        streamProgressText = "";
        syncPlayerBar();
      }
    } catch {
      if (gen === playGen) {
        streamProgressText = "";
        if (track.isRadio && liveRadio && liveRadio.fails < 3) {
          liveRadio.fails++;
          if (timeEl) timeEl.textContent = "Skipping…";
          const active = liveRadio;
          setTimeout(() => {
            if (gen === playGen && liveRadio === active) void active.tune(true);
          }, 1500);
          return;
        }
        if (track.isRadio) clearLiveRadio();
        deps.showToast("Could not load audio stream from Freenet.", true);
        if (timeEl) timeEl.textContent = "Error";
      }
    }
  }

  // The Spore station playing now (TASK-116): `stop` ends it on the host and frees its audio.
  let live: { room: string; stop: () => void } | null = null;
  function endLive() {
    const l = live;
    live = null;
    l?.stop();
  }

  // Clock-synced FreeTunes radio channel playing now.
  const radioPlaylists = new Map<FreeTunesChannelId, { at: number; tracks: RadioPlaylistTrack[] }>();
  let liveRadio: {
    channel: FreeTunesRadioChannel;
    track: RadioPlaylistTrack;
    fails: number;
    tune: (skipCurrent?: boolean) => Promise<void>;
  } | null = null;
  let onRadioChange: ((state: { channelId: FreeTunesChannelId; track: RadioPlaylistTrack } | null) => void) | undefined;

  function clearLiveRadio() {
    if (!liveRadio) return;
    liveRadio = null;
    onRadioChange?.(null);
  }

  /** Plays a FreeTunes clock-synced radio channel in the player bar (Web, Desktop, Android). */
  async function playRadio(
    channel: FreeTunesRadioChannel,
    onChange?: (state: { channelId: FreeTunesChannelId; track: RadioPlaylistTrack } | null) => void,
  ): Promise<{ ok: true; track: RadioPlaylistTrack } | { ok: false; reason: string }> {
    if (onChange) onRadioChange = onChange;
    const cached = radioPlaylists.get(channel.id);
    const playlist =
      cached && Date.now() - cached.at < 300_000 && cached.tracks.length
        ? cached.tracks
        : await loadFreeTunesRadioPlaylist(channel, {
            loadDirectory: deps.loadDirectory,
            loadRelease: (id) => loadCachedRelease(id, deps.getRawContract),
            following: deps.getFollowing(),
            hiddenAuthors: deps.getHiddenAuthors(),
            reportedTargets: deps.getReportedTargets?.(),
            myPubkey: deps.getMyPubkey(),
          });
    if (!playlist.length) {
      return {
        ok: false,
        reason: channel.onlyFollowing
          ? "No playable FreeTunes tracks from artists you follow yet."
          : "No playable FreeTunes tracks found on Freenet yet.",
      };
    }
    radioPlaylists.set(channel.id, { at: Date.now(), tracks: playlist });

    const tune = async (skipCurrent = false) => {
      const slot = onAirRadioTrack(playlist, Date.now());
      if (!slot) return;
      const chosen = skipCurrent && playlist.length > 1 ? playlist[(slot.index + 1) % playlist.length] : slot.track;
      const offsetSec = skipCurrent && playlist.length > 1 ? 0 : slot.offsetSec;
      const fails = skipCurrent ? (liveRadio?.fails ?? 0) : 0;
      endLive();
      liveRadio = { channel, track: chosen, fails, tune };
      onRadioChange?.({ channelId: channel.id, track: chosen });
      playTrack({
        releaseId: chosen.releaseId,
        params: chosen.params,
        trackIndex: chosen.trackIndex,
        title: chosen.title,
        artist: chosen.artist,
        releaseTitle: channel.name,
        owner: chosen.owner,
        coverId: chosen.coverId,
        durationMs: chosen.durationMs,
        chunks: chosen.chunks,
        isRadio: true,
        radioOffsetSec: offsetSec,
      });
    };

    await tune(false);
    return { ok: true, track: liveRadio!.track };
  }

  function stopRadio(channelId?: FreeTunesChannelId) {
    if (!liveRadio || (channelId && liveRadio.channel.id !== channelId)) return;
    clearLiveRadio();
    const cur = state.queue[state.currentIndex];
    if (cur?.isRadio && audioEl) {
      playGen++;
      audioEl.pause();
      audioEl.removeAttribute("src");
    }
    const queue = state.queue.filter((q) => !q.isRadio);
    state = { ...state, queue, currentIndex: cur && !cur.isRadio ? queue.indexOf(cur) : -1 };
    syncPlayerBar();
  }

  /** Plays a station from `listenInApp` in the player bar; `title` and `dj` come masked. */
  function playLive(s: { room: string; title: string; dj: string; stream: MediaStream; stop: () => void }) {
    endLive();
    clearLiveRadio();
    live = { room: s.room, stop: s.stop };
    playTrack({ releaseId: `spore:${s.room}`, trackIndex: 0, params: "", title: s.title, artist: s.dj, releaseTitle: "Spore Radio", durationMs: 0, chunks: [], live: s.stream });
  }

  /** Stops the playing station (only if it is `room`, when given) and drops it from the queue. */
  function stopLive(room?: string, offAir = false) {
    if (!live || (room && live.room !== room)) return;
    endLive();
    const cur = state.queue[state.currentIndex];
    if (cur?.live && audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
    }
    const queue = state.queue.filter((q) => !q.live);
    state = { ...state, queue, currentIndex: cur && !cur.live ? queue.indexOf(cur) : -1 };
    syncPlayerBar();
    if (offAir) deps.showToast("The station is off air.");
  }

  function playTrack(track: AudioQueueTrack) {
    state = playInQueue(state, track);
    void startCurrentTrack();
  }

  function queueTrack(track: AudioQueueTrack) {
    const wasEmpty = state.queue.length === 0;
    state = enqueueInQueue(state, track);
    syncPlayerBar();
    deps.showToast(`Added "${track.title}" to queue.`);
    if (wasEmpty) void startCurrentTrack();
  }

  function toQueueTrack(item: FtReleaseItem, rel: FtRelease, idx: number): AudioQueueTrack {
    const tr = rel.tracks[idx];
    return {
      releaseId: item.id,
      params: item.params,
      trackIndex: idx,
      title: tr.title,
      artist: rel.artist || item.artist,
      releaseTitle: rel.title || item.title,
      owner: item.owner,
      coverId: rel.cover || item.cover,
      durationMs: tr.ms,
      chunks: tr.chunks,
    };
  }

  function playOrToggle(item: FtReleaseItem, rel: FtRelease, idx: number) {
    if (!rel.tracks[idx]) return;
    const cur = state.queue[state.currentIndex];
    if (cur && cur.releaseId === item.id && cur.trackIndex === idx && audioEl && audioEl.src) {
      if (audioEl.paused) void audioEl.play().catch(() => {});
      else audioEl.pause();
      return;
    }
    playTrack(toQueueTrack(item, rel, idx));
  }

  // ---- Timed comments under the waveform (TASK-082) ----
  interface RowCtx {
    item: FtReleaseItem;
    rel: FtRelease;
    idx: number;
    track: string;
    list: WaveComment[];
    clusters: { leftPct: number; ids: string[] }[];
  }
  const rowCtx = new WeakMap<HTMLElement, RowCtx>();
  const loadedComments = new Set<string>();
  let pop: { el: HTMLElement; btn: HTMLElement; sticky: boolean; timer: number } | null = null;

  const ownerOf = (item: FtReleaseItem) => item.params.slice(0, 64).toLowerCase();

  /** Moderation layer 2: hidden authors, reported/removed and AI-held comments drop out; my own stay. */
  function commentsFor(item: FtReleaseItem, track: string): WaveComment[] {
    let all: WaveComment[] | undefined;
    try {
      const r = deps.trackComments(item.id, item.params);
      all = r instanceof Map ? r.get(track) : Array.isArray(r) ? r.filter((c) => c.track === track) : r[track];
    } catch {
      all = undefined;
    }
    const me = deps.getMyPubkey();
    const hidden = deps.getHiddenAuthors();
    const reported = deps.getReportedTargets?.();
    const held = deps.getAiHeld();
    return (all || []).filter((c) => {
      if (c.author === me) return true;
      const t = `${c.author}:${c.id}`;
      return !hidden.has(c.author) && !reported?.has(t) && !held.has(t);
    });
  }

  function commentHtml(c: WaveComment, ctx: RowCtx): string {
    const me = deps.getMyPubkey();
    const mine = c.author === me;
    const act = (a: string, label: string, aria: string) =>
      `<button type="button" class="btn-secondary btn-sm" data-act="${a}" data-key="${esc(c.key)}" aria-label="${aria}">${label}</button>`;
    return (
      `<div class="music-cmt-item">` +
        `<div class="music-cmt-head">` +
          `<img src="${esc(deps.getAuthorAvatar(c.author))}" alt="" loading="lazy" />` +
          `<span class="music-cmt-name">${esc(cleanText(deps.getAuthorName(c.author)))}</span>` +
          (c.at !== undefined
            ? `<button type="button" class="music-cmt-at" data-act="seek" data-key="${esc(c.key)}" aria-label="Go to ${formatAt(c.at)}">${formatAt(c.at)}</button>`
            : "") +
        `</div>` +
        `<div class="music-cmt-text">${esc(cleanText(c.text))}</div>` +
        `<div class="music-cmt-actions">` +
          (mine ? "" : act("report", "🚩 Report", "Report this comment") + act("hide", "🚫 Hide author", "Hide this comment's author")) +
          (mine || (me && me === ownerOf(ctx.item)) ? act("remove", "Remove", "Remove this comment") : "") +
        `</div>` +
      `</div>`
    );
  }

  function closePop() {
    if (!pop) return;
    clearTimeout(pop.timer);
    pop.el.remove();
    pop = null;
  }

  function schedulePopClose() {
    const p = pop;
    if (!p || p.sticky) return;
    clearTimeout(p.timer);
    p.timer = window.setTimeout(() => {
      if (pop === p) closePop();
    }, 250);
  }

  function openPop(row: HTMLElement, btn: HTMLElement, ci: number, sticky: boolean) {
    const ctx = rowCtx.get(row);
    const cl = ctx?.clusters[ci];
    if (!ctx || !cl) return;
    if (pop && pop.btn === btn) {
      clearTimeout(pop.timer);
      pop.sticky ||= sticky;
      return;
    }
    closePop();
    const byKey = new Map(ctx.list.map((c) => [c.key, c]));
    const el = document.createElement("div");
    el.className = "music-cmt-pop";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Comments");
    el.innerHTML = cl.ids
      .map((k) => byKey.get(k))
      .filter((c): c is WaveComment => Boolean(c))
      .map((c) => commentHtml(c, ctx))
      .join("");
    bindCommentActions(el, row);
    const wrap = row.querySelector<HTMLElement>(".music-wave-wrap");
    if (!wrap) return;
    wrap.appendChild(el);
    const wr = wrap.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(wr.width - el.offsetWidth, br.left - wr.left + br.width / 2 - el.offsetWidth / 2))}px`;
    const p = { el, btn, sticky, timer: 0 };
    pop = p;
    el.addEventListener("pointerenter", () => clearTimeout(p.timer));
    el.addEventListener("pointerleave", schedulePopClose);
    el.addEventListener("focusout", (e) => {
      const to = e.relatedTarget as Node | null;
      if (pop === p && !el.contains(to) && !btn.contains(to)) closePop();
    });
  }

  function renderRow(row: HTMLElement) {
    const ctx = rowCtx.get(row);
    if (!ctx) return;
    closePop();
    ctx.list = commentsFor(ctx.item, ctx.track);
    const durMs = ctx.rel.tracks[ctx.idx]?.ms || (row.classList.contains("is-active") ? effectiveDuration() * 1000 : 0);
    const lane = row.querySelector<HTMLElement>(".music-cmt-lane");
    const byKey = new Map(ctx.list.map((c) => [c.key, c]));
    const timed = ctx.list.filter((c) => typeof c.at === "number");
    ctx.clusters =
      lane && durMs > 0 && timed.length
        ? layoutAvatars(timed.map((c) => ({ id: c.key, at: c.at as number })), durMs, lane.clientWidth || 300, AVATAR_PX)
        : [];
    if (lane) {
      lane.innerHTML = ctx.clusters
        .map((cl, i) => {
          const first = byKey.get(cl.ids[0]);
          if (!first) return "";
          const n = cl.ids.length;
          const label = n > 1 ? `${n} comments at ${formatAt(first.at ?? 0)}` : `Comment by ${deps.getAuthorName(first.author)} at ${formatAt(first.at ?? 0)}`;
          return (
            `<div class="music-cmt-cluster" style="left:${cl.leftPct}%">` +
              `<button type="button" class="music-cmt-av" data-ci="${i}" aria-haspopup="dialog" aria-label="${esc(cleanText(label))}">` +
                `<img src="${esc(deps.getAuthorAvatar(first.author))}" alt="" />` +
                (n > 1 ? `<span class="music-cmt-count" aria-hidden="true">${n}</span>` : "") +
              `</button>` +
            `</div>`
          );
        })
        .join("");
      lane.querySelectorAll<HTMLButtonElement>(".music-cmt-av").forEach((btn) => {
        const ci = Number(btn.dataset.ci);
        btn.addEventListener("pointerenter", (e) => {
          if (e.pointerType === "mouse") openPop(row, btn, ci, false);
        });
        btn.addEventListener("pointerleave", schedulePopClose);
        btn.addEventListener("focus", () => {
          if (btn.matches(":focus-visible")) openPop(row, btn, ci, true);
        });
        btn.addEventListener("focusout", (e) => {
          if (pop?.btn === btn && !pop.el.contains(e.relatedTarget as Node | null)) closePop();
        });
        btn.addEventListener("click", () => {
          if (pop?.btn === btn && pop.sticky) closePop();
          else openPop(row, btn, ci, true);
        });
      });
    }
    const toggle = row.querySelector<HTMLElement>(".music-cmt-toggle");
    if (toggle) {
      toggle.textContent = ctx.list.length ? `💬 ${ctx.list.length}` : "💬";
      toggle.setAttribute("aria-label", `Comments (${ctx.list.length})`);
    }
    const panel = row.querySelector<HTMLElement>(".music-cmt-panel");
    if (panel) {
      const ordered = [...ctx.list].sort((a, b) => a.ts - b.ts || (a.key < b.key ? -1 : 1));
      panel.innerHTML = ordered.length
        ? ordered.map((c) => commentHtml(c, ctx)).join("")
        : `<div class="music-cmt-empty">No comments yet.</div>`;
      bindCommentActions(panel, row);
    }
  }

  function renderAllComments(releaseId?: string) {
    listEl?.querySelectorAll<HTMLElement>(".music-track-row").forEach((row) => {
      if (!releaseId || row.dataset.releaseId === releaseId) renderRow(row);
    });
  }

  function ensureComments(item: FtReleaseItem) {
    if (loadedComments.has(item.id)) return;
    loadedComments.add(item.id);
    deps.refreshTrackComments(item.id, item.params).then(
      () => renderAllComments(item.id),
      () => loadedComments.delete(item.id), // a failed load may be retried; an empty log is not a failure
    );
  }

  function bindCommentActions(container: HTMLElement, row: HTMLElement) {
    container.onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
      const ctx = rowCtx.get(row);
      const c = ctx?.list.find((x) => x.key === b?.dataset.key);
      if (b && ctx && c) void commentAction(b, b.dataset.act || "", c, ctx, row);
    };
  }

  async function commentAction(b: HTMLButtonElement, act: string, c: WaveComment, ctx: RowCtx, row: HTMLElement) {
    try {
      if (act === "seek") {
        if (row.classList.contains("is-active")) seekAbs((c.at || 0) / 1000);
        else playOrToggle(ctx.item, ctx.rel, ctx.idx);
      } else if (act === "hide") {
        deps.hideAuthor(c.author);
        renderAllComments();
      } else if (act === "report") {
        await deps.reportComment(c.author, c.id, c.text.slice(0, 40));
        renderAllComments();
      } else if (act === "remove") {
        await withBusy(b, "Removing…", () => deps.removeTrackComment(ctx.item.id, ctx.item.params, `${c.author}:${c.id}`));
        renderRow(row);
      }
    } catch (err: any) {
      deps.showToast(`Could not ${act} the comment: ${err?.message || err}`, true);
    }
  }

  function bindRow(row: HTMLElement, ctx: RowCtx) {
    rowCtx.set(row, ctx);
    renderRow(row);
    const active = () => row.classList.contains("is-active");

    // Waveform: drag or arrow keys seek the active track; on another track a click or Enter starts it.
    const wave = row.querySelector<HTMLElement>(".music-wave")!;
    let dragging = false;
    const seekFrom = (e: PointerEvent) => {
      const r = wave.getBoundingClientRect();
      seekAbs(fractionAt(e.clientX, r.left, r.width) * effectiveDuration());
    };
    wave.addEventListener("pointerdown", (e) => {
      if (!active()) return;
      dragging = true;
      isSeeking = true;
      wave.setPointerCapture(e.pointerId);
      seekFrom(e);
    });
    wave.addEventListener("pointermove", (e) => {
      if (dragging) seekFrom(e);
    });
    const endDrag = () => {
      dragging = false;
      isSeeking = false;
    };
    wave.addEventListener("pointerup", endDrag);
    wave.addEventListener("pointercancel", endDrag);
    wave.addEventListener("click", () => {
      if (!active()) playOrToggle(ctx.item, ctx.rel, ctx.idx);
    });
    wave.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        playOrToggle(ctx.item, ctx.rel, ctx.idx);
        return;
      }
      if (!active() || !audioEl) return;
      const step = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -5 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 5 : 0;
      if (step) seekAbs(audioEl.currentTime + step);
      else if (e.key === "Home") seekAbs(0);
      else if (e.key === "End") seekAbs(effectiveDuration());
      else return;
      e.preventDefault();
    });

    const toggle = row.querySelector<HTMLButtonElement>(".music-cmt-toggle")!;
    const panel = row.querySelector<HTMLElement>(".music-cmt-panel")!;
    toggle.onclick = () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) ensureComments(ctx.item);
    };

    // Composer: the time is set once from the play position when typing starts, then the user may edit it.
    const form = row.querySelector<HTMLFormElement>(".music-cmt-composer")!;
    const timeIn = form.querySelector<HTMLInputElement>(".music-cmt-time")!;
    const textIn = form.querySelector<HTMLInputElement>(".music-cmt-input")!;
    let armed = true;
    timeIn.addEventListener("input", () => (armed = false));
    textIn.addEventListener("input", () => {
      if (!armed || !audioEl) return;
      armed = false;
      timeIn.value = formatAt(audioEl.currentTime * 1000);
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = textIn.value.trim();
      if (!text || !deps.requireIdentity("comment")) return;
      let at: number | undefined;
      if (timeIn.value.trim()) {
        const p = parseAt(timeIn.value.trim());
        if (p === null) {
          deps.showToast("Write the time like 1:23, or leave it empty.", true);
          return;
        }
        const durMs = ctx.rel.tracks[ctx.idx]?.ms || effectiveDuration() * 1000;
        at = durMs > 0 ? clampAt(p, durMs) : p;
      }
      const mod = analyzeTextContent(text);
      if (
        (mod.containsPII || mod.isToxic) &&
        !(await confirmDialog(`Local moderation warning: ${mod.warnings.join(", ") || "flagged content"}. Post anyway?`, { okLabel: "Post anyway" }))
      ) return;
      try {
        await withBusy(form.querySelector<HTMLElement>("button[type=submit]"), "Posting…", () =>
          deps.postTrackComment(ctx.item.id, ctx.item.params, ctx.track, at, text)
        );
        textIn.value = "";
        timeIn.value = "";
        armed = true;
        renderRow(row);
      } catch (err: any) {
        deps.showToast(`Could not post the comment: ${err?.message || err}`, true);
      }
    });
  }

  document.addEventListener("pointerdown", (e) => {
    if (pop && !pop.el.contains(e.target as Node) && !pop.btn.contains(e.target as Node)) closePop();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !pop) return;
    const btn = pop.btn;
    closePop();
    btn.focus();
  });

  function renderReleases() {
    if (!listEl) return;
    const filtered = filterFreetunesReleases(directoryItems, {
      query: searchInput?.value || "",
      following: deps.getFollowing(),
      onlyFollowing,
      hiddenAuthors: deps.getHiddenAuthors(),
      reportedTargets: deps.getReportedTargets?.(),
      myPubkey: deps.getMyPubkey(),
    });

    if (countPill) {
      countPill.textContent = `${filtered.length} ${filtered.length === 1 ? "release" : "releases"}`;
    }

    if (!filtered.length) {
      listEl.innerHTML = `<div class="music-empty">No FreeTunes releases found matching this filter.</div>`;
      return;
    }

    const origin = defaultNodeOrigin();
    const followingSet = deps.getFollowing();
    const myPubkey = deps.getMyPubkey();
    listEl.innerHTML = filtered
      .slice(0, 60)
      .map((item) => {
        const href = freetunesReleaseHref(item.id, item.params, 0, origin);
        const ms = item.ts > 1e12 ? item.ts : item.ts * 1000;
        const dateStr = item.ts ? new Date(ms).toLocaleDateString() : "";
        const isFollowing = followingSet.has(item.owner);
        const canFollow = Boolean(item.owner && item.owner !== myPubkey);
        return (
          `<article class="music-release-card" data-release-id="${esc(item.id)}" data-params="${esc(item.params)}" data-owner="${esc(item.owner)}">` +
            `<div class="music-release-head">` +
              `<div class="music-release-cover" data-cover="${esc(item.cover || "")}">♪</div>` +
              `<div class="music-release-meta">` +
                `<h4 class="music-release-title">${esc(cleanText(item.title))}</h4>` +
                `<div class="music-release-sub">` +
                  `<button type="button" class="music-artist-btn" data-owner="${esc(item.owner)}">${esc(cleanText(item.artist))}</button>` +
                  (dateStr ? `<span class="music-dot">·</span><span>${esc(dateStr)}</span>` : "") +
                `</div>` +
              `</div>` +
              `<div class="music-release-actions">` +
                (canFollow
                  ? `<button type="button" class="btn-secondary btn-sm music-follow-btn ${isFollowing ? "is-following" : ""}" data-owner="${esc(item.owner)}">${isFollowing ? "✓ Following" : "+ Follow"}</button>`
                  : "") +
                `<button type="button" class="btn-secondary btn-sm music-share-btn" data-release-id="${esc(item.id)}">Share</button>` +
                (item.owner && item.owner !== myPubkey && deps.reportRelease
                  ? `<button type="button" class="btn-secondary btn-sm music-report-btn" data-owner="${esc(item.owner)}" data-release-id="${esc(item.id)}" data-title="${esc(item.title)}" title="Report release">🚩</button>`
                  : "") +
                (item.owner && item.owner !== myPubkey
                  ? `<button type="button" class="btn-secondary btn-sm music-hide-btn" data-owner="${esc(item.owner)}" title="Hide artist">🚫</button>`
                  : "") +
                `<a class="btn-secondary btn-sm" href="${esc(href)}" target="_blank" rel="noopener noreferrer">↗</a>` +
              `</div>` +
            `</div>` +
            `<div class="music-tracklist" data-release-id="${esc(item.id)}">` +
              `<div class="music-tracks-loading">Loading tracks…</div>` +
            `</div>` +
          `</article>`
        );
      })
      .join("");

    // Bind card actions
    listEl.querySelectorAll<HTMLButtonElement>(".music-artist-btn").forEach((btn) => {
      btn.onclick = () => {
        const owner = btn.dataset.owner;
        if (owner) deps.openUserWall(owner);
      };
    });

    listEl.querySelectorAll<HTMLButtonElement>(".music-follow-btn").forEach((btn) => {
      btn.onclick = async () => {
        const owner = btn.dataset.owner;
        if (!owner) return;
        btn.disabled = true;
        try {
          const nowFollowing = await deps.toggleFollow(owner);
          if (onlyFollowing && !nowFollowing) {
            renderReleases();
            return;
          }
          listEl.querySelectorAll<HTMLButtonElement>(".music-follow-btn").forEach((b) => {
            if (b.dataset.owner === owner) {
              b.classList.toggle("is-following", nowFollowing);
              b.textContent = nowFollowing ? "✓ Following" : "+ Follow";
            }
          });
        } finally {
          btn.disabled = false;
        }
      };
    });

    listEl.querySelectorAll<HTMLButtonElement>(".music-share-btn").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.releaseId;
        const item = directoryItems.find((r) => r.id === id);
        if (item) deps.shareReleaseToFeed(item);
      };
    });

    listEl.querySelectorAll<HTMLButtonElement>(".music-report-btn").forEach((btn) => {
      btn.onclick = async () => {
        const owner = btn.dataset.owner;
        const releaseId = btn.dataset.releaseId;
        const title = btn.dataset.title || "";
        if (!owner || !releaseId || !deps.reportRelease) return;
        await deps.reportRelease(owner, releaseId, title);
        renderReleases();
      };
    });

    listEl.querySelectorAll<HTMLButtonElement>(".music-hide-btn").forEach((btn) => {
      btn.onclick = () => {
        const owner = btn.dataset.owner;
        if (!owner) return;
        deps.hideAuthor(owner);
        renderReleases();
      };
    });

    // Hydrate covers and SoundCloud-style tracklists asynchronously
    listEl.querySelectorAll<HTMLElement>(".music-release-cover[data-cover]").forEach((covEl) => {
      const cov = covEl.dataset.cover;
      if (!cov) return;
      void loadCoverUrl(cov, deps.getRawContract).then((url) => {
        if (url) covEl.innerHTML = `<img src="${esc(url)}" alt="Cover" loading="lazy" />`;
      });
    });

    listEl.querySelectorAll<HTMLElement>(".music-tracklist[data-release-id]").forEach((tlEl) => {
      const id = tlEl.dataset.releaseId!;
      const item = filtered.find((r) => r.id === id);
      if (!item) return;

      void loadCachedRelease(id, deps.getRawContract).then((rel) => {
        if (!rel || !rel.tracks.length) {
          tlEl.innerHTML = `<div class="music-tracks-loading">Release metadata unavailable on this node yet.</div>`;
          return;
        }
        tlEl.innerHTML = rel.tracks
          .map((tr: FtTrack, idx: number) => {
            const peaks = (tr as FtTrack & { peaks?: string }).peaks || pseudoPeaks(`${id}:${idx}:${tr.title}`);
            const d = wavePath(peaks);
            const svg = (cls: string) => `<svg viewBox="0 0 ${peaks.length} 64" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path class="${cls}" d="${esc(d)}"/></svg>`;
            const dur = formatAudioTime((tr.ms || 0) / 1000);
            return (
              `<div class="music-track-row" data-release-id="${esc(item.id)}" data-idx="${idx}" data-track="${esc(tr.chunks[0] || "")}">` +
                `<div class="music-track-main">` +
                  `<button type="button" class="btn-primary btn-sm music-play-track-btn" data-idx="${idx}" aria-label="Play ${esc(tr.title)}">▶</button>` +
                  `<span class="music-track-title">${idx + 1}. ${esc(cleanText(tr.title))}</span>` +
                  `<span class="music-track-dur">${dur}</span>` +
                  `<button type="button" class="btn-secondary btn-sm music-cmt-toggle" aria-expanded="false" aria-label="Comments">💬</button>` +
                  `<button type="button" class="btn-secondary btn-sm music-queue-track-btn" data-idx="${idx}" title="Add to queue">+ Queue</button>` +
                `</div>` +
                `<div class="music-wave-wrap">` +
                  `<div class="music-wave" role="slider" tabindex="0" aria-label="Seek in ${esc(cleanText(tr.title))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0:00">` +
                    svg("all") + `<div class="done-clip">${svg("done")}</div>` +
                  `</div>` +
                  `<div class="music-cmt-lane"></div>` +
                `</div>` +
                `<form class="music-cmt-composer" autocomplete="off">` +
                  `<input type="text" class="composer-input music-cmt-time" inputmode="numeric" placeholder="0:00" maxlength="8" aria-label="Comment at (minutes:seconds); empty for no time" title="Comment at; empty for no time" />` +
                  `<input type="text" class="composer-input music-cmt-input" maxlength="500" placeholder="Comment at the play position…" aria-label="Comment on ${esc(cleanText(tr.title))}" />` +
                  `<button type="submit" class="btn-primary btn-sm">Post</button>` +
                `</form>` +
                `<div class="music-cmt-panel" hidden></div>` +
              `</div>`
            );
          })
          .join("");

        tlEl.querySelectorAll<HTMLElement>(".music-track-row").forEach((row) => {
          const idx = Number(row.dataset.idx) || 0;
          const tr = rel.tracks[idx];
          if (!tr) return;
          row.querySelector<HTMLButtonElement>(".music-play-track-btn")!.onclick = () => playOrToggle(item, rel, idx);
          row.querySelector<HTMLButtonElement>(".music-queue-track-btn")!.onclick = () => queueTrack(toQueueTrack(item, rel, idx));
          bindRow(row, { item, rel, idx, track: tr.chunks[0] || "", list: [], clusters: [] });
        });
        syncTrackRows();
      });
    });
  }

  async function loadAndRender(force = false) {
    if (loadedDir && !force) {
      renderReleases();
      return;
    }
    if (listEl) listEl.innerHTML = `<div class="music-empty">Loading FreeTunes directory from Freenet…</div>`;
    try {
      directoryItems = await deps.loadDirectory();
      loadedDir = true;
    } catch {
      directoryItems = [];
    }
    renderReleases();
  }

  // Wire UI & Persistent Mini-Player events
  closeBtn?.addEventListener("click", () => deps.closeModal());
  refreshBtn?.addEventListener("click", () => void loadAndRender(true));
  searchInput?.addEventListener("input", () => renderReleases());

  tabsEl?.querySelectorAll<HTMLButtonElement>(".music-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      onlyFollowing = btn.dataset.filter === "following";
      tabsEl.querySelectorAll(".music-filter-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
      renderReleases();
    });
  });

  if (audioEl) {
    audioEl.volume = state.volume;
    audioEl.addEventListener("play", () => syncPlayerBar());
    audioEl.addEventListener("pause", () => syncPlayerBar());
    audioEl.addEventListener("timeupdate", () => {
      syncWave();
      if (isSeeking || state.queue[state.currentIndex]?.live || state.queue[state.currentIndex]?.isRadio) return;
      const dur = effectiveDuration();
      if (timeEl) {
        const cur = formatAudioTime(audioEl.currentTime);
        const durStr = dur > 0 ? formatAudioTime(dur) : "0:00";
        timeEl.textContent = streamProgressText ? `${cur} / ${durStr} · ${streamProgressText}` : `${cur} / ${durStr}`;
      }
      if (seekInput && dur > 0) {
        seekInput.value = String(Math.min(1000, Math.round((audioEl.currentTime / dur) * 1000)));
      }
    });
    audioEl.addEventListener("ended", () => {
      const cur = state.queue[state.currentIndex];
      if (cur?.isRadio && liveRadio) {
        void liveRadio.tune();
        return;
      }
      const nextIdx = nextQueueIndex(state);
      if (nextIdx !== -1) {
        state = { ...state, currentIndex: nextIdx };
        void startCurrentTrack();
      } else {
        syncPlayerBar();
      }
    });
  }

  playBtn?.addEventListener("click", () => {
    if (!audioEl) return;
    if (audioEl.paused) void audioEl.play();
    else audioEl.pause();
  });

  prevBtn?.addEventListener("click", () => {
    const prevIdx = prevQueueIndex(state);
    if (prevIdx !== -1) {
      state = { ...state, currentIndex: prevIdx };
      void startCurrentTrack();
    }
  });

  nextBtn?.addEventListener("click", () => {
    const nextIdx = nextQueueIndex(state);
    if (nextIdx !== -1) {
      state = { ...state, currentIndex: nextIdx };
      void startCurrentTrack();
    }
  });

  seekInput?.addEventListener("pointerdown", () => {
    isSeeking = true;
  });
  seekInput?.addEventListener("pointerup", () => {
    isSeeking = false;
  });
  seekInput?.addEventListener("input", () => {
    const dur = effectiveDuration();
    if (!audioEl || dur <= 0) return;
    seekAbs((Number(seekInput.value) / 1000) * dur);
  });
  seekInput?.addEventListener("change", () => {
    isSeeking = false;
  });

  volInput?.addEventListener("input", () => {
    const v = Math.max(0, Math.min(1, Number(volInput.value)));
    state = { ...state, volume: v };
    if (audioEl) audioEl.volume = v;
  });

  closePlayerBtn?.addEventListener("click", () => {
    playGen++;
    endLive();
    clearLiveRadio();
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.removeAttribute("src");
    }
    state = createAudioQueueState();
    syncPlayerBar();
  });

  return {
    open: () => {
      if (!modal) return;
      modal.style.display = "flex";
      void loadAndRender(false);
    },
    playTrack,
    queueTrack,
    playLive,
    stopLive,
    playRadio,
    stopRadio,
    getActiveRadio: () => (liveRadio ? { channelId: liveRadio.channel.id, track: liveRadio.track } : null),
  };
}

