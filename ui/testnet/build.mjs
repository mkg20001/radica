// Builds the testnet's own pieces (TASK-093) into a `.testnet` directory:
//   <dir>/build/seed.mjs        the seed (seed.ts + Radica's client code), one Node file, as cli/build.mjs bundles the chat
//   <dir>/build/persona.mjs     the persona driver (personaDriver.ts, TASK-100), bundled the same way
//   <dir>/web/viso-mock/        the mock Viso web container: main.js (browser ESM), index.html, style.css
// Usage: node ui/testnet/build.mjs <testnetDir>
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname; // a URL pathname reads /D:/… on Windows
const dir = process.argv[2] ? resolve(process.argv[2]) : null;
if (!dir) {
  console.error("usage: node ui/testnet/build.mjs <testnetDir>");
  process.exit(2);
}

// Vite's `*.wasm?url` imports (the contracts' code) become data: URLs, which Node's fetch reads as the browser reads the URL
const wasmAsDataUrl = {
  name: "wasm-url",
  setup(b) {
    b.onResolve({ filter: /\.wasm\?url$/ }, (a) => ({ path: resolve(a.resolveDir, a.path.slice(0, -4)), namespace: "wasm-url" }));
    b.onLoad({ filter: /.*/, namespace: "wasm-url" }, (a) => ({
      contents: `export default "data:application/wasm;base64,${readFileSync(a.path).toString("base64")}";`,
      loader: "js",
    }));
  },
};

const mockSrc = join(here, "viso-mock");
const statics = ["index.html", "style.css"];
const absent = statics.filter((f) => !existsSync(join(mockSrc, f)));
if (absent.length) {
  console.error(`testnet build: ui/testnet/viso-mock/ lacks ${absent.join(", ")}`);
  process.exit(1);
}

// the seed, and the persona driver (TASK-100: one long-lived persona over JSON lines, for the Matrix bridge e2e)
const nodeEntries = { "seed.mjs": "seed.ts", "persona.mjs": "personaDriver.ts" };
for (const [out, entry] of Object.entries(nodeEntries)) {
  await build({
    entryPoints: [join(here, entry)],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: join(dir, "build", out),
    plugins: [wasmAsDataUrl],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: "warning",
  });
}

const mockOut = join(dir, "web", "viso-mock");
rmSync(mockOut, { recursive: true, force: true });
mkdirSync(mockOut, { recursive: true });
await build({
  entryPoints: [join(mockSrc, "main.ts")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  outfile: join(mockOut, "main.js"),
  logLevel: "warning",
});
for (const f of statics) copyFileSync(join(mockSrc, f), join(mockOut, f));
console.log(`testnet build: ${join(dir, "build", "seed.mjs")}, ${join(dir, "build", "persona.mjs")} and ${mockOut}`);
