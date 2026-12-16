import { QueryClient } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import type { StudioPlugin } from "./define.ts";
import { loadRegistry } from "./registry.ts";

test("only enabled plugins load, and their handlers receive their events", async () => {
  const quota = vi.fn();
  const dream = { events: { "dream.quota": quota }, id: "dream" } satisfies StudioPlugin;
  const reddit = vi.fn(async () => ({ default: { id: "reddit" } satisfies StudioPlugin }));
  const registry = await loadRegistry({ dream: async () => ({ default: dream }), reddit }, [
    "dream",
  ]);
  expect(reddit).not.toHaveBeenCalled();
  const client = new QueryClient();
  const payload = {
    kind: "image",
    quota: { admitted: 1, ceiling: 3, hard: true, limit: 3, unlimited: false, used: 1 },
  };
  registry.handle(client, { payload, type: "dream.quota" });
  registry.handle(client, { payload: {}, type: "reset" });
  expect(quota).toHaveBeenCalledExactlyOnceWith(payload, client);
});
