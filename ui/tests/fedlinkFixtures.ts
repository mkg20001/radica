// Loads fedlink's Rust-made test vectors (`fixtures/fedlink/`). The generator writes the test keys' public halves
// as `{{<who>.<base58|public>}}` placeholders (no key-shaped literals for secret scanners); expanded here from keys.json.
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`./fixtures/fedlink/${name}.json`, import.meta.url), "utf8");
const KEYS: Record<string, Record<string, string>> = JSON.parse(read("keys"));

export function fx(name: string) {
  const text = read(name).replace(/\{\{(\w+)\.(base58|public)\}\}/g, (m, who, form) => {
    const v = KEYS[who]?.[form];
    if (typeof v !== "string") throw new Error(`fixture ${name}: unknown placeholder ${m}`);
    return v;
  });
  return JSON.parse(text);
}
