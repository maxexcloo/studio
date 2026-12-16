// Civitai's own changes: bookmarks and pages refresh the saved lists. The keys are written out so
// these handlers load without the queries.
import type { QueryClient } from "@tanstack/query-core";

import type { StudioPlugin } from "../define.ts";

const refresh = (key: string[]) => (_payload: unknown, client: QueryClient) =>
  void client.invalidateQueries({ queryKey: key });

export default {
  events: {
    "civitai.bookmark.changed": refresh(["plugin", "civitai", "bookmarks"]),
    "civitai.pages.changed": refresh(["plugin", "civitai", "pages"]),
    // A finished update check marks outdated LoRAs in Library.
    "civitai.updates.checked": (payload, client) => {
      client.setQueryData(["plugin", "civitai", "checking"], false);
      refresh(["plugin", "library"])(payload, client);
    },
  },
  id: "civitai",
} satisfies StudioPlugin;
