import { api } from "../../../api/client.ts";
import type {
  CivitaiItem,
  CivitaiMediaPage,
  CivitaiMediaStats,
  CivitaiModel,
  CivitaiModelVersion,
  CivitaiSavedPage,
  StudioRoutes,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type { CivitaiItem, CivitaiMediaStats, CivitaiModel, CivitaiModelVersion, CivitaiSavedPage };
export type CivitaiModelQuery = Omit<
  StudioRoutes["GET /api/plugins/civitai/models"]["query"],
  "cursor" | "page"
>;
export type CivitaiMediaQuery = Omit<
  StudioRoutes["GET /api/plugins/civitai/media"]["query"],
  "cursor" | "page"
>;

type Listing = { hasNext: boolean; nextCursor: string };
type Cursor = { cursor?: string; page?: string };

/** Civitai pages by cursor where it gives one, else by page number. */
const nextPage = (last: Listing, pages: Listing[]): Cursor | undefined =>
  !last.hasNext
    ? undefined
    : last.nextCursor
      ? { cursor: last.nextCursor }
      : { page: String(pages.length + 1) };

/** Every Civitai query sits under one root; Civitai's answers stay fresh for a few minutes. */
export const civitaiKeys = {
  all: ["plugin", "civitai"],
  bookmarks: ["plugin", "civitai", "bookmarks"],
  /** Whether a LoRA update check this device started is still running. */
  checking: ["plugin", "civitai", "checking"],
  enums: ["plugin", "civitai", "enums"],
  media: (query: CivitaiMediaQuery) => ["plugin", "civitai", "media", query],
  mediaItem: (id: number) => ["plugin", "civitai", "media-item", id],
  metadata: (id: number) => ["plugin", "civitai", "metadata", id],
  model: (id: number) => ["plugin", "civitai", "model", id],
  models: (query: CivitaiModelQuery) => ["plugin", "civitai", "models", query],
  pages: ["plugin", "civitai", "pages"],
  version: (id: number) => ["plugin", "civitai", "version", id],
} as const;

const fresh = 5 * 60_000;

export const civitaiQueries = {
  /** The account's saved models and media, newest first. */
  bookmarks: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/civitai/bookmarks", { signal }),
      queryKey: civitaiKeys.bookmarks,
    }),
  /** Civitai's base models, for the filters. */
  enums: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/civitai/enums", { signal }),
      queryKey: civitaiKeys.enums,
      staleTime: Infinity,
    }),
  media: (query: CivitaiMediaQuery) =>
    infiniteQueryOptions({
      getNextPageParam: nextPage,
      initialPageParam: {} as Cursor,
      queryFn: ({ pageParam, signal }): Promise<CivitaiMediaPage> =>
        api.request("GET /api/plugins/civitai/media", {
          query: { ...query, ...pageParam },
          signal,
        }),
      queryKey: civitaiKeys.media(query),
      staleTime: fresh,
    }),
  /** The generation metadata an image's file carries, else what Civitai lists for it. */
  metadata: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/civitai/media/{id}/metadata", {
          params: { id: String(id) },
          signal,
        }),
      queryKey: civitaiKeys.metadata(id),
      staleTime: Infinity,
    }),
  mediaItem: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/civitai/media/{id}", { params: { id: String(id) }, signal }),
      queryKey: civitaiKeys.mediaItem(id),
      staleTime: fresh,
    }),
  model: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/civitai/models/{id}", { params: { id: String(id) }, signal }),
      queryKey: civitaiKeys.model(id),
      staleTime: fresh,
    }),
  models: (query: CivitaiModelQuery) =>
    infiniteQueryOptions({
      getNextPageParam: nextPage,
      initialPageParam: {} as Cursor,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/civitai/models", {
          query: { ...query, ...pageParam },
          signal,
        }),
      queryKey: civitaiKeys.models(query),
      staleTime: fresh,
    }),
  /** The account's saved creators and searches. */
  pages: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/civitai/pages", { signal }),
      queryKey: civitaiKeys.pages,
    }),
  /** One model version with its model's name and type, as an image's resources name them. */
  version: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/civitai/model-versions/{id}", {
          params: { id: String(id) },
          signal,
        }),
      queryKey: civitaiKeys.version(id),
      retry: false,
      staleTime: fresh,
    }),
};
