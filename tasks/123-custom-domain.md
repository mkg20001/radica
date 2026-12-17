# TASK-123: Radica served from a Freenet custom domain (hosted node)

## Context & Goal
Maintainer, 2026-12-17: Radica should be reachable at `https://radica.scobrudot.dev/` through Freenet's official
custom domains (freenet-core `docs/custom-domains.md`): DNS `CNAME` to a hosted-mode node's target plus
`_freenet.<host> TXT "contract=<web container id>"`; the node then serves the mapped contract at `/` (`/about` ->
`/v1/contract/web/<id>/about`), keeps `/v1/contract/command` (WebSocket) and other reserved paths, and answers 404 to
fetches/iframes of any other contract's `/v1/contract/web/<id>/...` (only a top-level document load is redirected to
the node's public origin). Each custom domain is its own browser origin.

The maintainer runs a hosted-mode node at `freenet-gateway.scobrudot.dev` (separate from the services node that runs
attester and bridges). Verified by the maintainer on 2026-12-17: Radica loads and works at
`https://freenet-gateway.scobrudot.dev/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/`, so hosted mode's
user token is already handled by the node's shell page; only the custom-domain path `/` is the problem.

Known breakage at `/` (to verify and complete in the reality check):
- `appPath()` (`ui/src/whoiam.ts` ~126) returns `location.pathname` ("/"): contract parameters, log signatures and
  Viso delegation checks (`crypto.ts` ~125) are bound to the app path, so Radica would read/write a separate, empty
  network.
- `wsUrl()` (`ui/src/network.ts` ~56) and `delegate.ts` ~29 treat the page as "not on a node" (no port 7509, no
  `/v1/contract/` in the path) and connect to `127.0.0.1:7509` on the visitor's machine.
- Fetches of other web containers from the page (e.g. `delegate.ts` ~106 `/v1/contract/web/<vault>/delegate-key.json`,
  Viso / whoiam, assets/lang/filter containers, ecosystem links, `caption.ts` links via `nodeOrigin()`) get 404 on a
  custom domain.

Goal: the same published Radica works unchanged at its normal node URL and at a custom domain mapped to it, on the
same contracts (same network), with the WebSocket on the serving host.

## Requirements
- At a custom domain, `appPath()` / `canonicalBase()` resolve to the published app path (`RADICA_APP_PATH`), so posts,
  logs and Viso delegations are the same network as on any node. Node URL, testnet (other key on 7510), "Open without
  Freenet" (`radica:` / `radica.local`), Node (terminal chat) behaviour unchanged.
- WebSocket and delegate connections go to the serving host at a custom domain; the local-dev / off-node default
  (127.0.0.1:7509) stays for the cases that use it today.
- Every cross-container fetch or link the app makes keeps working at a custom domain, or degrades cleanly (list each,
  decide: same-origin path, the node's public origin, or disabled with a reason).
- No new trust: nothing is sent to another origin that was not sent before; no secrets in links.
- Docs: `docs/SELF-HOSTING.md` section "Custom domain" (records, node config, Caddy `on_demand_tls` pointer to
  freenet-core's doc, keep hosted mode off the services node because it refuses WebSockets without a user token),
  `updates.ts`, `#guide-modal` if user-visible, `CHANGELOG.md`, `README.md`, `CONTEXT.md` (term "Custom domain").
- Moderation: not applicable (no new user content).

## Status
🟡 IN_PROGRESS (architect plan 2026-12-17)

## Reality check (2026-12-17)
Nothing of this shipped (no `updates.ts` entry, no commit since `5cf306f9`). Read against HEAD `5cf306f9` and the saved
freenet-core docs (`custom-domains.md`, `client-api-exposure.md`). freenet-core's source is not available here and the
maintainer's host cannot be reached from this sandbox, so two things are **not verified** and the plan works either way:
(a) which URL the shell gives the sandboxed frame at a custom domain (`/?__sandbox=1&authToken=…` or
`/v1/contract/web/<id>/?__sandbox=1&authToken=…`; the second is already handled today), (b) the frame's CSP there
(assumed to name the custom domain as its own origin, like the gateway's names `http://127.0.0.1:<port>`).

Reproduction (unit level): with `location = { protocol: "https:", host: "radica.scobrudot.dev", hostname: "radica.scobrudot.dev", pathname: "/",
search: "?__sandbox=1" }`, `appPath()` returns `"/"` and `wsUrl()` returns `wss://127.0.0.1:7509/v1/contract/command`.

Confirmed breakage at a custom domain (frame path `/`):
- `whoiam.ts` `appPath()` (~126) falls through to `location.pathname`: feed/log contract parameters (`network.ts`
  `partsOf` ~215), log signature messages (`crypto.ts` ~148/159), fedlink meta (`fedlink.ts` ~879), freepolls params
  (`freepolls.ts` ~318), `linkBase()`/`canonicalBase()` all use `"/"`: an empty, separate network. Worse, `crypto.ts`
  ~126 then **skips** the delegation base check (it runs only for `/v1/contract/web/` paths), so any Viso certificate
  would pass. Fixing `appPath()` fixes all of these; `crypto.ts` needs no change.
- The "served by a node?" test `port === "7509" || pathname.includes("/v1/contract/")` is copied 8 times:
  `network.ts` ~58 (`wsUrl`), `delegate.ts` ~28 (`wsEndpoint`), `caption.ts` ~88 (`nodeOrigin`), `delta.ts` ~175,
  `freenames.ts` ~253, `orto.ts` ~60 (three `defaultNodeOrigin`, `orto.ts`'s is used by `asocial.ts`), `whoiam.ts` ~93
  (`officialViso`). At a custom domain the first six pick `127.0.0.1:7509` (the visitor's machine). `officialViso` is
  already right there (empty port: it uses `location.host`, and the node redirects that top-level load of Viso's path
  to its public origin).
- Cross-container **fetches** (404 at a custom domain, only top-level document loads are redirected):
  `heavyAssets.ts` (`GATEWAY_APP` does not match `/`, so `moderation/…`, `gifs/…`, `translate/…` are asked of the app
  container, which does not hold them); `translate.ts` `gateway()` (same regex: falls into dev-server mode, offers
  every language, then fails with "run fetch-translation-models.mjs"); `delegate.ts` ~106 GhostKey
  `delegate-key.json` (already throws "GhostKey is not available on this node": clean). The public origin cannot be
  used instead: the page cannot learn it (it is only in the shell's hosted bar, cross-origin to the sandboxed frame,
  and the node adds no header), and the frame's CSP `connect-src`/`default-src` allows only the serving origin.
- Consequence of the filter 404: `moderation.ts` `getModerator()` returns null, `analyzeImageFile` answers
  `unverified`, and the composer fails closed (`main.ts` `blockPublishBtnForUnverified` ~5215): **no image or video
  can be published from a custom domain**, and fediverse remote pictures stay hidden (`fediFeed.ts` unverified). Stock
  GIFs (`gifPicker.ts`, `caption.ts` `safeUrl` ~281) show as broken images.
- Repost permalinks use `window.location.pathname` (`main.ts` ~5543): a repost made at a custom domain would publish
  `/#post=…` instead of `/v1/contract/web/<key>/#post=…` (`repost.ts` documents `appPath` as the intended argument).
- Links to other apps (ecosystem, asocial, delta, freenames, freetunes, fh, freetree, freepolls, mail, Clover search,
  `caption.ts` contract links) are built on `nodeOrigin()` / `defaultNodeOrigin()` and opened top-level (new tab or the
  shell's `navigate`): once those return `location.origin` they reach the node's public origin through its redirect.
  No iframe of another contract exists in `ui/src` (checked).
- Fine as is: own assets (vite `base: "./"`), `versionCheck.ts` (`./version.json`), wasm `?url` imports, delegate wasm,
  share links built on `location.origin + location.pathname` (board, greenhouse, articles, room invites: they point at
  the custom domain, and the reader's app opens their `#…` hash in-app), the testnet (`/v1/contract/web/<key>/` on
  7510), `radica:` / `radica.local` / `radica.localhost` (Android and desktop bundled origins, `https:`), Node.

## Plan
**Detection: synchronous, from `location` only.** A page is "at a custom domain" when `location.protocol === "https:"`,
its pathname is not under `/v{1,2}/contract/`, and its hostname passes freenet-core's own custom-domain hostname rule
(not an IP, not `localhost` or `*.localhost`, at least two labels) and is not `radica.local` (Android's bundled
origin; desktop's `radica.localhost` is already excluded by the `.localhost` rule). Why this signal:
- `appPath()` is synchronous and feeds contract keys and signatures from the first frame; a `/v1/version` probe would
  make it async (a large refactor) and would answer the same on the node's normal URL, so it proves nothing more.
- `https:` keeps out every dev server (`http://localhost:5173`, LAN IPs, `http://box.lan:5173`); the node only honours
  hosted user tokens behind TLS, so a real custom domain is always `https:`.
- Static https mirrors of `dist/` (no node) would now try `wss://<mirror>/v1/contract/command`: they already fail today
  (`wss://127.0.0.1:7509`, the node speaks no TLS), so nothing regresses.
- Not relying on `?__sandbox=1`: the Viso callback and `restart()` are top-level loads without it.
- Known limit: a fork published under another key and mapped to a custom domain would use the published Radica's app
  path, the same as `radica:` / `radica.local` today.

**Files and changes** (reuse `nodeAddress.ts`, the existing leaf module both `network.ts` and `delegate.ts` already
import for the off-node host):
- `ui/src/nodeAddress.ts`: `atCustomDomain(loc = globalThis.location): boolean`, `servedByNode(loc)` (= port 7509 ||
  pathname includes `/v1/contract/` || `atCustomDomain`), `nodeHost(): string` (`servedByNode() ? location.host :
  offNodeHost()`), `nodeOrigin(): string` (`servedByNode() ? location.origin : "http://127.0.0.1:7509"`). No imports
  added (keeps it a leaf; `caption.ts` etc. can import it without cycles).
- `ui/src/whoiam.ts` `appPath()`: after the `/v1/contract/web/<key>` regex, `atCustomDomain(location)` returns
  `RADICA_APP_PATH`. `linkBase()` becomes `https://<custom domain>/v1/contract/web/<key>/`, which the domain serves
  (mapped contract), so Viso's path still equals `canonicalBase()`'s and Viso keeps signing the canonical base.
- `ui/src/network.ts` `wsUrl()` and `ui/src/delegate.ts` `wsEndpoint()`: host from `nodeHost()`.
- `ui/src/caption.ts`: `nodeOrigin` re-exported from `nodeAddress.ts` (its importers unchanged); `delta.ts`,
  `freenames.ts`, `orto.ts`: `defaultNodeOrigin` = `nodeOrigin` (keep the exported name, callers unchanged).
  `whoiam.ts` `officialViso` left as is (already right).
- `ui/src/heavyAssets.ts`: `heavyAvailable(): boolean` (`!atCustomDomain()`); `heavyUrlFor` unchanged.
- `ui/src/moderation.ts` `getModerator()`: return null at once when `!heavyAvailable()` (no 404s, no jsDelivr fallback
  the CSP blocks anyway). The existing fail-closed path does the rest.
- `ui/src/translate.ts` `availableLangs()`: `["en"]` when `atCustomDomain()` (no Translate offered);
  `ui/src/composeTranslate.ts` `draftTranslateHtml()`: `""` when `availableLangs().length < 2`.
- `ui/src/main.ts` (page wiring, [ui]): `repostLink(appPath(), stagedRepost)` at ~5543; hide the GIF button when
  `!heavyAvailable()`; `blockPublishBtnForUnverified()` names the cause at a custom domain ("Image checks are not
  available at this address: post images from Radica on a Freenet node or the gateway's own address").
- Docs ([ui]): `docs/SELF-HOSTING.md` new section "Custom domain"; `ui/src/updates.ts`; `ui/index.html`
  `#guide-modal` one sentence. Tester: `CHANGELOG.md`, `README.md`.

**Data shape / signed messages / wire format:** none change. Contracts, signatures and certificates keep using
`RADICA_APP_PATH`, so a custom domain reads and writes the same network as every node; no `legacy.ts` entry (nothing
was ever written under app path `/`: the domain is not live yet).

**Trust:** the WebSocket, the user token (`authToken` from the frame's own query) and the identity delegate go only to
`location.host`, the origin serving the page, as on the node URL today. No fetch to any other origin is added. Viso
callbacks return to the origin the user is on (its fragment is never sent to a server). Docs state that visitors of a
custom domain trust its DNS owner, and that hosted identities are per origin (Radica's node-kept app key differs
between the gateway URL and the custom domain: one Viso sign-in at the new address; optional same-site identity
handoff, both names owned by the maintainer).

**Moderation (3 layers):** no new user content. Layer 1 degrades fail-closed at a custom domain (image/video publish
blocked with the reason shown, remote pictures stay hidden); text checks (`analyzeTextContent`, `maskProfanity`) are
in the app container and keep working. Layers 2 and 3 (curator/WoT/AI holds, Report, Hide Author) unchanged.

**CONTEXT.md:** new section "Custom domain (TASK-123)": terms **Custom domain**, **Served by a node**, **Heavy files
at a custom domain**.

## Open questions
1. **Images at a custom domain** (product decision). Freenet serves only the mapped contract there, and Radica's image
   filter, translation models and stock GIFs live in four other containers, so this plan blocks image/video publishing
   and translation at the custom domain (reading, text posts, chat, sign-in work). Options: (a) accept, the node URL
   keeps everything (this plan); (b) a follow-up spec loading the heavy containers' state over the WebSocket (needs the
   web-container state format, a tar.xz decoder in the browser, ~75 MB over the socket); (c) ask freenet-core for a
   TXT key naming companion containers the domain may also serve same-origin (e.g. `also=<id>,<id>`).
   **Recommendation:** (a) now, and open (c) upstream; (b) only if upstream declines.
2. **Identity handoff** for `freenet-gateway.scobrudot.dev` -> `radica.scobrudot.dev` (operator choice, same site,
   both owned by the maintainer): recommended, documented as optional in SELF-HOSTING.

## Tasks
- [ ] [core] core-1: `ui/src/nodeAddress.ts`: add `atCustomDomain(loc)`, `servedByNode(loc)`, `nodeHost()`, `nodeOrigin()` as in the Plan (loc parameter for tests, default `globalThis.location`, false/off-node when absent).
- [ ] [core] core-2 (after: core-1): `whoiam.ts` `appPath()` custom-domain branch -> `RADICA_APP_PATH`; `network.ts` `wsUrl()` and `delegate.ts` `wsEndpoint()` use `nodeHost()`; `caption.ts` `nodeOrigin` re-exported from `nodeAddress.ts`; `delta.ts`, `freenames.ts`, `orto.ts` `defaultNodeOrigin` = `nodeOrigin`. No other behaviour change.
- [ ] [core] core-3 (after: core-1): `heavyAssets.ts` `heavyAvailable()`; `moderation.ts` `getModerator()` returns null without fetching when unavailable; `translate.ts` `availableLangs()` -> `["en"]` at a custom domain; `composeTranslate.ts` `draftTranslateHtml()` -> `""` with fewer than 2 languages.
- [ ] [ui] ui-1 (after: core-2, core-3): `ui/src/main.ts`: `repostLink(appPath(), stagedRepost)` (~5543, import `appPath` from `whoiam.ts`); hide the composer GIF button when `!heavyAvailable()`; `blockPublishBtnForUnverified()` shows the custom-domain reason when `atCustomDomain()`.
- [ ] [ui] ui-2: `docs/SELF-HOSTING.md` section "Custom domain": DNS (`radica.scobrudot.dev CNAME freenet-gateway.scobrudot.dev`, `_freenet.radica.scobrudot.dev TXT "contract=Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw"`, stable across Radica updates), hosted node `config.toml` (`hosted-mode`, `allowed-host`, `custom-domain-targets`, public host first), Caddy `on_demand_tls` + catch-all site (pointer to freenet-core `docs/custom-domains.md`, `/v1/hosted/domains*` in the public host's allowlist, verification page), keep hosted mode off the services node (it refuses WebSockets without a user token), what does not work at a custom domain (image/video publish, translation, stock GIFs, GhostKey; the node URL keeps them), one Viso sign-in per origin, optional identity handoff, the #6593 cookie note for `--hosted-max-active-users`.
- [ ] [ui] ui-3 (after: ui-1): `ui/src/updates.ts` entry dated 2026-12-17 (Radica works from a Freenet custom domain, same network, what is unavailable there and why); `ui/index.html` `#guide-modal`: one sentence in the existing section on opening Radica (no new section).
- [ ] [test] test-1 (after: core-1, core-2, core-3): `ui/tests/nodeAddress.test.ts`: `atCustomDomain` true for `https://radica.scobrudot.dev/` (also `/about`, `/?__sandbox=1`); false for `https://radica.scobrudot.dev/v1/contract/web/K/`, `http://localhost:5173/`, `http://box.lan:5173/`, `https://192.168.1.2/`, `https://[::1]/`, `https://localhost/`, `https://radica.localhost/`, `https://radica.local/`, `https://single/`, `radica:` URLs, no location; `servedByNode`/`nodeHost`/`nodeOrigin` for node URL (7509), testnet (`http://127.0.0.1:7510/v1/contract/web/K/`), hosted gateway URL, custom domain, dev server, Node.
- [ ] [test] test-2 (after: core-2, core-3): `ui/tests/whoiam.test.ts`: `appPath()` = `RADICA_APP_PATH` and `linkBase()` = `https://radica.scobrudot.dev` + `RADICA_APP_PATH` at a custom domain, unchanged on node/testnet/radica.local; `ui/tests/crypto*` or whoiam: a certificate whose base path is not `RADICA_APP_PATH` is refused at a custom domain; `ui/tests/translate.test.ts` / `composeTranslate.test.ts`: `["en"]` and `""` at a custom domain; `ui/tests/heavyAssets.test.ts`: `heavyAvailable()`.
- [ ] [test] test-3 (after: ui-1, ui-2, ui-3): `npm test`, `npm run build`; since `nodeAddress.ts` is shared with the testnet seed and terminal chat, run the CI e2e sequence (`nix run .#ci-e2e`, own `RADICA_HARNESS_PORT`) to prove the testnet unchanged; AGENTS checks (`updates.ts`, guide, `CHANGELOG.md`, `README.md` Key Features/self-hosting line, `CONTEXT.md`); close the spec. Live check on the real domain is the maintainer's (needs DNS, TLS, hosted node): list it in the closing note (WebSocket to `wss://radica.scobrudot.dev`, same posts as the node URL, Viso sign-in returns to the domain, an ecosystem link lands on the public origin, image attach shows the reason).
