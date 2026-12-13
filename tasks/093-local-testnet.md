# TASK-093: a seeded local Radica testnet, and `nix run .#desktop-testnet`

## Context & Goal
There is no way to try a user-built Radica against Freenet data without publishing it to the real network. The desktop
app loads the published contract (`apps/desktop/src/web.rs` `RADICA_WEB_URL`, `RADICA_KEY`); its offline mode shows the
bundled build but has no feeds. Nothing in the repo starts a local Freenet node or puts test data in one.

Available on this machine (2026-12-13): `freenet` 0.2.177 with `freenet local` (`--ws-api-port`, `--data-dir`,
`--config-dir`, `--log-dir`, `--disable-auto-update`), `fdev` 0.3.339 (`--node-url`, `--config-dir`;
`fdev website init <name>`, `fdev website publish --key <name> <dir>`). The user's real node runs on 127.0.0.1:7509.
The terminal chat (`ui/cli/node-bridge.ts`, `chat.ts`, `feed.ts`) already runs Radica's client code in Node.

Goal (maintainer request, 2026-12-13): one command, `nix run .#desktop-testnet`, that brings up an isolated local
Freenet node, publishes the checkout's Radica to it, seeds it with test data, and opens the desktop app on it, without
touching the user's real node, identity or data.

## Requirements
1. **Testnet node**: `freenet local` on WS API port **7510** (loopback), all state in `<checkout>/.testnet/` (gitignored):
   data, config, logs, fdev keys, seed marker. Persistent across runs; a fresh start on request (`--fresh` /
   `RADICA_TESTNET_FRESH=1`) wipes it. Auto-update off. Stopped when the run ends (Ctrl-C, app closed, failure).
   `freenet`/`fdev` come from `PATH` (overridable with `FREENET_BIN` / `FDEV_BIN`); missing → fail loudly with the
   install hint, no silent fallback.
2. **Publish**: build `ui/dist` and publish the app container (same split as `freenet:publish`, `split-freenet-dist.mjs
   app`; heavy optional containers are not needed) under a testnet-only fdev key in `.testnet/`, to the 7510 node.
   Re-runs update it (`fdev website update`). The resulting contract URL is what the app opens.
3. **Seed** (idempotent, skipped when already seeded unless fresh): a Node script reusing Radica's client code (as the
   terminal chat does) against the 7510 node: several personas with names/bios, posts (some with replies and reactions),
   follows between them, a community with a post. Deterministic test identities (fixed seeds in the script) so runs are
   reproducible. Needs the Node client to target a node other than 7509 (an env var such as `RADICA_NODE=127.0.0.1:7510`,
   honoured by `network.ts` / `delegate.ts` when there is no `location`, i.e. Node only). Print a short summary.
4. **Desktop override**: env `RADICA_WEB_URL` (only `http://127.0.0.1:<port>/v1/contract/web/<key>/` or `localhost`,
   anything else refused with an error) makes the app open that contract instead of the published one. Then:
   - the node probe, Radica-origin checks (`is_radica_url`, nav allowlist, IPC gates, the native bridge's URL regex) use
     that origin/key;
   - the app never installs, starts or updates the system Freenet node (the testnet node is the script's);
   - the webview profile and the native storage blob are separate from the normal ones (e.g. a `-testnet` suffix), so the
     real identity and data are never read or written;
   - the window title says it is the testnet.
   Without the env var, behaviour is unchanged.
5. **Runner**: a cross-platform Node script (no shell-specific code) that does 1–4 in order, then runs the desktop app
   (`cargo run -p radica-desktop`) with `RADICA_WEB_URL` set, and tears the node down after. Also an npm script
   (`npm run testnet` / `npm run app:testnet`) so it works without Nix.
6. **Flake**: `apps.desktop-testnet` in `flake.nix`, like `apps.desktop` (dev shell, `ui/node_modules` installed first),
   running the runner.
7. **Docs**: README (development section: testnet), `CONTEXT.md` (testnet terms, `RADICA_WEB_URL`, `RADICA_NODE`),
   `CHANGELOG.md`. Developer-only: no `updates.ts` / `#guide-modal` entry (no user-facing capability).
8. **Tests**: Rust unit tests for the `RADICA_WEB_URL` parser and the derived origin checks; `ui/tests/` for the node
   address override and any pure runner/seed helpers; `cargo test -p radica-desktop`, `npm test`, `npm run build`.
   A real end-to-end run (node up, publish, seed, app opens on it) by the tester if `freenet`/`fdev` work here.

9. **Mock Viso** (maintainer request, 2026-12-13): auth must be testable on the testnet without the real Viso.
   - A small static web container, published to the testnet node next to Radica, that speaks Viso's sign-in handoff as
     Radica expects it (`ui/src/whoiam.ts` `startSignIn`/`finishSignIn`): reads `connect=v1`, `challenge`, `return`,
     `base`, `key=v1`/`epk`/`kek`; lets the tester pick one of the seeded test personas or **Deny**; answers with `pk`,
     `challenge`, `ts`, `sig` (`connectMessage`, shared/protocol.js) and the app key sealed as `visoSeal.ts` opens it
     (v2 hybrid, with the legacy v1 path only if cheap). The persona seeds are the seed script's deterministic ones.
   - PoH and persona profiles: a **test PoH issuer** (RSA-PSS SHA-384, salt 48, as `verifyVisoPoh` checks; its key is
     generated per testnet and kept in `.testnet/`) attests some test personas, so `🛡️ Verified Human` badges, lifted
     PoW limits and Greenhouse voting can be tried. Where the attestation lives depends on what Radica reads (the
     persona's Viso identity contract needs `identity_contract.wasm`, not in this repo; Radica's own stored PoH records
     may do): the architect decides and says what is not covered.
   - The testnet build of Radica points its Viso URL at the mock (whoiam.ts `VISO_KEY` default) and trusts the test
     issuer, via **build-time** settings used only by the runner. A normal build contains neither the mock key nor the
     test issuer (a test checks this). The desktop override accepts the mock's contract as an allowed navigation in
     testnet mode only.

10. **`desktop-testnet-b`** (maintainer request, confirmed 2026-12-13): a second desktop app, signed in as another user on the same
    testnet, so calls and messages between two people can be tested on one machine.
   - `nix run .#desktop-testnet-b` / `npm run app:testnet-b` attaches to a testnet already started by `desktop-testnet` / `npm run testnet`
     (same port, same `.testnet/`). It starts no node, never publishes or seeds, and never stops the node on exit. With no testnet running it
     fails loudly: "start `nix run .#desktop-testnet` first".
   - Its own profile (`.testnet/desktop-b` via `RADICA_PROFILE_DIR`) and title "Radica (testnet B)", so it signs in as a different persona
     through the Mock Viso. LAN mesh off, as in testnet mode.
   - Two radica-desktop processes must be able to run at once (single-instance lock, rtc-node state dir and binary, mesh port, webview data
     dir checked); each app has its own rtc-node state dir (identity), or libp2p calls between A and B cannot work.

No user-generated content is created by users in a new UI (seed data goes through the normal client, which applies its
own checks), so the moderation layers are unchanged.

## Status
🟢 DONE (2026-12-13)

## Reality check (2026-12-13)
Checked against the code on `feat/testnet` (on top of TASK-092) and against the installed `freenet` 0.2.177 / `fdev` 0.3.339.
Nothing here has shipped yet: no `.testnet`, no override in `web.rs`, no `RADICA_*` node override in `ui/src`. The requirements
are all feasible; five facts change *how* they are built (none is a product decision):

1. **fdev ignores `--config-dir` for website keys.** `fdev website init/publish/update/list` read
   `dirs::config_dir()/freenet/website-keys/<name>.toml` (source `crates/fdev/src/website.rs` `keys_dir()`, unchanged
   0.3.332 → 0.3.336; probed on 0.3.339 in a scratch dir: `--config-dir` and `CONFIG_DIR` are ignored, `XDG_CONFIG_HOME`
   is honoured). So the runner never calls `fdev website init`: it makes the ed25519 key itself (same TOML,
   `[keys] signing_key/verifying_key` hex) in `.testnet/keys/` and points fdev at a copy by environment: Linux/BSD
   `XDG_CONFIG_HOME=.testnet/fdev`, macOS `HOME=.testnet/fdev-home` (`dirs` reads `$HOME` there). **Windows** has no
   override (`dirs` asks the Known Folder API): there the two key files go into the user's
   `%APPDATA%\freenet\website-keys\` under names unique to the checkout (`radica-testnet-<hash8>`,
   `radica-viso-mock-<hash8>`), never overwriting another file. That is the one piece of testnet state outside
   `.testnet/`, and the runner says so when it writes it.
2. **fdev prints the wrong URL.** `publish`/`update` print `Publishing website as contract <KEY> (version <N>)` and then
   a hard-coded `URL: http://127.0.0.1:7509/...`, whatever `--port`. The runner takes the key from the first line (and
   knows it in advance from `fdev website list`, which prints `<name>  <key>`) and builds the 7510 URL itself.
   `website update` is `publish` (the node turns a PUT on an existing contract into an update); its version is unix
   seconds and must grow, so a second publish within the same second fails ("must be higher than current version"):
   the runner waits 1.1 s and retries once. Verified: a probe site published with `fdev --port 7510 website publish`
   to a scratch `freenet local` and was served at `http://127.0.0.1:7510/v1/contract/web/<key>/` (200).
3. **`freenet local` is safe next to the real node.** Probed with scratch dirs: it answers `/v1/version` within ~1 s,
   binds only the API port (127.0.0.1 + [::1]), no network port (no clash with the real node's UDP 31337), accepts
   `Host: 127.0.0.1:7510` and `localhost:7510`, keeps its KEK in the file backend inside `--data-dir`
   (`data/secrets/local/node_kek`), and stops on SIGTERM. `FREENET_TELEMETRY_ENABLED=false` turns telemetry off on every
   release. Several flags also have env twins (`MODE`, `WS_API_PORT`, `DATA_DIR`, `CONFIG_DIR`, `LOG_DIR`), and fdev
   reads `WS_API_PORT` / `FREENET_NODE_URL` too: the runner passes every value as a flag and removes those variables
   from the children's environment.
4. **The seed must also use the testnet app path, not only the node address.** `whoiam.ts` `appPath()` is part of
   every contract's parameters (`crypto.ts` log messages, `network.ts:92`, supporter, polls). In a page on the testnet
   it is `/v1/contract/web/<testnet key>/`; in Node (no `location`) it is the published `RADICA_APP_PATH`. A seed that
   only overrides the node address would write to contracts the testnet app never reads. So Node takes one
   variable, **`RADICA_WEB_URL`** (the same contract URL the desktop gets), and derives from it both the node address
   (`network.ts` `wsUrl`, `delegate.ts` `wsEndpoint`) and the app path (`appPath`). This replaces the spec's suggested
   `RADICA_NODE`; one variable cannot get the two out of step.
5. **Heavy containers and the published-fingerprint check.** `split-freenet-dist.mjs app` refuses to run when the
   heavy containers' fingerprints differ from `ui/freenet-assets.json` (a real-network check). The testnet build
   skips that check (new `--testnet` flag) and is written outside `ui/dist` (to `.testnet/build/`), so neither
   `freenet:publish` nor the desktop's bundled offline UI (`apps/desktop/build.rs` embeds `ui/dist`) can ever pick
   up a testnet build. The heavy containers are not on the testnet: stock GIFs, translation and the image filter's
   model do not load there (see "Not covered").

Mock Viso (requirement 9), checked against `whoiam.ts`, `visoSeal.ts`, `viso.ts`, `storage.ts`, `main.ts`:
- Viso's answer is a navigation to `<return>?pk=<persona>&challenge=<c'>&ts=<ms>&sig=<hex>#esk=<sealed>`, or
  `<return>?viso=denied`. With `key=v1`, `c'` is `wd1.<pub of the handed app key>.<epk>` (`finishSignIn` checks the
  handed key's public key against the challenge's middle part and only the nonce against the pending one), `sig` is
  ed25519 by the persona over `connectMessage(pk, base, c', ts)`, and `esk` is `visoSeal.openEsk`'s format (v2 hybrid
  when `kek` is sent, v1 X25519 otherwise). `ts` must be within 10 min (`LINK_MAX_AGE_MS`).
- `startSignIn` accepts a Viso on `location.host`, so a mock on the same testnet node passes. `officialViso()` builds
  the URL from `VISO_KEY` and the page's host, so overriding `VISO_KEY` in the testnet build is enough for the
  Identity panel's default (and the ecosystem launcher's Viso entry).
- PoH: contracts never check PoH. Radica reads it in two ways: (a) its own public `"poh"` log
  (`freenet.pohProofs()` → `verifiedPohs` / `verifiedPohBadgesByAuthor`, used by WoT tiers, Greenhouse sprouts,
  badges, the supporter wall), and (b) the persona's Viso identity contract (`visoPoh`, `visoPohResolved`: the
  **Verify with Viso** button), which needs Viso's `identity_contract.wasm`, not in this repo. Decision: the mock
  covers (a) only. The seed appends real `PohAttestationV1` entries to the testnet `"poh"` log for the attested
  personas, signed RSA-PSS SHA-384 / salt 48 by a per-testnet issuer key, and the testnet build trusts that issuer.
  Every verifier takes `issuers = VISO_POH_ISSUERS` by default and the list sits between sync markers
  (`// BEGIN/END VISO_POH_ISSUERS`, synced from Viso by a script), so the markers stay untouched and a new
  `POH_ISSUERS` (Viso's plus the testnet's, empty in a normal build) becomes the default.

**Not covered by the testnet** (said in the README): the Viso identity contract (Verify with Viso, Viso profile and
ghostkey slots, `ante`, `DelegationProofV1` flows), the heavy containers (GIFs, translation, image-filter model; the
on-device text checks still run), Viso's real UI and key derivation (the mock's app key is its own deterministic
derivation), other companion apps (Delta, Orto, FreeTunes, Freenames still point at 7509), and calls between two
testnet users on one machine. Real network propagation is not covered either: `freenet local` is a single node.

## Plan

### Env vars and files (contract between the runner, Node, the desktop and the build)
| Name | Read by | Value / rule |
|---|---|---|
| `RADICA_WEB_URL` | desktop (`target.rs`), Node client (`ui/src/nodeAddress.ts`) | `http://127.0.0.1:<port>/v1/contract/web/<key>/` or `http://localhost:<port>/...`; port 1–65535 explicit; key base58 (`[1-9A-HJ-NP-Za-km-z]{32,64}`); trailing `/` optional (normalised to present); no userinfo, query, fragment, other path, https or other host. Anything else: desktop prints `Radica: RADICA_WEB_URL must be http://127.0.0.1:<port>/v1/contract/web/<key>/ (got …)` and exits 2; Node throws the same text from `nodeOverride()`. Node reads it only when `globalThis.location` is undefined. |
| `RADICA_TESTNET_VISO_URL` | desktop | Same format and same host:port as `RADICA_WEB_URL`, else refused like it. Ignored without `RADICA_WEB_URL`. Adds that contract to the nav allowlist. |
| `RADICA_PROFILE_DIR` | desktop | Absolute path; ignored without `RADICA_WEB_URL`. Root for the webview profiles, storage blob, rtc-node state and grants in override mode. Without it, override mode uses the normal data dir with a `-testnet` suffix. |
| `RADICA_TESTNET_CONFIG` | `ui/vite.config.ts` (via `ui/scripts/testnet-define.mjs`) | Path to `.testnet/build/config.json`. Unset: `__RADICA_TESTNET__` is `null`. |
| `RADICA_NO_MESH=1` | `ui/cli/node-bridge.ts` | Do not bind UDP 47509 (the seed must not broadcast on the LAN). |
| `RADICA_TESTNET_POH_KEY` | seed | Path to `.testnet/keys/poh-issuer.json`. |
| `RADICA_TESTNET_FRESH=1`, `RADICA_TESTNET_PORT` (default 7510; 7509 refused), `FREENET_BIN`, `FDEV_BIN` | runner | |

Build config (`.testnet/build/config.json`, also the `__RADICA_TESTNET__` value):
`{ "marker": "radica-testnet-build", "visoKey": "<mock key>", "pohIssuers": [{ "keyId": "google:verified:testnet", "provider": "google", "tier": "verified", "epoch": "testnet", "spkiDerHex": "<hex>" }] }`
(`provider`/`tier` reuse Google's so badges render as they do for real ones; `keyId` is what makes it distinct).

`.testnet/` layout (gitignored, `/.testnet/`): `node/{data,config,logs,freenet.out}`, `node.pid`, `keys/{radica.toml,viso-mock.toml,poh-issuer.json}` (0600),
`fdev/` or `fdev-home/` (fdev's view of the keys), `build/{config.json,radica-dist/,seed.mjs}`, `web/{radica/,viso-mock/}`,
`published.json` (`{ name: { key, version } }`), `seed/{<persona>/ (RADICA_HOME), seeded.json}`, `desktop/` (`RADICA_PROFILE_DIR`).

### Desktop override (`apps/desktop/src/target.rs` new, `web.rs`, `host.rs`, `lib.rs`)
- `target.rs` (pure, unit-tested): `pub struct WebTarget { url, host_port, key, testnet: bool, viso_key: Option<String>, profile_dir: Option<PathBuf> }`;
  `WebTarget::published()` (today's constants: 7509, `RADICA_KEY`, Viso `VISO_KEY` on 7509); `parse_web_url(&str) -> Result<(host_port, key), String>`;
  `from_vars(web: Option<&str>, viso: Option<&str>, profile: Option<&str>) -> Result<WebTarget, String>` (`from_env()` wraps it);
  `version_url()`; `is_contract_prefix(url, key)` (both `127.0.0.1` and `localhost` on the target's port; same `/ ? #` boundary rule as today);
  `is_radica_url(url)` (own key, or `BUNDLED_ORIGIN`, passed in); `is_allowed_nav(url)` (Radica, the Viso key on that port, `about:blank`, `data:text/html`);
  `storage_regex()` (the JS regex in `native_storage_script`, built from the escaped host/port/key, then `BUNDLED_ORIGIN`s as today);
  `suffix()` (`""` / `"-testnet"`); `title(base)` (`"Radica"` → `"Radica (testnet)"`); `data_root(default)` (profile dir or default).
- `web.rs`: one `static TARGET: OnceLock<WebTarget>` set first thing in `run_with_mode` (`from_env()`, error → stderr, exit 2). `is_radica_url`,
  `is_allowed_nav`, `native_storage_script`, `storage_path`, `node_dirs`, `grants_path`, the two `WebContext` dirs, `Ui::Open`'s `load_url`, the window
  and loading-page titles and `open_call_window`'s title read it. Names in override mode: `<webview_dir_name><suffix>` (+ `-call`, `-p2p`),
  `storage<suffix>.json`, `rtc-node-grants<suffix>.json`, all under `data_root`. The rtc-node binary stays shared. No offline button in override mode.
  Without the env vars every value equals today's (tests pin this).
- `bring_up`: override mode never installs or starts anything: probe `version_url()` once a second; `Running` → open; `Outdated` → today's error;
  anything else for 30 s → `Failed("No testnet node answers at 127.0.0.1:<port>. Start it with `npm run testnet`, then try again.")`. Pure step
  function `unmanaged_step(probe, waited) -> Step { Open, Wait, Fail(String) }`, tested.
- `host.rs`: `DesktopHost` keeps a `version_url: String`; `new()` uses today's `VERSION_URL`, new `at(url)`; `ask_node` reads the field.

### UI client (`ui/src/nodeAddress.ts` new, `network.ts`, `delegate.ts`, `whoiam.ts`)
- `nodeAddress.ts`: `parseWebUrl(s) -> { host: "127.0.0.1:7510", appPath: "/v1/contract/web/<key>/" }` (throws on anything else, same rule as Rust);
  `nodeOverride()` → `null` when `location` exists or the env var is unset, read through `(globalThis as any).process?.env?.RADICA_WEB_URL` (no
  `process` in pages; Vite does not replace it).
- `network.ts` `wsUrl()` / `delegate.ts` `wsEndpoint()`: off-node host = `nodeOverride()?.host ?? "127.0.0.1:7509"`. `whoiam.ts` `appPath()`: Node
  branch returns `nodeOverride()?.appPath ?? RADICA_APP_PATH` (the `radica:` / `radica.local*` bundled branch is unchanged).
- `cli/node-bridge.ts`: `RADICA_NO_MESH=1` skips the UDP socket (`lanMeshUp()` false). `cli/chat.ts` "No Freenet node at …" names the override host.

### Testnet build settings (`ui/src/testnetConfig.ts` new, `ui/scripts/testnet-define.mjs` new, `vite.config.ts`, `whoiam.ts`, `viso.ts`)
- `testnet-define.mjs`: `testnetDefine(env, readFile) -> string` (JSON text for `define`): `"null"` when `RADICA_TESTNET_CONFIG` is unset; else reads,
  validates (marker exact, `visoKey` base58, each issuer's fields non-empty, `spkiDerHex` hex) and returns it; invalid → throws (build fails).
  `vite.config.ts` adds `__RADICA_TESTNET__: testnetDefine(process.env, fs.readFileSync)` to `define`.
- `testnetConfig.ts`: `declare const __RADICA_TESTNET__`; `export const TESTNET = typeof __RADICA_TESTNET__ === "object" ? __RADICA_TESTNET__ : null`
  (also `null` under `node --test`, where the define does not exist).
- `whoiam.ts`: `VISO_KEY = TESTNET?.visoKey ?? "GzHy…"` (one place; `WHOIAM_KEY`, `officialViso`, ecosystem follow).
- `viso.ts`: after `// END VISO_POH_ISSUERS`, `export const POH_ISSUERS = [...VISO_POH_ISSUERS, ...(TESTNET?.pohIssuers ?? [])]`; the default of every
  `issuers` parameter in `viso.ts` becomes `POH_ISSUERS`. No caller passes issuers today; none changes.
- Normal builds: the define is `null`, so the mock key, the issuer key and the marker string never enter `ui/dist`.
  `ui/scripts/check-no-testnet.mjs <dir>` fails if any file under `<dir>` contains `radica-testnet-build` or a `.testnet/build/config.json`'s
  `visoKey`/`spkiDerHex` when that file exists. The tester runs it on `ui/dist` after `npm run build`.

### Personas and seed (`ui/testnet/`, new; bundled by `ui/testnet/build.mjs`)
- `personas.ts` (data + pure helpers, shared by the seed and the mock): `SEED_VERSION = 1`; `PERSONAS`: `alice` (PoH), `bob` (PoH), `carol`, `dave`
  (newcomer, no PoH); each `{ id, name, bio, seed }` with `seed = sha256hex("radica-testnet-persona:" + id)` computed by `personaSeed(id)` (fixed,
  reproducible); `COMMUNITY = { slug: "testnet_lounge", name: "Testnet Lounge", description, creator: "alice", members: ["bob","carol"] }`;
  `ACTIONS`: posts (2 per persona, keys `alice-1`…; `bob-2` in the community), follows (alice↔bob, carol→alice, carol→bob, dave→alice),
  comments (bob and carol on `alice-1`, alice on `bob-1`), likes (bob, carol, dave on `alice-1`; carol on `bob-1`). Captions avoid personal data
  (`personalDataIn` must find nothing: a test checks) and bad words.
- `seedPlan.ts` (pure): `phase1(personaId)` (profile, hello, own posts, PoH entry if attested, community if creator) and `phase2(personaId, postIds)`
  (follows, join, community post, comments, likes), each returning a list of typed actions; `validatePersonas()` (unique ids, refs resolve).
- `poh.ts`: `pohAttestation(keyId, pkHex, randomizer32, signFn) -> Uint8Array` (CBOR `{ version: 1, key_id, msg_randomizer, sig }` with `cbor.ts`
  `cborEncode`, signing `msg_randomizer || pohMsg(keyId, pk)`); `nodeRsaPssSigner(pkcs8Pem)` (node:crypto `sign("sha384", …, { padding:
  RSA_PKCS1_PSS_PADDING, saltLength: 48 })`). Round trip against `viso.ts` `verifyVisoPoh(att, pk, [issuer])` in tests.
- `seed.ts` (entry; first import `../cli/node-bridge.ts`):
  - no `--persona`: orchestrator. Spawns itself (`process.execPath`, no shell) per persona for phase 1, collects each child's last stdout line
    (`{"posts": {"alice-1": "<id>"}, "community": "c_testnet_lounge"}`), then phase 2 with `--posts <json file>`, then one `--verify` child (dave)
    that refreshes every persona's feed and the community and checks counts. Each child gets `RADICA_HOME=.testnet/seed/<id>`, `RADICA_NO_MESH=1`,
    the caller's `RADICA_WEB_URL`; 10 min timeout each. On success writes `seed/seeded.json` `{ seedVersion, radicaKey, at, counts }` and prints
    a summary (personas with names and short keys, posts, comments, likes, follows, community, which personas are PoH-attested). Any failure: exit 1
    naming the child and its `chat.log`; no marker.
  - `--persona <id> --phase 1|2`: set `radica_ed25519_seed` in `safeStorage`, `getIdentity()`, `freenet.setIdentity`, `freenet.connect()` must return
    true (else fail with `freenet.connectError`), `refresh(own, true)`; every action is skipped when already present (post with the same caption in
    my feed, follow listed, like by me, comment by me with the same text, community exists, PoH entry by me), so a re-run after a partial failure adds
    nothing twice; posts and comments use `solvePoW` as `chat.ts` does; likes and comments first `refresh(author, true)`. Before exit, wait until
    `hasUnsentLog(name)` is false for every log written (60 s cap) and the feed save resolved, then `shutdown()`.
- `build.mjs <testnetDir>`: esbuild (as `cli/build.mjs`: node22 ESM, wasm as data URLs) → `<dir>/build/seed.mjs`; esbuild browser ESM →
  `<dir>/web/viso-mock/main.js`, plus copies of `ui/testnet/viso-mock/index.html` and `style.css`.

### Mock Viso (`ui/testnet/viso-mock/`)
- `handoff.ts` (pure, core): `parseRequest(search) -> { challenge, epk?, kek?, ret, base } | Error` (requires `connect=v1`, `challenge` matching
  `^wd1\.[0-9a-f]{64}\.[0-9a-f]+$`, `return` and `base` http URLs on the same host:port as the mock; with `key=v1`, `epk` = the challenge nonce);
  `mockAppKey(personaSeed, retPath) = sha256("radica-testnet-viso-mock/app-key/v1|" + seed + "|" + retPath)`;
  `answer(req, persona, now) -> url`: with `epk`, `c' = wd1.<pub(appKey)>.<epk>` and `#esk=` sealed; without, `c' = challenge`, no esk;
  signs `connectMessage(pk, base, c', ts)` (`base` as given when its path equals `return`'s path, else `return`, as Viso does); `denied(req) -> url`.
- `seal.ts` (core): `sealEsk(appKeyHex, epkHex, kekB64u?, challenge) -> string`, the inverse of `visoSeal.openEsk` (v2 X25519 + ML-KEM-768 encapsulate,
  same HKDF salt/info and AAD, zero IV; v1 when no `kek`), using `@noble/curves` / `@noble/post-quantum` already in the deps.
- `main.ts` (core): reads `location.search`, renders a button per persona (`PERSONAS` names, short keys, "PoH" mark) into `#personas`, wires
  `#deny`, shows request errors in `#error`; navigates like `whoiam.ts` `goTo` (shell `postMessage({ __freenet_shell__: true, type: "navigate", href })`
  when framed, else `location.href`). No inline script (the shell's CSP).
- `index.html` + `style.css` (ui): title "Mock Viso (testnet)", a visible "Testnet only" notice, `<ul id="personas">`, `<button id="deny">`,
  `<p id="error" hidden>`, `<script type="module" src="./main.js">`.

### Runner (`ui/scripts/testnet.mjs`, helpers in `ui/scripts/testnet-lib.mjs`)
Node ≥ 22, ESM, `path.join` everywhere, `spawn(cmd, args, { shell: false, windowsHide: true })` only; npm/vite run as
`process.execPath ui/node_modules/vite/bin/vite.js` (a `.cmd` cannot be spawned without a shell on Windows).
Options: `--fresh`, `--no-app` (node + publish + seed, then wait for Ctrl-C, printing both URLs), `--messenger` (`--bin radica-messenger`).
Steps, in order:
1. Resolve `root` (two levels above the script), `T = root/.testnet`, options (`parseOptions(argv, env)`), port (≠ 7509).
2. Tools: `FREENET_BIN`/`FDEV_BIN` or `freenet`/`fdev`, each run with `--version`; ENOENT or nonzero → exit 1:
   `freenet not found (PATH or FREENET_BIN). Install it: https://freenet.org/quickstart/` / `fdev not found (PATH or FDEV_BIN). Install it: cargo install fdev`.
3. Port free: GET `http://127.0.0.1:<port>/v1/version` (2 s). Anything answers → exit 1 naming the port and, if `node.pid` exists, that pid
   ("a testnet node left from an earlier run?"); never kill it.
4. Fresh: `fs.rmSync(T, { recursive, force })` (and on Windows the two `%APPDATA%` key files of this checkout). Create the layout.
5. Keys (only when missing): two ed25519 keys (node:crypto, raw 32-byte seed/public as hex, fdev TOML), the RSA-2048 issuer (`poh-issuer.json`
   with `pkcs8Pem` and the public issuer fields). Install the fdev view (`fdevEnv(platform, T, env)` / `fdevKeyTargets(platform, T, env, root)`),
   then `fdev website list` → both contract keys (`parseFdevList`).
6. Write `build/config.json`; build Radica: vite `build --outDir T/build/radica-dist --emptyOutDir` (cwd `ui`, env `RADICA_TESTNET_CONFIG`);
   `split-freenet-dist.mjs app --testnet --dist T/build/radica-dist --out T/web/radica`; `ui/testnet/build.mjs T`.
7. Node: spawn `freenet local --ws-api-address 127.0.0.1 --ws-api-port <port> --data-dir … --config-dir … --log-dir … --disable-auto-update`,
   env without `MODE WS_API_PORT DATA_DIR CONFIG_DIR LOG_DIR FREENET_NODE_URL`, plus `FREENET_TELEMETRY_ENABLED=false`; stdout+stderr appended to
   `node/freenet.out`; write `node.pid`. Poll `/v1/version` every 250 ms for 60 s; child exits first or timeout → print the last 20 lines of
   `freenet.out`, fail.
8. Publish mock then Radica: `fdev --port <port> website publish|update --key <name> <dir> --timeout 120` (`update` once `published.json` has the
   name), fdev env from step 5; `parsePublishOutput` must yield the listed key; "must be higher than current version" → wait 1.1 s, retry once.
   Update `published.json`; GET the Radica URL must be 200.
9. Seed unless `seed/seeded.json` has `seedVersion === SEED_VERSION` and `radicaKey` equal to the published key (and not fresh): run
   `node T/build/seed.mjs` with `RADICA_WEB_URL`, `RADICA_TESTNET_POH_KEY`, `RADICA_NO_MESH=1`, `--out T/seed`; nonzero → fail
   ("seeding failed: see …chat.log; re-run (idempotent) or --fresh"). Skipped → print "already seeded" and the marker's counts.
10. App unless `--no-app`: `cargo run --manifest-path apps/Cargo.toml -p radica-desktop [--bin radica-messenger]`, stdio inherited, env
    `RADICA_WEB_URL`, `RADICA_TESTNET_VISO_URL`, `RADICA_PROFILE_DIR=T/desktop`. Wait for it.
Cleanup (`cleanup()` runs once, from: app exit, `SIGINT`/`SIGTERM`/`SIGHUP`, any step error, `uncaughtException`): kill the app child if alive;
`node.kill()` (SIGTERM; TerminateProcess on Windows), wait ≤ 10 s, then `kill("SIGKILL")`; remove `node.pid`. Exit code: the app's (0 on a normal
close), 130 after Ctrl-C, 1 on any failure. A runner killed with SIGKILL leaves the node running: step 3 of the next run reports it.
Pure helpers in `testnet-lib.mjs` (tested): `parseOptions`, `testnetPaths`, `webUrl(port, key)`, `fdevKeyToml(seed, pub)`, `fdevEnv`,
`fdevKeyTargets`, `parseFdevList`, `parsePublishOutput`, `isVersionRace(stderr)`, `childEnv(base, extra, drop)`, `seedIsCurrent(marker, key, version)`.

### Wiring
- `split-freenet-dist.mjs`: `app` takes optional `--dist <dir>`, `--out <dir>`, `--testnet` (skip the key and fingerprint checks; never writes
  `freenet-assets.json`); without them, unchanged.
- Root `package.json`: `"testnet": "node ui/scripts/testnet.mjs --no-app"`, `"app:testnet": "node ui/scripts/testnet.mjs"`.
- `flake.nix`: `apps.desktop-testnet` like `apps.desktop`, command `'[ -d ui/node_modules ] || npm --prefix ui ci; npm run app:testnet -- "$@"' sh "$@"`
  (so `nix run .#desktop-testnet -- --fresh` works). `freenet`/`fdev` come from the user's PATH (the dev shell keeps it).
- `.gitignore`: `/.testnet/`.
- UI marker (ui): the testnet build shows a small fixed "Testnet" badge (`#testnet-badge` in `ui/index.html`, hidden by default; `main.ts` sets
  `body.is-testnet` when `TESTNET` is non-null; CSS shows it). Not in a normal build's behaviour (TESTNET is null).

### Data shape / signed messages / legacy
No contract, wire format or signed message changes. Seed data goes through the existing client calls (`updateProfile`, `announceIdentity`,
`publishPost`, `addComment`, `toggleLike`, `toggleFollow`, `createCommunity`, `toggleJoinCommunity`, `setPohProof`), so it is exactly what the
app writes. PoH entries use the existing `"poh"` log body. Nothing old needs to stay readable (`legacy.ts` untouched).

### Moderation (3 layers)
Unchanged: no new UI creates or shows user content. The seeded posts are ordinary posts and go through the reader's existing Layer 1–3 code
(masking, hidden authors, reports, AI holds, Report / Hide Author on every card). The mock Viso page shows only the fixed persona names.
Seed captions are checked by a test with `personalDataIn` and `analyzeTextContent` so the demo data is clean.

### Docs
README development section "Local testnet" (commands, what it isolates, the Windows fdev key note, Not covered list), CHANGELOG entry, CONTEXT terms
(added now). No `updates.ts` / `#guide-modal` entry (developer-only, requirement 7).

## Reality check: sign-in failure (2026-12-13)
Reproduced on a scratch testnet (copy of this checkout, `RADICA_TESTNET_PORT=7530`, `--fresh --no-app`, headless Chrome through the node's
shell; never 7509/7510; node stopped after). After **Sign in with Viso → Alice**: sidebar stays "Persona @G1Fs7bdv68…", the Welcome modal
asks for a name, Following (0), My Posts (0), Explore "No posts here yet", communities only the defaults (no `r/testnet_lounge`), no badge;
identical after a reload (= cold restart). Signed out, the same build shows every seeded post with Bob's 🛡️ Verified Human · Google badge.
Traced with temporary markers in the scratch copy (removed again).

**The tester's guess is not the cause on the testnet.** `refreshSupporters()` runs to the end in ~50 ms: the testnet node answers a GET for a
contract it lacks (the Viso identity contracts) at once with `client error: missing contract: <key>` (2 ms, probed), not after 45 s, and
`visoPohResolved` / `visoPoh` catch it. It is a real but separate problem on the real network (cause 2).

**Cause 1 (all three symptoms; product code, made reliable by the local node): one failed duplicate GET rejects every request in flight.**
1. A signed-in boot looks up the same old-generation contracts twice at once: `freenet.ts:783` `setIdentity` → `loadDmHistory()` →
   `net.legacy("log:inbox/<me>", BEFORE_DM_SPLIT)` (`freenet.ts:2150`), while `freenet.ts:639` `connect` → `refreshLog("inbox/<me>")` →
   `getText` fails → `fromLegacy` → `legacy("log:inbox/<me>")` (`network.ts:401`, `:426`) asks the overlapping generations again.
   `legacy()` and `getRawWithKey()` (`network.ts:310`) have no in-flight de-duplication (only `getText` has, per `ContractId`); `probing`
   guards `fromLegacy` only. Signed out there is no `me`, so this pair never runs: why signed-out works.
2. The node answers each of the two GETs with an Error response `missing contract: ADv4u…`. freenet-stdlib 0.4.0 `websocket-interface.js`
   matches the first by key and settles **both** pending entries for that key (`takeMatching`, `:546`). The second Error then names a key with
   nothing pending, and `rejectForError` (`:579`) falls back to `rejectAllPending` (`:591`): every GET in flight on the socket is rejected with
   "missing contract: ADv4u…". Traced: 14 unrelated GETs rejected at once (own feed `6uDH2G8L…`, `log:communities`, `log:directory`,
   `log:poh`, …), then a cascade: each of their own late Error replies is unmatched again and rejects the next batch.
3. Radica treats a rejection that names another contract as a real failure of its own request and never retries it: `getText`
   (`network.ts:291`) only knows `not found` / `timeout`, so it rethrows; `feedStore.refresh` has already set `lastRefresh` (`feedStore.ts:158`),
   so the own feed is not asked again (`shouldFetch` false) and no subscription exists to bring it later. Hence: no own profile (Welcome
   modal), no following list (no Rooted on Bob, Following 0), no `poh` log (no Verified Human), no `communities` log (no Joined
   `r/testnet_lounge`), Explore with no known peers. The tester's desktop run got the partial version (4 of 8) of the same race.
4. Persistent across restarts: `legacy()` counts anything but `not found` as incomplete (`network.ts:416`), and the local node says
   `missing contract`, so neither `radica_dm_history_v2_<me>` nor the `PROBED` marks are ever set and every boot repeats step 1.

Testnet-only or real? The trigger (an Error reply for a missing contract, fast and twice) is what `freenet local` always does; whether the
real network node also answers some misses with an Error rather than a `NotFound` response or a timeout was not checked (7509 is off limits).
The mechanism is in product code either way: duplicate concurrent GETs of one key, and a client that fails (and never retries) its own read
because of another contract's error. A brand-new user has no older generations either. So the fix goes into `network.ts` / `feedStore.ts`,
not into the testnet; the testnet is already realistic here (a new node with no old contracts).

**Cause 2 (real network only; tester's guess, real but not this failure): optional Viso lookups block badges and use the foreground queue.**
`main.ts` `refreshSupporters()` awaits `visoPohResolved(me)` then `visoPoh(me)` (and `verifyVisoDelegation` work) before it computes
`badgeMap` from the public `poh` log; each is `net.visoIdentity()` (`network.ts:338`) = `getRaw(..., urgent = true)` on `fgGate` (6 slots)
with the 45 s `TIMEOUT_MS`. For a persona with no Viso identity contract (every Mock Viso persona, every local-key user, most real users) on the
real network that is up to 2 × 45 s before any badge can change, repeated on **every** signed-in sync pass (`main.ts` `syncBody`
`void refreshSupporters()`), with no de-duplication or negative cache, and each pass holds foreground slots meant for clicks, media and chat.
`visoAnte(me)` is re-fired every pass while it returns null. Fix: draw from the `poh` log first; Viso lookups in the background, once per
persona per session, on the background queue with a short timeout.

**Not a cause:** `durable.ready`, the identity delegate (answers in < 10 ms), the Mock Viso handoff, the seed (the fresh verify reader and
the signed-out page see all 8 posts, 3 comments, 4 likes, 5 follows and the community).

### Plan (core-10, core-11)
- `ui/src/getErrors.ts` (new, pure): `MISSING_RE` (`not found` or `missing contract`), `isMissing(e)`; `namedContract(e) -> string | null`
  (the base58 key an error names); `crossRejected(e, instanceId) -> boolean` (the error names a contract, and not this one).
- `network.ts`:
  - one in-flight map per socket keyed by the instance id (`key.encode()`), used by every stdlib GET (`getText`, `getRawWithKey`, `legacy`,
    the watchdog probe): a second GET of the same instance while one is outstanding awaits that one (a subscribing GET may follow a
    non-subscribing one, never run beside it). Invariant: **never two outstanding GETs of one contract on one socket**. Cleared with the socket.
  - `isMissing` everywhere `/not found/` is tested today (`getText` `:291`, `getRawWithKey` `:324`, `legacy` `:416`): a missing contract is
    absent (null / legacy lookup), and an all-missing `legacy()` is `complete`.
  - a GET rejected with `crossRejected(e, ownInstance)` is re-sent once (fresh timeout, same gate) instead of failing.
  - `visoIdentity(pk)` (for core-11): `getRaw(key, undefined, false)` (background queue) with `OPTIONAL_LOG_TIMEOUT_MS` (10 s).
- `feedStore.ts` `refresh`: when the fetch throws, restore the previous `lastRefresh` so the next sync pass asks again.
- `ui/src/visoLookup.ts` (new, core-11): `createVisoLookup(fetch, { ttlMs, now })` → `get(pk)`: one in-flight promise per pk, the result
  (including "none") cached for the session (`ttlMs`, default 10 min), errors → null. `freenet.ts` `visoPoh` / `visoPohResolved` / `visoAnte` /
  `visoProfile` / `visoGhostkey` read the identity state through one shared lookup (one GET per persona however many callers).
- `main.ts` `refreshSupporters()` (core-11): compute and draw `badgeMap`/supporters/GhostKeys first, then start the Viso part
  (`visoPohResolved(me)`, `visoPoh(me)`, `visoAnte(me)`) without awaiting it; when it resolves and changes `pohKeys`/provider sets, redraw
  (same `unchanged` check). `visoAnte(me)` only once per session per persona (a null result is remembered too).
- Upstream note (not a task): freenet-stdlib's `rejectAllPending` fallback for an unmatched Error is the amplifier; worth an issue upstream.
  Radica must not depend on it being fixed.
- No contract, wire format or signed message change; nothing old to keep readable (`legacy.ts` untouched; old generations are still read,
  just once at a time). Moderation unchanged (no new content path). `updates.ts`: user-facing fix ("feeds, badges and joined communities load
  right after signing in"), no `#guide-modal` change.

## Reality check + Plan: desktop-testnet-b (requirement 10, 2026-12-13)
Checked against `apps/desktop/src` and `ui/src` on `feat/testnet`:
- **Two processes can run.** No single-instance lock: tao 0.37.2 creates `gtk::Application::new(app_id, empty flags)` and Radica sets no
  app id, so GApplication does not make it unique; nothing similar on macOS/Windows. The webview dirs, storage blob, grants and rtc-node state
  are all under `data_root()` = `RADICA_PROFILE_DIR` (`web.rs` `profile_paths`), so `.testnet/desktop-b` separates them, rtc-node identity
  included (`<webview>-testnet-p2p` under B's root). The LAN mesh (UDP 47509, `mesh.rs`) is already off in testnet mode
  (`WebTarget::lan_mesh`). rtc-node's WebSocket port is picked per start (`127.0.0.1:0`). Shared and fine: the rtc-node **binary** dir
  (`<app data>/rtc-node`, sha256-checked, installed by atomic rename); concurrent first downloads both write a temp file and rename.
  Not checked here (no rtc-node binary on this machine): whether rtc-node's libp2p listener uses a fixed default port; the e2e checks it, and
  if two nodes collide, core-12 adds a free-port listen flag to `node_args` in testnet mode.
- **The real collision is the node's identity delegate.** Radica registers `identity.wasm` with empty parameters (`delegate.ts` `register`:
  key `blake3(code hash)`), so every page on one node shares one delegate store: the app key (`getAppKeySecret`: "the node's key wins",
  `whoiam.ts` `nodeAppKey`; Viso sign-in replaces it, `useAppKey` → `nodeReplaceAppKey`), `viso-session`, `signin-pending`, `viso-epriv`,
  `local-seed`, `read-keys`, preferences. Seen live: a brand-new browser profile on the scratch testnet came up already signed in as Alice
  (restored from `viso-session`). B signing in as Bob would replace the node's app key, and A's next start would take Bob's app key under
  Alice's certificate. Two personas on one node is also a limitation for real users (two browser profiles on one node), out of scope here.
  Fix, testnet only: each desktop instance gets its own delegate instance through parameters.
  - `target.rs`: `RADICA_TESTNET_INSTANCE` (only with `RADICA_WEB_URL`; `[a-z0-9]{1,8}`, else refused like the other vars, exit 2) →
    `WebTarget.instance: Option<String>`; `title("Radica")` → `"Radica (testnet B)"` for instance `b` (upper-cased). `web.rs`
    `native_storage_script` adds `testnetInstance: "<id>"` to `window.__radicaNative` in override mode only.
  - `ui/src/testnetConfig.ts`: `testnetInstance(): string | null` = `TESTNET ? __radicaNative?.testnetInstance` (validated, same rule) `: null`;
    a normal build always gets null, whatever the page sees.
  - `delegate.ts`: the identity delegate registers with parameters `utf8("radica-testnet-instance:" + id)` when `testnetInstance()` is set,
    key = Freenet's delegate key for (code hash, params) (`delegateKeyFor(hash, params)`, pure; the builder checks the derivation against
    freenet-stdlib's `DelegateKey` source and the node log's `delegate=` key). No instance: today's empty parameters and key, unchanged.
    The `ghostkeys`/ante delegates are untouched (per-persona or vault-owned).
- **Runner attach mode** (`ui/scripts/testnet.mjs`, `testnet-lib.mjs`): `--attach` (refused with `--fresh` / `--no-app`; `--messenger` allowed).
  `attachPlan(paths, published, port)` (pure) gives the Radica and mock URLs from `published.json` or the reason to refuse. Steps: read
  `published.json` (both names), `node.pid` names a live process (`process.kill(pid, 0)`), `/v1/version` answers on the port, the Radica URL
  answers 200; any miss → exit 1 `No testnet runs on 127.0.0.1:<port>: start \`nix run .#desktop-testnet\` (or \`npm run testnet\`) first.`
  Then `cargo run … -p radica-desktop` with `RADICA_WEB_URL`, `RADICA_TESTNET_VISO_URL`, `RADICA_PROFILE_DIR=.testnet/desktop-b`,
  `RADICA_TESTNET_INSTANCE=b`. No `checkPortFree`, no keys, build, node, publish, seed or `node.pid` write; cleanup kills only the app; exit
  code is the app's (130/143 on signals). cargo releases its build lock before running the binary, so A's `cargo run` does not block B once
  built (the e2e confirms; else B runs `cargo build` then the binary itself). `.testnet/desktop-b` is in the layout (`testnetPaths.desktopB`).
- Wiring: root `package.json` `"app:testnet-b": "node ui/scripts/testnet.mjs --attach"`; `flake.nix` `apps.desktop-testnet-b` like
  `apps.desktop-testnet` with `npm run app:testnet-b -- "$@"`. README "Local testnet": the B command and the "start A first" rule; the
  "Not covered" line about calls between two testnet users becomes "covered when rtc-node runs; Delta/Orto/… still not".
- No contract, wire format, signed message or content change: moderation unchanged. Developer-only: no `updates.ts` / `#guide-modal` entry.

## Reality check: live DMs (2026-12-13)
Bug report: test-8's last `> fail:` (two-users.mjs, `runs/20261213-122521`). Reproduced by the architect **only through the headless
harness** (port 7520, `.testnet-harness/`, runs `20261213-123158`, `-123332`, `-123824`; everything stopped afterwards, 7509/7510 and
`.testnet/` untouched). The probes wrote 4 `notif` entries "probe …" from Alice into Bob's inbox on the harness testnet (`--fresh` wipes them).

**Reproduction 1 (app level).** A harness script hooked `MessageEvent.prototype.data` and `WebSocket.prototype.send` in A's and B's
Radica frames, then A sent B two DMs (60 s each). B's socket received **nothing** in those 60 s except the answer to its own periodic GET
(one 152-byte send, one 2052-byte reply, ~every 60 s); B never showed the messages. The node holds them (a fresh reader sees them).

**Reproduction 2 (node level, the decisive one).** A Node script built from Radica's own `network.ts` + `logStore.ts` (bundled like the
seed) against the harness node (freenet 0.2.177, `freenet local`):

| subscriber on its own socket | Alice appends to `inbox/<bob>` from another socket | from the same socket |
|---|---|---|
| `FreenetNetwork.getText` (GET `subscribe: true`, what Radica does) | no notification | no notification |
| raw stdlib GET `subscribe: true, blockingSubscribe: true` | no notification | – |
| raw stdlib GET `subscribe: true` | no notification | – |
| raw stdlib `api.subscribe(new SubscribeRequest(key))` | **UpdateNotification (delta) in < 1 s** | **yes** |

The explicit Subscribe's own answer never came (the stdlib's 30 s "Request timeout", awaited 40 s), yet the subscription works.

### Causes
1. **Radica never really subscribes (real product bug, every user).** `network.ts` subscribes only through the GET flag:
   `sendGet` → `api.get(new GetRequest(key, fetchCode, subscribe))` (`ui/src/network.ts:107`), from `getText` (`:339`) and
   `getRawWithKey` with `watch` (`:379`, used by `watchByInstance` for Freenet Mail). On the current node a GET with `subscribe: true`
   registers no working notification channel (Reproduction 2), so `onContractUpdateNotification` (`:269`) never fires for feeds, logs,
   DMs, rooms, mail or call signals. Not specific to two apps on one node: a real user's node applies a network UPDATE through the same
   local fan-out (`finalize_state_commit` → `send_update_notification`, freenet-core `executor_impl.rs`), and the client registered the
   same way. Worse, the client *believes* it is subscribed: `getText` sets `live` (`:341`) and `shouldFetch` (`ui/src/refresh.ts:10-14`)
   then skips every non-forced read of that contract for `LIVE_RECHECK_MS` = 10 min. That is why the message did not show "after
   reopening the chat": `getChatMessages` calls `refreshLog("dm/<room>")` and `refreshLog("inbox/<me>")` unforced (`ui/src/freenet.ts:2926-2928`,
   Secret Chat `:3111-3112`), both skipped; a restart starts with no `live` entries, so it reads everything. The core-10 GET sharing
   (`network.ts:100-105`) is **not** the cause: it only shares a GET that subscribes at least as much, and Reproduction 2 fails with a raw
   stdlib GET too. Two websocket clients on one node both get notifications (the explicit-subscribe socket got Alice's write from another
   socket), so the testnet setup is not the cause either.
2. **A `dm_ref` wake-up does not wake the conversation (real product bug, follows from 1).** When the inbox does change (a forced read),
   `applyLog` collects the rooms of `dm_ref` entries and calls `refreshLog("dm/<id>")` **unforced** (`ui/src/freenet.ts:1917`), which
   `shouldFetch` skips while the `dm/` log is "live". `dm_ref` exists exactly to say "this conversation changed" (`freenet.ts:2061-2071`),
   so a newer `dm_ref` than the one last handled must force the `dm/` read. Without it even a working inbox notification, or the call
   poll's forced inbox read every 10 s (`ui/src/callGlue.ts:133-137`), never brings the message. Same for `keysFresh`
   (`freenet.ts:1998-2008`): its "refresh behind" of the peer's feed and `devices/` log is unforced, so for a subscribed peer it is a no-op
   for 10 min although it is already rate-limited by `KEYS_FRESH_TTL_MS` (60 s, `ui/src/chatSend.ts:3`).
3. **First DM after B's sign-in stays undecryptable (testnet-triggered race on a documented shortcut; staleness made it last).** The seed
   writes Bob's profile with his *local* key (`seedWorker.ts:59-61`: `radica_ed25519_seed`, so `encPub === pubkey`, `crypto.ts:79`). B
   signs in through the Mock Viso: its identity's `encPub` is the app key's public key (`crypto.ts:58`), so `syncOwnFeed` rewrites the
   profile's `enc_pub` (`ui/src/feedStore.ts:387-388`) and `announceDevice` adds it to `devices/<bob>` (`freenet.ts:2017-2034`). A already
   holds Bob's old profile, so `keysFresh` does not wait (`freenet.ts:1995-2007`, "shortcut: a key changed in the last moments misses this
   one message") and `sealDirect` seals to Bob's persona key (`encPubOf` → `pubkey`, `freenet.ts:1967`) plus the device keys A knows (none
   new), which B's device cannot open: sealed bytes never become readable later. A real Viso persona's profile names Viso's shared app key
   from its first publish and keeps it across devices, so the key flip itself is a testnet artefact (the seed acts with the persona's own
   secret, which a real Viso persona never does in Radica). What is a product bug is causes 1-2: A should have had B's new profile and
   device key pushed within a second; instead A kept the stale copy up to 10 min. After the fix the window is the propagation time;
   test-9 checks the first DM decrypts when sent after B's sign-in has settled (≥ 5 s), and only if it still fails does the seed get a
   follow-up (publish the Mock Viso app key as `enc_pub`). No product change to the sealing shortcut.
4. **The A→B libp2p call never rang: the harness, not the inbox.** A's call failed before any signal was sent: "Could not open the
   microphone: … Host is down" is cpal (`apps/desktop/src/call_audio.rs:144`) opening ALSA's default device, which on this machine routes to
   PipeWire through `XDG_RUNTIME_DIR`, which the harness replaces with a private empty dir (`ui/scripts/harness-lib.mjs:181`). Call signals
   would still arrive without cause 1 fixed: with calls on, `callGlue.ts:133-137` forces an inbox read every 10 s (2 s while ringing). The
   harness must give the apps a null audio device and WebKit's mock capture devices, so a harness run can never reach the real camera or
   microphone: WebKitGTK's GStreamer capture can open `/dev/video*` (v4l2) and ALSA `hw:` devices directly, whatever `XDG_RUNTIME_DIR` is.

### Plan (core-15 … core-18)
- **Explicit subscription** (`ui/src/network.ts`, core-15): after a GET that returned a non-empty state with `subscribe` (`getText`,
  `getRawWithKey(watch)`), send `api.subscribe(new SubscribeRequest(key))` **once per contract per socket** (a `WeakMap<FreenetWsApi,
  Set<instance>>` beside `outstanding`; the socket drop already clears `live`, a new socket starts empty so `resubscribe()` re-sends).
  Fire and forget: never awaited by the reader, its rejection (the stdlib's 30 s timeout today) swallowed and logged once at debug level,
  sent through no gate. Sent only after the GET settled, so it never overlaps a GET of the same key (core-10 invariant: an Error reply for
  a key settles every pending entry of that key). Keep `subscribe: true` on the GET (the network path's upstream subscription rides on
  it, `maybe_subscribe_child`); a node that also delivers through the GET listener gives a duplicate notification, which `LogStore.take`
  and `FeedStore` already treat as no change. `live` is set only once the Subscribe went out on the current socket. Not for the
  watchdog probe (`subscribe: false`). No wire-format, contract or stored-data change: old records unaffected, no `legacy.ts` change.
- **Wake-ups force reads** (`ui/src/freenet.ts` + a pure helper, core-16): a pure `dmRefStamps(entries, me): Map<room, ts>` (in
  `ui/src/logfold.ts`, next to `STATE_SUBJECT.dm_ref`) gives the newest `dm_ref` per room from me or the room's peer; `applyLog` keeps the
  stamps it handled in memory and calls `refreshLog("dm/<id>", true, true)` only for rooms whose stamp is newer (the first `applyLog` after
  sign-in seeds the map without forcing, so a start does not refetch every conversation). `keysFresh` forces its refresh behind
  (`refresh(pubkey, true, true)`, `refreshLog("devices/<pk>", true)`), still at most once per `KEYS_FRESH_TTL_MS` per peer.
  `getChatMessages` stays unforced (it runs on every redraw).
- **Harness media isolation** (`ui/scripts/harness-lib.mjs`, `ui/scripts/harness.mjs`, core-17): the harness writes
  `<run>/alsa.conf` (`pcm.!default { type null }` plus a matching `ctl.!default`; the builder checks the ctl form against the installed
  alsa-lib) and `harnessEnv` sets `ALSA_CONFIG_PATH=<run>/alsa.conf` (replaces the system and user ALSA config: no `hw:` card, no PipeWire
  plugin, no `~/.asoundrc`), drops `PULSE_SERVER`, `PULSE_RUNTIME_PATH`, `PIPEWIRE_REMOTE`, `PIPEWIRE_RUNTIME_DIR`, `JACK_DEFAULT_SERVER`,
  `ALSA_CARD`, `ALSA_PCM_CARD`, sets `RADICA_HARNESS=1` and `XDG_DATA_HOME=.testnet-harness/xdg-data` (shared across runs, so rtc-node is
  downloaded once and never into the user's profile). Pure parts (`alsaNullConfig()`, the env) unit-tested.
- **WebKit mock capture** (`apps/desktop/src/target.rs`, `web.rs`, core-18): `WebTarget` reads `RADICA_HARNESS=1` only in override mode
  (ignored without `RADICA_WEB_URL`); then both the main webview and every call window enable WebKitGTK's
  `enable-mock-capture-devices` (`webkit2gtk` `SettingsExt::set_enable_mock_capture_devices(true)` via `wry::WebViewExtUnix::webview()`,
  Linux only; add the `webkit2gtk` dependency at the version wry 0.57 already pulls, `Cargo.lock` has it). Never on in a normal run.
- Moderation: no new content, nothing displayed differently: layers unchanged. Product-visible: DMs, call rings, feed and room changes
  arrive live → `updates.ts` entry (ui-4). No `#guide-modal` change.
- `CONTEXT.md`: **Live subscription**, **Conversation wake-up**, **Harness media isolation** (added with this check).

## Tasks
- [x] [core] core-1: `apps/desktop/src/target.rs` (new) + `lib.rs` mod: `WebTarget`, `parse_web_url`, `from_vars`/`from_env`, `version_url`, `is_contract_prefix`, `is_radica_url`, `is_allowed_nav`, `storage_regex`, `suffix`, `title`, `data_root`, `unmanaged_step`, per Plan. Inline tests: parser accept/refuse table (127.0.0.1, localhost, missing port, port 0/65536, https, other host, userinfo, query, fragment, extra path, bad key chars, trailing slash normalised); Viso URL on another port refused; `published()` reproduces today's URL, key and checks (port these from `web.rs` tests); override: Radica URL on 7510 accepted, same key on 7509 refused, mock key nav allowed only in override; `storage_regex` matches its URL and not 7509; `unmanaged_step` table.
  > core: `target.rs` (`WebTarget`, parser, checks, `storage_regex`, `unmanaged_step`, `outdated_message`) + 10 inline tests; `RADICA_PROFILE_DIR` relative or any set-but-bad var refused (no fallback to 7509).
- [x] [core] core-2 (after: core-1): `host.rs` `DesktopHost::at(url)` + field; `web.rs` uses `TARGET` everywhere per Plan (titles, dirs with suffix/`data_root`, storage file, grants, rtc-node state, `load_url`, no offline button and unmanaged `bring_up` in override mode, exit 2 on a bad env). Update `web.rs` tests to go through `WebTarget::published()` and add: bridge script for an override target carries the 7510 regex; dir/file names with and without override. `cargo test --manifest-path apps/Cargo.toml -p radica-desktop` and `cargo build` green.
  > core: `DesktopHost::at`; `web.rs` reads one `TARGET` (exit 2 on a bad env), pure `profile_paths` (suffix/`data_root`, rtc-node bin shared), testnet loading page without offline button, `bring_up_unmanaged` (30 s, never installs/starts), no LAN mesh in testnet mode (`WebTarget::lan_mesh`, orchestrator decision: testnet identities never reach real apps on UDP 47509); 139 tests green, clippy at the 4 pre-existing warnings.
- [x] [core] core-3: `ui/src/nodeAddress.ts` (new); `network.ts` `wsUrl`, `delegate.ts` `wsEndpoint`, `whoiam.ts` `appPath` use `nodeOverride()`; `cli/node-bridge.ts` `RADICA_NO_MESH`; `cli/chat.ts` message names the override host.
  > core: `nodeAddress.ts` `parseWebUrl`/`nodeOverride`/`offNodeHost`/`webUrlError`; `wsUrl`, `wsEndpoint`, `appPath` (Node branch) and the chat message use it; `RADICA_NO_MESH=1` creates no UDP socket.
- [x] [core] core-4 (after: core-3, both edit `whoiam.ts`): `ui/scripts/testnet-define.mjs` (new), `vite.config.ts` define, `ui/src/testnetConfig.ts` (new), `whoiam.ts` `VISO_KEY`, `viso.ts` `POH_ISSUERS` after the END marker + defaults, `ui/scripts/check-no-testnet.mjs` (new). `npm run build` green.
  > core: `testnet-define.mjs` (`testnetDefine`, `validateTestnetConfig`, `TESTNET_MARKER`), `testnetConfig.ts` `TESTNET`, `VISO_KEY` and `POH_ISSUERS` (default of all 5 `issuers` params), `check-no-testnet.mjs` (`forbiddenNeedles`, `findTestnetTraces`); `npm run build` green and the check passes on `ui/dist`.
- [x] [core] core-5: `ui/testnet/personas.ts`, `seedPlan.ts`, `poh.ts` per Plan (pure, no network).
  > core: `personas.ts` (`SEED_VERSION`, `PERSONAS`, `personaSeed`, `personaPubkey`, `personaById`, `COMMUNITY`, `communityId`, `ACTIONS`, `allSeedTexts`), `seedPlan.ts` (`phase1`, `phase2`, `phase2Targets`, `validatePersonas()` returns `string[]` of problems, empty = OK), `poh.ts` (`pohAttestation`, `nodeRsaPssSigner`, `TESTNET_POH_KEY_ID`); alice seed `030b5c24da0110abb3b3e2fd56ef51c1bb3fd7e0443ca59d637fdaed11141f9a`; round trip with `verifyVisoPoh` checked by hand; all 21 seed texts clean.
- [x] [core] core-6 (after: core-3, core-4, core-5): `ui/testnet/seed.ts` (orchestrator + persona phases + verify, idempotent actions, flush before exit) and `ui/testnet/build.mjs` (seed bundle + mock bundle/copies). Smoke-run it against a scratch `freenet local` on a free port ≠ 7509 if possible; note results under this task.
  > core: `seed.ts` (orchestrator; steps re-spawn it), `seedWorker.ts` (`runPersona`, `runVerify`, `workerMain`; loaded by dynamic import only in a step, so the orchestrator never opens a store, and a step refuses to run without `RADICA_HOME`), `build.mjs <dir>` (seed bundle + mock `main.js`/`index.html`/`style.css`). Smoke run on a scratch `freenet local --ws-api-port 7510` (scratch dirs): all 4 personas, phase 1 + 2 + verify in 20 s; re-run: every action "already there", 4.5 s; `~/.radica` not created.
  > note: the final check is a fresh reader with no identity (`seed/_verify`, wiped each run), not dave: dave's own store would overlay his local writes, a fresh store sees only what the node has. Each step, before exiting, force-refreshes the feeds it wrote (pushes their queued deltas) and every log it wrote until `hasUnsentLog` is false (60 s cap); at start it re-queues its whole local feed, so a run cut off before its changes reached the node sends them on the next run.
- [x] [core] core-7 (after: core-5): `ui/testnet/viso-mock/seal.ts`, `handoff.ts`, `main.ts` per Plan (element ids from the ui-1 contract: `#personas`, `#deny`, `#error`).
  > core: `seal.ts` `sealEsk` (v2 and v1), `handoff.ts` `parseRequest(search, host)`, `mockAppKey`, `signedBase`, `answer` (async: WebCrypto), `denied`; `main.ts` renders `<li><button>` with `.persona-name`/`.persona-key`/`.persona-poh` into `#personas`, wires `#deny`, errors in `#error`. Round trip against `openEsk` + `verifyProof` (v2, v1, wrong challenge refused) checked by hand.
  > note: `parseRequest` takes the mock's `host` as a 2nd argument, and checks only `return` against it: `base` is Radica's `canonicalBase()`, whose host is always `127.0.0.1:7509` (whoiam.ts), so a same-host rule on `base` would refuse every real request. `base` must be http on 127.0.0.1/localhost; `return` must be http on the mock's host with no query/fragment.
- [x] [core] core-8: `ui/scripts/testnet-lib.mjs` (pure helpers per Plan) and `split-freenet-dist.mjs` `--dist/--out/--testnet`.
  > core: `testnet-lib.mjs`: `parseOptions` (also `help`; unknown flag / bad port / 7509 throw), `testnetPaths`, `webUrl`, `fdevKeyToml`, `fdevEnv`, `fdevKeyTargets` (`{ dir, names, outside }`; macOS dir is `<fdev-home>/Library/Application Support/freenet/website-keys`), `parseFdevList`, `parsePublishOutput`, `isVersionRace`, `childEnv`, `seedIsCurrent`, plus `tailLines`, `buildConfig`, `newFdevKey`, `newPohIssuer`, `NODE_ENV_DROP`, `KEY_NAMES`. A key from `newFdevKey` is listed by fdev 0.3.339 under `XDG_CONFIG_HOME`. `split-freenet-dist.mjs app --testnet --dist --out` (flags refused with other modes).
- [x] [core] core-9 (after: core-2, core-4, core-6, core-7, core-8): `ui/scripts/testnet.mjs` runner (steps 1–10 + cleanup per Plan); root `package.json` `testnet` / `app:testnet`; `flake.nix` `apps.desktop-testnet`; `.gitignore` `/.testnet/`.
  > core: `ui/scripts/testnet.mjs` (steps 1–10 + cleanup), root `npm run testnet` / `app:testnet`, `flake.nix` `apps.desktop-testnet` (evaluates and builds; args pass through), `.gitignore` `/.testnet/`; `seed.mjs --seed-version` tells the runner the seed version. Live on this machine with `--no-app` (port 7510, never 7509): first run made keys, built, node up, published mock + Radica, seeded (all checks pass) in about a minute; re-run: `website update` for both, "already seeded", a fresh reader still finds all seeded data after the node restart; SIGINT and SIGTERM stop the node (port free, `node.pid` removed); a simulated publish failure stops the node, exit 1; a second runner while one runs refuses with the pid. Mock Viso driven in headless Chrome through the node's shell: 4 persona buttons, clicking Alice lands on the testnet Radica with `pk`/`challenge`/`ts`/`sig` (nonce = epk) and the app loads the seeded feeds. `~/.config/freenet` and `~/.radica` untouched. `check-no-testnet` fails on `.testnet/build/radica-dist` (mock key, issuer key found) and passes on `ui/dist`.
  > note: the app step (`cargo run … -p radica-desktop` with `RADICA_WEB_URL`, `RADICA_TESTNET_VISO_URL`, `RADICA_PROFILE_DIR`) is not run live here: it needs core-2, which is not on this branch. The node runs in its own process group on POSIX (`detached`), so a terminal Ctrl-C reaches only the runner, which stops the node in order. Exit codes: 130 SIGINT, 143 SIGTERM, 129 SIGHUP.
  > fail: (tester, 2026-12-13, app on a fresh testnet, port 7520) after **Sign in with Viso → Alice**, no trust badge renders on any card or on Alice's profile (no 🛡️ Verified Human, not even Rooted on Bob, whom she follows) for 3.5+ min, across an app restart; signed out, the same build shows Bob's Verified Human · Google badge. Signed-in Explore also stays at 4 of 8 posts and `r/testnet_lounge` is missing from Joined after a cold restart (the first session reached 8 after ~1 min).
  > note: (tester) likely cause, not verified: `main.ts` `refreshSupporters()` awaits `freenet.visoPohResolved(me)` / `visoPoh(me)` (and `visoAnte`) before computing `badgeMap`; each does `net.visoIdentity()` GETs for the Viso identity contract, which the testnet does not have, and a missing contract waits `TIMEOUT_MS` = 45 s each (network.ts) and may hold the background gate. Signed out (`me` null) that branch is skipped, which matches what was seen.
  > arch: (2026-12-13) cause found, not in the runner: see "Reality check: sign-in failure". core-10 (cause 1) and core-11 (cause 2) fix it; test-7 proves it and re-runs the sign-in e2e, then core-9 is closed by the tester.
  > test: (2026-12-13) fail closed: the sign-in e2e passed in test-7 (core-10/11) and again in every test-9 harness run (Alice and Bob signed in, badges, feeds); core-9 done.
- [x] [ui] ui-1: `ui/testnet/viso-mock/index.html` + `style.css` per Plan (ids `#personas`, `#deny`, `#error`; "Testnet only" notice; module script `./main.js`; no inline script or style attribute needing CSP exceptions).
  > ui: `ui/testnet/viso-mock/index.html` (title "Mock Viso (testnet)", "Testnet only" `role="note"` notice saying it is a test stand-in for Viso, `<p id="error" role="alert" hidden>`, `<ul id="personas">` labelled by its heading, `<button id="deny">` "Deny" with a described-by hint, `./style.css` + module `./main.js`, nothing inline) and `style.css` (own tokens, system light/dark, phone width, focus ring, forced-colors). For core-7: render `<li><button type="button">` per persona; optional inner spans `.persona-name`, `.persona-key`, `.persona-poh` are styled; set `#error` text then `hidden = false`.
- [x] [ui] ui-2 (after: core-4): testnet badge: `#testnet-badge` in `ui/index.html` (hidden), `body.is-testnet` set in `ui/src/main.ts` from `testnetConfig.ts` `TESTNET`, CSS in the existing stylesheet; accessible text "Testnet". No `updates.ts` / `#guide-modal` change.
  > ui: `<div id="testnet-badge" hidden>Testnet</div>` after the toast regions in `ui/index.html`; `main.ts` `init()` imports `TESTNET` from `./testnetConfig.ts` and, when set, adds `body.is-testnet` and unhides the badge; CSS in `styles/18-debug.css` (amber pill bottom-left, above the bottom nav on phones, `pointer-events: none`, dark theme and forced-colors variants). Build waits on core-4 for `testnetConfig.ts`.
- [x] [test] test-1 (after: core-3): `ui/tests/nodeAddress.test.ts`: `parseWebUrl` accept/refuse table matching core-1's; `nodeOverride()` null with `location` set or env unset; `appPath()` in Node with `RADICA_WEB_URL` = testnet path, without = `RADICA_APP_PATH`; `wsUrl`-equivalent host via `nodeOverride()`.
- [x] [test] test-2 (after: core-4): `ui/tests/testnetConfig.test.ts`: `testnetDefine` returns `"null"` without the env, valid JSON with a good file, throws on bad marker/key/issuer; under `node --test` `TESTNET` is null, `VISO_KEY` is the real key and `POH_ISSUERS` equals `VISO_POH_ISSUERS`.
- [x] [test] test-3 (after: core-5): `ui/tests/testnetSeed.test.ts`: `validatePersonas`, seeds = fixed sha256 values (pin alice's), phase plans reference only defined posts/personas, captions pass `personalDataIn`/`analyzeTextContent`; `ui/tests/testnetPoh.test.ts`: `pohAttestation` with a generated RSA key verifies with `verifyVisoPoh(att, pk, [issuer])`, fails for another pk and another issuer.
- [x] [test] test-4 (after: core-7): `ui/tests/visoMock.test.ts`: `sealEsk` → `openEsk` round trip v2 and v1, wrong challenge refused; `parseRequest` refusals (no `connect=v1`, bad challenge, foreign return host); `answer()` URL: `verifyProof` passes for the persona, the challenge's middle part equals `pub(mockAppKey)`, nonce kept, `ts` fresh; `denied()` gives `viso=denied`.
- [x] [test] test-5 (after: core-8): `ui/tests/testnetLib.test.ts`: every helper in `testnet-lib.mjs` (options incl. env FRESH and port 7509 refused, `fdevEnv`/`fdevKeyTargets` per platform `linux`/`darwin`/`win32`, `parseFdevList`, `parsePublishOutput` on the real 0.3.339 output lines quoted in the Reality check, `isVersionRace`, `childEnv` drops `MODE`/`WS_API_PORT`/…, `seedIsCurrent`).
- [x] [test] test-6 (after: all core, ui): `cargo test --manifest-path apps/Cargo.toml -p radica-desktop`, `npm test`, `npm run build`, then `node ui/scripts/check-no-testnet.mjs ui/dist` passes on the normal build. End to end (this machine, never against 7509): `npm run testnet` (node up, publish, seed summary), re-run (seed skipped, update publish), `npm run app:testnet` (title says testnet, seeded feed and community visible, sign in through the mock Viso as alice: badge shows, Deny shows the error toast), Ctrl-C and app close both stop the node (port 7510 free), `--fresh` wipes `.testnet`; confirm `~/.config/freenet/website-keys` and the normal desktop profile are untouched. README "Local testnet" + CHANGELOG, close the spec.
  > test: (2026-12-13) npm test 1133/1133 (60 new); `cargo test -p radica-desktop` 139 lib + 1 main; clippy 4 warnings (the pre-existing ones); `npm run build` green; `check-no-testnet` passes on `ui/dist`, fails as intended on `.testnet/build/radica-dist`. E2E: `npm run testnet` first run ~30 s (keys, build, node, publish, seed 8/3/4/5/1/2), re-run ~9 s (`website update` x2, "already seeded"); SIGINT 130 / SIGTERM 143 stop the node, port free, `node.pid` removed; second runner refuses with the pid; port 7509 and a missing `freenet` refused. App (separate copy of the checkout, port 7520, because the maintainer had a live `app:testnet` on 7510): title "Radica (testnet)", `RADICA_PROFILE_DIR` profile (`webview-testnet`, `storage-testnet.json`), no UDP 47509, WebKit connects only to the testnet port; unmanaged page without node shows only "Try again"; seeded feed, community, TESTNET badge visible; Mock Viso opens in-app, **Deny** → "Viso sign-in failed: You chose not to share a persona in Viso."; **Alice** signs in (key G1Fs7bdv68…, her profile/follow/activity load) but see the core-9 fail; app close → node stopped (exit 0, ~0.2 s); Ctrl-C with the app open → app + node gone (130); `--fresh` wiped `.testnet`; `nix run .#desktop-testnet -- --no-app` runs (ready ~12 s, 130 on Ctrl-C). `~/.config/freenet/website-keys` absent before/after, `~/.radica` absent, `~/.local/share/radica` identical (mtimes, sizes, storage.json sha256); real node pid unchanged.
  > test: (2026-12-13, re-run with test-7) sign-in part passes now (see test-7); stays open with test-8.
- [x] [core] core-10: cause 1, per "Plan (core-10, core-11)": `ui/src/getErrors.ts` (new: `isMissing`, `namedContract`, `crossRejected`); `network.ts`: one outstanding GET per instance id per socket (`getText`, `getRawWithKey`, `legacy`, watchdog probe), `isMissing` instead of `/not found/` (`:291`, `:324`, `:416`; an all-missing `legacy()` is complete), one re-send of a cross-rejected GET; `feedStore.ts` `refresh` restores `lastRefresh` when the fetch throws. No change to `freenet.ts`, `main.ts`.
  > core: `getErrors.ts` (`MISSING_RE`, `isMissing`, `namedContract`, `crossRejected`); `network.ts` `sendGet` (every stdlib GET: at most one outstanding per instance id per socket, held until the stdlib settles it, a covering GET is shared, others wait; one re-send on cross-rejection, a second one throws an error naming no contract), `isMissing` in `getText`/`getRawWithKey`/`legacy` (all-missing legacy is complete); `feedStore.refresh` restores `lastRefresh` when push/fetch throws (not when `takeFeed` does).
- [x] [core] core-11 (after: core-10, both edit `network.ts`): cause 2: `ui/src/visoLookup.ts` (new: `createVisoLookup`, in-flight + session cache incl. "none"); `network.ts` `visoIdentity` on the background queue with `OPTIONAL_LOG_TIMEOUT_MS`; `freenet.ts` `visoPoh`/`visoPohResolved`/`visoAnte`/`visoProfile`/`visoGhostkey` share one lookup; `main.ts` `refreshSupporters` draws log-based badges first and runs the Viso part unawaited (redraw on change), `visoAnte(me)` once per session per persona.
  > core: `visoLookup.ts` `createVisoLookup(fetch, { ttlMs = 10 min, now })` → `get(pk)` (one in flight per pk, answer incl. none/failure kept `ttlMs` from the answer, never rejects); `network.ts` `visoIdentity` on bgGate with `OPTIONAL_LOG_TIMEOUT_MS` (`getRawWithKey` gets an optional `ms`); `freenet.ts` all Viso readers use one `visoLookup`; `main.ts` `refreshSupporters` keeps the local stored-PoH check, starts `refreshMyViso(me)` unawaited (redraws via `refreshSupporters` only when it adopts a proof or changes a provider), `visoAnte(me)` once per session per persona.
- [x] [core] core-12: desktop instance: `target.rs` `RADICA_TESTNET_INSTANCE` (`[a-z0-9]{1,8}`, only with `RADICA_WEB_URL`, bad value exit 2) → `WebTarget.instance`, `title` → "Radica (testnet B)"; `web.rs` `native_storage_script` exposes `testnetInstance` in override mode only. Inline tests: parser table (absent, `b`, upper case/too long/punctuation refused, ignored without `RADICA_WEB_URL`), titles, the script carries `testnetInstance` only with an instance. If the e2e shows two rtc-nodes colliding on a fixed libp2p port, add a free-port listen flag to `node_args` in testnet mode here.
  > core: `target.rs` `WebTarget.instance`, `is_instance_name`, `from_vars(web, viso, profile, instance)` (bad value → error/exit 2, ignored without `RADICA_WEB_URL`), `title` → "Radica (testnet B)"; `web.rs` `native_storage_script` adds `testnetInstance: "<id>"` only for a testnet target with an instance; 3 new tests (142 lib + 1, clippy at the 4 old warnings). No libp2p port fix: `rtc-node --help` (libp2p-rtc 0.1.0) says `--port` defaults to 0 (any free port), `--ws-listen` is already `127.0.0.1:0`, its `config.json` lives in the per-profile `--state-dir`.
- [x] [core] core-13 (after: core-12 for the field name): `ui/src/testnetConfig.ts` `testnetInstance()` (null unless `TESTNET` and a valid `__radicaNative.testnetInstance`); `delegate.ts` identity delegate with params `radica-testnet-instance:<id>` and `delegateKeyFor(hash, params)` (pure, derivation checked against freenet-stdlib `DelegateKey`); no instance → today's key, byte for byte.
  > core: `testnetConfig.ts` `testnetInstance()` (null unless `TESTNET`) + `validTestnetInstance(v)`; new pure `delegateKey.ts` `delegateKeyFor(hash, params)` = blake3(hash ‖ params) (freenet-stdlib 0.12.3 `generate_id`, which the node recomputes in `Delegate::new`) and `identityParams(instance = testnetInstance())` (empty, or `utf8("radica-testnet-instance:<id>")`), re-exported by `delegate.ts`, whose identity `register` passes them (the ghostkeys/ante delegates keep empty params). Normal build checked on the real `identity.wasm` with `__radicaNative.testnetInstance = "b"` set: key `8228aadd…d72b` before and after, packed `RegisterDelegate` request byte-identical (312200 bytes); instance `b` → `a37622a9…7469`, both matching Rust `b3sum`. Not checked against a node log (no live runs). tsc, `npm test` 1133/1133, `npm run build`, `check-no-testnet` on `ui/dist` green.
  > fail: (tester, 2026-12-13, e2e port 7560) node log, every 8 s while B is open: `WARN freenet::contract::executor::runtime::delegates: Delegate request refused: parameters do not match the delegate key delegate_key=C15wBvZeFKzD7a8XMHUrSEypn7FFDchtgv4NoEicUD7N` (= `a37622a9…7469`, instance `b`). RegisterDelegate with the params is accepted, but `delegate.ts:100` (`message`) and `:119` send `new ApplicationMessagesT(k, [], [msg])`: empty params, so the node recomputes blake3(hash) and refuses. B stays at "Connecting to Node…" / "Anonymous Persona" / "Loading decentralized timeline…" (no sign-in banner) for 45+ s; A (no instance, empty params) is unaffected. The key derivation itself is right (the node logged the client's `C15wBv…` on register, and `9m5y6e…` = `8228aadd…` for A).
  > core: (fix) every request to a page-registered delegate now carries the params it was registered with. New pure builders in `delegateKey.ts`: `delegateInstance(hash, params)` → `{ key, params }`, `registerRequest(code, inst)`, `applicationMessageRequest(inst, payload)`. `delegate.ts` keeps the instance (key + params) for the identity delegate and for the `others` (ante, empty params), and `message()` sends `inst.params`. Ghostkeys goes through the same builder with explicit empty params. RegisterDelegate and ApplicationMessages are the only delegate requests Radica sends, and no other file builds a `DelegateKeyT`. Normal build: packed RegisterDelegate, identity message and ghostkeys message are byte-identical to the pre-core-13 inline code. Live on a scratch testnet (port 7570, stopped after): instance `b` registers, put/get answer, A (no params) keeps its own value, 0 "Delegate request refused" in the node log; the old empty-params message on `b`'s key reproduces the error (`C15wBvZe…`). tsc, `npm test` 1152/1152, `npm run build`, `check-no-testnet` on `ui/dist` green.
- [x] [core] core-14: runner attach mode: `testnet-lib.mjs` `parseOptions` `--attach` (refused with `--fresh`/`--no-app`), `testnetPaths.desktopB`, `attachPlan`, USAGE; `testnet.mjs` attach path (checks, app with `RADICA_PROFILE_DIR=.testnet/desktop-b` + `RADICA_TESTNET_INSTANCE=b`, never touches the node, cleanup kills only the app); root `package.json` `app:testnet-b`; `flake.nix` `apps.desktop-testnet-b`.
  > core: `testnet-lib.mjs` `parseOptions` `attach` (refuses `--fresh`/`--no-app`; `RADICA_TESTNET_FRESH` ignored under `--attach`), `testnetPaths.desktopB`, `ATTACH_INSTANCE`, `attachPlan(paths, published, port, names = KEY_NAMES)` → `{ ok, radicaUrl, mockUrl, profileDir, instance }` | `{ ok: false, reason }`, `noTestnetMessage(port)`, USAGE; `testnet.mjs` `attach()` (published.json, live `node.pid`, `/v1/version`, Radica 200; else exit 1 with the reason), app with `RADICA_PROFILE_DIR=.testnet/desktop-b` + `RADICA_TESTNET_INSTANCE=b` (A now drops an inherited one), no node/pid/keys/build/publish/seed, cleanup kills only the app; `app:testnet-b`; `apps.desktop-testnet-b`. Live (7550, fake `cargo` on PATH): env right, SIGTERM 143 / SIGINT 130 / app killed 1, node up and `node.pid`/`published.json` unchanged after each; no node / dead pid / nothing on the port → the message, exit 1. Note for test-8: test-5's two `deepEqual(parseOptions(...))` lines need `attach: false`.
- [x] [ui] ui-3 (after: core-10, core-11): `ui/src/updates.ts` entry at the top (2026-12-13): after signing in, your own profile, the people you follow, trust badges and joined communities load right away, even when some old contracts are missing on your node; Verified Human badges no longer wait for optional Viso lookups. No `#guide-modal` change, no `main.ts` edit.
  > ui: `ui/src/updates.ts`: new top entry dated 2026-12-13, "Fixed: your profile and feeds missing after signing in" (profile, follows, posts, joined communities and badges load right after sign-in; Verified Human badges no longer wait for Viso lookups, which run in the background). No `#guide-modal` change. `npm run build` green.
- [x] [test] test-7 (after: core-10, core-11): regression, must fail on today's code: `ui/tests/networkCrossReject.test.ts` with the `legacyCarry.test.ts` harness and a fake api that reproduces freenet-stdlib 0.4.0's queue rules (Error replies matched by key, settling every pending entry of that key; an unmatched Error rejects all pending, `websocket-interface.js:546/579/591`) and answers `client error: missing contract: <key>` for absent contracts: `getText("log:inbox/<me>")` + `legacy("log:inbox/<me>", BEFORE_DM_SPLIT)` + `getText("feed:<me>")` concurrently → the own feed's state comes back, each legacy key is asked once, `legacy()` is `complete`; a GET whose rejection names another contract is retried once and resolves; `getErrors.ts` table; `feedStore` refresh retries after a thrown fetch; `ui/tests/visoLookup.test.ts`: one fetch for concurrent callers, "none" cached, errors → null. Show the new network test failing on the pre-fix commit. Then re-run test-6's sign-in e2e on a fresh testnet (never 7509/7510 if the maintainer runs one): Mock Viso → Alice: her name (no Welcome modal), Following (1), My Posts (2), Explore 8 of 8 within 30 s, 🛡️ Verified Human on Bob's and Alice's cards, Rooted on Bob's profile, `r/testnet_lounge` under Joined; same after closing and reopening the app. Close core-9 when it passes.
  > test: (2026-12-13) `ui/tests/networkCrossReject.test.ts` (fake api copying freenet-stdlib 0.4.0 `takeMatching`/`rejectForError`/`rejectAllPending`/`mentionsKey`; 5 network cases + feedStore retry), `getErrors.test.ts`, `visoLookup.test.ts`: 12/12. Against `network.ts`/`feedStore.ts` from `8842b3d5^` (temp copy, restored): 6/6 fail, e.g. the signed-in boot case rejects with `client error: missing contract: 3Vshc…` (the own feed GET cross-rejected) and feedStore `expected: 2, actual: 1`. Sign-in e2e (scratch checkout, port 7560, `app:testnet --fresh`): Mock Viso → Alice: "Alice (testnet)" (no Welcome modal), Following (1), My Posts (2), All Posts 8 within 25 s, Verified Human · Google on Alice and Bob, Bob "· in your roots" (Verified Human outranks the Rooted label by design, `wot.ts` `trustBadge`), Your roots: Bob, Joined `r/testnet_lounge`; identical after closing and reopening. Not closed: core-13 failed in test-8.
- [x] [test] test-8 (after: core-12, core-13, core-14, test-7): `cargo test --manifest-path apps/Cargo.toml -p radica-desktop`; `ui/tests/testnetLib.test.ts`: `--attach` options and refusals, `attachPlan` (no `published.json`, one name missing, URLs); `ui/tests/testnetConfig.test.ts`: `testnetInstance()` null under `node --test` and with a bad value, `delegateKeyFor(hash, empty)` equals today's `blake3(hash)`, another params value gives another key; `npm test`, `npm run build`, `check-no-testnet` on `ui/dist`. E2E (display available): `npm run app:testnet-b` with no testnet → the "start … first" error, exit 1; A (`app:testnet`) then B: title "Radica (testnet B)", B signs in as Bob while A stays Alice (also after restarting A), A↔B direct message both ways, a call A→B if rtc-node runs (note the rtc-node ports), closing B leaves the node up, Ctrl-C on A stops it; `.testnet/desktop-b` holds B's profile, `~/.local/share/radica` unchanged. README "Local testnet" (B command, start A first, the Not covered line), CHANGELOG, then close the spec with test-6.
  > test: (2026-12-13) unit: `testnetLib.test.ts` (`--attach` options/refusals, `attachPlan`, `noTestnetMessage`, `desktopB`; test-5's two `deepEqual`s got `attach: false`), `testnetConfig.test.ts` (`testnetInstance` null under `node --test` for any `__radicaNative` value, `validTestnetInstance`, `delegateKeyFor` = blake3(hash) for empty params, pinned `8228aadd…`/`a37622a9…`); `npm test` 1152/1152, `npm run build` green, `check-no-testnet` passes on `ui/dist`, cargo 142 lib + 1, clippy the 4 old warnings. E2E (port 7560): B with no testnet → "No testnet runs on 127.0.0.1:7560: start `nix run .#desktop-testnet` (or `npm run testnet`) first." exit 1 (node script and `npm run app:testnet-b`); with A up, B opens "Radica (testnet B)", profile `.testnet/desktop-b` (`webview-testnet`, `webview-testnet-call`), not signed in as Alice, A stays Alice; closing B (exit 0) leaves the node answering; closing A stops it (port free, `node.pid` removed). **Fail**: B never connects (core-13 fail), so sign-in as Bob, A↔B messages and the A↔B call were not run.
  > test: (2026-12-13, re-run after core-13's fix, all through the TASK-094 harness, port 7520) unit: `testnetConfig.test.ts` +1, the packed wire bytes decoded with freenet-stdlib's own flatbuffers: normal build → empty params in both RegisterDelegate and ApplicationMessages (key `8228aadd…`), instance b → `radica-testnet-instance:b` in both (key `a37622a9…`), blake3(codeHash ‖ params) = key in every request (what the node checks), the pre-fix message (b's key, empty params) does not match. `npm test` 1171/1171, `npm run build` green, `check-no-testnet ui/dist` passes, cargo 142 lib + 1, clippy the 4 old warnings. E2E: B "Radica (testnet B)" at 1300,0 gets past "Connecting to Node…" ("Your node is online"), signs in through the Mock Viso as Bob (`#sidebar-name` "Bob (testnet)", key 8iih4m9s…) while A stays Alice, both still signed in after both apps restart; node logs: 0 "Delegate request refused" in every run (`runs/20261213-113946/shots/006-b-signed-in-bob.png`, `004-screen1.png`). Closing B (`ui/testnet/e2e/close-b.mjs`, exit 0): node pid alive, Radica answers 200, A unchanged; the teardown of A then stops the node (port free, `node.pid` removed). Profile in `.testnet-harness/testnet/desktop-b`; `~/.local/share/radica` unchanged. Messages and call: see the fail below. Call: rtc-node downloaded (into a scratch `XDG_DATA_HOME`, never `~/.local/share/radica`) and running for A and B (UDP/TCP on random ports, ws `127.0.0.1:39289` / `127.0.0.1:43091`); with a null ALSA device A's call window opens, B never rings, A's window closes again.
  > fail: (tester, 2026-12-13) a running app never shows the other user's new direct messages: `ui/testnet/e2e/two-users.mjs` on a fresh testnet → `B: "hello Bob from Alice 12:26:09" (not live within 60 s, nor after reopening the chat)` (`runs/20261213-122521`). Same in both directions with settled sessions (A→B "settled live A to B 5" not on B after 122 s; B→A not on A after 3 and 7 min); the messages are on the node: they show after the receiving app restarts (once after reopening the chat ~4 min later). Also the first DM sent seconds after B's sign-in stays "[Encrypted message - unable to decrypt]" on B even after restarts, while later ones decrypt. The call failure (B never rings) is likely the same cause, since call signals use the same inbox. No core task owns it: needs an architect reality check (two instances on one node vs. a general live-receive bug).
  > architect: (2026-12-13) a general bug, not the testnet: see "Reality check: live DMs"; fixed by core-15, core-16 (product), core-17, core-18 (harness audio/camera), checked by test-9.
  > test: (2026-12-13) fail closed by test-9: A↔B DMs arrive live (1.0–1.8 s), the first DM 6.4–6.6 s after B's sign-in is readable on B, the A→B call rings and connects; closing B keeps the node up. test-8 done.
- [x] [core] core-15: cause 1, per "Plan (core-15 … core-18)": `ui/src/network.ts` sends an explicit `SubscribeRequest` once per contract per socket after a GET with `subscribe` returned state (`getText`, `getRawWithKey(watch)`), fire and forget (rejection swallowed, never awaited by the reader, no gate), never overlapping a GET of the same key; `live` set only once it went out on the current socket; GET keeps `subscribe: true`; watchdog probe unchanged. Only `network.ts`.
  > core: (2026-12-13) `network.ts` `subscribeOnce` (per-socket `WeakMap`, waits out an outstanding GET of the key, `api.subscribe` kept pending in the stdlib so its Error reply never cascades, rejection swallowed; non-timeout rejection re-arms it); `live` set via `onSent` on the current socket only; a GET rejected by an Error naming its own key while that key's Subscribe was pending is re-sent once (`bySubscribe`).
- [x] [core] core-16 (after: core-15 for the `live` meaning): cause 2: `ui/src/logfold.ts` pure `dmRefStamps(entries, me)` (newest `dm_ref` per room, from me or the room's peer only); `ui/src/freenet.ts` `applyLog` forces `refreshLog("dm/<id>", true, true)` only for rooms whose stamp is newer than the one handled (in memory, seeded without forcing on the first fold after sign-in); `keysFresh` forces its refresh behind (`refresh(pk, true, true)`, `refreshLog("devices/<pk>", true)`), still once per `KEYS_FRESH_TTL_MS`.
  > core: (2026-12-13) `logfold.ts` `dmRefStamps(entries, me)` (uses `dmPeerOf`); `freenet.ts` `applyLog` forces `refreshLog("dm/<id>", true, true)` for a stamp newer than `dmRefHandled` (first inbox fold per identity only seeds, others stay unforced as before; reset when `setIdentity` changes persona); `keysFresh` forces `refresh(pk, due, true)` / `refreshLog("devices/<pk>", due)` only when `shouldRefreshKeys` is due (a first contact inside the TTL stays unforced).
- [x] [core] core-17: harness media isolation: `ui/scripts/harness-lib.mjs` `alsaNullConfig()` (pure), `harnessEnv` sets `ALSA_CONFIG_PATH` (new option `alsaConfig`), `RADICA_HARNESS=1`, `XDG_DATA_HOME=<.testnet-harness>/xdg-data`, drops the PulseAudio/PipeWire/JACK/ALSA card variables (add them to `HARNESS_ENV_DROP`); `ui/scripts/harness.mjs` writes `<run>/alsa.conf` before starting the runners and passes it; `HARNESS_USAGE` and the `two-users.mjs` header comment (drop the manual `ALSA_CONFIG_PATH` / `XDG_DATA_HOME` advice) updated. Check by hand that `aplay -D default`/`arecord -D default -d 1` with that env open the null device and that `ctl` does not error.
  > core: `alsaNullConfig()`, `alsaConfigPath`, `xdgDataDir`, `harnessPaths().alsaConf/.xdgData`; `harnessEnv` sets `ALSA_CONFIG_PATH` (option `alsaConfig`, defaults to the run's `alsa.conf`), `RADICA_HARNESS=1`, `XDG_DATA_HOME` (option `dataHome`), drops Pulse/PipeWire/JACK/ALSA card+config vars; `harness.mjs` writes `<run>/alsa.conf`. By hand (alsa-lib 1.2.16.1): `aplay`/`arecord -D default` rc 0 on the null PCM, no `/dev/snd` opened; `hw:0`/`plughw:0` "Unknown PCM". No `ctl.!default`: alsa-lib has no null ctl (`empty`/`remap` need a child, `hw card 99` fails), so a mixer open fails ("Invalid CTL default") without reaching a card; cpal/alsasink open only the PCM. Note: `aplay -L`-style card enumeration (`snd_card_next`) still opens `/dev/snd/controlC*` whatever the config; cpal's default devices do not enumerate. GStreamer: a live run showed the call window's WebKitWebProcess opening `/dev/video0`, `/dev/video1` (O_RDWR) and `/dev/snd/controlC0/1` even with mock capture on (WebKit's `GstDeviceMonitor`), and `GST_PLUGIN_FEATURE_RANK=<provider>:NONE` does not hide a provider from the monitor (1.28), so `harnessEnv` also points `GST_PLUGIN_SYSTEM_PATH(_1_0)` at `<run>/gst-plugins` (links to every plugin but `GST_BLOCKED_PLUGINS`: v4l2, v4l2codecs, uvc, libcamera, capture cards, alsa, pulse, pipewire, jack, oss, openal; `gstPluginLinks`, `gstSearchDirs`, `isBlockedGstPlugin`), `GST_REGISTRY(_1_0)=<run>/gst-registry.bin`, drops `GST_PLUGIN_PATH(_1_0)`, `GST_PLUGIN_FEATURE_RANK` and `NIX_PROFILES` (nixpkgs' GStreamer also scans `$NIX_PROFILES/lib/gstreamer-1.0`, where NixOS's PipeWire plugin lives); the harness refuses to start without `GST_PLUGIN_SYSTEM_PATH_1_0` (exit 2, set by `nix develop`). Evidence with core-18 below.
- [x] [core] core-18: WebKit mock capture: `apps/desktop/src/target.rs` `WebTarget.harness` from `RADICA_HARNESS=1` (override mode only, ignored without `RADICA_WEB_URL`); `apps/desktop/src/web.rs` enables `enable-mock-capture-devices` on the main webview and on each call window when set (Linux, `webkit2gtk` at wry's version); inline tests: parser table (absent, `1`, other values, ignored without `RADICA_WEB_URL`). `cargo test --manifest-path apps/Cargo.toml -p radica-desktop`, `cargo build` green.
  > core: `WebTarget.harness` + `with_harness(Option<&str>)` (exactly `"1"`, testnet only; `from_env` reads `RADICA_HARNESS`) and `mock_capture()` (testnet && harness); `web.rs` `harness_media` turns on and reads back `enable-mock-capture-devices` on the main webview (failure: exit 2) and each call window (failure: no call window), Linux/BSD via `webkit2gtk =2.0.2` `v2_38` (wry's pin); stderr says "Radica (harness): WebKit mock capture devices on". Test table `harness_mode_is_exactly_one_and_only_on_a_testnet`; 143 lib tests green, clippy at the 4 pre-existing warnings. Live (harness port 7540, run `20261213-132236`, whole tree under `strace -f -e trace=open,openat,openat2 -P <every /dev/video*, /dev/media0, /dev/snd/*>`, plus a 100 ms `/proc/<pid>/fd` scan of all 37 run processes and `inotifywait` on the same nodes): A's Voice call opened its call window ("Calling…", no microphone error), A's `radica` ran `cpal_alsa_in`/`cpal_alsa_out` (native mic on the null PCM), the call window's `enumerateDevices` = `[audioinput, videoinput]` and `getUserMedia({audio,video})` = "Mock audio device 1" / "Mock video device 1"; 0 device opens in strace, 0 media fds, 0 inotify opens; app env has `ALSA_CONFIG_PATH`, `RADICA_HARNESS=1`, `XDG_DATA_HOME=.testnet-harness/xdg-data`, no `PULSE_SERVER`/`PIPEWIRE_*`. The same check before the GStreamer filter (run `20261213-130820`) caught the call window's WebKitWebProcess opening `/dev/video0/1` and `/dev/snd/controlC0/1`. Open for test-9: B never rang within 120 s although B had written to Alice first (likely causes 1-2, core-15/16 not in this branch); the Debug view's "State running" text was not found (selector/text drift in `two-users.mjs`'s wait, rtc-node processes did run); GitHub's API answered 403 for the rtc-node download, so `.testnet-harness/xdg-data/radica/rtc-node/` was seeded with a copy of the binary.
- [x] [ui] ui-4 (after: core-15, core-16): `ui/src/updates.ts` entry at the top (2026-12-13): new direct messages, Secret Chat messages, call rings, feed and room changes now arrive live while Radica is open, instead of after a minute to ten minutes or a restart; a message sent right after someone signs in on a new device reaches it too. No `#guide-modal` change.
  > ui: (2026-12-13) separate `UPDATES` entry at the top (2026-12-13), above the sign-in fix entry (different bug): "Fixed: new messages arriving late" (DMs, Secret Chat, call rings, feed posts, room messages show as they arrive instead of up to 10 min or a restart; a message sent a few seconds after the peer's new-device sign-in is readable there). "A few seconds" rather than "right after" per cause 3 (the window is the propagation time); test-9 should confirm or reword. No `#guide-modal` change. `npm run build` green.
- [x] [test] test-9 (after: core-15, core-16, core-17, core-18, ui-4): regression first, shown failing on the pre-fix commit: `ui/tests/networkSubscribe.test.ts` with the fake api of `networkCrossReject.test.ts` (stdlib 0.4.0 queue rules; a `subscribe()` that never answers): `getText` of an existing contract sends exactly one `SubscribeRequest` for it, after its GET settled; a second `getText` on the same socket sends none; after the socket drops and reconnects it is sent again; none for a missing contract; the never-answered subscribe's 30 s timeout neither rejects the reader nor any other pending GET; `liveAge` is null until the Subscribe went out; an `UpdateNotification` reaches `onChange`. `ui/tests/logfold.test.ts` (or a new file) for `dmRefStamps` (stranger's `dm_ref` ignored, newest per room); `ui/tests/testnetHarness.test.ts`: `alsaNullConfig()`, `harnessEnv` sets `ALSA_CONFIG_PATH`/`RADICA_HARNESS`/`XDG_DATA_HOME` and drops the audio server variables. `npm test`, `npm run build`, `check-no-testnet` on `ui/dist`, `cargo test … -p radica-desktop`. Then **through the headless harness only** (port 7520 or a scratch port, never 7509/7510/`.testnet/`): `--fresh --b --script ui/testnet/e2e/two-users.mjs` passes with both DMs "live" and the first DM (sent ≥ 5 s after B's sign-in) readable on B, no "[Encrypted message"; `RADICA_E2E_CALL=1` run: A's call window opens (no microphone error), B rings, Accept connects (rtc-node ports noted); the run's env shows `ALSA_CONFIG_PATH` and no `PULSE_SERVER`, and the call window's devices are WebKit's mock ones. If the first DM still fails, note it here for a seed follow-up (cause 3), not a product change. Then finish test-8 and close the spec with test-6/test-7.
  > test: (2026-12-13) **Regression**: `ui/tests/networkSubscribe.test.ts` drives the real `connect()` and the real freenet-stdlib 0.4.0 `FreenetWsApi` over a fake WebSocket whose node decodes/encodes the stdlib's own flatbuffers (GET answers state or `client error: missing contract: <key>`, a GET's subscribe flag registers nothing, an explicit Subscribe registers the socket and is never answered, writes notify only explicit subscribers; the stdlib's 30 s timeout shortened for Subscribes only): 8 cases (one Subscribe after the GET's answer and `liveAge` null until then, none on a second read, UpdateNotification → `onChange(id, {delta})`, none for a missing contract, again after a socket drop, the timeout rejects neither the reader nor a pending GET and is not re-sent, a same-key Error re-sends the GET once and re-arms the Subscribe, never sent while a GET of the key is unanswered, `getRawWithKey` with/without `watch`). Against `network.ts` from `d2f94dd4^` (temp copy, restored): **1 pass / 7 fail** (e.g. "liveAge stays null until the Subscribe went out on this socket" expected false, actual true; the notification test expected 1, actual 0); current: 8/8. `ui/tests/dmWakeup.test.ts` (4): `dmRefStamps` table (stranger ignored, newest per room, Secret Chat rooms, bad bodies), the real `FreenetClient.applyLog` (first fold after sign-in unforced, newer `dm_ref` → `refreshLog("dm/<room>", true, true)` for that room only, a stranger's does not force, my other device's does, a new persona re-seeds), `keysFresh` (forced refresh + `devices/` once per `KEYS_FRESH_TTL_MS` per peer, unforced but awaited for a first contact inside the TTL); against `freenet.ts` from `9a6d1430^`: 1 pass / 3 fail. `testnetHarness.test.ts` +6: `alsaNullConfig`, `harnessEnv` media env (ALSA_CONFIG_PATH, RADICA_HARNESS, XDG_DATA_HOME, GST dirs/registry; Pulse/PipeWire/JACK/ALSA card, `GST_PLUGIN_PATH*`, `GST_PLUGIN_FEATURE_RANK`, `NIX_PROFILES` dropped; relative overrides refused), `gstPluginName`/`isBlockedGstPlugin`, `gstPluginLinks`, `gstSearchDirs` (null without a system path), `harnessPaths`. `npm test` 1189/1189, `npm run build` green, `check-no-testnet ui/dist` passes, `cargo test -p radica-desktop` 143 lib + 1 (incl. `harness_mode_is_exactly_one_and_only_on_a_testnet`), clippy the 4 old warnings.
  > test: (2026-12-13) **E2E, headless harness only** (port 7570, `--fresh --b`, `RADICA_E2E_CALL=1`, whole tree under `strace -f --seccomp-bpf -e trace=open,openat,openat2 -P` every `/dev/video*`, `/dev/media0`, `/dev/snd/*` node, plus a 100 ms `/proc/<pid>/fd` scan of every run process; final run `runs/20261213-135330` exit 0): A Alice, B Bob; first DM sent 6.6 s after B's sign-in, live on B in 1.8 s and readable (no "[Encrypted message"); B→A live in 1.0 s (runs 2–4: 1.0–1.8 s, first DM always readable, so no seed follow-up for cause 3; ui-4's "a few seconds after" kept); node log without "Delegate request refused"; rtc-node downloaded by the app from GitHub into `.testnet-harness/xdg-data/radica/rtc-node/` (no seeding needed), running on both (ws `127.0.0.1:41915/v3` / `127.0.0.1:43517/v3`); A's call window "Waiting for the call…" (no microphone error), B rings in 0.5 s ("Incoming voice call"), Accept → both "Connected · Audio only", B's call window `getUserMedia` = "Mock audio device 1" / "Mock video device 1", Hang up → both call windows close, B "Call ended"; closing B keeps the node (200) and A as Alice. Media: 0 device opens in strace, 0 media fds (runs 1–4: 1048–1830 scans, up to 612k fds), `cpal_alsa_in/out` threads in both apps (null PCM); every run process has `ALSA_CONFIG_PATH=<run>/alsa.conf`, `RADICA_HARNESS=1`, `XDG_DATA_HOME=.testnet-harness/xdg-data`, `GST_PLUGIN_SYSTEM_PATH_1_0=<run>/gst-plugins`, `DISPLAY=:1`, no `PULSE_SERVER`/`PIPEWIRE_*`/`JACK_*`/`ALSA_CARD`/`NIX_PROFILES`/`WAYLAND_DISPLAY`. Test-script fixes (`two-users.mjs`): the Debug view is opened through the DOM (its rail button sits behind More, the pointer click left Settings on screen) and the state is read from `#debug-rtc-dl`; the call step is a self-contained exported `call(h)` (for TASK-097 core-4's `call.mjs`) with a call-window inspector eval, status checks and a verified press (pointer, else focus + Return). Harness notes (not product, not fixed here): a pointer click into a call window never reached its button on Xvfb (Return did), and a click at the pixel where the pointer already is makes `xdotool mousemove --sync` wait out the 15 s timeout (`harness.mjs` `click`). `~/.config/freenet/website-keys` and `~/.radica` absent before/after, `~/.local/share/radica` identical (mtimes, sizes, storage.json `09dba280…`), real node pid 1822188 unchanged, 7509/7510/`.testnet/` untouched.
