import { readFileSync } from "node:fs";

const page = () => readFileSync("dist/index.html", "utf8");

/** Where the app is served, with slashes either side: "/" or "/next/". */
export const entryBase = () => /(?:src|href)="(\/(?:next\/)?)assets\//.exec(page())![1]!;

/** The built files the page loads up front, relative to dist/: its scripts, preloads and stylesheets. */
export function entryFiles() {
  return [
    ...new Set(
      [...page().matchAll(/(?:src|href)="\/(?:next\/)?(assets\/[^"]+)"/g)].map((m) => m[1]!),
    ),
  ];
}
