import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";

import { createRegistry } from "../registry.ts";
import cloud from "./index.ts";
import { cloudQueries } from "./queries.ts";

test("the quota event replaces the day's cloud usage without a refetch", () => {
  const client = new QueryClient();
  const registry = createRegistry([cloud]);
  const usage = { limit: 10, resetsAt: "2026-12-07T00:00:00Z", used: 4 };
  registry.handle(client, { payload: usage, type: "cloud.quota" });
  expect(client.getQueryData(cloudQueries.usage().queryKey)).toEqual(usage);
});
