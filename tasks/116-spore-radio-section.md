# TASK-116: Radio section, live Spore stations listed and playable in Radica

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
🟢 DONE (2026-12-15)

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
  > fail: `parseRadioState({station:{live:true},signals:{x:null}})` -> `null` (whole room unreadable, card "unknown"): `sharedInvite` reads `(sig as { ts?: unknown }).ts` without `?.` and the TypeError lands in `parseRadioState`'s catch. The contract is unsigned, so one bad signal entry hides the station; tests/sporeRadio.test.ts "a null signal" fails on it.
  > builder (2026-12-15): fixed, `sharedInvite` reads `ts` null-safe like `offer`; null signal entries are skipped.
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
- [x] [test] test-1: `ui/tests/sporeRadio.test.ts`: lobby key = `keyOf(LOBBY_CODE_HASH, "spore-lobby-v1")`; `parseLobbyStations` drops empty/invalid links, `javascript:` links, stale (>=120 s) and future ts, non-object state, bad JSON; `visibleStations` drops hidden peer, reported and held targets; `parseRadioState` invite: newest ticketless `lp2p:` wins, ticketed/malformed ignored, no `signals` -> ""; hidden station add/remove/cap (after: core-1, core-2, core-3).
  > tester (2026-12-15): written in `ui/tests/sporeRadio.test.ts` (+ `invite: ""` in the old state test). 10 new tests; 1 fails on production code: core-2 reopened (null signal entry).
- [x] [test] test-2: `npm test`, `npm run build`; check AGENTS.md moderation layers in the Radio UI; `CHANGELOG.md` + `README.md` Spore line (lobby listing, web listener link); close the spec (after: ui-2, ui-3, test-1).
  > tester (2026-12-15): `npm test` 1622 tests, 1618 pass, 4 fail: the core-2 null-signal test, and matrixE2e / roomCryptoInterop / sharedProtocol (load error `Cannot find package '@noble/ed25519' imported from attester/src/...`: `attester/node_modules` missing in this container, files untouched by this branch). `npm run build` ok. Moderation: layer 1 `maskText` + escape on name/genre/card text (no uploads); layer 2 `visibleStations` drops hidden peers and `policy.reportedTargets` (includes `aiHeldTargets`); layer 3 Hide station + Report per card. `updates.ts` entry, `#guide-modal` "Spore radio" section, CHANGELOG (5.9.0) and README Spore line added. Spec stays open: core-2 reopened.
  > tester (2026-12-15, after core-2 fix b25984a6): `npm test` 1622, 1619 pass, 3 fail = env load errors only (matrixE2e, roomCryptoInterop, sharedProtocol: `attester/node_modules` missing); `npm run build` ok. e2e-call/e2e-call-hangup blocked here as on origin/master. Maintainer step: one manual live listen to a Spore station (relay and direct).

## Phase 2
Approved by the maintainer 2026-12-15: option B, the Music player (`#global-audio-el` and its bar) is where a Spore
station plays. Desktop only, off by default behind an IP warning; the web build keeps **Listen in browser**.

Route revised 2026-12-15 after p2-test-0 (see its `> fail:` note): the page CSP blocks any loopback URL, so there is no
loopback HTTP server and no Ogg writer. The host listens to the station through rtc-node and forwards its Opus packets
to the page over the existing rtc host channel (`post_rtc_to_page`); the page decodes them with WebCodecs
`AudioDecoder` (the call code's Opus sink, shared) into an `AudioContext` `MediaStreamDestination`, whose stream is
`#global-audio-el.srcObject`. Same goal, same player surface, no URL.

### Reality check
- **Host and page.** The page reaches the host only over `rtc:` IPC (`__radicaNative.rtc`, `rtcHost.ts`
  `RtcHostMessage`). The host parses it in `rtc_host.rs` `parse_request` (ops `config`/`status`/`graph`/`connect`) and
  answers with `{type:"radica_rtc", msg}` through `web.rs` `post_rtc_to_page`, which the page reads in
  `readRtcEvent`. The page learns what the host can do from `callCapabilities()` (`web.rs` `capabilities_json`,
  read by `calls.ts` `readCaps`, as `hasDualHost` does). A new op and event fit this channel as they are.
  The page cannot talk to rtc-node itself (opaque origin, refused by rtc-node v3; `connect-src` is the node only).
- **Host -> page channel on every desktop OS.** `post_rtc_to_page` is `webview.evaluate_script(post_to_frames(json))`,
  wry's cross-platform call (WebKitGTK, WKWebView, WebView2), gated on the main window showing Radica. The same path
  already carries binary data as text: LAN mesh packets (`Ui::Mesh`, one eval per packet) and native voice notes
  (`VoiceEvent::Done.base64`, `audio::base64_encode`). The page-to-host cap `MAX_RTC_MESSAGE_BYTES` (4096) applies
  only to `rtc:` IPC, not to the host's posts.
- **Bandwidth.** Spore encodes 128 kbit/s stereo 48 kHz 20 ms Opus (spore `src-tauri/src/rtc.rs` `set_bitrate`):
  about 320 bytes and 50 packets a second, about 430 bytes as base64. Batched at 100 ms (5 packets) that is 10 evals/s
  of about 2.3 KB, 23 KB/s. The 2026-12-13 decision (TASK-096) rejected 40 msg/s of video chunks through the main loop;
  10 small msg/s of audio is a quarter of the rate at a tiny fraction of the bytes.
- **Page decode.** p2-test-0 found `AudioDecoder` and `AudioContext` on the node-served page (WebKitGTK 605.1.15).
  `callLibp2p.ts` `audioSink()` already decodes Opus with `AudioDecoder` and schedules `AudioBufferSourceNode`s into a
  `MediaStreamAudioDestinationNode` with a small jitter rule (restart 60 ms ahead after a gap, drop when over 300 ms
  ahead); it is mono and closed inside `createLibp2pMedia`. Spore's own listener (`listen/radio.ts` `opusDecoder`,
  `lib/rtc.ts` `startPcmPlayback`, a ScriptProcessor PCM queue) is the reference for stereo; the call sink's scheduling
  is simpler and needs no deprecated ScriptProcessor, so it is the one to share.
- **CSP and `srcObject`.** `srcObject = MediaStream` loads no URL, so `media-src`/`default-src` do not apply. The
  MediaStream API is the one the call window already uses on WebKitGTK (wry turns media streams on); the main page
  doing it is not yet verified (p2-test-0b).
- **Autoplay.** p2-test-0: `play()` on a `blob:` source resolved without a gesture on the main page. An `AudioContext`
  made outside a gesture may start `suspended`; the page creates it in the **Listen in Radica** click handler before
  any `await` (as Spore's `tuneIn` does) and calls `resume()`.
- **Per OS.** Linux WebKitGTK: `AudioDecoder` present; Opus decode needs GStreamer's opus plugin (p2-test-0b checks
  `isConfigSupported`). Windows WebView2 (Chromium): `AudioDecoder` with Opus, as the Windows call window shows.
  macOS WKWebView: `AudioDecoder` only on recent WebKit, unverified. The page shows the button only when
  `AudioDecoder.isConfigSupported({codec:"opus", sampleRate:48000, numberOfChannels:2})` says yes, else the card
  keeps **Listen in browser** / **Tune In on Spore**.
- **rtc-node.** `rtc_host.rs` `NodeHost` owns the built-in sidecar. `configure()` starts it only when calls are on
  with libp2p, and stops it otherwise unless `call_active` is set. `call_needs_node()` starts it on demand even with
  calls off, and `call_ended()` performs a deferred stop. `access(Client::Native)` gives `NodeAccess` for the
  built-in node (`--token`, all rights) or a local node (stored grant). A local node without a grant goes through
  `on_challenge` and `HostAction::OpenApproval` (`launch_externally`). The radio reuses all of this: "radio needs
  node" means `call_needs_node()`, and the radio counts as `call_active`.
- **Grant.** `rtc_client.rs` `hello_request` asks for `scopes.protocols: [PROTOCOL_PREFIX]` = `["/radica/"]`, and
  the test `hello_is_v3_with_radica_s_scopes` pins it. Spore's own client asks for `["/spore/"]`. Both apps
  download the same rtc-node build (`releases/tags/nightly`), so `subscribe` exists on Radica's node.
- **Missing in `rtc_client.rs`.** It has `register`/`open`/`send`/`reset`/`status`/`graph` but no `subscribe`
  (`{op:"subscribe", ticket}` -> `{ch}`, Spore `src/lib/rtcNode.ts:167`). A subscription's data arrives as ordinary
  data frames on its `ch`, and `SessionEvent::{Data, Gap, Eof, Closed}` already covers it (its `header` event reads
  as `Unknown` and can be ignored). `open_request` always sends `framing:"live"`, harmless here (our only send is the
  one-line ticket).
- **Spore radio wire** (spore `src/listen/radio.ts`, `src/lib/libp2pRadio.ts`; the TS listener is the reference):
  - Protocol `/spore/radio/1`. Invite `lp2p:` + base64 JSON `{peer, hint?, stream?, ticket?}`. Phase 1 already
    picks ticketless ones only.
  - Relay first: `subscribe(stream)`. Each message is one raw Opus packet (stereo, 48 kHz, 20 ms), no `packChunk`.
  - Presence while on the relay: `open(peer, "/spore/radio/1", hint)` and write `"<ticket> stream"`. A message on that
    channel is the stream's new ticket, so subscribe to it. Retry every 10 s.
  - Direct fallback (no `stream`, the subscribe fails, or the subscription closes with an error): `open(peer)`, write
    `"<ticket>"`, then one Opus packet per message.
  - The ticket is any string without spaces, made once per tune-in (Spore splits it on `' '`).
- **Player bar** (`musicPage.ts`):
  - The queue item is `AudioQueueTrack` (`audioPlayer.ts`, not persisted: a `MediaStream` field is fine).
  - `startCurrentTrack()` resets `src` (`removeAttribute("src")`, `load()`), then calls `streamFreetunesTrack(...)`;
    the close path at line ~889 does the same reset. Neither touches `srcObject`.
  - `syncPlayerBar()` sets title/artist (`cleanText` masks), prev/next `disabled`, and the queue pill.
  - `#gap-seek` / `#gap-time` follow `timeupdate`; `effectiveDuration()` falls back to `durationMs`.
  - `createMusicPage` returns `{open, playTrack, queueTrack}`. A live item needs one branch in each, not a second player.
- **Moderation today.** `moderation.ts` has no audio analysis. Live audio cannot be screened on the device.

### Plan
One host module, three small ops, two events, one shared page helper, and a live branch in the existing player.

Reuse (do not rewrite):
- **Host:** `rtc_client::connect` / `Client::open` / `send` / `reset` and `SessionEvent`; `NodeHost::call_needs_node`,
  `readiness`, `access(Client::Native)` and `call_ended`; `HostAction::OpenApproval` for local-node approval;
  `post_rtc_to_page` (the channel); `audio::base64_encode` (no new crate).
- **Page:** `callLibp2p.ts` `audioSink()` Opus decode + jitter scheduling, moved to a shared helper both use; Spore's
  `listen/radio.ts` `opusDecoder` for the stereo `copyTo` (reference only); the `rtcHost()` / `readRtcEvent` /
  `request()` pattern; `readCaps()` in `calls.ts`; phase 1 `sharedInvite` decoding in `sporeRadio.ts`;
  `sporeRadioCard` / `fillSporeRadio`; `confirmDialog`; `safeStorage` + `storageKeys.ts`; `musicPage.ts` player bar
  and `audioPlayer.ts` queue; `maskText` / `cleanText`.
- **Dropped from the first plan:** the loopback server, `OggWriter`, the URL token, `rtc_node::random_token`.

Wire (no Freenet contract or record change, nothing stored on the network; old pages and hosts ignore the new
ops/events/capability):
- Capability: `capabilities_json` gains `"radio": has_rtc_node()`. Pages check it with `hasRadioHost()`.
- Page -> host (each well under `MAX_RTC_MESSAGE_BYTES`):
  - `{v:1, op:"radio", peer, hint, stream}`: tune in to the decoded invite (the page decodes; Rust needs no base64
    decoder). `peer`: base58 `[1-9A-HJ-NP-Za-km-z]`, 30 to 128 chars; `hint`, `stream`: printable ASCII, at most
    2048 bytes each, `""` = none. A new `radio` replaces the current one: one station at a time.
  - `{v:1, op:"radio_alive"}`: sent every 5 s while playing. The host stops 15 s after the last `radio`/`radio_alive`
    (page reload, crash, navigation away: nothing keeps a station on that nobody hears).
  - `{v:1, op:"radio_stop"}`: stop now (another track, player closed, Hide/Report, off-air).
- Host -> page:
  - `{v:1, ev:"radio", state:"playing"|"ended"|"error", route, error}`: one `playing` or `error` per request, then
    `ended` when the DJ goes away for good. `route`: `"relay"|"direct"|null`; `error`: short text.
  - `{v:1, ev:"radio_audio", p:[base64, ...]}`: the Opus packets received since the last batch, in order, sent every
    100 ms or at 5 packets, whichever comes first. Host caps: a packet over 1500 bytes is dropped (Opus max 1275),
    at most 10 packets a batch (older ones dropped first: it is live). The page accepts only an array of 1 to 10
    strings matching `^[A-Za-z0-9+/]{1,2000}={0,2}$`, else ignores the event.

Host files, all [core]:
- `apps/desktop/src/rtc_client.rs`:
  - `pub const SPORE_RADIO_PREFIX = "/spore/radio/"`. `hello_request` scopes become
    `[PROTOCOL_PREFIX, SPORE_RADIO_PREFIX]` (the grant widening; the built-in node's `--token` covers it).
  - `subscribe_request(id, ticket)` and `Client::subscribe(ticket) -> Result<u32, RtcError>`, as `open`.
  - `FakeNode` answers `subscribe` with a `ch`, and its tests are updated.
- `apps/desktop/src/radio.rs` (new), the only real new code:
  - `Request::parse(&Value)`: the validation above.
  - `Batcher`: pure, `push(packet) -> Option<Vec<String>>` / `flush()`, applying the size, count and 100 ms rules,
    base64 via `audio::base64_encode`.
  - `listen(access, request, events) -> Radio`, the listener task:
    - `connect` (on a challenge, send `Event::Approval(ui)`);
    - make the ticket once;
    - `stream` non-empty: `subscribe`; on failure, or `Closed{error: Some}`, go direct;
    - otherwise direct: `open(peer, "/spore/radio/1", hint)` and `send(ticket)`;
    - while on the relay, presence: `open` + `send("<ticket> stream")`, retried every 10 s; a message on it is the
      new stream ticket, so subscribe to it;
    - `Data` on the audio `ch` goes to the `Batcher`, each batch out as `Event::Audio(Vec<String>)`; `Eof`/`Closed`
      on the direct channel, or `Gone`, is `Ended`;
    - the 15 s liveness deadline (`alive()` resets it); expiry is `Ended("idle")`.
  - Dropping `Radio` resets the channels and closes the session.
  - `Event = Playing{route} | Audio(Vec<String>) | Ended(String) | Error(String) | Approval(String)`.
- `apps/desktop/src/rtc_host.rs`: `PageRequest::{Radio(radio::Request), RadioAlive, RadioStop}` in `parse_request`,
  and `radio_json(&radio::Event)` for the page events (`Approval` never goes to the page).
- `apps/desktop/src/web.rs`:
  - `Ui::Radio(radio::Event)`, `radio: Option<radio::Radio>`, and a `radio_waiting: Option<Request>` slot;
  - on `PageRequest::Radio`: `host.call_needs_node()`:
    - Ready: `radio::listen(host.access(Client::Native)…)`;
    - Pending: keep the request and start it in the existing `NodeStarted` branch;
    - Failed: post `error`;
  - `RadioAlive` -> `radio.alive()`; `RadioStop` -> drop it;
  - `host.configure(cfg, …, relay.busy() || radio.is_some())`;
  - `Ui::Radio` events -> `post_rtc_to_page(radio_json)`; on `Ended`/`Error`: drop the radio and run
    `host.call_ended(call_backends())`;
  - `Approval(ui)`: `launch_externally` after `rtc_host::is_approval_url`, as calls do;
  - `capabilities_json` gets `"radio"`.
- `apps/desktop/src/lib.rs`: `mod radio;`.

Page files, [core]:
- `ui/src/opusPlayback.ts` (new, moved code): `opusSink(ctx, out, {channels, leadS, maxAheadS, onError}) ->
  {push(data: Uint8Array), close()}`, the body of `audioSink()` with the channel count and the two jitter numbers as
  options (stereo `copyTo` per plane as Spore's `opusDecoder`); the timestamp advances 20 000 µs per packet. The
  jitter rule as a pure `schedule(next, now, duration, leadS, maxAheadS) -> {at: number | null, next}` for tests.
  `opusSupported(channels)` wraps `AudioDecoder.isConfigSupported`.
- `ui/src/callLibp2p.ts`: `audioSink()` calls `opusSink(ctx, out, {channels: 1, leadS: 0.06, maxAheadS: 0.3,
  onError: fail})` inside `keep(...)`: no behavior change for calls.
- `ui/src/rtcHost.ts`:
  - `radio`, `radio_alive`, `radio_stop` in `RtcHostMessage`;
  - `RtcRadio` and `RtcRadioAudio` types, `readRadio` / `readRadioAudio` in `readRtcEvent` (the shape checks above;
    audio decoded to `Uint8Array[]`);
  - `request()` generalized to take the message and the expected `ev`; `requestRadio(invite, timeoutMs = 30_000)`
    resolves on the first `radio` event (`playing`/`error`) or null;
  - `onRadioEvent(cb) -> unsubscribe` for `ended` and `radio_audio`.
- `ui/src/calls.ts`: `export const hasRadioHost = () => readCaps()?.radio === true;` (next to `hasDualHost`).
- `ui/src/sporeRadio.ts`:
  - `decodeSporeInvite(invite) -> {peer, hint, stream} | null`, which `sharedInvite` then uses itself;
  - `sporeRadioCard` gets a hidden **Listen in Radica** button `.spore-radio-app-btn`; `fillSporeRadio` shows it,
    with `data-invite`, when online + invite + `setInAppListen(true)` was called;
  - the switch `getRadioInApp()` / `setRadioInApp(on)` over key `radica_radio_in_app`;
  - `listenInApp(invite) -> Promise<{stream, route, stop} | {error}>`, Spore's `tuneIn` shape: synchronously makes
    `new AudioContext({sampleRate: 48000})` + `resume()` + `createMediaStreamDestination()` + `opusSink(channels 2,
    leadS 0.25, maxAheadS 1.0)` (call it from the click handler, before any await), then `requestRadio`, pipes
    `radio_audio` into the sink, sends `radio_alive` every 5 s; `stop()` sends `radio_stop`, unsubscribes, clears the
    timer, closes the sink and the context (idempotent).
- `ui/src/storageKeys.ts`: register `radica_radio_in_app` like the calls switch key (device-only, not hash-safe).
- `ui/src/audioPlayer.ts`:
  - `AudioQueueTrack.live?: MediaStream`;
  - `playInQueue` / `enqueueInQueue` drop any other `live` item, so a stale stream never stays in the queue and
    autoplay never lands on it.

Page files, [ui]:
- `ui/src/musicPage.ts`:
  - `playLive({room, title, dj, stream, stop})` -> keeps `stop` and calls `playTrack({releaseId: "spore:" + room,
    trackIndex: 0, params: "", title, artist: dj, releaseTitle: "Spore Radio", durationMs: 0, chunks: [], live: stream})`;
  - `startCurrentTrack` and the close path: `audioEl.srcObject = null` in the reset, and the kept `stop()` runs when the
    track that starts is not that live item; when `track.live`: `audioEl.srcObject = track.live; audioEl.play()`
    instead of `streamFreetunesTrack`;
  - `syncPlayerBar`: when live, prev/next/queue pill hidden, `#gap-seek` disabled, `#gap-time` = "LIVE"; the
    `timeupdate` and seek handlers leave it alone;
  - pause on a live item mutes only (the station keeps coming); close stops it;
  - return `playLive` and `stopLive(room?)` (off-air toast "The station is off air" when called for `ended`).
- `ui/src/main.ts`:
  - at init: `setInAppListen(hasRadioHost() && await opusSupported(2))`;
  - one delegated click on `.spore-radio-app-btn` (feed, chat and Radio modal cards alike):
    - if `!getRadioInApp()`: `confirmDialog` with the IP warning; yes -> `setRadioInApp(true)` (the AudioContext is
      then made after the dialog, which is still the user's click chain);
    - `listenInApp(invite)`; `{stream}` -> `music.playLive` with masked station/DJ text;
    - `{error}` -> toast pointing to **Listen in browser** / **Tune In on Spore**;
  - `onRadioEvent` `ended` -> `stopLive`;
  - Radio modal **Hide station** / **Report** on the playing room -> `stopLive(room)`;
  - the settings toggle wiring.
- `ui/index.html`:
  - Settings `#radio-inapp-block` (hidden unless `hasRadioHost()`), after the libp2p calls block: checkbox
    `#radio-inapp-toggle` "Listen to Spore radio in Radica", note: "Goes through rtc-node: the DJ and the libp2p
    relays see your IP address. The first start downloads rtc-node (about 43 MB).";
  - CSS `.spore-radio-app-btn[hidden]{display:none}` and the LIVE text style;
  - `#guide-modal` Radio `<details>`: a paragraph on Listen in Radica.
- `ui/src/updates.ts`: entry.

Moderation, 3 layers:
1. **Local.** Station name and DJ go through `maskText` before `playLive` and again through `cleanText` in the bar.
   Live audio has no on-device screening (`moderation.ts` has none for audio), as for calls; stated in CONTEXT.
2. **Curator/AI/WoT.**
   - The Radio modal only lists `visibleStations(...)`, without hidden peers or reported/held targets.
   - Feed and chat cards appear only inside posts that already passed the feed filters.
   - A feed card cannot be matched to a lobby `peer_id`, so a hidden station's room can still play from a feed post.
     Accepted, as in phase 1.
3. **Manual.** **Hide station** and **Report** (phase 1) also stop the station if it is playing. No new buttons in
   the player bar.

Privacy:
- Off by default; the first use asks, with the calls wording.
- No listening socket: the audio reaches only the main webview showing Radica (`post_rtc_to_page`'s guard).
- The host stops within 15 s of the page going silent, and at once on `radio_stop`.
- rtc-node runs only while listening, unless calls keep it on.

CONTEXT.md terms (revised in this pass): Radio stream, Live item; decision "Spore radio through the host channel".

### Tasks
- [x] [test] p2-test-0: spike: loopback URL in `#global-audio-el` on the node-served page. Result: blocked by the page CSP; route revised (see Phase 2 intro).
  > fail: `media-src http://127.0.0.1:37439/<64 hex>/live` (securitypolicyviolation), `error.code=4`, the probe server got no request.
  > Harness run 20261215-062257 (RADICA_HARNESS_PORT=7547, WebKitGTK 605.1.15, page `self.origin` "null"):
  > - The node serves the sandboxed page (`?__sandbox=1`) with `content-security-policy: sandbox allow-scripts ...; default-src
  >   http://127.0.0.1:<node port> 'unsafe-inline' 'unsafe-eval' blob: data:; connect-src http://127.0.0.1:<node port> blob: data:`.
  >   No `media-src`, so media falls back to `default-src`: only the node's own origin, `blob:` and `data:`. Any other loopback
  >   port is blocked before a request, for both the Content-Length file and the endless chunked `audio/ogg` URL. `fetch` to
  >   it is blocked too (`connect-src`). The CSP comes from freenet-core, so Radica cannot change it.
  > - Codec and autoplay are fine: the same stereo 48 kHz Ogg/Opus as a `blob:` URL in `#global-audio-el` -> `canplay`,
  >   `playing`, `play()` resolved without a user gesture, currentTime 3.27 s after 3 s (readyState 4).
  >   `canPlayType("audio/ogg; codecs=opus")` = "probably".
  > - Possible paths for the architect (not tested end to end): the host pushes packets to the page over the existing
  >   `post_rtc_to_page` bridge, and the page plays them through `MediaSource` (`isTypeSupported` webm/opus true, ogg/opus
  >   false) on a `blob:` URL, or through `AudioDecoder` + `AudioContext` (both present). Either way the loopback HTTP server
  >   of p2-core-2 does not work. Back to the architect: option B needs another delivery path, or option A.
  > Container setup for reruns (flake inputs on github.com are blocked here, so no `nix develop`): apt webkit2gtk-4.1/gtk3/
  > libsoup3/alsa dev, xdotool, x11-utils, gstreamer plugins base/good/bad/libav, glib-networking; freenet/fdev v0.2.177 musl
  > release tarballs (sha256 checked against ui/testnet pins) on PATH; `GST_PLUGIN_SYSTEM_PATH_1_0=/usr/lib/x86_64-linux-gnu/gstreamer-1.0`.
- [x] [test] p2-test-0b: spike, run before p2-core-2 and p2-core-5, no production code. Same harness setup as p2-test-0 (own `RADICA_HARNESS_PORT`). In the scratchpad, split the p2-test-0 stereo Ogg/Opus file into raw Opus packets (a few lines of Python over the Ogg pages; skip OpusHead/OpusTags) and base64 them into one `ctl eval` script for the node-served page that, with no gesture: (1) logs `AudioDecoder.isConfigSupported({codec:"opus", sampleRate:48000, numberOfChannels:2})`; (2) makes `AudioContext({sampleRate:48000})`, `resume()`, logs `state`; (3) decodes the packets and schedules them, as `callLibp2p.ts` `audioSink` does but 2 channels, into `createMediaStreamDestination()`; (4) sets `#global-audio-el.srcObject = dest.stream`, `play()`, logs resolve/reject, `playing`, `currentTime` after 3 s, any `securitypolicyviolation`; (5) taps `dest.stream` with an `AnalyserNode` and logs the peak level (non-zero = real sound); (6) times 50 `window.postMessage` calls of a 2.3 KB `{type:"radica_rtc"}` batch on the page (decode cost only; the host eval cost is not testable without p2-core-4). Write the numbers under this task. If (1) or (4) fails on WebKitGTK, stop and hand back to the architect.
  > pass (2026-12-15), harness run 20261215-063130 (RADICA_HARNESS_PORT=7553, WebKitGTK 605.1.15, same container setup as
  > p2-test-0), one `ctl eval A` with 250 raw Opus packets (5 s) split from the stereo 48 kHz `tone.opus`, no gesture:
  > 1. `AudioDecoder` present, `isConfigSupported({codec:"opus", sampleRate:48000, numberOfChannels:2}).supported` = true.
  > 2. `new AudioContext({sampleRate:48000})` starts `suspended`; `resume()` without a gesture -> `running`.
  > 3. Decode: first frame 960 frames, 2 ch, 48000 Hz, format `f32` (interleaved); `copyTo(..., {planeIndex, format:
  >    "f32-planar"})` per channel works (the conversion is supported). 135 fed, 135 decoded, 135 scheduled after 3 s, no
  >    decoder error (feeding 5 packets per 100 ms, lead 0.25 s, max ahead 1.0 s).
  > 4. `#global-audio-el.srcObject = dest.stream` -> `waiting`, `playing` at 13 ms, `play()` resolved in 21 ms; after 3 s
  >    `currentTime` 3.04, `paused` false, `readyState` 3. No `securitypolicyviolation`.
  > 5. `AnalyserNode` on `createMediaStreamSource(dest.stream)`: peak 0.0907 over 3 s (real sound through the stream).
  > 6. 50 `window.postMessage` of a `{type:"radica_rtc", msg:{ev:"radio_audio", p:[5 x base64]}}` batch: 1.4 KB batch
  >    (tone packets) 5 ms total, 3 ms base64 decode; 2.2 KB batch (5 x 320 B, Spore's size) 17 ms total, 12 ms decode,
  >    i.e. about 0.3 ms per batch, 3 ms/s at 10 batches/s (page timer resolution is 1 ms).
  > Notes for p2-core-5: the WebKitGTK frame format is `f32` interleaved, so keep the explicit `format:"f32-planar"` in
  > `copyTo`; for the analyser in WebKit, a node not reaching `ctx.destination` may not be pulled (the probe routed it
  > through a 0-gain node). Probe: `/tmp/claude-0/s/206389802463/scratchpad/p0b.js` + `oggsplit.py`.
- [x] [core] p2-core-1: `rtc_client.rs`: `SPORE_RADIO_PREFIX`, hello scopes `["/radica/", "/spore/radio/"]`, `subscribe_request` + `Client::subscribe`, `FakeNode` `subscribe` (reply `ch`, then data frames via `channel_event`), and the hello test updated.
- [x] [core] p2-core-2: `radio.rs` `Request::parse` + `Batcher` (100 ms / 5 packets, 1500-byte packet cap, 10-packet batch cap dropping oldest, `audio::base64_encode`) (after: p2-test-0b).
- [x] [core] p2-core-3: `radio.rs` `listen()`: connect (approval event), ticket, subscribe-first / direct fallback / presence + follow-the-new-ticket, packets through the `Batcher` as `Event::Audio`, 15 s liveness deadline + `alive()`, `Event`s, cleanup on drop (after: p2-core-1, p2-core-2).
- [x] [core] p2-core-4: `rtc_host.rs` `PageRequest::{Radio, RadioAlive, RadioStop}` + `radio_json` (incl. `radio_audio`); `web.rs` wiring (node on demand via `call_needs_node`, pending start in `NodeStarted`, `call_active` includes radio, `Ui::Radio` -> `post_rtc_to_page`, `call_ended` on stop, approval open, `capabilities_json.radio`); `lib.rs` `mod radio` (after: p2-core-3).
  > builder (p2-core-1..4, commits 7ebc3a1d, 96b44879): `cargo test -p radica-desktop` 212 pass. Notes: `call_needs_node` sets `stop_deferred` when calls are off, so a node started for the radio stops after it; extra `Event::Token` keeps a local node's grant; the 10-packet batch cap is unreachable through `push` (emits at 5), tested by filling the queue; "subscribe error -> direct" has no test (FakeNode refuses only an empty ticket); relay -> direct fallback sends a second `playing` with `route:"direct"` (page: route change); `subscribe` scope need inferred from Spore, not confirmed against PROTOCOL.md; users of their own rtc-node may see the approval page once (wider grant).
- [x] [core] p2-core-5: `opusPlayback.ts` (new): `opusSink`, pure `schedule`, `opusSupported`, moved from `callLibp2p.ts` `audioSink()`, which now calls it (channels 1, 0.06/0.3: calls unchanged) (after: p2-test-0b).
- [x] [core] p2-core-6: page core: `rtcHost.ts` radio ops/events (`readRadio`, `readRadioAudio` shape checks, generalized `request`, `requestRadio`, `onRadioEvent`); `calls.ts` `hasRadioHost`; `sporeRadio.ts` `decodeSporeInvite` (used by `sharedInvite`), hidden `.spore-radio-app-btn` + `setInAppListen`, `getRadioInApp`/`setRadioInApp`, `listenInApp`; `storageKeys.ts` `radica_radio_in_app`; `audioPlayer.ts` `live?: MediaStream` + other live items dropped in `playInQueue`/`enqueueInQueue`. Independent of the Rust tasks (wire above) (after: p2-core-5).
  > builder notes: `opusSink(...).push(data, timestamp?)`: calls pass the chunk timestamp, radio leaves it out (+20 ms per
  > packet). `requestRadio` resolves only on `playing`/`error` (an `ended` is left to `onRadioEvent`). `radio_audio` is
  > exposed as `RtcRadioAudio.packets: Uint8Array[]` (the wire field `p` decoded). `enqueueInQueue` keeps the current
  > item even when it is live (it is what plays); `playInQueue` drops every live item except the one passed.
  > `npm test`: 5 failures, the same 5 before this change (matrixE2e, roomCryptoInterop, sharedProtocol load errors,
  > popupFocus "every page is a named region" 20 !== 19, sporeRadio "a state is read with type checks"); none from p2-core-5/6.
- [x] [ui] p2-ui-1: `musicPage.ts` live item: `playLive`, `stopLive`, `srcObject` reset in `startCurrentTrack` and the close path, live branch in `startCurrentTrack` / `syncPlayerBar` / timeupdate / seek, LIVE text, prev/next/pill hidden, kept `stop()` called when another track starts or the player closes, off-air toast (after: p2-core-6).
- [x] [ui] p2-ui-2: `main.ts`: `setInAppListen(hasRadioHost() && await opusSupported(2))`, delegated `.spore-radio-app-btn` click (first-use IP confirm -> `setRadioInApp`, `listenInApp`, `playLive`, error toast), `onRadioEvent` ended -> `stopLive`, stop on Hide/Report of the playing room, settings toggle. `index.html`: `#radio-inapp-block`, CSS, `#guide-modal` Radio paragraph (after: p2-ui-1, phase 1 ui-1 and ui-2, which touch the same files).
- [x] [ui] p2-ui-3: `updates.ts` entry (Listen in Radica on desktop, plays in the Music player, where to turn it on, IP note, the web build keeps Listen in browser) (after: p2-ui-2).
  > ui notes: as the coordinator asked, the button shows only with the Settings switch on (`setInAppListen(hasRadioHost() && getRadioInApp() && opusSupported(2))`); the switch asks the IP confirm, and so does a click if it is off. A click stops the playing station before `listenInApp` (else its `radio_stop` would end the new one). Pause on live = element paused, the stream keeps flowing. popupFocus "every page is a named region" 20 !== 19: `#radio-modal` already has `role="region" aria-label="Radio"`; phase 1 added a 20th page, so the test's count needs updating to 20 ([test]). `npm test`: same 5 failures as before.
- [x] [test] p2-test-1: Rust unit tests, `npm run test:app` (`cargo test --manifest-path apps/Cargo.toml`; starts no app and no display, so it is safe outside the harness) (after: p2-core-4):
  - hello scopes and the `subscribe` request shape;
  - `Request::parse` rejects a bad peer, an oversized/control-char hint or stream, and a missing field;
  - `Batcher`: 5 packets -> one batch; flush after 100 ms with fewer; a 1501-byte packet dropped; over 10 keeps the newest 10; output is standard base64;
  - `listen` against `FakeNode`: `stream` -> subscribe; a subscribe error -> direct open with the ticket sent; `Closed{error}` -> direct; a presence message -> re-subscribe; `Eof` on direct -> `Ended`; no `alive()` for 15 s -> `Ended("idle")` (paused tokio time);
  - `parse_request` `radio` / `radio_alive` / `radio_stop` valid/invalid; `radio_json` shapes; `capabilities_json` has `radio`.
  > tester (2026-12-15): `npm run test:app` 213 pass (radio 7, rtc_host radio 2, hello scopes, capabilities). Added `a_refused_subscribe_dials_the_dj_with_the_ticket` (FakeNode refuses ticket `rts1.refused`); Eof-on-direct is covered by the DJ reset -> `Ended` test.
- [x] [test] p2-test-2: TS unit tests (after: p2-core-6):
  - `ui/tests/opusPlayback.test.ts` (new): `schedule` restarts `leadS` ahead when behind, drops when over `maxAheadS`, else chains `next += duration`;
  - `ui/tests/rtcHost.test.ts` (new): `readRtcEvent` `radio` states/route; `radio_audio` accepts 1-10 base64 strings and decodes them, rejects 0 or 11 items, non-strings, non-base64, an oversized string; `requestRadio` resolves on playing/error and returns null on timeout and without a bridge;
  - `sporeRadio.test.ts`: `decodeSporeInvite` (valid; ticketed and malformed -> null); the app button stays hidden unless online + invite + `setInAppListen(true)`; the switch defaults to off;
  - `audioPlayer.test.ts`: a new live item drops the old one, and FreeTunes items stay;
  - the existing call tests still pass after the `audioSink` move.
  > tester (2026-12-15): `tests/opusPlayback.test.ts` (4), `tests/rtcHost.test.ts` (6, incl. `listenInApp` with fake Web Audio: a second `playing` with `route:"direct"` keeps the live stream and its decoder, audio keeps flowing, stop is idempotent), `sporeRadio.test.ts` (decodeSporeInvite, Listen buttons, switch off by default), `audioPlayer.test.ts` (live item), popupFocus count 19 -> 20. Call tests pass after the `audioSink` move.
- [x] [test] p2-test-3: final checks (after: p2-ui-3, p2-test-1, p2-test-2):
  - `npm test`, `npm run build`, `npm run test:app`;
  - the CI e2e subset touched by the scope and `callLibp2p.ts` change, inside `nix develop .#e2e`: `npm run ci:e2e -- --only desktop-test,desktop-build,e2e-call,e2e-call-hangup` with your own `RADICA_HARNESS_PORT`;
  - check the 3 moderation layers and the privacy points above;
  - `CHANGELOG.md`, and `README.md` (Spore line: in-app listening on desktop, in the Music player);
  - close the spec if phase 1 is closed too.
  - Not testable in CI: a real Spore broadcast (no Spore DJ in the harness). Ask the maintainer for one manual listen to a live station (relay and direct) on Linux, and on Windows/macOS if possible (macOS `AudioDecoder` Opus is the open question there).
  > tester (2026-12-15): `npm test` / build / test:app as in test-2 and p2-test-1. CI subset (no `nix develop`: github flake inputs 403; same container setup as p2-test-0, RADICA_HARNESS_PORT=7561): tools, build, desktop-test (213), desktop-build pass; e2e-call and e2e-call-hangup fail (best-effort) with `B connected to the node: timed out ... no execution context for Radica's frame` - the same failure on origin/master 044aff80 (port 7563), so environmental, not this change. Privacy: off by default (tested), IP confirm before first use, node stops after the radio with calls off (`a_radio_with_calls_off_starts_the_node_and_stops_it_after`). Left for the maintainer: one manual listen to a live Spore station (relay and direct) on Linux, Windows/macOS if possible. Spec stays open: core-2 reopened.
  > tester (2026-12-15, after core-2 fix b25984a6): `npm test` 1622, 1619 pass, 3 fail = env load errors only (matrixE2e, roomCryptoInterop, sharedProtocol: `attester/node_modules` missing); `npm run build` ok. e2e-call/e2e-call-hangup blocked here as on origin/master. Maintainer step: one manual live listen to a Spore station (relay and direct).
