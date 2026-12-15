# TASK-113: Radio section, live Spore stations listed and playable in Radica

## Context & Goal
Radica already renders `spore:radio:<id>` links as cards with live/offline status (`ui/src/sporeRadio.ts`, TASK-085)
and a **Tune In on Spore** button. There is no place that lists the stations on air, and listening needs the Spore app.

Spore (github.com/scobru/spore) publishes live stations in its global lobby contract (`lobby-contract`, room
`spore-lobby-v1`, `stations: peer_id -> PublicStation { station_name, dj_name, genre, link, ts }`; live when `link` is
non-empty and `ts` < 2 min; re-published every 30 s). Audio goes over WebRTC (signalled in the radio contract) or
libp2p (`lp2p:` invite, Opus 20 ms frames through a relay, see spore `src/listen/radio.ts`).

Goal: a **Radio** section listing live Spore stations, each with a link to the Spore app and, where possible, a way to
listen inside Radica.

## Requirements
- REUSE, write no code that already exists (maintainer, 2026-12-15):
  - playback through the Music section's player (`#global-audio-el`, player bar, `musicPage.ts` / `audioPlayer.ts`),
    not a second player;
  - station cards from `sporeRadioCard` / `fillSporeRadio`, contract keys via `keyOf` (`contractKey.ts`);
  - libp2p via the existing `rtcNode.ts` client and the desktop `rtc-node` sidecar; Opus decode as in `callLibp2p.ts`.
- New sidebar entry **Radio**: live stations read (read only) from Spore's lobby contract, pinned code hash like
  `RADIO_CODE_HASH`, refreshed at most every 30 s; stale/off-air stations dropped.
- Each station: **Tune In on Spore** (`spore:radio:` link, existing) and **Listen** in Radica when a listen path exists.
- Listen path: the architect picks the smallest one that works (libp2p on desktop via `rtc-node` is the expected one;
  the web build may only link out). Anything exposing the user's IP is off by default with a warning, as for calls.
- Moderation (AGENTS.md, all 3 layers): lobby is unauthenticated, all station text untrusted: `maskText`/profanity
  masking; local **Hide station** (by `peer_id`) and **Report**; hidden authors' stations dropped where the author is
  known.
- Unit tests for lobby parsing/filtering; `npm test`, `npm run build`.
- Updates entry, Guide section, CHANGELOG, README (Spore ecosystem line), CONTEXT.md (lobby terms).

## Status
🟡 IN_PROGRESS

## Reality check (2026-12-15)
- Nothing of this shipped: no lobby read, no Radio entry, no `updates.ts` entry. TASK-085 shipped the `spore:radio:` card
  (`sporeRadioCard`, `fillSporeRadio`, refreshed by the global 5 s loop in `main.ts`, each room read at most every 30 s).
- Lobby key, checked: Spore derives every contract key as `BLAKE3(BLAKE3(wasm bytes) || params)`, params = UTF-8 of the
  room. `RADIO_CODE_HASH` is BLAKE3 of the bare `radio_contract.wasm` bytes (re-hashed: `7af8146c...ca3c2`, matches), so
  `keyOf(LOBBY_CODE_HASH, enc("spore-lobby-v1"))` works as is with
  `LOBBY_CODE_HASH = 0141ab1245fb026623c77e56e27b7c033953ae8c8ba086874f66fb2908de3cc0` (BLAKE3 of spore
  `src/wasm/lobby_contract.wasm`). State JSON: `{messages:{}, stations:{peer_id: {peer_id, station_name, dj_name, genre,
  link, ts}}}`, at most 64 stations, strings <= 256 bytes, no signatures. Spore's `liveStations`: `link` non-empty and
  `now - ts < 120 s`.
- Where an `lp2p:` invite lives: not in the lobby, not in a Freenet contract of its own. It is in the **radio room**
  state (`signals[listener].offer`): a libp2p-mode station writes its invite into a listener's signal entry, and Spore's
  `sharedStationInvite` lets every later listener reuse the newest ticketless one. Radica already reads that state.
  It exists only once some Spore listener has joined in libp2p mode; getting one ourselves means writing a signal entry
  into Spore's contract (excluded). SporeFM's hub also carries it, but that is a new network host (excluded).
- **In-Radica listening is not possible with existing code.** `rtcHost.ts`: "The page never talks to rtc-node itself:
  served by the Freenet node it is a sandboxed frame with an opaque origin, which rtc-node v3 refuses." Only the call
  window (Windows) and the Rust host (Linux/macOS, `call_libp2p.rs`) reach rtc-node, both with the `/radica/` scope only
  (`RTC_PROTOCOL_PREFIX`, `rtc_client.rs` `PROTOCOL_PREFIX`), and Spore needs `/spore/radio/1` (stereo Opus 20 ms, relay
  subscribe or direct). So `rtcNode.ts` and the Opus code of `callLibp2p.ts` cannot run in the page, and `#global-audio-el`
  cannot get the stream without new native code. The web build has no libp2p at all.
- What does work today, read only: Spore's static web listener takes the invite in its fragment,
  `https://sporefm.scobrudot.dev/listen/#lp2p:...` (spore README). A link the user clicks, nothing fetched by Radica.
- **Product decision for the maintainer** (Phase 2 below, not planned into tasks yet): native listening in the desktop
  app needs new Rust host code and widening the rtc-node grant to `/spore/radio/`. Options: (A) host decodes and plays
  through `cpal` (`call_audio.rs`), the player bar only shows it; (B) host remuxes the Opus packets into a live Ogg
  stream on a loopback URL that `#global-audio-el.src` plays, so the Music player really is the surface (preferred for
  the reuse rule). Both expose the listener's IP to the DJ or relay: off by default with the calls-style warning.

## Plan
Phase 1 (this task): Radio section listing live lobby stations, each with **Tune In on Spore** (existing) and
**Listen in browser** (Spore's web listener, when the room has a shared invite). No writes to any Spore contract, no
new host fetched by Radica.

Reuse (write none of these again):
- `keyOf` (`contractKey.ts`), `freenet.appContract(instance)` for the lobby GET, like `fillSporeRadio` does.
- `sporeRadioCard(caption)` for each station, fed `[name](spore:radio:<room>)`; status, DJ, now playing filled by the
  existing global `fillSporeRadio` 5 s loop in `main.ts` (no new refresh code for the cards).
- `maskText` (`caption.ts`) for all station text, `escapeHtml`, `openExternalUrl` (`platformBridge.ts`) for links.
- Moderation: `freenet.reportPost`, `policy.reportedTargets`, `freenet.aiHeldTargets()`, `safeStorage` +
  `storageKeys.ts` registry (as `radica_hidden_users`), the modal/nav pattern of `#music-modal` / `open-music-btn`.

Files and changes:
- `ui/src/sporeRadio.ts` [core]:
  - `LOBBY_CODE_HASH`, `LOBBY_ROOM = "spore-lobby-v1"`, `lobbyInstance()` (one line over `keyOf`).
  - `parseLobbyStations(bytes, now)`: `PublicStation[]` from the state JSON; keeps a station only when `link` parses with
    `sporeRadioLink` (anything else dropped, never used as href), `0 <= now - ts < 120 s` (future-dated dropped too),
    strings typed; newest first. Returns `{peer, room, station_name, dj_name, genre, ts}`.
  - `stationTarget(peer, room) = "spore:<peer>:<room>"`, the report/hold target (what `reportPost("spore:"+peer, room)`
    writes), and `visibleStations(list, {hidden, reported, held})` dropping hidden peers and reported/held targets.
  - `parseRadioState` also returns `invite`: the newest `signals[*].offer` that starts `lp2p:` and decodes
    (base64 JSON, `peer` a string) without a `ticket`, as Spore's `sharedStationInvite`. Old states without `signals`
    read as before (`invite: ""`); no wire change, read-only.
  - `sporeRadioCard` gets a hidden **Listen in browser** link (`.spore-radio-web-btn`); `fillSporeRadio` shows it with
    `href = SPORE_WEB_LISTEN + encodeURIComponent-safe invite` when the station is online and has an invite. Title says
    it opens Spore's web listener and shows the DJ/relay your IP. Feed/chat cards get it for free.
  - Hidden stations: `hiddenStations()` / `hideStation(peer)` / `unhideStation(peer)` over `safeStorage` key
    `radica_hidden_spore_stations` (JSON array of peer ids, capped 500).
- `ui/src/storageKeys.ts` [core]: register `radica_hidden_spore_stations` (durable, not sensitive).
- `ui/index.html` [ui]: sidebar **Radio** button `open-radio-btn`, `#radio-modal` (list `#radio-list`, empty state
  "No station on air in Spore's lobby", footer link to Spore); `#guide-modal` `<details>` Radio section.
- `ui/src/main.ts` [ui]: nav tables (as music), open handler: GET lobby on open and every 30 s while open, render
  `visibleStations(...)` as `sporeRadioCard` + an actions row (genre masked, **Hide station**, **Report**); Report calls
  `freenet.reportPost("spore:"+peer, room, reason, null, true)`; Hide calls `hideStation` and re-renders. Then
  `fillSporeRadio(#radio-list, ...)` once so the cards fill without waiting for the loop.
- CSS for the actions row only, in the existing radio card styles.
- `ui/src/updates.ts`, `CHANGELOG.md`, `README.md` (Spore ecosystem line: lobby listing) [ui/test as tagged].

Moderation, 3 layers:
1. Local: every lobby string through `maskText` (profanity per reader settings) and `escapeHtml`; no images in the lobby,
   so no `analyzeImageFile`. Lengths capped by the contract (256) and again at render (`slice(0, 80)`).
2. Curator/WoT/AI: drop `stationTarget` in `policy.reportedTargets` and `freenet.aiHeldTargets()`. Hidden *Radica*
   authors cannot be matched: lobby stations have no Radica author (random Spore `peer_id`), stated in CONTEXT.
3. Manual: **Hide station** (local, by `peer_id`) and **Report** (to my blocklist and the moderators' queue) on each card.
   Caveat: a DJ can change `peer_id` by reinstalling Spore; room id hides are not added (one more thing to keep).

Phase 2 (blocked on the maintainer's A/B decision above, not in Tasks): `rtc_client.rs` session with the extra
`/spore/radio/` scope, `/spore/radio/1` listener (ticket, relay subscribe, direct fallback) ported from spore
`src/listen/radio.ts`, stereo `opus` decode as in `call_libp2p.rs`; page side only a host op and a live item in the player
bar (`gap-seek` disabled, `gap-time` shows "LIVE", prev/next hidden), behind a "Listen in Radica (shows your IP)" switch
next to the calls switches.

CONTEXT.md terms: Spore lobby, Public station, Shared station invite, Hidden station (added in this pass).

## Tasks
- [x] [core] core-1: `sporeRadio.ts` lobby: `LOBBY_CODE_HASH`, `LOBBY_ROOM`, `lobbyInstance`, `parseLobbyStations`, `stationTarget`, `visibleStations`.
- [x] [core] core-2: `sporeRadio.ts` `parseRadioState` returns the shared `invite`; `sporeRadioCard` hidden `.spore-radio-web-btn`, shown/filled by `fillSporeRadio` (online + invite), `SPORE_WEB_LISTEN = "https://sporefm.scobrudot.dev/listen/#"`.
- [x] [core] core-3: hidden stations (`hiddenStations`/`hideStation`/`unhideStation`, key `radica_hidden_spore_stations`) in `sporeRadio.ts` + registry entry in `storageKeys.ts`.
  > builder findings (2026-12-15):
  > - Lobby GET on a node that never saw the contract: works the same as the radio rooms. `freenet.appContract(id)` ->
  >   `net.getByInstance(id, fetchCode=false)` -> `getRawWithKey(ContractKey.fromInstanceId(id))`: a plain GET by
  >   instance id; the node fetches the state from the network and needs no code for a read (`fetchCode` only matters
  >   before an update). A miss returns `null` (or throws on timeout): treat both as "no stations". Call it as
  >   `parseLobbyStations(await freenet.appContract(lobbyInstance()).catch(() => null))`.
  > - `policy.reportedTargets` (`getModerationPolicy()`, `moderationPolicy.ts`) is a `Set<string>` of `<author>:<id>`
  >   strings: the keys of `reportedBy(curator)` for every trusted curator (and me), plus `freenet.aiHeldTargets()`.
  >   `reportPost("spore:" + peer, room, ...)` writes target `spore:<peer>:<room>` = `stationTarget(peer, room)`; nothing
  >   validates the author part, so it lands in that set once the blocklist is read. Passing
  >   `{reported: policy.reportedTargets}` alone already covers AI holds; `held` is there for callers without a policy.
  > - Station key is the lobby map key (Spore's peer_id slot), not the `peer_id` field inside it.
  > - Hidden key registered `sensitive: true` like `radica_hidden_users` (keeps it out of `#auth_state=`), durable, and
  >   added to `stateBackup.ts` `ARRAY_SETS` so a restore unions it like the hidden users list.
  > - Note for test-1: the existing test "a state is read with type checks" needs `invite: ""` in its expected object
  >   (`parseRadioState` now returns `invite`); that is the only failing test.
  > - Note for ui-2: the Listen in browser link is in every `sporeRadioCard`, hidden until `fillSporeRadio` sees the room
  >   online with a shared invite; no extra wiring. CSS: `.spore-radio-web-btn[hidden]{display:none}` if a button rule
  >   overrides `hidden`.
- [x] [ui] ui-1: `index.html` sidebar Radio button, `#radio-modal` markup, CSS for the actions row; `#guide-modal` Radio `<details>` (lobby listing, Tune In, Listen in browser and its IP note, Hide/Report).
- [x] [ui] ui-2: `main.ts` wiring: nav tables, lobby GET on open + every 30 s while open, render cards + actions (Hide, Report, masked genre), one `fillSporeRadio` pass on the list (after: core-1, core-3).
- [x] [ui] ui-3: `updates.ts` entry dated 2026-12-15 (Radio section, where, Listen in browser, in-app listening not yet).
- [ ] [test] test-1: `ui/tests/sporeRadio.test.ts`: lobby key = `keyOf(LOBBY_CODE_HASH, "spore-lobby-v1")`; `parseLobbyStations` drops empty/invalid links, `javascript:` links, stale (>=120 s) and future ts, non-object state, bad JSON; `visibleStations` drops hidden peer, reported and held targets; `parseRadioState` invite: newest ticketless `lp2p:` wins, ticketed/malformed ignored, no `signals` -> ""; hidden station add/remove/cap (after: core-1, core-2, core-3).
- [ ] [test] test-2: `npm test`, `npm run build`; check AGENTS.md moderation layers in the Radio UI; `CHANGELOG.md` + `README.md` Spore line (lobby listing, web listener link); close the spec (after: ui-2, ui-3, test-1).
