// Taste's events: a rating, reset or edit changes the profile and what Studio learnt.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../data/cache/lists.ts";
import { tasteKeys } from "../../data/plugin-cache/taste.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: tasteKeys.all });

export default {
  events: { "taste.changed": refresh, "taste.refreshing": refresh },
  id: "taste",
} satisfies StudioPlugin;
