# TASK-078: Community links on the landing page

## Context & Goal
The official Radica groups (bridged across Radica, Matrix and Telegram) are not listed on `landing/index.html`. Visitors should be able to join them from there.

## Requirements
Add a "Community" section to the landing page, in the page's English copy and existing styles, reachable from the top nav. Two groups, each with three links:

**Radica (international)**
- Matrix: `#radica-bridge:gitter.im`
- Telegram: `@radicaofficial`
- Radica room: `http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/#join_room=privroom_1795220835619_457f026798d7e6ebebdf46e1a1ddff3f&name=Radica&key=abd4fb52558ea6ad5c048083f4b3d8f33a83e7fbcb1193a4d419cce5356a31b8&creator=464b576da4cc5bcf31febd41a863ac251d04024c19f1786b24ca6620a0cce53b`

**Radica Italia**
- Matrix: `#radica-bridge-italia:gitter.im`
- Telegram: `@radicaitalia`
- Radica room: `http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/#join_room=privroom_1796660830514_97ea4a9bf64dcefc17637cf05bc6c03f&name=Radica+Italia&key=f43e5284da4144f878ec2041e2ea9c86b057b6878bb7cd1ed4293175f9cb9de9&creator=464b576da4cc5bcf31febd41a863ac251d04024c19f1786b24ca6620a0cce53b`

Notes:
- The invite links carry the room keys. Publishing them is intended (maintainer request): these are public community rooms.
- Say that the room links need Freenet running.
- Static links only: no user-generated content, so no moderation layers apply.

## Status
🟢 DONE (2026-12-08)

## Reality check (2026-12-08)
- Not done yet: `landing/index.html` has no community section or group links.
- Both room links are well formed for `parseRoomInviteParams` (`ui/src/nativeRooms.ts`): `join_room`, `name`, 64-hex `key`, 64-hex `creator`. `checkUrlInviteHash` (`ui/src/main.ts`) joins on load and on `hashchange`. No app change needed.
- A visitor without an identity gets the sign-in prompt first (`requireIdentity`); if the room does not open after sign-in, clicking the link again does it.
- `.bar nav` is hidden below 860px, so on phones the section is reached by scrolling (same as the other sections). Left as is.

## Plan
- `landing/index.html` only for the feature, no new CSS:
  - nav: `<a href="#community">Community</a>` after FAQ.
  - new `<section id="community">` between `#faq` and the support section: `.wrap`, `.eyebrow`, `h2`, one line saying the groups are bridged across Radica, Matrix and Telegram and that room links need Freenet running; then `.choices` with two `.card` (Radica, Radica Italia), each with a `.cta` of three `.btn.btn-ghost`.
  - hrefs: `https://matrix.to/#/#radica-bridge:gitter.im`, `https://t.me/radicaofficial`, `https://matrix.to/#/#radica-bridge-italia:gitter.im`, `https://t.me/radicaitalia`; the two room URLs verbatim from Requirements, with `&` written as `&amp;`.
- `ui/src/updates.ts`: one entry. `CHANGELOG.md`: one line. No `#guide-modal`, README or `CONTEXT.md` change (no new capability or term).
- Data / wire format: none. Moderation: not applicable (static links, no user content).

## Tasks
- [x] [ui] Add the Community nav link and section to `landing/index.html` as in Plan.
- [x] [ui] Add the `ui/src/updates.ts` entry (official groups, listed on the Radica website).
- [x] [test] (after: ui) Check the six hrefs against Requirements (room fragments equal after unescaping `&amp;`, and pass `parseRoomInviteParams`; one-off check, no new test file), view the section at desktop and phone width, run `npm test` and `npm run build` in `ui/`, add the `CHANGELOG.md` line, close the spec and `ISSUES.md` row.

## Follow-up: Buy me a coffee on the landing page (2026-12-08)
Maintainer request: on `landing/index.html`, replace the USDC "Support Radica" offer with Buy me a coffee (`https://buymeacoffee.com/scobru`, `SUPPORT_URL` in `ui/src/ecosystem.ts`): the support section, and the "Support" links in the top nav and footer. The USDC donate page stays deployed under `/donate/` and stays reachable from the Radica app only (no app change expected).

### Reality check (2026-12-08)
- Not done yet. `landing/index.html` has exactly three `donate/` links: nav (line 148), support section (361 copy, 363 button), footer (371).
- No app change needed: `ui/index.html` (`#supporter-donate-link`) and `DONATE_URL` use the absolute `/donate/` URL, which `.github/workflows/donate-pages.yml` keeps deploying.
- The "Rooted in community" card (line 176, "Anonymous supporter badges keep it independent") stays: badges still exist in the app.
- `README.md` (line 87) still links the donate page. "From the app only" is read as scoped to the landing page, so README is left as is.

### Plan
- `landing/index.html` only, no new CSS:
  - nav and footer "Support": `href="https://buymeacoffee.com/scobru"`, label unchanged.
  - support section: keep the heading; replace the USDC paragraph with one line, e.g. "Radica has no ads and no subscription. If you like it, you can buy its developer a coffee."; button `☕ Buy me a coffee`, same classes and URL.
  - links open in the same tab, like the page's other external links.
- `CHANGELOG.md`: one line. No `updates.ts`, `#guide-modal`, README or `CONTEXT.md` change (website link swap, no app capability).
- Data / wire format: none. Moderation: not applicable (static link).

### Tasks
- [x] [ui] Point the nav, support section and footer of `landing/index.html` to Buy me a coffee as in Plan.
- [x] [test] (after: ui) Check that `landing/index.html` has no `donate/` href or "USDC" left and has three links equal to `SUPPORT_URL` (one-off grep, no new test file), view the support section at desktop and phone width, run `npm test` and `npm run build` in `ui/`, add the `CHANGELOG.md` line, close the spec and `ISSUES.md` row.

## Follow-up 2: support card padding on mobile (2026-12-08)
Bug: at 520px and below, `.wrap { padding: 0 16px }` overrides `.support { padding: 32px }` on `landing/index.html`, so the heading and button touch the card's top and bottom edges. Proposed fix: `.wrap.support { padding: 24px 16px }` in that media query.

### Reality check (2026-12-08)
- Confirmed from the CSS: `.wrap { padding: 0 16px }` (line 133, in `@media (max-width: 520px)`) has the same specificity as `.support { padding: 32px }` (line 120) and comes later, so it wins. `.support` is used once (line 358).

### Plan
- `landing/index.html`: add the proposed rule in the 520px media query. `CHANGELOG.md`: one line. No data, moderation, `updates.ts` or `CONTEXT.md` change.

### Tasks
- [x] [ui] Add `.wrap.support { padding: 24px 16px; }` inside `@media (max-width: 520px)` in `landing/index.html`.
- [x] [test] (after: ui) View the support card at 375px (24px top and bottom, 16px sides) and desktop (still 32px), run `npm test` and `npm run build` in `ui/`, add the `CHANGELOG.md` line, close the spec and `ISSUES.md` row.
