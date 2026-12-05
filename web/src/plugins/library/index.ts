// Library records change on any device; a change refetches the Library queries in use.
import type { QueryClient } from "@tanstack/react-query";

import type { StudioPlugin } from "../define.ts";
import { libraryKeys } from "./queries.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  void client.invalidateQueries({ queryKey: libraryKeys.all });

export default {
  events: {
    "library.adapter.changed": refresh,
    // Radiance offers a downloaded LoRA on its next listing, so a finished download refreshes.
    "library.download": (download, client) => {
      if (download.state === "done") refresh(download, client);
    },
    "library.file.removed": refresh,
    "library.item.deleted": refresh,
    "library.item.saved": refresh,
    "library.lora.rated": refresh,
    "library.proposal.changed": refresh,
  },
  id: "library",
  title: "Library",
} satisfies StudioPlugin;
