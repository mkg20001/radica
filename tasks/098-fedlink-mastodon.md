# TASK-098: follow Mastodon accounts through fedlink

## Context & Goal
fedlink (`~/freenet-activitypub-bridge`, github.com/free-network/fedlink) bridges Freenet to the fediverse. It already
mirrors Radica: every persona in Radica's `directory` log is `@name@radica.<bridge>`, and a persona can claim that
account in fedlink's portal at once (the Radica key is theirs; `fedlink-core/src/portal.rs` `ClaimAuthor`). An owner
outbox shard carries `follow`/`unfollow`/`post`/`delete` commands; the bridge writes an inbox shard per account with
`note` (replies, mentions, **posts by accounts it follows**), `like`, `boost`, `followed` entries, signed by the bridge.
`freenet-fedlink-site` (npm, typed) reads inboxes and publishes through the owner's delegate. Today a claimed author
account is "profile only" (`portal.rs:385`): it cannot follow anyone.

Idea (maintainer, 2026-12-13): a Radica user talks to fedlink from inside Radica, claims their handle with their
persona, follows Mastodon users with it, and sees those users' posts in Radica as regular posts.

Decisions (maintainer, 2026-12-13):
1. **Handle**: claim the mirrored account `@name@radica.<bridge>` (no verified badge needed). fedlink must let claimed
   Radica author accounts follow (and, below, reply/like).
2. **Bridge**: configurable in Settings (bridge domain + bridge key), with a default instance. **Default:
   `freenet-fedlink.com`, bridge key `DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg`** (the maintainer's instance,
   `fedlink-bridge.service` on `atlas:freenet-prod-mkg`; read from its loopback admin `/api/status` on 2026-12-13). It
   runs the portal and an enabled `radica` extractor source (contract `96nKb99ypu3A9qRF8r2DKhUzpMSpDsFaULZc2SUbMwCe`,
   handle `@radica@radica.freenet-fedlink.com`), so personas are `@name@radica.freenet-fedlink.com`. Never change that
   production instance during development: test against a local fedlink on the testnet.
3. **v1 scope: show + reply/like back**: followed accounts' posts appear in the home feed as regular post cards (remote
   author's name/avatar, a fediverse badge, link to the original); the user can reply to and like them, sent to
   Mastodon through the bridge.
4. **Both repos**: changes in fedlink on its own branch (its tests, incl. the NixOS Mastodon VM test
   `checks.x86_64-linux.federation` where feasible) and in Radica. Queued **after TASK-096**.

## Requirements
- **Talk to fedlink from Radica**: register the persona's app key with the bridge's meta contract and send requests
  over the encrypted request/answer shards as the portal does (reuse `fedlink-core` portal types / `freenet-fedlink-site`
  rather than re-implementing), with the persona's Viso credential where the bridge requires one. Show the claim state
  and the handle.
- **Follow / unfollow** `user@host` from Radica (a "Fediverse" section: search box for a handle, list of who I follow
  and who follows me via `followed`), written to the account's outbox, signed with a key the persona controls (decide:
  the persona key via Radica's identity delegate, or a fedlink delegate key bound to the persona).
- **Inbox → feed**: read the account's inbox shard (bridge-signed, verified against the bridge key), map `note`s from
  followed accounts to Radica post cards in the home feed (sorted with other posts), replies/likes/boosts to my bridged
  posts into Activity. Mark them as fediverse posts (badge, remote profile link opens externally).
- **Reply / like back** from those cards, through the outbox (fedlink needs outbox commands for replying to and liking a
  remote note by its id, if it lacks them).
- **Moderation, all 3 layers** (AGENTS.md): remote text through `analyzeTextContent`/`maskProfanity`, remote images through
  `analyzeImageFile` (`isNsfw`), sensitive flags from Mastodon respected; hidden authors and curator/AI holds apply to
  remote authors too (keyed by their actor URL); **Report** and **Hide Author** on every fediverse post card.
- **Privacy note** in Settings: following via a public bridge makes the handle and follows public on the fediverse.
- Docs: `updates.ts`, `#guide-modal`, `README.md` (Ecosystem: fedlink integration), `CHANGELOG.md`, `CONTEXT.md`;
  fedlink's README/CHANGELOG for its side.
- Tests: unit tests on both sides; Radica e2e on the testnet with a fedlink bridge if it can run locally against a test
  ActivityPub peer (the architect checks what fedlink's VM test offers), else documented manual steps.

## Reality check (2026-12-13)

Read: fedlink `README.md`, `AGENTS.md`, `fedlink-core/src/{lib.rs,portal.rs}`, `fedlink-site/src/js.rs`, `fedlink-portal/src/{app.rs,net.rs}`,
`fedlink-bridge/src/{portal.rs,main.rs,ap.rs}`, `fedlink-meta-contract/src/lib.rs`, viso-auth, whoiam-delegation, clover-extract
`radica.rs`; Radica `whoiam.ts`, `delegate.ts`, `delta.ts`, `contractKey.ts`, `network.ts`, `freenet.ts`, `feedStore.ts`, `main.ts`
(`renderTimeline`, `buildPostCardHtml`, card handlers, Activity), `moderation.ts`, `moderationPolicy.ts`, `logfold.ts`, the testnet runner,
harness, `ci-e2e-lib.mjs`, `flake.nix`, `e2e.yml`.

Nothing of this feature exists yet on either side: `updates.ts`/`git log` have no fedlink entry, and fedlink `feat/radica-follow` is still at
trunk `8fe377e` (no commits). The decisions stand; nothing below changes the product. What the code says:

1. **Radica cannot register with the bridge's existing meta contract.** Its parameters are `bridge key ‖ portal app path`, and every
   registration needs a whoiam certificate *for that path* (`check_registration` → `whoiam_delegation::check`: `path_of(cert.base) ==
   app_path`). Radica's Viso certificate (`StoredSession.cert`, base `http://127.0.0.1:7509/v1/contract/web/<Radica>/`, challenge
   `wd1.<app key>.<nonce>`) is for Radica's path, and Viso will not sign another app's path for Radica (it signs the return URL). The
   format is otherwise exactly whoiam's `Cert` (`base, challenge, ts, sig`), and `AnyCredential::Bare { persona, cert }` needs no badge.
   Fix on fedlink's side (F1 below): the bridge also publishes and reads the **same meta contract code with Radica's app path** as the
   path parameter. No wasm rebuild, a new instance only.
2. **Local (non-Viso) personas can claim.** `createLocalIdentity` signs a self-made whoiam cert for Radica's path naming the device app
   key, which `Bare` accepts; and `ClaimAuthor` goes through at once when the author key is the persona (`author_is_persona`, Radica's
   hex), which holds for both Viso and local personas because Radica's feed key *is* the persona key. A badge is needed only for a
   subdomain. Whether fedlink adds a badge requirement for following is its policy; Radica shows the bridge's refusal reason.
3. **Claimed author accounts are profile only**: `OwnedAccount.claimed` "(profile only)"; the bridge reads portal outboxes
   (`fedlink/outbox/<account>`, signed by an app key, `Log<Command>`) only for `portal_outbox` accounts. `Command` has `post`
   (with `in_reply_to`), `follow`, `unfollow`, `delete`; no like. `Inbound::Note` has `object, actor{id,handle,name}, content, reply_to, url`:
   no attachments, sensitive flag, content warning, avatar or publish time. `ClaimAuthor` needs the handle, which Radica cannot predict
   (fedlink names accounts from the profile).
4. **The fedlink-site npm package does not cover Radica's needs**: its TS API reads inboxes and publishes through the *owner-key delegate*
   with its own node socket; the portal protocol (pointer, meta contract, registration, sealed requests/answers, portal outbox) is Rust
   only (`fedlink-portal/src/net.rs`). The pieces are small and Radica already has most primitives: `contractKey.ts` (`instanceOf`,
   `keyOf`), `network.ts` `getRaw`/`putRaw`/`updateRaw` (+ `fetchCode`), `delta.ts`'s freenet-migrate pointer check (**fedlink's
   `pointer-v1.wasm` hashes to `8wnAPaSRY1oYZCz723fdwK6BgzL6q8ozP3buVovXnt6v`, the same frozen pointer code as `delta.ts` `POINTER_CODE`**),
   X25519 from ed25519 (`crypto.ts`), `@noble/ciphers` (present in `node_modules` through post-quantum, not a direct dependency). The
   shard wasm (freenet-shared `0a03cbe`) hashes to `SHARD_CODE_HASH` `8ZyomK9qgCFGavjjT45q9oCvb7NVstpQPdKWvFKvMvyv` (180 KB); the meta
   wasm to `2o1M85YuLqBxWY23NZgBY3oFC1N356SsX6cLcapowhEP`. So: **port the TS side** (decision in Plan §1).
5. **Moderation keys**: `foldReports` takes any target string; `foldReportQueue` and `foldHandledReports` only `^[0-9a-f]{64}:` (a remote
   report never reaches the moderators' queue today); `foldBlocklist` lowercases targets. `reportContentTarget` notifies moderators with
   `linkPostOwner = author`. The AI helper (attester) reads Radica feeds only: it cannot see remote notes, so AI holds on them happen only
   if a hold target ever names one (checked anyway).
6. **The feed**: `renderTimeline` filters `timelinePosts: Post[]` (`author` must match `HEX64`, cards by `buildPostCardHtml`, actions by
   class in `bindPostCardListeners`). Remote notes cannot pose as `Post`s (likes, comments, profile, signatures all assume a persona key):
   they need their own item type and card, merged by time.
7. **Remote media**: Radica's iframe CSP (`CONTRACT_CONTENT_SANDBOX_CSP`, freenet-core) does not restrict `img-src`, so remote images
   *would* load, which tells every remote server the reader's IP. Plan §3 loads them only on request.
8. **Testnet facts.**
   - clover-extract hard-codes Radica's published `APP_PATH` (`radica.rs:40`) for feed and log ids, so a bridge on the testnet finds no
     testnet feeds. The directory log's own parameters are `radica/directory|<app path>` (F9).
   - `activitypub_federation` 0.6.6 debug mode does talk HTTP: `allow_http_urls`, WebFinger over `http://`, ports and loopback allowed
     (`config.rs` `verify_url_valid`, `webfinger.rs`). But **fedlink writes `https://{host}` into its own actor ids, shared inbox, mention
     hrefs, media and page links** (`ap.rs:106,190,429`, `media.rs:30`, `home.rs:192`, `extract.rs:657`), so a peer cannot dereference the
     bridge over HTTP (F7).
   - **GoToSocial refuses unsigned actor fetches**: tried on 7725 (nixpkgs `gotosocial` 0.22.3, scratch dir, stopped afterwards):
     `GET /users/gerda` → `401 http request wasn't signed`; only `/users/gerda/main-key` (key stub) is public. fedlink sets no
     `signed_fetch_actor`, so its Follow cannot resolve a GTS actor (F8; the same holds for Mastodon servers in AUTHORIZED_FETCH mode).
   - **GTS works HTTP-only on loopback** with: `host: "<name>:<port>"` (as GTS's testrig does), `protocol: http`, `bind-address:
     127.0.0.1`, `http-client.allow-ips: ["127.0.0.1/32","::1/128"]`, `http-client.insecure-outgoing: true` (WebFinger/host-meta/nodeinfo
     over HTTP), and `web-template-base-dir`/`web-asset-base-dir` pointing into `<pkg>/share/gotosocial/web/` (without them it panics
     "cannot find index.tmpl"). Verified: GTS resolved `@fern@fake.localhost:7727` (a fake HTTP actor on 7727) with signed GETs over HTTP.
   - `*.localhost` resolves to `::1` and `127.0.0.1` here (glibc `myhostname`); the bridge's extractor subdomain (`radica.<domain>`)
     depends on it.
   - A GTS API token can be scripted: `POST /api/v1/apps` → `GET /oauth/authorize` → `POST /auth/sign_in` (form `username`=email,
     `password`, cookie jar) → `POST /oauth/authorize` → 302 `/oauth/oob?code=` → `POST /oauth/token`; then `POST /api/v1/statuses` posted.
     `admin account create` works once the server has started (the very first run, before migrations, left a half-made account);
     `admin account confirm` is not needed.
   - fedlink's portal loop (meta contract, registrations, requests) runs only when `portal` is set; a stub directory with one
     `index.html` is enough (the loop archives whatever the directory holds). The bridge key is made on first start (`db.inbox_key()`) and
     shown by `GET /api/status` (`bridge_key`).
   - fedlink's own `checks.federation` is a NixOS VM pair with HTTPS and a test CA, needs KVM and builds freenet-core: not usable inside
     Radica's harness; it stays fedlink's test.
9. **Production default** (`freenet-fedlink.com`, `DCm9tz…7gSg`) runs today's fedlink: until F1–F6 ship there, Radica must say "this
   bridge does not support Radica yet" (no Radica meta contract) instead of failing. Never used in development.

## Plan

### Assumed fedlink contract (`after: fedlink feat/radica-follow`)
Radica builds against this; the builder confirms each item against fedlink's branch and updates this list (names may change, the
shapes are what Radica needs). Marked `// ASSUMED fedlink Fn` in code until confirmed.

| # | fedlink change | wire shape Radica uses |
|---|---|---|
| F1 | Bridge publishes and reads the meta contract (same `META_WASM`) also for client app paths from config (`client_apps = ["/v1/contract/web/<Radica>/"]`, testnet: the testnet Radica path); registrations there are personas like the portal's | `meta_params(bridge, RADICA_APP_PATH)`; delta `{"config":null,"registrations":[Registration]}` |
| F2 | Claimed author accounts: the bridge reads every linked (not unlinked) device's portal outbox `fedlink/outbox/<OwnedAccount.name>` and runs `follow`, `unfollow`, `like`, `unlike`, `post` with `in_reply_to` | `Log<Command>` signed by the app key |
| F3 | `Command::Like { object }`, `Command::Unlike { object }` (Undo Like); `js.rs` `OutboxCommand` updated | `{"type":"like","object":"<AP id>"}` |
| F4 | `Request::ClaimOwnAuthor {}`: claims the author account of any extractor source whose author key is the persona; `Done{detail: handle}` or `Rejected` ("not mirrored yet") | `{"op":"claim_own_author"}`; fallback `{"op":"claim_author","handle":…}` |
| F5 | `Inbound::Note` optional `published` (unix s), `summary` (content warning), `sensitive`, `attachments: [{url, media_type?, description?}]`, `in_reply_to` (remote parent id); `Actor` optional `avatar`, `url` (profile page). Absent = today's entries | all optional, `skip_serializing_if` |
| F6 | `OwnedAccount` optional `following: [{actor, handle, accepted}]` | Radica falls back to folding its own outbox |
| F7 | `debug = true`: local URLs use `http://`, domain may carry a port | config only |
| F8 | Signed fetches (`signed_fetch_actor`, an instance actor) | config only |
| F9 | Radica extractor derives the app path from the directory log's parameters (`radica/directory|<path>`), clover-extract rev bump | config only |
| F10 | A reply (`post` with `in_reply_to`) cc's and Mentions the parent's author | none |

### 1. Talking to the bridge (`ui/src/fedlinkWire.ts`, `ui/src/fedlink.ts`, `ui/src/pointer.ts`)
- **Port the protocol to TS** (not the wasm package): `fedlink-site` covers neither the portal protocol nor Radica's socket, and its wasm
  would add a second node connection. Everything is byte-for-byte checked against **fixtures generated from fedlink's own Rust**
  (`ui/tests/fixtures/fedlink/gen/`, a tiny Cargo program on a git dependency of fedlink at the pinned rev; not built by CI; its output
  JSON is committed). Never hand-written vectors.
- `fedlinkWire.ts` (pure, DOM-free): signed shard (`params = writer ‖ name`, state `version u64 BE ‖ sig 64 ‖ payload`, sig over
  `params ‖ version BE ‖ payload`, `verify_strict` semantics: zip215 off), `SHARD_CODE_HASH`, instance id via `contractKey.ts`;
  `Log`/`Entry` JSON (flattened); `Sealed` (X25519 from both ed25519 keys as `crypto.ts` does, `HChaCha20(shared, 0¹⁶)`, XChaCha20-Poly1305,
  random 24-byte nonce; JSON `{nonce:[24], data:[…]}`); `meta_params`, `register_message` (`fedlink-meta/register-v1 ‖ params [‖ counter BE]`),
  `SignedConfig` verify (`fedlink-meta/config-v1 ‖ params ‖ JSON{version,domain,approvals}` in that key order); credential JSON
  `{"persona":[32 numbers],"cert":{base,challenge,ts,sig}}`; tolerant parsers for `Answer`, `Outcome`, persona-state entries
  (`subdomain`, `devices`, `ban`, `account:*`), `Command`, `Inbound` (unknown `type` skipped, unknown fields ignored).
- `pointer.ts`: `verifyPointer(state, authorHex, appId)` and `pointerKey(authorHex, appId)` moved out of `delta.ts` (Delta keeps its
  behaviour); fedlink's pointer is `pointerKey(bridge, "fedlink.meta")`.
- `ui/src/wasm/signed_shard_contract.wasm` (asset, `?url`), PUT only when a shard does not exist yet; its BLAKE3 checked against
  `SHARD_CODE_HASH` at load (a mismatch is an error, never a silent new key).
- **Keys**: the request log, the outbox and the sealing all use Radica's **app key** (`getAppKeySecret`; Viso's handed key is the same
  on every device, so one request log and one outbox per persona; a local persona has one per device). The certificate is the session's;
  if its challenge names another key than the current app key: a local persona mints a fresh cert (it holds the seed), a Viso persona is
  asked to sign in again. No fedlink delegate, no persona secret leaves where it is.
- `FedlinkClient` (`fedlink.ts`, over a small net adapter for tests: `get(key, fetchCode)`, `put(key, code, params, state)`,
  `update(key, delta)`): `connect()` (pointer → verify → meta key for Radica's path → GET with `fetchCode` → verify config, compare
  domain; no meta contract = `unsupported`), `register()` (PUT empty `fedlink/requests` v1 if absent, then the delta; once per bridge,
  persona and app key, cached), `send(request)` (append sealed entry, version + 1, read back), `status()` (responses shard
  `fedlink/responses/<app key>` signed by the bridge → persona state + answers; my unanswered requests from my own log), `claim()`
  (`ClaimOwnAuthor`, F4 fallback: `ClaimAuthor` with a handle typed by the user), `nameDevice("Radica")` once. **Resend** as the portal
  does: a request unanswered after 2 min rewrites the request log at version + 1; a registration not seen by the bridge after 2 min is
  sent again with `counter + 1`.
- **Outbox** (`fedlink/outbox/<OwnedAccount.name>`): `follow`, `unfollow`, `like`, `unlike`, `reply` (= `post` with `in_reply_to`, content
  `<p>` + escaped text + an `h-card` mention of the parent author). Read-modify-write right before the PUT and read back (two devices with
  the same Viso app key write the same shard; a lost append is retried once). Other devices' outboxes (app keys from the `devices` entry)
  are read for the follow/like/reply state.
- **Inbox** (`fedlink/inbox/<OwnedAccount.name>`, writer = bridge key): verified with the bridge key, parsed once per new version
  (version cached), read every 60 s while signed in, claimed and visible, and on demand (Refresh). 4 MiB worst case.
- State cached per persona and bridge key in `radica_fedlink_<persona>_<bridge key>` (persona state, last inbox version and entries,
  outbox versions): public data, listed in `storageKeys.ts` as a device cache (not sensitive), dropped on sign-out.

### 2. Bridge settings and default (`ui/src/fedlinkConfig.ts`)
- `{domain, key}` per device in `radica_fedlink_bridge`; default **`freenet-fedlink.com` / `DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg`**,
  or `TESTNET.fedlink` in a testnet build. Validation: key base58 of 32 bytes; domain `host[:port]` (a port only in a testnet build).
  The signed config's `domain` must match (else "the bridge says it is <domain>"). Reset to default. Changing the bridge drops the cache.
- `radica_fedlink_media` (load fediverse pictures without asking): default off.
- Handle shown as `@<name>@<radica source domain>` from the `account:*` entry's `handle`, never computed.
- **Privacy note** (Settings section and once before the first follow): following through a public bridge publishes my handle, who I
  follow, my likes and replies on the fediverse, under a name linked to my Radica persona; the bridge operator sees them.
- Testnet: `TestnetConfig.fedlink?: { domain, bridgeKey }` (validated in `testnet-define.mjs`), and `check-no-testnet` adds the bridge key
  of each testnet config as a forbidden needle.

### 3. Inbox → feed cards and Activity (`ui/src/fediFeed.ts`, `ui/src/fediCard.ts`)
- `FediItem` from each `note` without `reply_to`: `{entryId, object, url, actor{id, handle, name, url, avatar}, text, summary, sensitive,
  attachments, inReplyTo, ts = (published ?? at)·1000}`. `text` from the bridge's sanitized HTML by `fediHtmlToText` (pure: tags dropped,
  `<br>`/`</p>` → newlines, `<a href>` kept as text links, entities decoded; never inserted as HTML), then rendered like captions
  (escape + linkify, external links through `openExternalUrl`).
- **Keys**: remote author key `fediAuthorKey(actorId) = "fedi:" + actorId.toLowerCase()` (lowercase because `foldBlocklist` lowercases);
  report target `fediTarget(item) = fediAuthorKey(actor.id) + ":" + object` (raw note id). Exported as `FEDI_PREFIX`.
- **Feed placement**: in Explore and Following scopes, category All or Thought, no community open; search matches text and handle, a
  tag filter matches `#tag` in text; "Top" sort leaves them out; merged by `ts` with Radica posts before paging (`mergeTimeline`, pure).
  Newest 200 kept.
- **Card** (`fediCard.ts`): remote name and handle, a **Fediverse** badge, time, "Open original" (external), the remote profile link opens
  externally, content warning collapsed behind its summary (Show), attachments as placeholders, actions **Like**, **Reply**, **Report**,
  **Hide Author**, and **Remove** for global moderators; my replies (from my outboxes) listed under it. Never `.like-btn`/`.report-post-btn`
  classes: own `fedi-*` classes and `data-fedi-*` attributes.
- **Activity**: `note` with `reply_to` → "replied to your post", `like` → "liked your post", `boost` → "boosted your post",
  `followed` → "followed you on the fediverse"; stored with `recordLocalNotification` as `NotificationItem` (`id: "fedi_" + entry id`,
  `from: fediAuthorKey`, `linkUrl` = note URL; `linkPostId` when the bridge's `post` id names my Radica post: the builder records the id
  shape found). Dismiss/clear work as for others.
- **Moderation, all 3 layers** (keyed by actor URL):
  1. On-device: text through `maskProfanity` when the reader's `MASK_BAD_WORDS_KEY` is on; my reply text through `okToPublish`
     (`analyzeTextContent`). Pictures (attachments, avatars) load only on a tap, or always with `radica_fedlink_media`: fetched with
     `credentials: "omit"`, `referrerPolicy: "no-referrer"`, https only (http only in a testnet build), ≤ 8 MB, then
     `analyzeImageFile`: score ≥ `NSFW_BLOCK` → not shown, ≥ `NSFW_SENSITIVE` or Mastodon `sensitive` → blurred with Reveal, scanner
     unavailable or fetch refused (CORS) → **fail closed**: not shown, "Open original" only. Avatars default to a monogram.
  2. Policy (`moderationPolicy.ts`): an item is hidden when `isAuthorHidden(fediAuthorKey)` (local hide or a trusted curator's block) or
     `isTargetReported(fediTarget)` (my report, a trusted curator's, a global moderator's Remove, an AI hold). Remote authors are never
     "me".
  3. Manual: **Report** → `submitContentReport` with the fedi target and `extra: { fedi: { url, handle } }` in the report body (old
     clients ignore it), moderators notified without `linkPostOwner` (text names the handle); **Hide Author** → `setHiddenUser(fediAuthorKey)`;
     Blocklists' Hidden list shows the handle and no profile link for `fedi:` keys; `foldReportQueue`/`foldHandledReports` accept
     `fedi:` targets and carry `url`/`handle`, so the moderation queue shows them with an external link, Remove and Dismiss.

### 4. Follow UI, like and reply (`ui/index.html`, `ui/src/fediGlue.ts`)
- **Identity → Fediverse** tab (new, Radica and Messenger): bridge status (connected / unsupported / unreachable), claim button and
  state (pending, handle, refusal reason; manual handle field only when `ClaimOwnAuthor` is refused as unknown), follow box (`user@host` or
  actor URL; validation), **Following** (with pending/accepted when F6 gives it; Unfollow), **Followers** (from `followed` entries),
  Refresh. **Settings → Fediverse bridge** section: domain, key, Reset, "Load fediverse pictures automatically", privacy note, link to the tab.
- Like toggles `like`/`unlike`; Reply opens a small composer under the card (same limits and checks as a comment), sends `post` with
  `in_reply_to`. Optimistic state, reconciled with the outbox read back.
- Requires an identity (guest: the tab explains); nothing runs until the user opens the tab or has claimed.

### 5. Testnet integration (`ui/scripts/testnet*.mjs`, `ui/testnet/fedlink/`, `flake.nix`)
- Opt-in: `--fedlink` / `RADICA_TESTNET_FEDLINK=1` on the runner (A only; `--attach` never starts or stops them). Ports: base =
  testnet port + 200 (interactive 7710, harness 7720): bridge public base+1, admin base+2, GTS base+3; `RADICA_TESTNET_FEDLINK_PORT`
  overrides the base; any of them equal to 7509, 7510 or 7520 is refused. State in `<testnet dir>/fedlink/{bridge,gts}/`, wiped by
  `--fresh`, logs next to the node's.
- Binaries: `FEDLINK_BRIDGE_BIN` (default `fedlink-bridge`), `GOTOSOCIAL_BIN` (default `gotosocial`), GTS web dir derived from the
  binary (`../share/gotosocial/web`) or `GOTOSOCIAL_WEB_DIR`. Missing tools, a failing start or `radica.localhost` not resolving: the runner
  writes `<dir>/fedlink/status.json {ok:false, reason}` and goes on without fedlink (**best-effort**, never fails the testnet).
- Order with fedlink: node → bridge (`fedlink.toml`: `domain = "localhost:<b>"`, `bind`/`admin_bind` 127.0.0.1, sqlite in the state dir,
  `node` = the testnet node, `poll_secs = 10`, `portal = <stub dir>`, `debug = true`, `client_apps = [testnet Radica path]` (F1, name
  ASSUMED)) → `bridge_key` from `GET /api/status` → build with `fedlink: {domain, bridgeKey}` in the build config → publish → seed →
  `POST /api/sources` `{name:"radica", contract:<testnet directory log id>, kind:"radica-log", enabled:true}` (id printed by the seed bundle's
  new `--directory-id`) → GTS (`config.yaml` as in Reality check 8, `host: "localhost:<g>"`) → wait for `/api/v1/instance` → user
  `gerda` (`Gerda (GoToSocial)`, email `gerda@gts.test`, fixed test password, idempotent; sign-in check, one wipe-and-retry) → token
  cached in `gts/token.json` (0600) → `status.json {ok:true, bridge, gts, gerda}`. Stopped (bridge, then GTS, then node) on every way out.
- Without `--fedlink` the order and the build are as today.
- Flake: input `fedlink` (`github:free-network/fedlink/<rev>`, pinned in `flake.lock`, no `follows`; local work:
  `--override-input fedlink git+file:///…/freenet-activitypub-bridge?ref=feat/radica-follow`), `devShells.e2e-fedlink` = `e2e` +
  `fedlink.packages.<sys>.fedlink-bridge` + `pkgs.gotosocial` (the plain `e2e` shell does not build fedlink); `apps.ci-e2e` honours
  `RADICA_E2E_SHELL` (default `e2e`). Never `fedlink-portal` (dioxus build): the stub dir replaces it.

### 6. Harness e2e and CI (`ui/testnet/e2e/fedlink.mjs`, `ci-e2e-lib.mjs`, `e2e.yml`)
- `app:testnet-headless -- --fedlink --script ui/testnet/e2e/fedlink.mjs`: `skip(h, reason)` when `status.json` is not ok; sign in as Alice
  (Mock Viso) → Identity → Fediverse → claim → handle `@alice…@radica.localhost:<b>` shown → follow `gerda@localhost:<g>` → Following shows
  it (accepted when F6) → the script posts as gerda (GTS API, unique text) → a `.fedi-card` with that text appears in Alice's feed (≤ 5 min,
  Refresh allowed) → Like → GTS `GET /api/v1/notifications` has a `favourite` from Alice's handle → Reply → the GTS status context has a
  descendant from Alice with the text. Screenshots at each step.
- `ci-e2e-lib.mjs`: step `e2e-fedlink` (best-effort, needs build/tools/desktop-build, harness), skipped with "fedlink-bridge/gotosocial not
  in this shell" outside `e2e-fedlink`. `e2e.yml`: second job `e2e-fedlink` (`continue-on-error: true`, same caches,
  `RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-fedlink`), artifacts as the first job.

### Data shapes and compatibility
- No Radica contract changes; no `legacy.ts` change. New signed data Radica writes lives in fedlink's shards (fedlink's formats).
- `blocklist/<me>` / `reports` entries: `report` with a `fedi:` target and an optional `fedi: {url, handle}` body field; old clients fold
  them (no match) and their queues skip them (hex-only regex). `radica_hidden_users` may hold `fedi:` keys; every reader of that list must
  tolerate non-hex keys (Blocklists list, chat `isHiddenAuthor` are string compares).
- `NotificationItem.linkUrl?` (local storage only). Inbox entries without F5 fields render as text cards.

### Moderation summary
Layer 1: `maskProfanity`, `okToPublish`/`analyzeTextContent` on replies, `analyzeImageFile` on every remote picture (fail closed), Mastodon
`sensitive` and content warnings honoured. Layer 2: hidden/blocked remote authors and reported/removed/AI-held remote notes dropped by
`fediAuthorKey`/`fediTarget`. Layer 3: Report, Hide Author (and Remove for global moderators) on every fediverse card; reports reach the
moderation queue.

### New CONTEXT.md terms
Fedlink bridge (Radica side), Bridge settings, Client app meta contract, Fediverse handle, Fedlink outbox, Fediverse inbox, Fediverse card,
Remote author key, Fediverse report target, Remote picture gate, Testnet fediverse (bridge + GoToSocial), Assumed fedlink contract.

### Open questions (defaults chosen, not blocking)
- Remote pictures load on tap by default (privacy). Change the default only by maintainer decision.
- Local personas may claim (the protocol allows it); fedlink may add a policy.

## Tasks

- [ ] [core] core-1: fixture generator `ui/tests/fixtures/fedlink/gen/` (Cargo, git dep on fedlink at a pinned rev, `cargo run` prints JSON) and committed `ui/tests/fixtures/fedlink/*.json`: shard state (key `[1;32]`, name, version, payload), `Sealed` (keys `[1;32]`/`[2;32]`, nonce `[7;24]`, a `Request`), meta params, `Registration` (Bare credential, fixed cert, counter 0 and 3), `SignedConfig`, `Log<Command>`, inbox entries. Re-run after fedlink lands F3–F6 (`after: fedlink feat/radica-follow` for those cases).
- [x] [core] core-2: `ui/src/pointer.ts` (`verifyPointer(state, authorHex, appId)`, `pointerKey`) moved out of `delta.ts`; `delta.ts` imports it, no behaviour change.
  > core: `ui/src/pointer.ts` exports `POINTER_CODE`, `pointerParams(authorHex, appId)`, `pointerKey(authorHex, appId)`, `verifyPointer(state, authorHex, appId)` (same bytes and checks as before: 100-byte state, version > 0, `verify_strict`). `delta.ts` keeps its zero-argument `pointerKey()` / one-argument `verifyPointer(state)` as thin wrappers over them (so `tests/delta.test.ts` is unchanged and passes). fedlink: `pointerKey(bytesToHex(bs58.decode(bridgeKey)), "fedlink.meta")`.
- [ ] [core] core-3 (after: core-1): `ui/src/fedlinkWire.ts` crypto/format half: shard params/state sign+verify, `SHARD_CODE_HASH` + instance id, Log/Entry JSON, `Sealed` seal/open, meta params, register message, `SignedConfig` verify, credential + `Registration` JSON; `@noble/ciphers` as a direct dependency (`ui/package.json`, lock); `ui/src/wasm/signed_shard_contract.wasm` (freenet-shared `0a03cbe`) with the hash check.
- [ ] [core] core-4 (after: core-3): `fedlinkWire.ts` protocol half: tolerant parsers/builders for `Request` (incl. ASSUMED `claim_own_author`), `Outcome`, `Answer`, persona-state entries, `OwnedAccount` (+ ASSUMED `following`), `Command` (+ ASSUMED `like`/`unlike`), `Inbound` (+ ASSUMED F5 fields).
- [x] [core] core-5: `ui/src/fedlinkConfig.ts` (default bridge, `TESTNET.fedlink`, validation, storage) + `storageKeys.ts` keys; `testnetConfig.ts` `fedlink?`; `ui/scripts/testnet-define.mjs` validation; `ui/scripts/check-no-testnet.mjs` bridge-key needle.
  > core: `ui/src/fedlinkConfig.ts`: `FedlinkBridge {domain, key}`, `DEFAULT_FEDLINK_BRIDGE` (`freenet-fedlink.com` / `DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg`), `defaultFedlinkBridge(testnet = TESTNET)` (maps `TESTNET.fedlink.bridgeKey` → `key`), pure validators `validFedlinkKey` (canonical base58 of 32 bytes), `validFedlinkDomain(input, allowPort = !!TESTNET)` (lower-cased; tolerates an `https://` prefix, `http://` only in a testnet build, and a trailing `/`; published build: ≥ 2 labels, no port), `validateFedlinkBridge` → `{ok, bridge} | {ok:false, error:"domain"|"key"}`, `parseStoredBridge(raw, fallback, allowPort)`, `sameFedlinkBridge`, `fedlinkDomainMismatch(bridge, configDomain)` (null or the bridge's own domain), `fedlinkKeyHex(key)` (for `pointerKey(hex, "fedlink.meta")`); storage helpers `loadFedlinkBridge`, `saveFedlinkBridge(form)` (default stored as absent; a different key drops every cache; returns `changed`), `resetFedlinkBridge`, `isDefaultFedlinkBridge`, `fedlinkMediaAuto` / `setFedlinkMediaAuto` (default off), `fedlinkCacheKey(persona, bridgeKey)`, `isFedlinkCacheKey(k, persona?)` (never the two settings keys), `dropFedlinkCache(persona?)` (for sign-out, core-6/ui-3). Keys `FEDLINK_BRIDGE_KEY` = `radica_fedlink_bridge`, `FEDLINK_MEDIA_KEY` = `radica_fedlink_media`, `FEDLINK_PREFIX` = `radica_fedlink_`, all listed in `storageKeys.ts` with no flags (not sensitive, durable or hash-safe). `testnetConfig.ts`: `fedlink?: {domain, bridgeKey}`. `testnet-define.mjs`: optional `fedlink` (null/absent = left out of the canonical JSON, so existing configs give the same output), `domain` = lower-case `host` or `host:port` (1–65535), `bridgeKey` via exported `isBase58Key32`; errors `fedlink must be an object`, `fedlink.domain must be host or host:port (lower case)`, `fedlink.bridgeKey must be base58 of 32 bytes`. `check-no-testnet.mjs` `forbiddenNeedles` adds `fedlink.bridgeKey`. Checked: a lib bundle of a `loadFedlinkBridge()` consumer built with a fedlink testnet config carries the marker, mock Viso key and local bridge key (all found by `findTestnetTraces`), the same bundle without the config has none of them and only the default key; the full app bundle does not contain the testnet bridge key yet only because nothing imports `fedlinkConfig.ts` until ui-3 (Rollup drops the unused `TESTNET.fedlink`). Note for core-10: the runner must write `fedlink: {domain, bridgeKey}` into `.testnet/build/config.json` (`testnet-lib.mjs` `buildConfig`) and must never use the default bridge key there (it would make every normal build fail the check).
- [ ] [core] core-6 (after: core-2, core-4, core-5; after: fedlink feat/radica-follow F1, F4): `ui/src/fedlink.ts` `FedlinkClient`: net adapter, `connect` (incl. `unsupported`), `register`, `send`, `status`, `claim`, `nameDevice`, resend rules, cert/app-key check (local persona re-mints), cache.
- [ ] [core] core-7 (after: core-6; after: fedlink feat/radica-follow F2, F3): `fedlink.ts` outbox (follow/unfollow/like/unlike/reply, read-back retry, other devices' outboxes) and inbox (verify with bridge key, parse once per version), polling start/stop hooks for the UI.
- [ ] [core] core-8 (after: core-4): `ui/src/fediFeed.ts`: `FediItem`, `fediHtmlToText`, `FEDI_PREFIX`/`fediAuthorKey`/`fediTarget`, `visibleFediItems(items, policy)`, follow/like/reply state folds, Activity items from inbox entries, `mergeTimeline` (scopes, category, search, tag, Top).
- [ ] [core] core-9 (after: core-8): moderation plumbing: `moderationPolicy.ts` (`submitContentReport` `extra`, no `linkPostOwner` for `fedi:`), `freenet.ts` `reportPost(..., extra)`, `logfold.ts` `foldReportQueue`/`foldHandledReports` accept `fedi:` targets and carry `url`/`handle`, `types.ts` `NotificationItem.linkUrl` and the report item fields.
- [ ] [core] core-10 (after: core-5; after: fedlink feat/radica-follow F1, F7, F8, F9 for config names): `ui/scripts/testnet-lib.mjs` (`--fedlink`/`RADICA_TESTNET_FEDLINK`, port plan and refusals, paths, `fedlink.toml` and GTS `config.yaml` writers), `ui/testnet/fedlink/{bridge.mjs,gts.mjs,portal-stub/index.html}` (admin API calls, GTS seeding, OAuth token helper, API helpers for e2e), `ui/testnet/seed.ts` `--directory-id`.
- [ ] [core] core-11 (after: core-10): `ui/scripts/testnet.mjs` fedlink wiring per Plan §5 (order, best-effort `status.json`, cleanup on every way out, `--attach` untouched). Smoke: `RADICA_TESTNET_DIR=<scratch> RADICA_TESTNET_PORT=7530 node ui/scripts/testnet.mjs --fresh --no-app --fedlink`, never 7509/7510/7520 or `.testnet/`; note timings here.
- [ ] [core] core-12 (after: core-11): `ui/scripts/harness.mjs` + `testnet-headless.mjs` pass `--fedlink`; `ci-e2e-lib.mjs` step `e2e-fedlink`; `flake.nix`/`flake.lock` (`fedlink` input, `devShells.e2e-fedlink`, `apps.ci-e2e` `RADICA_E2E_SHELL`); `.github/workflows/e2e.yml` job `e2e-fedlink`. Do not push.
- [x] [ui] ui-1: `ui/index.html` Identity tab **Fediverse** (panel per Plan §4) and **Settings → Fediverse bridge** section with the privacy note; `ui/src/identityTabs.ts` (`fediverse` tab); `ui/src/styles/fediverse.css` (+ import), cards included.
  > ui: done 2026-12-13. Tab `fediverse` sits between Devices and Extra; visible signed in (Radica and Messenger) and signed out in Radica (guest note only), hidden in Messenger's signed-out gate. Static markup, no `innerHTML`; everything that needs the client starts disabled/empty for `fediGlue.ts` (ui-3).
  > Identity tab ids: `identity-tab-fediverse`, `identity-panel-fediverse`, `fedi-guest-note` (shown by `identity.ts` when signed out), `fedi-account-box` (shown when signed in), `fedi-bridge-section`, `fedi-bridge-status` (badge, `role="status"`, `data-state` = idle | connecting | connected | unsupported | unreachable), `fedi-bridge-domain`, `fedi-refresh-btn` (disabled), `fedi-open-settings-btn` (wired: opens Settings at the bridge section), `fedi-claim-section`, `fedi-handle-val`, `fedi-copy-handle-btn` (hidden), `fedi-claim-btn` (disabled), `fedi-claim-status` (live, `data-tone="error"` turns it red), `fedi-manual-claim` (hidden), `fedi-manual-handle-input`, `fedi-manual-claim-btn` (disabled), `fedi-follow-section`, `fedi-follow-form` (`novalidate`, submit = Follow), `fedi-follow-input` (disabled), `fedi-follow-btn` (disabled), `fedi-follow-error` (`role="alert"`, hidden), `fedi-follow-hint`, `fedi-following-section`, `fedi-following-count`, `fedi-following-list` (`<ul role="list">`), `fedi-following-empty`, `fedi-followers-section`, `fedi-followers-count`, `fedi-followers-list`, `fedi-followers-empty`. Rows: `<li class="fedi-account-row">` with `.fedi-account-name`, `.fedi-account-state`, a button; the empty text hides itself when the list has children.
  > Settings ids: `settings-fedi-section`, `fedi-bridge-domain-input`, `fedi-bridge-key-input`, `fedi-bridge-error` (`role="alert"`, hidden, `.settings-field-error`), `fedi-bridge-save-btn`, `fedi-bridge-reset-btn`, `fedi-bridge-msg` (live), `fedi-media-toggle` (unchecked), `fedi-privacy-note` (Plan §2 text), `settings-to-fediverse-btn` (wired: opens Identity → Fediverse).
  > CSS: `ui/src/styles/19-fediverse.css` (numbered like the other style files, imported last in `style.css`), includes card classes for ui-2: `.fedi-card` + `.fedi-card-head`, `.fedi-avatar`, `.fedi-author`, `.fedi-author-name`, `.fedi-handle`, `.fedi-time`, `.fedi-badge`, `.fedi-text`, `.fedi-cw`, `.fedi-media` / `.fedi-media-item` (`.is-blurred`, `.is-blocked`, `.is-unverified`), `.fedi-actions` / `.fedi-action` (`aria-pressed`, `.is-danger`), `.fedi-replies` / `.fedi-reply`, `.fedi-reply-composer`.
  > note for [test]: `tests/identityTabs.test.ts` fails 2 cases by design (new `fediverse` tab in `IDENTITY_TABS` and in the arrow-key order); expected now: signed in `profile, access, devices, fediverse, extra`, signed out `access, fediverse, extra`, Messenger `profile, access, devices, fediverse`, Messenger signed out `access`; `extra` → ArrowRight wraps to `profile`, `profile` → ArrowLeft/End is `extra`, `devices` → ArrowRight in Messenger is `fediverse`, End in Messenger is `fediverse`. `tests/identityTabsMarkup.test.ts` `TABS` can add `fediverse` with the ids above (passes today without it).
- [ ] [ui] ui-2 (after: core-8): `ui/src/fediCard.ts` card markup per Plan §3 (badge, handle, external links, content warning, picture placeholders and states: tap to load, blurred, blocked, unverified, actions, my replies), pure string builder, `fedi-*` classes only.
- [ ] [ui] ui-3 (after: core-6, core-7, core-9, ui-1, ui-2): `ui/src/fediGlue.ts`: settings form ↔ `fedlinkConfig`, Fediverse tab render and actions (claim, follow/unfollow with the one-time privacy confirm, refresh), client start/stop on sign-in/out, card actions (like, reply composer with `okToPublish`, Report via `submitContentReport` + `extra`, Hide Author, Remove for global mods, picture gate with `analyzeImageFile` fail-closed, content warning, open external), Activity items via `recordLocalNotification`.
- [ ] [ui] ui-4 (after: ui-3, core-9): `ui/src/main.ts`: `renderTimeline` merges fedi cards (`mergeTimeline`), `getAuthorDisplayName`/avatar for `fedi:` keys, Activity rows with `linkUrl` open externally, Blocklists Hidden list for `fedi:` keys (handle, no profile), moderation queue items for `fedi:` targets (external link, Remove, Dismiss), `initFediGlue`.
- [ ] [ui] ui-5 (after: ui-4): `ui/src/updates.ts` entry (2026-12-13 or the day it ships) and `#guide-modal` `<details>` "Follow Mastodon accounts (fediverse)" (claim, follow, like/reply, privacy, pictures on tap, Report/Hide).
- [ ] [test] test-1 (after: core-2, core-3, core-4, core-5): `ui/tests/fedlinkWire.test.ts` against the fixtures (shard sign/verify, wrong writer/name rejected, sealed both ways and wrong key, registration bytes, config verify, tolerant parsers incl. unknown types), `ui/tests/pointer.test.ts` (Delta regression + fedlink pointer), `fedlinkConfig` validation, `testnet-define`/`check-no-testnet` bridge key. `npm test`.
- [ ] [test] test-2 (after: core-6, core-7): `ui/tests/fedlink.test.ts` with a fake net: connect (unsupported, domain mismatch), register once, request round trip, resend after 2 min (fake clock), claim fallback, outbox append + lost-append retry, inbox from a wrong signer rejected, cache per bridge key.
- [ ] [test] test-3 (after: core-8, core-9): `ui/tests/fediFeed.test.ts`: html→text incl. script/attribute/entity cases, keys (lowercase), visibility (local hide, curator block, my report, moderator Remove, AI hold), content warning/sensitive flags, `mergeTimeline` order/scopes/Top/search, Activity items; `logfold` queue/handled with `fedi:` targets; `submitContentReport` extra and no post link.
- [ ] [test] test-4 (after: core-10, core-12): `testnet-lib` fedlink options, port plan and refusals (7509/7510/7520), config writers (TOML, GTS YAML fields from the Reality check), `ci-e2e-lib` `e2e-fedlink` planning and skip.
- [ ] [test] test-5 (after: core-12, ui-4; after: fedlink feat/radica-follow merged or overridden): `ui/testnet/e2e/fedlink.mjs` per Plan §6; run in the harness only (own `RADICA_HARNESS_PORT`, never 7509/7510/7520/`.testnet/`) with `nix develop .#e2e-fedlink` (`--override-input fedlink …` until pinned), then `RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-fedlink`; record results and timings here.
- [ ] [test] test-6 (after: all): `npm test`, `npm run build`, `check-no-testnet` with a fedlink testnet config present, full `nix run .#ci-e2e`; AGENTS rules (3 moderation layers on fediverse cards, updates/guide), `CHANGELOG.md`, `README.md` Ecosystem (fedlink: follow Mastodon accounts, testnet fediverse), `CONTEXT.md` terms match the code; close the spec and its `ISSUES.md` row.

## Status
🟡 IN_PROGRESS (planned 2026-12-13; fedlink side on fedlink branch `feat/radica-follow`, Radica builds against the assumed contract F1–F10)
