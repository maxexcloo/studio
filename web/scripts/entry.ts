import { readFileSync } from "node:fs";

/** The built files the page loads up front, relative to dist/: its scripts, preloads and stylesheets. */
export function entryFiles() {
  const page = readFileSync("dist/index.html", "utf8");
  return [
    ...new Set(
      [...page.matchAll(/(?:src|href)="\/(?:next\/)?(assets\/[^"]+)"/g)].map((m) => m[1]!),
    ),
  ];
}
