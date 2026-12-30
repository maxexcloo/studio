// What the account hid from Civitai or Reddit, which Browse shows for both.
import { api } from "../../api/client.ts";
import { queryOptions } from "../cache/options.ts";

/** Where something was hidden from. */
export type Source = "civitai" | "reddit";

export const hidesKey = (source: Source) => ["plugin", source, "hides"];

export const hidesQuery = (source: Source) =>
  queryOptions({
    queryFn: () =>
      source === "civitai"
        ? api.request("GET /api/plugins/civitai/hides")
        : api.request("GET /api/plugins/reddit/hides"),
    queryKey: hidesKey(source),
  });
