import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => {
  // `npm run dev` proxies Studio's routes to a running Studio, such as http://127.0.0.1:8787.
  const target = command === "serve" ? process.env.STUDIO_ORIGIN : undefined;
  if (command === "serve" && !target) throw new Error("Set STUDIO_ORIGIN to a running Studio");
  return {
    build: { emptyOutDir: true, outDir: "dist", target: "es2023" },
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      // Whole path segments only, so a source file whose path merely starts with one stays with
      // Vite. Studio accepts changes only from its own origin, which the proxy stands in for.
      proxy: Object.fromEntries(
        ["api", "mcp", "share"].map((path) => [
          `^/${path}(?:/|$)`,
          { target, headers: { origin: target! } },
        ]),
      ),
    },
  };
});
