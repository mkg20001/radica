# TASK-128: Link preview (Open Graph / Twitter card) for radica.scobrudot.dev

## Context & Goal
Maintainer, 2026-12-17. A reader commented under the maintainer's post sharing `https://radica.scobrudot.dev/`:
"Doesn't have some automatic preview on Twitter. That would be useful for sharing." The maintainer answered "i will do".

Today `ui/index.html` has no `og:*` / `twitter:*` / `description` meta. More important: at the custom domain
(TASK-123) the top-level document is not Radica's `index.html` but freenet-core's **shell page** (hosted mode), which
loads Radica in a sandboxed iframe (`?__sandbox=1&authToken=…`). Link-preview crawlers (Twitterbot,
facebookexternalhit, Slackbot, Discordbot, TelegramBot, LinkedInBot, WhatsApp, Mastodon) read only the first HTML
response's `<head>`; they run no JS and open no iframe. In front of the node sits the maintainer's Caddy
(`docs/SELF-HOSTING.md` §9, `on_demand_tls`, catch-all custom-domain site).

Goal: sharing `https://radica.scobrudot.dev/` (and the node URL `…/v1/contract/web/<id>/`) on X/Twitter, Mastodon,
Telegram, Discord, WhatsApp shows a card: title, short description, image.

## Requirements
- Reality check: what HTML does a crawler get at `https://radica.scobrudot.dev/` and at the node URL? Does
  freenet-core's shell copy `<title>` / `<meta>` from the contract's `index.html` (read freenet-core's source, e.g. via
  raw.githubusercontent.com; the host itself is not reachable from the sandbox)? Is a non-HTML asset of the web container
  (e.g. `/og.png` -> `/v1/contract/web/<id>/og.png`) served raw at the custom domain, so it can be `og:image`?
- Add the card meta to `ui/index.html` in any case (static, English, absolute `https://radica.scobrudot.dev/...` URLs
  only where an absolute URL is required, `twitter:card` `summary_large_image` if a 1200x630 image is provided, else
  `summary`), plus the image asset if one is needed. No per-post previews (out of scope).
- If the shell does not carry the app's meta: document the smallest working route for the operator in
  `docs/SELF-HOSTING.md` §9 (e.g. a Caddy matcher on crawler User-Agents answering a static meta page, or the shell
  feature to request upstream), and say which one the maintainer must apply by hand on their server.
- No new trust or tracking: no third-party image host, no analytics, nothing sent to another origin.
- Docs per AGENTS.md: `CHANGELOG.md`, `updates.ts` only if user-visible, `README.md` not needed unless a new capability.
- Moderation: not applicable (static app metadata, no user content).
- `npm test` and `npm run build` in `ui/` clean; a small test that `index.html` carries the card meta.

## Status
🟢 DONE (2026-12-17)

## Reality check (2026-12-17)
Nothing shipped: `ui/index.html` has only `<title>` and `theme-color` (no `description`, `og:*`, `twitter:*`), no
`updates.ts` entry, no commit. Read against freenet-core `main` `a640682a` (2026-12-16, `crates/core/src/server/`);
the host itself cannot be reached from the sandbox, so the crawler answers below come from the source, not a live fetch.

What a crawler (plain HTTP client: no JS, no iframe, no `Sec-Fetch-Dest` header) gets:
- **`/` at the custom domain and `/v1/contract/web/<id>/` at the node: the shell, never Radica's meta.** The custom
  domain middleware rewrites `/x` to `/v1/contract/web/<id>/x` (`custom_domains.rs` ~2002-2008). The contract root goes
  to `web_home`, which renders the shell for every non-`__sandbox` request, with no `Sec-Fetch-Dest` check
  (`client_api.rs` 677). The shell is the static template `path_handlers/assets/shell.html` (line 6:
  `<title>Freenet</title>`, no `<meta>` but charset/viewport), filled by `format!` with only favicon, hosted bar,
  iframe `data-src`, bridge and token script (`path_handlers.rs` 3398-3407). Nothing is read from the contract's
  `index.html`. The app's title reaches the tab only at runtime, by `postMessage` (`TITLE_SYNC_JS`, `path_handlers.rs`
  3701-3713: "The shell page's own `<title>` is hardcoded"). Crawlers run no JS: the card today says "Freenet", nothing
  else. No OG/link-preview support exists anywhere in freenet-core (grep `og:`, `twitter:card`, `unfurl`: none).
- **An HTML sub-path without `Sec-Fetch-Dest: document` is served raw.** `web_subpages` gives the shell only when
  `!is_sandbox && is_html_page(path) && fetch_dest == "document"` (`client_api.rs` 1021, 1290-1291); anything else
  falls through to `variable_content` (comment at 1014: "Clients without `Sec-Fetch-Dest` (curl, older browsers)
  intentionally fall through to `variable_content`"; test `subpage_does_not_serve_shell_for_sub_resource_fetches`,
  dest `""`), which serves the cached container file as is with `ServeFile` (`path_handlers.rs` 2975). So a crawler
  asking `https://radica.scobrudot.dev/index.html` already gets Radica's own `index.html` (with whatever meta it carries);
  a browser asking the same URL sends `Sec-Fetch-Dest: document` and gets the shell (Radica works there: `appPath()`
  folds `…/<key>/index.html` to `…/<key>/`, `whoiam.ts` 132-134).
- **Non-HTML files are served raw at both addresses.** `/icon-512.png` at the custom domain becomes
  `/v1/contract/web/<id>/icon-512.png` -> `is_html_page` false -> `variable_content` -> raw PNG (`image/png`; the node
  adds its sandbox CSP and CORS headers, which crawlers ignore). Usable as `og:image`.
- **Asset path.** `ui/public/icon-512.png` (512x512 RGB PNG, 13 KB, the sprout on `#100e0b`) is copied by Vite
  (`base: "./"`) to the `dist/` root, and `split-freenet-dist.mjs app` keeps it in the app container (`heavy.mjs`
  `containerOf` -> `null` for it). Published URL: `https://radica.scobrudot.dev/icon-512.png`. Twitter `summary` wants a
  square image 144..4096 px: it fits. No 1200x630 asset exists; none is needed for `summary`.
- No `og:url`: Facebook re-scrapes `og:url`, so `og:url = …/` would send it back to the shell wherever the operator
  rule below is not in place. Omitted, crawlers use the shared URL.

Conclusion: meta in `ui/index.html` is necessary but not enough for the URL people share (`/`). The smallest route that
gives `/` a card without touching freenet-core is an operator rule in Caddy: crawler User-Agents asking for `/` are
rewritten to `/index.html`, which the node serves raw to them. Browsers cannot be hurt by it: one whose UA matched by
mistake still sends `Sec-Fetch-Dest: document` and gets the shell at `/index.html`, where Radica works. (A crawler that
sends `Sec-Fetch-Dest` gets the shell, as today: no card, nothing broken; the known link-preview fetchers send none.)
Upstream feature (for the maintainer to file, optional): the shell copies
`<title>`, `meta[name=description]`, `meta[property^=og:]`, `meta[name^=twitter:]` from the contract's cached
`index.html` into its `<head>` (escaped); with it the Caddy rule can go.

## Plan
**Files** (no `[core]` work: no logic, data or contract change):
- `ui/index.html` `<head>`, after `<title>`: card meta, English, static. Texts reuse the existing title and the
  landing page's description (`landing/index.html` 9):
  ```html
  <!-- no og:url: Facebook re-scrapes it, and at "/" crawlers get freenet-core's shell unless the operator's crawler rule is on (docs/SELF-HOSTING.md §9) -->
  <meta name="description" content="Posts, communities and chat on Freenet. No servers, no company, no account." />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Radica" />
  <meta property="og:title" content="Radica - Decentralized Social Network on Freenet" />
  <meta property="og:description" content="Posts, communities and chat on Freenet. No servers, no company, no account." />
  <meta property="og:image" content="https://radica.scobrudot.dev/icon-512.png" />
  <meta property="og:image:alt" content="Radica logo: a green sprout on a dark background" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:image:alt" content="Radica logo: a green sprout on a dark background" />
  ```
  X falls back from `twitter:title/description/image` to the `og:` ones; `twitter:card` and the alt have no fallback.
  The only absolute URL is `og:image` (required absolute). No new asset.
- `docs/SELF-HOSTING.md` §9: new step 6 "Link previews (optional)", with the why (two sentences, the evidence above),
  the Caddy rule, the checks, and what stays cached. Snippet for the catch-all custom-domain site (place it inside the
  existing `https:// { … }` block; Caddy runs `rewrite` before `reverse_proxy` whatever the order in the block):
  ```caddyfile
      # Link previews: at "/" the node answers its shell page, which has no app meta. Crawlers get Radica's
      # index.html instead, which the node serves raw to a request without Sec-Fetch-Dest (browsers still get the shell).
      @linkpreview {
          host radica.scobrudot.dev
          path /
          header_regexp User-Agent "(?i)(twitterbot|facebookexternalhit|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|mastodon|cardyb|synapse|skypeuripreview|redditbot|embedly|iframely)"
      }
      rewrite @linkpreview /index.html
  ```
  Optional, the node URL, in the public host's own site block (same regex):
  `path /v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/` and
  `rewrite /v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/index.html` (inside the path allowlist).
  Checks: `curl -s -A Twitterbot/1.0 https://radica.scobrudot.dev/ | grep -E 'og:|twitter:'` shows the meta;
  `curl -sI -A Twitterbot/1.0 https://radica.scobrudot.dev/icon-512.png` is `200`, `image/png`;
  `curl -s https://radica.scobrudot.dev/ | grep '<title>'` is still `<title>Freenet</title>` (no UA: the shell, as
  browsers get). Without the rule, sharing `https://radica.scobrudot.dev/index.html` already shows the card.
  Caches: X, Mastodon instances and Telegram keep an earlier card-less preview for days; a new query
  (`/?s=1`) is a new URL to them. One line naming the upstream feature that would make the rule unnecessary.
- `CHANGELOG.md`: `IMPROVED` entry under 5.10.0 (tester). `updates.ts`, `#guide-modal`, `README.md`: none (nothing
  changes inside the app; the card shows only on other sites, after the operator step).
- `CONTEXT.md`: term **Link preview** (added by the architect).

**Data shape / signed messages / wire format:** none. No `legacy.ts` entry.

**Trust:** the card meta names only Radica's own custom domain; no third-party host, no analytics, nothing fetched by
the app. The Caddy rule only changes which of Radica's own published files a crawler receives.

**Moderation (3 layers):** not applicable: static app metadata, no user content, no per-post previews (a shared
`#post=` link sends no fragment to the server and gets the same app card).

## Tasks
- [x] [ui] ui-1: `ui/index.html` `<head>`: add the comment and the nine meta tags from the Plan, right after `<title>`, exact texts.
- [x] [ui] ui-2: `docs/SELF-HOSTING.md` §9: step 6 "Link previews (optional)": why, catch-all Caddy snippet, optional node-URL variant, the three curl checks, `/index.html` without the rule, caches, upstream note. Keep it under ~25 lines.
- [x] [test] test-1 (after: ui-1): `ui/tests/linkPreview.test.ts`: from `ui/index.html`'s `<head>` assert each Plan meta exactly once with its content; `twitter:card` is `summary`; no `og:url`; every URL in the card meta is `https://radica.scobrudot.dev/…`; the `og:image` path exists in `ui/public/` and is a square PNG of 144..4096 px (IHDR width/height).
- [x] [test] test-2 (after: ui-1, ui-2, test-1): `npm test` and `npm run build` in `ui/` clean; `dist/index.html` still carries the meta (Vite kept them) and `dist/icon-512.png` exists; `CHANGELOG.md` `IMPROVED` entry (files, the shell finding, the Caddy rule is a manual operator step); no `updates.ts`/`README.md` change needed; set Status 🟢 DONE and the `ISSUES.md` row.

## Maintainer, by hand
1. After merge: `npm run freenet:update` (the published container must carry the meta).
2. On the server: add the `@linkpreview` matcher and its `rewrite` to the Caddy custom-domain site (optionally the node-URL
   variant on the public host's site), `caddy reload`, then run the curl checks.
3. Optional: file the freenet-core feature request (shell copies the app's title/description/`og:`/`twitter:` meta).
