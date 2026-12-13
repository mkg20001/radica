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

## Status
🟡 IN_PROGRESS (planning in parallel; fedlink side on fedlink branch feat/radica-follow)
