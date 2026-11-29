# TASK-024: Update In-App Guide (`#guide-modal`) & Clean Up Retired River UI/Launcher Leftovers

## Context & Goal
River rooms and River-only DMs were retired in phase 2 (`BREAKING: River removed`, 2026-11-26), leaving only read-only local archives (`🌊 Old River rooms`) with owner migration to native Radica rooms. However, `#guide-modal` in `ui/index.html` and a couple of private-room/launcher UI spots still contain obsolete River claims (River contacts, River group blocks, removed River WASM contracts), stale WASM BLAKE3 hashes from pre-v2 builds, raw unrendered Markdown / an unescaped `<input>` tag in the Walkie-Talkie section, outdated `Identity → …` paths that moved to `Settings`, and missing coverage of recent features (Viso PoH / Ante badges, Appearance / Colour Theme / Interface Width, Activity dismissal persistence, video cancellation on exit).

## Requirements
1. **Launcher & Ecosystem (`core-1`: `ui/src/ecosystem.ts`)**:
   - Move built-in Chat into `RADICA_BUILTIN_APPS` (`name: "Chat"`, `builtInBtn: "open-chat-btn"`).
   - Mark `River` in `ECOSYSTEM` as `category: "affiliated"` (`what: "standalone Freenet group chat app"`) without `launcherLabel: "Chat"` or `builtInBtn: "open-chat-btn"`.
2. **In-App Guide & Modal Cleanup (`ui-1`: `ui/index.html`)**:
   - Remove retired River claims from `#guide-modal` (`River contacts`, `In River groups`, `River bridge delegate`, `River room contract`, and River from "Other Freenet apps it reads or writes"), while preserving `🌊 Old River rooms` and `"goes on your <b>public blocklist</b>"`.
   - Update WASM BLAKE3 hashes in `🧩 Contracts Radica uses on Freenet` to match `ui/src/wasm/*.wasm`.
   - Fix raw Markdown (`**`, backticks) and escape `<input capture="user">` in `📻 Push-to-Talk Walkie-Talkie & 🎥 Video Messages`.
   - Fix outdated `Identity` → `Settings` references for Translation and Offensive Words.
   - Add recent features in `#guide-modal`: Appearance/Colour Theme (including Cyan)/Interface Width, Viso PoH (`GitHub`/`Google`) + Ante (`Seeded`/`Forged`/`Veteran`) + Viso Persona Delegation in Trust badges, persistent Activity notification deletions, and video cancellation on exit/section switch (plus emoji in the Single Post View `<summary>`).
   - Remove dead hidden `#privroom-public-wrap` (`Public River channel`) and update `#join-privroom-input` placeholder.
3. **Updates Tab (`ui-2`: `ui/src/updates.ts`)**:
   - Prepend a `2026-11-29` entry summarizing the refreshed Guide and River UI/launcher cleanup.
4. **Tests & Verification (`test-1`, `test-2`)**:
   - Update `ui/tests/ecosystem.test.ts` and add `ui/tests/guide.test.ts` checking real WASM BLAKE3 hashes, absence of retired River claims/placeholders, and HTML hygiene in `#guide-modal`.
   - Run `npm test`, `npm run build` in `ui/`, `graphify update .` at repo root, update `CHANGELOG.md`, and close `TASK-024` in spec & `ISSUES.md`.

## Status
🟢 DONE (2026-11-29)

## Reality check (2026-11-29)
1. `ui/index.html:1629,1685,1754-1757` still document River contacts, River group blocking, `river.wasm` / `river_room_contract.wasm` hashes (deleted from `ui/src/wasm/`), and River contract R/W, while `ui/index.html:1877-1880` (`🌊 Old River rooms`) accurately describes read-only archive migration.
2. `ui/index.html:1749-1753` list stale BLAKE3 hashes for `contract.wasm` (`e2809fda…17a53367`), `log.wasm` (`1435c72b…563e956f`), `ante-delegate.wasm` (`f10f40a3…ce78925f`), and `ghostkey.wasm` (`1912d99e…5c526dc2`); only `media.wasm` (`393faa96…125d0762`) matched.
3. `ui/index.html:1851-1856` contain raw backticks, `**` bold markers, and an unescaped `<input capture="user">` element inside `#guide-modal`.
4. `ui/index.html:1730,1772` point to the Identity page instead of `Settings → Translate Posts Into` and `Settings → Offensive Words`.
5. `ui/index.html:2617-2625` (`#privroom-public-wrap`, unreferenced in `ui/src/`) and `ui/index.html:2732` (`#join-privroom-input` placeholder) retain retired River channel/invite copy.
6. `ui/src/ecosystem.ts:61` still classifies `River` as `category: "integrated"` with `launcherLabel: "Chat"` and `builtInBtn: "open-chat-btn"`, and `ui/tests/ecosystem.test.ts:129` asserts that shape.

## Plan
1. `[core]` `core-1`: Update `ui/src/ecosystem.ts` (`ECOSYSTEM` River entry → `affiliated`, add built-in `Chat` to `RADICA_BUILTIN_APPS`, update `launcherLabel` doc comment).
2. `[ui]` `ui-1`: Update `#guide-modal` and private-room modals in `ui/index.html` (remove retired River claims/dead markup, refresh WASM BLAKE3 hashes, fix HTML/Markdown in Walkie-Talkie section, fix `Settings` paths, add missing recent features).
3. `[ui]` `ui-2`: Prepend a `2026-11-29` entry in `ui/src/updates.ts`.
4. `[test]` `test-1`: Update `ui/tests/ecosystem.test.ts` and create `ui/tests/guide.test.ts`.
5. `[test]` `test-2`: Run `npm test`, `npm run build`, `graphify update .`, add `CHANGELOG.md` entry, and mark `TASK-024` `🟢 DONE (2026-11-29)` in spec & `ISSUES.md`.

## Tasks
- [x] [core] core-1: Reclassify River as external `affiliated` dApp and add built-in Chat in `ui/src/ecosystem.ts`
- [x] [ui] ui-1: Refresh `#guide-modal` and clean retired River modal leftovers in `ui/index.html`
- [x] [ui] ui-2: Prepend `2026-11-29` entry in `ui/src/updates.ts` (after: ui-1)
- [x] [test] test-1: Update `ui/tests/ecosystem.test.ts` and add `ui/tests/guide.test.ts` (after: core-1, ui-1)
- [x] [test] test-2: Run `npm test`, `npm run build`, `graphify update .`, update `CHANGELOG.md`, and close `TASK-024` in spec & `ISSUES.md` (after: ui-2, test-1)
