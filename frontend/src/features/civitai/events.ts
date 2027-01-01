// Civitai's own changes: bookmarks and places refresh the saved lists.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../data/cache/lists.ts";
import { libraryKeys } from "../../data/library/library-keys.ts";
import { hidesKey } from "../../data/plugin-cache/hides.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";
import { civitaiKeys } from "./cache.ts";

// A LoRA arriving in Library or leaving it changes what its model's page and an image's recipe offer.
const installed = (_payload: unknown, client: QueryClient) => {
  for (const queryKey of [civitaiKeys.modelPages, civitaiKeys.resourceLists])
    invalidate(client, { queryKey });
};
const refresh = (key: readonly unknown[]) => (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: key });

export default {
  events: {
    "civitai.bookmark.changed": refresh(civitaiKeys.bookmarks),
    "civitai.hides.changed": refresh(hidesKey("civitai")),
    "civitai.places.changed": refresh(civitaiKeys.places),
    "civitai.posts.changed": refresh(civitaiKeys.posts),
    "civitai.runs.changed": refresh(civitaiKeys.runs),
    "civitai.sync.changed": refresh(civitaiKeys.sync),
    // A finished update check marks outdated LoRAs in Library.
    "library.adapter.changed": installed,
    "library.item.deleted": installed,
    "library.item.saved": installed,
    "civitai.updates.checked": (payload, client) => {
      client.setQueryData(civitaiKeys.checking, false);
      refresh(libraryKeys.all)(payload, client);
    },
  },
  id: "civitai",
} satisfies StudioPlugin;
