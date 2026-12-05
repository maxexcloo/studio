import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";

import type { StudioPlugin } from "./define.ts";
import { loadRegistry } from "./registry.ts";

const view = async () => ({ default: () => null });

test("only enabled plugins load, and their contributions merge in order", async () => {
  const quota = vi.fn();
  const dream = {
    events: { "dream.quota": quota },
    id: "dream",
    itemActions: [
      {
        id: "dream-from",
        order: 20,
        run: async () => ({ default: () => {} }),
        title: "Dream From This",
      },
    ],
    spaces: [{ component: view, id: "dream", order: 30, title: "Dream" }],
    title: "Dream",
  } satisfies StudioPlugin;
  const chat = {
    id: "chat",
    itemActions: [{ id: "ask", order: 10, run: async () => ({ default: () => {} }), title: "Ask" }],
    spaces: [{ component: view, id: "chat", order: 10, title: "Chat" }],
    title: "Chat",
  } satisfies StudioPlugin;
  const reddit = vi.fn(async () => ({
    default: { id: "reddit", title: "Reddit" } satisfies StudioPlugin,
  }));
  const registry = await loadRegistry(
    { chat: async () => ({ default: chat }), dream: async () => ({ default: dream }), reddit },
    ["dream", "chat"],
  );
  expect(reddit).not.toHaveBeenCalled();
  expect(registry.spaces.map((space) => space.id)).toEqual(["chat", "dream"]);
  expect(registry.itemActions.map((action) => action.id)).toEqual(["ask", "dream-from"]);
  const client = new QueryClient();
  const payload = {
    kind: "image",
    quota: { admitted: 1, ceiling: 3, hard: true, limit: 3, used: 1 },
  };
  registry.handle(client, { payload, type: "dream.quota" });
  registry.handle(client, { payload: {}, type: "reset" });
  expect(quota).toHaveBeenCalledExactlyOnceWith(payload, client);
});
