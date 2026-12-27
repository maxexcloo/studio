// Storyboard's events keep the list and an open storyboard current, as does a character one names
// being renamed or deleted. The keys are storyboardKeys', written out so these handlers load without
// the queries.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../cache/lists.ts";
import type { StudioPlugin } from "../define.ts";

const all = ["plugin", "storyboard"];
const refresh = (_: unknown, client: QueryClient) => invalidate(client, { queryKey: all });

export default {
  events: {
    "character.deleted": refresh,
    "character.saved": refresh,
    "storyboard.changed": ({ id }, client) => {
      invalidate(client, { queryKey: [...all, "list"] });
      invalidate(client, { queryKey: [...all, "storyboard", id] });
    },
  },
  id: "storyboard",
} satisfies StudioPlugin;
