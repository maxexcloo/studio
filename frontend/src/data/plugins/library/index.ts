// Library records change on any device; a change refetches the Library queries in use.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../cache/lists.ts";
import { keys } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import { type LibraryFileListing, libraryKeys, withDownload } from "./queries.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: libraryKeys.all });

// A finished run or a removed result changes how often each LoRA was used.
const used = (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: libraryKeys.loraUsage });

export default {
  events: {
    "job.done": used,
    "library.adapter.changed": refresh,
    // A download's progress patches the files listing; Radiance offers a downloaded LoRA on its
    // next listing, so a finished download refreshes.
    "library.download": (download, client) => {
      client.setQueryData(libraryKeys.files, (listing: LibraryFileListing | undefined) =>
        withDownload(listing, download),
      );
      if (download.state === "done") refresh(download, client);
    },
    "library.file.removed": refresh,
    "library.fleet.changed": (payload, client) => {
      refresh(payload, client);
      invalidate(client, { queryKey: keys.models });
    },
    "library.item.deleted": refresh,
    // A model's record carries its name and its Uncensored flag, which the pickers' listing reads.
    "library.item.saved": (payload, client) => {
      refresh(payload, client);
      if (payload.kind === "models") invalidate(client, { queryKey: keys.models });
    },
    "media.deleted": used,
  },
  id: "library",
} satisfies StudioPlugin;
