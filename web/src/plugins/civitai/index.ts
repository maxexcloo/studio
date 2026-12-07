// Civitai's own changes: bookmarks and pages refresh the saved lists; an import or a link changes what its
// models show as imported or installed, and adds a Library entry. The keys are written out so
// these handlers load without the queries.
import type { QueryClient } from "@tanstack/react-query";

import type { StudioPlugin } from "../define.ts";

const refresh = (key: string[]) => (_payload: unknown, client: QueryClient) =>
  void client.invalidateQueries({ queryKey: key });
const models = ["plugin", "civitai", "model"];
const listings = ["plugin", "civitai", "models"];

export default {
  events: {
    "civitai.bookmark.changed": refresh(["plugin", "civitai", "bookmarks"]),
    "civitai.imported": (payload, client) => {
      for (const key of [models, listings, ["plugin", "library"]]) refresh(key)(payload, client);
    },
    "civitai.model.linked": (payload, client) => {
      for (const key of [models, listings]) refresh(key)(payload, client);
    },
    "civitai.pages.changed": refresh(["plugin", "civitai", "pages"]),
    // A finished update check marks outdated LoRAs in Library.
    "civitai.updates.checked": (payload, client) => {
      client.setQueryData(["plugin", "civitai", "checking"], false);
      refresh(["plugin", "library"])(payload, client);
    },
  },
  id: "civitai",
  title: "Civitai",
} satisfies StudioPlugin;
