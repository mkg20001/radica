# TASK-021: Living Tree — center-out balanced canopy layout

## Reality check (2026-11-29)
- Confirmed in `ui/src/treeGraph.ts:483-534`: `boughEntries` is sorted descending by `posts.length` (then `memberCount`) and sliced to `MAX_BOUGHS = 8`, then mapped linearly with `idx / (boughCount - 1)` from `-Math.PI * 0.84` to `-Math.PI * 0.16`. As a result, the largest bough (`Thoughts` in the maintainer's screenshot) sits at the far bottom-left (`-151°`) and the heaviest communities cluster on the left side while the right side stays sparse.
- Confirmed `fallbackBoughId = boughEntries[0][0]` (`ui/src/treeGraph.ts:487`) relies on `boughEntries` being sorted descending so dropped boughs fall back to the busiest bough; this must be captured before center-out arrangement.
- Confirmed `renderTreeSvg` (`ui/src/treeGraph.ts:1006-1020`) uses `boughs.indexOf(b) % 2 === 0 ? -1 : 1` for the bough Bezier bend and draws `84×20` pills (`x - 42`, `y - 11`), matching `treePage.ts:114` (`simRects`). Keeping `boughs` ordered left-to-right preserves the exact `idx % 2` curve bend between `buildTreeGraph` (`boughCtrlMap`) and `renderTreeSvg`.
- Confirmed `ui/tests/treeSim.test.ts` and `ui/tests/treeGraph.test.ts` do not assert old left-aligned bough angles.

## Context & Goal
In `ui/src/treeGraph.ts`, `buildTreeGraph` currently sorts `boughEntries` by post count descending and maps `idx` linearly across `[-0.84π, -0.16π]`. Because `Thoughts` and the busiest communities have the most posts, all heavy boughs pile onto the far left while smaller boughs sit sparsely on the right, making the Living Tree look lop-sided and crowding lower-left nodes against the horizon and neighboring branches.

Centering the busiest bough at the vertical crown (`-90°`) and alternating the remaining boughs symmetrically outward left and right, with activity-weighted angular gaps and a parabolic crown dome, creates a balanced botanical silhouette and gives busy boughs more room to spread.

## Requirements
1. Export pure `layoutCanopyBoughs(postCounts: readonly number[]): BoughSlot[]` in `ui/src/treeGraph.ts`.
2. Busiest bough sits at the vertical crown (`-Math.PI / 2`) for `n >= 3` (and `n === 1`), and closest to `-Math.PI / 2` for `n === 2`; remaining boughs alternate left/right outward in descending activity order, returned left-to-right with strictly increasing angles.
3. Weighted angular gaps (`1 + Math.sqrt(count) * 0.55`) give busier boughs wider clearance; `halfSpan` scales smoothly from `0.22π` (`n = 3`) to `0.36π` (`n >= 7`).
4. Parabolic crown dome length (`baseLen + domeBonus`) keeps bough label pills (`84×20`) non-overlapping (even when all boughs have equal post counts) and safely inside the canopy top (`y >= -340` in `full`/`canopy` viewBoxes).
5. `fallbackBoughId` continues to point to the busiest bough (captured before center-out arrangement).
6. `renderTreeSvg` scales each bough's `stroke-width` subtly by relative `postCount` so the central main leader looks stouter than small outer limbs.
7. Docs & verification per `AGENTS.md`: `ui/src/updates.ts` (`2026-11-29`), `ui/index.html` (`#guide-modal`), `CONTEXT.md`, `CHANGELOG.md`, unit tests in `ui/tests/treeGraph.test.ts`, `npm test`, `npm run build`, `graphify update .`.

## Status
🟢 DONE (2026-11-29)

## Plan

### `[core]` (`ui/src/treeGraph.ts`)
- Export `BoughSlot` (`{ rank: number; angle: number; centerDev: number }`) and pure `layoutCanopyBoughs(postCounts: readonly number[]): BoughSlot[]`.
  - `n === 0` → `[]`; `n === 1` → `[{ rank: 0, angle: -Math.PI / 2, centerDev: 0 }]`.
  - `n === 2` → rank `0` at `-Math.PI * 0.54`, rank `1` at `-Math.PI * 0.33` (busiest closer to `-π/2`, strictly increasing angles).
  - `n >= 3` → rank `0` centered at `-Math.PI / 2`, remaining ranks alternating left (`1, 3, 5, ...` reversed left-to-right) and right (`2, 4, 6, ...`), spanned across `halfSpan = Math.PI * Math.min(0.36, 0.22 + (n - 3) * 0.035)` using activity-weighted gaps `(w(a) + w(b)) / 2` where `w(r) = 1 + Math.sqrt(Math.max(0, postCounts[r] ?? 0)) * 0.55`.
- Update `buildTreeGraph`:
  - Capture `selectedBoughIds` and `fallbackBoughId = boughEntries[0][0]` before center-out layout.
  - Compute `boughSlots = layoutCanopyBoughs(boughEntries.map(([, info]) => info.posts.length))` and build `boughs` in left-to-right slot order.
  - Compute parabolic dome length `fullLength = baseLen + domeBonus` (`baseLen = 84 + Math.min(64, Math.sqrt(info.posts.length) * 12 + stage.index * 4)`, `domeBonus = (1 - Math.pow(slot.centerDev, 0.75)) * 48`).
- Update `renderTreeSvg`:
  - Scale each bough's `stroke-width` subtly by relative `postCount` (`weightScale = maxBoughPosts > 0 ? 0.72 + 0.48 * Math.sqrt(b.postCount / maxBoughPosts) : 1`, clamped at `>= 2.2`).

### `[ui]` (`ui/src/updates.ts`, `ui/index.html`)
- `ui/src/updates.ts`: prepend a `2026-11-29` entry at the top of `UPDATES` describing the balanced center-out Living Tree canopy.
- `ui/index.html`: update `#guide-modal` to note that the Living Tree centers the busiest bough (such as **Thoughts**) at the crown with other boughs balanced outward symmetrically.

### Moderation (all 3 layers, `AGENTS.md`)
- No new user-generated content type, storage format, or display surface is introduced; all existing Layer 1/2/3 moderation filtering runs prior to `buildTreeGraph` and remains unchanged.

### Domain language (`CONTEXT.md`)
- Document `Living Tree Center-Out Canopy Layout (2026-11-29)` under `## Decisions` in `CONTEXT.md`.

### `[test]` (`ui/tests/treeGraph.test.ts`, `CHANGELOG.md`)
- Unit tests for `layoutCanopyBoughs` (`n = 0..8`, busiest centered, strictly increasing angles, weighted clearance), `buildTreeGraph` canopy balance (busiest centered near `x = 0`, `fallbackBoughId` preserved, non-overlapping `84×20` bough pills even with equal counts, canopy top bounds `y >= -340`), and `renderTreeSvg` weighted bough strokes.
- Run `npm test`, `npm run build`, `graphify update .`, add `CHANGELOG.md` entry under `5.8.0`, and close `tasks/021-living-tree-centered-canopy.md` and `ISSUES.md`.

## Tasks
- [x] [core] core-1: ui/src/treeGraph.ts: export BoughSlot and layoutCanopyBoughs(postCounts), wire center-out weighted canopy placement and dome bough lengths in buildTreeGraph (preserving fallbackBoughId = busiest bough and left-to-right boughs order), and scale bough stroke-width by relative postCount in renderTreeSvg.
- [x] [ui] ui-1: ui/src/updates.ts (prepend 2026-11-29 entry for balanced centered Living Tree canopy) and ui/index.html (#guide-modal Living Tree bullet).
- [x] [test] test-1: ui/tests/treeGraph.test.ts: unit tests for layoutCanopyBoughs (n=0..8, busiest centered, strictly increasing angles, weighted clearance), buildTreeGraph canopy balance (busiest bough centered at x≈0, fallbackBoughId preserved, non-overlapping bough pills even with equal counts, top-edge bounds), and renderTreeSvg weighted bough strokes. (after: core-1)
- [x] [test] test-2: run npm test, npm run build, graphify update ., verify AGENTS.md checklist, add CHANGELOG.md entry under 5.8.0, and mark TASK-021 🟢 DONE (2026-11-29) in tasks/021-living-tree-centered-canopy.md and ISSUES.md. (after: core-1, ui-1, test-1)
