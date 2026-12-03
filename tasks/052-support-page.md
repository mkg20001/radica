# TASK-052: Support Radica page

## Context & Goal
Donations live inside the Updates page ("Ecosystem & Support" tab, `ecosystemCard` in `ui/src/ecosystem.ts`) and in Identity (`#supporter` section, redeem proof). The maintainer wants a page of its own for support, that also explains why to support Radica and where the money goes.

## Requirements
- New rail page `#support-page` ("🌱 Support Radica"), same pattern as `#updates-modal` / `#apps-modal` (rail-page, close button, Back on phone).
- Opened from a button in the rail **More** group, and from every place that today points to support: the Updates teaser, the right-panel footer "Become a Supporter", the Identity support section (a link), the guide where it says Identity → Support for donating.
- Content (English, like the rest of the UI):
  1. Why: no ads, no data sold, no company; maintained independently, open source.
  2. Where the money goes (only real costs, no amounts): development time on Radica and its companion apps; the server (VPS) that runs a Freenet node and the attester bot that checks donations and activates badges; the AI subscription (OpenRouter) behind the moderation helper 🌱 The Gardener.
  3. How: USDC on Base with zero-knowledge proof (existing `DONATE_URL`, testnet notice kept), Buy me a coffee (`SUPPORT_URL`).
  4. What you get: ✨ Supporter badge, Greenhouse vote, instant trust; a gift, not a purchase, not refundable.
  5. Transparency: immutable contract, attester never learns the wallet, public claims log, code on GitHub.
  6. Button to Identity to paste the proof (redeem stays in Identity: it is tied to the key).
- Updates keeps News; its second tab becomes **Ecosystem** (apps list only, no support box). The teaser opens the Support page.
- No new data, contract or storage. No secrets touched.
- Guide entry (new page) + `updates.ts` + `CHANGELOG.md`.
- Tests: unit test on the page content (costs listed, links), e2e: More → Support opens the page; Updates teaser opens it.

## Reality check (2026-12-03)
Nothing shipped yet. Verified on master (`bf3faf7`):
- Support lives in `ecosystemCard()` (`ui/src/ecosystem.ts:206`, `.eco-support-box`) in `#updates-modal`, tab `#updates-tab-eco-btn` ("Ecosystem & Support"), rendered on open in `ui/src/main.ts:713-728` with the `#eco-open-identity-support-btn` listener. Teaser `#updates-teaser-open-eco-btn` only switches tab (`main.ts:703`).
- Right-panel footer `ecosystemFooter()` (`ecosystem.ts:200`, rendered `main.ts:8557`, `8819`): "Become a Supporter" is an external link to `DONATE_URL`.
- Identity `#supporter-section` (`index.html:1058`) keeps testnet note, donate link (wired `supporterPanel.ts:357`) and redeem: it stays.
- Guide `index.html:1614` says "(Identity → Support)". `:1623` (GhostKey) and the Greenhouse gates (`index.html:1814`, `greenhousePage.ts:314`) speak of *verifying* in Identity, still true: not touched.
- Rail pages: one array `railPages` (`main.ts:7039`); its MutationObserver gives close-others, `page-open`, Back on phone (`pushBackStep("page")`), More highlight. Escape / close via `[id$="-close-btn"]` (`modals.ts`). `shortcuts.ts:114` maps visible pages to views; key `2` clicks `#updates-tab-eco-btn` (id kept, still valid).
- `target="_blank"` links already go through the global handler (`main.ts:142`, `openExternalUrl`): plain links work in the sandbox.
- Costs confirmed: `attester/README.md` + root `captain-definition` (one CapRover app runs a Freenet node + the attester bot); `attester/src/main.js:39-41` Gardener on `OPENROUTER_API_KEY`. Matrix bridge not listed.
No product decision needed.

## Plan
One pure HTML builder in `ecosystem.ts` (unit-testable), one rail page shell in `index.html`, wiring in `main.ts`. No data, storage, contract, wire format or secrets: nothing for `legacy.ts`.

- `ui/src/ecosystem.ts` [core]: new `export function supportPageHtml(): string` (Requirements 1-6; uses `DONATE_URL`, `SUPPORT_URL`, `https://github.com/scobru/radica`; a `<p class="testnet-note">` copy of the Identity notice; Identity button `id="support-open-identity-btn"`). `ecosystemCard()` drops `.eco-support-box` and `#eco-open-identity-support-btn` (apps only). `ecosystemFooter()`: "🌱 Become a Supporter" becomes `<button type="button" class="eco-link eco-supporter" data-open-support>` (coffee link unchanged).
- `ui/index.html` [ui]: `#support-page.rail-page` (shell like `#updates-modal`: title "🌱 Support Radica", `#support-close-btn`, body `#support-page-body`), placed after `#updates-modal` (guide.test.ts slices guide up to `#updates-modal`); rail button `#open-support-btn` in `#rail-utility-group` after Updates (behind More on desktop, More grid on phone); Updates tab label "Ecosystem"; teaser text + button gets `data-open-support`, label "Support Radica →" (id kept); Identity `#supporter-section`: a link-style `<button type="button" data-open-support>Why support, and where the money goes →</button>`; guide `:1614` "(Identity → Support)" -> "from the 🌱 Support Radica page (More → Support)"; new guide `<details><summary>🌱 Support Radica</summary>` (no backticks, `**`, `<input>`).
- `ui/src/main.ts` [ui]: `openSupportPage()` renders `supportPageHtml()` into `#support-page-body`, binds `#support-open-identity-btn` (the code moved from `main.ts:720-725`: hide page, `openIdentityBtn.click()`, scroll `#supporter-section`), sets `display = "flex"`. `#open-support-btn` -> `openSupportPage()`; `#support-close-btn` -> hide; one delegated `document` click on `[data-open-support]` -> `openSupportPage()` (direct call, not `btn.click()`: the rail capture listener would close an already open page). Add `[supportPage, "open-support-btn"]` to `railPages`. Remove the teaser tab listener and the old eco-card identity listener.
- `ui/src/shortcuts.ts` [ui]: `if (isVisible("support-page")) return "support";`.
- CSS [ui] (`ui/src/styles/`, where `.eco-link` lives): reset `button.eco-link` to look like the link; page spacing if needed; extend the testnet shortcut comment (`10-greenhouse-settings.css:403`) to name `supportPageHtml()` too.
- `ui/src/updates.ts`, `CHANGELOG.md` [ui]. `README.md`: no new capability class, skip.

Moderation (3 layers): not applicable, static maintainer text only, no user content.

CONTEXT.md: **Support page** added under Supporters.

## Tasks
- [x] [core] core-1: `ui/src/ecosystem.ts`: add `supportPageHtml()` (why; costs: dev time on Radica and companion apps, VPS on CapRover running a Freenet node + the attester bot, OpenRouter subscription behind 🌱 The Gardener, no amounts; how: USDC on Base + ZK proof via `DONATE_URL` with testnet note, coffee via `SUPPORT_URL`; what you get: ✨ Supporter badge, Greenhouse vote, instant trust, a gift, not a purchase, not refundable; transparency: immutable contract, attester never learns the wallet, public claims log, code on GitHub; button `#support-open-identity-btn`). Strip the support box from `ecosystemCard()`. Footer "Become a Supporter" -> `button[data-open-support]`.
- [x] [ui] ui-1 (after: core-1): `ui/index.html`: `#support-page` shell, `#open-support-btn` in `#rail-utility-group`, Updates tab label "Ecosystem", teaser `data-open-support`, Identity link, guide line 1614 + new guide `<details>`.
- [x] [ui] ui-2 (after: ui-1): `ui/src/main.ts` (`openSupportPage()`, delegated `[data-open-support]`, `railPages` entry, close button, remove teaser / eco-identity listeners); `ui/src/shortcuts.ts` view `support`; CSS `button.eco-link` + testnet comment; `ui/src/updates.ts` entry (2026-12-03); `CHANGELOG.md`.
- [x] [test] test-1 (after: core-1): `ui/tests/ecosystem.test.ts`: `supportPageHtml()` contains `DONATE_URL`, `SUPPORT_URL`, the GitHub repo, "Freenet node", "attester", "OpenRouter", "The Gardener", `testnet-note`, `support-open-identity-btn`; no "Matrix", no `$` amount. `ecosystemCard()` no longer contains "Buy me a coffee" / `eco-support-box` (fix the assertion at line 90); footer has `data-open-support`.
- [x] [test] test-2 (after: ui-2): `ui/e2e/app.spec.ts`: `#rail-more-btn` -> `#open-support-btn` shows `#support-page`; Updates -> `#updates-teaser-open-eco-btn` shows `#support-page`, hides `#updates-modal`; Escape closes it. Run `npm test`, `npm run build`, e2e, `graphify update .`; check AGENTS.md rules (updates.ts, guide, CHANGELOG, CONTEXT); close spec and ISSUES row.

## Status
🟢 DONE (2026-12-03)
