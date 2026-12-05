import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";

import { definePlugin } from "./define.ts";
import { loadRegistry } from "./registry.ts";

const view = async () => ({ default: () => null });

test("only enabled plugins load, and their contributions merge in order", async () => {
  const quota = vi.fn();
  const dream = definePlugin({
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
  });
  const chat = definePlugin({
    id: "chat",
    itemActions: [{ id: "ask", order: 10, run: async () => ({ default: () => {} }), title: "Ask" }],
    spaces: [{ component: view, id: "chat", order: 10, title: "Chat" }],
    title: "Chat",
  });
  const reddit = vi.fn(async () => ({ default: definePlugin({ id: "reddit", title: "Reddit" }) }));
  const registry = await loadRegistry(
    { chat: async () => ({ default: chat }), dream: async () => ({ default: dream }), reddit },
    ["dream", "chat"],
  );
  expect(reddit).not.toHaveBeenCalled();
  expect(registry.spaces.map((space) => space.id)).toEqual(["chat", "dream"]);
  expect(registry.itemActions.map((action) => action.id)).toEqual(["ask", "dream-from"]);
  const client = new QueryClient();
  const payload = { kind: "image", quota: { limit: 3, used: 1 } };
  registry.handle(client, { payload, type: "dream.quota" });
  registry.handle(client, { payload: {}, type: "reset" });
  expect(quota).toHaveBeenCalledExactlyOnceWith(payload, client);
});
