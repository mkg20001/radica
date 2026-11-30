# TASK-026: Radica ↔ Matrix bridge (self-hosted, per user)

## Context & Goal
Adoption: people stay on Telegram, WhatsApp, Signal, Discord. Instead of one bridge per network, Radica gets **one bridge to Matrix**; the existing mautrix bridges (Telegram, WhatsApp, Signal, Discord…) then connect Radica to every network Matrix reaches. Maintainer decision (2026-11-30): option 3 of the bridge discussion, shipped as a **product the user runs for themselves** — whoever wants to forward their messages runs the bridge (Docker, like `attester/`), with their own Matrix account/homeserver and their own Radica bridge key. No central Radica-run bridge.

Existing pattern to reuse: **The Gardener** (`attester/`): a Node service with its own Radica key that joins native E2EE rooms, decrypts `sym:` messages (`attester/src/roomCrypto.js`), posts, and is shown to members with a transparent badge; removing it rotates the room key.

## Reality check (2026-11-30)

How The Gardener works today, end to end:
- **Opt-in**: `privateRooms.ts` `addGardenerToPrivateRoom` (via `freenet.ts`) seals the room key to the bot (`encryptRoomKeyForPeer` to `encPubOf(bot)`, which falls back to the bare ed25519 key when the bot has no profile), adds it to `members` **and `moderators`**, republishes `private_room` (creator only), appends signed `room_gardener {roomId, on:true, target, encrypted_key, inviter_enc_pub}` to `room/<id>` and `room_invite` to `inbox/<bot>`.
- **Fold**: `shared/roomFold.js` `foldRoom` / `roomJoinProofs` (used by `ui/src/logfold.ts` and `attester/src/moderator.js`). `room_gardener` is accepted **only if authored by `RADICA_MAINTAINER` and the target is in `AI_REPORTERS`**, so it cannot be reused for a user-run key. `gardener_enc_pub` remembers the key that sealed the bot's copy; `room_kick` clears it and installs the rotated `encrypted_keys` + `keys_enc_pub`. `roomJoinProofs` lists the Gardener as creator-authorized so later kicks re-key it.
- **Service**: `attester/src/main.js` talks to the local node through `FreenetWsApi` from `@freenetorg/freenet-stdlib` (WebSocket `ws://127.0.0.1:7509/v1/contract/command`, docker `network_mode: service:freenet`). It **polls** (`getEntries` = `GetRequest` of the whole log, no subscription) and writes with `append` (PUT if the log is new, else `DeltaUpdate`). Log keys are `blake3(log.wasm hash || "radica/<name>|<APP>")`. These helpers are inline in `main.js`, which has top-level side effects, so another package cannot import them today.
- **Room message**: a `chat` entry `{type:"chat", message}` signed as a log entry by `core.js` `signEntry` (`logEntryMessage2`, PoW on logs not named after the author, so every room append costs PoW), where `message = {id, room_id, private_room_id, sender, text:"sym:<iv>:<ct>", timestamp, sig}` and `sig` signs `${id}:${roomId}:${sender}:privateroom:${plaintext}:${timestamp}` (`signPrivateRoomMessage`). Decryption: `roomCrypto.js` `decryptRoomKey` (candidates `gardener_enc_pub`, `keys_enc_pub`, `creator_enc_pub`, `creator`) then `decryptWithSymmetricKey`.
- **Removal**: `room_kick` by creator or moderator, with a fresh key sealed to the remaining members (creator-listed or proven by `room_join.key_proof`). The UI path is `kickMemberFromPrivateRoom`; the attester has its own copy in `roomModPass`.
- **UI**: `messengerChat.ts` `isRoomGardenerActive` drives the `🌱 AI Mod` tag in the room list (~l.1838), the header banner (~l.2020), the safety card notice (~l.2807) and the `[data-room-gardener]` tile/handler (~l.2785, ~l.3854). Classic and Messenger both get room messages from `main.ts` ~l.9663, which already drops hidden authors (`isHiddenAuthor`); **room bubbles have no Report action and no reported/held filtering today**.
- `log-contract` does not validate body types: a new `room_bridge` entry needs **no contract change and no `legacy.ts` hash**.

Consequences for the bridge:
- Reuse: `shared/roomFold.js` (extend), `attester/src/roomCrypto.js` (all crypto), `attester/src/core.js` `signEntry`, the attester's Freenet helpers (after extracting them), the kick + key rotation path unchanged, the Gardener badge/tile pattern, `moderationPolicy.ts`, `maskProfanity`, `freenet.reportPost`.
- Add: a generic, owner-authorized **`room_bridge`** event (not maintainer-gated, bridge is a **member, not a moderator**: least privilege), a `bridges` map on `PrivateRoom`, a relay text format, the `bridge-matrix/` service, and Report/Hide on bridged bubbles.
- Requirement 1 narrowed: v1 bridges **native groups only**. Channels are deferred (inbound Matrix posts would need the bridge to be a channel moderator). No product decision blocks v1; the choices are listed under Open questions with defaults.

## Requirements
1. **Scope v1** (architect may narrow): bridge **native Radica groups** (and optionally broadcast channels) to Matrix rooms, both directions, text first; media if cheap. DMs and Secret Chats are **out of scope** (they would break the Secret Chat promise).
2. **Self-hosted product**: a new package (e.g. `bridge-matrix/`) with Dockerfile + docker-compose + README, config by env (Matrix homeserver URL, appservice or bot account, Radica key seed, which rooms to bridge). Runs next to the user's Freenet node.
3. **Opt-in and transparency**: a Radica room is bridged only if its owner/moderator adds the bridge key (like `room_gardener`); every member sees a "🌉 Bridged to Matrix" badge and that the bridge reads messages in clear; removing the bridge rotates the room key (reuse `roomJoinProofs` / `room_kick`).
4. **Identity**: messages from Matrix appear in Radica as from the bridge key with the sender's display name (relay-bot style, `[Matrix] Name:` or a structured field); Radica messages appear in Matrix with the Radica display name. Architect decides relay bot vs appservice puppets for v1 (default: relay bot, simplest).
5. **Moderation, all 3 layers** (AGENTS.md): inbound Matrix content is user-generated content shown in Radica — on-device checks on images/text, WoT/curator/AI filtering, Report + Hide Author must work on bridged messages.
6. **Security**: the bridge's Radica key and Matrix token never leave the user's machine; no secrets in the repo; signed Radica events validated exactly like any member's.
7. **Testing & Verification**: unit tests for the message mapping (Radica ↔ Matrix event shapes, loop prevention so a relayed message is not relayed back), a local integration test if feasible (e.g. a Synapse/conduit container in CI is optional — architect decides); `npm test`, `npm run build`.
8. Docs: README (Ecosystem section), CONTEXT.md (Bridge terms), `updates.ts`, `#guide-modal` (how a room owner enables a bridge), CHANGELOG.

## Status
🟡 **IN_PROGRESS** (2026-11-30): planned by the architect, v1 tasks open.

## Plan

### v1 scope
In: native Radica groups (`privroom_…`, not channels, not River) <-> one **unencrypted** Matrix room each; text both ways; inbound Matrix redactions; relay-bot identity; owner opt-in, badge, removal by kick; self-hosted Docker package.
Deferred (v2+): channels (outbound only first); media (v1 sends a placeholder each way); edits both ways; Radica deletes -> Matrix redactions; encrypted Matrix rooms; appservice / puppets (one Matrix ghost per Radica user); per-Matrix-sender Hide; subscriptions instead of polling; CI integration test with a homeserver container.

### Matrix side (from knowledge, not verified online in this session)
- **Bot account, not appservice**, for v1: an appservice needs a registration file on the homeserver (admin access); a bot account (access token) works on any homeserver, including matrix.org. Puppets need an appservice: deferred.
- **No Matrix SDK in v1**: the bridge needs 5 Client-Server endpoints (`/account/whoami`, `/sync` long-poll with a filter, `PUT /rooms/{id}/send/m.room.message/{txnId}`, `POST /join/{room}`, `GET /rooms/{id}/state/m.room.encryption`), done with Node's `fetch`. Zero new dependencies.
- **E2EE**: bots in encrypted Matrix rooms need Olm/Megolm (in practice the Rust crypto: `@matrix-org/matrix-sdk-crypto-nodejs` with `matrix-bot-sdk`, or `matrix-js-sdk`'s rust-crypto WASM), plus device verification and key backup. v1 **refuses encrypted Matrix rooms** (state `m.room.encryption` present -> log an error, skip the room). This matches the transparency promise anyway: a bridged room is no longer end-to-end encrypted beyond the bridge.
- **mautrix** (Telegram, WhatsApp, Signal, Discord…): the operator runs a mautrix bridge on their homeserver, logs it into their own account on that network, invites the Radica bridge bot into the portal room and turns on relay mode on that portal (the command differs by version, `set-relay` on the newer bridgev2 bridges), so the bot's messages go out through the operator's account with the bot's name as prefix. Portal rooms are unencrypted unless the mautrix config turns encryption on. Exact commands and defaults are **unverified** and version-dependent: the README links to the mautrix docs rather than copying them.
- **Licenses** (from memory, unverified): `matrix-js-sdk` Apache-2.0, `matrix-bot-sdk` MIT, `@matrix-org/matrix-sdk-crypto-nodejs` Apache-2.0, mautrix bridges AGPL-3.0. v1 links none of them; mautrix runs as a separate process on the operator's server, so its AGPL does not reach Radica's MIT code.

### Protocol: `room_bridge` (signed log entry on `room/<id>`)
`{type:"room_bridge", roomId, on:true, target:<bridge ed25519 hex>, encrypted_key:"e2e:…", inviter_enc_pub, net:"matrix"}`.
- Fold (`shared/roomFold.js` `foldRoom`): accepted when the author is the creator or a room moderator; target is 64-hex, not the creator; a target the room kicked is accepted only from the creator. Effect: add to `members`, set `encrypted_keys[t]`, `joined[t] = encrypted_key` (so a later creator descriptor from an old client keeps it), `room.bridges[t] = inviter_enc_pub || author`. Not added to `moderators`.
- `private_room` descriptor: keep the earlier `bridges` entries whose key is still a member (old clients republish without the field).
- `room_kick`: delete `bridges[target]`; set every remaining bridge's value to `keys_enc_pub ?? creator_enc_pub ?? creator` (the key that sealed the rotated copy).
- `roomJoinProofs`: a valid `room_bridge` adds the target to `creatorListed` so kicks of others re-key the bridge.
- No `on:false`: removal is always `room_kick` (key rotation). Optional `PrivateRoom.bridges?: Record<string, string>` (`ui/src/types.ts`, `shared/roomFold.d.ts`).
- Old records: rooms without `room_bridge` fold exactly as before. Old clients ignore the entry, see the bridge as an ordinary member and do not show the badge; that is why the bridge (a) posts a visible announcement message when it starts bridging and (b) posts a `room_join` with `key_proof` so old clients' kicks still re-key it instead of silently dropping it.
- `attester/src/roomCrypto.js` `decryptRoomKey`: add `room.bridges?.[me]` to the candidate list.

### Relay text (`shared/bridge.js`, zero-dependency, used by service and UI)
- Matrix -> Radica plaintext: `[Matrix] <name>: <text>`; name = Matrix display name or localpart, newlines, `[`, `]` and `:` removed, max 64 chars; text max 4000 chars; Matrix reply fallback (leading `> ` lines and the blank line after) stripped; non-text msgtypes -> `[Matrix] <name>: sent a <image|file|video|audio> (not bridged)`; `m.notice` and edits (`m.relates_to.rel_type == "m.replace"`) skipped.
- Radica -> Matrix: `m.text`, `body: "<name>: <text>"`, `org.radica.bridge: {room, msg_id}` in content, `txnId = <radica msg id>` (the homeserver drops repeats of the same txnId, so a retry cannot double-post). Name = the sender's profile `display_name` only when the profile signature verifies (reuse `verifyProfileEncPub`), else the first 8 hex of the key. `[radica-cm1:…]` media tags -> `[media, open in Radica]`.
- `parseRelay(text)` returns `{net, name, text}`; the UI applies it **only when the sender is in `room.bridges`**, so a member cannot fake a Matrix user.
- **Loop guards** (pure functions): Radica -> Matrix skips any message whose sender is in `room.bridges` (this bridge or another one); Matrix -> Radica skips events from the bot's own mxid, events carrying `org.radica.bridge`, and `m.notice`.

### Service `bridge-matrix/` (Node ESM, like `attester/`)
- `attester/src/freenetLog.js` (new, extracted from `attester/src/main.js`): `openLogs({nodeWs, app, logWasm, feedWasm})` -> `{connect, getEntries, append, getFeed}`; `main.js` imports it, behaviour unchanged. The bridge imports it plus `roomCrypto.js`, `core.js` and `shared/` by relative path, as the attester does with `shared/`.
- `src/config.js`: env -> config. `MATRIX_HOMESERVER`, `MATRIX_ACCESS_TOKEN` (required), `BRIDGE_ROOMS="privroom_a=!x:server,privroom_b=#alias:server"` (1:1, duplicates rejected), `FREENET_WS`, `RADICA_APP`, `DATA_DIR=/data`, `POLL_MS=5000`, `MATRIX_MAX_PER_MIN=30`, `RADICA_MAX_PER_MIN=20` (per room). The token is never logged.
- `src/matrix.js`: the fetch client; 429 -> wait `retry_after_ms`; 5xx/network -> exponential backoff (1 s .. 5 min).
- `src/relay.js`: pure pipeline steps (which Radica messages to send, which Matrix events to post), the core unit-test target.
- `src/main.js`: loop. Keys: `bridge.key` generated in `DATA_DIR` (mode 600, like `attester.key`), never in the repo or the image; the pubkey is printed at start for the owner to paste. Startup: read `inbox/<me>` and log every room that invited it (id + inviter) so the operator can fill `BRIDGE_ROOMS`. A room is bridged only when **both** hold: it is in `BRIDGE_ROOMS` (operator consent) and the folded room has `bridges[me]` (owner consent). First time per room: post `room_join` (key_proof) and the announcement `🌉 This group is bridged to Matrix. The bridge reads messages in clear and posts them to a Matrix room; remove the bridge member to stop it.`
- Radica -> Matrix: every `POLL_MS`, `getEntries(room/<id>)`, fold, `decryptRoomKey`, take `chat` messages newer than the room's cursor (first run: cursor = now, no backfill), apply the loop guard and the deleted-message rule from `freshRoomMessages`, send. Advance the cursor and `seen` only after a 200.
- Matrix -> Radica: `/sync?since=` (first run: `timeout=0` with timeline limit 0, keep `next_batch`, relay nothing), filter to the bridged rooms; each event -> `signPrivateRoomMessage` (moved from `main.js` into `freenetLog.js` by core-3) -> `append`. Redaction of an event we relayed -> `chat_delete` for our message. Persist `next_batch` only after every event of the batch is appended; failures stay in a persisted queue and retry next tick.
- State `DATA_DIR/bridge.json` (atomic tmp+rename like `writeJsonAtomic`): `{since, rooms:{[id]:{cursor, seen:[…last 2000], mx2rad:{eventId:msgId}}}, queue:[…]}`.
- Room key rotated (kick of someone else): the next fold gives the new key. Bridge kicked: `bridges[me]` gone -> stop the room, log it, keep state.
- Freenet socket closed -> reconnect as the attester does. Rate limits: outbound token bucket + 429 handling; inbound per-room cap (overflow waits in the queue); PoW per append limits it too.
- Packaging: `package.json` (no dependencies of its own; the image installs `attester/` dependencies, whose `node_modules` the relative imports resolve to), `Dockerfile` (build context = repo root, like `attester/Dockerfile`), `docker-compose.yml` (own `freenet` service, or join an existing one via `network_mode`), `.env.example`, `README.md` (setup, Matrix bot account, mautrix walkthrough, security notes). `.gitignore`: `bridge-matrix/.env`, `bridge-matrix/data/`.

### Radica UI
- `privateRooms.ts` `addBridgeToPrivateRoom(identity, roomId, bridgePk)`: creator or moderator, native groups only, refuses the creator's own key, `AI_REPORTERS` keys and malformed keys; seals the key, appends `room_bridge` + `room_invite` to `inbox/<bridge>`; `mergeRemotePrivateRooms` carries `bridges` like `gardener_enc_pub`. `freenet.ts` passthrough. Removal reuses `kickMemberFromPrivateRoom`.
- `ui/src/bridge.ts` (pure): `roomBridges(room)`, `isBridgeSender(room, pk)`, `bridgedView(msg, room)` -> `{name, net, text} | null`, `isRoomMessageHidden(msg, room, {policy, held, me})` (own messages always shown; hidden author; reported target `<sender>:<msgId>`; AI held target).
- `messengerChat.ts`: `🌉 Bridged` tag in the room list and the header banner next to the Gardener ones; safety-card notice ("A Matrix bridge is a member of this group: it reads messages in clear and copies them to a Matrix room and every network bridged to it."); member tiles label bridges "🌉 Matrix bridge"; owner/mod tile `[data-room-bridge]` -> house dialog (`dialogs.ts`, no native prompt) asking for the bridge key with that warning -> `addBridgeToPrivateRoom`; remove -> `confirmDialog` "Remove the Matrix bridge and rotate the encryption key?" -> kick. Bridged bubbles: author line `<name> · via Matrix 🌉`, text through `maskProfanity` when `maskBadWords` is on, and **Report** / **Hide bridge** actions.
- `main.ts` ~l.9663: replace the hidden-author filter with `isRoomMessageHidden`, so Classic and Messenger both drop reported and held messages; Classic bubbles get the same `via Matrix` label.

### Moderation, 3 layers (for inbound Matrix content)
1. On-device: bridged text goes through `maskProfanity` when the reader has `maskBadWords` on. No images arrive in v1 (placeholder only), so `analyzeImageFile` has nothing to scan until media lands; v2 media must call it.
2. Curator / WoT / AI: `isRoomMessageHidden` drops hidden authors (hiding the bridge key hides everything it relays), messages reported by trusted curators (`reportedBy`, target `<bridgePk>:<msgId>`) and AI holds (`aiHeldTargets()`); the author sees their own. If The Gardener is also in the room, it moderates bridged messages like any member's (it can warn or kick the bridge).
3. Manual: Report (`freenet.reportPost(bridgePk, msgId, reason)`, private-room content, so `toModerators=false`) and Hide (hides the bridge key) on bridged bubbles; room moderators can delete them (`chat_delete`) or remove the bridge (kick + rotation). Banning a single Matrix user is done in the Matrix room by its owner.

### New `CONTEXT.md` terms
Matrix bridge, Bridge key, `room_bridge`, Relay line, Loop guard, Two-party consent.

## Tasks

- [x] [core] core-1: `shared/roomFold.js` + `shared/roomFold.d.ts` + `ui/src/types.ts` (`PrivateRoom.bridges`): `room_bridge` in `foldRoom` (auth, members, `joined`, `bridges`; descriptor keeps bridges; kick drops and re-points them) and in `roomJoinProofs`.
  > fix (hardening): `room_bridge` is ignored when the target is already a member and not already a bridge (idempotent re-add kept; kicked-target rule unchanged); `roomJoinProofs` does not promote a link-joined member (`joinProofs`) via `room_bridge`. Prevents a moderator turning a human member into a bridge so their own messages render as `[Matrix] Name:` (spoofing). Tests in `ui/tests/roomBridge.test.ts`.
- [x] [core] core-2: `shared/bridge.js` + `shared/bridge.d.ts`: `relayText`, `parseRelay`, `cleanName`, `stripReplyFallback`, `matrixToRadica(event, botMxid)` (null when guarded), `radicaToMatrix(msg, name, roomId)`, `skipOutbound(sender, bridges)`.
- [x] [core] core-3: `attester/src/freenetLog.js` (new) extracted from `attester/src/main.js` (`connect`, `getEntries`, `append`, `getFeed`, `signPrivateRoomMessage`); `main.js` imports it; `attester/src/roomCrypto.js` `decryptRoomKey` also tries `room.bridges?.[me]`.
- [x] [core] core-4: `ui/src/privateRooms.ts` `addBridgeToPrivateRoom` + carry `bridges` in `mergeRemotePrivateRooms`; `ui/src/freenet.ts` passthrough. (after: core-1)
  > fix (hardening): `addBridgeToPrivateRoom` throws "This key is already a room member: a bridge needs its own dedicated key" when the key is a non-bridge member.
- [x] [core] core-5: `ui/src/bridge.ts` (pure): `roomBridges`, `isBridgeSender`, `bridgedView`, `isRoomMessageHidden`. (after: core-1, core-2)
- [x] [core] core-6: `bridge-matrix/src/matrix.js` (fetch client: whoami, filtered sync, send with txnId, join, encryption check, 429/backoff) + `bridge-matrix/src/config.js` (env parse, `BRIDGE_ROOMS` validation).
- [x] [core] core-7: `bridge-matrix/src/relay.js` (pure: outbound selection with cursor/seen/guards, inbound event -> entry plan, redaction -> delete, state shape) + `bridge-matrix/src/main.js` (loop, key file, inbox listing, two-party consent check, announcement + `room_join`, queue, rate limits, atomic state). (after: core-2, core-3, core-6)
- [ ] [core] core-8: `bridge-matrix/package.json`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `README.md` (setup, mautrix walkthrough marked "check your bridge version", security); root `.gitignore` entries. (after: core-7)
  > note (core-7): `bridge-matrix/package.json` needs `"type": "module"` and no dependencies. Bare imports only resolve from files under `attester/` (its `node_modules`), so bridge-matrix code and tests import `@noble/*` etc. by relative path or not at all (main.js uses node:crypto). Docker (context = repo root) must copy: `shared/`, `donate-app/src/lib.js` + `donate-app/src/config.js` (imported by `attester/src/core.js`), `ui/src/wasm/log.wasm` + `contract.wasm`, `attester/package.json` + lock then `npm ci --omit=dev`, `attester/src/` (core.js, freenetLog.js, roomCrypto.js are used), `bridge-matrix/src/`; WORKDIR `/app/bridge-matrix`, `CMD node src/main.js`, volume on `DATA_DIR=/data` (holds `bridge.key` mode 600 and `bridge.json`).
- [~] ui [ui] ui-1: `ui/src/messengerChat.ts` (+ `messengerChat.css` if needed): bridge tag, banner, safety notice, member label, `[data-room-bridge]` add/remove, bridged bubble label, `maskProfanity`, Report / Hide bridge. (after: core-4, core-5)
- [x] [ui] ui-2: `ui/src/main.ts`: `isRoomMessageHidden` in the room message filter (~l.9663); Classic bubble `via Matrix` label; pass `maskBadWords`, `reportPost`, hide handlers to Messenger deps if needed. (after: core-5)
- [ ] [ui] ui-3: `ui/index.html` `#guide-modal` `<details>` "Bridge a group to Matrix (Telegram, WhatsApp…)"; `ui/src/updates.ts` entry dated on ship day. (after: ui-1)
- [x] [test] test-1: `ui/tests/roomBridge.test.ts`: fold accepts creator/mod, rejects plain member and non-hex, mod cannot re-add a kicked key, not a moderator, kick removes and re-points, descriptor without `bridges` keeps it, `roomJoinProofs` lists it, rooms without `room_bridge` fold unchanged. (after: core-1)
- [ ] [test] test-2: `ui/tests/bridgeRelay.test.ts`: `shared/bridge.js` round trips, name sanitizing, reply fallback, media placeholder, loop guards (own mxid, `org.radica.bridge`, `m.notice`, bridge senders), `parseRelay` ignored for non-bridge senders, `isRoomMessageHidden` cases. (after: core-2, core-5)
- [ ] [test] test-3: `bridge-matrix/src/*.test.js` (stubbed `fetch` and fake log API): no backfill on first run, relayed message not relayed back, txnId retry does not double-post, 429 waits, cursor only advances on success, redaction -> `chat_delete`, room skipped without `bridges[me]` or without config, encrypted Matrix room refused; `attester/src/roomCrypto.test.js` case for the `bridges` candidate; attester `npm test` still green after the extraction. (after: core-7)
- [ ] [test] test-4: `npm test`, `npm run build`, `graphify update .`; check the 3 moderation layers and AGENTS docs (`CHANGELOG.md`, `README.md` Ecosystem); write a manual integration checklist in `bridge-matrix/README.md`'s Testing section (local Synapse or conduwuit container + Radica room, both directions, kick -> bridge stops); close the spec. (after: all)

## Open questions (2026-11-30: maintainer accepted all defaults)
1. Who may add a bridge: creator and room moderators (default), or the creator only?
2. Hide on a bridged message: hides the whole bridge (default v1); per-Matrix-sender hide in v2?
3. Show the Matrix room name/alias in the badge: no, just "Bridged to Matrix" (default); an owner-typed label later.
4. Channels: deferred (default); v2 outbound-only.
5. Relay format `[Matrix] Name: text` (default) vs a structured field: the text form stays readable in old clients.
6. History: no backfill either way (default).
7. Encrypted Matrix rooms: refused in v1 (default); v2 with Rust crypto.
8. CI homeserver integration test: no (default); manual checklist only.
