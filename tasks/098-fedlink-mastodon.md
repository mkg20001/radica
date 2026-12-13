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

## Reality check (2026-12-13, second pass: fedlink `feat/radica-follow` at `b30cb92`)

fedlink built the contract on `origin/feat/radica-follow` (`3b8baa1`..`b30cb92`, pushed, not on `trunk` yet). Read: README, `scripts/local-federation.sh`,
`fedlink-core/src/{lib.rs,portal.rs}`, `fedlink-site/src/js.rs`, `fedlink-bridge/src/{portal.rs,sync.rs,ap.rs,main.rs,extract.rs}`, migration
`0012_follows_likes.sql`, `fedlink-meta-contract` `check_registration`, clover-extract `c967bb1` `radica.rs`. Production is being deployed with
`client_apps = ["/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/"]` (= `RADICA_APP_PATH`). Radica side: nothing shipped beyond core-2,
core-5, ui-1 (no `updates.ts` entry). No product decision changes; the Plan below is reconciled item by item (table F1–F10). What differs from the
first pass:

1. **Register**: `meta_key(bridge, pointer state, app path)` takes the code hash from the pointer (not a constant), params `meta_params(bridge, app path)`;
   UPDATE delta `{"config":null,"registrations":[Registration]}` (`registration_delta`); credential `bare_credential` = `{"persona":[32 numbers],
   "cert":{base,challenge,ts,sig}}`, challenge `connect_challenge` = `wd1.<app key hex>.<nonce>`, signed message `connect_message` =
   `whoiam-connect-v1 ‖ persona ‖ len32le(base) ‖ base ‖ len32le(challenge) ‖ challenge ‖ ts u64 le` (ts in ms): the same as Radica's own whoiam cert.
   The contract checks only `path_of(cert.base) == app path` and no freshness (it cannot read a clock), so a stored session cert stays valid.
   The app path Radica must use is `appPath()` (`whoiam.ts`), so a testnet build registers under its own path.
2. **Answers**: `Outcome::Failed` carries `error` (not `reason`). An unreadable request (an old bridge given `claim_own_author`) is answered with
   `request: null` and `failed {error: "unreadable request: …"}`; fedlink's own `read_responses` skips such an answer (`Answer.request` is not optional),
   so Radica matches answers to its request log **by entry id**, never by the echoed request. `claim_own_author` answers `done {detail: "<handle>, …"}`
   or `rejected` ("… is claimed already" / "no account of yours is mirrored here yet …").
3. **Claimed accounts take replies only**: a `post` without `in_reply_to` from a claimed account's outbox is refused ("only replies here"); `delete
   {post}` retracts a reply. The bridge prefixes my replies' ids (`fedlink-outbox:<app key 8>:<entry id>`). The **bridge adds the mention** of the
   parent's author to an unpublished reply (`reply_content` → `mention`, skipped when the content already links that profile): Radica must not add
   its own `h-card`. Follow targets: `user@host`, `@user@host` or an actor URL; like objects: https URLs (http only on a `debug` bridge), not the
   bridge itself. Invalid targets are marked done and reported once in the account's `error`.
4. **Limits** per account: 100 follows+unfollows a day, 2000 followed, 500 likes+unlikes a day (`FOLLOWS_PER_DAY`, `MAX_FOLLOWING`, `LIKES_PER_DAY`);
   over a limit the command waits ("retried later") and the reason lands in `OwnedAccount.error`.
5. **Responses**: `OwnedAccount.following: [{actor, handle?, accepted}]` (`handle` is null until the bridge fetched the actor) and `error?` (last
   sync problem, joined with `; `). Old bridges send neither.
6. **Logs skip unreadable entries** (`Log<T>` deserializer, `3b8baa1`): a reader keeps the entries it knows. Rewriting a log read that way drops the
   rest, so Radica keeps raw JSON of entries it does not know when it rewrites its own outbox (another device with the same Viso app key may run a
   newer Radica). Old bridges choke on `like`, but an old bridge has no Radica meta contract, so Radica never reaches its outbox (`unsupported`).
7. **Inbox notes**: `{type:"note", object, actor:{id, handle, name?, avatar?, url?}, content, reply_to?, url?, in_reply_to?, sensitive?, summary?,
   attachments?:[{url, media_type?, description?}], published?}`; `like`/`boost`/`followed` unchanged. A note lands in an account's inbox when it
   answers one of its posts (`reply_to` = the bridge's post id), **mentions it** (no `reply_to`, sender maybe not followed), or comes from an
   account it follows. `in_reply_to` is set only when `reply_to` is not (a followed account answering someone else). `summary` is tag-free but
   HTML-escaped; at most 8 attachments; `published` unix s. A remote Update replaces the entry in place (content, cw, sensitive, attachments): the
   shard version changes, so "parse once per version" re-reads it. Entry ids are random (`new_id`).
8. **Bridge post ids** in `reply_to` / `like.post` / `boost.post`: `post/<Radica post id>`, `comment/<Radica post id>/<comment key>` (both from
   clover-extract `item_key`), or `fedlink-outbox:<app key 8>:<entry id>` (a reply I sent from Radica).
9. **Bridge config** (confirmed names): `debug = true` (own URLs `http://`, loopback peers, domain with port), `client_apps = ["/v1/contract/web/<id>/"]`
   (validated at start), `portal = <dir with index.html>` still needed for the portal loop; instance actor `/actor` signs fetches; a User-Agent is
   sent (GTS requires it). Extractor subdomains are `<source>.localhost:<port>`. GTS (from fedlink's script): `allow-ips: ["127.0.0.0/8","::1/128"]`,
   `letsencrypt-enabled: false`, `db-type: sqlite`, `storage-local-base-path`, and **new GTS accounts are locked**: follows wait for approval unless
   the account is unlocked (`PATCH /api/v1/accounts/update_credentials {"locked":false}`).
10. **Testnet feeds / clover-extract pins**: fedlink pins clover-extract `c967bb1`, which reads the app path from the directory log's parameters
    (`app_path_of_log`) and pins `FEED_CODE_HASH 1de9075b…1bce`, `LOG_CODE_HASH 8fcda219…8458`, `PREVIOUS_FEED e2809fda…3367`, `MEDIA 393faa96…0762`.
    This worktree's `ui/src/wasm/contract.wasm`, `log.wasm`, `media.wasm` hash (BLAKE3) to exactly those, and `legacy.ts` `CURRENT`/`LEGACY.feed[0]`
    agree; `master` and `feat/multi-backend-calls` have the same files. The testnet publishes these committed files (it does not rebuild them),
    so **a testnet bridge finds the testnet feeds today**; nothing else is needed. It breaks the day Radica rebuilds `contract.wasm` or `log.wasm`
    (new `CURRENT`) until clover-extract and fedlink bump: the runner checks it (core-10).
11. **Reference tools**: `fedlink portal register|request|status`, `fedlink follow|like|unlike|post --account`, `fedlink inbox --account` (fedlink-cli)
    do the whole flow from Rust; `scripts/local-federation.sh` runs it against GoToSocial with no root/KVM. Good cross-checks for fixtures and e2e.
12. **Open risk (testnet e2e)**: GTS is Go; whether its resolver maps `radica.localhost` to loopback (glibc does, Go's pure resolver may not) decides
    whether gerda's server can fetch Alice's actor. fedlink's script avoids it (its test account has no subdomain). core-11's smoke checks it.

## Plan

### fedlink contract (confirmed 2026-12-13 at fedlink `feat/radica-follow` `b30cb92`)
Was "Assumed fedlink contract" (first pass). Every item has shipped on fedlink's branch; no `ASSUMED fedlink` markers are needed in code
(none were written). Fixtures and the flake pin fedlink at `b30cb92` until the branch is merged to `trunk`, then the merge commit.

| # | status | what fedlink has | wire shape Radica uses |
|---|---|---|---|
| F1 | **done** | `client_apps` config; `portal::metas` keeps a meta contract per app path (same `META_WASM`), registrations recorded with their `app_path`; helpers `meta_key`, `connect_challenge`, `connect_message`, `bare_credential`, `registration_delta` | `meta_key(bridge, pointer state, appPath())`; delta `{"config":null,"registrations":[Registration]}`; credential `{"persona":[32 numbers],"cert":{base,challenge,ts,sig}}` |
| F2 | **done, changed** | claimed accounts read every linked device's `fedlink/outbox/<OwnedAccount.name>`; `follow`, `unfollow`, `like`, `unlike`, `delete`, `post` **only with `in_reply_to`** (else refused); limits 100 (un)follows/day, 2000 followed, 500 (un)likes/day | `Log<Command>` signed by the app key; Radica writes no top-level `post` |
| F3 | **done** | `Command::Like {object}`, `Command::Unlike {object}`; `js.rs` `OutboxCommand` updated | `{"type":"like","object":"<AP id>"}` |
| F4 | **done** | `Request::ClaimOwnAuthor` (unit variant): `done {detail: "<handle>[, …]"}` or `rejected {reason}`; old bridges: `failed {error: "unreadable request: …"}` with `request: null` | `{"op":"claim_own_author"}`; on that `failed`: `{"op":"claim_author","handle":…}` |
| F5 | **done** | `Inbound::Note` `in_reply_to?`, `sensitive` (omitted when false), `summary?` (tag-free, HTML-escaped), `attachments?` (≤ 8, `{url, media_type?, description?}`), `published?` (unix s); `Actor` `avatar?`, `url?`; Update replaces in place | all optional |
| F6 | **done, changed** | `OwnedAccount.following: [{actor, handle?, accepted}]` (`handle` null until fetched) **and** `error?` (last sync problem) | old bridges: fold my outbox; show `handle ?? actor` |
| F7 | **done** | `debug = true`: own URLs `http://`, plain-HTTP loopback peers, domain with port (`ap::scheme`, `set_plain_http`) | config only |
| F8 | **done** | instance actor `/actor` (`fedlink.bridge`) as `signed_fetch_actor`; User-Agent on every request | config only |
| F9 | **done** | clover-extract `c967bb1` `app_path_of_log`, `*_in(app_path)`; the bridge stores the path per source (`radica_app_path:<source>`) | config only; pins must equal Radica's `CURRENT` (Reality check 2nd pass, 10) |
| F10 | **done, changed** | the **bridge** prefixes an unpublished reply with an `h-card` mention of the parent's author (and its Mention tag); skipped if the content links that profile already | Radica sends `<p>` + escaped text only |
| F11 | **new** | `Log<T>` readers skip entries they cannot read | Radica's parsers skip too; Radica keeps raw unknown entries when rewriting its outbox |

### 1. Talking to the bridge (`ui/src/fedlinkWire.ts`, `ui/src/fedlink.ts`, `ui/src/pointer.ts`)
- **Port the protocol to TS** (not the wasm package): `fedlink-site` covers neither the portal protocol nor Radica's socket, and its wasm
  would add a second node connection. Everything is byte-for-byte checked against **fixtures generated from fedlink's own Rust**
  (`ui/tests/fixtures/fedlink/gen/`, a tiny Cargo program on a git dependency of fedlink at the pinned rev; not built by CI; its output
  JSON is committed). Never hand-written vectors.
- `fedlinkWire.ts` (pure, DOM-free): signed shard (`params = writer ‖ name`, state `version u64 BE ‖ sig 64 ‖ payload`, sig over
  `params ‖ version BE ‖ payload`, `verify_strict` semantics: zip215 off), `SHARD_CODE_HASH`, instance id via `contractKey.ts`;
  `Log`/`Entry` JSON (flattened); `Sealed` (X25519 from both ed25519 keys as `crypto.ts` does, `HChaCha20(shared, 0¹⁶)`, XChaCha20-Poly1305,
  random 24-byte nonce; JSON `{nonce:[24], data:[…]}`); `meta_params`, `metaKey(bridge, pointerState, appPath)` (as fedlink's `meta_key`: code
  hash from the verified pointer), `register_message` (`fedlink-meta/register-v1 ‖ params [‖ counter BE]`), `registrationDelta`,
  `SignedConfig` verify (`fedlink-meta/config-v1 ‖ params ‖ JSON{version,domain,approvals}` in that key order); credential JSON
  `{"persona":[32 numbers],"cert":{base,challenge,ts,sig}}` (`bareCredential`; the cert is Radica's whoiam cert, whose message equals fedlink's
  `connect_message`: a fixture proves it); tolerant parsers for `Answer` (`request` may be `null`), `Outcome` (`failed` has `error`), persona-state
  entries (`subdomain`, `devices`, `ban`, `account:*` with `following[{actor, handle?, accepted}]` and `error?`), `Command`, `Inbound` (a log entry
  that does not parse is skipped, as fedlink's `Log<T>` does; unknown fields ignored).
- `pointer.ts`: `verifyPointer(state, authorHex, appId)` and `pointerKey(authorHex, appId)` moved out of `delta.ts` (Delta keeps its
  behaviour); fedlink's pointer is `pointerKey(bridge, "fedlink.meta")`.
- `ui/src/wasm/signed_shard_contract.wasm` (asset, `?url`), PUT only when a shard does not exist yet; its BLAKE3 checked against
  `SHARD_CODE_HASH` at load (a mismatch is an error, never a silent new key).
- **Keys**: the request log, the outbox and the sealing all use Radica's **app key** (`getAppKeySecret`; Viso's handed key is the same
  on every device, so one request log and one outbox per persona; a local persona has one per device). The certificate is the session's;
  if its challenge names another key than the current app key: a local persona mints a fresh cert (it holds the seed), a Viso persona is
  asked to sign in again. No fedlink delegate, no persona secret leaves where it is.
- `FedlinkClient` (`fedlink.ts`, over a small net adapter for tests: `get(key, fetchCode)`, `put(key, code, params, state)`,
  `update(key, delta)`): `connect()` (pointer → verify → meta key for `appPath()` (published: `RADICA_APP_PATH`, testnet: its own) → GET with
  `fetchCode` → verify config, compare domain; no meta contract = `unsupported`: an older bridge or one without Radica in `client_apps`),
  `register()` (PUT empty `fedlink/requests` v1 if absent, then the delta; once per bridge, persona and app key, cached), `send(request)` (append
  sealed entry, version + 1, read back), `status()` (responses shard `fedlink/responses/<app key>` signed by the bridge → persona state + answers,
  **answers matched to my request log by entry id**; my unanswered requests from my own log), `claim()` (`ClaimOwnAuthor`; when its answer is
  `failed` with an `unreadable request` error, the bridge is older: `ClaimAuthor` with a handle typed by the user; `rejected` shows the reason),
  `nameDevice("Radica")` once. **Resend** as the portal does: a request unanswered after 2 min rewrites the request log at version + 1; a
  registration not seen by the bridge after 2 min is sent again with `counter + 1`.
- **Outbox** (`fedlink/outbox/<OwnedAccount.name>`): `follow`, `unfollow`, `like`, `unlike`, `reply` (= `post` with `in_reply_to`, content `<p>` +
  escaped text, newlines as `<br>`; **no mention**: the bridge adds it, F10), and `delete {post: <my reply's entry id>}` only if a later task adds
  "delete my reply" (not in v1). Never a `post` without `in_reply_to` (a claimed account refuses it). Read-modify-write right before the PUT and read
  back (two devices with the same Viso app key write the same shard; a lost append is retried once); entries this version cannot parse are kept
  as raw JSON and written back unchanged (F11). Other devices' outboxes (app keys from the `devices` entry) are read for the follow/like/reply
  state. **Limits** checked before writing, from today's entries of all my outboxes: 100 follows+unfollows/day, 2000 followed, 500 likes+unlikes/day
  (the bridge's numbers, exported as constants); over a limit the UI says so instead of writing. The bridge's `OwnedAccount.error` is shown as is.
- Writes only happen after `connect()` found the Radica meta contract: that is also what keeps `like` entries away from old bridges whose log
  readers fail on them (Reality check 2nd pass, 6).
- **Inbox** (`fedlink/inbox/<OwnedAccount.name>`, writer = bridge key): verified with the bridge key, parsed once per new version
  (version cached; a remote edit or delete changes the version and replaces/removes entries, so items are rebuilt from the whole log, never
  merged into old ones), read every 60 s while signed in, claimed and visible, and on demand (Refresh). 4 MiB worst case.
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
- `FediItem` from each `note` without `reply_to` **whose actor I follow** (`following[].actor` of the account, accepted or not; old bridges: the
  follow fold of my outboxes): `{entryId, object, url, actor{id, handle, name, url, avatar}, text, summary, sensitive, attachments (≤ 8),
  inReplyTo, ts = (published ?? at)·1000}`. A note without `reply_to` from an actor I do not follow is a **mention** (Activity, below), not a card.
  `text` from the bridge's sanitized HTML by `fediHtmlToText` (pure: tags dropped, `<br>`/`</p>` → newlines, `<a href>` kept as text links,
  entities decoded; never inserted as HTML), then rendered like captions (escape + linkify, external links through `openExternalUrl`).
  `summary` (tag-free but HTML-escaped) and attachment `description` (plain) go through the same decode/escape path. `inReplyTo` set: the card
  says "in reply to" with an external link to it.
- **Keys** (`ui/src/fediKeys.ts`, tiny and dependency-free so the moderation plumbing does not wait for the feed module): `FEDI_PREFIX = "fedi:"`,
  `isFediKey`, remote author key `fediAuthorKey(actorId) = "fedi:" + actorId.toLowerCase()` (lowercase because `foldBlocklist` lowercases);
  report target `fediTarget(actorId, object) = fediAuthorKey(actorId) + ":" + object` (raw note id).
- **Feed placement**: in Explore and Following scopes, category All or Thought, no community open; search matches text and handle, a
  tag filter matches `#tag` in text; "Top" sort leaves them out; merged by `ts` with Radica posts before paging (`mergeTimeline`, pure).
  Newest 200 kept.
- **Card** (`fediCard.ts`): remote name and handle, a **Fediverse** badge, time, "Open original" (external), the remote profile link opens
  externally, content warning collapsed behind its summary (Show), attachments as placeholders, actions **Like**, **Reply**, **Report**,
  **Hide Author**, and **Remove** for global moderators; my replies (from my outboxes) listed under it. Never `.like-btn`/`.report-post-btn`
  classes: own `fedi-*` classes and `data-fedi-*` attributes.
- **Activity**: `note` with `reply_to` → "replied to your post", `note` without `reply_to` from an actor I do not follow → "mentioned you",
  `like` → "liked your post", `boost` → "boosted your post", `followed` → "followed you on the fediverse"; stored with `recordLocalNotification` as
  `NotificationItem` (`id: "fedi_" + entry id`, `from: fediAuthorKey`, `linkUrl` = note URL or the actor's `url ?? id`). The bridge post id
  (`reply_to`, `like.post`, `boost.post`) gives `linkPostId` + `linkPostOwner = me` when it is `post/<id>` or `comment/<id>/<key>` (my Radica
  post `<id>`); `fedlink-outbox:<app key 8>:<entry id>` (my reply sent from Radica) has no Radica post: `linkUrl` only. Mention and reply text
  pass the same moderation as cards (layer 2 drops hidden/reported authors' items). Dismiss/clear work as for others.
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
  state (pending, handle, refusal reason; manual handle field only when the bridge cannot read `ClaimOwnAuthor`), follow box (`user@host`,
  `@user@host` or actor URL, validated like fedlink's `follow_target`; the limits in the hint), **Following** (`handle ?? actor`, pending/accepted
  from `following`, pending also for my not yet answered outbox follows; Unfollow), **Followers** (from `followed` entries), the account's
  `error` from the bridge (a follow it could not resolve, a limit), Refresh. **Settings → Fediverse bridge** section: domain, key, Reset, "Load fediverse pictures automatically", privacy note, link to the tab.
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
- **Pin check first**: BLAKE3 of `ui/src/wasm/contract.wasm` and `log.wasm` must equal the clover-extract pins of the fedlink rev in use, kept in
  `ui/testnet/fedlink/clover-pins.json` (`{fedlinkRev, cloverRev, feed, log}`, today `b30cb92` / `c967bb1` / `1de9075b…` / `8fcda219…`). A mismatch
  (Radica rebuilt a contract) → `status.json {ok:false, reason: "Radica's feed/log contract differs from clover-extract <rev>: bump clover-extract in
  fedlink, then clover-pins.json"}`: without it the bridge would mirror no testnet persona and claims would fail with "not mirrored yet".
- Order with fedlink: `ensureKeys()` (gives the testnet Radica id, so `client_apps` is known before any build) → node → bridge (`fedlink.toml`:
  `domain = "localhost:<b>"`, `bind`/`admin_bind` 127.0.0.1, `database = "sqlite://<state>/fedlink.sqlite?mode=rwc"`, `node` = the testnet node's
  `ws://127.0.0.1:<port>/v1/contract/command?encodingProtocol=native`, `poll_secs = 10`, `portal = <stub dir>`, `debug = true`,
  `client_apps = ["/v1/contract/web/<keys.radica>/"]`) → `bridge_key` from `GET /api/status` (kept in the sqlite: stable across non-fresh runs) →
  build with `fedlink: {domain, bridgeKey}` in the build config → publish → seed → `POST /api/sources` `{name:"radica", contract:<testnet directory
  log id>, kind:"radica-log", enabled:true}` (id printed by the seed bundle's new `--directory-id`) → GTS (`config.yaml` as fedlink's
  `scripts/local-federation.sh`: `host: "localhost:<g>"`, `protocol: http`, `bind-address: 127.0.0.1`, `port`, `db-type: sqlite`, `db-address`,
  `storage-local-base-path`, `web-template-base-dir`/`web-asset-base-dir`, `letsencrypt-enabled: false`, `http-client: {allow-ips: ["127.0.0.0/8",
  "::1/128"], insecure-outgoing: true}`; started with `GIN_MODE=release`) → wait for `/api/v1/instance` → user `gerda` (`admin account create`,
  `Gerda (GoToSocial)`, email `gerda@gts.test`, fixed test password, idempotent; sign-in check, one wipe-and-retry) → token (OAuth oob as the
  script) cached in `gts/token.json` (0600) → **`PATCH /api/v1/accounts/update_credentials {"locked":false}`** (new GTS accounts are locked; follows
  would wait) → `status.json {ok:true, bridge, gts, gerda}`. Stopped (bridge, then GTS, then node) on every way out.
- Without `--fedlink` the order and the build are as today.
- Flake: input `fedlink` (`github:free-network/fedlink/b30cb92cf0f3f334952c960fd3233fa997fafdef`, the pushed `feat/radica-follow` head; bump to the
  `trunk` merge commit once merged, together with `clover-pins.json`; pinned in `flake.lock`, no `follows`; local fedlink work:
  `--override-input fedlink git+file:///…/freenet-activitypub-bridge?ref=feat/radica-follow`), `devShells.e2e-fedlink` = `e2e` +
  `fedlink.packages.<sys>.fedlink-bridge` + `pkgs.gotosocial` (the plain `e2e` shell does not build fedlink); `apps.ci-e2e` honours
  `RADICA_E2E_SHELL` (default `e2e`). Never `fedlink-portal` (dioxus build): the stub dir replaces it.

### 6. Harness e2e and CI (`ui/testnet/e2e/fedlink.mjs`, `ci-e2e-lib.mjs`, `e2e.yml`)
- `app:testnet-headless -- --fedlink --script ui/testnet/e2e/fedlink.mjs`: `skip(h, reason)` when `status.json` is not ok; sign in as Alice
  (Mock Viso) → Identity → Fediverse → claim → handle `@alice…@radica.localhost:<b>` shown → follow `gerda@localhost:<g>` → Following shows
  it accepted (no account `error`) → the script posts as gerda (GTS API, unique text) → a `.fedi-card` with that text appears in Alice's feed (≤ 5 min,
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
Fedlink bridge (Radica side), Bridge settings, Client app meta contract, Fediverse handle, Fedlink outbox (replies only, bridge adds the mention,
limits, raw unknown entries kept), Fediverse inbox (followed posts vs mentions), Fediverse card, Remote author key, Fediverse report target, Remote
picture gate, Testnet fediverse (bridge + GoToSocial, clover pins), Fedlink contract (F1–F11, confirmed; replaces "Assumed fedlink contract").

### Open questions (defaults chosen, not blocking)
- Remote pictures load on tap by default (privacy). Change the default only by maintainer decision.
- Local personas may claim (the protocol allows it); fedlink may add a policy.
- Deleting my own reply (`delete {post}`) is possible on fedlink's side but not in v1 scope; a later spec can add it.

## Tasks

- [x] [core] core-1: fixture generator `ui/tests/fixtures/fedlink/gen/` (Cargo, git dep `freenet-fedlink-core` (feature `publisher`) and `fedlink-meta-contract` (`default-features = false`: no contract entry points; AGPL via viso-auth, so the generator stays a dev tool, never bundled) from fedlink at rev `b30cb92cf0f3f334952c960fd3233fa997fafdef`; `cargo run` prints JSON; not built by CI) and committed `ui/tests/fixtures/fedlink/*.json`: shard state (key `[1;32]`, name, version, payload); `Sealed` (keys `[1;32]`/`[2;32]`, nonce `[7;24]`, a `Request`); `meta_params` and `meta_key` for a portal path and a client path from `meta_pointer_state(bridge, 1, [9;32])`; `connect_challenge`, `connect_message` bytes, `bare_credential`, `Registration::new` (counter 0 and 3), `registration_delta`, `check_registration` accepting it (and refusing another path); `SignedConfig`; `Log<Command>` with every command incl. `like`/`unlike` and an unknown entry (skipped); requests `claim_own_author`/`claim_author`; answers incl. `failed {error}` with `request: null`; a sealed responses log with persona entries and `following` (handle present and null) / `error`; inbox entries: old note, note with every F5 field, like, boost, followed, an unknown type. Uses fedlink's helpers, never hand-written vectors.
  > core: `ui/tests/fixtures/fedlink/gen/` (Cargo: `freenet-fedlink-core` feature `publisher`, `fedlink-meta-contract` without default features, both git at `b30cb92cf0f3f334952c960fd3233fa997fafdef`; `signed-shard-contract` from the same freenet-shared source as fedlink's workspace, pinned to `0a03cbe` by the committed `Cargo.lock`, which was seeded from fedlink's lock at that rev; `target/` gitignored). `cargo run` prints all fixtures as one JSON object, `cargo run -- --write ..` writes them, `--wasm <file>` dumps the embedded shard wasm (byte-identical to freenet-shared `0a03cbe`'s `signed_shard_contract.wasm`, 180772 bytes). Keys: app `[1;32]`, bridge `[2;32]`, other `[3;32]`, persona `[4;32]`; bytes as hex, signed/encrypted JSON as fedlink's exact text. Files: `keys.json`; `shard.json` (code hash, outbox shard v3, empty `fedlink/requests` v1, 64-byte name; params, state, instance id); `sealed.json` (app→bridge `claim_own_author` nonce `[7;24]`, bridge→app answer nonce `[3;24]`, wrong-key error); `meta.json` (pointer `meta_pointer_state(bridge,1,[9;32])` + params + instance id, a foreign-signed pointer and fedlink's error, `portal`/`client` (`RADICA_APP_PATH`) params, meta key instance id + code hash, `register_message`; `SignedConfig` for the client params and one for the portal params (does not verify for the client), `MetaState` empty and with a registration); `register.json` (`connect_challenge`, `connect_message`, persona sig, `bare_credential`, `Registration` counter 0 and 3, `registration_delta` both, `check_registration` registrant, refusals for the portal path and another signer; the deltas were merged with fedlink's `merge` in the generator); `outbox.json` (`Log<Command>` with all 7 commands incl. a top-level `post`, per-entry wire text, the log with two unreadable entries and fedlink's read of it, `escape_text`, the bridge limits by value); `requests.json` (every `Request`, every `Outcome` with `is_final`, claim answers, the unreadable answer); `responses.json` (bridge-signed sealed responses log v7: answers r1/r2, the `request: null` r3, `subdomain`, `devices`, `ban`, an account with `following` (handle and null) and `error`, an old-bridge account without both, an entry sealed to another key; plus fedlink's `read_responses` of it); `inbox.json` (bridge-signed inbox v12: old note, note with every F5 field, reply note `post/<id>`, like `comment/<id>/<key>`, boost `fedlink-outbox:<app8>:e6`, followed, an unknown `poll` entry; fedlink's read skips it).
  > core: wire facts the fixtures pin (not in the table above): `Registration.credential` is a JSON **array of byte numbers** (the credential JSON's UTF-8), `signature` is an array of 64 numbers, `counter` omitted at 0; `bare_credential` and `registration_delta` go through `serde_json::json!`, so their keys are **sorted** (`{"cert":{"base","challenge","sig","ts"},"persona":[…]}`, `{"config":null,"registrations":[{"counter"?,"credential","signature"}]}`); `SignedConfig.signature` is 64 numbers.
  > core: **finding, the unreadable-request answer never reaches the client**: fedlink-bridge (trunk `8fe377e` and `b30cb92`) stores `request = "null"` with `failed {error: "unreadable request: …"}`, but `portal.rs` `entries()` skips rows whose request does not parse (`continue; // unreadable when it came in`), so no `request: null` answer is ever written to the responses shard. `ClaimOwnAuthor` and `client_apps` shipped in the same fedlink commit (`2e253e4`), so a bridge Radica can reach always understands `claim_own_author`; the `claim_author` fallback stays implemented (Plan §1) but is dormant against real bridges, and an old bridge's silence shows as "unanswered" (resent) instead. The fixture still carries such an answer (built from fedlink's own `Outcome` and `Sealed::open` error) for the parser tests.
- [x] [core] core-2: `ui/src/pointer.ts` (`verifyPointer(state, authorHex, appId)`, `pointerKey`) moved out of `delta.ts`; `delta.ts` imports it, no behaviour change.
  > core: `ui/src/pointer.ts` exports `POINTER_CODE`, `pointerParams(authorHex, appId)`, `pointerKey(authorHex, appId)`, `verifyPointer(state, authorHex, appId)` (same bytes and checks as before: 100-byte state, version > 0, `verify_strict`). `delta.ts` keeps its zero-argument `pointerKey()` / one-argument `verifyPointer(state)` as thin wrappers over them (so `tests/delta.test.ts` is unchanged and passes). fedlink: `pointerKey(bytesToHex(bs58.decode(bridgeKey)), "fedlink.meta")`.
- [x] [core] core-3 (after: core-1): `ui/src/fedlinkWire.ts` crypto/format half: shard params/state sign+verify, `SHARD_CODE_HASH` + instance id, Log/Entry JSON (unparseable entries skipped), `Sealed` seal/open, `metaParams`, `metaKey(bridge, pointerState, appPath)` over `pointer.ts`, register message, `registrationDelta`, `SignedConfig` verify, `bareCredential` + `Registration` JSON (check against the fixture that Radica's whoiam cert message equals `connect_message`); `@noble/ciphers` as a direct dependency (`ui/package.json`, lock); `ui/src/wasm/signed_shard_contract.wasm` (freenet-shared `0a03cbe`) with the hash check.
  > core: `ui/src/fedlinkWire.ts` (pure; imports `contractKey.ts`, `pointer.ts`, `base58.ts`, `shared/protocol.js`, noble). Exports: names `SHARD_CODE_HASH`, `SHARD_CODE_HEX`, `MAX_SHARD_NAME`, `MAX_SHARD_PAYLOAD`, `META_APP_ID`, `REQUESTS`, `INBOX_PREFIX`, `OUTBOX_PREFIX`, `inboxName(account)`, `portalOutboxName(account)`, `responsesName(appKeyHex)`, `shardCodeOk(wasm)`; shards `shardParams(writerHex, name)`, `shardKey(writerHex, name)` (ContractKey), `shardInstanceId(writerHex, name)` (base58), `signShard(secret, name, version, payload)`, `verifyShard(state, writerHex, name)` → `{version, payload} | null` (empty state = v0; wrong writer/name/signature, malformed, > 4 MiB → null; `verify_strict` = zip215 off); logs `RawEntry`, `parseLogEntries(payload)` (entries without string `id` / integer `at` skipped; not a log → null; empty → `[]`), `encodeLog(entries)`, `newEntryId()`; sealed `Sealed`, `sealKey(mySecret, theirPubHex)`, `seal(value, mySecret, theirPubHex, nonce?)`, `openSealed(item, mySecret, theirPubHex)` (undefined when not ours/damaged/not JSON); meta `metaParams(bridgeHex, appPath)`, `metaKey(bridgeHex, pointerState, appPath)` (ContractKey or null for a pointer the bridge did not sign), `registerMessage(params, counter?)`, `connectChallenge(appKeyHex, nonce)`, `connectMessage(personaHex, base, challenge, ts)` (= `shared/protocol.js` `connectMessage`, Radica's whoiam message), `FedlinkCert`, `certAppKey(cert)`, `certPath(cert)`, `bareCredential(personaHex, cert)` (byte-equal to fedlink's, sorted keys), `parseCredential(bytes)`, `Registration`, `signRegistration(credential, appSecret, params, counter?)`, `verifyRegistration(r, appKeyHex, params)`, `registrationText(r)`, `registrationDelta(r)` (byte-equal), `BridgeConfig`, `verifySignedConfig(signed, bridgeHex, params)`, `MetaState`, `parseMetaState(bytes)`, `findRegistration(state, personaHex, appKeyHex)`; helpers `hex`, `unhex`. Checked against every core-1 fixture in a scratch script (shard states byte-equal incl. signing, sealed both ways byte-equal, meta keys, config, credential, registrations and deltas byte-equal).
  > core: **correction to Plan §1**: crypto_box's `ChaChaBox` is not the IETF XChaCha20-Poly1305 AEAD but NaCl's secretbox built on XChaCha20: key `HChaCha20(X25519, 0¹⁶)`, subkey `HChaCha20(key, nonce[..16])`, DJB ChaCha20 with `nonce[16..]`, Poly1305 key = first 32 keystream bytes, **tag prepended** (`data = tag ‖ ciphertext`). Ported that way (`@noble/ciphers` `chacha20orig`, `hchacha`, `poly1305`); the fixture proves it.
  > core: `@noble/ciphers` `^2.4.0` is a direct dependency now (`ui/package.json`, lock: same 2.4.0 already installed through post-quantum, no new package). `ui/src/wasm/signed_shard_contract.wasm` = freenet-shared `0a03cbe` (byte-identical to the wasm fedlink-core embeds, 180772 bytes, BLAKE3 = `SHARD_CODE_HASH`); loaded with the hash check in `fedlink.ts` (core-6). Note for [test]: test-1 can check `shardCodeOk(readFileSync("src/wasm/signed_shard_contract.wasm"))`.
- [x] [core] core-4 (after: core-3): `fedlinkWire.ts` protocol half, shapes as in the confirmed table F1–F11: tolerant parsers/builders for `Request` (incl. `claim_own_author`), `Outcome` (`failed {error}`), `Answer` (`request` nullable), persona-state entries, `OwnedAccount` (`following[{actor, handle?, accepted}]`, `error?`), `Command` (incl. `like`/`unlike`; unknown entries returned as raw JSON so a rewrite keeps them), `Inbound` (F5 fields); exported limits `FOLLOWS_PER_DAY = 100`, `MAX_FOLLOWING = 2000`, `LIKES_PER_DAY = 500`; `isUnreadableRequest(outcome)` for the claim fallback.
  > core: `ui/src/fedlinkWire.ts` protocol half (wire field names kept, snake_case). Exports: limits `FOLLOWS_PER_DAY` (100), `MAX_FOLLOWING` (2000), `LIKES_PER_DAY` (500), `MAX_ATTACHMENTS` (8); requests `Request` (all 9 ops), builders `claimOwnAuthor()`, `claimAuthor(handle)`, `nameDevice(name)`, `parseRequest(v)`; `Outcome` (7 statuses, `failed {error}`), `parseOutcome(v)`, `isFinal(o)`, `isUnreadableRequest(o)` (`failed` whose error starts with `unreadable request`); `Answer {request: Request|null, outcome}`, `parseAnswer(v)`; persona `Following {actor, handle: string|null, accepted}`, `OwnedAccount` (`handle`, `name`, `display_name`, `summary`, `contract`, `kind`, `portal`, `enabled`, `claimed`, `posts`, `followers`, `following[]`, `error: string|null`; old bridges: `[]`/null), `Device {app_key (base58), name}`, `PersonaState {subdomain, accounts, devices, banned}`, ids `SUBDOMAIN`/`DEVICES`/`BAN`/`ACCOUNT_PREFIX`, `parseFollowing`, `parseOwnedAccount`, `AnswerEntry {id, at, request, outcome}`, `Responses {persona, answers}`, `readResponses(entries, appSecret, bridgeHex)` (as fedlink's `read_responses` but keeps `request: null` answers; entries sealed to other keys skipped; answers sorted by `at`); outbox `Command` (6 types), `parseCommand(v)`, `OutboxItem {id, at, command: Command|null, raw}`, `parseOutbox(payload)` (keeps **every** entry, `raw` as found), `encodeOutbox(items)` (writes `raw`: unknown entries round-trip byte-equal), `outboxItem(id, at, command)`, `commandEntry(id, at, command)` (fedlink field order); text `escapeText(s)` (fedlink `escape_text`), `replyContent(text)` (`<p>` + escaped, newlines → `<br>`, no mention); targets `remoteUrl(input, bridgeDomain, allowHttp?)` (fedlink `remote_url`), `followTarget(input, bridgeDomain, allowHttp?)` (fedlink `follow_target`: `user@host`, `@user@host`, account URL; not the bridge's own accounts) for ui-3's follow box; inbox `Actor`, `Attachment`, `Inbound` (note with every F5 field, `sensitive` false when absent, `attachments` capped at 8; like, boost, followed), `InboxEntry {id, at, item}`, `parseActor`, `parseInbound(v)`, `parseInbox(payload)`. Optional fields: absent or `null` = absent, a wrong type makes the entry unreadable (skipped), as serde does. Checked in a scratch script against `requests.json` (every request/outcome round-trips byte-equal, `is_final`), `responses.json` (persona and answers equal fedlink's `read_responses`, plus r3), `outbox.json` (rewrite of the log with unknown entries byte-equal; known entries rebuilt equal fedlink's read; `replyContent` = fixture `e6`), `inbox.json` (ids and items equal fedlink's read; wrong writer refused).
- [x] [core] core-5: `ui/src/fedlinkConfig.ts` (default bridge, `TESTNET.fedlink`, validation, storage) + `storageKeys.ts` keys; `testnetConfig.ts` `fedlink?`; `ui/scripts/testnet-define.mjs` validation; `ui/scripts/check-no-testnet.mjs` bridge-key needle.
  > core: `ui/src/fedlinkConfig.ts`: `FedlinkBridge {domain, key}`, `DEFAULT_FEDLINK_BRIDGE` (`freenet-fedlink.com` / `DCm9tzWRvkxzho3tqFExfCVmjx756P1i1uQuiY9N7gSg`), `defaultFedlinkBridge(testnet = TESTNET)` (maps `TESTNET.fedlink.bridgeKey` → `key`), pure validators `validFedlinkKey` (canonical base58 of 32 bytes), `validFedlinkDomain(input, allowPort = !!TESTNET)` (lower-cased; tolerates an `https://` prefix, `http://` only in a testnet build, and a trailing `/`; published build: ≥ 2 labels, no port), `validateFedlinkBridge` → `{ok, bridge} | {ok:false, error:"domain"|"key"}`, `parseStoredBridge(raw, fallback, allowPort)`, `sameFedlinkBridge`, `fedlinkDomainMismatch(bridge, configDomain)` (null or the bridge's own domain), `fedlinkKeyHex(key)` (for `pointerKey(hex, "fedlink.meta")`); storage helpers `loadFedlinkBridge`, `saveFedlinkBridge(form)` (default stored as absent; a different key drops every cache; returns `changed`), `resetFedlinkBridge`, `isDefaultFedlinkBridge`, `fedlinkMediaAuto` / `setFedlinkMediaAuto` (default off), `fedlinkCacheKey(persona, bridgeKey)`, `isFedlinkCacheKey(k, persona?)` (never the two settings keys), `dropFedlinkCache(persona?)` (for sign-out, core-6/ui-3). Keys `FEDLINK_BRIDGE_KEY` = `radica_fedlink_bridge`, `FEDLINK_MEDIA_KEY` = `radica_fedlink_media`, `FEDLINK_PREFIX` = `radica_fedlink_`, all listed in `storageKeys.ts` with no flags (not sensitive, durable or hash-safe). `testnetConfig.ts`: `fedlink?: {domain, bridgeKey}`. `testnet-define.mjs`: optional `fedlink` (null/absent = left out of the canonical JSON, so existing configs give the same output), `domain` = lower-case `host` or `host:port` (1–65535), `bridgeKey` via exported `isBase58Key32`; errors `fedlink must be an object`, `fedlink.domain must be host or host:port (lower case)`, `fedlink.bridgeKey must be base58 of 32 bytes`. `check-no-testnet.mjs` `forbiddenNeedles` adds `fedlink.bridgeKey`. Checked: a lib bundle of a `loadFedlinkBridge()` consumer built with a fedlink testnet config carries the marker, mock Viso key and local bridge key (all found by `findTestnetTraces`), the same bundle without the config has none of them and only the default key; the full app bundle does not contain the testnet bridge key yet only because nothing imports `fedlinkConfig.ts` until ui-3 (Rollup drops the unused `TESTNET.fedlink`). Note for core-10: the runner must write `fedlink: {domain, bridgeKey}` into `.testnet/build/config.json` (`testnet-lib.mjs` `buildConfig`) and must never use the default bridge key there (it would make every normal build fail the check).
- [x] [core] core-6 (after: core-2, core-4, core-5): `ui/src/fedlink.ts` `FedlinkClient`: net adapter, `connect` (meta key for `appPath()`; `unsupported` when that meta contract is absent), `register`, `send`, `status` (answers matched by entry id), `claim` (`claim_own_author`, `claim_author` fallback only on an unreadable-request `failed`), `nameDevice`, resend rules, cert/app-key check (local persona re-mints), cache.
  > core: `ui/src/fedlink.ts`. Deps (`FedlinkDeps`): `net: FedlinkNet {get(key, fetchCode?) → bytes|null, put(key, code, params, state), update(key, delta)}`, `bridge: FedlinkBridge`, `identity() → FedlinkIdentity {persona, appSecret, cert, personaSecret}|null`, `appPath`, `shardCode()`, `store: FedlinkStore` (getItem/setItem/removeItem), optional `now()` (ms), `random(n)`. `appFedlinkDeps(bridge)` wires the app (lazy imports: `freenet.appContract(base58 instance, fetchCode)` / `putAppContract` / `updateAppContract`, `whoiam` session + `getAppKeySecret` + `localIdentityKey` for local personas, `safeStorage`, `./wasm/signed_shard_contract.wasm?url`), so the module loads in node. `new FedlinkClient(deps)`: `connect()` → `FedlinkConnection` (`connected {config, metaKey, params, meta}` | `unsupported {reason: "no-pointer"|"bad-pointer"|"no-meta"|"bad-config"|"domain", domain?}` | `unreachable {error}`; never throws), `register(again?)` → `"registered"|"sent"` (PUTs an empty `fedlink/requests` v1 when absent; re-reads the meta state; sends only when my registration (persona + app key, found by credential, not bytes) is missing, or with `again` at counter + 1), `send(request)` → entry id (append sealed entry at version + 1, read back, one retry), `resendRequests()`, `readStatus()` → `FedlinkStatus {persona, requests: RequestStatus[] (newest first; {id, at, request, outcome|null, mine}), responsesVersion}` (responses verified against the bridge key, answers matched to my log **by entry id**, other devices' answers listed with `mine: false`), `maintain(status?)` → `("registered"|"resent"|"named")[]` (re-register at counter + 1 while my app key is not in `devices` for `RESEND_MS`, rewrite the request log while one of my requests is unanswered for `RESEND_MS`, `name_device("Radica")` once when my device has no name), `nameDevice(name?)`, `claim()` (sends `claim_own_author` unless one is pending/done or the account is claimed; returns the id or null), `claimWithHandle(handle)` (only in `needs-handle`, else `claim-not-allowed`), `certificate()` (the session cert when it names this app key and `appPath`; else a local persona's minted cert, cached per persona/bridge/app key; else `FedlinkError("signin-needed")`), `cachedPersona()`. Pure helpers: `claimState(status)` → `{state: "none", reason?}|{state: "pending", requestId}|{state: "claimed", account, handle}|{state: "needs-handle", error}`, `radicaAccount(persona)` (claimed account, `kind` radica first). Constants `RESEND_MS` (2 min), `DEVICE_NAME` ("Radica"). Errors: `FedlinkError.code` = `signed-out` | `signin-needed` | `not-connected` (any write before `connect()` found the Radica meta contract) | `write-failed` | `claim-not-allowed` | `bad-state` (a shard signed by the wrong key, shard code hash mismatch). Shard writes: UPDATE with the whole state when the shard exists, PUT with the hash-checked code when absent or the update is refused. Cache `radica_fedlink_<persona>_<bridge key>` (`fedlinkCacheKey`): `{v:1, appKey, cert?, registeredAt?, counter?, requestsAt?, persona?, responsesVersion?}`, reset when the app key changes.
  > core: checked with a scratch fake net on the core-1 fixtures (unsupported without a meta contract and no write, domain mismatch, register once then `registered`, delta byte-equal to `register.json` `delta0`, claim pending/no double send, resend + re-register at counter 1 after 2 min on a fake clock, `needs-handle` only on an unreadable `failed` then `claim_author` with the typed handle, device named once, claimed state from the account entry, responses signed by another key rejected, Viso cert for another key → `signin-needed`, local persona mints one stable cert and registers).
  > note for [ui] ui-3: `#fedi-bridge-status` `data-state`: `connecting` while `connect()` runs, then `connection.state` (`connected` | `unsupported` | `unreachable`); for `unsupported`/`domain` say "the bridge says it is <domain>" (`connection.domain`), for the other reasons "this bridge does not support Radica yet". Claim UI from `claimState(client.status)`: `fedi-manual-claim` only in `needs-handle` (never reached on bridges up to fedlink `b30cb92`, see core-1). Call `readStatus()` then `maintain()` on each poll; show `radicaAccount(status.persona)?.error` in `fedi-account-error`.
- [x] [core] core-7 (after: core-6): `fedlink.ts` outbox (follow/unfollow/like/unlike/reply; reply content `<p>` + escaped text with `<br>`, no mention; never a top-level `post`; raw unknown entries kept on rewrite; read-back retry; other devices' outboxes; limit prechecks over today's entries of all my outboxes) and inbox (verify with bridge key, parse once per version, items rebuilt from the whole log), writes refused unless `connect()` found the Radica meta contract, polling start/stop hooks for the UI.
  > core: `ui/src/fedlink.ts` outbox, inbox, rounds and polling. `FedlinkClient` adds: `outboxes: DeviceOutbox[] | null` and `inbox: InboxCache | null` (last read), `readOutboxes()` → `DeviceOutbox[]` (`{appKey (hex), mine, version, exists, items: OutboxItem[]}`, mine first; every device in the persona's `devices` entry, each verified against its own key; unreadable ones left out), `write(command)` → entry id (checks: `post` only with an `in_reply_to` the bridge accepts (`remoteUrl`), follow targets via `followTarget`, like objects via `remoteUrl`, `http://` only with `deps.allowHttp` (= testnet build in `appFedlinkDeps`); limit precheck over a fresh read of all my outboxes (`outboxCounts` + `limitReason`); then read-modify-write of my outbox right before the write (UPDATE when it exists, else PUT), read back, one retry on a lost append; unknown entries written back unchanged from `raw`), `follow(target)`, `unfollow(target)`, `like(object)`, `unlike(object)`, `reply(inReplyTo, text)` (trimmed, ≤ `MAX_REPLY_CHARS` = 500, content `replyContent(text)`: `<p>` + escaped text with `<br>`, no mention; the caller runs `okToPublish` first), `readInbox()` → `{version, entries: InboxEntry[], changed}` (shard `fedlink/inbox/<account.name>` verified with the bridge key, else `bad-state`; parsed once per version, a new version rebuilds the entries from the whole log; parsed entries cached in storage only up to `INBOX_CACHE_BYTES` = 512 KiB), `refresh()` → `FedlinkSnapshot {connection, status, claim, account, outboxes, inbox: {version, entries, changed}|null, error, errorCode?}` (connect when not connected → register once per app key → `readStatus` → `maintain` → when claimed `readOutboxes` + `readInbox`; rounds never overlap; never throws), `startPolling(onUpdate, {visible?, intervalMs?, waitingMs?})` → stop function (a round now, then every `POLL_MS` = 60 s, `POLL_WAITING_MS` = 15 s while a claim or one of my requests waits; skipped while `visible()` is false; stops itself on `signed-out`), `stopPolling()`, `polling`. All writes go through `connected()`: a bridge without Radica's meta contract never gets a write (so no `like` reaches an old bridge). New error codes `not-claimed`, `invalid`, `limit`. Pure exports: `outboxCounts(outboxes, nowSec, following)` → `{follows, likes, following}` (follow+unfollow and like+unlike entries with `at` in the last 24 h over all outboxes), `limitReason(command, counts)` → text or null (100 / 2000 for a follow only / 500), constants `POLL_MS`, `POLL_WAITING_MS`, `MAX_REPLY_CHARS`, `INBOX_CACHE_BYTES`; types `DeviceOutbox`, `InboxCache`, `FedlinkSnapshot`, `OutboxCounts`. Cache adds `outboxVersions` and `inbox`.
  > core: checked with the scratch fake net (fixtures): outbox with unknown entries rewritten byte-equal plus the new follow, another device's outbox read, invalid targets / top-level post / http like refused, reply content = fixture `e6`, counts over 24 h, a like over the limit refused without a write, a lost append retried and kept, inbox parsed once per version, edit/delete between versions rebuilds, inbox signed by another key refused, a new client reuses the cached inbox, polling runs and stops, an unsupported bridge gets no write from `like()` nor `refresh()`. `npm test`: 1222/1224 (the 2 known `identityTabs` failures from ui-1, unrelated); `npm run build` passes.
  > note for [ui] ui-3: `client = new FedlinkClient(await appFedlinkDeps(loadFedlinkBridge()))`; on sign-in (or opening the tab) `client.startPolling(render, {visible: () => document.visibilityState === "visible"})`, on sign-out `client.stopPolling()` + `dropFedlinkCache(persona)`; a bridge change in Settings: stop, make a new client. Refresh button: `client.refresh().then(render)`. Follow box hint: `outboxCounts(snapshot.outboxes, Date.now()/1000|0, snapshot.account?.following.length ?? 0)` against `FOLLOWS_PER_DAY`/`MAX_FOLLOWING`/`LIKES_PER_DAY` (fedlinkWire); a `FedlinkError` with code `limit`/`invalid` carries the text to show. Rebuild the fediverse cards only when `snapshot.inbox.changed`. Pending follows, likes and my replies come from `snapshot.outboxes` (core-8 folds them).
- [ ] [core] core-8 (after: core-4, core-9): `ui/src/fediFeed.ts`: `FediItem` (notes without `reply_to` from followed actors; others are mentions), `fediHtmlToText` (also for `summary`), `visibleFediItems(items, policy)` over `fediKeys.ts`, follow/like/reply state folds (`following` first, my outboxes for old bridges and pending), Activity items from inbox entries (reply, mention, like, boost, followed; `linkPostId` from `post/<id>` / `comment/<id>/<key>`, none for `fedlink-outbox:`), `mergeTimeline` (scopes, category, search, tag, Top).
- [x] [core] core-9: `ui/src/fediKeys.ts` (`FEDI_PREFIX`, `isFediKey`, `fediAuthorKey`, `fediTarget`; no imports) and moderation plumbing: `moderationPolicy.ts` (`submitContentReport` `extra`, no `linkPostOwner` for `fedi:`), `freenet.ts` `reportPost(..., extra)`, `logfold.ts` `foldReportQueue`/`foldHandledReports` accept `fedi:` targets and carry `url`/`handle`, `types.ts` `NotificationItem.linkUrl` and the report item fields.
  > core: `ui/src/fediKeys.ts` (no imports): `FEDI_PREFIX = "fedi:"`, `isFediKey(key)`, `fediAuthorKey(actorId)` (`"fedi:" + actorId.trim().toLowerCase()`), `fediTarget(actorId, object)` (= `fediAuthorKey(actor) + ":" + object`, note id raw, so `reportPost(fediAuthorKey(actor), object)` writes the same target), `parseFediTarget(target)` → `{author, object} | null` (actor and note http(s), actor part lowercase, ≤ 2048 chars each, no control chars), `isFediTarget(target)`, `splitReportTarget(target)` → `{author, id}` (fedi-aware replacement for `target.indexOf(":")`), `FediReportMeta {url, handle}` and `fediReportMeta(raw)` (checks the body field: http(s) `url` without spaces/control chars ≤ 2048, non-empty `handle` ≤ 256 without spaces; else null).
  > `moderationPolicy.ts`: `ReportExtra {fedi?: FediReportMeta}`, `reportExtraFor(author, extra)` (keeps `fedi` only for a `fedi:` author and only when valid), `submitContentReport({..., extra})`: for a `fedi:` author it passes `extra` as the 6th `reportPost` argument (Radica authors: still exactly five arguments), notifies the same recipients with `{type: "report", from, text}` and no `linkPostId`/`linkPostOwner`, text `reported @user@host's fediverse post: "<reason>"` (handle from `extra.fedi`, else `authorDisplayName`; an actor URL is not prefixed with `@`). `ModerationActionSink.reportPost(..., extra?)`, `addNotification` item's `linkPostId`/`linkPostOwner` now optional. Layer 2 needed no change: `isAuthorHidden(fediAuthorKey(actor))` covers local hides and curator blocks (`foldBlocklist` lowercases, as do the keys), `isTargetReported(fediTarget(actor, object))` covers my/curator reports, a moderator's Remove and AI holds (`aiHeldTargets()` already takes any target string).
  > `freenet.ts`: `reportPost(author, postId, reason, media?, toModerators = false, extra?)` adds `fedi: {url, handle}` to the body (blocklist and `reports`) through `reportExtraFor`. Inbox `notif` entries from the network lose any `linkUrl` (external links come only from this device's `recordLocalNotification`, so nobody can push a phishing link into Activity).
  > `logfold.ts`: `foldReportQueue` / `foldHandledReports` accept `<64 hex>:<id>` as before plus well-formed `fedi:` targets (`isFediTarget`; junk like `fedi:x` still skipped); `ReportedItem` / `HandledReportItem` gain optional `url?` / `handle?`, set only for `fedi:` targets: queue from the newest report carrying a valid `fedi` field, handled from the deciding moderator's own entry, else the newest active report. Radica targets get no new keys, so existing results are byte-identical (all existing `logfold`/`moderationPolicy` tests pass unchanged).
  > `types.ts`: `NotificationItem.linkUrl?` (the report item fields live on `ReportedItem`/`HandledReportItem` in `logfold.ts`, where those types are defined).
  > note for [ui] ui-3: Report on a card = `submitContentReport({author: fediAuthorKey(actor), targetId: object, reason, reporterPubkey, authorDisplayName: handle ?? actor, logs: freenet, sink: freenet, extra: {fedi: {url: item.url ?? object, handle: handle ?? actor}}})`; Hide Author = `setHiddenUser(localStorage, fediAuthorKey(actor), true)`; moderator Remove = `freenet.reportPost(fediAuthorKey(actor), object, "Removed by Radica's moderators", null, false, {fedi: {...}})`; Activity items set `linkUrl` via `recordLocalNotification`.
  > note for [ui] ui-4: `main.ts` cuts queue/handled targets with `target.indexOf(":")` (lines ~1852, 1928, 2140-2142, 2156, 2205), which splits a `fedi:` target into author `fedi`: switch to `splitReportTarget(target)` (then Remove/Dismiss/unreport get the right `<author>:<id>` back) and render `fedi:` items with `item.url` (external) and `item.handle` instead of the profile/post lookups; the author list at 2140-2142 must skip `fedi:` keys before any peer fetch.
  > checked: `npx tsc --noEmit`, `npm test` 1222/1224 (the 2 failures are the expected `identityTabs` ones from ui-1's note, unrelated), `npm run build` ok; a scratch script (not in `ui/tests/`) exercised keys, parse/split, queue/handled with `fedi:` targets and junk, curator block of a fedi key, `submitContentReport` args/notification and `isTargetReported` for a fedi target.
- [ ] [core] core-10 (after: core-5): `ui/scripts/testnet-lib.mjs` (`--fedlink`/`RADICA_TESTNET_FEDLINK`, port plan and refusals, paths, `fedlink.toml` writer with the confirmed keys incl. `debug = true` and `client_apps` from the testnet Radica id, GTS `config.yaml` writer per fedlink's `scripts/local-federation.sh`, clover pin check returning a reason); `ui/testnet/fedlink/{bridge.mjs,gts.mjs,portal-stub/index.html,clover-pins.json}` (admin API calls, GTS seeding incl. unlocking gerda, OAuth oob token helper, API helpers for e2e); `ui/testnet/seed.ts` `--directory-id`. Note for core-5's warning: `buildConfig` writes `fedlink: {domain, bridgeKey}` only with `--fedlink`, never the default key.
- [ ] [core] core-11 (after: core-10): `ui/scripts/testnet.mjs` fedlink wiring per Plan §5 (pin check, order `ensureKeys` → node → bridge → key → build → publish → seed → source → GTS, best-effort `status.json`, cleanup on every way out, `--attach` untouched). Smoke: `RADICA_TESTNET_DIR=<scratch> RADICA_TESTNET_PORT=7530 node ui/scripts/testnet.mjs --fresh --no-app --fedlink`, never 7509/7510/7520 or `.testnet/`; confirm the bridge mirrors the seeded personas (`@<name>@radica.localhost:<b>` in `GET /api/accounts` or the public page) and that GTS can WebFinger/fetch an actor on `radica.localhost:<b>` (Reality check 2nd pass, 12; if Go's resolver refuses it, try `GODEBUG=netdns=cgo` or an `/etc/hosts`-free fallback and note what works, else write it as the skip reason); note timings here.
- [ ] [core] core-12 (after: core-11): `ui/scripts/harness.mjs` + `testnet-headless.mjs` pass `--fedlink`; `ci-e2e-lib.mjs` step `e2e-fedlink`; `flake.nix`/`flake.lock` (`fedlink` input at `b30cb92cf0f3f334952c960fd3233fa997fafdef`, `devShells.e2e-fedlink` with `fedlink.packages.<sys>.fedlink-bridge` + `pkgs.gotosocial`, `apps.ci-e2e` `RADICA_E2E_SHELL`); `.github/workflows/e2e.yml` job `e2e-fedlink`. Do not push.
- [x] [ui] ui-1: `ui/index.html` Identity tab **Fediverse** (panel per Plan §4) and **Settings → Fediverse bridge** section with the privacy note; `ui/src/identityTabs.ts` (`fediverse` tab); `ui/src/styles/fediverse.css` (+ import), cards included.
  > ui: done 2026-12-13. Tab `fediverse` sits between Devices and Extra; visible signed in (Radica and Messenger) and signed out in Radica (guest note only), hidden in Messenger's signed-out gate. Static markup, no `innerHTML`; everything that needs the client starts disabled/empty for `fediGlue.ts` (ui-3).
  > Identity tab ids: `identity-tab-fediverse`, `identity-panel-fediverse`, `fedi-guest-note` (shown by `identity.ts` when signed out), `fedi-account-box` (shown when signed in), `fedi-bridge-section`, `fedi-bridge-status` (badge, `role="status"`, `data-state` = idle | connecting | connected | unsupported | unreachable), `fedi-bridge-domain`, `fedi-refresh-btn` (disabled), `fedi-open-settings-btn` (wired: opens Settings at the bridge section), `fedi-claim-section`, `fedi-handle-val`, `fedi-copy-handle-btn` (hidden), `fedi-claim-btn` (disabled), `fedi-claim-status` (live, `data-tone="error"` turns it red), `fedi-manual-claim` (hidden), `fedi-manual-handle-input`, `fedi-manual-claim-btn` (disabled), `fedi-follow-section`, `fedi-follow-form` (`novalidate`, submit = Follow), `fedi-follow-input` (disabled), `fedi-follow-btn` (disabled), `fedi-follow-error` (`role="alert"`, hidden), `fedi-follow-hint`, `fedi-following-section`, `fedi-following-count`, `fedi-following-list` (`<ul role="list">`), `fedi-following-empty`, `fedi-followers-section`, `fedi-followers-count`, `fedi-followers-list`, `fedi-followers-empty`. Rows: `<li class="fedi-account-row">` with `.fedi-account-name`, `.fedi-account-state`, a button; the empty text hides itself when the list has children.
  > Settings ids: `settings-fedi-section`, `fedi-bridge-domain-input`, `fedi-bridge-key-input`, `fedi-bridge-error` (`role="alert"`, hidden, `.settings-field-error`), `fedi-bridge-save-btn`, `fedi-bridge-reset-btn`, `fedi-bridge-msg` (live), `fedi-media-toggle` (unchecked), `fedi-privacy-note` (Plan §2 text), `settings-to-fediverse-btn` (wired: opens Identity → Fediverse).
  > CSS: `ui/src/styles/19-fediverse.css` (numbered like the other style files, imported last in `style.css`), includes card classes for ui-2: `.fedi-card` + `.fedi-card-head`, `.fedi-avatar`, `.fedi-author`, `.fedi-author-name`, `.fedi-handle`, `.fedi-time`, `.fedi-badge`, `.fedi-text`, `.fedi-cw`, `.fedi-media` / `.fedi-media-item` (`.is-blurred`, `.is-blocked`, `.is-unverified`), `.fedi-actions` / `.fedi-action` (`aria-pressed`, `.is-danger`), `.fedi-replies` / `.fedi-reply`, `.fedi-reply-composer`.
  > note for [test]: `tests/identityTabs.test.ts` fails 2 cases by design (new `fediverse` tab in `IDENTITY_TABS` and in the arrow-key order); expected now: signed in `profile, access, devices, fediverse, extra`, signed out `access, fediverse, extra`, Messenger `profile, access, devices, fediverse`, Messenger signed out `access`; `extra` → ArrowRight wraps to `profile`, `profile` → ArrowLeft/End is `extra`, `devices` → ArrowRight in Messenger is `fediverse`, End in Messenger is `fediverse`. `tests/identityTabsMarkup.test.ts` `TABS` can add `fediverse` with the ids above (passes today without it).
- [ ] [ui] ui-2 (after: core-8): `ui/src/fediCard.ts` card markup per Plan §3 (badge, handle, external links, "in reply to" link when `inReplyTo`, content warning, picture placeholders and states: tap to load, blurred, blocked, unverified, alt text, actions, my replies), pure string builder, `fedi-*` classes only.
- [ ] [ui] ui-3 (after: core-6, core-7, core-9, ui-1, ui-2): `ui/src/fediGlue.ts`: settings form ↔ `fedlinkConfig`, Fediverse tab render and actions (claim incl. the manual-handle fallback only on an old bridge, follow/unfollow with the one-time privacy confirm, limits in `fedi-follow-hint`, Following rows `handle ?? actor` with pending/accepted, the account's bridge `error` in a new `fedi-account-error` (`role="status"`) added to `index.html`, refresh), client start/stop on sign-in/out, card actions (like, reply composer with `okToPublish`, Report via `submitContentReport` + `extra`, Hide Author, Remove for global mods, picture gate with `analyzeImageFile` fail-closed, content warning, open external), Activity items (incl. mentions) via `recordLocalNotification`.
- [ ] [ui] ui-4 (after: ui-3, core-9): `ui/src/main.ts`: `renderTimeline` merges fedi cards (`mergeTimeline`), `getAuthorDisplayName`/avatar for `fedi:` keys, Activity rows with `linkUrl` open externally, Blocklists Hidden list for `fedi:` keys (handle, no profile), moderation queue items for `fedi:` targets (external link, Remove, Dismiss), `initFediGlue`.
- [ ] [ui] ui-5 (after: ui-4): `ui/src/updates.ts` entry (2026-12-13 or the day it ships) and `#guide-modal` `<details>` "Follow Mastodon accounts (fediverse)" (claim, follow, like/reply, privacy, pictures on tap, Report/Hide).
- [~] tester [test] test-1 (after: core-2, core-3, core-4, core-5): `ui/tests/fedlinkWire.test.ts` against the fixtures (shard sign/verify, wrong writer/name rejected, sealed both ways and wrong key, `metaKey` portal vs client path and wrong pointer signer, Radica cert message = `connect_message`, registration bytes and delta, config verify, tolerant parsers incl. unknown log entries skipped, `request: null` answers, `failed.error`, `following` with null handle, `error`, raw unknown commands round-tripped), `ui/tests/pointer.test.ts` (Delta regression + fedlink pointer), `fedlinkConfig` validation, `testnet-define`/`check-no-testnet` bridge key. `npm test`.
- [~] tester [test] test-2 (after: core-6, core-7): `ui/tests/fedlink.test.ts` with a fake net: connect (unsupported, domain mismatch, testnet app path), register once, request round trip, answers matched by entry id, resend after 2 min (fake clock), claim fallback only on unreadable-request `failed` (not on `rejected`), outbox append + lost-append retry, unknown entries kept on rewrite, reply content without mention, no top-level post, limit prechecks (100/2000/500), no writes when unsupported, inbox from a wrong signer rejected, inbox edit/delete between versions, cache per bridge key.
- [ ] [test] test-3 (after: core-8, core-9): `ui/tests/fediFeed.test.ts`: html→text incl. script/attribute/entity cases and escaped `summary`, keys (lowercase), followed note → card vs unfollowed → mention, visibility (local hide, curator block, my report, moderator Remove, AI hold), content warning/sensitive flags, `mergeTimeline` order/scopes/Top/search, Activity items and `linkPostId` for `post/`, `comment/`, `fedlink-outbox:` ids; `logfold` queue/handled with `fedi:` targets; `submitContentReport` extra and no post link.
- [ ] [test] test-4 (after: core-10, core-12): `testnet-lib` fedlink options, port plan and refusals (7509/7510/7520), config writers (TOML keys `debug`/`client_apps`/`portal`, GTS YAML fields from fedlink's script), clover pin check (match and mismatch reason), `ci-e2e-lib` `e2e-fedlink` planning and skip.
- [ ] [test] test-5 (after: core-12, ui-4): `ui/testnet/e2e/fedlink.mjs` per Plan §6; run in the harness only (own `RADICA_HARNESS_PORT`, never 7509/7510/7520/`.testnet/`) with `nix develop .#e2e-fedlink`, then `RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e -- --only tools,build,desktop-build,e2e-fedlink`; when it fails, `fedlink portal status` / `fedlink inbox --account` (fedlink-cli) help tell Radica from bridge problems; record results and timings here.
- [ ] [test] test-6 (after: all): `npm test`, `npm run build`, `check-no-testnet` with a fedlink testnet config present, full `nix run .#ci-e2e`; AGENTS rules (3 moderation layers on fediverse cards, updates/guide), `CHANGELOG.md`, `README.md` Ecosystem (fedlink: follow Mastodon accounts, testnet fediverse), `CONTEXT.md` terms match the code; close the spec and its `ISSUES.md` row.

## Status
🟡 IN_PROGRESS (planned 2026-12-13; fedlink contract F1–F11 confirmed on fedlink `feat/radica-follow` `b30cb92`, no fedlink blockers left; done: core-2, core-5, core-9, ui-1)
