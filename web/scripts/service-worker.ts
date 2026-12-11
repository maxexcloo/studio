// Builds dist/sw.js beside the web app with the shell it precaches: the page and the files it
// loads up front. Lazy route chunks are cached the first time they load. Run from an app's directory.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { build } from "vite";

import { entryBase, entryFiles } from "./entry.ts";

const worker = new URL("../src/pwa/", import.meta.url);
const base = entryBase();
const shell = [base, ...entryFiles().map((file) => `${base}${file}`)].sort();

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
    outDir: `${process.cwd()}/dist`,
    target: "es2023",
  },
  configFile: false,
  define: {
    __SHELL__: JSON.stringify(shell),
    __VERSION__: JSON.stringify(hash.digest("hex").slice(0, 12)),
  },
  logLevel: "warn",
});
