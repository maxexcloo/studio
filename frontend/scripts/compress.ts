// Writes Brotli and gzip copies beside each text file in dist/ that they shrink; Studio sends
// them to browsers that accept them. Run from frontend/.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

// zlib works on libuv's pool, four threads unless it is told otherwise before its first use.
const workers = availableParallelism();
process.env.UV_THREADPOOL_SIZE ??= String(workers);

const compressible = /\.(?:css|html|js|json|map|mjs|svg|txt|wasm|webmanifest)$/i;
// Below this, the saving does not pay for the extra file and header.
const MIN_BYTES = 1024;

const files = (await readdir("dist", { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && compressible.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name));
const sources = (
  await Promise.all(files.map(async (file) => ({ file, source: await readFile(file) })))
).filter(({ source }) => source.length >= MIN_BYTES);

const copies = {
  br: (source: Buffer) =>
    promisify(brotliCompress)(source, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    }),
  gz: (source: Buffer) => promisify(gzip)(source, { level: constants.Z_BEST_COMPRESSION }),
};
// The largest first, so none is left running alone at the end.
const jobs = sources
  .toSorted((a, b) => b.source.length - a.source.length)
  .flatMap(({ file, source }) =>
    Object.entries(copies).map(([suffix, compress]) => async () => {
      const copy = await compress(source);
      if (copy.length < source.length) await writeFile(`${file}.${suffix}`, copy);
    }),
  );
const next = jobs.values();
await Promise.all(
  Array.from({ length: workers }, async () => {
    for (const job of next) await job();
  }),
);
