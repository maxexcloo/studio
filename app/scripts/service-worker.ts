/// <reference types="node" />
// Builds dist/sw.js beside the web export with the shell it precaches: the page and the files it
// loads up front. Lazy route chunks are cached the first time they load.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { build } from "esbuild";

const dist = new URL("../dist/", import.meta.url);
const worker = new URL("../../web/src/pwa/", import.meta.url);
const page = readFileSync(new URL("index.html", dist), "utf8");
const files = [...page.matchAll(/(?:src|href)="(\/_expo\/[^"]+)"/g)].map((match) => match[1]);
const shell = ["/", ...new Set(files)].toSorted();

const hash = createHash("sha256").update(shell.join("\n"));
for (const file of ["sw.ts", "routing.ts"]) hash.update(readFileSync(new URL(file, worker)));

await build({
  bundle: true,
  define: {
    __SHELL__: JSON.stringify(shell),
    __VERSION__: JSON.stringify(hash.digest("hex").slice(0, 12)),
  },
  entryPoints: [new URL("sw.ts", worker).pathname],
  format: "iife",
  logLevel: "warning",
  minify: true,
  outfile: new URL("sw.js", dist).pathname,
  target: "es2023",
});
