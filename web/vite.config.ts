import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Builds sw.js beside the app with the shell it precaches: the page and the entry's static
 * imports. Lazy chunks, plugins included, are cached the first time they load.
 */
function serviceWorker(): Plugin {
  let shell: string[] = [];
  return {
    apply: "build",
    generateBundle(_options, bundle) {
      const files = new Set<string>();
      const add = (name: string) => {
        const file = bundle[name];
        if (!file || files.has(name)) return;
        files.add(name);
        if (file.type !== "chunk") return;
        file.imports.forEach(add);
        file.viteMetadata?.importedCss.forEach((css) => files.add(css));
      };
      for (const [name, file] of Object.entries(bundle))
        if (file.type === "chunk" && file.isEntry) add(name);
      shell = ["/", ...[...files].toSorted().map((name) => `/${name}`)];
    },
    name: "studio-service-worker",
    async writeBundle(options) {
      const hash = createHash("sha256").update(shell.join("\n"));
      for (const file of ["src/pwa/sw.ts", "src/pwa/routing.ts"]) hash.update(readFileSync(file));
      const version = hash.digest("hex").slice(0, 12);
      await build({
        build: {
          copyPublicDir: false,
          emptyOutDir: false,
          lib: {
            entry: "src/pwa/sw.ts",
            fileName: () => "sw.js",
            formats: ["iife"],
            name: "studioWorker",
          },
          outDir: options.dir,
        },
        configFile: false,
        define: { __SHELL__: JSON.stringify(shell), __VERSION__: JSON.stringify(version) },
        logLevel: "warn",
      });
    },
  };
}

export default defineConfig({
  build: { target: "es2023" },
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), serviceWorker()],
  resolve: {
    extensions: [".web.ts", ".web.tsx", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"],
  },
  server: { proxy: { "/api": "http://localhost:8787" } },
  test: { environment: "node" },
});
