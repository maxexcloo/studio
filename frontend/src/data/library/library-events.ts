// Library records change on any device; a change refetches the Library queries in use.
import type { QueryClient } from "@tanstack/query-core";

import type {
  LibraryDownloadListing,
  LibraryFileListing,
  StudioEvent,
  StudioEventMap,
  StudioEventName,
} from "../../api/types.gen.ts";
import { invalidate, refreshSoon } from "../cache/lists.ts";
import { keys } from "../cache/queries.ts";
import { assistantKeys } from "../prompts/assistant.ts";
import { libraryKeys, withDownload } from "./library-keys.ts";

const refresh = (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: libraryKeys.all });

// A finished run or a removed result changes how often each LoRA was used.
const used = (_payload: unknown, client: QueryClient) => refreshSoon(client, libraryKeys.loraUsage);

// A model's record carries its name, its Uncensored flag and its Uncensored Version, which the
// pickers' listings and the defaults they name read.
const recordChanged = (payload: { kind: string }, client: QueryClient) => {
  refresh(payload, client);
  if (payload.kind !== "models") return;
  invalidate(client, { queryKey: keys.models });
  invalidate(client, { queryKey: assistantKeys.models });
};

const handlers: {
  [K in StudioEventName]?: (payload: StudioEventMap[K], client: QueryClient) => void;
} = {
  "job.done": used,
  "library.adapter.changed": refresh,
  // A download's progress patches the files and downloads listings; Radiance offers a downloaded LoRA on its
  // next listing, so a finished download refreshes.
  "library.download": (download, client) => {
    client.setQueryData(libraryKeys.files, (listing: LibraryFileListing | undefined) =>
      withDownload(listing, download),
    );
    client.setQueryData(libraryKeys.downloads, (listing: LibraryDownloadListing | undefined) =>
      withDownload(listing, download),
    );
    if (download.state === "done") refresh(download, client);
  },
  "library.file.removed": refresh,
  "library.fleet.changed": (payload, client) => {
    refresh(payload, client);
    invalidate(client, { queryKey: keys.models });
  },
  "library.item.deleted": (payload, client) => recordChanged(payload, client),
  "library.item.saved": (payload, client) => recordChanged(payload, client),
  "media.deleted": used,
  "recipes.changed": (_payload, client) => invalidate(client, { queryKey: libraryKeys.recipes }),
};

/** Library's cache updates for an account event. */
export function applyLibraryEvent(client: QueryClient, event: StudioEvent) {
  const handle = handlers[event.type] as
    | ((payload: unknown, client: QueryClient) => void)
    | undefined;
  handle?.(event.payload, client);
}
