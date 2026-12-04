import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// Emits sw.js with the build's shell file list and version, so every build updates the worker.
function serviceWorker(): Plugin {
  return {
    name: "studio-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).map((name) => `/${name}`);
      const shell = ["/", "/manifest.webmanifest", "/icon.svg", ...files];
      const source = readFileSync(new URL("src/platform/sw.js", import.meta.url), "utf8");
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: source
          .replace("__SHELL__", JSON.stringify(shell))
          // The build time names the shell cache, so caches sort oldest to newest.
          .replace("__VERSION__", JSON.stringify(String(Date.now()))),
      });
    },
  };
}

export default defineConfig({
  build: { target: "es2023" },
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), serviceWorker()],
  preview: { allowedHosts: true },
  resolve: { alias: { "@": fileURLToPath(new URL("src", import.meta.url)) } },
});
