// Fails the build when what the page loads up front (its scripts and stylesheets) exceeds the
// gzip budget. Lazy route chunks are not counted.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

import { entryFiles } from "./entry.ts";

const BUDGET_KB = 450;
const dist = new URL("../dist/", import.meta.url);
const sizes = entryFiles().map((file) => ({
  file,
  kb: gzipSync(readFileSync(new URL(file, dist))).length / 1024,
}));
const total = sizes.reduce((sum, { kb }) => sum + kb, 0);

for (const { file, kb } of sizes) console.log(`${kb.toFixed(1).padStart(7)} KB  ${file}`);
console.log(`Entry: ${total.toFixed(1)} KB gzip of ${BUDGET_KB} KB`);
if (total > BUDGET_KB) process.exit(1);
