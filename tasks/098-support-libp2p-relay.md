# TASK-098: Support page lists the libp2p-rtc relay; guide and updates check

## Context & Goal
Maintainer: one of the services we run is a libp2p-rtc relay that helps communications. The Support Radica page must
say so. Maintainer also reports the Guide and Updates tabs as not up to date with the latest changes.

## Requirements
1. `supportPageHtml()` (`ui/src/ecosystem.ts`, "Where the money goes"): list the libp2p-rtc relay we run to help
   devices communicate (libp2p calls). Claim nothing more (no WebRTC TURN; that still does not exist).
2. `#guide-modal` "🌱 Support Radica": same addition.
3. `updates.ts`: new 2026-12-13 entry for it.
4. Check `#guide-modal` and `UPDATES` against user-visible changes since v1.3.0; add only what is really missing.
5. `CHANGELOG.md`; `README.md` if it lists running costs.

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
- Req 1-3 open: `supportPageHtml()` and `#guide-modal` "🌱 Support Radica" list no relay; `UPDATES` has no entry.
- Req 4: nothing missing. `UPDATES` covers v1.3.0 through today; guide covers libp2p on all desktops, Local node, Debug mode, Identity tabs (fixes need no guide text). TASK-095 (call switches) is not shipped, so it stays out of both. If the maintainer saw stale tabs, check the published web app/installed version is current.
- `#guide-modal` calls "Privacy" says "There is no relay (TURN) server". Still true for WebRTC, but reads as contradicting the new item: scope it to WebRTC.
- The relay is the maintainer's statement: nothing in this repo configures it, so the text claims only that we run it for libp2p calls.
- README lists no running costs: unchanged.

## Plan
- `ui/src/ecosystem.ts` `supportPageHtml()`: one `<li>` in "Where the money goes": a **libp2p-rtc relay** we run to help devices communicate in libp2p calls.
- `ui/index.html`: add the relay to the costs sentence in "🌱 Support Radica"; in calls "Privacy", "There is no relay (TURN) server" becomes "There is no TURN server for WebRTC calls".
- `ui/src/updates.ts`: new 2026-12-13 entry at top. `CHANGELOG.md`: entry under the current heading.
- No data, wire-format or moderation change (static text, no user content). No new `CONTEXT.md` terms.

## Tasks
- [x] [ui] ui-1: add the relay to `supportPageHtml()`, guide Support section, scope the TURN sentence, `updates.ts` entry (`ui/src/{ecosystem,updates}.ts`, `ui/index.html`).
- [x] [test] test-1 (after: ui-1): add `"libp2p-rtc relay"` to the support page test in `ui/tests/ecosystem.test.ts`; `npm test`, `npm run build`; `CHANGELOG.md`; close spec and `ISSUES.md` row.
  > note (2026-12-13, Windows): build ok; npm test 1218/1229. The 11 failures are outside this diff: untracked tests/cardRedraw.test.ts (TASK-093, 5), testnetHarness/testnetLib path separators (Linux-only harness, 5), networkCrossReject:164 (1).
