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
🟡 IN_PROGRESS (phase 1 core done; Phase 2 option B approved by the maintainer 2026-12-15, see `## Phase 2`)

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

## Phase 2
Approved by the maintainer 2026-12-15: option B. The desktop host listens to a Spore libp2p station through rtc-node
and re-serves it as a live Ogg/Opus stream on a loopback URL; the page plays that URL in the Music player
(`#global-audio-el`). Desktop only, off by default behind an IP warning; the web build keeps **Listen in browser**.

### Reality check
- **Host and page.** The page reaches the host only over `rtc:` IPC (`__radicaNative.rtc`, `rtcHost.ts`
  `RtcHostMessage`). The host parses it in `rtc_host.rs` `parse_request` (ops `config`/`status`/`graph`/`connect`) and
  answers with `{type:"radica_rtc", msg}` through `web.rs` `post_rtc_to_page`, which the page reads in
  `readRtcEvent`. The page learns what the host can do from `callCapabilities()` (`web.rs` `capabilities_json`,
  read by `calls.ts` `readCaps`, as `hasDualHost` does). A new op and event fit this channel as they are.
- **rtc-node.** `rtc_host.rs` `NodeHost` owns the built-in sidecar. `configure()` starts it only when calls are on
  with libp2p, and stops it otherwise unless `call_active` is set. `call_needs_node()` starts it on demand even with
  calls off, and `call_ended()` performs a deferred stop. `access(Client::Native)` gives `NodeAccess` for the
  built-in node (`--token`, all rights) or a local node (stored grant). A local node without a grant goes through
  `on_challenge` and `HostAction::OpenApproval` (`launch_externally`). The radio can reuse all of this as it is:
  "radio needs node" means calling `call_needs_node()`, and the radio counts as `call_active`.
- **Grant.** `rtc_client.rs` `hello_request` asks for `scopes.protocols: [PROTOCOL_PREFIX]` = `["/radica/"]`, and
  the test `hello_is_v3_with_radica_s_scopes` pins it. Spore's own client asks for `["/spore/"]`. Both apps
  download the same rtc-node build (`releases/tags/nightly`), so `subscribe` exists on Radica's node.
- **Missing in `rtc_client.rs`.** It has `register`/`open`/`send`/`reset`/`status`/`graph` but no `subscribe`
  (`{op:"subscribe", ticket}` -> `{ch}`, Spore `src/lib/rtcNode.ts:167`). A subscription's data arrives as ordinary
  data frames on its `ch`, and `SessionEvent::{Data, Gap, Eof, Closed}` already covers it (its `header` event reads
  as `Unknown` and can be ignored). `open_request` always sends `framing:"live"`. Spore's listener opens with the
  default framing, but our only send is the one-line ticket, so live framing is harmless.
- **Spore radio wire** (spore `src/listen/radio.ts`, `src/lib/libp2pRadio.ts`; `src-tauri/src/libp2p_link.rs` does
  not exist in that checkout, and the TS listener is the reference):
  - Protocol `/spore/radio/1`. Invite `lp2p:` + base64 JSON `{peer, hint?, stream?, ticket?}`. Phase 1 already
    picks ticketless ones only.
  - Relay first: `subscribe(stream)`. Each message is one raw Opus packet (stereo, 48 kHz, 20 ms), with no
    `packChunk` framing, unlike calls.
  - Presence while on the relay: `open(peer, "/spore/radio/1", hint)` and write `"<ticket> stream"`. A message on that
    channel is the stream's new ticket, so subscribe to it. Retry every 10 s.
  - Direct fallback (no `stream`, the subscribe fails, or the subscription closes with an error): `open(peer)`, write
    `"<ticket>"`, then one Opus packet per message.
  - The ticket is any string without spaces, made once per tune-in (Spore splits it on `' '`).
- **Opus/Ogg.** No new crate is needed. `apps/Cargo.lock` has `rtc` 0.21.3, which re-exports `rtc::media`
  (`rtc-media` 0.21.3) and `rtc::rtp`. `rtc::media::io::ogg_writer::OggWriter<W: Write>` writes the OpusHead and
  OpusTags pages on `new(w, 48000, 2)`, then one page per `write_rtp(&rtp::Packet)`. The payload is the Opus packet
  as is (`OpusPacket` depacketize is identity), and the granule follows `header.timestamp`, so +960 per 20 ms frame
  (checked in the crate source). `call_rtc.rs` already uses `rtc::media::Sample`. No Opus decode is needed: the
  webview decodes.
- **Loopback servers.** None in the app (only test listeners in `host.rs`/`rtc_client.rs` tests). tokio `net` and
  `io-util` are on, so `tokio::net::TcpListener` on `127.0.0.1:0` with a hand-written HTTP/1.1 response
  (close-delimited, no chunking) is enough. Random token: `rtc_node.rs` `random_token()` (getrandom, 64 hex chars),
  private today.
- **Player bar** (`musicPage.ts`):
  - The queue item is `AudioQueueTrack` (`audioPlayer.ts`: `releaseId`, `trackIndex`, `chunks`, ...).
  - `startCurrentTrack()` always calls `streamFreetunesTrack(...)`.
  - `syncPlayerBar()` sets title/artist (`cleanText` masks), prev/next `disabled`, and the queue pill.
  - `#gap-seek` / `#gap-time` are updated from `timeupdate`; `effectiveDuration()` falls back to `durationMs`.
  - `createMusicPage` returns `{open, playTrack, queueTrack}`.
  - A live item needs one branch in each of these, not a second player.
- **Not verified, the first risk.** The node-served page is a sandboxed frame on `http://127.0.0.1:7509`. Whether
  its CSP (freenet-core) and WebKitGTK/GStreamer let `<audio>` play `http://127.0.0.1:<other port>/...` Ogg/Opus has
  not been tested. It can be tested without code (p2-test-0). macOS WKWebView Ogg/Opus support is also uncertain.
- **Moderation today.** `moderation.ts` has no audio analysis. Live audio cannot be screened on the device.

### Plan
One host op, one host event, one new Rust module, and a live branch in the existing player.

Reuse (do not rewrite):
- **Host:** `rtc_client::connect` / `Client::open` / `send` / `reset` and `SessionEvent`; `NodeHost::call_needs_node`,
  `readiness`, `access(Client::Native)` and `call_ended`; `HostAction::OpenApproval` for local-node approval;
  `post_rtc_to_page`; `rtc_node::random_token`; `rtc::media::io::ogg_writer::OggWriter` and `rtc::rtp::Packet`.
- **Page:** the `rtcHost()` / `readRtcEvent` / `request()` pattern; `readCaps()` in `calls.ts`; phase 1
  `sharedInvite` decoding in `sporeRadio.ts`; `sporeRadioCard` / `fillSporeRadio`; `confirmDialog`; `safeStorage` +
  `storageKeys.ts`; `musicPage.ts` player bar and `audioPlayer.ts` queue; `maskText` / `cleanText`.

Wire (no Freenet contract or record change, nothing stored on the network; old pages and hosts ignore the new
op/event/capability):
- Capability: `capabilities_json` gains `"radio": has_rtc_node()`. Pages check it with `hasRadioHost()`.
- Page -> host: `{v:1, op:"radio", peer, hint, stream}`, the decoded invite (the page decodes; Rust needs no base64).
  The host validates it:
  - `peer`: base58 `[1-9A-HJ-NP-Za-km-z]`, 30 to 128 characters;
  - `hint` and `stream`: printable ASCII, at most 2048 bytes each, `""` = none;
  - the whole message: at most `MAX_RTC_MESSAGE_BYTES`.

  A new `radio` replaces the current one: one station at a time. There is no stop op: the host stops when its
  stream has had no HTTP client for 15 s (player closed, another track, page reload), and also when nobody connects
  within 15 s of `playing`.
- Host -> page: `{v:1, ev:"radio", state:"playing"|"ended"|"error", url, route, error}`, one per request
  (`playing` or `error`), then `ended` when the DJ goes away for good.
  - `url` is `http://127.0.0.1:<port>/<64 hex token>`. The page's `readRtcEvent` accepts only that exact shape.
  - `route` is `"relay"|"direct"|null`.
  - `error` is short text, never a token.

Host files, all [core]:
- `apps/desktop/src/rtc_client.rs`:
  - `pub const SPORE_RADIO_PREFIX = "/spore/radio/"`. `hello_request` scopes become
    `[PROTOCOL_PREFIX, SPORE_RADIO_PREFIX]` (the grant widening; the built-in node's `--token` covers it).
  - `subscribe_request(id, ticket)` and `Client::subscribe(ticket) -> Result<u32, RtcError>`, as `open`.
  - `FakeNode` answers `subscribe` with a `ch`, and its tests are updated.
- `apps/desktop/src/rtc_node.rs`: `random_token` becomes `pub(crate)`. Nothing else changes.
- `apps/desktop/src/radio.rs` (new), the only real new code:
  - `Request::parse(&Value)`: the validation above.
  - `Stream`, the loopback server:
    - binds `127.0.0.1:0` (never `0.0.0.0`) and makes a token;
    - for `GET /<token>`: `200`, `Content-Type: audio/ogg`, `Cache-Control: no-store`, `Connection: close`;
      anything else gets `404` and is closed; `Range` is ignored (live);
    - each client gets its own `OggWriter` over a `Write` that forwards to that client's socket task, fed from a
      `tokio::sync::broadcast<Bytes>` of Opus packets (`Lagged` = skip, it is live), building
      `rtp::Packet { header.timestamp += 960, payload }`;
    - caps: at most 4 clients, a 4 KiB request head, a 5 s head timeout;
    - tracks "no client for 15 s".
  - `listen(access, request, events) -> Radio`, the listener task:
    - `connect` (on a challenge, send `Event::Approval(ui)`);
    - make the ticket once;
    - `stream` non-empty: `subscribe`; on failure, or `Closed{error: Some}`, go direct;
    - otherwise go direct: `open(peer, "/spore/radio/1", hint)` and `send(ticket)`;
    - while on the relay, presence: `open` + `send("<ticket> stream")`, retried every 10 s; a message on it is the
      new stream ticket, so subscribe to it;
    - `Data` on the audio `ch` goes to the broadcast; `Eof`/`Closed` on the direct channel, or `Gone`, is `ended`.
  - Dropping `Radio` resets the channels, closes the session and stops the server.
  - `Event = Playing{url, route} | Ended(String) | Error(String) | Approval(String)`.
- `apps/desktop/src/rtc_host.rs`: `PageRequest::Radio(radio::Request)` in `parse_request` (`op:"radio"`) and
  `radio_json(&radio::Event)` for the page event.
- `apps/desktop/src/web.rs`:
  - `Ui::Radio(radio::Event)`, `radio: Option<radio::Radio>`, and a `radio_waiting: Option<Request>` slot;
  - on `PageRequest::Radio`: `host.call_needs_node()`:
    - Ready: `radio::listen(host.access(Client::Native)…)`;
    - Pending: keep the request and start it in the existing `NodeStarted` branch;
    - Failed: post `error`;
  - `host.configure(cfg, …, relay.busy() || radio.is_some())`;
  - on `Ended`/`Error`/idle: drop the radio and run `host.call_ended(call_backends())`;
  - `Approval(ui)`: `launch_externally` after `rtc_host::is_approval_url`, as calls do;
  - `capabilities_json` gets `"radio"`.
- `apps/desktop/src/lib.rs`: `mod radio;`.

Page files, [core]:
- `ui/src/rtcHost.ts`:
  - `{op:"radio"; peer; hint; stream}` in `RtcHostMessage`;
  - an `RtcRadio` type and `readRadio` in `readRtcEvent` (url regex `^http://127\.0\.0\.1:\d{1,5}/[0-9a-f]{64}$`,
    else null);
  - `request()` generalized to take the message, and `requestRadio(invite, timeoutMs = 30_000)` resolves on the
    first `radio` event (`playing`/`error`) or null;
  - `onRadioEvent(cb)` for the later `ended`.
- `ui/src/calls.ts`: `export const hasRadioHost = () => readCaps()?.radio === true;` (one line, next to `hasDualHost`).
- `ui/src/sporeRadio.ts`:
  - `decodeSporeInvite(invite) -> {peer, hint, stream} | null`, which `sharedInvite` then uses itself;
  - `sporeRadioCard` gets a hidden **Listen in Radica** button `.spore-radio-app-btn`; `fillSporeRadio` shows it,
    with `data-invite`, when online + invite + `setInAppListen(true)` was called (desktop with `hasRadioHost()`);
  - the switch `getRadioInApp()` / `setRadioInApp(on)` over key `radica_radio_in_app`.
- `ui/src/storageKeys.ts`: register `radica_radio_in_app` like the calls switch key (device-only, not hash-safe).
- `ui/src/audioPlayer.ts`:
  - `AudioQueueTrack.live?: string` (the loopback URL);
  - `playInQueue` / `enqueueInQueue` drop any other `live` item, so a stale stream never stays in the queue and
    autoplay never lands on it;
  - `nextQueueIndex` skips nothing new.

Page files, [ui]:
- `ui/src/musicPage.ts`:
  - `playLive({room, title, dj, url})` -> `playTrack({releaseId: "spore:" + room, trackIndex: 0, params: "",
    title, artist: dj, releaseTitle: "Spore Radio", durationMs: 0, chunks: [], live: url})`;
  - `startCurrentTrack`: when `track.live`, `audioEl.src = track.live; audioEl.play()` instead of
    `streamFreetunesTrack`;
  - `syncPlayerBar`: when live, prev/next/queue pill hidden, `#gap-seek` disabled, `#gap-time` = "LIVE"; the
    `timeupdate` and seek handlers leave it alone;
  - `error`/`ended` on a live item: toast "The station is off air" and end the item;
  - return `playLive` (and `stopLive(room)` for moderation).
- `ui/src/main.ts`:
  - `setInAppListen(hasRadioHost())` at init;
  - one delegated click on `.spore-radio-app-btn` (feed, chat and Radio modal cards alike):
    - if `!getRadioInApp()`: `confirmDialog` with the IP warning; yes -> `setRadioInApp(true)`;
    - then `requestRadio(decodeSporeInvite(invite))`;
    - `playing` -> `music.playLive` with masked station/DJ text;
    - `error`/null -> toast pointing to **Listen in browser** / **Tune In on Spore**;
  - `onRadioEvent` `ended` -> `stopLive`;
  - Radio modal **Hide station** / **Report** on the playing room -> `stopLive(room)`;
  - the settings toggle wiring.
- `ui/index.html`:
  - Settings `#radio-inapp-block` (hidden unless `hasRadioHost()`), placed after the libp2p calls block:
    checkbox `#radio-inapp-toggle` "Listen to Spore radio in Radica", note: "Goes through rtc-node: the DJ and the
    libp2p relays see your IP address. The first start downloads rtc-node (about 43 MB).";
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
- The loopback server binds `127.0.0.1` only, with a random 256-bit path token, and refuses every other path.
- The token never goes to logs or the Debug view (`radio_json` sends the URL to the page only).
- rtc-node runs only while listening, unless calls keep it on.

CONTEXT.md terms (added in this pass): Radio stream, Live item.

### Tasks
- [ ] [test] p2-test-0: spike, run before p2-core-2. In the headless harness (`npm run app:testnet-headless -- --hold`, own `RADICA_HARNESS_PORT`, never 7509/7510), serve any stereo `.opus`/`.ogg` file from `python3 -m http.server --bind 127.0.0.1 <free port>`. Then `ctl eval` in the node-served page sets `#global-audio-el.src` to it and records `canplay`/`playing` vs `error` (+ `error.code`). Write the result under this task. If it fails (CSP or codec), stop and hand back to the architect: option B needs another URL path, or option A.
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
- [ ] [core] p2-core-1: `rtc_client.rs`: `SPORE_RADIO_PREFIX`, hello scopes `["/radica/", "/spore/radio/"]`, `subscribe_request` + `Client::subscribe`, `FakeNode` `subscribe` (reply `ch`, then data frames via `channel_event`), and the hello test updated. `rtc_node.rs`: `random_token` becomes `pub(crate)`.
- [ ] [core] p2-core-2: `radio.rs` `Stream`: loopback Ogg/Opus server (`127.0.0.1:0`, token path, 404 for others, `audio/ogg` close-delimited, one `rtc::media::io::ogg_writer::OggWriter` per client fed from a `broadcast<Bytes>`, +960 per packet, 4-client/4 KiB/5 s caps, idle-15 s signal) (after: p2-test-0).
- [ ] [core] p2-core-3: `radio.rs` `Request::parse` + `listen()`: connect (approval event), ticket, subscribe-first / direct fallback / presence + follow-the-new-ticket, packets into the broadcast, `Event`s, cleanup on drop (after: p2-core-1, p2-core-2).
- [ ] [core] p2-core-4: `rtc_host.rs` `PageRequest::Radio` + `radio_json`; `web.rs` wiring (node on demand via `call_needs_node`, pending start in `NodeStarted`, `call_active` includes radio, `call_ended` on stop, approval open, `capabilities_json.radio`); `lib.rs` `mod radio` (after: p2-core-3).
- [ ] [core] p2-core-5: page core: `rtcHost.ts` radio op/event (`readRadio` URL shape check, generalized `request`, `requestRadio`, `onRadioEvent`); `calls.ts` `hasRadioHost`; `sporeRadio.ts` `decodeSporeInvite` (used by `sharedInvite`), hidden `.spore-radio-app-btn` + `setInAppListen`, `getRadioInApp`/`setRadioInApp`; `storageKeys.ts` `radica_radio_in_app`; `audioPlayer.ts` `live?` + other live items dropped in `playInQueue`/`enqueueInQueue`. Independent of the Rust tasks (contract above).
- [ ] [ui] p2-ui-1: `musicPage.ts` live item: `playLive`, `stopLive`, live branch in `startCurrentTrack` / `syncPlayerBar` / timeupdate / seek, LIVE text, prev/next/pill hidden, off-air toast on `error`/`ended` (after: p2-core-5).
- [ ] [ui] p2-ui-2: `main.ts`: `setInAppListen(hasRadioHost())`, delegated `.spore-radio-app-btn` click (first-use IP confirm -> `setRadioInApp`, `requestRadio`, `playLive`, error toast), `onRadioEvent` ended -> `stopLive`, stop on Hide/Report of the playing room, settings toggle. `index.html`: `#radio-inapp-block`, CSS, `#guide-modal` Radio paragraph (after: p2-ui-1, phase 1 ui-1 and ui-2, which touch the same files).
- [ ] [ui] p2-ui-3: `updates.ts` entry (Listen in Radica on desktop, where to turn it on, IP note, the web build keeps Listen in browser) (after: p2-ui-2).
- [ ] [test] p2-test-1: Rust unit tests, `npm run test:app` (`cargo test --manifest-path apps/Cargo.toml`; starts no app and no display, so it is safe outside the harness) (after: p2-core-4):
  - hello scopes and the `subscribe` request shape;
  - `Request::parse` rejects a bad peer, an oversized/control-char hint or stream, and a missing field;
  - `Stream`: wrong token -> 404; right token -> `audio/ogg`, body starts `OggS` + `OpusHead` (2 channels, 48 kHz); a fed packet -> a page with granule +960; no `0.0.0.0` bind; idle signal;
  - `listen` against `FakeNode`: `stream` -> subscribe; a subscribe error -> direct open with the ticket sent; `Closed{error}` -> direct; a presence message -> re-subscribe; `Eof` on direct -> `Ended`;
  - `parse_request` `radio` valid/invalid; `capabilities_json` has `radio`.
- [ ] [test] p2-test-2: TS unit tests (after: p2-core-5):
  - `ui/tests/rtcHost.test.ts` (new): `readRtcEvent` radio accepts only `http://127.0.0.1:<port>/<64 hex>`; https, another host, a path suffix and a query are all null; `requestRadio` resolves on playing/error and returns null on timeout and without a bridge;
  - `sporeRadio.test.ts`: `decodeSporeInvite` (valid; ticketed and malformed -> null); the app button stays hidden unless online + invite + `setInAppListen(true)`; the switch defaults to off;
  - `audioPlayer.test.ts`: a new live item drops the old one, and FreeTunes items stay.
- [ ] [test] p2-test-3: final checks (after: p2-ui-3, p2-test-1, p2-test-2):
  - `npm test`, `npm run build`, `npm run test:app`;
  - the CI e2e subset touched by the scope change, inside `nix develop .#e2e`: `npm run ci:e2e -- --only desktop-test,desktop-build,e2e-call,e2e-call-hangup` with your own `RADICA_HARNESS_PORT`;
  - check the 3 moderation layers and the privacy points above;
  - `CHANGELOG.md`, and `README.md` (Spore line: in-app listening on desktop);
  - close the spec if phase 1 is closed too.
  - Not testable in CI: a real Spore broadcast (no Spore DJ in the harness). Ask the maintainer for one manual listen to a live station (relay and direct) on Linux, and on macOS if possible.
