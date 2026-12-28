import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import solid from "vite-plugin-solid";

/**
 * Gives the native app's list of symbols (`lib/host-symbols.ts`) its own copies of the icons, as
 * sharing them would split each into a file of its own for every browser.
 */
const hostIcons: Plugin = {
  name: "host-icons",
  enforce: "pre",
  async resolveId(source, importer) {
    if (!importer || !/\/host-symbols\.ts$|\?host$/.test(importer)) return;
    const icon = await this.resolve(source, importer.replace("?host", ""), { skipSelf: true });
    return icon && { ...icon, id: `${icon.id}?host` };
  },
};

export default defineConfig(({ command, mode }) => {
  // `npm run dev` proxies Studio's routes to a running Studio, such as http://127.0.0.1:8787.
  const target = command === "serve" ? process.env.STUDIO_ORIGIN : undefined;
  if (command === "serve" && !target) throw new Error("Set STUDIO_ORIGIN to a running Studio");
  return {
    build: {
      emptyOutDir: false,
      outDir: "dist",
      // A shared chat's page is a build of its own, which leaves the app's entry whole.
      rolldownOptions: { input: mode === "share" ? "share.html" : "index.html" },
      target: "es2023",
    },
    plugins: [hostIcons, solid(), tailwindcss()],
    server: {
      host: "127.0.0.1",
      // Studio accepts changes only from its own origin, which the proxy stands in for.
      proxy: Object.fromEntries(
        ["admin", "api", "mcp", "share"].map((path) => [
          `^/${path}(?:/|$)`,
          { target, headers: { origin: target! } },
        ]),
      ),
    },
  };
});
