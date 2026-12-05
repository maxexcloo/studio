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
  loras: (model: string) => ["plugin", "library", "loras", model],
  models: ["plugin", "library", "models"],
  proposals: ["plugin", "library", "proposals"],
  versions: (kind: string, id: string) => ["plugin", "library", "versions", kind, id],
} as const;

export type LibraryVersionsPage =
  StudioResponse<"GET /api/plugins/library/versions/{kind}/{id...}">;

export const libraryQueries = {
  /** Drafts waiting for an administrator, newest first. */
  proposals: () =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/proposals", { query: { status: "pending" }, signal }),
      queryKey: libraryKeys.proposals,
    }),
  /** A record's earlier versions, newest first, a page at a time. */
  versions: (kind: string, id: string) =>
    infiniteQueryOptions({
      getNextPageParam: (page: LibraryVersionsPage) =>
        page.before > 0 && (page.versions?.length ?? 0) > 0 ? String(page.before) : undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/library/versions/{kind}/{id...}", {
          params: { id, kind },
          query: { before: pageParam },
          signal,
        }),
      queryKey: libraryKeys.versions(kind, id),
    }),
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
