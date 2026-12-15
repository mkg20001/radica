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
⚪ TODO
