import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    extensions: [".web.ts", ".web.tsx", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"],
  },
  test: { environment: "node" },
});
