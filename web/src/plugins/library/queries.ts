import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { LibraryEntry, StudioResponse } from "../../api/types.gen.ts";

export type { LibraryEntry };
export type LibraryPage = StudioResponse<"GET /api/plugins/library/items/{kind}">;

/** Every Library query sits under one root, which the plugin's events refresh. */
export const libraryKeys = {
  all: ["plugin", "library"],
  item: (kind: string, id: string) => ["plugin", "library", "item", kind, id],
  items: (kind: string) => ["plugin", "library", "items", kind],
  loraRatings: ["plugin", "library", "lora-ratings"],
  loras: (model: string) => ["plugin", "library", "loras", model],
  models: ["plugin", "library", "models"],
} as const;

export const libraryQueries = {
  item: (kind: string, id: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/items/{kind}/{id...}", {
          params: { id, kind },
          signal,
        }),
      queryKey: libraryKeys.item(kind, id),
    }),
  items: (kind: string) =>
    infiniteQueryOptions({
      getNextPageParam: (page: LibraryPage) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/library/items/{kind}", {
          params: { kind },
          query: { after: pageParam },
          signal,
        }),
      queryKey: libraryKeys.items(kind),
    }),
  /** The account's likes and dislikes of LoRAs. */
  loraRatings: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/loras/ratings", { signal }),
      queryKey: libraryKeys.loraRatings,
    }),
  /** The LoRAs Radiance offers for a model. */
  loras: (model: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/loras", { query: { model }, signal }),
      queryKey: libraryKeys.loras(model),
    }),
  /** Radiance's models with their Library presets. */
  models: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/models", { signal }),
      queryKey: libraryKeys.models,
    }),
};
