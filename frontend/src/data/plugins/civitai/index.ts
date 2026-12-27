// Civitai's own changes: bookmarks and pages refresh the saved lists. The keys are written out so
// these handlers load without the queries.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../cache/lists.ts";
import type { StudioPlugin } from "../define.ts";

// A LoRA arriving in Library or leaving it changes what its model's page and an image's recipe offer.
const installed = (_payload: unknown, client: QueryClient) => {
  for (const kind of ["model", "resources"])
    invalidate(client, { queryKey: ["plugin", "civitai", kind] });
};
const refresh = (key: string[]) => (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: key });

export default {
  events: {
    "civitai.bookmark.changed": refresh(["plugin", "civitai", "bookmarks"]),
    "civitai.follows.changed": refresh(["plugin", "civitai", "follows"]),
    "civitai.hides.changed": refresh(["plugin", "civitai", "hides"]),
    "civitai.pages.changed": refresh(["plugin", "civitai", "pages"]),
    "civitai.runs.changed": refresh(["plugin", "civitai", "runs"]),
    "civitai.sync.changed": refresh(["plugin", "civitai", "sync"]),
    // A finished update check marks outdated LoRAs in Library.
    "library.adapter.changed": installed,
    "library.item.deleted": installed,
    "library.item.saved": installed,
    "civitai.updates.checked": (payload, client) => {
      client.setQueryData(["plugin", "civitai", "checking"], false);
      refresh(["plugin", "library"])(payload, client);
    },
  },
  id: "civitai",
} satisfies StudioPlugin;
