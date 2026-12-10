// Fails the build when what the page loads up front (its scripts and stylesheets) exceeds the
// gzip budget in KB, given as the argument. Lazy route chunks are not counted. Run from an app's directory.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

import { entryFiles } from "./entry.ts";

const BUDGET_KB = Number(process.argv[2]);
const sizes = entryFiles().map((file) => ({
  file,
  kb: gzipSync(readFileSync(`dist/${file}`)).length / 1024,
}));
const total = sizes.reduce((sum, { kb }) => sum + kb, 0);

for (const { file, kb } of sizes) console.log(`${kb.toFixed(1).padStart(7)} KB  ${file}`);
console.log(`Entry: ${total.toFixed(1)} KB gzip of ${BUDGET_KB} KB`);
if (total > BUDGET_KB) process.exit(1);
