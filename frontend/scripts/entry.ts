import { readFileSync } from "node:fs";

/** The built files the page loads up front: its scripts, preloads and stylesheets. */
export function entryFiles() {
  const page = readFileSync(new URL("../dist/index.html", import.meta.url), "utf8");
  return [...new Set([...page.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map((m) => m[1]!))];
}
