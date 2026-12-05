// Taste's events: a rating, reset or edit changes the profile and what Studio learnt.
import type { QueryClient } from "@tanstack/react-query";

import type { StudioPlugin } from "../define.ts";
import { tasteKeys } from "./queries.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  void client.invalidateQueries({ queryKey: tasteKeys.all });

export default {
  events: { "taste.changed": refresh, "taste.vectors": refresh },
  id: "taste",
  title: "Taste",
} satisfies StudioPlugin;
