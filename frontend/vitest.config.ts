import { defineConfig } from "vitest/config";

// Solid's browser build, so a test can follow signals as the app does (its server build doesn't).
export default defineConfig({
  ssr: { resolve: { conditions: ["browser"] } },
  test: { isolate: false, server: { deps: { inline: [/solid/] } } },
});
