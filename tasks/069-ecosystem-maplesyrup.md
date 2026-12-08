# TASK-069: List maplesyrup (third-party Matrix bridge) in Apps and Ecosystem

## Context & Goal
maplesyrup (https://maplesyrup.space/, https://github.com/free-network/maplesyrup, bot `@maplesyrup:maplesyrup.space`) is a community-run bridge between Matrix and River/Radica. List it so users can reach it.

## Requirements
- One `ECOSYSTEM` entry in `ui/src/ecosystem.ts`, same pattern as `Fedlink` (`web`, `affiliated`, `communication`).
- Description states it is run by a third party outside Freenet and that the bridge reads bridged messages in clear.
- Radica's own self-hosted `bridge-matrix/` stays unchanged.
- `updates.ts`, `#guide-modal` (where the Matrix bridge is documented), `CHANGELOG.md`, `README.md` per AGENTS.md.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
- Not shipped: no `maplesyrup` in the code. Nothing the spec relies on was removed: `web` entries and the "Outside Freenet" badge exist (`ui/src/ecosystem.ts`, `Fedlink` entry).
- The badge and `what` text show in `ecosystemCard`; the footer link uses `what` as its tooltip. No extra UI needed.
- The claim that maplesyrup works with Radica groups comes from the spec; it is not verifiable from this repo. Describe it as third-party, without promising features.

## Plan
- `ui/src/ecosystem.ts`: one entry after `Fedlink`: `name: "maplesyrup"`, `launcherLabel: "Matrix Bridge"`, `web: "https://maplesyrup.space/"`, `repo: "https://github.com/free-network/maplesyrup"`, `category: "affiliated"`, `group: "communication"`, `icon: "share2"`. `what` says: third-party Matrix bridge to River/Radica, a website outside Freenet, reads bridged messages in clear.
- `author`: omit unless the maintainer names one (the field is optional).
- `#guide-modal`, "Bridge a group to Matrix": one paragraph on maplesyrup (bot `@maplesyrup:maplesyrup.space`, run by a third party, reads bridged messages in clear). How to add it follows the existing Add Matrix bridge flow only if its site says it gives a bridge key; do not invent steps.
- No data, wire-format or contract changes. `bridge-matrix/` unchanged.
- Moderation: no new user content. Messages relayed by a bridge already use the existing Report / Hide bridge and filtering.
- No new `CONTEXT.md` terms.

## Tasks
- [x] [core] Add the `maplesyrup` entry to `ECOSYSTEM` in `ui/src/ecosystem.ts`.
- [x] [ui] Add the maplesyrup paragraph to `#guide-modal` (`ui/index.html`) and an entry at the top of `ui/src/updates.ts`.
  > fixed: guide's next paragraphs promise the Bridged to Matrix badge and "via Matrix" tag, but with maplesyrup `link <invite>` there is no badge (`isRoomBridged` needs `room.bridges`, set only by Add Matrix bridge) and its users post as ordinary `name [matrix]` identities, so no tag or Hide bridge either (maplesyrup README, Limitations). Say so in the maplesyrup paragraph (members get no badge by invite link; use Report / Hide Author).
- [x] [test] (after: core-1, ui-1) Add a `maplesyrup` assertion in `ui/tests/ecosystem.test.ts` next to `Fedlink` (`web`, `affiliated`, `communication`, "in clear" in `what`); `npm test`, `npm run build`; `CHANGELOG.md`, `README.md` Ecosystem list; close the spec and `ISSUES.md` row.

  > 2026-12-08: assertion, CHANGELOG, README done; `npm test` 867/867, `npm run build` ok. Left open only to close the spec after the [ui] fix.
