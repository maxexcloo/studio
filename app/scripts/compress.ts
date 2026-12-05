/// <reference types="node" />
// Writes Brotli and gzip copies beside each text file in dist/ that they shrink; Studio sends
// them to browsers that accept them.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const compressible = /\.(?:css|html|js|json|map|mjs|svg|txt|wasm|webmanifest)$/i;
// Below this, the saving does not pay for the extra file and header.
const MIN_BYTES = 1024;

const dist = new URL("../dist/", import.meta.url).pathname;
for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
  const file = join(entry.parentPath, entry.name);
  if (!entry.isFile() || !compressible.test(file)) continue;
  const source = readFileSync(file);
  if (source.length < MIN_BYTES) continue;
  const copies = {
    br: brotliCompressSync(source, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    }),
    gz: gzipSync(source, { level: constants.Z_BEST_COMPRESSION }),
  };
  for (const [suffix, copy] of Object.entries(copies)) {
    if (copy.length < source.length) writeFileSync(`${file}.${suffix}`, copy);
  }
}
