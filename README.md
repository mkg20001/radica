# Radica (Freenet Edition) 🌱

[![Freenet](https://img.shields.io/badge/Network-Freenet-22c55e.svg)](https://freenet.org)
[![Live on Freenet](https://img.shields.io/badge/Freenet%20dApp-Ex88TLL48HQ...-blueviolet.svg)](http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Contract](https://img.shields.io/badge/Contract-Rust%20%7C%20WASM-orange.svg)](contract/)
[![Storage](https://img.shields.io/badge/Storage-freenet--blob%20(Reed--Solomon)-blue.svg)](https://github.com/scobru/freenet-blob)
[![AI Moderation](https://img.shields.io/badge/AI%20Moderation-Desert%20Ant%20Labs-6366f1.svg)](https://desertant.com)

**New to Freenet?** The [Radica website](https://scobru.github.io/radica/) explains how to install Freenet, open Radica and make your identity.

Radica (Freenet Edition) is a **100% decentralized, serverless, and peer-to-peer social media platform** built on **[Freenet](https://freenet.org)**.

> 🌐 **Permanent Freenet Web App Address:**  
> `http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/`

This repository is an architectural rewrite. The legacy Node.js/Express and MongoDB backend has been entirely replaced with cryptographically verifiable **WebAssembly state contracts**, **Ed25519 client-side cryptography**, **on-device AI image moderation via Desert Ant Labs**, and an **anti-flooding engine**.

---

## 🌟 Key Features

### 1. 🛡️ On-Device AI Moderation (Desert Ant Labs)
- **Zero-Tolerance Visual Moderation**: Integrated [`@desert-ant-labs/moderator`](https://desertant.com/models/moderator/) running WebAssembly and [LiteRT.js](https://www.npmjs.com/package/@litertjs/core) directly in the client.
- **Client-Side Blocking**: Evaluates images on-device before upload. Any media detected as adult, sensitive, or explicit is immediately blocked from publication (`Publishing Prohibited`).
- **No Cloud Telemetry or Leakage**: Image scanning executes entirely in the user's browser sandbox, protecting user privacy.

### 2. 🔒 Automated PII Redaction & Text Censorship
- **Automatic Sensitive Data Masking**: Post captions, comments, and chat messages are scanned on-device for Personally Identifiable Information (PII) and automatically redacted before publishing:
  - 💳 Credit Card numbers ➔ `[💳 CARD DATA REDACTED]`
  - 🏦 European & Italian IBANs ➔ `[🏦 IBAN REDACTED]`
  - 🪪 Tax IDs & Codici Fiscali ➔ `[🪪 TAX ID REDACTED]`
  - 📧 Email addresses ➔ `[📧 EMAIL REDACTED]`
  - 📱 Phone numbers ➔ `[📱 PHONE NUMBER REDACTED]`
- **Profanity & Hate Speech Filtering**: Inappropriate language, insults, and hate speech (Italian and English) are masked with asterisks (`*****`).
- **Transparent User Feedback**: Users are notified with an informative alert detailing which categories of sensitive data or language were redacted prior to publishing.

### 3. ⏱️ Decentralized Anti-Flooding & Rate Limiting
- **15-Second Post Cooldown**: Enforces a minimum interval between posts with an active, real-time button countdown (`⏳ Cooldown (15s)`).
- **Sliding-Window Rate Limit**: Prevents automated scripts from flooding the network by limiting publication to a maximum of **3 posts per 60-second window**.
- **Duplicate Post Detection**: Normalized duplicate checking prevents posting the exact same content repeatedly.
- **Comment & Chat Throttling**: 4-second cooldown between comments and 2-second cooldown between chat messages to ensure timeline and room readability.

### 4. 🌐 Cryptographic Personas & Decentralized Storage
- **Read-Only Guest Browse**: Outside standalone Radica Messenger, fresh visits open directly into Explore, Communities, Moments, Articles, Music, Greenhouse, Living Tree, and public User Profiles with full Layer 2 moderation (curator blocklists, AI holds, local hides) before creating a keypair or signing in with Viso, while write and private actions open **Identity & keys** on demand.
- **Passwordless Identity**: Personas are derived client-side using Ed25519 keypairs. Public keys serve as unique addresses (`@pubkey...`). You can also paste a Nostr `nsec1…` key in **Identity & keys** (or `/import <nsec>` in Terminal chat) to deterministically derive an isolated Radica Ed25519 identity via domain-separated `HKDF-SHA256` in RAM — the `nsec` is never stored or transmitted, and the Radica identity stays unlinkable to your Nostr `npub`.
- **Viso Anonymous PoH (`poh:github`, `poh:google`), Ante Commitment Tiers & Persona Delegation (`DelegationProofV1`)**: Personas backed by Viso's RFC 9474 Blind-RSA (`poh:github` or `poh:google`) attestations verify locally in WebCrypto, lifting newcomer PoW limits, granting 1 Greenhouse vote, and rendering `🛡️ Verified Human` + `GitHub` / `Google` badges across feed posts, profiles, and the sidebar; personas with mined `ante` slots (`viso:persona-level:v1`) verify locally and display `⚡ Seeded` (`16b+`), `⚡ Forged` (`20b+`), or `⚡ Veteran` (`24b+`) commitment badges. Legacy or destroyed Freenet personas can link a dual-signed `DelegationProofV1` in **Identity → Extra → Viso Persona Delegation** to inherit PoH and `ante` verification from an active Viso persona.
- **Cryptographically Signed & Client-Verified State**: Every post, profile, following list, deletion, comment, like, and log entry is signed by the author's Ed25519 key (or Viso delegation `Cert`), and every client verifies signatures, UTF-8 bounds, and 12-bit BLAKE3 proof-of-work (`ui/src/feedVerify.ts`, `LogStore`) on arrival and from local storage before trusting any record.
- **Join-Semilattice WASM Contract**: The Rust smart contract (`radica_contract.wasm`) guarantees idempotent delta merges, conflict resolution, and deterministic state convergence across all Freenet peers.

### 5. 🏛️ Decentralized Communities (`r/slug`)
- **Permissionless Community Creation & Linked Private Groups**: Any persona can establish a community and automatically becomes its **Founder & Root Moderator**. Founders and active community moderators (plus the maintainer for built-in genesis communities such as `r/radica`) can edit the community's title and description from both the Feed banner and the Communities forum view, and insert a 1-click invite link to any Private Group or Broadcast Channel directly in the description so members can join its encrypted chat in-app; a founder whose community has no linked chat can create and link one from the Feed banner with **Create community chat** (the link is public, so anyone who reads the description can join).
- **Moderator Hierarchy**: Founders can promote members to moderators and demote them. Root founders cannot be demoted.
- **Content Moderation Actions**: Community moderators have cryptographic authority to remove posts from their community feeds.
- **Radica's Moderators**: the maintainer names moderators for the public timeline. Everything they do (remove a post or comment, ban a person, hide an offensive community) is a signed entry on their public blocklist, hidden for whoever follows Radica's moderation and shown again by whoever stops. Nothing can be deleted from Freenet. The Moderation page ranks public reports by who made them (people the moderator trusts count, fresh keys do not), displays a **Recently moderated** team log attributing every removal/dismissal to the moderator who acted, guards against duplicate actions when multiple moderators are active, and notifies peer moderators when an item is handled. See the in-app Guide: "Against spam and bots".
- **Image check by the AI helper**: The Gardener also scores the images of recent public posts on its own server ([Moderator by Desert Ant Labs](https://desertant.com/models/moderator/)) and holds a post with a clearly explicit one until a moderator decides. Not checked: authors outside the directory, posts older than 7 days, frames after the first of an animation, comment images, `https:` images, video, avatars, article bodies, private rooms and DMs; the attester's node caches the media it fetches.
- **AI Moderation Helper — 🌱 The Gardener (optional, `attester/`)**: a bot that reads public posts and flags likely spam, scams, threats, illegal content or doxxing to the moderators' queue (always skipping owners, community moderators, and global moderators). For the most dangerous categories (threat, illegal, doxxing, and scam only when it is sure) it also holds the post — hidden at once, no timeout, for everyone following Radica's moderation — after asking the model a second time, alone, to confirm. A moderator's Dismiss lifts a hold, Remove replaces it with their own; the author always still sees their own post. If a category's holds keep turning out wrong, the bot stops holding for it until a human says otherwise, and The Gardener watches open Greenhouse proposals against GitHub commits/issues to automatically update `✅ Done` badges. Radica's owner can also invite **🌱 The Gardener** into native E2EE private groups they own or moderate (marked transparently with a visible `🌱 AI Mod` indicator for all members) to warn on first `spam`/`scam` and delete + kick with key rotation on repeat or severe violations.

### 6. 💬 P2P Direct Chat & Interactive Feeds
- **Private Direct Messages, Secret Chats, E2EE Groups & Broadcast Channels**: Deterministic room address derivation for 1-on-1 private messaging, invite-based encrypted groups, and read-only Broadcast Channels.
- **Push-to-Talk Walkie-Talkie & Circular Video Messages (`vnote`)**: 100% Freenet-native async voice/video communication over E2EE `media-contract` chunked FEC (zero WebRTC, zero IP leaks, zero NAT blockers). In **Radica Desktop** (`cpal` native mic; on Linux through PipeWire, else PulseAudio, else ALSA) and **Radica Android** (`MediaRecorder` AAC + camera chooser), `🎙️` records live Push-to-Talk voice bursts (10s hold / 60s tap) straight across Freenet's sandbox via `window.__radicaNative`; on mobile/secure origins, `🎥` records up to 60s 1:1 circular video bubbles (`[radica-cm1:vnote:…]`) checked frame-by-frame by Desert Ant before encryption; on plain sandboxed desktop browsers redundant capture buttons stay hidden while `📻 Walkie-Talkie` auto-play and circular video playback remain available.
- **Voice & Video Calls (Desktop and Android apps)**: 1:1 calls from a direct message on Windows, macOS, Linux and Android, set up over the end-to-end encrypted conversation. Android uses the webview's own WebRTC only (no Rust WebRTC or libp2p), over the app, and only while the app is on screen (no ringing when closed or in the background; Back hangs up). Two independent switches (**Settings → Voice & Video Calls**), on in any mix: **WebRTC calls**, with its engine (the webview's own WebRTC on Windows and macOS, or **Rust WebRTC**, `webrtc-rs`, audio only, on all three; the two work with each other), and **libp2p calls** through the [`rtc-node`](https://github.com/free-network/libp2p-rtc) sidecar of libp2p-rtc, on every desktop OS with a build (Linux x86_64/aarch64, macOS aarch64, Windows x86_64): audio and video on Windows (WebCodecs in the call window); on Linux and macOS native Opus audio in the app plus **video in the call window** (WebCodecs VP8 from the camera preview over the window's own rtc-node session, where the system webview has the VP8 codec; a per-call check makes the call voice only for both sides when it does not), wire-compatible with Windows both ways (Windows ↔ Linux/macOS video is reasoned from the shared wire format, not yet run; macOS is unverified until tested on a Mac). A camera that fails leaves the call receive-only. **Camera and microphone**: **Settings → Voice & Video Calls → Choose…** opens a small device setup window (camera preview, **Save**) to pick the camera, microphone and speaker for calls, and the call window's **Devices** button switches them mid-call without hanging up; the choice stays on this device (webview devices by their `deviceId`, the native audio engines' by an opaque id: the page sees only names and ids), and a chosen device that is gone or unplugged falls back to the default with a notice. Speaker choice where the native engine plays the call, and on Windows (`setSinkId`). Run end to end on Linux with mock devices; Windows and macOS unverified until run there. With both on, one invite offers both and the other side answers on one, **libp2p preferred** when both have it (a video call then becomes a voice call if libp2p is voice only on either side); camera and microphone open only on the transport that answered, the other is closed. A call that arrives on a transport you have switched off shows **Enable libp2p and answer** (or **Enable WebRTC and answer**) with its privacy note instead of being declined; enabling keeps that switch on. Older Radica versions still call and answer as before (an invite offering both is answered on WebRTC). With **Debug mode** on, the call window and the Debug view show the transport chosen and both libp2p PeerIds. Radica speaks rtc-node protocol v3 with `live` framing; with **rtc-node: Built-in** it downloads the node on first use from its rolling `nightly` build, checks it against the digest GitHub lists (integrity only, not a pinned version) and keeps it running while libp2p calls are on; with **Local** it starts nothing and connects to the rtc-node you run on this computer, which asks you once in the browser to approve Radica. **Debug mode** (**Settings → Advanced**) adds a **Debug** page to the rail with the app, call and rtc-node details, the node's multiaddrs and a live libp2p-rtc connection graph. Unlike the messages above, a call is not Freenet traffic: the two devices connect directly (STUN, no TURN) or, with libp2p, possibly through relays, so the other side, Google's STUN server or the relays see your IP address. Calls are off until you turn them on, only people you have written to can ring you (calling someone who has not written to you yet warns first that it cannot ring; **Call anyway** still calls, and the unanswered call says why), the other side's video stays blurred until checked on your device, and the call window has Report and Hide Author. No calls in browsers.
- **Chat Without Internet (LAN Mesh)**: In Radica Desktop and Android, every direct message and Secret Chat message also goes out as a UDP broadcast on the local Wi-Fi or hotspot (`ui/src/lanMesh.ts`, `apps/desktop/src/mesh.rs`), in the spirit of [bitchat](https://github.com/permissionlesstech/bitchat). Nearby Radica devices get it even when the internet or Freenet is down, in the same conversation; receivers keep only signed messages addressed to them from that conversation's peer, and Freenet delivery resumes on its own when the node is back. The apps carry Radica itself too, so **Open without Freenet** on the startup screen works even when the node is off or will not start. First contact needs no network either: **contact cards** (`radica:c1:…`, `ui/src/contactCard.ts`) carry a persona's key and encryption key, found on the same Wi-Fi in **Nearby** (opt-in signed hellos), or swapped in person as a QR code (**My QR** / **Scan a QR**, with live camera scanning and photo fallback) or pasted into New Conversation.
- **Native Radica @handles & Multi-Tier Contact Resolution**: Claim a unique human-readable `@yourhandle` on Freenet's shared `handles` log directly from **Identity & keys** or **Edit profile**. Ownership uses two-tier folding: `attester/` acts as an observation-order oracle publishing signed `handle_attest` slots (`HANDLE_ISSUERS`) bound to each claim signature to defeat back-dated (`ts = 1`) hijacks, while new or offline claims still resolve immediately via chronological fallback and renames/releases free old handles right away. Start DMs or Secret Chats and search contacts seamlessly via `@handle`, Base58 persona key (`fromBase58`), FreeNames domain (`fn:`/`freenet:`), or raw 64-hex public key.
- **Dedicated Radica Messenger Apps & Tailored UX**: When launching Radica Messenger (`radica-messenger`, Android flavor `messenger`, or `data-app-mode="messenger"`), new users enter a streamlined chat-centric onboarding flow (choose display name, claim @handle) and launch immediately into full-screen chat headed **Radica**, with **Edit profile**, **Settings**, **Identity & keys**, and **Blocked contacts** tailored specifically for messaging (hiding Freenet Mail, Supporters/PoH, social blog/game/music/wallet links, and feed-only rail/layout controls while keeping existing social extras untouched).
- **Profile Wallets**: optional Lightning address (Spark, Breez, Alby…), Monero subaddress (`8…`, primary `4…` addresses rejected on save for privacy), Bitcoin (including BIP-352 Silent Payments `sp1…` and `bc1…`/`1…`/`3…`) and Ethereum/EVM addresses on a profile, preloaded eagerly at sign-in and shown as tap-to-copy chips with `lightning:`/`monero:`/`bitcoin:`/`ethereum:` links. Kept in the persona's own `wallets/<pubkey>` log (with durable `radica_profile_extras_` snapshot) and format-checked on read.
- **Secret Chat with the Double Ratchet**: one-to-one Secret Chats (`secret:v2:`) use the Signal Double Ratchet over X25519 (X3DH-style start, a DH ratchet on every turn, HMAC chain keys, AES-GCM bound to both identity keys and the header), so a message key opens its message once and a stolen identity key does not open what was already read. It is hybrid post-quantum: from the first reply on, every new chain also mixes a fresh ML-KEM-768 secret into the root key, so reading a message needs both X25519 and ML-KEM broken. Plain text stays on the device and burns with disappearing-message timers. A message is sealed once per device key of the recipient (up to 4, e.g. Radica Messenger and the terminal chat), each on its own session, so every device reads on its own; nothing is synced between devices. Each device makes its own **Secret Chat device key** (random, never in a backup, announced in `devices/<persona>`), so two devices with the same identity (one seed imported twice, or one Viso sign-in) each read every new message when the other person runs a current client. Out-of-sync sessions automatically retire on fresh undecryptable messages (while late in-flight packets still open) so your next reply re-syncs both peers, or you can reset anytime via **Reset Secret session** / **Reset session** (or `/reset` in Terminal chat); cross-tab locking, storage sync, and fast multi-chunk node backups keep ratchet state resilient across tabs and reloads.
- **End-to-End Encrypted Private Rooms & Broadcast Channels**: By default, encrypted groups and broadcast channels run natively on Radica's log contracts using symmetric room keys (`AES-256-GCM`) distributed via `X25519 ECIES`, with zero-knowledge invite fragment links (`#join_room=...&key=...&lr_key=...`) for linked discussion rooms. Radica no longer runs rooms on [Freenet River](https://github.com/freenet/river): an old River room stays as a read-only archive on the devices that opened it, and its owner can migrate it to a native room in one click.
- **Live Updates**: while Radica is open, new direct messages, Secret Chat messages, call rings, feed posts and room messages show as they arrive: every contract Radica reads is followed with an explicit Freenet subscription (once per connection, again after a reconnect), and a conversation's inbox wake-up (`dm_ref`) reads that conversation at once.
- **Resizable Chat List**: on desktop, drag the conversation list narrower or wider, down to an avatar-only rail; keyboard accessible, width remembered on the device.
- **Notes**: a conversation with yourself in Chat, always listed, for links, photos, files and reminders. Notes are direct messages to your own key, sealed to each of your devices and synced between them; **Wipe all notes** deletes them on every device at once.
- **My Circle Only**: a Settings switch that makes Radica fetch only the feeds of people you follow, skipping strangers and friends of friends, so the node downloads and subscribes to far fewer feed contracts (less data, battery and CPU). Explore then shows your circle; turn it off to discover again.
- **Every Page Has Its Own Link**: opening a page (Chat, Mail, Settings, Articles…) or someone's profile writes it to the URL hash (`#page=settings`, `#user=<pubkey>`) and tells the Freenet gateway shell, so a refresh, a copied link or a typed address lands on that page, and Back/Forward through hand-edited addresses reaches the app. Only page names and public keys go in the address.
- **Interactive `#Hashtags` & Live Search**: Automatic hashtag tokenization, live keyword filtering, and category sorting (Thoughts, Moments, Events).
- **Search all of Freenet**: while the Feed search has text, a link under it opens the same query on **Clover Search**, a community search engine, in a new tab. Nothing is sent to it until you click.
- **Dual Runtime**: Runs as a progressive Web App via Vite or in the desktop app (`apps/desktop`, a Rust wry window).

### 7. 🎨 Offline SVG Identicons & Custom Avatar Upload
- **100% Offline Deterministic Avatars**: Generates vibrant, unique SVG identicons derived mathematically from each persona's Ed25519 public key. Eliminates external CDN dependencies (e.g. Dicebear) that fail in air-gapped or sandboxed Freenet environments.
- **Client-Side Image Upload & Compression**: Upload profile photos directly from local device. Automatically center-cropped and compressed via HTML5 Canvas to 80x80 JPEG (~2 KB) to fit within decentralized state limits.
- **Aspect-Ratio Protected UI**: Strict 1:1 circular display rules preventing image distortion or oval stretching.

### 8. 📸 Moments Compression & Sandboxed Persistence Engine
- **Automatic High-Res Downscaling**: Uploaded Moment photos are automatically compressed client-side (max 360px, JPEG quality 0.58), transforming 5-10 MB camera files into lightweight ~2.5-3.8 KB payloads.
- **Long videos in posts (up to ~1 hour)**: a post video can run up to 61 minutes (128 MiB cap, chat attachments stay at 25 MB). It is scanned frame by frame on your device before encoding (up to 600 frames across the whole length), transcoded in the browser to a fragmented H.264 MP4 whose quality drops with length (720p up to ~18 min, 480p ~31, 360p ~47, 240p to 61), then sealed as end-to-end encrypted FEC chunks on `media-contract`. Readers stream it while it loads, a few chunks at a time so the rest of the app stays quick, and Report / Hide Author, curator and AI holds work on it like on any post.
- **Tube (browse and watch videos)**: the **Tube** page in the left rail (More on phones) shows every video posted on Radica as a grid, newest first, with **All** / **Following** tabs and a channel per author. A video plays wide in the post view with its caption and comments, keeps playing through feed refreshes, and frees its memory when closed. Hidden authors, curator and AI holds and reported media are filtered out (authors still see their own), sensitive thumbnails stay blurred and do not autostart, and every card has Report / Hide Author. Built on the existing post videos: no new upload flow or protocol.
- **Composer unification**: the feed composer is now reused for Moments. Thoughts, Moments and Events all share one composer card with identical styling, so posting looks the same for every post type. The Moment tab only toggles the media and file inputs inside the shared card — no separate moments composer exists any more.
- **Freenet Shell Hash Persistence (`SafeStorage`)**: Survives sandboxed opaque-origin reloads where browser `localStorage` throws `SecurityError`. Syncs encrypted state to parent shell hash strictly under Freenet's 8,192-char truncation limit.
- **Resilient Feed Trimming**: Keeps identity, profile, and recent posts/Moments fully persistent across `F5` and `Ctrl+F5` hard reloads without state corruption.

### 9. 🌱 Anonymous Supporter Badges (ZK proofs on Base)
- **Donate without a middleman**: the [donate page](https://scobru.github.io/radica/donate/) takes USDC on Base and sends it straight to the treasury through `RadicaSupport`, a contract with no owner and no admin function: nobody can change its rules or touch the funds.
- **Zero-knowledge tiers**: each donation adds the donor's [Semaphore](https://semaphore.pse.dev) identity commitment to the group of its tier (🌱 Sprout $1+, 🌿 Root $50+, 🌳 Oak $250+). The donor then proves "I am an Oak supporter", bound to their Radica key, without revealing which wallet paid. A nullifier stops one donation from backing two identities.
- **Automatic attester**: a bot (`attester/`, Freenet node + Node.js in one container) reads proofs from a Freenet log, checks them on-chain, and publishes signed receipts; Radica picks the receipt up and shows the badge. No human in the loop, and every proof stays public so anyone can re-check the bot.
- **Trusted issuers**: Radica accepts receipts from any key in `RECEIPT_ISSUERS` (the attester, plus backups), so no single key is required, and a leaked key is simply removed.
- **Opt-in supporters wall**: supporters can appear on the public Community supporters list, grouped by tier; every client verifies each receipt before showing it.

### 10. ✉️ Radica Mail & Freenet Mail Interoperability (Post-Quantum)
- **Sent, Drafts and Contacts on every device**: sealed to the owner (key derived from the Freenet Mail seeds) and merged through the owner log `mailbox/<me>` on the existing log contract, with tombstones so deletions propagate; caps 200 Sent / 50 Drafts / 500 Contacts on first upload, 28 KB per record (longer mails sync cut short).
- **Block a mail sender**: `Block sender` in the read view hides a sender's mail by their inbox address (not their alias) and stops storing it; undo in Contacts → Blocked senders. Local to the persona, never published.
- **Built-in Mail Client**: A dedicated Mail navigation rail view (`g m`) with a clean header, full split-pane Inbox, Sent, and Drafts management, real-time search filtering, unread badges, and responsive viewports.
- **Activity & System Notifications**: Hooked directly into the central Activity & Notifications stream. Incoming and unread emails trigger pop audio alerts, show unread badges on the navigation rail and activity bell, update window titles, and provide interactive notification actions (Open, Mark Read, Delete) with bidirectional synchronization.
- **In-App Compose & Live Network Delivery**: Read end-to-end encrypted emails, compose messages to any Freenet Mail address, reply to threads with automatic `Re:` subject handling and quoted body formatting. Outgoing mail to native Freenet Mail recipients is dispatched live onto the Freenet network via `freenet.updateAppContract` with ML-KEM-768 encapsulation, HKDF-SHA256, XChaCha20-Poly1305, ML-DSA-65 signatures, and `UpdateInbox::AddMessages` deltas.
  - **Fix (2026-11-18)**: Eliminated 45s timeout when sending to native Freenet Mail contracts (43-44 char inbox addresses) by fetching WASM code before the UPDATE. Failed network delivery now always saves the message locally to Sent. Added explicit "Sign & Send" confirmation before dispatch so you know the message will be signed with your ML-DSA-65 key — matching native Freemail's UX.
- **Tokens & Addresses Modal**: Accessible from the Mail header chip and Identity & Key Management. Displays and provides 1-click copying for your **Native Inbox Address** (44-char Base58 contract instance ID for native Freemail v0.2.x), **Contact Card Token** (`<inboxAddress>\nverify: <words>`), **BIP-39 Fingerprint Words** (including the 3-word short key matching native Freemail's footer) your mail address (`alias@<Inbox Address>`), Recovery Key (`fmail-key-1:`), and Backup JSON download.
- **Address Book & Contact Token Support**: Compose emails using clean human-readable handles (e.g. `scobru@...`), `alias@<Inbox Address>` mail addresses, or official Freenet Mail Contact Tokens (43-44 char Base58 keys from Freenet Mail's Share screen). Import contacts directly via the "➕ Add Contact" modal or autocomplete suggestions with automatic address book learning.
- **Zero Lock-In Interoperability**: Every Radica persona deterministically derives a decentralized post-quantum email identity compatible with the official [`freenet/mail`](https://github.com/freenet/mail) application:
  - 🔑 **Post-Quantum Crypto**: ML-KEM-768 for encrypted message decapsulation and ML-DSA-65 for signing and verification.
  - 📋 **Universal Recovery Key**: Export official `fmail-key-1:<base58>` recovery keys or JSON backups (`identity-backup-v2.json`) directly from Identity & Key Management.
  - 🌐 **Cross-App Sync**: Users can import their recovery key into the native Freenet Mail Dioxus client and access the exact same inbox contract on the decentralized network.
  - 🔄 **Network Inbox Sync**: Pulls and decrypts incoming messages from the user's native inbox contract directly into Radica with the Refresh button.

### 11. 🌱 Linfa: a Plant on Every Profile
- **Counted, never stored**: each profile shows a plant whose Linfa (sap) the reader's node adds up from the signed posts, comments and likes it holds. There is no score in any contract, so nobody can write themselves a number.
- **Answering beats posting**: a comment on someone's post counts 3, being reposted 3, a comment received 2, a like received 1, a like given ½. Posting alone grows the first leaves only (one point per day posted, thirty at most).
- **Sybil-resistant by Web-of-Trust**: each act is weighed by the reader's trust in the other side (followed 1, friend of a friend ½, stranger ¼) and strangers together are capped, so a crowd of new identities cannot grow a tree. Two readers can therefore see two different plants.
- **Unlocks 🌱 Greenhouse governance**: once your plant reaches **Sapling** (`12+` points backed by genuine replies/likes from the reader's network via `linfaGreenhouseWeight`), you can plant proposals/bugs and vote in the Greenhouse without spending money or holding a supporter badge (Sapling/Young tree weight `1`, Tree `2`, Elder tree `3`; combined with supporter tiers via `Math.max`).
- **Comments on Greenhouse proposals**: every idea or bug has a `💬` thread (`comment` entries in the signed `greenhouse` log) writable by the members who can vote, with on-device text moderation, bad-word masking, trusted-curator / AI-hold filtering, and per-comment **Report** and **Hide author**.
- **Shareable Proposal Permalinks (`#greenhouse&seed=<author:id>`)**: every idea or bug report card features a dedicated 1-click **Share** button that copies a direct permalink to the clipboard (with mobile native share support). Following a proposal permalink automatically opens the Greenhouse modal and smoothly scrolls to and flashes the card with a highlight animation. Links shared in chat or post captions format as clean `↪ Greenhouse proposal` pills.
- **One plant per persona**: a procedural SVG whose whole shape comes from the persona's key. It grows from seed to elder tree without reshuffling; the leaves of the last week are drawn lighter.

### 13. 🖼️ Moments Gallery (Media Explore)
- **Moved to sidebar**: the Moments view opens from the left rail (with unified sidebar-to-header iconography shared across every page and modal). Renders a card-based gallery of network photos and videos with filter tabs (`All Moments`, `Photos`, `Videos`, `Following`), a live counter pill, a clean quick-post composer, and cards showing author avatars, clickable attribution, caption previews, multi-photo badges, frosted like pills, and comment counts. Category filters (Thoughts/Moments/Events/Polls) stay in the feed; in Moments view they are hidden automatically since only media posts are shown. No new contract, storage or network path.
- **Timed Comments on the Music Waveform**: the Music page draws each track's real FreeTunes waveform; click, drag or use the arrow keys to seek. Comments sit under it as the author's avatar at the second they refer to, with a popover on hover, focus or tap, and you comment at the current play position. They live in a Radica log per release (no contract change), carry local, curator/WoT and manual moderation (Report, Hide author, Remove), and exist only in Radica: FreeTunes' own comments are not shown here and these do not appear in FreeTunes.

### 12. 🔁 Reposts Without a Contract Change
- **Share a post on your feed**: the Repost button stages a post in the composer; add your own words or plant it as it is. The shared post is drawn inside yours, and its author is notified.
- **No new contract key**: a repost is an ordinary post whose signed caption carries the shared post's permalink, so the feed contract is untouched and older clients show it as a link.
- **Moderation holds**: a reposted post by someone you hide or block, or a reported post, stays hidden.
- **Reposts tab** on every profile, beside Posts.
- **Comments tab** on every profile: the comments a persona wrote, newest first, each with the post it answers. Counted from the feeds this node holds (comments live in the feed of the post they answer), with the same hidden/blocked/reported/AI-held filtering as the feed.

### 13. ⚙️ Dedicated Settings, Decluttered Rail & Wall-First Profiles
- **Clean Separation of Concerns**: Interface preferences (themes, full-width layout, translation languages, offensive words mask, notification audio alerts) and a quick-navigation **Account, Safety & Guide** hub live in Settings (`g ,`), keeping the primary left rail compact (`Feed`, `Chat`, `Mail`, `Activity`, `Moments`, `Tree`, `Communities`, `Greenhouse`, `Apps`, `Settings`) while tucking utility/illustrative pages (`Identity`, `Blocklists`, `Updates`, `Guide`) cleanly under `More`.
- **Apps Launcher (`#apps-modal`, `g e`)**: Built-in Freenet ecosystem hub where you can search, filter (`All`, `Pinned`, `On Node`, `Built-in`), pin (`★`) companion dApps, jump into built-in Radica experiences (**Moments**, **Communities**, **Articles**, **Chat**, **Mail**, **Music**), launch contracts in a dedicated tab on your own Freenet node (so Freenet's gateway wraps each app in its own isolated shell), and save custom Freenet site keys in durable storage.
- **Wall-First Profiles, Markdown Bios & Shareable Wall Links (`#user=<pubkey>`)**: Public profiles show a persona's Wall (`Posts` / `Reposts`) immediately on the left with Linfa, channels, and companion Freenet apps in a sticky right sidebar, render profile bios with full Markdown formatting (`@mentions`, `#hashtags`, links, and preserved line breaks/spacing), and include 1-click **Share Wall** (`#user=<pubkey>`, formatted automatically as `↪ Name's Wall`) and **View in Feed** controls.
- **Instant Synchronization**: Theme accents (Radici, Ocean, Plum, Slate) and full-width layout changes persist across reloads and sync seamlessly with the node.

### 14. 🌳 Living Tree: Visual Network & Conversation Graph
- **An Evolving Social Organism**: Opens from the left rail (`Tree`, shortcut `g f`) or the roots counter in the header, evolving across six stages (`Seed` to `Ancient Yggdrasil`) as more personas, communities, posts, and replies appear on your node.
- **Roots, Branches & Leaves**: Underground roots map known personas arranged by Web-of-Trust tier; upper boughs are communities (`r/...`) and post categories; branches are posts sized by engagement; and replies sprout as leaves along each post's branch.
- **Visual Navigation & Time-Lapse**: Includes `Full Tree` / `Canopy` / `Roots` lenses, a `▶ Watch Grow` time-lapse scrubber, search highlighting, sap filament tracing between authors and their posts/comments, GPU-composited pan/pinch-zoom without SVG DOM rebuilds on mobile, and an inspector panel to jump straight to any post, profile, or community.

### 15. 🗣️ Reddit-Style Communities (`r/slug`) & Standalone Single Post View
- **Dedicated Forum Page (`g r`)**: Open **Communities** from the left rail (`More` -> `Communities`, shortcut `g r`, or **Reddit View** in any community banner) for a classic forum layout (`r/all` and per-community `r/slug` views) without altering the main timeline filter.
- **Upvote Gutters, Ranking & Flairs**: Threads feature left-hand upvote/downvote score columns (`computeNetScore`), `Hot` / `New` / `Top 24h` / `Top 7d` / `Top All` sorting (`communitiesPage.ts`), flair filters (`Discussion`, `Media`, `Event`, `Poll`), `Card` / `Compact` density modes, an inline thread composer with threaded **Reply** / collapsible comment branches (`commentThread.ts`), and a right-hand `About Community`, `Community Etiquette`, `Moderators`, and `Communities Directory` sidebar.
- **Standalone Single Post View**: Open any post directly on its own distraction-free surface (`#single-post-modal`) from Communities thread titles / `Open` buttons or from Feed timestamps / `Open post` menu items, with full comments, embeds, and all three moderation layers.
- **Moments Mobile Camera Capture**: Quick camera capture in Moments (`#media-modal`) uses native `<input capture="environment">` on touch/mobile browsers and falls back cleanly when `getUserMedia` is restricted on HTTP LAN or sandboxed Freenet gateway origins.

---

### 16. 📅 Events, RSVP & Calendar
- **Structured events**: start/end with timezone, capacity, cover image and a linked private group or channel, carried in the signed post (no contract change).
- **Signed RSVPs**: `Going` / `Interested` / `Not going` as entries in the host's reactions log; counts skip hidden authors, avatars show only your Web of Trust.
- **Upcoming panel & reminders**: sidebar **Events** shows upcoming events as a list or month calendar, and a local reminder arrives one hour before the events you said you would attend.

### 17. 💾 State Backup & Migration Notices
- **Download / restore backup** (Identity & keys): posts, profile, chats, room keys, mail and settings in one unencrypted file (keep it private; it holds no identity key). Restore merges without wiping and republishes to the current contracts.
- **Migration banner**: a maintainer-signed notice warns on Feed and Messenger before a planned contract migration.

### 18. 🐘 Follow Mastodon Accounts (fedlink)
- **Your persona on the fediverse**: [fedlink](https://github.com/free-network/fedlink) mirrors every Radica persona as `@name@radica.<bridge>`. In **Identity → Fediverse** you claim that account with your persona (Viso or local, no badge needed) and follow anyone on Mastodon, GoToSocial and other ActivityPub servers by `user@host` or profile address; the tab lists who you follow (pending or accepted), who follows you, the bridge's limits (100 follows and unfollows and 500 likes a day, 2000 followed accounts) and any error it reports.
- **Their posts in your feed**: notes from accounts you follow appear in Explore and Following as fediverse cards (badge, handle, content warning, Open original), merged by time with Radica posts. **Like** and **Reply** go back through the bridge, which adds the mention; replies, mentions, likes, boosts and new followers show in Activity.
- **Fediverse tab**: the **Fediverse** tab in the feed's scope bar, next to Following, shows only those cards, newest first, with the same moderation, search and tags; empty, it lists the setup steps and **Set up Fediverse** opens Identity → Fediverse (open to guests too, who are told to sign in first).
- **Bridge settings & privacy**: **Settings → Fediverse bridge** holds the bridge domain and key, default `freenet-fedlink.com` (a bridge without Radica support says so instead of failing). Following through a public bridge makes your handle, follows, likes and replies public on the fediverse under a name linked to your persona, and the bridge operator sees them: Radica says so in Settings and once before your first follow.
- **Only over Freenet, moderated like posts**: Radica talks to the bridge through Freenet contracts only (fedlink's signed shards and sealed requests, ported to TypeScript and checked against fixtures from fedlink's own code), never over HTTP. Remote HTML becomes plain text, masking applies, pictures load only when you tap them (no cookies, no referrer) and pass the on-device scan, and every card has **Report** and **Hide author**; curator blocklists, moderator removals and AI holds apply to remote authors too.

## 🏗️ Architecture

```
radica/
├── contract/                    # Freenet WASM State Contract (Rust)
│   ├── Cargo.toml               # freenet-stdlib 0.8, ed25519-dalek, blake3
│   └── src/
│       └── lib.rs               # FeedState, idempotence, delta computation & unit tests
├── ui/                          # Client-Side Application (Vite + TypeScript)
│   ├── src/
│   │   ├── crypto.ts            # Ed25519 signatures, X25519 ECDH + AES-256-GCM E2EE
│   │   ├── secretRatchet.ts     # Secret Chat v2: Double Ratchet sessions (Olm-style, per base key)
│   │   ├── avatar.ts            # Deterministic SVG identicons & client-side Canvas compression
│   │   ├── storage.ts           # SafeStorage parent shell hash sync & persistence engine
│   │   ├── whoiam.ts            # Viso / Whoiam decentralized SSO identity bridge
│   │   ├── moderation.ts        # Desert Ant Labs WASM loader & text/PII censorship
│   │   ├── freenetMail.ts       # Freenet Mail post-quantum seeds & recovery key codec
│   │   ├── mailClient.ts        # Built-in mail store, reply threading & mailbox manager
│   │   ├── mail.css             # Responsive dual-pane layout & post-quantum mail styling
│   │   ├── communitiesPage.ts   # Pure helpers for Reddit-style Communities view (net score, hot/top ranking, title/body split, flairs)
│   │   ├── repost.ts            # Reposts: a post whose caption carries the shared post's permalink
│   │   ├── linfa.ts             # Linfa: a profile's score, counted from signed acts and weighed by trust
│   │   ├── plant.ts             # The plant a Linfa grows: procedural SVG seeded by the persona's key
│   │   ├── treeGraph.ts         # Living Tree: botanical network graph layout, SVG & inspector renderer
│   │   ├── treePage.ts          # Living Tree interactive canvas controller (pan/zoom, time-lapse)
│   │   ├── freenet.ts           # Freenet client, P2P broadcast channel & room key cache
│   │   ├── nativeRooms.ts       # Pure native E2EE room descriptors, invite link codecs & channel filters
│   │   ├── types.ts             # Contract state & delta interface declarations
│   │   ├── icons.ts             # SVG icon definitions & helpers
│   │   ├── style.css            # Dark mode, glassmorphism & responsive typography
│   │   └── main.ts              # Timeline, anti-flood controller & community management
│   ├── vite.config.ts           # Vite config with WASM support and dev peer sync
│   └── package.json
├── donation-contract/           # RadicaSupport.sol (Hardhat): USDC donations -> Semaphore tier groups, on Base
├── donate-app/                  # Static donate page (Vite + viem + Semaphore), published to GitHub Pages
├── attester/                    # Bot: verifies ZK donation proofs on-chain, issues supporter receipts (Docker / CapRover)
└── package.json                 # Monorepo development scripts
```

---

## 🚀 Getting Started

### Prerequisites

- **Node.js**: v18+ (tested on Node v20/v22/v26)
- **Rust toolchain** with `wasm32-unknown-unknown` target:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```

> Running your own Radica infrastructure (node, published web app, attester, donation contract, bridges)? See the [Self-hosting guide](docs/SELF-HOSTING.md): the order to bring each piece up, how they connect, and what to back up. A hosted-mode Freenet node can also serve Radica at a domain of your own (e.g. `https://radica.scobrudot.dev/`, same network as every node; the image checks, Translate and stock GIFs are downloaded there from Freenet over the node's WebSocket on first use each visit, and used only when they match the fingerprints pinned in the app): see its **Custom domain** section.

> Building on Freenet yourself? [Radica's stack on Freenet](docs/STACK.md) shows, with diagrams, how the pieces fit: contracts, delegate and keys, how a post is written and read, a browser without a node, what leaves Freenet, the traps we hit and where each part is in the code.

---

### 1. Installation

Clone the repository and install root and UI dependencies:

```bash
git clone https://github.com/scobru/radica.git
cd radica
npm install
npm --prefix ui install
```

---

### 2. Development Mode

Start the Vite development server:

```bash
npm run dev
```

Open your browser at `http://localhost:5173`. The development server includes a built-in multi-client WebSocket peer relay, allowing you to test real-time interactions across regular and incognito tabs simultaneously.

---

### 3. Contract Compilation & Testing

Execute the contract unit tests (validates idempotent delta merges and cryptographic signatures):

```bash
npm run test:contract
```

Compile the contract to WebAssembly release:

```bash
npm run build:contract
```

The compiled WASM artifact is generated at:
`contract/target/wasm32-unknown-unknown/release/radica_contract.wasm`

`media-contract/` (built into `ui/src/wasm/media.wasm`) holds one image per contract, keyed by the BLAKE3 hash of its bytes; a post names it as `media_uri = "radica-media:<hash>"`. Rebuild it only when you must: a new build leaves every image at its old key (see `ui/src/legacy.ts`).

A new contract build moves every feed and log to a new key. When you replace `ui/src/wasm/contract.wasm` or `ui/src/wasm/log.wasm`, move the old hash into `LEGACY` in `ui/src/legacy.ts` and put the new one in `CURRENT` (the UI tests fail until you do). Clients then find data left under the old build and carry it forward.

---

### 4. Build Production Web Application

Compile TypeScript and build the optimized production web assets:

```bash
npm run build:ui
```

---

### 5. Publish to Freenet

Needs [`fdev`](https://github.com/freenet/freenet-core) and a running node. The first time, create the signing key (its name decides the app address): `fdev website init radica`.

```bash
npm run freenet:build     # production build in ui/dist
npm run freenet:publish   # build + publish as a new website (first time)
npm run freenet:update    # build + publish a new version at the same address
```

The image filter (its wasm, runtime and model), the translation engine and the stock GIFs are ~75 MB that almost never change, so they live in three extra web containers and a Radica update uploads only the app (~8 MB):

| Container | Holds | Size |
|-----------|-------|------|
| `radica-assets` | stock GIFs, translation engine | ~11 MiB |
| `radica-filter` | the filter's wasm (gzipped, see below) and model | ~28 MiB |
| `radica-litert` | the LiteRT runtime | ~18 MiB |

**Node limit:** Freenet 0.2.161+ refuses a web container that unpacks to more than 48 MiB, holds a file over 32 MiB, or has more than 4096 entries (`failed unpacking contract`). The filter's wasm is 44 MiB, so the build publishes it gzipped (`moderation/filter/ModeratorWeb.gz.bin`, 18 MiB) and the app unpacks it in the browser (`src/filterWasm.ts`). `scripts/split-freenet-dist.mjs` fails when a container (the app's included) would not unpack, with some room under the limits (`LIMITS` in `ui/scripts/heavy.mjs`). GhostKey's wasm ships with the app: what the app needs to work must not depend on an optional container.

Once, for each container (the first already exists as `radica-assets`):

```bash
fdev website init radica-filter
fdev website init radica-litert
npm run freenet:assets:update    # the existing radica-assets key: now only GIFs and translation engine
npm run freenet:filter:publish   # prints the radica-filter contract key
npm run freenet:litert:publish   # prints the radica-litert contract key
```

Put the keys in `ui/freenet-assets.json` (`"key"` for radica-assets, `"filterKey"`, `"litertKey"`), commit it, then publish Radica as usual. `freenet:update` refuses to publish when a container's files changed (e.g. after upgrading the moderator package) and names the `npm run freenet:<name>:update` to run first, and when a key is missing. Publish the containers from the same machine that builds the app (the fingerprint covers the gzipped file).

**Post translation** runs on the reader's device with [Bergamot](https://browser.mt/) (Mozilla's Firefox Translations engine): its engine is in `radica-assets`, and each language's models (to and from English, ~44 MB) are a web container of their own, `radica-lang-<code>`, published once. Languages: `it es fr de` (English is the pivot).

```bash
npm run freenet:lang -- it --publish   # download, verify and publish radica-lang-it; prints its contract key
```

Add each key to `ui/freenet-assets.json` under `"langs"` (e.g. `"langs": { "it": "<key>" }`), commit, and run `npm run freenet:update`. A language without a key is simply not offered. For dev, `npm run freenet:lang -- it` (no `--publish`) downloads the models into `ui/translation-models/`, which the dev server serves.

---

### 6. Launch the Desktop App (Rust + Freenet node)

The desktop app under `apps/` (`apps/desktop`) is Radica web in a native window, so it does what the web does from one codebase, plus the Freenet node underneath. It ships two binaries: **`radica`** (the full social + chat + mail experience) and **`radica-messenger`** (standalone Signal/WhatsApp-style encrypted chat window sharing the same `storage.json` identity store while keeping Identity/Profile/Settings accessible from the inbox `⋮` menu). On launch it probes port `7509`, auto-starts an installed Freenet service, or downloads and Ed25519-verifies the official Freenet release, then opens Radica web from the node in a [wry](https://github.com/tauri-apps/wry) window (WebView2 on Windows, WebKit on macOS and Linux; Linux builds need `libwebkit2gtk-4.1-dev`). Links to other sites open in the system browser. It lives in its own Cargo workspace so desktop dependencies never alter WASM contract or delegate hashes.:

**Android** (`apps/android`): builds two side-by-side installable flavors — `full` (**Radica**, `org.freenet.radica`) and `messenger` (**Radica Messenger**, `org.freenet.radica.messenger`) — in a WebView over the Freenet node that [Freenet Android Node](https://github.com/HostFat/freenet-android-node) (community app by HostFat, unofficial) runs on the phone. When no node answers, the app says whether that app is missing (with where to get it) or installed but stopped (with a button to open it), and opens Radica by itself once the node is up. On Android you can also use [Liliput](https://github.com/scobru/liliput), an affiliated minimalist Android launcher that runs an official `freenet-core` node inside the app and interoperates with Radica (feed, encrypted DMs, libp2p calls), Viso and Orto.

Builds for Windows (x86_64), Linux (x86_64, needs WebKitGTK 4.1, glibc 2.39+ and `libpipewire-0.3` installed, e.g. Ubuntu 24.04 / Debian 13 or newer), macOS (Apple Silicon and Intel, unsigned `.app` bundles), and Android (release `.apk`s for both `full` and `messenger`) come from `.github/workflows/desktop.yml`: every run keeps them as artifacts, and a `v*` tag attaches them to its GitHub release. Radica's version lives in the root `package.json`: the desktop app (`apps/Cargo.toml`, checked by a test), the Android app and the macOS bundle carry it, and a release tag must be `v` plus that version (for example `v1.0.0`) or its build fails.

The desktop binary and the APK embed `ui/dist` (without the image filter, translation engine and GIFs) for **Open without Freenet**: `npm run app*` and CI build the UI first; a build without `ui/dist` simply has no offline mode.

```bash
npm run app            # cargo run --manifest-path apps/Cargo.toml -p radica-desktop (full Radica)
npm run app:messenger  # cargo run --manifest-path apps/Cargo.toml -p radica-desktop --bin radica-messenger
npm run test:app       # Freenet installer/probe + desktop mode tests
```

---

### 7. Terminal Chat

Radica's own client code (`ui/src/freenet.ts`) runs in Node as a terminal chat: DMs and Secret Chats through the local Freenet node, and over the LAN mesh (UDP 47509, Nearby) when there is none, so it talks to the desktop and Android apps nearby.

```bash
npm run chat   # builds ui/dist-cli/radica-chat.mjs and starts it; data in ~/.radica (or RADICA_HOME)
```

In a terminal it runs full screen: conversations on the left (↑ ↓, Enter, Del twice to remove), the open one on the right, input at the bottom (Tab switches, PgUp/PgDn scroll); `RADICA_PLAIN=1` keeps it line by line. `/new` or `/import <seed>` to sign in (local identities only, no Viso), then `/me`, `/list`, `/open <who>`, `/secret <who>`, `/devices` and `/revoke <n> confirm` (stop other people sealing messages to one of your devices, for good; the app has the same in Identity & keys > Devices), `/feed [following|explore|me|<who>]` (posts, text only: ↑ ↓ choose, Enter opens one with its comments, `/more` older), `/post <text>`, `/report [n]`, `/hide [n]`, `/clear`, `/delete`, `/nearby`, `/visible on|off`, `/block`, `/help`. Slow? `~/.radica/chat.log` lists every main-thread stall, and `RADICA_PROFILE=1 npm run chat` prints the busiest functions on `/quit`.

---

### 8. Local testnet (developers)

Try your checkout's Radica against real Freenet data without publishing it: one command starts an isolated `freenet local` node, publishes this checkout's Radica and a **Mock Viso** to it, seeds test data, and opens the desktop app on it. Needs `freenet` and `fdev` on `PATH` (or `FREENET_BIN` / `FDEV_BIN`); missing tools stop the run with an install hint.

```bash
nix run .#desktop-testnet            # dev shell + the whole thing, app included (args pass through: -- --fresh)
npm run app:testnet                  # the same without Nix (Rust needed for the app)
npm run testnet                      # node + publish + seed only, prints the URLs, Ctrl-C stops it
npm run app:testnet -- --fresh       # wipe .testnet/ first (also RADICA_TESTNET_FRESH=1); --messenger opens radica-messenger
```

- **Isolation**: the node listens on `127.0.0.1:7510` (`RADICA_TESTNET_PORT`; 7509, the real node, is refused) and all state lives in `<checkout>/.testnet/` (gitignored): node data, fdev keys, the test PoH issuer key, the testnet build, the seed stores and the app profile. The app runs in override mode (`RADICA_WEB_URL`): title "Radica (testnet)", its own profile and storage (`.testnet/desktop`), no **Open without Freenet**, no LAN mesh, and it never installs, starts or updates Freenet. The node stops when the app closes, on Ctrl-C and on any failure; a second run while one is up refuses and names the pid. On Windows fdev can only read website keys from `%APPDATA%\freenet\website-keys\`, so the two testnet keys go there as `radica-testnet-<hash8>` / `radica-viso-mock-<hash8>` (never overwriting another file).
- **Seed data** (deterministic, idempotent, skipped when already seeded): Alice, Bob, Carol and Dave (fixed keys; Alice and Bob carry a test proof of personhood), 8 posts, 3 comments, 4 likes, 5 follows and the community `r/testnet_lounge`. The build shows a yellow **TESTNET** badge.
- **Mock Viso**: **Sign in with Viso** on the testnet opens a stand-in that lets you pick a test persona or **Deny**. It answers Radica's real handoff (signed challenge, sealed app key v2/v1). Its PoH comes from a per-testnet RSA issuer that only the testnet build trusts; `node ui/scripts/check-no-testnet.mjs ui/dist` checks that a normal build carries none of it.
- **A second user (B)**: with A running, `nix run .#desktop-testnet-b` (or `npm run app:testnet-b`) opens a second app, "Radica (testnet B)", on the same node with its own profile (`.testnet/desktop-b`) and its own identity delegate instance, so it can sign in as another persona (e.g. Bob while A is Alice). Start A first: without a running testnet B stops with "No testnet runs on 127.0.0.1:7510: start … first". Closing B leaves the node running; closing A stops it.
- **Headless (agents, CI, scripted checks)**: `npm run app:testnet-headless` (or `nix run .#desktop-testnet-headless`; Linux only, tools in the dev shell) runs the testnet apps on their own virtual X display (Xvfb), never on yours: no Wayland, no session bus, a private runtime dir, links the app opens go to a log instead of your browser. Its testnet is separate (`.testnet-harness/testnet/`, port 7520; 7509 and 7510 are refused), so it never touches a running `app:testnet`. `run [--fresh] [--b]` starts A (and B) and saves screenshots; `--script file.mjs` runs `export default async (h) => { … }` with window, screenshot, click, type, key and page-state helpers (Radica's DOM through WebKit's inspector, debug builds); `--hold` stays up for `ctl windows | shot | click | type | key | eval | text | wait | clicksel` from another shell, ended by `stop`; `eval`, `text`, `wait` and `clicksel` (and a script's `h.page(…)`) also reach each app's call window as `A-call` / `B-call`. Output under `.testnet-harness/runs/<run>/`. The apps never reach your camera, microphone or sound card: ALSA sees only its null device (`<run>/alsa.conf`), no PulseAudio/PipeWire/JACK, GStreamer without its camera and audio plugins, WebKit's mock capture devices, and rtc-node is downloaded once into `.testnet-harness/xdg-data` (run it inside `nix develop`, which sets the GStreamer path the harness filters). Ready-made scripts in `ui/testnet/e2e/`: `signin-alice.mjs` (Mock Viso sign-in), `two-users.mjs` (A and B sign in, direct messages both ways must arrive live, the first one 5 s after B's sign-in readable on B), `close-b.mjs` (closing B keeps the node up), `call.mjs` (A and B sign in, an A→B libp2p call: B rings, Accept connects, hang up; it skips itself when rtc-node does not run in time, `RADICA_E2E_RTC_WAIT_MS=1000` forces that skip), `call-matrix.mjs` (WebRTC and libp2p side by side on Linux, with `RADICA_CALL_FAKE_AUDIO=1`, a debug-build silent microphone for the Rust call engines: both↔both picks libp2p and Debug mode shows both PeerIds, WebRTC-only↔both picks WebRTC both ways, a libp2p call to a WebRTC-only callee shows **Enable libp2p and answer**; each call must connect, hang up and leave no rtc-node session behind; `RADICA_E2E_MATRIX=<case,…>` picks cases), `call-video.mjs` (a libp2p video call A ↔ B on Linux with `RADICA_CALL_FAKE_AUDIO=1`: window video from WebKit's mock camera, at least 40 frames decoded each way within 10 s of Connected, the page's frame verdict in both windows, camera off keeps the call, hang up leaves no rtc-node session behind, and a `/proc/*/fd` scan proves no camera or sound device was opened; results and fps in `<run>/call-video.json`), `call-devices.mjs` (device choice with `RADICA_CALL_FAKE_AUDIO=1`: Settings' **Choose…** setup window lists WebKit's mock cameras and the debug build's fake native microphones and speakers, Cancel saves nothing, Save stores the choice; a libp2p video call opens with it, the **Devices** menu switches camera and microphone mid-call while video keeps flowing, a stored device that does not exist falls back to the default with the notice, hang up leaves no rtc-node session behind, no camera or sound device opened; results in `<run>/call-devices.json`), `call-hangup.mjs` (Window release with `RADICA_CALL_FAKE_AUDIO=1`: 10 libp2p video calls hung up by A, 3 by B, 2 declined by B; each round both call windows must close within 2 s of the click and both sides' rtc-node sessions/channels be back within 5 s; per-round timings in `<run>/call-hangup.json`, `RADICA_E2E_HANGUP_ROUNDS=a,b,d` changes the counts).
- **Testnet fediverse** (on by default since TASK-102): `nix run .#desktop-testnet` and `nix run .#desktop-testnet-headless` run in the flake's `testnet` shell (the default shell plus `fedlink-bridge` and `gotosocial`; the first entry builds the bridge once; `RADICA_TESTNET_SHELL=default` picks another shell), so the runner also starts a local fedlink bridge mirroring the testnet's personas and a GoToSocial with the test user `gerda`, on loopback ports testnet port + 201..203 (`RADICA_TESTNET_FEDLINK_PORT`); the testnet build points at that bridge and its fedlink approval mode is "always allow" (`allow`, set by the runner, idempotent). `--no-fedlink` (or `RADICA_TESTNET_FEDLINK=0`) turns it off, `--fedlink` (or `=1`) makes a bad fedlink port plan fail the run; a flag beats the variable; `--attach` (testnet B) takes neither, B sees A's bridge. Best-effort: missing tools outside Nix (`npm run app:testnet` without `nix develop .#testnet`), a fedlink port clash, `*.localhost` not resolving or Radica's feed/log contracts no longer matching `ui/testnet/fedlink/clover-pins.json` only turn fedlink off, the testnet still runs, and `<state>/fedlink/status.json` says why (with `bridge` when only GoToSocial stopped after the build: claims still work). A testnet build without a bridge never falls back to `freenet-fedlink.com`: Identity → Fediverse shows **No bridge** with the reason and Settings refuses the production bridge. `ui/testnet/e2e/fedlink.mjs` (local bridge connected, claim, follow, a GoToSocial post shown as a card, like, reply, Hide author) and `fedi-nobridge.mjs` (a `--no-fedlink` testnet says No bridge, nothing contacts the production bridge) check both.
- **Post as gerda**: with that testnet running, `npm run testnet:gerda -- post "hello" [--cw "…"] [--sensitive] [--reply <id|url>]`, `reply <id|url> "…"`, `like <id|url>`, `notifications` (status ids to reply to) and `whoami` (the address to follow, `gerda@localhost:<port>`) act as gerda through her saved token in the testnet's state (`RADICA_TESTNET_DIR`, or `--harness` for `.testnet-harness/testnet`). Loopback only; it never creates accounts or changes config, and says so (exit 1) when that testnet has no running fedlink.
- **Not covered**: the Viso identity contract (Verify with Viso, Viso profile and ghostkey slots, `ante`, delegation proofs; its wasm is not in this repo), Viso's real UI and key derivation, the heavy containers (stock GIFs, translation, the image filter's model), other companion apps (they still point at 7509), unblurring of call video (the image filter's heavy containers are not on the harness testnet, so frames stay blurred fail-closed), libp2p video with Windows or macOS (no such machine in the harness), and real network propagation (`freenet local` is a single node).

### 9. CI end-to-end tests

`.github/workflows/e2e.yml` runs on pull requests touching `ui/**`, `apps/**`, `bridge-matrix/**`, `shared/**`, `attester/src/**`, `attester/package*.json`, `donate-app/src/**`, `flake.nix`, `flake.lock`, `package.json` or the workflow (and by hand, `workflow_dispatch`), on `ubuntu-24.04` with Nix. It runs the same script developers run locally, inside the flake's `e2e` shell (the default shell plus the pinned `freenet` and `fdev`, continuwuity, software GL and fixed fonts):

```bash
nix run .#ci-e2e                         # the whole sequence (Linux); args pass through: -- --only tools,unit
npm run ci:e2e -- --list                 # inside `nix develop .#e2e`: print the plan
RADICA_HARNESS_PORT=7590 nix run .#ci-e2e -- --skip e2e-call   # own harness port, leave a step out
nix develop .#e2e -c npm run e2e:matrix  # the Matrix bridge e2e alone (-- --fresh: new testnet)
```

- **Steps**, in order, each with its own timeout: `tools` (freenet/fdev versions equal the pin), `unit` (`npm run test:ui`), `build` (`npm run build:ui`), `no-testnet` (`check-no-testnet`), `desktop-test` (`cargo test -p radica-desktop`), `desktop-build`, then the headless harness scripts on one fresh harness testnet: `e2e-signin`, `e2e-signout` (Sign Out sticks across in-app reloads), `e2e-two-users`, `e2e-close-b`, `e2e-fedi-nobridge` (a testnet without a fediverse bridge says so), `e2e-dm-first-contact` (B as Dave, whom nobody wrote to, calls off: Alice's first DM must show live), `e2e-call`, `e2e-call-matrix`, `e2e-call-video`, `e2e-call-devices`, `e2e-call-hangup` (these four run with `RADICA_CALL_FAKE_AUDIO=1`) and `e2e-call-first-contact` (B as Carol, who never wrote to Alice: the warning, no ring, then a ring after she writes), then `e2e-matrix` on the same testnet, `e2e-fedlink` (best-effort, fedlink on by default; runs only in the `e2e-fedlink` shell: `RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e`, a separate CI job, skipped elsewhere; every other harness step runs `--no-fedlink`), and `no-testnet-after` (now with the harness testnet's keys). A step whose need failed is `not run`; other failures do not stop later steps. Exit 0 when every required step passed, 1 otherwise, 2 for bad arguments.
- **Best-effort calls**: `e2e-call`, `e2e-call-matrix`, `e2e-call-video`, `e2e-call-devices`, `e2e-call-hangup` and `e2e-call-first-contact` download rtc-node from libp2p-rtc's rolling `nightly` release, so their failure (`failed (best-effort): …`) or skip (`skipped: rtc-node not running …`) is reported but never fails the run; `RADICA_E2E_CALL_REQUIRED=1` makes all six required. In CI the release lookup uses the workflow's own read-only token as `RADICA_GITHUB_TOKEN` (sent to `api.github.com` only, never to the download, and redacted from every log, summary and artifact).
- **Matrix bridge e2e** (`e2e-matrix`, required, no display): `bridge-matrix/` against a throwaway continuwuity on `127.0.0.1` (federation off, registration only with a random per-run token) and the harness testnet: both directions, the loop guard, two-party consent, an encrypted room refused, the Bridged announcement, and no token or password in any log (details in [`bridge-matrix/README.md`](bridge-matrix/README.md#testing)).
- **Freenet tools pin**: `ui/testnet/freenet-tools.json` names the freenet-core release, both versions and, per system, the release asset and its sha256 (from the release's `SHA256SUMS.txt`). To bump: edit `version`, `fdevVersion`, `tag`, `base` and the eight `sha256` values there (nothing else), then `nix build .#freenet-bin .#fdev-bin` and `npm test`.
- **Output and artifacts**: `.testnet-harness/ci/<step>.log`, node logs per harness and testnet step in `.testnet-harness/ci/<step>/node/`, `summary.md` / `summary.json` (also the GitHub job summary), the harness run dirs (screenshots, `failure-*.png`, logs) in `.testnet-harness/runs/`, and the Matrix bridge e2e run dirs (bridge, homeserver, persona and testnet logs, both sides' views, `result.json`) in `.testnet-harness/matrix/runs/`. The workflow uploads `.testnet-harness/ci/`, `.testnet-harness/runs/` and `.testnet-harness/matrix/runs/` as the `e2e-<run id>-<attempt>` artifact on every run (14 days).

## 🔒 Security & Privacy Model

- **No Remote Telemetry**: Zero external tracking, analytics, or third-party cookies.
- **On-Device Artificial Intelligence**: Visual content moderation and text redaction execute entirely on the user's hardware via WebAssembly.
- **Cryptographic Non-Repudiation**: State transitions require valid Ed25519 signatures corresponding to the author's public key.
- **Sybil & Flood Mitigation**: Cooldown timers, sliding-window limits, and duplicate checking prevent client-side network spam.
- **Fediverse Is Opt-In and Public**: nothing reaches a fedlink bridge until you open Identity → Fediverse; claiming and following publish your handle and follows on the fediverse, visible to the bridge operator. Fediverse pictures load only when you tap them, since loading one tells its server your IP.
- **Unlinkable Donations**: Supporter badges come from zero-knowledge proofs: neither the attester nor anyone else can tell which wallet a badge belongs to. Receipts carry no transaction hash and only the day they were issued. Anonymity grows with the number of donors in a tier.

---

## 📜 Origin & Acknowledgments

- **Upstream Repository**: [dan-divy/spruce](https://github.com/dan-divy/spruce)
- **Author & Maintainer**: [Francesco Bruno (scobru)](https://github.com/scobru/radica)
- **Decentralized Network**: [Freenet Project](https://freenet.org)
- **Decentralized Identity Provider**: [Viso (scobru/viso)](https://github.com/scobru/viso) (Freenet persona delegation, `DelegationProofV1` persona handoff, anonymous RFC 9474 Blind-RSA `poh:github` Proof-of-Personhood badges & cryptographic sign-in)
- **Freenet dApp Architecture**: [Freenet River](https://github.com/freenet/river) (WASM state contract patterns & P2P sync reference)
- **Freenet Companion Ecosystem**:
  - [Spore](https://github.com/scobru/spore/releases) (Desktop app for live peer-to-peer radio: a `spore:radio:<id>` link in a post, chat or profile bio shows the station with its live, offline or unknown status; station text is not verified. The **Radio** page lists clock-synced **FreeTunes Radio** channels played directly inside Radica on web, desktop and Android without exposing your IP, the live stations on air in Spore's lobby with a link to Spore's web listener, and an external **SporeFM ↗** link; in Radica Desktop, **Listen in Radica** plays a live Spore station in the Music player through rtc-node)
  - [FreeTunes](https://github.com/scobru/freetunes) (Decentralized music player & releases; its `bot/` can seed live releases on a node, a backup copy, off by default, no availability guarantee)
  - [libp2p-rtc](https://github.com/free-network/libp2p-rtc) (`rtc-node`, the libp2p sidecar behind Radica's **libp2p** call backend on Windows, Linux and macOS: protocol v3 with `live` framing, the built-in node or a Local one you run, its multiaddrs and connection graph in the Debug view)
  - [Clover Reader](https://github.com/free-network/clover-reader) (`74GCZ122m8rqodD3NH66jQk6gwYiCQHX9p8H2sfUw2us`) (Feed reader for Freenet sites and feeds, Radica included, by clover; in the Apps Launcher)
  - [FreePolls](https://github.com/scobru/freepolls) (Anonymous polls in posts & chat)
  - [FreeNames](https://github.com/scobru/freenames) (Decentralized names and resolver)
  - [Orto](https://github.com/scobru/orto) (Encrypted organizer & blog vault)
  - [fedlink](https://github.com/free-network/fedlink) (Freenet ↔ fediverse bridge: claim your persona's `@name@radica.<bridge>` account, follow Mastodon accounts, see their posts as cards and like/reply back from Radica; default bridge `freenet-fedlink.com`, configurable in Settings; following through a public bridge makes your handle and follows public on the fediverse)
    - Orto mini-apps: Notes, Calendar, Tasks, Contacts, Files (with Photos) and Secrets open on their own (`?app=`) as separate cards in the Apps launcher, same sign-in and data as Orto
  - [Fisherman's Horizon](https://github.com/scobru/FH) (Curated Freenet bookmark lists)
  - [FreeHole](https://github.com/scobru/freehole) (Decentralized file transfer via Freenet chunk contracts with Reed-Solomon redundancy)
  - [Freetree](https://github.com/scobru/freetree) (Decentralized Linktree for Freenet & Delta)
  - [Aula](https://github.com/scobru/aula) (`GbG8dmva2QsVJMqCnv9iTXwwdbVjKMfZcTRCF94oTUes`) (Decentralized classroom & coursework on Freenet: classes, assignments, grades)
  - **Hive** (`AqiX61ZEVgTVWudkbTqDv8w57vsQ24ZhjytEGVwzas7A`) (Decentralized Git & code collaboration on Freenet, by `@holdmylatte`)
  - **Atlas** (`771DvtPMwt2PumPyrFvsz7fpvU1gogcmb5qtS1yYEEH9`) (Companion Freenet web app available in the Apps Launcher)
  - [freenet-blob](https://github.com/scobru/freenet-blob) (Fault-tolerant blob storage with Reed-Solomon FEC & auto-healing)
  - [Folio](https://github.com/scobru/folio) (`pzYToSx8kK9xZmc1a5A4nvwy1npgcMMedA4xj7cLaqK`) (Account-free Markdown article writer in the spirit of telegra.ph, also in the Apps Launcher; publishes straight to Radica's own `media-contract` with no Viso persona, and hands back a `radica-article:<hash>` token — paste it into any Radica post and it renders as a full Article card under that post's own real identity)
  - [Liliput](https://github.com/scobru/liliput) (Minimalist Android launcher with a built-in Freenet node, native Radica feed, encrypted DMs/libp2p calls, Viso and Orto sync, alongside Radica and Radica Messenger on Android)
- **Matrix bridge** ([`bridge-matrix/`](bridge-matrix/)): a relay bot you run yourself (Docker, next to your Freenet node) that links a native Radica group to one unencrypted Matrix room, and through mautrix bridges to Telegram, WhatsApp, Signal and Discord. A group with both this and the Telegram bridge relays between the two networks. Needs both the group owner's consent (Add bridge) and the operator's; members see a Bridged badge, removal rotates the room key.
- **Telegram bridge** ([`bridge-telegram/`](bridge-telegram/)): a relay bot you run yourself (same container as the Matrix bridge) that links a native Radica group to one Telegram group, text both ways, with the same two-party consent; with a Matrix bridge in the same group, Matrix and Telegram users see each other. Telegram reads relayed messages in clear.
- **Archive** ([`archive/`](archive/)): a backup you run yourself beside your Freenet node (Docker, or the attester container with `archive` in `RADICA_SERVICES`) that keeps a compressed copy of public feeds and logs, so they survive when the network drops them. Read only, no key; no direct messages, rooms or media files; what authors or moderators remove is removed from it too.
- **maplesyrup** ([maplesyrup.space](https://maplesyrup.space/), [repo](https://github.com/free-network/maplesyrup)): a community Matrix bridge run by a third party outside Freenet, for those without a server of their own; it reads bridged messages in clear.
- **On-Device AI Engine**: [Desert Ant Labs](https://desertant.com)

---

## ⚖️ Terms, Disclaimer & Privacy

Radica is experimental software provided **as is**, without warranty. It has no servers and no central moderation: users are responsible for what they publish. Donations are voluntary gifts, not purchases or investments. See [TERMS.md](TERMS.md) for the full Terms of Use, Disclaimer and Privacy notes.

## 📄 License

This project is licensed under the [MIT License](LICENSE).
