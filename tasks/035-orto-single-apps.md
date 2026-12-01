# TASK-035: Orto mini-apps in the Apps launcher

## Context & Goal
Orto (scobru/orto, contract `ORTO_SITE`) now opens one part of itself on its own with `?app=` (scobru/orto PR #77): `notes`, `calendar`, `tasks`, `contacts`, `files` (with Photos), `secrets`. Same identity and data as the full Orto (Viso sign-in, Freenet key). The maintainer wants these reachable from Radica's Apps launcher as separate cards, like Workspace mini-apps, next to the existing "Organizer" (full Orto) card.

## Requirements
- Six launcher cards: Notes, Calendar, Tasks, Contacts, Files, Secrets, each launching `<origin>/v1/contract/web/<ORTO_SITE>/?app=<id>#/` (query before the hash). Product name "Orto" shown underneath, like the other cards; author `by @scobru`; sensible icons.
- `hrefOf` (`ui/src/ecosystem.ts`) gains an optional per-app query; apps without it are unchanged.
- `appId` is keyed on the contract key today: six cards sharing `ORTO_SITE` must still get distinct ids (pins, dedupe, search), while the existing "Orto"/Organizer card keeps its current id (saved pins must not break).
- Check every other place that reads `app.key` to build a URL or an identity (Copy button, "On Node" detection, footer, search, tests) so the mini-apps behave like the Organizer card.
- Docs: `updates.ts`, `#guide-modal` if it lists apps, `CHANGELOG.md`, `README.md` Ecosystem (Orto mini-apps), `CONTEXT.md` if a term is new.

## Status
🟢 DONE (2026-12-01)

## Reality check (2026-12-01)
- Not built: `ui/src/ecosystem.ts` has one Orto entry (`name: "Orto"`, `launcherLabel: "Organizer"`, `key: ORTO_SITE`); no query support, no mini-app cards; `updates.ts` and `git log` have nothing on Orto `?app=`.
- `hrefOf` always builds `<origin>/v1/contract/web/<key>/#/`; `appId` returns `app.key` (else a name slug). Six cards with `ORTO_SITE` would all get the Organizer's id today (one star pins all seven).
- Every reader of key/URL/id, checked:
  - Launcher grid `renderAppsLauncher` (`ui/src/main.ts` ~1128): id = `appId(app)` (pin star, custom remove), url = `hrefOf(app, origin)` (Launch, Copy `data-app-copy`), `app.key` only picks the "On Node" badge and "Launch ↗" label: correct as-is for mini-apps. No page change needed.
  - `filterLauncherApps`: pinned filter/sort by `appId`, "node" filter by `a.key`, search on name/launcherLabel/what/author/key: fine once `appId` is distinct.
  - Add custom site (`main.ts` ~1230): dedupes on `ECOSYSTEM.some(a.key === key)`; `ORTO_SITE` is already there, unchanged.
  - `ecosystemFooter` / `ecosystemCard` iterate `ECOSYSTEM` only.
  - There is no "installed" detection: "On Node" is just `app.key` set.
- `#guide-modal` (`ui/index.html` ~1767, "One home for Freenet apps") lists launcher apps by name: needs "Orto (and its Notes, Calendar, Tasks, Contacts, Files, Secrets mini-apps)".
- Tests: `ui/tests/ecosystem.test.ts` covers `hrefOf`, `appId`, `filterLauncherApps`, `LAUNCHER_APPS`; no id-uniqueness test yet.
- No product decision open. Moderation: these are static links to another app, no user content created or shown in Radica: the 3 layers do not apply.

## Plan
Reuse `EcosystemApp`, `hrefOf`, `appId`, `LAUNCHER_APPS` in `ui/src/ecosystem.ts`; no new module, no change to `main.ts`.

- `EcosystemApp` gains `query?: string` (no leading `?`, e.g. `"app=calendar"`): query string put before the hash when opening on the node.
- `hrefOf`: `${origin}/v1/contract/web/${key}/${query ? "?" + query : ""}#/`; apps without `query` produce the same string as before.
- `appId(app: Pick<EcosystemApp, "name" | "key" | "query">)`: `key` + `"?" + query` only when `query` is set, so the Organizer card and every saved pin keep their id. Pinned ids are plain strings in `radica_apps_pinned_<pubkey>`: nothing stored changes, no `legacy.ts` work.
- New exported `ORTO_MINI_APPS: EcosystemApp[]`, a separate list, NOT in `ECOSYSTEM` (keeps the footer, the Updates card and custom-site dedupe as they are: seven Orto links in the footer would be noise). Six entries, all `key: ORTO_SITE`, `repo: "https://github.com/scobru/orto"`, `author: "by @scobru"`, `category: "integrated"`, `group: "tools"`:
  | launcherLabel | name | query | icon |
  |---|---|---|---|
  | Notes | Orto Notes | app=notes | edit |
  | Calendar | Orto Calendar | app=calendar | calendar |
  | Tasks | Orto Tasks | app=tasks | check |
  | Contacts | Orto Contacts | app=contacts | users |
  | Files | Orto Files | app=files | folder |
  | Secrets | Orto Secrets | app=secrets | lock |
  `what`: one line each saying it opens that part of Orto alone, same sign-in and data as Orto (Files: "files and photos").
  `name` is "Orto <Part>", so the badge under the heading reads e.g. "Orto Calendar" (the tooltip and search hit stay unique); the heading is the `launcherLabel`.
- `LAUNCHER_APPS` = built-ins + `ECOSYSTEM` with `ORTO_MINI_APPS` placed right after the Orto entry (`flatMap` on `a.key === ORTO_SITE && !a.query`), so the cards sit next to Organizer.
- No signed messages, contracts or wire formats change. Moderation: N/A (see reality check).
- `CONTEXT.md`: new term **Orto mini-app** (Decisions).

## Tasks
- [x] [core] core-1: `ui/src/ecosystem.ts`: add `query?` to `EcosystemApp` (doc comment), use it in `hrefOf` and `appId` as in Plan, add exported `ORTO_MINI_APPS` (6 entries per the table), place them after the Orto entry in `LAUNCHER_APPS`. Do not add them to `ECOSYSTEM`.
- [x] [ui] ui-1: `ui/src/updates.ts` new top entry (2026-12-01): Apps launcher has Orto Notes, Calendar, Tasks, Contacts, Files (with Photos), Secrets as their own cards next to Organizer; open one part of Orto alone, same sign-in and data; pin each separately. `ui/index.html` `#guide-modal` "One home for Freenet apps" line: mention Orto's mini-apps. (after: none; no file shared with core-1)
- [x] [test] test-1: `ui/tests/ecosystem.test.ts`: `hrefOf` for a mini-app = `<origin>/v1/contract/web/<ORTO_SITE>/?app=calendar#/`; `hrefOf`/`appId` of the Organizer card unchanged (`appId` === `ORTO_SITE`); `appId` unique across `LAUNCHER_APPS`; the 6 mini-apps follow the Orto entry in `LAUNCHER_APPS` and are absent from `ECOSYSTEM`/`ecosystemFooter`; `filterLauncherApps(LAUNCHER_APPS, { query: "calendar" })` finds "Orto Calendar"; pinning one mini-app id pins only that card. (after: core-1)
- [x] [test] test-2: `npm test`, `npm run build`, `graphify update .`; `CHANGELOG.md` entry; `README.md` Ecosystem: Orto mini-apps line; close spec and `ISSUES.md` row. (after: test-1, ui-1)
