import { readdirSync, readFileSync } from "node:fs";

// shortcut: concatenates ui/src/styles/*.css in name order instead of parsing style.css @imports; the TASK-049 concat check guards that order.
export function readStyleCss(): string {
  const dir = new URL("../src/styles/", import.meta.url);
  return readdirSync(dir).filter((f) => f.endsWith(".css")).sort().map((f) => readFileSync(new URL(f, dir), "utf8")).join("");
}
