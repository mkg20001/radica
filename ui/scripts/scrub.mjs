// The artifact safety net of the e2e runners (TASK-097 ci-e2e.mjs, TASK-100 matrix-bridge-e2e.mjs): replace every
// secret in the files under a directory before it becomes a CI artifact.
import fs from "node:fs";
import path from "node:path";
import { REDACTED } from "./ci-e2e-lib.mjs";
import { CHECKOUT_ROOT } from "./testnet-lib.mjs";

/** Replace any of `secrets` (strings) in the files under `dir` with `REDACTED`; `log(message)` names each file changed
 *  (checkout-relative) or that could not be read. Files over 64 MiB are left alone (no secret is expected anywhere;
 *  this is the safety net). Nothing to do without secrets or without `dir`. */
export function scrubDir(dir, secrets, log = () => {}, root = CHECKOUT_ROOT) {
  const list = (secrets ?? []).filter((s) => typeof s === "string" && s.length);
  if (!list.length || !dir || !fs.existsSync(dir)) return;
  const needles = list.map((x) => Buffer.from(x, "utf8"));
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        try {
          if (fs.statSync(p).size > 64 * 1024 * 1024) continue;
          const b = fs.readFileSync(p);
          if (!needles.some((n) => b.includes(n))) continue;
          let out = b;
          for (const n of needles) {
            const parts = [];
            let at = 0;
            for (let i = out.indexOf(n); i !== -1; i = out.indexOf(n, at)) {
              parts.push(out.subarray(at, i), Buffer.from(REDACTED));
              at = i + n.length;
            }
            parts.push(out.subarray(at));
            out = Buffer.concat(parts);
          }
          fs.writeFileSync(p, out);
          log(`redacted a secret in ${path.relative(root, p)}`);
        } catch (err) {
          log(`cannot scrub ${path.relative(root, p)}: ${err.message}`);
        }
      }
    }
  };
  walk(dir);
}
