// Run with: npm test
// TASK-104 test-2 (ui-1): disabled controls on Identity → Fediverse look disabled. A source check of
// `src/styles/19-fediverse.css`: the disabled rule (opacity < 1, not-allowed), no hover / press effect on disabled
// `.btn-primary` / `.btn-secondary` (backgrounds reset to their theme tokens), the feed card action hover guarded by
// `:not(:disabled)`, and `GrayText` in forced colors. The computed look is checked by `testnet/e2e/fedi-nobridge.mjs`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles/19-fediverse.css", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/\/\*[\s\S]*?\*\//g, "");

type Rule = { selectors: string[]; decls: Map<string, string>; media: string | null };

/** Flat list of style rules, with the enclosing `@media` prelude (one level deep, enough for this file). */
function parseRules(src: string): Rule[] {
  const out: Rule[] = [];
  let i = 0;
  let media: string | null = null;
  let mediaDepth = -1;
  let depth = 0;
  let prelude = "";
  while (i < src.length) {
    const c = src[i++];
    if (c === "{") {
      const p = prelude.trim();
      prelude = "";
      if (p.startsWith("@media")) {
        media = p.slice(6).trim();
        mediaDepth = depth;
        depth++;
        continue;
      }
      const end = src.indexOf("}", i);
      const body = src.slice(i, end);
      i = end + 1;
      const decls = new Map<string, string>();
      for (const d of body.split(";")) {
        const at = d.indexOf(":");
        if (at > 0) decls.set(d.slice(0, at).trim(), d.slice(at + 1).trim());
      }
      // split the selector list on top-level commas (not inside :is(...) / :not(...))
      const selectors: string[] = [];
      let level = 0;
      let cur = "";
      for (const ch of p) {
        if (ch === "(") level++;
        if (ch === ")") level--;
        if (ch === "," && level === 0) {
          selectors.push(cur.trim().replace(/\s+/g, " "));
          cur = "";
        } else cur += ch;
      }
      selectors.push(cur.trim().replace(/\s+/g, " "));
      out.push({ selectors, decls, media });
    } else if (c === "}") {
      depth--;
      if (depth === mediaDepth) {
        media = null;
        mediaDepth = -1;
      }
      prelude = "";
    } else prelude += c;
  }
  return out;
}

const rules = parseRules(css);
const plain = rules.filter((r) => r.media === null);
const forced = rules.filter((r) => r.media !== null && /forced-colors:\s*active/.test(r.media));
const find = (list: Rule[], sel: string) => list.filter((r) => r.selectors.includes(sel));

test("parser sanity: the file has rules and a forced-colors block", () => {
  assert.ok(plain.length > 20);
  assert.ok(forced.length >= 2);
});

test("disabled buttons and inputs on the Fediverse tab: opacity < 1 and cursor not-allowed", () => {
  const hits = find(plain, "#identity-panel-fediverse :is(button, input):disabled");
  assert.equal(hits.length, 1, "one #identity-panel-fediverse :is(button, input):disabled rule");
  const r = hits[0];
  const opacity = Number(r.decls.get("opacity"));
  assert.ok(Number.isFinite(opacity) && opacity > 0 && opacity < 1, `opacity ${r.decls.get("opacity")}`);
  assert.ok(opacity <= 0.6, "faded enough to read as disabled (the app's other disabled controls use 0.4-0.6)");
  assert.equal(r.decls.get("cursor"), "not-allowed");
  // the old cursor-only rule and the separate follow-input rule are gone, so nothing re-enables the look
  for (const rr of plain)
    for (const s of rr.selectors)
      if (s.startsWith("#identity-panel-fediverse") && /:disabled/.test(s) && !/:hover|:active/.test(s))
        assert.ok(!rr.decls.has("opacity") || Number(rr.decls.get("opacity")) < 1, `${s} keeps opacity < 1`);
  assert.equal(find(plain, ".fedi-follow-row input:disabled").length, 0, "no separate follow-input disabled rule");
});

test("no hover or press effect on disabled .btn-primary / .btn-secondary: backgrounds reset to their tokens", () => {
  const primary = find(plain, "#identity-panel-fediverse .btn-primary:disabled:hover");
  assert.equal(primary.length, 1);
  assert.equal(primary[0].decls.get("background"), "var(--primary)");
  const secondary = find(plain, "#identity-panel-fediverse .btn-secondary:disabled:hover");
  assert.equal(secondary.length, 1);
  assert.equal(secondary[0].decls.get("background"), "var(--btn-secondary-bg)");
  const active = find(plain, "#identity-panel-fediverse :is(.btn-primary, .btn-secondary):disabled:active");
  assert.equal(active.length, 1);
  assert.equal(active[0].decls.get("transform"), "none");
  // the tokens they reset to exist in both themes
  const base = readFileSync(new URL("../src/styles/01-base.css", import.meta.url), "utf8");
  for (const token of ["--primary", "--btn-secondary-bg"])
    assert.ok((base.match(new RegExp(`^\\s*${token}:`, "gm")) ?? []).length >= 2, `${token} defined for light and dark`);
});

test("feed card actions: hover guarded by :not(:disabled), the disabled rule kept", () => {
  assert.equal(find(plain, ".fedi-card .fedi-action:hover").length, 0, "no unguarded .fedi-action:hover");
  const hover = find(plain, ".fedi-card .fedi-action:hover:not(:disabled)");
  assert.equal(hover.length, 1);
  assert.ok(hover[0].decls.has("background"));
  const disabled = find(plain, ".fedi-card .fedi-action:disabled");
  assert.equal(disabled.length, 1);
  assert.ok(Number(disabled[0].decls.get("opacity")) < 1);
  assert.equal(disabled[0].decls.get("cursor"), "progress");
});

test("forced colors: disabled fedi controls use GrayText at full opacity", () => {
  for (const sel of ["#identity-panel-fediverse :is(button, input):disabled", ".fedi-card .fedi-action:disabled"]) {
    const hits = find(forced, sel);
    assert.equal(hits.length, 1, `${sel} inside @media (forced-colors: active)`);
    assert.equal(hits[0].decls.get("color"), "GrayText", sel);
    assert.equal(hits[0].decls.get("opacity"), "1", sel);
  }
});

test("19-fediverse.css is the last @import in style.css, so its disabled rules win the cascade", () => {
  const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const imports = [...style.matchAll(/@import\s+["']?(?:url\()?["']?([^"')]+)/g)].map((m) => m[1]);
  assert.ok(imports.length > 1);
  assert.match(imports[imports.length - 1], /19-fediverse\.css$/);
});
