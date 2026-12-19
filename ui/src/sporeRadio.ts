// Spore Radio integration (github.com/scobru/spore) for Radica.
// Detects spore:radio:<roomId> links and renders radio cards whose on-air status is read from Spore's radio contract.
// The contract is unsigned: anyone with the room id can write it, so station text is untrusted.

import { maskText } from "./caption.ts";
import { keyOf } from "./contractKey.ts";
import { escapeHtml as esc } from "./html.ts";
import { opusSink } from "./opusPlayback.ts";
import { onRadioEvent, requestRadio, rtcHost, type RtcRadio } from "./rtcHost.ts";
import { safeStorage } from "./storage.ts";

export const SPORE_REPO = "https://github.com/scobru/spore";
// shortcut: BLAKE3 of spore's src/wasm/radio_contract.wasm, pinned; a rebuilt contract reads "unknown" until bumped.
export const RADIO_CODE_HASH = "7af8146c5a92e797d9cfd23e1ffd8f52d3a987a4f44b91201f1d7525ce7ca3c2";

export const radioInstance = (roomId: string): string => roomInstance(RADIO_CODE_HASH, roomId);

// shortcut: BLAKE3 of spore's src/wasm/lobby_contract.wasm, pinned like RADIO_CODE_HASH; a rebuilt lobby reads empty until bumped.
export const LOBBY_CODE_HASH = "0141ab1245fb026623c77e56e27b7c033953ae8c8ba086874f66fb2908de3cc0";
export const LOBBY_ROOM = "spore-lobby-v1";
export const lobbyInstance = (): string => roomInstance(LOBBY_CODE_HASH, LOBBY_ROOM);
function roomInstance(codeHash: string, room: string): string {
  return keyOf(codeHash, new TextEncoder().encode(room)).encode();
}

/** SporeFM web app (outside Freenet) and its browser listener (`#lp2p:` invite in the fragment). */
export const SPOREFM_URL = "https://sporefm.scobrudot.dev/";
/** Spore's web listener: the `lp2p:` invite goes in the fragment, so nothing about it reaches the server. */
export const SPORE_WEB_LISTEN = `${SPOREFM_URL}listen/#`;

/** A station listed in Spore's lobby (unsigned: every string is untrusted). `peer` is its lobby slot, `room` its radio room. */
export interface PublicStation {
  peer: string;
  room: string;
  station_name: string;
  dj_name: string;
  genre: string;
  ts: number;
}

/** Stations on air in the lobby state, newest first: a `spore:radio:` link and `0 <= now - ts < 120 s` (Spore's liveStations). */
export function parseLobbyStations(bytes: Uint8Array | null, now = Date.now()): PublicStation[] {
  if (!bytes) return [];
  let state: unknown;
  try {
    state = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return [];
  }
  const stations = (state as { stations?: unknown } | null)?.stations;
  if (!stations || typeof stations !== "object" || Array.isArray(stations)) return [];
  const out: PublicStation[] = [];
  for (const [peer, st] of Object.entries(stations as Record<string, unknown>)) {
    if (!st || typeof st !== "object") continue;
    const s = st as Record<string, unknown>;
    const room = sporeRadioLink(str(s.link))?.djKey;
    const ts = typeof s.ts === "number" ? s.ts : NaN;
    if (!room || !(now - ts >= 0 && now - ts < 120_000)) continue;
    out.push({ peer, room, station_name: str(s.station_name), dj_name: str(s.dj_name), genre: str(s.genre), ts });
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/** Report/hold target of a lobby station: what `freenet.reportPost("spore:" + peer, room, ...)` writes. */
export const stationTarget = (peer: string, room: string): string => `spore:${peer}:${room}`;

/** Lobby stations minus locally hidden peers and reported or AI-held targets (`policy.reportedTargets` already holds both). */
export function visibleStations(
  list: PublicStation[],
  opts: { hidden?: Iterable<string>; reported?: Set<string>; held?: Set<string> },
): PublicStation[] {
  const hidden = new Set(opts.hidden ?? []);
  return list.filter((s) => {
    const t = stationTarget(s.peer, s.room);
    return !hidden.has(s.peer) && !opts.reported?.has(t) && !opts.held?.has(t);
  });
}

export const HIDDEN_STATIONS_KEY = "radica_hidden_spore_stations";
const MAX_HIDDEN_STATIONS = 500;

/** Lobby peer ids this reader hid. */
export function hiddenStations(): string[] {
  try {
    const v = JSON.parse(safeStorage.getItem(HIDDEN_STATIONS_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const saveHidden = (list: string[]) => safeStorage.setItem(HIDDEN_STATIONS_KEY, JSON.stringify(list.slice(-MAX_HIDDEN_STATIONS)));
export const hideStation = (peer: string): void => saveHidden([...hiddenStations().filter((p) => p !== peer), peer]);
export const unhideStation = (peer: string): void => saveHidden(hiddenStations().filter((p) => p !== peer));

export interface SporeRadioRef {
  djKey: string;
  stationName?: string;
}

export interface RadioStation {
  station_name: string;
  dj_name: string;
  now_playing: string;
  live: boolean;
  ts: number;
  /** Newest ticketless `lp2p:` invite in the room's signals (Spore's sharedStationInvite), "" when none. */
  invite: string;
}

export type RadioStatus = "online" | "offline" | "unknown";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

// base64 only, so the invite is safe as is in an href fragment
const INVITE_RE = /^lp2p:[A-Za-z0-9+/]+={0,2}$/;
const PEER_RE = /^[1-9A-HJ-NP-Za-km-z]{30,128}$/;
const PRINTABLE_RE = /^[\x20-\x7e]{0,2048}$/;
const field = (v: unknown): string | null => (v === undefined ? "" : typeof v === "string" && PRINTABLE_RE.test(v) ? v : null);

/** A ticketless `lp2p:` invite as the host's `radio` op takes it (the host checks the same rules), or null. */
export function decodeSporeInvite(invite: string): { peer: string; hint: string; stream: string } | null {
  if (!INVITE_RE.test(invite)) return null;
  try {
    const inv = JSON.parse(atob(invite.slice(5)));
    if (!inv || typeof inv !== "object" || inv.ticket !== undefined || typeof inv.peer !== "string" || !PEER_RE.test(inv.peer)) return null;
    const hint = field(inv.hint);
    const stream = field(inv.stream);
    return hint === null || stream === null ? null : { peer: inv.peer, hint, stream };
  } catch {
    return null;
  }
}

function sharedInvite(signals: unknown): string {
  if (!signals || typeof signals !== "object") return "";
  let best = "";
  let bestTs = -Infinity;
  for (const sig of Object.values(signals as Record<string, unknown>)) {
    const offer = str((sig as { offer?: unknown } | null)?.offer).trim();
    const ts = Number((sig as { ts?: unknown } | null)?.ts) || 0;
    if (ts <= bestTs || !decodeSporeInvite(offer)) continue;
    [best, bestTs] = [offer, ts];
  }
  return best;
}

/** The station in a radio room's state, or null when it cannot be read. A state without a station is off air. */
export function parseRadioState(bytes: Uint8Array | null): RadioStation | null {
  if (!bytes) return null;
  try {
    const state = JSON.parse(new TextDecoder().decode(bytes));
    if (!state || typeof state !== "object" || Array.isArray(state)) return null;
    const s = state.station ?? {};
    return {
      station_name: str(s.station_name),
      dj_name: str(s.dj_name),
      now_playing: str(s.now_playing),
      live: s.live === true,
      ts: typeof s.ts === "number" ? s.ts : 0,
      invite: sharedInvite(state.signals),
    };
  } catch {
    return null;
  }
}

// shortcut: compares the broadcaster's clock with the reader's; a skew of 90 s or more reads offline.
export const radioStatus = (station: RadioStation | null | undefined, now = Date.now()): RadioStatus =>
  !station ? "unknown" : station.live && Math.abs(now - station.ts) < 90_000 ? "online" : "offline";

/** Regex to detect spore:radio:<key>, spore://radio/<key>, #spore-radio/<key>, #spore-radio=<key> or markdown link [label](spore:radio:<key>) */
const SPORE_RADIO_RE = /(?:spore:radio:|spore:\/\/radio\/|#\/?spore-radio[\/=])([a-zA-Z0-9_-]{3,64})/i;
const SPORE_MD_RE = /\[([^\]]+)\]\((?:spore:radio:|spore:\/\/radio\/|#\/?spore-radio[\/=])([a-zA-Z0-9_-]{3,64})\)/i;

export function sporeRadioLink(caption: string): SporeRadioRef | null {
  if (!caption) return null;
  const md = SPORE_MD_RE.exec(caption);
  if (md) return { djKey: md[2], stationName: md[1].replace(/^📻\s*/, "") };
  const uri = SPORE_RADIO_RE.exec(caption);
  return uri ? { djKey: uri[1] } : null;
}

// Last read of each room, by exact room id (the contract key is case-sensitive).
const rooms = new Map<string, { at: number; station: RadioStation | null; read: Promise<void> }>();

const BADGES: Record<RadioStatus, [cls: string, html: string]> = {
  online: ["spore-radio-live-badge", `<span class="spore-radio-pulse"></span>🔴 LIVE NOW`],
  offline: ["spore-radio-offline-badge", "⚪ OFFLINE"],
  unknown: ["spore-radio-offline-badge", "⚪ STATUS UNKNOWN"],
};

const shortId = (id: string): string => (id.length > 12 ? `${id.slice(0, 8)}...` : id);
const djText = (id: string, s?: RadioStation | null): string => `@${s?.dj_name ? maskText(s.dj_name) : shortId(id)}`;
const nowText = (s?: RadioStation | null): string => maskText(s?.now_playing || "Continuous P2P Audio Stream");

/** Render a Spore Radio Card in feeds, chat, communities and profiles */
export function sporeRadioCard(caption: string): string {
  const ref = sporeRadioLink(caption);
  if (!ref) return "";

  const station = rooms.get(ref.djKey)?.station;
  const status = radioStatus(station);
  const [badgeClass, badgeHtml] = BADGES[status];
  const title = maskText(station?.station_name || ref.stationName || `Spore FM (@${shortId(ref.djKey)})`);
  const sporeUri = `spore:radio:${ref.djKey}`;

  return (
    `<div class="spore-radio-card blog-post-card" data-dj-key="${esc(ref.djKey)}">` +
    `<div class="blog-embed-card spore-radio-embed">` +
    `<div class="blog-embed-head">` +
    `<span class="blog-badge spore-radio-badge">&#x1F4FB; Spore Radio</span>` +
    `<span class="${badgeClass}" data-status="${status}">${badgeHtml}</span>` +
    `<span class="spore-radio-ring-badge">4-Slot Ring Buffer</span>` +
    `</div>` +
    `<div class="spore-radio-body">` +
    `<div class="spore-radio-station-title">${esc(title)}</div>` +
    `<div class="spore-radio-meta">DJ: <b>${esc(djText(ref.djKey, station))}</b> \u00B7 <span class="spore-radio-protocol">Freenet P2P Stream</span></div>` +
    `<div class="spore-radio-now-playing">` +
    `<span class="spore-radio-np-icon">&#x1F3B5;</span> ` +
    `<span class="spore-radio-np-text">${esc(nowText(station))}</span>` +
    `</div>` +
    `</div>` +
    `<div class="spore-radio-footer">` +
    `<a class="btn-primary btn-xs spore-radio-listen-btn" href="${esc(sporeUri)}" target="_blank" rel="noopener noreferrer" title="Tune in via Spore Desktop Client">` +
    `&#x25B6; Tune In on Spore` +
    `</a>` +
    `<button type="button" class="btn-secondary btn-xs spore-radio-app-btn" hidden title="Plays in Radica's Music player through rtc-node: the DJ and relays see your IP address">` +
    `&#x1F3A7; Listen in Radica` +
    `</button>` +
    `<a class="btn-secondary btn-xs spore-radio-web-btn" hidden target="_blank" rel="noopener noreferrer" title="Opens Spore's web listener: the DJ or relay sees your IP address">` +
    `&#x1F3A7; Listen in browser` +
    `</a>` +
    `<a class="btn-secondary btn-xs" href="${esc(SPORE_REPO)}" target="_blank" rel="noopener noreferrer" title="About Spore Client">` +
    `About Spore \u2197` +
    `</a>` +
    `</div>` +
    `</div>` +
    `</div>`
  );
}

/** Reads the rooms of the radio cards under `root` (each at most once per 30 s) and updates those cards in place. */
export async function fillSporeRadio(
  root: ParentNode,
  get: (instance: string) => Promise<Uint8Array | null>,
  clock: () => number = Date.now,
): Promise<void> {
  await Promise.all(
    Array.from(root.querySelectorAll(".spore-radio-card[data-dj-key]"), async (card) => {
      const id = card.getAttribute("data-dj-key")!;
      let room = rooms.get(id);
      if (!room || clock() - room.at >= 30_000) {
        const next = { at: clock(), station: room?.station ?? null, read: Promise.resolve() };
        next.read = Promise.resolve()
          .then(() => get(radioInstance(id)))
          .then(parseRadioState, () => null)
          .then((station) => void (next.station = station));
        rooms.set(id, (room = next));
      }
      await room.read;

      const { station } = room;
      const status = radioStatus(station, clock());
      const badge = card.querySelector("[data-status]");
      // rewritten only on a change, so the live pulse does not restart on every pass
      if (badge && badge.getAttribute("data-status") !== status) {
        [badge.className, badge.innerHTML] = BADGES[status];
        badge.setAttribute("data-status", status);
      }
      const set = (selector: string, text: string) => {
        const el = card.querySelector(selector);
        if (el && el.textContent !== text) el.textContent = text;
      };
      // without a station name the card keeps the one it was rendered with (the link's label)
      if (station?.station_name) set(".spore-radio-station-title", maskText(station.station_name));
      set(".spore-radio-meta b", djText(id, station));
      set(".spore-radio-np-text", nowText(station));
      const web = card.querySelector<HTMLAnchorElement>(".spore-radio-web-btn");
      if (web) {
        const href = status === "online" && station?.invite ? SPORE_WEB_LISTEN + station.invite : "";
        if (href) web.setAttribute("href", href);
        else web.removeAttribute("href");
        web.hidden = !href;
      }
      const app = card.querySelector<HTMLElement>(".spore-radio-app-btn");
      if (app) {
        const invite = inAppListen && status === "online" ? (station?.invite ?? "") : "";
        if (invite) app.setAttribute("data-invite", invite);
        else app.removeAttribute("data-invite");
        app.hidden = !invite;
      }
    }),
  );
}

// Listen in Radica (TASK-116, desktop): the host listens through rtc-node and forwards the Opus packets.
let inAppListen = false;
/** Whether cards offer Listen in Radica: main.ts sets it once, from `hasRadioHost()` and `opusSupported(2)`. */
export const setInAppListen = (on: boolean): void => void (inAppListen = on);

export const RADIO_IN_APP_KEY = "radica_radio_in_app";
/** The reader accepted the IP warning; off by default. */
export const getRadioInApp = (): boolean => safeStorage.getItem(RADIO_IN_APP_KEY) === "1";
export const setRadioInApp = (on: boolean): void => (on ? safeStorage.setItem(RADIO_IN_APP_KEY, "1") : safeStorage.removeItem(RADIO_IN_APP_KEY));

export type InAppListen = { stream: MediaStream; route: RtcRadio["route"]; stop: () => void } | { error: string };

/** Tunes in to `invite` through the host. Call it from the click handler before any await: the AudioContext is made
 *  synchronously, so it may start. `stop()` (idempotent) ends the station and frees the audio. */
export function listenInApp(invite: string): Promise<InAppListen> {
  const decoded = decodeSporeInvite(invite);
  if (!decoded) return Promise.resolve({ error: "This station's invite cannot be used" });
  const ctx = new AudioContext({ sampleRate: 48_000 });
  void ctx.resume().catch(() => {});
  const out = ctx.createMediaStreamDestination();
  let stopped = false;
  let alive: ReturnType<typeof setInterval> | undefined;
  const sink = opusSink(ctx, out, { channels: 2, leadS: 0.25, maxAheadS: 1.0, onError: (e) => console.warn("[Radio] decoder:", e) });
  const off = onRadioEvent((e) => {
    if (e.ev === "radio_audio") for (const p of e.packets) sink.push(p);
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    rtcHost({ v: 1, op: "radio_stop" });
    off();
    clearInterval(alive);
    sink.close();
    void ctx.close().catch(() => {});
  };
  return requestRadio(decoded).then((r) => {
    if (r?.state !== "playing") {
      stop();
      return { error: r?.error || "The app did not start the station" };
    }
    alive = setInterval(() => rtcHost({ v: 1, op: "radio_alive" }), 5_000);
    return { stream: out.stream, route: r.route, stop };
  });
}
