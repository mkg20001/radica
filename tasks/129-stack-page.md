# TASK-129: Radica's stack on Freenet, a doc with diagrams (`docs/STACK.md`)

## Context & Goal
asocial publishes "asocial's web stack on Freenet": one page, diagrams, every claim marked as verified in code, from
notes or not verified, and a "Where in the code" table. People building on Freenet read it to learn how the pieces fit.
Radica has no such page: the stack is spread over README, CONTEXT.md, docs/SELF-HOSTING.md and the task specs.

Maintainer request (2026-12-18): make one for Radica, with diagrams. Scope change the same day (maintainer, via the
coordinator): no Freenet publishing, the page is a Markdown doc in `docs/`.

## Requirements
- One doc, `docs/STACK.md`, in English, Markdown like `docs/SELF-HOSTING.md`, for people building on Freenet: what the
  pieces are, how a post is written and read, how identities and keys work, how a browser without a node uses Radica
  (hosted node + custom domain), what runs outside Freenet (calls, bridges, fedlink), traps we hit, where each part is
  in the code, and what is not verified. Same structure as asocial's page; no text copied from it.
- Diagrams as Mermaid code blocks (```` ```mermaid ````, `flowchart` or `sequenceDiagram`; GitHub renders them), each
  followed by a one-line text summary for readers without Mermaid.
- Every factual claim carries a plain-text marker: **[code]** (verified in code), **[docs]** (README / CONTEXT /
  SELF-HOSTING / specs, not re-checked), **[open]** (not verified). Facts must match the code on this branch.
- README links `docs/STACK.md`; CHANGELOG entry.
- A test keeps it honest: every repo path the doc names exists, and every Mermaid block is fenced as ```` ```mermaid ````.
- Dropped by the scope change: npm scripts `freenet:stack:*`, fdev key `radica-stack`, SELF-HOSTING backup row,
  sandbox / self-contained / no-external-request rules, light/dark, SVG accessibility.

## Status
🟢 DONE (2026-12-18)

## Reality check (2026-12-18)
- Nothing shipped: no `docs/STACK.md`, no commit, no `updates.ts` / CHANGELOG entry. `docs/` holds only `SELF-HOSTING.md`.
- The scope change is the maintainer's own decision (no Freenet publishing): no product question left open.
- Radica has no comment bridge for third-party sites (no embed or widget in `ui/src`, `tasks/`, README, CONTEXT). The
  doc says so in one line; the nearest things are Folio (writes an `ArticlePayload` to `media-contract` and hands back a
  `radica-article:` token, CONTEXT.md Feed) and fedlink (fediverse, not websites).
- Doc drift found while checking (do not repeat it in STACK.md; the tester may fix README in test-2):
  - README Architecture lists `electron.js`: it does not exist.
  - README §5 lists translation languages `it es de fr pt`: `ui/freenet-assets.json` `langs` publishes `it es fr de`
    only (`pt` is in `ui/src/translate.ts` `LANGS` but has no container, so it is not offered).
  - `ui/freenet-assets.json` has no `langFingerprints`: at a custom domain no Translate language is offered today
    (`ui/src/translate.ts:49`, `ui/src/heavyAssets.ts` `refusal`), although SELF-HOSTING §9 describes pinning them.
- No write-only or narrowly scoped keys exist in Radica (see Facts, Identity): the doc says so plainly.

## Plan
Reuse: the tone, layout and relative-link style of `docs/SELF-HOSTING.md` (links relative to `docs/`, e.g.
`../contract/src/lib.rs`); every claim comes from `## Facts` below, with its marker; the diagrams are exactly
`## Diagrams`. Name files and symbols (`contract/src/lib.rs` `POW_BITS`), never line numbers (they rot; the Facts carry
lines only so the writer can check).

`docs/STACK.md` sections, in order:
1. Legend: the three markers, one line each.
2. The pieces: diagram D1 + one short paragraph per piece (node, clients, web containers, contracts, delegate,
   services, hosted node, ghostkey-wasm).
3. Accounts and keys: local seed, Viso (app key + Cert), nsec import, GhostKey / PoH / delegation proofs (attestations,
   not signing keys), hosted identities per origin.
4. Several keys per account: table key | made where | kept where | can sign as the account? (persona seed: yes; Viso app
   key: yes, with its Cert, for Radica's app path only; device message keys, Secret Chat device keys, read keys, mail
   keys: no). One line: no write-only keys.
5. How a post is written: numbered steps (compose, on-device check, media upload, PoW, sign, update, contract check,
   propagation) + diagram D2.
6. How a post is read: GET + subscribe, client re-verification, canonical check, WoT tiers, the 3 moderation layers.
7. A browser without a node: hosted mode, custom domain, heavy containers over the WebSocket + diagram D3.
8. Outside Freenet: table what | leaves Freenet to | what it exposes (calls, LAN mesh, bridges, fedlink, fediverse
   pictures, Spore listener link, attester calls, desktop downloads, donate app, `http(s)` media URIs).
9. Comment bridge for third-party sites: none (one line, Reality check).
10. What you would copy for another app: owner pubkey + app path in contract params; length-prefixed signed messages;
    content-addressed media contract; append-only log keyed `<author>:<id>`, owned by name, PoW for others, caps that
    refuse or evict; merge laws + clock-free validation; re-verify every record in the client; a delegate for secrets
    the sandbox cannot keep; an explicit Subscribe; heavy files in separate containers pinned by fingerprint; a
    delegated app key (Viso Cert) instead of the persona key.
11. Traps we hit: one line each, with the task that fixed it (Facts, Traps).
12. Where in the code: part | directory | design doc (Facts, Where).
13. Not verified: every **[open]** fact, gathered.

Not touched: contracts, wire formats (`legacy.ts` n/a), `ui/src`. Moderation, 3 layers: no new user-generated content;
the doc only describes the existing layers. `ui/src/updates.ts` and `#guide-modal`: no change, this is developer
documentation no app user reaches (TASK-110 precedent). CHANGELOG: yes. README: yes (link). CONTEXT.md: one term,
**Stack doc** (added by the architect).

Roles (AGENTS.md): `docs/STACK.md` is markup-only documentation with no logic, given to `[ui]`. README.md and
CHANGELOG.md are the tester's per AGENTS.md. No `[core]` task.

## Facts
Format: marker, fact, source. Lines are on this branch (HEAD `8b2ff36d`).

### Pieces
- [code] Every client talks to a node over the client WebSocket `ws(s)://<node host>/v1/contract/command`; off a node the default is `127.0.0.1:7509` — `ui/src/network.ts:55-58`, `ui/src/nodeAddress.ts:34`
- [code] The page reads the node's `authToken` from its own URL query and sends it on every socket; `""`, not undefined, because `document.cookie` throws in the sandbox — `ui/src/network.ts:60-63`
- [code] Browser: Radica runs in Freenet's shell inside an iframe sandboxed without `allow-same-origin`: `localStorage` and `sessionStorage` throw — `ui/src/storage.ts:1-18`
- [docs] The node's CSP on that frame: `default-src <node origin> 'unsafe-inline' 'unsafe-eval' blob: data:; connect-src <node origin> blob: data:` (observed, node URL) — `tasks/114-desktop-storage-reload.md:332-334`, `tasks/124-heavy-over-websocket.md:81-83`
- [code] Desktop app (`apps/desktop`, wry window) probes `http://127.0.0.1:7509/v1/version` and opens the published Radica from the node — `apps/desktop/src/host.rs:15`, `apps/desktop/src/target.rs:15`
- [code] Desktop installs Freenet from GitHub releases and refuses a release without `SHA256SUMS.txt.sig` — `apps/desktop/src/release.rs:1-16`
- [code] Android app (`apps/android`) is a WebView over Freenet Android Node (HostFat, unofficial) at `http://127.0.0.1:7509` — `apps/android/src/main/java/org/freenet/radica/MainActivity.java:61-70`
- [code] Desktop and Android inject `window.__radicaNative`, a file-backed store `safeStorage` prefers — `ui/src/storage.ts:10-13`
- [code] Terminal chat: `ui/cli/chat.ts`, Radica's own client code in Node (`npm --prefix ui run chat`) — `ui/package.json:14`
- [code] Web container `radica` = the app, path `/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/`; the path is part of every contract's parameters — `ui/src/whoiam.ts:122-124`, `package.json` `freenet:publish`
- [code] Which built file lives in which other container: `moderation/litert/` → `radica-litert`, `moderation/model|filter/` → `radica-filter`, `gifs/`, `translate/` → `radica-assets` — `ui/scripts/heavy.mjs:9-13`
- [code] `radica-lang-<code>`: one container per language's translation models; published: it, es, fr, de — `ui/freenet-assets.json:10-15`
- [code] Container keys and fingerprints are pinned in `ui/freenet-assets.json:1-9`; fingerprint = sha256 over files sorted by name, `name + "\0" + bytes`, root `index.html` left out — `ui/scripts/heavy.mjs:19-30`
- [docs] Sizes: assets ~11 MiB, filter ~28 MiB, litert ~18 MiB, each language ~44 MB, app ~8 MB — README §5
- [code] A node refuses a container over 48 MiB unpacked, a file over 32 MiB or 4096 entries; the split keeps room under that — `ui/scripts/heavy.mjs:1-5,17-18`
- [code] Feed contract (`contract/`): one per persona, parameters = owner pubkey (32 bytes) || app path — `contract/src/lib.rs:1,203-211`, `ui/src/network.ts:218-224`
- [code] Feed state: posts, profile, following list, deletions (owner); comments and likes (their authors); JSON — `contract/src/lib.rs:3-11,551-559`
- [code] Feed update checks: signature by the owner or a Viso Cert for the app path; v3 keys lowercase hex; category `thought|moment|event`; byte limits; others' comments/likes need 12-bit BLAKE3 PoW; count caps; others' records dated over 10 min ahead wait — `contract/src/lib.rs:168-181,213-224,323-354,422-432`
- [code] `validate_state` reads no clock; only `update_state` sets `now` — `contract/src/lib.rs:197-199,580-595`
- [code] Log contract (`log-contract/`): parameters `radica/<name>|<app path>`; entries keyed `<author>:<id>`; anyone may append; the meaning of an entry is the clients' — `log-contract/src/lib.rs:1-6`, `ui/src/network.ts:226`
- [code] Log v2 signature `lp("radica/log/v2", params hex, author, id, ts, BLAKE3 hex of body, nonce)`, 12-bit PoW except the log's owner (`<name>/<64-hex key>`) — `log-contract/src/lib.rs:8-12,116-131`
- [code] Log caps: 10,000 entries, 64 KB body, 38 MiB; owned logs and chats (`room/`, `dm/`, `community-chat/`) evict others' oldest, other shared logs refuse ("log is full") — `log-contract/src/lib.rs:58-63,99-106,173-189`
- [code] Media contract (`media-contract/`): parameters = BLAKE3 of the bytes, state = the bytes (≤ 768 KB), immutable — `media-contract/src/lib.rs:1-15`
- [docs] Donation contract (`donation-contract/contracts/RadicaSupport.sol`): USDC on Base to the treasury, donor's Semaphore commitment added to its tier's group — CONTEXT.md Supporters
- [code] The app ships the contract wasm (`ui/src/wasm/contract.wasm`, `log.wasm`, `media.wasm`); the first write is a PUT with the code, then UPDATE — `ui/src/network.ts:23-25,604-620`
- [code] Rebuilding a contract moves every key: earlier code hashes are listed in `LEGACY` and carried forward — `ui/src/legacy.ts:8-27`, `ui/src/network.ts:537-602`
- [code] Identity delegate (`delegate/`, `ui/src/wasm/identity.wasm`): one per node (empty parameters); one Ed25519 secret per calling web app (`sk/<web app id>`): init, pubkey, sign, export, replace; plus a key/value store `sk/<id>/kv/<key>`, values ≤ 256 KB — `delegate/src/lib.rs:1-83`, `ui/src/delegateKey.ts` `identityParams`
- [code] Durable storage: per persona, `durable:<persona>` (+ chunks) and `durable:<persona>:device` in the delegate — `ui/src/durable.ts:13-45`
- [code] Attester (`attester/`): Node bot on `FREENET_WS` (default `ws://127.0.0.1:7509/...`); reads supporter claims, checks them on-chain (viem), publishes receipts; AI helper through OpenRouter when `OPENROUTER_API_KEY` is set — `attester/src/main.js:1-2,8,37,45-48,285`
- [code] Archive (`archive/`): read only, no key, allow-listed logs only (never `inbox/`, `mailbox/`, `devices/`, `dm/`, `room/`) — `archive/src/main.js:1,9-11,49`
- [code] Matrix bridge (`bridge-matrix/`) on `FREENET_WS` + a Matrix homeserver; Telegram bridge (`bridge-telegram/`) + `api.telegram.org` — `bridge-matrix/src/config.js:46`, `bridge-telegram/src/telegram.js:104`
- [docs] Bridges are ordinary group members that read the group in clear (`🌉 Bridged` badge), two-party consent — CONTEXT.md Bridge
- [docs] fedlink: an external bridge; Radica talks to it only through Freenet contracts (meta contract, shards, outbox, inbox) — CONTEXT.md Fediverse; default bridge `freenet-fedlink.com` [code] `ui/src/fedlinkConfig.ts:27`
- [docs] Donate app (`donate-app/`): static page outside Freenet, makes the `RADICA-ZK-V1:` proof the user pastes in Radica — CONTEXT.md Supporters, `.github/workflows/donate-pages.yml`
- [docs] Hosted node + custom domain (`radica.scobrudot.dev` → `freenet-gateway.scobrudot.dev`, CNAME + `_freenet` TXT `contract=<radica id>`) — `docs/SELF-HOSTING.md` §9
- [code] ghostkey-wasm (`ghostkey-wasm/`): asks the ghostkeys delegate and checks a GhostKey proof (certificate chain to the Freenet master key) with ghostkey_lib; ships in the app container — `ghostkey-wasm/src/lib.rs:1-10`, `ui/src/ghostkey.ts:1-3`

### Identity and keys
- [code] Local identity: a 32-byte Ed25519 seed (random, 64-hex import, or Nostr import) in page storage `radica_ed25519_seed` and delegate kv `local-seed`; it signs directly — `ui/src/whoiam.ts:295-318`, `ui/src/crypto.ts:67-85`
- [code] Nostr `nsec1…`: decoded in RAM, HKDF-SHA256 (salt `radica-nostr-import-v1`) to a separate seed; the nsec is not stored — `ui/src/nostrImport.ts:4,144`
- [code] Viso sign-in: the persona key stays in Viso; Radica asks Viso to sign `connectMessage(persona, base, "wd1.<app pub>.<nonce>", ts)` with base = the canonical app URL — `ui/src/whoiam.ts:178-217`
- [code] The callback needs the single-use pending challenge (kept in the delegate across the redirect) and a `ts` within 10 min — `ui/src/whoiam.ts:100,221-269`
- [code] Viso `key=v1` hands back one app key per persona and app, sealed to a one-time key, the same on every device; replaced app keys stay as read keys — `ui/src/whoiam.ts:154-169,194-201,287`
- [code] The app key lives in the delegate (`sk/<web app id>`, "the node's key wins"), else page storage `radica_app_key` — `ui/src/whoiam.ts:143-152`, `ui/src/delegate.ts:139-148`
- [code] Contracts accept an app-key signature only with a Cert whose app path is the contract's own — `contract/src/lib.rs:213-224`, `log-contract/src/lib.rs:143-148`; same check in the client — `ui/src/crypto.ts:114-144`
- [code] A Viso session whose Cert names another app key is dropped (writes would be "bad signature") — `ui/src/crypto.ts:43-50`
- [code] PoH: RFC 9474 Blind RSA (`RSABSSA-SHA384-PSS-Randomized`) attestations verified in WebCrypto; `DelegationProofV1` is dual-signed — `ui/src/viso.ts:64-75,115,181,232,252`
- [code] Each device announces its message key (`device`, `enc_pub`) and Secret Chat key (`secret_device`) in `devices/<persona>`, signed as the persona; DMs are sealed to every announced key not revoked; a revoke is for good — `ui/src/freenet.ts:2034-2114`
- [code] Secret Chat device key: 32 random bytes per device, used in Montgomery form (X25519) for sealing; never in a backup — `ui/src/secretChatTransport.ts:185-205`
- [code] One message is sealed to at most `MAX_SECRET_KEYS` = 4 keys — `ui/src/secretChatTransport.ts:29-30`
- [docs] Freenet Mail keys (ML-KEM-768, ML-DSA-65) are derived from the persona secret — CONTEXT.md Mail
- [docs] The fedlink request log and outbox are signed by Radica's app key — CONTEXT.md Fediverse "Fedlink app key"
- [code] Who can sign as the account: the local seed, the Viso persona (in Viso), and the app key with its Cert (Radica's app path only). Device message keys, Secret Chat keys, read keys and mail keys have no Cert, so no contract takes them as the persona — `contract/src/lib.rs:213-224`, `log-contract/src/lib.rs:134-148`
- [code] No write-only or narrowly scoped keys: a Cert scopes by app path only, so the app key can write anything the persona can in Radica — `contract/src/lib.rs:213-224`
- [code] The delegate's `export` gives the app secret back to the page: secrets are kept from storage loss, not from the app — `delegate/src/lib.rs:16-17,61`
- [docs] Hosted identities are per browser origin; the optional identity handoff copies the hosted key gateway → custom domain — `docs/SELF-HOSTING.md` §9 "Identity and trust"
- [open] Whether a hosted node keeps each visitor's delegate secrets apart: Radica's delegate keys them by web app id only (`delegate/src/lib.rs:26-31`); per-visitor isolation would be freenet-core's

### Writing and reading a post
- [code] Text: PII and profanity checked on the device before publishing (`personalDataIn`, `analyzeTextContent`, `maskProfanity`) — `ui/src/main.ts:99,4364`, `ui/src/moderation.ts:185-272`
- [code] Pictures: on-device scan (`analyzeImageFile`, `checkUploadImage`); ≥ 0.8 blocked, ≥ 0.5 posted as sensitive, unverified fails closed — `ui/src/moderation.ts:82,130-141`, `ui/src/main.ts:1437`
- [code] Video: frames scanned before encoding; stops only on an unverified frame or one ≥ `NSFW_BLOCK` (`postFrameBlocked`) — `ui/src/video.ts:1-6,16-17`, `ui/src/main.ts:1402`
- [code] A picture goes to its own media contract; the post names it `radica-media:<hash>` — `ui/src/network.ts:504-510`, `ui/src/freenet.ts:2303-2316`
- [code] A video is sealed (AES-256-GCM) into FEC shards (freenet-blob, ≤ 256) plus a manifest, each a media contract; the post names `radica-video:<manifest>:<key>[:<poster>]`; cap 128 MiB — `ui/src/video.ts:1-6,296-306`, `ui/src/chatMedia.ts:1-4,27`, `ui/src/fecWorker.ts:13`
- [code] The video key is in the public post, so anyone who reads the post can play it; nodes hold ciphertext — `ui/src/video.ts:1-6`
- [code] App-level anti-bot PoW (`ui/src/pow.ts`): SHA-256 over `radica:pow:v1:<kind>:<author>:<ts>:<nonce>`, nonce in the id (`post_<ts>_p<nonce>`); 18 bits posts, 16 comments, 20 the directory hello — `ui/src/pow.ts:17-19,213-264`
- [code] It is skipped for supporters, GhostKey holders and PoH personas, and not checked by any contract: readers shield a stranger's post without it — `ui/src/main.ts:579,1531-1535,3058`
- [code] Contract-level PoW: 12 bits of BLAKE3 over the signed message, on others' comments/likes and others' log entries — `contract/src/lib.rs:174,333`, `log-contract/src/lib.rs:62,127`, `ui/src/crypto.ts:232-247`
- [code] `ui/src/ante.ts` is Viso ante (persona commitment tiers) and FreePolls votes, not posts — `ui/src/ante.ts:1-11`, `ui/src/viso.ts:7`
- [code] Signing: `@noble/ed25519` over the v3 message `radica/post/v3|` + length-prefixed fields — `ui/src/crypto.ts:1,218`, `contract/src/lib.rs:13-22,274-288`, `ui/src/freenet.ts:2254-2292`
- [code] The update is the JSON state or delta as an `UpdateRequest` (`DeltaUpdate`); the contract merges and refuses the whole update if anything is forged — `ui/src/network.ts:604-620`, `contract/src/lib.rs:590-609`
- [code] Readers GET, then send an explicit `SubscribeRequest` once per contract per socket — `ui/src/network.ts:99-117,392-418`
- [code] Readers re-verify every record (`sanitizeFeedState`, `sanitizeFeedDelta`) and drop others' posts whose fields are not canonical (`isCanonicalPost`) — `ui/src/feedVerify.ts:464,506`, `ui/src/feedlight.ts:20-31`
- [docs] My own feed is never canonical-checked — CONTEXT.md Feed "Canonical post" (TASK-126)
- [code] WoT tiers: 1 = me, those I follow, trusted curators; 2 = followed by tier 1, supporters, GhostKey, PoH; 0 = the rest — `ui/src/wot.ts:53-70`
- [code] Layer 2: hidden authors, curator blocks/reports, reported media, AI holds (`buildModerationPolicy`, `foldAiHolds`, `AI_REPORTERS`) — `ui/src/moderationPolicy.ts:123-194`, `ui/src/logfold.ts:376`, `shared/protocol.js:10`, `ui/src/freenet.ts:1259,1730,1735`
- [code] Layer 3: Report on every card, `freenet.reportPost` — `ui/src/main.ts:3288`, `ui/src/freenet.ts:1212`
- [docs] The AI helper (The Gardener) reports to the queue and holds only threat, illegal, doxxing, and scam when sure; authors still see their posts — CONTEXT.md Moderation

### Browsers without a node
- [docs] A hosted node refuses every WebSocket without a user token (403) — `docs/SELF-HOSTING.md` §9.1
- [code] At a custom domain the page's WebSocket goes to `location.host`; detection is synchronous from `location` — `ui/src/nodeAddress.ts:36-52`
- [code] At a custom domain `appPath()` is the published path, so it reads and writes the same contracts as every node — `ui/src/whoiam.ts:126-137`
- [docs] The node serves only Radica's container at a custom domain; other `/v1/contract/web/<id>/` are 404 — `docs/SELF-HOSTING.md` §9
- [code] Other containers come as contract state over a second WebSocket, one at a time, unpacked and checked against the pins, served as `blob:` URLs; refused under 2 GB device memory — `ui/src/heavyAssets.ts:33-95`, `ui/src/webContainer.ts`
- [code] No persistent cache: files stay in memory for the page session — `ui/src/heavyAssets.ts:35`, `ui/src/storage.ts:1-18`
- [code] No `langFingerprints` pinned yet: no Translate language at a custom domain today — `ui/freenet-assets.json`, `ui/src/translate.ts:49`
- [docs] `--hosted-max-active-users` counts tokens, not sockets; one pool for the gateway and its custom domains — `tasks/124-heavy-over-websocket.md:78-79`, `docs/SELF-HOSTING.md` §9
- [docs] At a custom domain a reload is not seen as a returning visitor (token cookie scoped to `/v1/contract/web/`, freenet-core #6593) — `docs/SELF-HOSTING.md` §9
- [docs] GhostKey does not work at a custom domain — `docs/SELF-HOSTING.md` §9; [code] `ui/src/delegate.ts:107`
- [open] Whether anything limits which contracts a hosted visitor may write: nothing in `ui/src`; freenet-core's hosted-mode policy not checked
- [open] The frame's CSP and sandbox URL at a custom domain (assumed like the node URL's) — `tasks/123-custom-domain.md:46-52`

### Outside Freenet
- [code] WebRTC calls: STUN `stun.l.google.com:19302`, no TURN — `ui/src/callMedia.ts:6`, `apps/desktop/src/call_rtc.rs:29`
- [docs] Calls show each side's IP to the other; off by default with a warning; desktop only — CONTEXT.md Decisions (2026-12-09)
- [code] libp2p calls: rtc-node downloaded from libp2p-rtc's GitHub `nightly`, sha256-checked — `apps/desktop/src/rtc_node.rs:17-20`; [docs] CONTEXT.md Calls "rtc-node"
- [code] LAN mesh: the same sealed DM packets as UDP broadcast on port 47509 (desktop, Android) — `apps/desktop/src/mesh.rs:1-7`, `ui/src/lanMesh.ts:1-5`
- [code] Matrix and Telegram bridges talk to their networks — `bridge-matrix/src/config.js`, `bridge-telegram/src/telegram.js:104`
- [docs] fedlink speaks ActivityPub to the fediverse; Radica reaches fedlink only through Freenet — CONTEXT.md Fediverse
- [code] Fediverse pictures are fetched from the remote server on tap, no cookies, no referrer — `ui/src/fediFeed.ts:827-841`
- [docs] A Spore shared station invite links to Spore's web listener, which shows the listener's IP — CONTEXT.md Spore Radio
- [code] Attester calls OpenRouter and a Base RPC — `attester/src/main.js:8,285`
- [code] A post's media URI may be `http(s)://…` (allowed by the canonical form) — `ui/src/feedlight.ts:31`
- [open] Whether readers load `http(s)` media URIs without a tap

### Traps we hit (fix)
- [code] Sandbox has no localStorage / sessionStorage / IndexedDB: `safeStorage` (memory, `window.name`, URL hash) plus the delegate's durable package — `ui/src/storage.ts:1-18`, `ui/src/durable.ts` (TASK-108)
- [code] The delegate refuses values over 256 KB: durable chunks — `ui/src/durable.ts:13-16`
- [docs] A new media URI kind silently dropped by every reader's canonical check — TASK-126, CONTEXT.md Feed
- [code] `:`-joined legacy signatures let a relayer move text across fields: v3 length-prefixed messages — `contract/src/lib.rs:13-30` (TASK-010)
- [docs] A contract rebuild moves every key: `LEGACY` + carry-forward — CONTEXT.md Decisions (TASK-063)
- [docs] A validity that reads the clock differs per node: clock-free `validate_state` — CONTEXT.md Decisions (TASK-062)
- [code] Full validation must fit the node's 5 s per call: 10,000 entries — `log-contract/src/lib.rs:60` (TASK-118)
- [code] Node container limits: three extra containers, filter wasm gzipped — `ui/scripts/heavy.mjs:1-5`
- [docs] `GET` with `subscribe: true` alone delivered no updates (freenet 0.2.177): explicit Subscribe — CONTEXT.md Network reads (TASK-093)
- [docs] freenet-stdlib 0.4.0 rejects all pending requests on an unmatched Error: one GET per contract per socket — CONTEXT.md Network reads (TASK-093), `ui/src/getErrors.ts:35`
- [docs] A contract nobody wrote does not exist and cannot be subscribed: own inbox polled until it exists — CONTEXT.md Network reads (TASK-115), `ui/src/refresh.ts:29`
- [docs] Hosted mode refuses tokenless sockets: services need their own node — `docs/SELF-HOSTING.md` §9.1 (TASK-123)
- [docs] Custom domain: `appPath()` was `/` (an empty separate network); other containers 404 — `tasks/123-custom-domain.md:57-79` (TASK-123, TASK-124)
- [docs] freenet-stdlib: 30 s request timeout, 60 s stream drop, states as `number[]`: a separate heavy socket — CONTEXT.md Custom domain "Heavy socket" (TASK-124)
- [docs] CSP `connect-src` blocks fetches to any other origin (app scheme, loopback) — `tasks/114-desktop-storage-reload.md:332-336` (TASK-114, TASK-116)
- [docs] App shells are `X-Frame-Options: DENY`: other Freenet apps open top-level — CONTEXT.md Decisions (Apps launcher)
- [docs] No `getUserMedia` in the sandbox: native bridges and a call window — CONTEXT.md Decisions (Push-to-Talk), Calls
- [docs] Native `confirm` / `alert` / `prompt` dropped in the sandbox: in-app dialogs — CONTEXT.md Decisions (TASK-012)
- [docs] Freenet Mail wasm files are versioned: a PUT sends the bare code — CONTEXT.md Mail
- [docs] Custom domain reload and #6593 — `docs/SELF-HOSTING.md` §9

### Where in the code (part | directory | doc)
- Web app | `ui/src/` | `README.md`, `CONTEXT.md`
- Contract wasm in the app | `ui/src/wasm/` | `ui/src/legacy.ts`
- Feed contract | `contract/` | `tasks/010-contract-v2-migration.md`
- Log contract | `log-contract/` | `CONTEXT.md` Decisions
- Media contract | `media-contract/` | README §3
- Identity delegate | `delegate/` | `CONTEXT.md` Device storage
- GhostKey | `ghostkey-wasm/` | —
- Shared protocol | `shared/` | `CONTEXT.md` Decisions
- Container split | `ui/scripts/heavy.mjs`, `ui/scripts/split-freenet-dist.mjs`, `ui/freenet-assets.json` | README §5
- Desktop app | `apps/desktop/` | README §6
- Android app | `apps/android/` | README §6
- Terminal chat | `ui/cli/` | README §7
- Testnet and harness | `ui/testnet/`, `ui/scripts/testnet.mjs`, `ui/scripts/harness.mjs` | README §8
- Attester | `attester/` | `attester/README.md`
- Archive | `archive/` | `archive/README.md`
- Matrix bridge | `bridge-matrix/` | `bridge-matrix/README.md`
- Telegram bridge | `bridge-telegram/` | `bridge-telegram/README.md`
- Donation contract | `donation-contract/` | `donation-contract/README.md`
- Donate app | `donate-app/` | `donate-app/README.md`
- Operators | `docs/` | `docs/SELF-HOSTING.md`

## Diagrams
Arrows go from the side that asks. Each block ends with a one-line text summary under it.

- **D1 The pieces** (`flowchart LR`). Nodes: Browser (Freenet shell, sandboxed frame); Desktop app; Android app; Terminal
  chat; Freenet node (client WebSocket 7509); in the node: web containers (`radica`, `radica-assets`, `radica-filter`,
  `radica-litert`, `radica-lang-*`), contracts (feed, log, media), identity delegate; Freenet network (other peers);
  Viso (web container on the node); services node: attester, archive, Matrix bridge, Telegram bridge, fedlink.
  Arrows: Browser → node "HTTP: shell + containers"; Browser, Desktop, Terminal chat → node "WebSocket: GET / PUT /
  UPDATE / SUBSCRIBE, delegate messages"; Android → Freenet Android Node (same); node → network "propagate, fetch";
  network → node "update notifications" (dashed); Radica → Viso "sign-in (top-level)"; Viso → Radica "callback with
  Cert"; attester, archive, bridges, fedlink → services node "WebSocket"; Desktop ↔ Android "LAN mesh UDP 47509"
  (dashed).
- **D2 Writing a post** (`sequenceDiagram`). Participants: Author, Radica page, on-device checks (`moderation.ts`),
  author's node, media contract, author's feed contract, network, reader's node, reader's page. Messages, in order:
  Author → page "text + picture or video"; page → checks "scan image / frames, PII + profanity"; checks → page "ok /
  sensitive / blocked (fails closed)"; page → node "PUT media (image, or sealed shards + manifest)"; node → media
  contract "valid if BLAKE3(bytes) = key, ≤ 768 KB"; page → page "anti-bot PoW (18 bits), skipped when vouched"; page
  → page "sign v3 message (Ed25519, seed or app key + Cert)"; page → node "PUT first time, else UPDATE"; node → feed
  contract "merge: signature/Cert, app path, bounds"; node → network "propagate"; reader's page → reader's node "GET +
  Subscribe"; reader's node → network "fetch"; reader's node → reader's page "state / delta"; reader's page → reader's
  page "re-verify, canonical check, WoT + moderation layers 2-3".
- **D3 A browser without a node** (`flowchart LR`). Nodes: Visitor's browser; DNS (`CNAME` + `_freenet` TXT);
  hosted node (hosted mode, user token per visitor); Radica container at `/`; other containers; services node (no
  hosted mode) with attester, bridges, fedlink; Freenet network. Arrows: browser → DNS "radica.<domain>"; browser →
  hosted node "HTTPS: `/` = Radica"; browser → hosted node "WSS `/v1/contract/command` + token"; browser ⇢ other
  containers "HTTP 404" (dashed, crossed); browser → hosted node "2nd WSS: GET container state → check fingerprint →
  `blob:`"; hosted node → network; services node → network; services → services node "WebSocket without token".

## Tasks
- [x] [ui] ui-1: write `docs/STACK.md` per Plan sections 1-13, only from `## Facts` (keep each marker), diagrams D1-D3
  exactly as `## Diagrams` in ```` ```mermaid ```` blocks (`flowchart` / `sequenceDiagram`), a one-line text summary
  under each; links relative to `docs/`; no line numbers; no text from asocial's page.
  > fail: `docs/STACK.md` §5 step 8 "**Propagation.** The node passes the update on to the network, where readers get it"
  carries no marker (freenet-core behaviour, not checked here: **[open]**, then also listed in §13). Same class: §2
  "**Services.** They need a node without hosted mode (section 7)." has none (**[docs]**, SELF-HOSTING §9 / TASK-123).
  Everything else spot-checked held (tester, 2026-12-18).
  > fixed: §5 step 8 marked **[open]** and added to §13; §2 Services marked **[docs]** (SELF-HOSTING §9, TASK-123);
  legend now says the diagrams and their "In words" lines restate marked claims and add none. No other unmarked
  claim found. `stackDoc.test.ts` 2/2 pass (radica-ui, 2026-12-18).
- [x] [test] test-1: `ui/tests/stackDoc.test.ts` on `docs/STACK.md`: every repo path it names (backticked or linked,
  starting with a top-level dir of this repo or a root `*.md`; a `:line` suffix stripped) exists; every relative link
  resolves; each fenced block whose first line is a Mermaid keyword is fenced ```` ```mermaid ````, every
  ```` ```mermaid ```` block is closed, starts with `flowchart` or `sequenceDiagram`, and is followed by a non-empty
  text line; the legend defines **[code]**, **[docs]**, **[open]**; the 13 section headings are present. (after: ui-1)
  > done: `ui/tests/stackDoc.test.ts`, 2 tests (doc clean; the check bites on 11 in-memory mutations); also checks link
  anchors and no `file:line`. A missing path and an unfenced Mermaid block in the real file fail it (mutation reverted).
- [x] [test] test-2: README link to `docs/STACK.md` (Getting Started, beside the Self-hosting line); `CHANGELOG.md`
  `**DOCS**` line under `5.10.0 / 2026-12-15`, TASK-129; optionally fix the README drift in the Reality check
  (`electron.js`, `pt`); spot-check 10 **[code]** facts in the doc against the cited files; `npm test`,
  `npm run build`; confirm no `updates.ts` / `#guide-modal` change (Plan); close the spec and the `ISSUES.md` row.
  (after: ui-1, test-1)
  > partial (tester, 2026-12-18): README link + `electron.js` and `pt` fixes, CHANGELOG **DOCS** line, 16 **[code]** facts
  spot-checked (all hold), `npm test` 1779/1779, `npm run build` ok, no `updates.ts` / `#guide-modal` change. Left:
  re-run `stackDoc.test.ts` after ui-1, then close the spec and the `ISSUES.md` row.
  > done (tester, 2026-12-18): ui-1 fix re-checked (§5 step 8 **[open]** and in §13, §2 Services **[docs]**, legend
  line on diagrams); README line 76 "Electron desktop application" → the wry desktop app; `stackDoc.test.ts` 2/2,
  `npm test` 1779/1779, `npm run build` ok. Spec closed.
