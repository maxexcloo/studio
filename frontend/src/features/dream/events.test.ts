import { QueryClient } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import { dreamKeys } from "../../data/plugin-cache/dream.ts";
import { createRegistry } from "../../data/plugins/registry.ts";
import dream from "./events.ts";

test("a change to what they never want reads Dream's waiting suggestions again", () => {
  vi.useFakeTimers();
  try {
    const client = new QueryClient();
    const registry = createRegistry([dream]);
    client.setQueryData(dreamKeys.inbox, []);
    const stale = () => client.getQueryState(dreamKeys.inbox)?.isInvalidated;
    const change = (action: string) => {
      registry.handle(client, { payload: { action }, type: "taste.changed" } as Parameters<
        typeof registry.handle
      >[1]);
      vi.runAllTimers();
    };
    change("asks");
    expect(stale()).toBe(false);
    change("preferences");
    expect(stale()).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
