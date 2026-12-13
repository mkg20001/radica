// Fails when a build directory holds testnet settings (TASK-093): the marker string, or the mock Viso key / test PoH issuer
// key / local fedlink bridge key (TASK-105) of every testnet config of this checkout that exists: `.testnet/build/config.json` (interactive testnet) and
// `.testnet-harness/testnet/build/config.json` (the headless harness's testnet, TASK-094). Run on the normal `ui/dist` after `npm run build`.
// Usage: node ui/scripts/check-no-testnet.mjs [dir]   (default: ui/dist)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { TESTNET_MARKER } from "./testnet-define.mjs";

const UI = resolve(import.meta.dirname, "..");
const CONFIGS = [join(UI, "..", ".testnet", "build", "config.json"), join(UI, "..", ".testnet-harness", "testnet", "build", "config.json")];

/** The strings that must not appear in a normal build. */
export function forbiddenNeedles(configText) {
  const needles = [TESTNET_MARKER];
  if (configText) {
    try {
      const c = JSON.parse(configText);
      if (typeof c.visoKey === "string" && c.visoKey) needles.push(c.visoKey);
      for (const i of Array.isArray(c.pohIssuers) ? c.pohIssuers : []) if (typeof i?.spkiDerHex === "string" && i.spkiDerHex) needles.push(i.spkiDerHex);
      // the local fedlink bridge's key (a normal build carries only the default bridge's key, fedlinkConfig.ts)
      if (typeof c.fedlink?.bridgeKey === "string" && c.fedlink.bridgeKey) needles.push(c.fedlink.bridgeKey);
    } catch {}
  }
  return needles;
}

function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (e.isFile()) yield p;
  }
}

/** `[{ file, needle }]` for every forbidden string found under `dir`. */
export function findTestnetTraces(dir, needles) {
  const hits = [];
  const bufs = needles.map((n) => Buffer.from(n, "utf8"));
  for (const f of files(dir)) {
    const b = readFileSync(f);
    bufs.forEach((n, i) => {
      if (b.includes(n)) hits.push({ file: f, needle: needles[i] });
    });
  }
  return hits;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const dir = resolve(process.argv[2] ?? join(UI, "dist"));
  if (!existsSync(dir)) {
    console.error(`check-no-testnet: ${dir} does not exist (run npm run build first)`);
    process.exit(2);
  }
  const configs = CONFIGS.filter((f) => existsSync(f));
  // the marker once, then each config's keys
  const needles = [...new Set((configs.length ? configs : [null]).flatMap((f) => forbiddenNeedles(f ? readFileSync(f, "utf8") : "")))];
  const hits = findTestnetTraces(dir, needles);
  if (hits.length) {
    for (const h of hits) console.error(`check-no-testnet: ${relative(process.cwd(), h.file)} contains ${h.needle.length > 24 ? h.needle.slice(0, 24) + "…" : h.needle}`);
    process.exit(1);
  }
  console.log(`check-no-testnet: ${dir} has no testnet settings (${needles.length} string${needles.length === 1 ? "" : "s"} checked, ${configs.length} testnet config${configs.length === 1 ? "" : "s"} read)`);
}
