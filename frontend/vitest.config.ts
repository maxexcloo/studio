import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

// Solid compiles the components a test imports, on its browser build, so a test can follow signals as the app does (its server build doesn't).
export default defineConfig({
  plugins: [solid()],
  ssr: { resolve: { conditions: ["browser"] } },
  test: {
    isolate: false,
    server: { deps: { inline: [/solid/] } },
    // `test:server` asks a real Studio, so it keeps the real fetch.
    setupFiles: process.env.STUDIO_BINARY ? [] : ["./vitest.setup.ts"],
  },
});
