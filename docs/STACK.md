# Radica's stack on Freenet

How Radica is put together on Freenet, for people building their own apps on it: the pieces, the keys, how a post is
written and read, how a browser without a node gets in, what leaves Freenet, the traps we hit and where each part
lives in the code. It describes Radica's own stack and choices, not an official Freenet design; Freenet itself appears
only as far as Radica relies on it. Every claim carries a marker (section 1) saying how far it was checked, and names
its source as a file or symbol. A change that makes a claim here false updates it in the same PR.

## 1. Legend

- **[code]**: checked in this repository's code; the file or symbol follows.
- **[docs]**: taken from README, `CONTEXT.md`, `docs/SELF-HOSTING.md` or a task spec; not re-checked in code.
- **[open]**: not verified; all of them are gathered in section 13.

In tables, `—` means this doc has no checked fact for that cell. The diagrams and the "In words" line under each
restate claims marked in the text; they add none of their own.

## 2. The pieces

```mermaid
flowchart LR
  Browser["Browser (Freenet shell, sandboxed frame)"]
  Desktop["Desktop app"]
  Android["Android app"]
  Chat["Terminal chat"]
  AndroidNode["Freenet Android Node"]
  subgraph FN["Freenet node (client WebSocket 7509)"]
    WC["Web containers:<br/>radica, radica-assets, radica-filter,<br/>radica-litert, radica-lang-*"]
    CT["Contracts: feed, log, media"]
    DG["Identity delegate"]
    Viso["Viso (web container on the node)"]
  end
  Net["Freenet network (other peers)"]
  SN["Services node"]
  Att["Attester"]
  Arc["Archive"]
  MB["Matrix bridge"]
  TB["Telegram bridge"]
  Fed["fedlink"]

  Browser -->|"HTTP: shell + containers"| FN
  Browser -->|"WebSocket: GET / PUT / UPDATE / SUBSCRIBE, delegate messages"| FN
  Desktop -->|"WebSocket: GET / PUT / UPDATE / SUBSCRIBE, delegate messages"| FN
  Chat -->|"WebSocket: GET / PUT / UPDATE / SUBSCRIBE, delegate messages"| FN
  Android -->|"WebSocket: GET / PUT / UPDATE / SUBSCRIBE, delegate messages"| AndroidNode
  FN -->|"propagate, fetch"| Net
  AndroidNode -->|"propagate, fetch"| Net
  SN -->|"propagate, fetch"| Net
  Net -.->|"update notifications"| FN
  Browser -->|"sign-in (top-level)"| Viso
  Viso -->|"callback with Cert"| Browser
  Att -->|"WebSocket"| SN
  Arc -->|"WebSocket"| SN
  MB -->|"WebSocket"| SN
  TB -->|"WebSocket"| SN
  Fed -->|"WebSocket"| SN
  Desktop <-.->|"LAN mesh UDP 47509"| Android
```

In words: the browser, the desktop app and the terminal chat use one Freenet node (HTTP for the shell and containers,
the WebSocket for contracts and the delegate), the Android app uses Freenet Android Node, nodes exchange updates with
the network, Viso signs in on a top-level page, the services sit on their own node, and desktop and Android also meet
on the LAN.

**Node.** Every client talks to a node over the client WebSocket `ws(s)://<node host>/v1/contract/command`; off a node
the default is `127.0.0.1:7509` **[code]** (`ui/src/network.ts` `wsUrl`, `ui/src/nodeAddress.ts`). The page reads the
node's `authToken` from its own URL query and sends it on every socket, `""` rather than undefined, because
`document.cookie` throws in the sandbox **[code]** (`ui/src/network.ts` `pageAuthToken`).

**Clients.**

- Browser: Radica runs in Freenet's shell inside an iframe sandboxed without `allow-same-origin`, so `localStorage`
  and `sessionStorage` throw **[code]** (`ui/src/storage.ts`). The node's CSP on that frame, observed at the node URL:
  `default-src <node origin> 'unsafe-inline' 'unsafe-eval' blob: data:; connect-src <node origin> blob: data:`
  **[docs]** (`tasks/114-desktop-storage-reload.md`, `tasks/124-heavy-over-websocket.md`).
- Desktop app (`apps/desktop`, a wry window): probes `http://127.0.0.1:7509/v1/version` and opens the published Radica
  from the node **[code]** (`apps/desktop/src/host.rs`, `apps/desktop/src/target.rs`). It installs Freenet from GitHub
  releases and refuses a release without `SHA256SUMS.txt.sig` **[code]** (`apps/desktop/src/release.rs`).
- Android app (`apps/android`): a WebView over Freenet Android Node (HostFat, unofficial) at `http://127.0.0.1:7509`
  **[code]** (`apps/android/src/main/java/org/freenet/radica/MainActivity.java`).
- Desktop and Android inject `window.__radicaNative`, a file-backed store that `safeStorage` prefers **[code]**
  (`ui/src/storage.ts`).
- Terminal chat: `ui/cli/chat.ts`, Radica's own client code in Node, `npm --prefix ui run chat` **[code]**
  (`ui/package.json`).

**Web containers.**

- `radica` is the app, at `/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/`; that path is part of every
  contract's parameters **[code]** (`ui/src/whoiam.ts`, `package.json` `freenet:publish`).
- Built files kept in other containers: `moderation/litert/` in `radica-litert`, `moderation/model/` and
  `moderation/filter/` in `radica-filter`, `gifs/` and `translate/` in `radica-assets` **[code]**
  (`ui/scripts/heavy.mjs`).
- `radica-lang-<code>`: one container per language's translation models; published: it, es, fr, de **[code]**
  (`ui/freenet-assets.json`).
- Container keys and fingerprints are pinned in `ui/freenet-assets.json`. A fingerprint is sha256 over the files sorted
  by name, each as `name + "\0" + bytes`, root `index.html` left out **[code]** (`ui/scripts/heavy.mjs`
  `fingerprintOf`).
- Sizes: assets ~11 MiB, filter ~28 MiB, litert ~18 MiB, each language ~44 MB, app ~8 MB **[docs]**
  ([README §5](../README.md#5-publish-to-freenet)).
- A node refuses a container that unpacks to over 48 MiB, holds a file over 32 MiB or has over 4096 entries; the split
  keeps room under that **[code]** (`ui/scripts/heavy.mjs` `LIMITS`).

**Contracts.** The app ships the contract wasm (`ui/src/wasm/contract.wasm`, `log.wasm`, `media.wasm`); the first
write is a PUT with the code, then UPDATE **[code]** (`ui/src/network.ts`). Rebuilding a contract moves every key:
earlier code hashes are listed in `LEGACY` and carried forward **[code]** (`ui/src/legacy.ts`, `ui/src/network.ts`).

- Feed (`contract/`): one per persona; parameters = owner pubkey (32 bytes) || app path **[code]**
  (`contract/src/lib.rs`, `ui/src/network.ts`). State, as JSON: posts, profile, following list and deletions (the
  owner's); comments and likes (their authors') **[code]**. An update is checked for: a signature by the owner or a Viso
  Cert for the app path; v3 keys in lowercase hex; category `thought|moment|event`; byte limits; 12-bit BLAKE3 PoW on
  others' comments and likes; count caps; others' records dated over 10 min ahead wait **[code]**
  (`contract/src/lib.rs` `POW_BITS`). `validate_state` reads no clock; only `update_state` sets `now` **[code]**.
- Log (`log-contract/`): parameters `radica/<name>|<app path>`; entries keyed `<author>:<id>`; anyone may append; what
  an entry means is up to the clients **[code]** (`log-contract/src/lib.rs`, `ui/src/network.ts`). The v2 signature is
  over `lp("radica/log/v2", params hex, author, id, ts, BLAKE3 hex of body, nonce)`, with 12-bit PoW except for the
  log's owner (a log named `<name>/<64-hex key>`) **[code]**. Caps: 10,000 entries, 64 KB per body, 38 MiB; owned logs
  and chats (`room/`, `dm/`, `community-chat/`) evict others' oldest entries, other shared logs refuse ("log is full")
  **[code]**.
- Media (`media-contract/`): parameters = BLAKE3 of the bytes, state = the bytes (≤ 768 KB), immutable **[code]**
  (`media-contract/src/lib.rs`).
- Donation (`donation-contract/contracts/RadicaSupport.sol`, on Base): USDC to the treasury; the donor's Semaphore
  commitment is added to its tier's group **[docs]** ([CONTEXT.md Supporters](../CONTEXT.md#supporters)).

**Identity delegate** (`delegate/`, shipped as `ui/src/wasm/identity.wasm`): one per node (empty parameters); one
Ed25519 secret per calling web app (`sk/<web app id>`) with init, pubkey, sign, export and replace; plus a key/value
store `sk/<id>/kv/<key>`, values ≤ 256 KB **[code]** (`delegate/src/lib.rs`, `ui/src/delegateKey.ts`
`identityParams`). Durable storage lives there, per persona: `durable:<persona>` (plus chunks) and
`durable:<persona>:device` **[code]** (`ui/src/durable.ts`).

**Services.** They need a node without hosted mode (section 7) **[docs]**
([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional), TASK-123).

- Attester (`attester/`): a Node bot on `FREENET_WS` (default `ws://127.0.0.1:7509/...`); reads supporter claims,
  checks them on-chain (viem) and publishes receipts; runs the AI helper through OpenRouter when `OPENROUTER_API_KEY`
  is set **[code]** (`attester/src/main.js`).
- Archive (`archive/`): read only, no key, allow-listed logs only, never `inbox/`, `mailbox/`, `devices/`, `dm/` or
  `room/` **[code]** (`archive/src/main.js`).
- Matrix bridge (`bridge-matrix/`) on `FREENET_WS` and a Matrix homeserver; Telegram bridge (`bridge-telegram/`) and
  `api.telegram.org` **[code]** (`bridge-matrix/src/config.js`, `bridge-telegram/src/telegram.js`). Bridges are
  ordinary group members that read the group in clear (`Bridged` badge), with two-party consent **[docs]**
  ([CONTEXT.md Bridge](../CONTEXT.md#bridge)).
- fedlink: an external bridge; Radica talks to it only through Freenet contracts (meta contract, shards, outbox,
  inbox) **[docs]** ([CONTEXT.md Fediverse](../CONTEXT.md#fediverse-task-105)); the default bridge is
  `freenet-fedlink.com` **[code]** (`ui/src/fedlinkConfig.ts`).
- Donate app (`donate-app/`): a static page outside Freenet that makes the `RADICA-ZK-V1:` proof the user pastes in
  Radica **[docs]** ([CONTEXT.md Supporters](../CONTEXT.md#supporters), `.github/workflows/donate-pages.yml`).

**Hosted node.** A hosted-mode node serves Radica to browsers without a node of their own, also at a custom domain
(`radica.scobrudot.dev` → `freenet-gateway.scobrudot.dev`: a CNAME plus a `_freenet` TXT record naming the `radica`
container) **[docs]** ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional)). Details in section 7.

**ghostkey-wasm** (`ghostkey-wasm/`): asks the ghostkeys delegate and checks a GhostKey proof (a certificate chain to
the Freenet master key) with ghostkey_lib; it ships in the app container **[code]** (`ghostkey-wasm/src/lib.rs`,
`ui/src/ghostkey.ts`).

## 3. Accounts and keys

- **Local seed.** A 32-byte Ed25519 seed (random, a 64-hex import or a Nostr import), kept in page storage
  `radica_ed25519_seed` and in delegate kv `local-seed`; it signs directly **[code]** (`ui/src/whoiam.ts`,
  `ui/src/crypto.ts`).
- **Nostr import.** An `nsec1…` is decoded in RAM and turned by HKDF-SHA256 (salt `radica-nostr-import-v1`) into a
  separate seed; the nsec is not stored **[code]** (`ui/src/nostrImport.ts`).
- **Viso.** The persona key stays in Viso. Radica asks Viso to sign
  `connectMessage(persona, base, "wd1.<app pub>.<nonce>", ts)`, base being the canonical app URL **[code]**
  (`ui/src/whoiam.ts` `connectMessage`). The callback needs the single-use pending challenge (kept in the delegate
  across the redirect) and a `ts` within 10 min **[code]** (`ui/src/whoiam.ts`).
- **Viso app key and Cert.** With `key=v1` Viso hands back one app key per persona and app, sealed to a one-time key,
  the same on every device; replaced app keys stay as read keys **[code]** (`ui/src/whoiam.ts`). The app key lives in
  the delegate (`sk/<web app id>`, "the node's key wins"), else in page storage `radica_app_key` **[code]**
  (`ui/src/whoiam.ts`, `ui/src/delegate.ts`). Contracts accept an app-key signature only with a Cert whose app path
  is the contract's own **[code]** (`contract/src/lib.rs`, `log-contract/src/lib.rs`), and the client runs the same
  check **[code]** (`ui/src/crypto.ts`). A Viso session whose Cert names another app key is dropped: its writes would
  be "bad signature" **[code]** (`ui/src/crypto.ts`).
- **GhostKey, PoH and delegation proofs are attestations, not signing keys.** `ghostkey-wasm` checks a GhostKey proof
  (section 2) **[code]**. PoH uses RFC 9474 Blind RSA (`RSABSSA-SHA384-PSS-Randomized`) attestations verified in
  WebCrypto, and `DelegationProofV1` is dual-signed **[code]** (`ui/src/viso.ts`). GhostKey holders and PoH personas
  get WoT tier 2 and skip the anti-bot PoW (sections 5 and 6) **[code]**; none of these proofs is a key that signs as
  the account (section 4) **[code]**.
- **Hosted identities** are per browser origin; the optional identity handoff copies the hosted key from the gateway to
  the custom domain **[docs]** ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional), "Identity and trust").
  Whether a hosted node keeps each visitor's delegate secrets apart is **[open]**: Radica's delegate keys them by web
  app id only (`delegate/src/lib.rs`); per-visitor isolation would be freenet-core's.

## 4. Several keys per account

| Key | Made where | Kept where | Can sign as the account? |
|---|---|---|---|
| Persona seed (local identity) | on the device: random, 64-hex import, or derived from a Nostr nsec | page storage `radica_ed25519_seed`, delegate kv `local-seed` | yes **[code]** |
| Viso persona key | Viso | Viso | yes, inside Viso only **[code]** |
| Viso app key | Viso (`key=v1`), one per persona and app, the same on every device | delegate `sk/<web app id>`, else page storage `radica_app_key` | yes, with its Cert, for Radica's app path only **[code]** |
| Device message key (`device`, `enc_pub`) | each device | that device; announced in `devices/<persona>`, signed as the persona | no **[code]** |
| Secret Chat device key (`secret_device`) | each device: 32 random bytes, used in Montgomery form (X25519) for sealing | that device, never in a backup | no **[code]** |
| Read key | a Viso app key, once replaced | — | no **[code]** |
| Freenet Mail keys (ML-KEM-768, ML-DSA-65) | derived from the persona secret **[docs]** | — | no **[code]** |

Sources: `ui/src/whoiam.ts`, `ui/src/freenet.ts`, `ui/src/secretChatTransport.ts`,
[CONTEXT.md Mail](../CONTEXT.md#mail); who can sign: `contract/src/lib.rs`, `log-contract/src/lib.rs` (device, Secret
Chat, read and mail keys have no Cert, so no contract takes them as the persona) **[code]**.

- No write-only or narrowly scoped keys: a Cert scopes by app path only, so the app key can write anything the persona
  can in Radica **[code]** (`contract/src/lib.rs`).
- DMs are sealed to every announced device key that is not revoked; a revoke is for good **[code]**
  (`ui/src/freenet.ts`). One message is sealed to at most `MAX_SECRET_KEYS` = 4 keys **[code]**
  (`ui/src/secretChatTransport.ts`).
- The fedlink request log and outbox are signed by Radica's app key **[docs]**
  ([CONTEXT.md Fediverse](../CONTEXT.md#fediverse-task-105), "Fedlink app key").
- The delegate's `export` gives the app secret back to the page: secrets are kept from storage loss, not from the app
  **[code]** (`delegate/src/lib.rs`).

## 5. How a post is written

1. **Compose**: text, and a picture or a video.
2. **On-device check** (moderation layer 1). Text: PII and profanity (`personalDataIn`, `analyzeTextContent`,
   `maskProfanity`) **[code]** (`ui/src/main.ts`, `ui/src/moderation.ts`). Pictures: `analyzeImageFile` and
   `checkUploadImage`; a score ≥ 0.8 (`NSFW_BLOCK`) is blocked, ≥ 0.5 is posted as sensitive, an unverified scan fails
   closed **[code]** (`ui/src/moderation.ts`, `ui/src/main.ts`). Video: frames are scanned before encoding; it
   stops only on an unverified frame or one ≥ `NSFW_BLOCK` (`postFrameBlocked`) **[code]** (`ui/src/video.ts`,
   `ui/src/main.ts`).
3. **Media upload.** A picture goes to its own media contract, and the post names it `radica-media:<hash>` **[code]**
   (`ui/src/network.ts`, `ui/src/freenet.ts`). A video is sealed (AES-256-GCM) into FEC shards (freenet-blob, ≤ 256)
   plus a manifest, each a media contract; the post names `radica-video:<manifest>:<key>[:<poster>]`; the cap is
   128 MiB **[code]** (`ui/src/video.ts`, `ui/src/chatMedia.ts`, `ui/src/fecWorker.ts`). The video key is in the
   public post, so anyone who reads the post can play it; nodes hold ciphertext **[code]** (`ui/src/video.ts`).
4. **PoW.** The app's anti-bot PoW is SHA-256 over `radica:pow:v1:<kind>:<author>:<ts>:<nonce>`, the nonce carried in
   the id (`post_<ts>_p<nonce>`): 18 bits for posts, 16 for comments, 20 for the directory hello **[code]**
   (`ui/src/pow.ts`). It is skipped for supporters, GhostKey holders and PoH personas, and no contract checks it:
   readers shield a stranger's post without it **[code]** (`ui/src/main.ts`). The contracts' own PoW is 12 bits of
   BLAKE3 over the signed message, on others' comments and likes and on others' log entries **[code]**
   (`contract/src/lib.rs` `POW_BITS`, `log-contract/src/lib.rs`, `ui/src/crypto.ts`). `ui/src/ante.ts` is Viso ante
   (persona commitment tiers) and FreePolls votes, not posts **[code]** (`ui/src/ante.ts`, `ui/src/viso.ts`).
5. **Sign.** `@noble/ed25519` over the v3 message, `radica/post/v3|` followed by length-prefixed fields **[code]**
   (`ui/src/crypto.ts`, `contract/src/lib.rs`, `ui/src/freenet.ts`), with the local seed or the app key and its Cert
   (section 4).
6. **Update.** The JSON state or delta goes to the node as an `UpdateRequest` (`DeltaUpdate`); the first write to a
   contract is a PUT with its code **[code]** (`ui/src/network.ts`).
7. **Contract check.** The feed contract runs the checks in section 2, merges, and refuses the whole update if
   anything in it is forged **[code]** (`contract/src/lib.rs`).
8. **Propagation.** The node passes the update on to the network, where readers get it (section 6) **[open]**
   (freenet-core behaviour, not checked here).

```mermaid
sequenceDiagram
  participant A as Author
  participant P as Radica page
  participant M as On-device checks (moderation.ts)
  participant N as Author node
  participant MC as Media contract
  participant FC as Author feed contract
  participant Net as Network
  participant RN as Reader node
  participant RP as Reader page

  A->>P: text + picture or video
  P->>M: scan image / frames, PII + profanity
  M-->>P: ok / sensitive / blocked (fails closed)
  P->>N: PUT media (image, or sealed shards + manifest)
  N->>MC: valid if BLAKE3(bytes) = key, ≤ 768 KB
  P->>P: anti-bot PoW (18 bits), skipped when vouched
  P->>P: sign v3 message (Ed25519, seed or app key + Cert)
  P->>N: PUT first time, else UPDATE
  N->>FC: merge: signature/Cert, app path, bounds
  N->>Net: propagate
  RP->>RN: GET + Subscribe
  RN->>Net: fetch
  RN-->>RP: state / delta
  RP->>RP: re-verify, canonical check, WoT + moderation layers 2-3
```

In words: the page checks the text and media on the device, puts the media in content-addressed media contracts, adds
the anti-bot PoW unless the author is vouched for, signs, and updates the author's feed contract, which checks and
merges it; the network carries it to readers, whose pages verify it again and filter it.

## 6. How a post is read

- Readers GET the feed, then send an explicit `SubscribeRequest`, once per contract per socket **[code]**
  (`ui/src/network.ts`).
- The client re-verifies every record (`sanitizeFeedState`, `sanitizeFeedDelta`) and drops others' posts whose fields
  are not canonical (`isCanonicalPost`) **[code]** (`ui/src/feedVerify.ts`, `ui/src/feedlight.ts`). My own feed is
  never canonical-checked **[docs]** ([CONTEXT.md Feed](../CONTEXT.md#feed), "Canonical post", TASK-126).
- WoT tiers: 1 = me, those I follow and trusted curators; 2 = followed by tier 1, supporters, GhostKey holders and PoH
  personas; 0 = everyone else **[code]** (`ui/src/wot.ts`).
- Moderation, three layers:
  1. On the device, before publishing (section 5, step 2) **[code]**.
  2. Filters: hidden authors, curator blocks and reports, reported media, AI holds (`buildModerationPolicy`,
     `foldAiHolds`, `AI_REPORTERS`) **[code]** (`ui/src/moderationPolicy.ts`, `ui/src/logfold.ts`,
     `shared/protocol.js`, `ui/src/freenet.ts`). The AI helper (The Gardener) reports to the queue and holds only
     threats, illegal content, doxxing and scams, when sure; authors still see their own posts **[docs]**
     ([CONTEXT.md Moderation](../CONTEXT.md#moderation)).
  3. Manual: Report on every card, `freenet.reportPost` **[code]** (`ui/src/main.ts`, `ui/src/freenet.ts`).

## 7. A browser without a node

- A hosted node refuses every WebSocket without a user token (403) **[docs]**
  ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional), step 1), so the services need their own node
  **[docs]** (TASK-123).
- At a custom domain the page's WebSocket goes to `location.host`; detection is synchronous, from `location`
  **[code]** (`ui/src/nodeAddress.ts` `atCustomDomain`). There `appPath()` is the published path, so the page reads
  and writes the same contracts as every node **[code]** (`ui/src/whoiam.ts`).
- The node serves only Radica's container at a custom domain; every other `/v1/contract/web/<id>/` is 404 **[docs]**
  ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional)).
- The other containers come as contract state over a second WebSocket, one at a time, unpacked and checked against
  the pins, and served as `blob:` URLs; they are refused under 2 GB of device memory **[code]**
  (`ui/src/heavyAssets.ts` `ensureHeavy`, `ui/src/webContainer.ts`). No persistent cache: the files stay in memory for
  the page session **[code]** (`ui/src/heavyAssets.ts`, `ui/src/storage.ts`).
- No `langFingerprints` are pinned yet, so no Translate language is offered at a custom domain today **[code]**
  (`ui/freenet-assets.json`, `ui/src/translate.ts` `availableLangs`).
- `--hosted-max-active-users` counts tokens, not sockets, in one pool for the gateway and its custom domains
  **[docs]** (`tasks/124-heavy-over-websocket.md`, [SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional)). At a
  custom domain a reload is not seen as a returning visitor (token cookie scoped to `/v1/contract/web/`, freenet-core
  #6593) **[docs]** ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional)).
- GhostKey does not work at a custom domain **[docs]** ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional))
  **[code]** (`ui/src/delegate.ts`).
- Hosted identities are per browser origin (section 3) **[docs]**.
- **[open]**: whether anything limits which contracts a hosted visitor may write (nothing in `ui/src`; freenet-core's
  hosted-mode policy not checked).
- **[open]**: the frame's CSP and sandbox URL at a custom domain, assumed like the node URL's
  (`tasks/123-custom-domain.md`).

```mermaid
flowchart LR
  V["Visitor's browser"]
  DNS["DNS: CNAME + _freenet TXT"]
  subgraph HN["Hosted node (hosted mode, user token per visitor)"]
    RC["Radica container (at /)"]
    OC["Other containers"]
  end
  SN["Services node (no hosted mode)"]
  Svc["Attester, bridges, fedlink"]
  Net["Freenet network"]

  V -->|"radica.your-domain"| DNS
  V -->|"HTTPS: / = Radica"| RC
  V -->|"WSS /v1/contract/command + token"| HN
  V -.-x|"HTTP 404"| OC
  V -->|"2nd WSS: GET container state → check fingerprint → blob:"| HN
  HN --> Net
  SN --> Net
  Svc -->|"WebSocket without token"| SN
```

In words: the visitor's browser finds the hosted node through DNS, gets Radica at `/`, talks to contracts over the
WebSocket with its token, cannot fetch the other containers over HTTP and loads them instead as checked contract state
over a second WebSocket; the services use a separate node without hosted mode, and both nodes are on the same network.

## 8. Outside Freenet

| What | Leaves Freenet to | What it exposes |
|---|---|---|
| WebRTC calls | STUN `stun.l.google.com:19302`, no TURN **[code]** (`ui/src/callMedia.ts`, `apps/desktop/src/call_rtc.rs`) | each side's IP to the other; off by default, with a warning; desktop only **[docs]** ([CONTEXT.md Decisions](../CONTEXT.md#decisions), 2026-12-09) |
| libp2p calls | rtc-node, downloaded from libp2p-rtc's GitHub `nightly`, sha256-checked **[code]** (`apps/desktop/src/rtc_node.rs`); the sidecar: [CONTEXT.md Calls](../CONTEXT.md#calls-task-084) "rtc-node" **[docs]** | — |
| LAN mesh | UDP broadcast on port 47509, desktop and Android **[code]** (`apps/desktop/src/mesh.rs` `PORT`, `ui/src/lanMesh.ts`) | the same sealed DM packets **[code]** (`ui/src/lanMesh.ts`) |
| Matrix and Telegram bridges | a Matrix homeserver; `api.telegram.org` **[code]** (`bridge-matrix/src/config.js`, `bridge-telegram/src/telegram.js`) | the bridged group, read in clear by the bridge **[docs]** ([CONTEXT.md Bridge](../CONTEXT.md#bridge)) |
| fedlink | the fediverse, over ActivityPub; Radica reaches fedlink only through Freenet **[docs]** ([CONTEXT.md Fediverse](../CONTEXT.md#fediverse-task-105)) | — |
| Fediverse pictures | the remote server, on tap, no cookies, no referrer **[code]** (`ui/src/fediFeed.ts`) | — |
| Spore shared station invite | Spore's web listener **[docs]** ([CONTEXT.md Spore Radio](../CONTEXT.md#spore-radio-task-085-task-116)) | the listener's IP **[docs]** |
| Attester | OpenRouter and a Base RPC **[code]** (`attester/src/main.js`) | — |
| Desktop downloads | Freenet from GitHub releases, refused without `SHA256SUMS.txt.sig` **[code]** (`apps/desktop/src/release.rs`); rtc-node (above) | — |
| Donate app | a static page outside Freenet; the donation contract on Base **[docs]** ([CONTEXT.md Supporters](../CONTEXT.md#supporters)) | — |
| `http(s)` media URIs | whatever server a post names: the canonical form allows `http(s)://…` **[code]** (`ui/src/feedlight.ts`) | **[open]** whether readers load them without a tap |

## 9. Comment bridge for third-party sites

None: Radica has no embed or widget for other websites; the nearest pieces are Folio, which writes an `ArticlePayload`
to `media-contract` and hands back a `radica-article:` token ([CONTEXT.md Feed](../CONTEXT.md#feed)), and fedlink,
which reaches the fediverse, not websites **[docs]** (`tasks/129-stack-page.md`, Reality check).

## 10. What you would copy for another app

- **Owner pubkey + app path in the contract parameters**: the contract belongs to the app, not to the address it is
  served from, so a custom domain reads the same contracts **[code]** (sections 2 and 7).
- **Length-prefixed signed messages** (`radica/post/v3|`, `radica/log/v2`): `:`-joined fields let a relayer move text
  across fields **[code]** (`contract/src/lib.rs`).
- **A content-addressed media contract**: key = BLAKE3 of the bytes, state = the bytes, immutable **[code]**
  (`media-contract/src/lib.rs`).
- **An append-only log keyed `<author>:<id>`**: owned by name (`<name>/<64-hex key>`), PoW for everyone but the owner,
  caps that refuse (shared logs) or evict others' oldest (owned logs and chats) **[code]** (`log-contract/src/lib.rs`).
- **Merge in the update, validate without a clock**: `update_state` merges and refuses the whole update if anything is
  forged; `validate_state` reads no clock, since a validity that reads it differs per node **[code]**
  (`contract/src/lib.rs`) **[docs]** ([CONTEXT.md Decisions](../CONTEXT.md#decisions), TASK-062).
- **Re-verify every record in the client**, and drop others' non-canonical posts **[code]** (`ui/src/feedVerify.ts`,
  `ui/src/feedlight.ts`).
- **A delegate for secrets the sandbox cannot keep**: one Ed25519 secret per web app and a small key/value store; it
  guards against storage loss, not against the app (`export`) **[code]** (`delegate/src/lib.rs`).
- **An explicit Subscribe** after the GET, once per contract per socket **[code]** (`ui/src/network.ts`).
- **Heavy files in separate containers, pinned by fingerprint**: a page that cannot fetch them still loads and checks
  them over the WebSocket **[code]** (`ui/scripts/heavy.mjs`, `ui/src/heavyAssets.ts`).
- **A delegated app key** (Viso Cert scoped to the app path) instead of the persona key **[code]**
  (`contract/src/lib.rs`, `ui/src/crypto.ts`).

## 11. Traps we hit

- The sandbox has no localStorage, sessionStorage or IndexedDB: `safeStorage` (memory, `window.name`, URL hash) plus
  the delegate's durable package, TASK-108 **[code]** (`ui/src/storage.ts`, `ui/src/durable.ts`).
- The delegate refuses values over 256 KB: durable chunks **[code]** (`ui/src/durable.ts`).
- A new media URI kind is silently dropped by every reader's canonical check, TASK-126 **[docs]**
  ([CONTEXT.md Feed](../CONTEXT.md#feed)).
- `:`-joined legacy signatures let a relayer move text across fields: v3 length-prefixed messages, TASK-010 **[code]**
  (`contract/src/lib.rs`).
- A contract rebuild moves every key: `LEGACY` plus carry-forward, TASK-063 **[docs]**
  ([CONTEXT.md Decisions](../CONTEXT.md#decisions)).
- A validity that reads the clock differs per node: clock-free `validate_state`, TASK-062 **[docs]**
  ([CONTEXT.md Decisions](../CONTEXT.md#decisions)).
- Full validation must fit the node's 5 s per call: 10,000 entries per log, TASK-118 **[code]**
  (`log-contract/src/lib.rs`).
- Node container limits: three extra containers, the filter wasm gzipped **[code]** (`ui/scripts/heavy.mjs`).
- `GET` with `subscribe: true` alone delivered no updates (freenet 0.2.177): an explicit Subscribe, TASK-093 **[docs]**
  ([CONTEXT.md Network reads](../CONTEXT.md#network-reads-task-093-sign-in-fix)).
- freenet-stdlib 0.4.0 rejects all pending requests on an unmatched Error: one GET per contract per socket, TASK-093
  **[docs]** ([CONTEXT.md Network reads](../CONTEXT.md#network-reads-task-093-sign-in-fix), `ui/src/getErrors.ts`).
- A contract nobody wrote does not exist and cannot be subscribed: the own inbox is polled until it exists, TASK-115
  **[docs]** ([CONTEXT.md Network reads](../CONTEXT.md#network-reads-task-093-sign-in-fix), `ui/src/refresh.ts`).
- Hosted mode refuses tokenless sockets: the services need their own node, TASK-123 **[docs]**
  ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional)).
- Custom domain: `appPath()` was `/` (an empty, separate network) and the other containers were 404, TASK-123 and
  TASK-124 **[docs]** (`tasks/123-custom-domain.md`).
- freenet-stdlib has a 30 s request timeout, drops a stream after 60 s and hands states as `number[]`: a separate heavy
  socket, TASK-124 **[docs]** ([CONTEXT.md Custom domain](../CONTEXT.md#custom-domain-task-123), "Heavy socket").
- The CSP's `connect-src` blocks fetches to any other origin (app scheme, loopback), TASK-114 and TASK-116 **[docs]**
  (`tasks/114-desktop-storage-reload.md`).
- App shells are `X-Frame-Options: DENY`: other Freenet apps open top-level **[docs]**
  ([CONTEXT.md Decisions](../CONTEXT.md#decisions), Apps launcher).
- No `getUserMedia` in the sandbox: native bridges and a call window **[docs]**
  ([CONTEXT.md Decisions](../CONTEXT.md#decisions), Push-to-Talk; [Calls](../CONTEXT.md#calls-task-084)).
- Native `confirm`, `alert` and `prompt` are dropped in the sandbox: in-app dialogs, TASK-012 **[docs]**
  ([CONTEXT.md Decisions](../CONTEXT.md#decisions)).
- Freenet Mail wasm files are versioned: a PUT sends the bare code **[docs]** ([CONTEXT.md Mail](../CONTEXT.md#mail)).
- A reload at a custom domain is not seen as a returning visitor: freenet-core #6593 **[docs]**
  ([SELF-HOSTING §9](SELF-HOSTING.md#9-custom-domain-optional)).

## 12. Where in the code

| Part | Directory | Design doc |
|---|---|---|
| Web app | [`ui/src/`](../ui/src/) | [README](../README.md), [CONTEXT.md](../CONTEXT.md) |
| Contract wasm in the app | [`ui/src/wasm/`](../ui/src/wasm/) | [`ui/src/legacy.ts`](../ui/src/legacy.ts) |
| Feed contract | [`contract/`](../contract/) | [`tasks/010-contract-v2-migration.md`](../tasks/010-contract-v2-migration.md) |
| Log contract | [`log-contract/`](../log-contract/) | [CONTEXT.md Decisions](../CONTEXT.md#decisions) |
| Media contract | [`media-contract/`](../media-contract/) | [README §3](../README.md#3-contract-compilation--testing) |
| Identity delegate | [`delegate/`](../delegate/) | [CONTEXT.md Device storage](../CONTEXT.md#device-storage) |
| GhostKey | [`ghostkey-wasm/`](../ghostkey-wasm/) | — |
| Shared protocol | [`shared/`](../shared/) | [CONTEXT.md Decisions](../CONTEXT.md#decisions) |
| Container split | [`ui/scripts/heavy.mjs`](../ui/scripts/heavy.mjs), [`ui/scripts/split-freenet-dist.mjs`](../ui/scripts/split-freenet-dist.mjs), [`ui/freenet-assets.json`](../ui/freenet-assets.json) | [README §5](../README.md#5-publish-to-freenet) |
| Desktop app | [`apps/desktop/`](../apps/desktop/) | [README §6](../README.md#6-launch-the-desktop-app-rust--freenet-node) |
| Android app | [`apps/android/`](../apps/android/) | [README §6](../README.md#6-launch-the-desktop-app-rust--freenet-node) |
| Terminal chat | [`ui/cli/`](../ui/cli/) | [README §7](../README.md#7-terminal-chat) |
| Testnet and harness | [`ui/testnet/`](../ui/testnet/), [`ui/scripts/testnet.mjs`](../ui/scripts/testnet.mjs), [`ui/scripts/harness.mjs`](../ui/scripts/harness.mjs) | [README §8](../README.md#8-local-testnet-developers) |
| Attester | [`attester/`](../attester/) | [`attester/README.md`](../attester/README.md) |
| Archive | [`archive/`](../archive/) | [`archive/README.md`](../archive/README.md) |
| Matrix bridge | [`bridge-matrix/`](../bridge-matrix/) | [`bridge-matrix/README.md`](../bridge-matrix/README.md) |
| Telegram bridge | [`bridge-telegram/`](../bridge-telegram/) | [`bridge-telegram/README.md`](../bridge-telegram/README.md) |
| Donation contract | [`donation-contract/`](../donation-contract/) | [`donation-contract/README.md`](../donation-contract/README.md) |
| Donate app | [`donate-app/`](../donate-app/) | [`donate-app/README.md`](../donate-app/README.md) |
| Operators | [`docs/`](./) | [`docs/SELF-HOSTING.md`](SELF-HOSTING.md) |

## 13. Not verified

- **[open]** Whether a hosted node keeps each visitor's delegate secrets apart: Radica's delegate keys them by web app
  id only (`delegate/src/lib.rs`); per-visitor isolation would be freenet-core's (section 3).
- **[open]** Whether anything limits which contracts a hosted visitor may write: nothing in `ui/src`; freenet-core's
  hosted-mode policy not checked (section 7).
- **[open]** The frame's CSP and sandbox URL at a custom domain, assumed like the node URL's
  (`tasks/123-custom-domain.md`) (section 7).
- **[open]** Whether readers load `http(s)` media URIs without a tap (section 8).
- **[open]** How the node passes an update on to the network and to subscribed readers: freenet-core behaviour, not
  checked here (section 5, step 8).
