// Run with: npm test
// TASK-129 test-1: docs/STACK.md stays honest: the repo paths it names exist, its relative links (and their anchors)
// resolve, its Mermaid diagrams are fenced ```mermaid, closed and summed up in a text line, the legend defines the
// three markers, the 13 sections are there in order and no line numbers crept in.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOC = path.join(ROOT, "docs/STACK.md");
const TOPS = fs.readdirSync(ROOT).filter((n) => !n.startsWith(".") || n === ".github");
const SECTIONS = [
  "1. Legend", "2. The pieces", "3. Accounts and keys", "4. Several keys per account", "5. How a post is written",
  "6. How a post is read", "7. A browser without a node", "8. Outside Freenet",
  "9. Comment bridge for third-party sites", "10. What you would copy for another app", "11. Traps we hit",
  "12. Where in the code", "13. Not verified",
];
const MERMAID_START = /^(flowchart|graph|sequenceDiagram)\b/;
// GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens.
const slug = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

function problems(s: string): string[] {
  const bad: string[] = [];
  for (const [, t] of s.matchAll(/`([^`\n]+)`/g)) {
    const p = t.replace(/:\d+(-\d+)?$/, "");
    const repoPath = (p.includes("/") && TOPS.includes(p.split("/")[0])) || /^[\w.-]+\.md$/.test(p);
    if (repoPath && !fs.existsSync(path.join(ROOT, p))) bad.push(`missing path ${p}`);
  }
  for (const [, href] of s.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(href)) continue;
    const [file, anchor] = href.split("#");
    const target = file ? path.resolve(path.dirname(DOC), file) : DOC;
    if (!fs.existsSync(target)) { bad.push(`broken link ${href}`); continue; }
    if (anchor && ![...fs.readFileSync(target, "utf8").matchAll(/^#+ (.+)$/gm)].some((m) => slug(m[1]) === anchor)) {
      bad.push(`broken anchor ${href}`);
    }
  }
  const lines = s.split("\n");
  let lang: string | null = null, at = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (lang === null) {
      if (l.startsWith("```")) [lang, at] = [l.slice(3).trim(), i];
      else if (MERMAID_START.test(l)) bad.push(`Mermaid outside a fence, line ${i + 1}`);
      continue;
    }
    if (l !== "```") continue;
    const first = lines[at + 1];
    if (lang !== "mermaid" && MERMAID_START.test(first)) bad.push(`Mermaid not fenced \`\`\`mermaid, line ${at + 1}`);
    if (lang === "mermaid") {
      if (!/^(flowchart|sequenceDiagram)\b/.test(first)) bad.push(`Mermaid block starts with "${first}", line ${at + 1}`);
      const next = lines.slice(i + 1).find((x) => x.trim() !== "");
      if (!next || next.startsWith("#") || next.startsWith("```")) bad.push(`no text summary after the block at line ${at + 1}`);
    }
    lang = null;
  }
  if (lang !== null) bad.push(`unclosed fence, line ${at + 1}`);
  const legend = s.split(/^## 2\./m)[0];
  for (const m of ["code", "docs", "open"]) {
    if (!new RegExp(`^- \\*\\*\\[${m}\\]\\*\\*: \\S`, "m").test(legend)) bad.push(`legend does not define [${m}]`);
  }
  const heads = [...s.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  if (heads.join("|") !== SECTIONS.join("|")) bad.push(`sections: ${heads.join(" | ")}`);
  for (const [m] of s.matchAll(/\.(ts|rs|js|mjs|md|json|java|sol):\d+/g)) bad.push(`line number ${m}`);
  return bad;
}

const doc = fs.readFileSync(DOC, "utf8");

test("docs/STACK.md: paths, links, Mermaid fences, legend and sections hold", () => {
  assert.deepEqual(problems(doc), []);
  assert.equal(doc.match(/^```mermaid$/gm)?.length, 3, "diagrams D1-D3");
});

test("the check bites: a missing path, an unfenced or unclosed diagram, a lost summary or section", () => {
  assert.ok(problems(doc.replace("`ui/src/network.ts`", "`ui/src/nope.ts`")).includes("missing path ui/src/nope.ts"));
  assert.ok(problems(doc.replace("](../ui/src/)", "](../ui/nope/)")).includes("broken link ../ui/nope/"));
  assert.ok(problems(doc.replace("#5-publish-to-freenet", "#5-nope")).includes("broken anchor ../README.md#5-nope"));
  assert.match(problems(doc.replace("```mermaid\nflowchart LR", "```\nflowchart LR")).join(), /not fenced ```mermaid/);
  assert.match(problems(doc.replace("```mermaid\nsequenceDiagram", "sequenceDiagram")).join(), /Mermaid outside a fence/);
  assert.match(problems(doc.replace('without token"| SN\n```', 'without token"| SN')).join(), /unclosed fence/);
  assert.match(problems(doc.replace("```mermaid\nflowchart LR", "```mermaid\ngraph LR")).join(), /starts with "graph LR"/);
  assert.match(problems(doc.replace(/(```\n\n)In words: the visitor's[^\n]*/, "$1## 14. Extra")).join(), /no text summary/);
  assert.match(problems(doc.replace("## 9. Comment bridge", "## 9. Comment bridges")).join(), /sections:/);
  assert.match(problems(doc.replace("- **[open]**: not verified", "- [open] not verified")).join(), /\[open\]/);
  assert.match(problems(doc + "\nsee `ui/src/main.ts:12`\n").join(), /line number/);
});
