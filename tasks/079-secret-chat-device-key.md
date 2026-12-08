# TASK-079: Secret Chats break when one persona uses two devices

## Context & Goal
A Secret Chat (Double Ratchet, `secretRatchet.ts`) keeps its ratchet state on one device. When two devices decrypt
with the same key, a sender sees one key and keeps one session; whichever device of mine wrote last holds the live
ratchet and the other cannot open the replies. My own messages sent from the other device never open either.

Affected: a local identity imported on two devices (`encPub === pubkey`), and **current Viso**, which hands every
device the same shared app key (`whoiam.ts` `useAppKey`). Older Viso with one app key per device works.

Orchestrator verification (in-memory transport, every device reads as soon as a message lands, 7 messages Bob <-> web <-> android):

| Case | Result |
|---|---|
| Secret Chat, local identity, same key on 2 devices | web loses 2/7, android 4/7, Bob reads all |
| Secret Chat, current Viso (shared app key) | same as above |
| Secret Chat, old Viso (per-device app keys, announced in `devices/`) | every device reads everything |
| DM, same key on 2 devices | fine (stateless ECDH) |
| Group/channel room key, same key on 2 devices | fine |

Goal: every device of a persona reads every new Secret Chat message, without touching DMs, groups, channels, signing
or the profile.

## Requirements
1. Each device has its own Secret Chat key: random, created on the device, never in the backup file, never the Viso
   shared key. `identity.secretKey` / `identity.encPub` keep their meaning (DMs, rooms, signing, profile `enc_pub`).
2. Each device announces its Secret Chat key in `devices/<persona>` (a type of its own, so DM sealing is unchanged),
   with the same weekly heartbeat, 30-day expiry and revoke as today's device keys.
3. Secret Chat senders seal one copy per announced Secret Chat key of the peer, plus copies for my other devices
   (the existing `copies` / `ownCopies` path, `MAX_SECRET_KEYS` cap).
4. Backward compatible: messages already sealed to the identity key still open (fallback to `identity.secretKey`);
   a peer on an old client, who announces no Secret Chat key, is sealed to as today.
5. DMs, groups, channels: no behaviour change (verified by existing tests staying green).
6. Tests reproduce the bug (two devices, same identity key, local and Viso shared key) and prove it fixed; and an
   old-client peer still exchanges messages.
7. Guide text (`ui/index.html` Secret Chat section) matches the new behaviour; updates tab, CHANGELOG, CONTEXT.

Out of scope: group room keys for old per-device Viso keys (separate issue), a real two-device run on the node (tester's
manual acceptance step after merge).

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
- Repro re-run (orchestrator's in-memory test, `node --experimental-strip-types --test`): 6/6 pass, confirming the bug.
  Local identity on 2 devices: web cannot open m4, m5, android cannot open m2, m3, m6, m7. Current Viso (shared app key):
  same. Old Viso (per-device keys): every device reads everything. DM and room keys are fine. So **one key per device
  fixes it**, and the Double Ratchet code (`secretRatchet.ts`) needs no change.
- Nothing shipped yet: no `secret_device` / `secret_pub` / `secretPubsOf` in `ui/src`; last Secret Chat commits are
  TASK-061 and the copies work (`191cc774`, `9266dd31`, `a5a97db2`).
- The orchestrator's facts were checked and hold. Four more facts that shape the plan:
  1. `logfold.ts` `deviceKeyTimes` counts **every** entry by the persona with a valid `enc_pub` (it skips only
     `device_revoke`). So the new entry must **not** carry `enc_pub`, or old clients would seal DM and Secret Chat
     copies to it. It gets its own field, `secret_pub`, which old clients ignore.
  2. The ML-KEM key pair (`kemKeys(mySecretKey)`) and the AD (`myEnc`) come from the key passed to `drEncrypt` and
     `drDecrypt`. If one session uses two of my keys, the post-quantum step breaks. So **one session = one key of mine**,
     and one message is sealed with one key of mine (`enc_pub` is a single field).
  3. `chat_edit` carries `text` and `copies` but not `enc_pub`. Receivers keep the original message's `enc_pub`, so an
     edit must be sealed in the **same mode as the original** (key from `msg.enc_pub`). No wire change is needed.
  4. A local identity never writes to `devices/<pk>` today (`announceDevice` returns early), so its Devices list is
     empty. After this change each of its devices shows a Secret Chat key there.
- The DM path (`freenet.ts` `encPubsOf` ~1972, no 30-day filter) and the Secret Chat path (`secretTransport.encPubsOf`
  ~2930, `SECRET_DEVICE_TTL_MS`) are separate. Only the Secret Chat path changes.
- No product decision is pending: the design was agreed with the user.

## Plan

### Idea
Each device gets a **Secret Chat device key**: 32 random bytes made on the device, one per persona, stored in
`radica_secret_device_<me>`. Each device announces its public half in `devices/<me>` as
`{ type: "secret_device", secret_pub }`. Every message is sealed in one of two **sealing modes**, chosen per peer:
- **device mode**: the peer has announced Secret Chat keys (seen in the last 30 days, not revoked). Seal to those keys
  (up to `MAX_SECRET_KEYS`), with **my device key** (`enc_pub` = my device pub). Own copies go to my other announced
  Secret Chat keys.
- **legacy mode**: the peer announced none (old client, or not fetched yet). Exactly today's behaviour: seal to
  `encPubsOf(peer)` with `identity.secretKey`, own copies to my legacy device keys.

A session's key of mine follows from the peer key it uses: their Secret Chat key means my device key, any other key
means my identity key. The two key sets are disjoint (random keys), so sessions never mix keys. Senders on both sides
follow the same rule, so the receiver knows which key to use from the slot its copy is in.

Reading: first the copy sealed to my device key (`copies[dev.pub]`, or `text` when `to_enc_pub === dev.pub`), opened
with the device key. Otherwise everything works as today: the copy for `identity.encPub`, opened with
`identity.secretKey` (old messages and old peers). `sealedElsewhere` / `OTHER_DEVICE` treats both of my keys as "mine".

### Storage choice: durable key, not a separate `nodePut`
`radica_secret_device_<me>` is a **durable key** (`storageKeys.ts` rule, `sensitive + durable`). It is also a
**critical** key (chunk 0) and a **fast-save** key in `durable.ts`. Reason: the ratchet sessions
(`radica_secret_sessions`, durable) only work with the key that made them. A key kept apart (like `local-seed`
through `nodePut`) could come back without its sessions, or the sessions without it. In the durable package they are
restored together, at sign-in, before `secretReady` resolves.
- It is per persona, so two personas on one device never announce the same key (that would link them in public).
- Android / desktop / terminal chat: page storage already lives in the native storage blob (`radica_storage.json`,
  desktop `native_storage_script`, `~/.radica`), plus the durable copy on the node. No native code changes.
- It never leaves the device: `stateBackup.ts` `BLOCKED` gets `radica_secret_device_` (the export and import filter),
  `radica_secret_` is already `sensitive` (never in `#auth_state=` / `window.name`).
- The key may be created **only after `secretReady`** (durable restored), or a fresh key would win over the restored
  one ("the page wins") and orphan the sessions. Every Secret Chat call in `freenet.ts` already awaits `secretReady`,
  and `announceDevice` must await it too.

### Files touched
- `ui/src/logfold.ts`: `deviceKeyTimes(entries, persona, field: "enc_pub" | "secret_pub" = "enc_pub")` reads
  `b[field]`. A `secret_device` entry has no `enc_pub`, so the DM and legacy lists are unchanged. Revoke reuses
  `device_revoke { enc_pub: <key> }` (`revokedDeviceKeys` unchanged): an old client that reads it only adds an unknown
  key to its revoked set, which does no harm.
- `ui/src/secretChatTransport.ts`:
  - `export function secretDeviceKey(store, me): { secretKey: Uint8Array; pub: string }`: reads
    `radica_secret_device_<me>` (64 hex) or makes and stores a new one (`crypto.getRandomValues`, pub =
    `ed.getPublicKey`, like `getIdentity`). It is cached in memory per hex value, so `kemKeys`' `WeakMap` keeps hitting.
  - `SecretChatTransport.secretPubsOf?(pubkey): Promise<string[]>`: the peer's Secret Chat keys, newest first. It is
    **optional**: a transport without it is an old client, so the existing tests stay as "old client" coverage.
  - One helper picks the mode for a peer and returns `{ who: UserIdentity (secretKey/encPub swapped in device mode), keys,
    ownKeys }`. `sealToKeys` / `copiesOf` / `ownCopies` keep their shape but take `who` and the list of own keys.
  - `sendSecretChatMessage`: the mode comes from the recipient. `enc_pub: who.encPub`.
  - `editSecretMessage`: the mode comes from the original (`msg.enc_pub === dev.pub`, device mode, else legacy).
  - `readSecretChat`: the slot and key are chosen per message as above. `ownCopyIds` counts `copies[dev.pub]` too.
    `sealedElsewhere` excludes both of my keys. The `console.warn` line names the key used.
- `ui/src/storageKeys.ts`: `{ prefix: "radica_secret_device_", sensitive: true, durable: true }`.
- `ui/src/durable.ts`: add `radica_secret_device_` to `CRITICAL_PREFIXES` and `isFastSaveKey`.
- `ui/src/stateBackup.ts`: add `radica_secret_device_` to `BLOCKED`.
- `ui/src/freenet.ts`:
  - `deviceKeys(pubkey, maxAgeMs, field = "enc_pub")`.
  - `secretTransport.secretPubsOf = async (k) => { await this.keysFresh(k); return this.deviceKeys(k, SECRET_DEVICE_TTL_MS, "secret_pub").reverse(); }`.
  - `announceDevice`: `await this.secretReady`. Then, for every identity (local included), `refreshLog(name, true)`.
    If `secretDeviceKey(localStorage, me).pub` is not revoked and is older than `DEVICE_HEARTBEAT_MS`, append
    `{ type: "secret_device", secret_pub }`. The legacy `device` part stays as it is (including its early return).
  - `ownDevices()`: legacy keys plus Secret Chat keys, each `{ key, seen, current, secret?: true }`. For the Secret Chat
    keys, `current` = this device's Secret Chat key.
  - `revokeDevice(key)`: "That is this device" also covers this device's Secret Chat key. The entry stays
    `device_revoke { enc_pub: key }`.
- `ui/src/identity.ts` (ui), `ui/cli/chat.ts` (ui): label Secret Chat key rows ("Secret Chats") in Devices and in
  `/devices`.
- `ui/index.html` (ui): guide `Secret Chat` devices paragraph (~1475) and Identity > Devices text (~918).
- `ui/src/updates.ts` (ui), `CHANGELOG.md`, `README.md` (test), `CONTEXT.md` (done here).

### Data shape / signed messages
- New log entry in `devices/<persona>` (the log contract already checks the author, and no contract change is needed):
  `{ type: "secret_device", secret_pub: "<64 hex>" }`. Revoke: the existing `{ type: "device_revoke", enc_pub }`.
- `ChatMessage` has no new fields. In device mode, `enc_pub` / `to_enc_pub` / `copies` keys are Secret Chat keys. The
  message signature (`formatChatMessageSignatureMessage`) is unchanged and signed with `identity.sign`.
- Old records: `device` entries, legacy-mode messages and `secret:v1:` all read as today. No contract generation
  changes, so `legacy.ts` is not touched.
- Interop: old client to new client is legacy both ways (as today). New to new is device mode. A new client whose
  Secret Chat key a sender has not fetched yet gets that message in legacy mode (identity key): the old bug, for that
  message only.

### Moderation (AGENTS.md, 3 layers)
No new user content, surface or render path. Secret Chat keeps its current handling: Layer 2 `blockedBy` in
`secretChatPeers` / `addSecretChatPeer`, and the existing Report / Hide Author in the Messenger thread. Layer 1 is
unchanged, since no new upload exists. Nothing to add. The tester only checks that the existing blocked-peer tests
stay green.

### CONTEXT.md terms
**Secret Chat device key** and **Sealing mode** added. **Secret Chat copies** (its invariant) and **State backup**
(its exclusions) updated.

### Risks / limits
- Both sides must update. An old-client peer keeps today's behaviour, including the two-device bug on my side for
  what they send.
- During the switch, a persona with one updated and one old device: senders in device mode skip the old device until
  it updates (it shows `OTHER_DEVICE`). Bundled Radica / Open without Freenet runs the APK's own UI copy, which can lag.
- Two apps on **one node** (Radica + Radica Messenger side by side, or a browser tab on the desktop app's node) share
  the node's `durable:<persona>` package. A second app that starts with empty page storage restores the first one's
  key **and** sessions. This problem already exists for sessions, so it is not fixed here. Needs its own spec if it
  matters.
- Viso with old per-device keys: each device now shows two rows in Devices (message key and Secret Chat key).
  Revoking a lost device means revoking both.
- Each device now announces itself publicly (a local identity's device count becomes visible, as with Viso today).

## Tasks
- [x] [core] core-1: `ui/src/logfold.ts` `deviceKeyTimes(..., field = "enc_pub")` reading `b[field]` (default
  behaviour byte-identical).
- [x] [core] core-2: `ui/src/storageKeys.ts` rule `radica_secret_device_` (sensitive, durable); `ui/src/durable.ts`
  `CRITICAL_PREFIXES` + `isFastSaveKey`; `ui/src/stateBackup.ts` `BLOCKED` += `radica_secret_device_`.
- [x] [core] core-3: `ui/src/secretChatTransport.ts`: `secretDeviceKey(store, me)`, optional
  `SecretChatTransport.secretPubsOf`, sealing mode for send / edit (mode of the original) / own copies, two-slot read
  with fallback to `identity.secretKey`, `sealedElsewhere` for both keys. `secretRatchet.ts` is untouched.
- [x] [core] core-4 (after: core-1, core-3): `ui/src/freenet.ts`: `deviceKeys(..., field)`,
  `secretTransport.secretPubsOf`, `announceDevice` awaits `secretReady` and heartbeats `secret_device` for every
  identity, `ownDevices` adds `secret: true` rows, `revokeDevice` guards this device's Secret Chat key.
  > builder note: edits put the original's `to_enc_pub` first again when it is still announced (device keys reorder each
  > heartbeat and receivers keep the original's `to_enc_pub`). An edit of a device-mode message whose peer no longer
  > announces any Secret Chat key throws "Their devices no longer announce a Secret Chat key".
- [x] [ui] ui-1 (after: core-4): `ui/src/identity.ts` `renderDevices` and `ui/cli/chat.ts` `/devices`: tag rows with
  `d.secret` as "Secret Chats"; `/revoke` text unchanged.
  > builder note: `freenet.ownDevices(): Promise<{ key: string; seen: number; current: boolean; secret?: true }[]>`.
  > Message-key rows first (no `secret`), then Secret Chat rows (`secret: true`, `current` = this device's Secret Chat
  > key). `revokeDevice(d.key)` works for both kinds and refuses either key of this device ("That is this device").
  > radica-ui: coded against that shape; the `tsc` error on `d.secret` clears with core-4 merged.
- [x] [ui] ui-2: `ui/index.html`: guide paragraph ~1475 and Identity > Devices text ~918. Say that each device has its own
  Secret Chat key and that new messages reach every device of yours when the other person also runs this version.
  Messages from before still open only where they opened before. To retire a lost device, revoke its rows.
- [x] [ui] ui-3: `ui/src/updates.ts`: entry at the top dated 2026-12-08, along these lines: "Fixed: Secret Chats on two
  devices". Say what changed, that both people need the update, and that nothing needs to be done.
- [x] [test] test-1 (after: core-3): port the repro into `ui/tests/secretChatTransport.test.ts`: a transport with
  `secretPubsOf`, Bob <-> web <-> android, 7 messages read as they land. Cases:
  (a) local identity with the same key on 2 devices: everyone reads everything;
  (b) current Viso (shared app key): same;
  (c) Bob on an old client (no `secretPubsOf`) <-> new Alice: messages flow, with today's behaviour;
  (d) a message sealed to the identity key before the upgrade still opens after it;
  (e) editing a device-mode message, and a legacy message edited after the peer upgraded: both open;
  (f) `secretDeviceKey` is stable per persona, different across personas, and the same object across calls.
  Existing tests in the file stay green unchanged.
- [x] [test] test-2 (after: core-1): `ui/tests/logfold.test.ts`: `deviceKeyTimes(..., "secret_pub")` reads only
  `secret_device` entries by the persona; `device_revoke { enc_pub }` removes a Secret Chat key; the default
  `enc_pub` list ignores `secret_device` entries.
- [x] [test] test-3 (after: core-2): `ui/tests/stateBackup.test.ts`: `radica_secret_device_<me>` is neither exported
  nor imported. `ui/tests/durable.test.ts`: the key is durable, critical and fast-save. Check that
  `isSensitiveStorageKey` is true for it.
- [x] [test] test-4 (after: all): `npm test` and `npm run build` with zero errors. `CHANGELOG.md` entry, `README.md`
  Secret Chat line (per-device Secret Chat key). Check `CONTEXT.md` terms against the code. Record the manual
  acceptance step for after the merge (two real devices on one persona, local and Viso). Close the spec and the
  `ISSUES.md` row.
- [x] [core] core-5: `ui/src/freenet.ts` `editChatMessage`: a Secret Chat edit awaits `secretReady` before
  `editSecretMessage`, like send/read; an edit before the durable package is back made a fresh device key.
  > builder note: grep of `secretDeviceKey` reach: only `sealingMode` (send, edit) and `readSecretChat`. Burn, reset,
  > remove, peers do not read the device key; no await added there.
- [x] [test] test-5 (after: core-5): verify `editChatMessage` on a Secret Chat room waits for `secretReady` (an edit
  issued before the durable restore does not create `radica_secret_device_<me>`). `npm test`, `npm run build`.
  > tester note: verified by code review, no regression test. `freenet.ts` cannot be imported under node without
  > Vite (`contract.wasm` needs `freenet_time`; 14 modules use wasm / `import.meta.env` imports), so a
  > `FreenetClient` test needs a loader or module mocks: disproportionate for one line. Review: in `editChatMessage`
  > the `await this.secretReady` is the first statement of the Secret Chat branch, before `editSecretMessage` →
  > `sealingMode` → `secretDeviceKey` (the only creator of `radica_secret_device_<me>`). Every other `secretDeviceKey`
  > / `readSecretChat` / send path in `freenet.ts` (`announceDevice`, `ownDevices`, `revokeDevice`,
  > `sendSecretChatMessage`, `getSecretChatMessages`) awaits `secretReady` first. `npm test` 889/889 pass,
  > `npm run build` ok.

## Test report (2026-12-08)
- test-1 `ui/tests/secretChatTransport.test.ts`: (a) local identity, same key on 2 devices, 7 messages: every device reads all 7;
  (b) current Viso shared app key: same; (c) old-client Bob: legacy mode both ways, old Viso per-device keys read everything,
  same key on 2 devices still loses (the known limit in Risks); (d) a legacy message opens after the peer upgrades, then
  device mode; (e) device-mode edit and a legacy edit after the upgrade both open; (f) `secretDeviceKey` stable, per persona,
  per device, same object, a damaged value replaced. A run with both clients old still reproduces the bug.
  Regression proof: the same file with `secretPubsOf` removed fails (a), (b), (d), (e).
- test-2 `ui/tests/logfold.test.ts`, test-3 `ui/tests/{stateBackup,durable}.test.ts`: added; green.
- `npm test`: 889/889 pass. `npm run build`: green (only the existing chunk-size warning).
- Manual acceptance after the merge: one persona on two real devices (local seed imported twice, then one Viso sign-in),
  Secret Chat with a third person on this version, alternate messages from all three: every device reads every message;
  Identity > Devices shows one **Secret Chats** row per device.
