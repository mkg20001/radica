# TASK-124: Heavy containers over the node WebSocket (custom domains)

## Context & Goal
Follow-up of TASK-123 (`tasks/123-custom-domain.md`), decided by the maintainer on 2026-12-17 (option b).
At a Freenet custom domain the node serves only the mapped contract: same-origin fetches of the other web containers
(`/v1/contract/web/<id>/...`) answer 404, and the frame's CSP is expected to allow only the serving origin. Radica's
heavy files live in separate web containers listed in `ui/freenet-assets.json`: `assets` (stock GIFs etc.), `filter`
(NSFW image model), `litert` (runtime), `langs` (translation models, one container per language). TASK-123 turns those
features off at a custom domain: no image/video publishing (the composer fails closed without the filter), no
translation, no stock GIFs.

The WebSocket (`/v1/contract/command`) is a reserved path and stays open at a custom domain. Goal: at a custom domain,
fetch those containers' state as contracts over that WebSocket (the same way the node itself gets them), unpack the
web-container state in the browser, verify it, and serve the files to the existing loaders, so the features work as on
the node URL. Everything still comes from Freenet: no extra server, works on any hosted node.

## Requirements
- Only where same-origin fetch of a container fails (custom domain); the node URL path stays as today.
- Contract GET of each needed container over the existing socket/queue (`network.ts` gates; must not starve the feed:
  background priority, bounded parallelism, progress where the UI already shows heavy-asset loading).
- Decode the web-container state format (metadata + compressed archive; the reality check must confirm the exact
  format and compression from freenet-stdlib / fdev, e.g. tar + xz) in the browser. Prefer an installed dependency or
  a small, audited one; justify any new dependency and its bundle cost (lazy-loaded, not in the main chunk).
- Integrity: verify against what Radica already pins (`fingerprints` in `ui/freenet-assets.json`, contract ids) before
  using any file; a mismatch is refused, never executed (the filter model and litert run code/models in the page).
- Serve files to existing loaders via blob URLs or in-memory maps without changing their trust (moderation, translate,
  gif picker, litert wasm). Cache unpacked files (Cache API / IndexedDB) keyed by fingerprint so ~75 MB is not
  re-downloaded every visit; respect existing storage limits and eviction.
- Fallback: if the WebSocket load fails or is too large for the device, keep TASK-123's "unavailable here" behaviour
  with its reason.
- Moderation: the filter loaded this way must behave exactly as the node-URL one (fail closed when unverified).
- Docs per AGENTS.md: `updates.ts`, `#guide-modal`, `CHANGELOG.md`, `README.md`, `CONTEXT.md`, and update the
  "what does not work at a custom domain" list in `docs/SELF-HOSTING.md`.
- Depends on TASK-123 (`atCustomDomain()`, `heavyAvailable()`).

## Status
⚪ TODO
