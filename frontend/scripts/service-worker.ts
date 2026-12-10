// Builds dist/sw.js beside the web app with the shell it precaches: the page and the files it
// loads up front. Lazy route chunks are cached the first time they load.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { build } from "vite";

import { entryFiles } from "../../web/scripts/entry.ts";

const worker = new URL("../../web/src/pwa/", import.meta.url);
const shell = ["/", ...entryFiles().map((file) => `/${file}`)].sort();

const hash = createHash("sha256").update(shell.join("\n"));
for (const file of ["sw.ts", "routing.ts"]) hash.update(readFileSync(new URL(file, worker)));

await build({
  build: {
    copyPublicDir: false,
    emptyOutDir: false,
    lib: {
      entry: new URL("sw.ts", worker).pathname,
      fileName: () => "sw.js",
      formats: ["iife"],
      name: "studioServiceWorker",
    },
    outDir: new URL("../dist/", import.meta.url).pathname,
    target: "es2023",
  },
  configFile: false,
  define: {
    __SHELL__: JSON.stringify(shell),
    __VERSION__: JSON.stringify(hash.digest("hex").slice(0, 12)),
  },
  logLevel: "warn",
});
