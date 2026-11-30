# TASK-026: Radica ↔ Matrix bridge (self-hosted, per user)

## Context & Goal
Adoption: people stay on Telegram, WhatsApp, Signal, Discord. Instead of one bridge per network, Radica gets **one bridge to Matrix**; the existing mautrix bridges (Telegram, WhatsApp, Signal, Discord…) then connect Radica to every network Matrix reaches. Maintainer decision (2026-11-30): option 3 of the bridge discussion, shipped as a **product the user runs for themselves** — whoever wants to forward their messages runs the bridge (Docker, like `attester/`), with their own Matrix account/homeserver and their own Radica bridge key. No central Radica-run bridge.

Existing pattern to reuse: **The Gardener** (`attester/`): a Node service with its own Radica key that joins native E2EE rooms, decrypts `sym:` messages (`attester/src/roomCrypto.js`), posts, and is shown to members with a transparent badge; removing it rotates the room key.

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
⚪ **TODO** (2026-11-30)
