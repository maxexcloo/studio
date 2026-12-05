// Fails the build when the entry (the page's scripts, preloads and styles) exceeds its gzip budget.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const BUDGET_KB = 150;
const dir = new URL("../build/", import.meta.url);
const page = readFileSync(new URL("index.html", dir), "utf8");
const files = [...page.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map(
  (match) => match[1] ?? "",
);
const bytes = files.reduce(
  (total, file) => total + gzipSync(readFileSync(new URL(file, dir))).length,
  0,
);
const kb = bytes / 1024;

console.log(`Entry: ${kb.toFixed(1)} KB gzip of ${BUDGET_KB} KB (${files.join(", ")})`);
if (kb > BUDGET_KB) process.exit(1);
