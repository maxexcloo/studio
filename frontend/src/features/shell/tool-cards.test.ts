// Every tool a plugin gives the assistant says how Chat reads its answer, if only as any other's.
import { globSync, readFileSync } from "node:fs";

import { expect, test } from "vitest";

const root = new URL("../../../../", import.meta.url);
const names = (id: string) =>
  globSync(`internal/plugins/${id}/**/*.go`, { cwd: root })
    .filter((file) => !file.endsWith("_test.go"))
    .flatMap((file) => [
      ...readFileSync(new URL(file, root), "utf8").matchAll(/"([a-z_]+)": *\{\s*Title:/g),
    ])
    .map((m) => m[1]!)
    .toSorted();
// Chat reads its own, and these plugins' answers read as whatever they hold.
const PLAIN = ["chat", "cloud", "mcp", "push", "shares"];
const cards = import.meta.glob<{ default: object }>("../*/tool-cards.ts");
const slots = import.meta.glob<string>("./slots.tsx", { query: "?raw", import: "default" });

test("a plugin says how each of its tools reads, and the shell hands it to Chat", async () => {
  const plugins = globSync("internal/plugins/*/", { cwd: root })
    .map((path) => path.replace(/\/$/, "").split("/").at(-1)!)
    .filter((id) => !PLAIN.includes(id));
  const handed = await slots["./slots.tsx"]!();
  const said: Record<string, string[]> = {};
  for (const id of plugins) {
    const read = await cards[`../${id}/tool-cards.ts`]?.();
    said[id] = Object.keys(read?.default ?? {}).toSorted();
    expect(names(id).length, id).toBeGreaterThan(0);
    expect(handed, id).toContain(`import("../${id}/tool-cards")`);
  }
  expect(said).toEqual(Object.fromEntries(plugins.map((id) => [id, names(id)])));
});
