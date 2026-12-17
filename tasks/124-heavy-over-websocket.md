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
🟢 DONE (2026-12-17)

## Reality check (2026-12-17)
Read against HEAD `bdf253aa` (TASK-123 shipped and closed). Nothing of TASK-124 exists yet (no `updates.ts` entry, no
code). TASK-123's real signatures, planned against here: `nodeAddress.ts` `atCustomDomain(loc?)`, `servedByNode(loc?)`,
`nodeHost()`, `nodeOrigin()`; `heavyAssets.ts` `heavyAvailable = () => !atCustomDomain()`; `moderation.ts`
`getModerator()` returns null when `!heavyAvailable()`; `translate.ts` `availableLangs()` returns `["en"]` at a custom
domain; `main.ts` hides the comment GIF button with `heavyAvailable()` and `scannerOffMsg()` says "not available at this
address yet".

**Web container state format (confirmed on real data).** Five states written by `fdev website publish` (Freenet 0.2.x)
were read from a local testnet node's store (`radica-radio/.testnet-harness/.../db`: the Mock Viso and the app
container) and decoded with Python's `lzma` + `tarfile`:
`u64 BE metadata length | metadata | u64 BE archive length | archive`. Metadata is CBOR `{version: u32, signature:
[64 x u8]}` (fdev's website contract; the node checks the signature against the key in the contract parameters before
it stores a state). The archive is one xz stream (check type 4 = CRC64, one LZMA2 block, dictionary 8 MiB = preset 6)
holding a GNU tar (`ustar  \0` magic): a `.` directory, then entries named relative without `./` (`sounds/pop.mp3`),
type `0` files and `5` directories. freenet-stdlib's TS package has no unpacker (only the node does it).

**Fingerprints.** `split-freenet-dist.mjs` `fingerprintOf(rels)` = sha256 over the container's files in sorted order of
`rel + "\0" + bytes`, computed before it adds the container's root `index.html`. So the browser can recompute it from
the unpacked tar (all regular files, root `index.html` left out) and compare. Pinned only for `assets`, `filter`,
`litert` (`ui/freenet-assets.json` `fingerprints`); the language containers have keys (`langs`) but **no fingerprint**
(`fetch-translation-models.mjs` writes none). Fingerprints are **not in the bundle** today: `vite.config.ts` defines only
`__RADICA_ASSET_KEYS__` and `__RADICA_LANG_KEYS__`.

**GET by instance id works without a code hash:** `ContractKey.fromInstanceId(id)` + `GetRequest(key, false, false)`,
as `network.ts` `getByInstance` already does for FreeTunes.

**The feed's socket cannot carry these states** (freenet-stdlib 0.4.0 `websocket-interface.js`, `streaming.js`):
- `REQUEST_TIMEOUT_MS = 30000`: a GET is rejected 30 s after it is sent unless the whole answer arrived (the 28 MB
  filter state needs 7.5 Mbit/s or more).
- `ReassemblyBuffer` drops a stream older than 60 s and caps it at 256 chunks of 256 KiB (64 MiB).
- `GetResponse.unpack()` copies the state into a JS `number[]` (one element per byte, 4 to 8x the memory) before
  `network.ts` makes it a `Uint8Array` again.
- One 28 MB answer would hold up every feed answer queued behind it on the same socket.
The generated flatbuffers accessors give zero-copy views instead (`GetResponse.stateArray()`,
`StreamChunk.dataArray()`, exported by `@freenetorg/freenet-stdlib/host-response`; `flatbuffers` is installed). Both
are already in the `vendor-freenet` chunk.

**Hosted mode:** every client-API socket needs the user token (the frame's `authToken`, as `network.ts` `connect()`
passes it). `--hosted-max-active-users` counts distinct tokens, not sockets (freenet-core `client-api-exposure.md`), so a
second socket of the same tab is allowed.

**CSP:** observed on the node URL (TASK-114, TASK-116): `default-src <origin> 'unsafe-inline' 'unsafe-eval' blob:
data:; connect-src <origin> blob: data:`. So `blob:` scripts, workers, `fetch(blob:)` and wasm compilation are allowed.
At a custom domain it is assumed the same with the domain as origin (**not verified**, same as TASK-123's assumption).

**Caching as the spec asks is not possible.** The frame is sandboxed without `allow-same-origin` (opaque origin): no
IndexedDB, no Cache API, no localStorage (`storage.ts` header). The native bridge (8 MB) exists only in the Android and
desktop apps, which do not use a custom domain. Files can only be kept in memory (blob URLs) for the page session, so
every visit downloads them again. See Open questions 1 and 2.

**How each loader takes its files today** (each needs a small adapter, blob URLs are not directories):
- Filter wasm: `filterWasmResponse(url)` fetches one URL, so a blob URL works as is.
- Model: `@desert-ant-labs/core` `fetchSelfHostedModel` fetches `${base}/${name}` by string concatenation. The
  moderator asks for `moderator.tflite` and no sidecars (none in its wasm strings or in the container). A blob URL
  followed by `#` works: blob URL lookup ignores the fragment.
- LiteRT: `loadLiteRt(dir)` appends `litert_wasm[_compat]_internal.js` (chosen by `supportsFeature("relaxedSimd")`,
  exported) unless the path ends in `.js`. It loads that file with `<script src>`, and emscripten finds the wasm through
  `Module.locateFile` (`createWasmLib` passes `self.Module` as module argument). Its `new URL(".", <blob URL>)` throws
  inside a try, so without `locateFile` the wasm is looked up at the page root (404).
- Bergamot: the worker boot sets `self.__bergamotBase`, and the patched worker does `new URL(name, base)` and
  `importScripts(base + name)`. A `blob:` URL cannot be a base. `translator.js` (~83) loads the registry in the
  backing's constructor, for **every** available language. At a custom domain that would download every language
  container (~44 MB each), so only the languages a translation needs may be loaded. Model files are fetched with SRI
  (`integrity: sha256-<registry hash>`), which works on blob URLs.
- Stock GIFs: `heavyUrl("./gifs/…")` runs at render time (synchronous) in `caption.ts` `safeUrl` and `gifPicker.ts`.

**Sizes** (`ui/dist`): filter 28.2 MB (gzipped wasm 19 MB + model 9.2 MB, both hardly compressible), litert 19 MB
unpacked (wasm, roughly 6 MB as xz, estimate), assets 11.6 MB (GIFs 6.5 MB + Bergamot engine 5.1 MB, roughly 8 MB as
xz), one language ~44 MB. All are under the stdlib's 64 MiB per answer and the node's 48 MiB per container.

**Decoder:** no browser xz decoder is installed. `@napi-rs/lzma-linux-x64-gnu` is rollup's native optional dependency
(Node only). `DecompressionStream` has no xz. Candidate: `xz-decompress` 0.2.3 (MIT, no runtime dependencies,
httptoolkit's maintained fork of xzwasm). It is xz-embedded, the public-domain decoder of the Linux kernel, built to a
12.5 KB wasm and inlined as base64. 20 KB minified, 9.4 KB gzipped. It is instantiated with
`WebAssembly.instantiate`, which the CSP's `'unsafe-eval'` allows. Its streaming API
(`new XzReadableStream(stream)`) fits the 8 MiB dictionary. **Not verified here:** running it on the fixture was not
possible in this session, so whether this build accepts CRC64 checks is open. core-2 checks it first.

## Plan
**Shape.** At a custom domain, a heavy container is loaded on its first need (as on the node URL, where the browser
fetches it on first need). The steps:
1. GET the container by its pinned instance id over a **dedicated socket** to `nodeHost()`, one container at a time.
2. Unpack it in memory.
3. Recompute its fingerprint and compare it with the pin compiled into the bundle. A mismatch is refused: nothing is
   turned into a URL and nothing runs.
4. Expose each file as a `blob:` URL for the page session.
Loaders ask `heavyAssets.ts` for URLs as today. Any failure (no socket, timeout, not found, mismatch, low-memory
device, no pin) marks that container unavailable with a reason, and TASK-123's behaviour applies (fail closed, feature
not offered, reason shown). The node URL and every other origin are unchanged: `ensureHeavy()` resolves `true` at
once and `heavyUrl()` keeps `heavyUrlFor()`.

**Reuse:**
- `nodeAddress.ts` `nodeHost()` and `atCustomDomain()`.
- `network.ts`'s socket URL and token: export its `wsUrl()` and a `pageAuthToken()` taken from `connect()`, with no
  behaviour change.
- `FreenetWsApi` for connect, Authenticate and send. Only `ws.onmessage` is replaced on the dedicated socket;
  `network.ts` already reaches `.ws`.
- `GetRequest` and `ContractKey.fromInstanceId`.
- `limit.ts` `limiter(1)`.
- `@noble/hashes/sha2.js` `sha256` (already bundled).
- `heavy.mjs`, shared by the scripts and the app.
- The existing fail-closed paths of TASK-123.

**Files** ([core] unless noted):
- `ui/package.json` + lock: add `xz-decompress` at exactly `0.2.3`. Only `webContainer.ts` imports it, and that module
  is imported dynamically, so it never reaches the main chunk.
- `ui/scripts/heavy.mjs` + `heavy.d.mts`: `fingerprintOf(files: Iterable<[string, Uint8Array]>): string`. It sorts by
  name, skips a root `index.html`, and hashes `name + "\0" + bytes` with noble sha256. This is the one definition,
  used by the split script (its local copy goes, values unchanged), the language script and the app.
- `ui/scripts/split-freenet-dist.mjs`: uses `fingerprintOf`. `app` mode also fails when a fingerprint of
  `freenet-assets.json` is missing from the built JS (a bundle built before the pins changed would refuse its own
  containers at a custom domain).
- `ui/scripts/fetch-translation-models.mjs`: after building `translation-models/<lang>/`, writes
  `langFingerprints[<lang>]` into `ui/freenet-assets.json` (with or without `--publish`).
- `ui/vite.config.ts`: `__RADICA_HEAVY_PINS__` = `{ assets, filter, litert, "lang-<code>": fingerprint }` from
  `fingerprints` and `langFingerprints`. A missing entry means that container is never loaded over the socket.
- `ui/src/network.ts`: export `wsUrl()` and `pageAuthToken()` (refactor only).
- `ui/src/webContainer.ts` (new, lazy chunk):
  - `unpackWebContainer(state: Uint8Array): Promise<Map<string, Uint8Array>>`: the format above. It checks both
    lengths against the buffer, xz-decodes, and parses the tar. It accepts type `0`/`\0` files and `5` directories
    and skips `.`. It throws on anything else (links, GNU `L` long names, pax), on names with `..` or a leading `/`,
    and on a truncated archive.
  - `verifiedFiles(state, fingerprint)`: the map when `fingerprintOf` matches, else throws `"files do not match this
    Radica version"`.
  - `fetchContainerState(instanceId, onProgress?)`: a new `FreenetWsApi(wsUrl(), handler, pageAuthToken())` with its
    own `ws.onmessage`. It sends one `GetRequest(fromInstanceId(id), false, false)` (the stdlib's own promise is
    caught and ignored). It reassembles `StreamChunk`s from `dataArray()` views (progress = chunks received / total),
    or takes a single `ContractResponse`. It resolves with `GetResponse.stateArray()` when the answer's instance id
    is the one asked. It rejects on `NotFound`, `Error`, close, or 120 s without a message. The socket is always
    closed at the end.
- `ui/src/heavyAssets.ts`:
  - Pins from `__RADICA_HEAVY_PINS__`, ids from `__RADICA_ASSET_KEYS__` / `__RADICA_LANG_KEYS__`. Container names:
    `assets`, `filter`, `litert`, `lang-<code>`.
  - `heavyAvailable(container?)`: off a custom domain, `true`. At a custom domain, `true` while that container (no
    argument: assets, filter and litert) has an id and a pin and has not failed. TASK-123 callers keep the no-argument
    form.
  - `heavyReason(container): string | null`: why it is unavailable.
  - `ensureHeavy(container): Promise<boolean>`: one load per page session, queued through `limiter(1)`. It refuses at
    once when `navigator.deviceMemory < 2`. It dynamically imports `webContainer.ts`, fetches, verifies, makes typed
    blobs (`.wasm` application/wasm, `.js` text/javascript, `.gif` image/gif, `.json`, else octet-stream) and keeps
    `container -> Map<rel, blob URL>`. The state and tar buffers are dropped after that. A failure is kept with its
    reason (no retry loop: a reload retries).
  - `heavyBlobUrl(container, rel)`.
  - `heavyUrl(path)`: at a custom domain, the blob URL when its container is loaded, else the path unchanged.
  - It dispatches `radica:heavy` on `globalThis` with `{ container, state: "loading" | "ready" | "failed", progress?,
    reason? }` (guarded where there is no `dispatchEvent`).
- `ui/src/moderation.ts` `getModerator()`: replaces TASK-123's `!heavyAvailable()` early return with `ensureHeavy`
  for `filter` and `litert` (false returns null: fail closed). At a custom domain:
  - the filter: `filterWasmResponse(heavyBlobUrl("filter", "moderation/filter/ModeratorWeb.gz.bin"))`;
  - `modelBaseUrl`: the model's blob URL + `#`;
  - LiteRT: `litertWasmDir` is the blob URL of the variant chosen with `supportsFeature("relaxedSimd")` (imported from
    `@litertjs/core`, already a dependency) + `#.js` (a full file path to LiteRT). `globalThis.Module = { locateFile:
    (f) => heavyBlobUrl("litert", "moderation/litert/" + f) }` is set just before `Moderator.load` (createWasmLib
    reads and clears it);
  - no `.catch(() => Moderator.load())` default download (Hugging Face, blocked by the CSP).
  Each trick gets a one-line `shortcut:` comment.
- `ui/src/translate.ts`:
  - `availableLangs()` at a custom domain: `en` plus each language with `heavyAvailable("lang-<l>")`, while
    `heavyAvailable("assets")` holds.
  - `translateText(text, from, to)` at a custom domain: first `ensureHeavy("assets")` and `ensureHeavy("lang-<l>")`
    for each of `from` and `to` that is not `en`. On failure it throws with `heavyReason`.
  - The translator is cached per set of loaded languages. When the set grows, the old one is `delete()`d and rebuilt
    (the registry is read in its constructor).
  - `loadRegistry()` at a custom domain reads `registry.json` and the model names from `heavyBlobUrl("lang-<l>", …)`
    of the loaded languages only.
  - The worker boot blob gets a fake absolute base (`https://radica-heavy.invalid/translate/`). Its `self.fetch` and
    `self.importScripts` wrappers map that base to `heavyBlobUrl("assets", "translate/<name>")`. The published
    radica-assets files stay unchanged, so there is no republish and no new fingerprint.
- [ui] `ui/src/main.ts`:
  - GIF button `heavyAvailable("assets")`.
  - `scannerOffMsg()` at a custom domain shows `heavyReason("filter") ?? heavyReason("litert")` instead of
    "not available yet".
  - A `radica:heavy` listener: while filter or litert is loading, the composer's existing scanning badge reads
    "Downloading image checks from Freenet… N%".
  - On `assets` ready, every `img` whose `src` attribute starts with `./gifs/` or `gifs/` gets `heavyUrl(src)`.
  - On a failure, re-render nothing else: the next render reads `heavyAvailable`.
- [ui] `ui/src/gifPicker.ts`: at a custom domain, the grid shows "Loading GIFs…" until `ensureHeavy("assets")`
  settles. It then renders with blob URLs, or shows the reason (pasting a GIF link still works).
- [ui] `ui/src/updates.ts`, `ui/index.html` `#guide-modal` (rewrite the custom-domain sentence in "Links to pages"),
  `docs/SELF-HOSTING.md` (custom-domain list: what now works there, what each visit downloads and about how much,
  GhostKey still unavailable, the stale-pin window after a container update, the `langFingerprints` step).

**Data shape / signed messages / wire format:** none of Radica's change. The plan reads fdev's existing web container
format; contracts, logs and signatures are untouched, so there is no `legacy.ts` entry. `ui/freenet-assets.json` gains
an optional `langFingerprints`. Older builds ignore it; a language without it is simply not offered at a custom domain.

**Trust:** the serving node is already trusted at a custom domain (it serves the app's code), and it checked the state's
signature against the contract's key. On top of that, nothing from the socket becomes a URL unless:
- the answer names the instance id compiled into the bundle, and
- the unpacked files hash to the compiled pin.
The socket goes only to `location.host` with the same token as the feed socket, and no other origin is contacted.
Bergamot also checks every model file against its registry hash (SRI). Blob URLs stay inside the frame's opaque origin.

**Feed priority:**
- A separate socket: the feed socket's gates, its outstanding-GET invariant and its 30 s timeouts are untouched.
- One container at a time, only on demand: never at page load.
- The socket is closed as soon as the container is in.

**Moderation (3 layers):** no new user content.
- Layer 1: the filter loaded this way is byte-identical to the node URL's (pinned fingerprint), so it gives the same
  verdicts. When it cannot be loaded or verified, `getModerator()` returns null, `analyzeImageFile` answers
  `unverified` and every upload gate fails closed, with the reason shown (unchanged paths). Remote fediverse pictures
  get checked again instead of staying hidden. Text checks are unchanged.
- Layers 2 and 3 (curator, WoT and AI holds, Report, Hide Author) are unchanged. Stock GIFs come from Radica's own
  pinned container.

**CONTEXT.md:** update **Heavy files at a custom domain** (now loaded over the socket, fallback as TASK-123); new
**Web container state**, **Heavy socket**, **Heavy pins**.

## Decisions (maintainer, 2026-12-17)
Option A: all five recommendations below accepted. Everything loads on first need (filter + litert, GIFs, translation
per language), with the same automatic triggers as the node URL, kept in memory for the page session.

## Open questions (resolved, see Decisions)
1. **No persistent cache (sandboxed frame).** Each visit at a custom domain downloads again what it uses: image checks
   about 35 MB (filter + litert), GIFs and translation engine about 8 to 12 MB, about 44 MB per language.
   *Recommendation:* accept it, keep everything in memory for the page session, load only on first need.
2. **Automatic triggers.** On the node URL the filter also loads when a reader sees a remote fediverse picture, a call
   frame or an incoming chat image. At a custom domain that means about 35 MB for a reader who posts nothing.
   *Recommendation:* the same as the node URL (simplest, and pictures are not hidden). The alternative (load only when
   the user attaches media) needs a flag on six callers.
3. **Translation at a custom domain** costs about 44 MB per non-English language per visit (88 MB for it to de).
   *Recommendation:* include it, on Translate only, with only the languages needed. core-5 and its tests can be dropped
   on their own if not wanted.
4. **Language pins.** The maintainer runs `node ui/scripts/fetch-translation-models.mjs <lang>` (no `--publish`) once
   for it, es, fr and de to record `langFingerprints`. If Mozilla's 0.3.3 registry changed since they were published,
   that language's fingerprint will not match and it stays off at a custom domain until it is republished.
   *Recommendation:* accept; the maintainer checks Translate at the domain once.
5. **Stale-pin window.** After `npm run freenet:<container>:update`, a custom domain refuses the new container until the
   app is republished (`npm run freenet:update`, which pins the new fingerprint). The node URL takes it at once.
   *Recommendation:* accept and document it; the usual publish order already ends with `freenet:update`.

## Tasks
- [x] [core] core-1: `ui/package.json`/lock: `xz-decompress` exactly `0.2.3`; `ui/scripts/heavy.mjs` + `heavy.d.mts`:
  `fingerprintOf(files)` (Plan); `split-freenet-dist.mjs` uses it (same values) and in `app` mode fails when a
  `freenet-assets.json` fingerprint is not in the built JS; `fetch-translation-models.mjs` writes
  `langFingerprints[<lang>]`; `ui/vite.config.ts` defines `__RADICA_HEAVY_PINS__`.
  > builder: `fingerprintOf` gives the same values as the old `node:crypto` function for all three containers of a fresh
  > `ui/dist` (assets and litert also equal the pins; filter differs from its pin here, as on HEAD: this machine's
  > build of the gzipped wasm is not the published one). The `app` check reads every non-heavy `.js` in `dist` for the
  > pins, `langFingerprints` included (as `radica-lang-<code>`). The language script hashes the whole
  > `translation-models/<lang>/` folder (what fdev publishes).
- [x] [core] core-2 (after: core-1): `ui/src/network.ts` exports `wsUrl()` and `pageAuthToken()` (no behaviour change);
  new `ui/src/webContainer.ts`: `unpackWebContainer`, `verifiedFiles`, `fetchContainerState` (Plan). First check
  `xz-decompress` on a real state: run the headless harness (own `RADICA_HARNESS_PORT`) and GET the Mock Viso container
  by its key. If CRC64 is refused, stop and write a `> fail:` note (a decoder decision is needed).
  > builder, decoder proof (passed): real states read from the harness store
  > (`radica-radio/.testnet-harness/testnet/node/data/db/local/db`: find the xz magic `FD 37 7A 58 5A 00`; the
  > metadata length (148) and archive length are the two u64 BE before it). The Mock Viso state is 34836 bytes
  > (`main.js`, `index.html`, `style.css`); an app state is 1577252 bytes (58 files). Both are xz check 4 (CRC64),
  > LZMA2 dictionary 8 MiB. `xz-decompress` 0.2.3 decodes both byte-identical to Python's `lzma`, refuses a changed
  > stored CRC64 (code 7), corrupt data (7) and a truncated stream (8, no hang). The production chunk
  > (`dist/assets/webContainer-*.js`) unpacks the app state in Node too (UMD interop checked). Running the harness was
  > not needed for this.
  > builder: `unpackWebContainer` also caps the unpacked tar at 64 MiB (xz bomb) and refuses `.` path segments and
  > trailing bytes after the archive. It ignores the POSIX `prefix` field (fdev writes GNU tar; anything else fails
  > the fingerprint). `verifiedFiles` drops the root `index.html`, which the fingerprint does not cover.
  > `fetchContainerState` was checked against a local `ws` server: a 1.5 MB state in 256 KiB chunks sent out of order, with progress, another
  > contract's answer ignored, token in the URL, socket closed; NotFound, Error and close reject.
  > for test-1: `webContainer.ts` imports `network.ts`, so a Node test needs the `?url` resolve hook (as
  > `networkSubscribe.test.ts`). `flatbuffers` is imported directly (the stdlib's dependency, as the tests do).
- [x] [core] core-3 (after: core-2): `ui/src/heavyAssets.ts`: `heavyAvailable(container?)`, `heavyReason`,
  `ensureHeavy`, `heavyBlobUrl`, `heavyUrl` at a custom domain, `radica:heavy` event, `limiter(1)`, the
  `deviceMemory` guard, lazy `import("./webContainer.ts")`.
  > builder: as the UI relies on: `progress` is a 0..1 fraction; `ensureHeavy` resolves false and never rejects.
  > `heavyReason` texts (short, lowercase, no period): "not published for this version of Radica" (no key), "no
  > fingerprint pinned in this version of Radica", "too little memory on this device" (`deviceMemory` < 2), else the
  > load's error: "files do not match this Radica version", "not found on the node", "connection closed", "no answer
  > from the node", or the node's error text. Deviation: the `deviceMemory` guard is also in
  > `heavyAvailable`/`heavyReason`, so a low-memory device is not offered what it would refuse. A refusal (no key, no
  > pin, low memory) emits no event. Exported type `HeavyContainer`, event detail type `HeavyEvent`.
  > for test-2: `heavyAssets.ts` reads `globalThis.__RADICA_ASSET_KEYS__` / `__RADICA_LANG_KEYS__` /
  > `__RADICA_HEAVY_PINS__` when it is imported, so a test sets them first. A resolve hook can stand in for
  > `./webContainer.ts`. Events reach a `globalThis.dispatchEvent` stub.
- [x] [core] core-4 (after: core-3): `ui/src/moderation.ts` `getModerator()` at a custom domain: `ensureHeavy`
  filter + litert, blob URLs for the filter wasm, model (`#`) and LiteRT (variant + `#.js`, `globalThis.Module.locateFile`),
  no default-download fallback there; null on any failure.
  > builder: `ensureHeavy` runs before the cached instance or promise, so a refusal is never cached as a null
  > moderator. Off a custom domain nothing changed. A file missing from a verified container throws, which gives null.
- [x] [core] core-5 (after: core-3): `ui/src/translate.ts` at a custom domain: `availableLangs()` from pins,
  `translateText` ensures assets + needed languages, translator rebuilt when the loaded set grows, `loadRegistry` from
  blob URLs, worker boot base mapping (Plan).
  > builder, deviation: there is no delete-and-rebuild. When the set of loaded languages grows, the backing's
  > `registry` promise is swapped for a new `loadRegistry()`. Bergamot 0.4.9 awaits `this.registry` on every model
  > lookup, so this keeps the worker and does not cancel a translation still running for another language.
  > `translateText` throws `Translation is not available here: <heavyReason>`. The worker boot's mapping runs in an
  > IIFE (a top-level `const` would clash with the engine scripts' names); it was checked in a `vm` worker stand-in.
- [x] [ui] ui-1 (after: core-3): `ui/src/main.ts`: GIF button `heavyAvailable("assets")`; `scannerOffMsg` with
  `heavyReason`; `radica:heavy` listener (composer badge progress while filter/litert load, swap `./gifs/` images on
  assets ready).
  > note (ui): assumes the `radica:heavy` detail `progress` is a 0..1 fraction. Also added: a capture-phase `error`
  > listener starts `ensureHeavy("assets")` when a `./gifs/` image fails at a custom domain (a stock GIF in a comment
  > is a first need, as on the node URL). The badge goes back to "Scanning on-device…" on filter/litert `ready`.
- [x] [ui] ui-2 (after: core-3): `ui/src/gifPicker.ts`: "Loading GIFs…" until `ensureHeavy("assets")` settles, then
  the grid, or the reason (link paste still works).
- [x] [ui] ui-3 (after: ui-1, ui-2, core-4, core-5): `ui/src/updates.ts` entry dated 2026-12-17 (pictures, videos,
  GIFs and Translate now work at a custom domain, downloaded from Freenet over the node's connection on first use each
  visit, refused if they do not match this version); `ui/index.html` `#guide-modal`: rewrite the custom-domain sentence
  in "Links to pages"; `docs/SELF-HOSTING.md` custom-domain section per the Plan.
- [x] [test] test-1 (after: core-2): capture the Mock Viso container's state from the harness as
  `ui/tests/fixtures/web-container-viso.bin` (~35 KB); `ui/tests/webContainer.test.ts`:
  - the fixture unpacks to `main.js`, `index.html`, `style.css`;
  - it refuses a truncated state, wrong lengths, a non-xz archive, a tar entry with `../`, an absolute name, a symlink
    or a `L` entry;
  - `verifiedFiles` throws on a wrong pin;
  - `fingerprintOf` equals a `node:crypto` reference built as the old split script did;
  - when `ui/dist` holds the litert files, their `fingerprintOf` equals `freenet-assets.json` `litert` (else skip).
  > tester: fixture cut read-only from `radica-radio/.testnet-harness/.../db` (34836 bytes; it decodes byte-identical to
  > Python's `lzma` + `tarfile`, sha256 per file in the test). Malformed states are built in the test without an xz
  > encoder (`tests/webContainerFixtures.ts`: GNU tar + xz of stored LZMA2 chunks, CRC32; checked against Python's lzma
  > and `xz -t`); an xz bomb fixture (`fixtures/xz-bomb-64mib.xz`, 9.9 KB of xz for 64 MiB + 512 bytes) comes from
  > Python's lzma. Refused, each with its message: truncated/padded state, every bad length (incl. 2^64-1), trailing
  > bytes, raw tar, gzip, zeros, truncated xz, flipped bytes in the real CRC64 stream, a stored chunk that no longer
  > matches its CRC32, the bomb (`archive too large`), `..`/`.`/empty/absolute segments (13 names), entry types
  > `1 2 3 4 6 7 L K x g S V M N`, a tar without end blocks, a size past the end, non-octal sizes. `verifiedFiles`:
  > wrong/empty/upper-case pin, an extra or changed file, refused; any root `index.html` verifies but is never handed
  > out, a nested one is pinned. `fetchContainerState` over a fake node (fake `WebSocket`, the stdlib's own flatbuffers):
  > one GET to `wss://<host>/v1/contract/command?authToken=…`, out-of-order chunks with progress 0.25..1, other
  > contracts' GetResponse/NotFound ignored (only those: idle timeout), and NotFound, Error, close, silence (idle),
  > empty state, 257/0 chunks, index past total, duplicate chunk, changing total, garbage stream all reject with the
  > socket closed. The dist LiteRT fingerprint equals its pin here (test ran, not skipped). 14 tests.
- [x] [test] test-2 (after: core-3, core-4, core-5): `ui/tests/heavyAssets.test.ts`:
  - off a custom domain, `ensureHeavy` is true and loads nothing, and `heavyUrl` is unchanged;
  - at a custom domain without pins, `heavyAvailable(c)` is false with a reason, `ensureHeavy` is false, `heavyUrl`
    returns the path.
  `ui/tests/moderation.test.ts`: `getModerator()` is null and `checkUploadImage` blocks when `ensureHeavy` fails.
  `ui/tests/translate.test.ts`: at a custom domain, a language needs both its key and its pin.
  > tester: `webContainerFixtures.ts` sets the build's keys and pins before `heavyAssets.ts` is imported, and a
  > resolve hook gives `pageSession(module)` (a fresh instance of every `src/` module, so per-session load state can be
  > tested again). `heavyAssets.test.ts` (+6): off a custom domain (node URL, gateway, dev, `radica.local`, Node; even
  > with `deviceMemory` 0.5) true at once, no socket, no event, no blob, `heavyUrl` = `heavyUrlFor`; no key / no pin /
  > a build without pins or keys: false with the reason, nothing loaded, `heavyUrl` = path; `deviceMemory` < 2 refused
  > and not kept; a pinned container: one GET for concurrent calls, events `loading 0, 1/3, 2/3, 1, ready`, typed blobs
  > (`image/gif`, `application/wasm`, `text/javascript`), root `index.html` not served, `heavyUrl` maps `./`, bare and
  > `/` paths; a mismatch: false, no blob created, reason kept, no retry; missing / closed / truncated / bomb: all
  > false, never a rejection, one socket at a time (`maxOpen` 1). `moderation.test.ts` (+1): filter swapped (LiteRT not
  > downloaded), LiteRT swapped, LiteRT missing: `getModerator()` null twice, `__radicaFilterWasm` never set,
  > `analyzeImageFile` unverified, `checkUploadImage` blocked. `translate.test.ts` (+1): `availableLangs()` =
  > `["en", "it"]` (es/de key only, fr pin only), `["en"]` on low memory; `translateText` throws `Translation is not
  > available here: <reason>` for unpinned, unpublished, mismatched languages and a missing engine container; no GET for
  > an unpinned language.
- [x] [test] test-3 (after: ui-3, test-1, test-2):
  - `npm test` and `npm run build`; the main chunk holds no `XzReadableStream`, a lazy chunk does, and the dist JS
    holds the three pins;
  - AGENTS checks (`updates.ts`, guide, `CHANGELOG.md`, `README.md` self-hosting line, `CONTEXT.md`); close the spec.
  - List the maintainer's live check at `https://radica.scobrudot.dev/`:
    - attach an image: the badge shows the download progress, then the scan, and the post goes through;
    - a fediverse picture is shown after its check;
    - the GIF picker works;
    - Translate it to en works;
    - DevTools shows no 404s and a second WebSocket that closes after each download.
  > tester (2026-12-17): `npm test` 1773/1773 pass (22 of them new); `npm run build` exit 0; Playwright smoke
  > (`npx playwright test`, CI's step) 76/76. Bundle: `XzReadableStream` (and the xz wasm) only in
  > `dist/assets/webContainer-*.js` (25 KB, 11.5 KB gzip), reached only through `import()` from the moderation chunk;
  > not in the entry `index-*.js` nor in any modulepreload of `dist/index.html`. The three pins are in the moderation
  > chunk. **CI pin check:** CI cannot fail on it: `.github/workflows` never runs `split-freenet-dist.mjs app` without
  > `--testnet` (nodejs.yml builds and tests; e2e runs `testnet.mjs`, which calls `app --testnet`, a branch before both
  > fingerprint checks). Locally `app` stops at the old `stale` check for radica-filter (gzip of the wasm differs on
  > this machine, as on HEAD), before the new check; `app --testnet` passes. The new check was run on a fake dist: pins
  > all present passes; one dropped (`radica-filter`) or a `langFingerprints` entry not built in (`radica-lang-it`)
  > fails with its message. AGENTS: `updates.ts` entry, `#guide-modal` "Links to pages", `CONTEXT.md` (3 new terms, 1
  > updated), `docs/SELF-HOSTING.md` done by ui/builder; `CHANGELOG.md` (5.10.0) and the `README.md` self-hosting line
  > written by the tester. Moderation: no new user content; layer 1 fail-closed proven above, layers 2/3 unchanged.
  > Headless Chromium (own http server, sandboxed frame without `allow-same-origin`, the node's CSP): a script from
  > `<blob>#.js`, `fetch(<blob>#/moderator.tflite)`, wasm from a blob, SRI on a blob URL (a wrong hash refused) and a
  > blob worker whose `fetch`/`importScripts` map the fake base to the page's blob URLs all work; the real LiteRT 2.5.3
  > runtime from `dist` loads from blob URLs with `Module.locateFile` (asked for `litert_wasm_internal.wasm`, `Module`
  > cleared after). Not run: the desktop harness (`nix develop .#e2e` fails: flake inputs unreachable from this session)
  > and the harness would not cover a custom domain anyway.
  > Still for the maintainer at the domain (not reproducible here): the real CSP of the custom domain, the full Moderator
  > (filter wasm + model) and Bergamot worker in Chrome, Firefox and Safari, and the language pins: `npm run
  > freenet:lang -- <code>` for it, es, fr, de, commit `langFingerprints`, `npm run freenet:update`, then Translate
  > it to en. Expect 404s for `./gifs/*` in a comment until radica-assets is in (that failed load is what starts its
  > download, ui-1 note); any other 404 is a bug.
