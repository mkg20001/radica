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
⚪ TODO
