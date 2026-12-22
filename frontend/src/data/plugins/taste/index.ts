// Taste's events: a rating, reset or edit changes the profile and what Studio learnt. The key is
// tasteKeys.all, written out so these handlers load without the queries.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../cache/lists.ts";
import type { StudioPlugin } from "../define.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: ["plugin", "taste"] });

export default {
  events: { "taste.changed": refresh, "taste.refreshing": refresh, "taste.vectors": refresh },
  id: "taste",
} satisfies StudioPlugin;
