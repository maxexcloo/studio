// Library records change on any device; a change refetches the Library queries in use.
import type { QueryClient } from "@tanstack/query-core";

import { keys } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import { type AgentListing, libraryKeys, withDownload } from "./queries.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  void client.invalidateQueries({ queryKey: libraryKeys.all });

// A finished run or a removed result changes how often each LoRA was used.
const used = (_payload: unknown, client: QueryClient) =>
  void client.invalidateQueries({ queryKey: libraryKeys.loraUsage });

export default {
  events: {
    "job.done": used,
    "library.adapter.changed": refresh,
    // A download's progress patches the files listing; Radiance offers a downloaded LoRA on its
    // next listing, so a finished download refreshes.
    "library.download": (download, client) => {
      client.setQueryData(libraryKeys.files, (listing: AgentListing | undefined) =>
        withDownload(listing, download),
      );
      if (download.state === "done") refresh(download, client);
    },
    "library.file.removed": refresh,
    "library.fleet.changed": (payload, client) => {
      refresh(payload, client);
      void client.invalidateQueries({ queryKey: keys.models });
    },
    "library.item.deleted": refresh,
    "library.item.saved": refresh,
    "library.lora.rated": refresh,
    "library.proposal.changed": refresh,
    "media.deleted": used,
    "media.restored": used,
  },
  id: "library",
} satisfies StudioPlugin;
