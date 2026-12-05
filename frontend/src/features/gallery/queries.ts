// Legacy gallery reads that Dream, Compare, Civitai, Settings and the reference browser still use
// until their screens move to studio-web.
import { infiniteQueryOptions, queryOptions, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { type GalleryFilterValues, appendGalleryFilters } from "../../../shared/gallery-filters";
import type { GallerySort } from "../../../shared/gallery-sort";
import type { MediaItem, MediaKind } from "../../../shared/media";
import { api, post } from "../../api";

/** Every gallery listing's key starts with this, so invalidating it refreshes them all. */
export const galleryKey = ["gallery"] as const;

/** One claim per shown result across the deck and fullscreen; do not refetch their active lists. */
export function useRecordGalleryView() {
  const client = useQueryClient();
  return useCallback(
    (item: MediaItem) => {
      if (item.status !== "done" || !item.url || item.viewed) return;
      const cache = client.getMutationCache();
      const mutationKey = ["gallery-viewed", item.id];
      if (cache.find({ mutationKey, predicate: ({ state }) => state.status !== "error" })) return;
      const mutation = cache.build(client, {
        mutationKey,
        mutationFn: () => post(`/api/gallery/items/${encodeURIComponent(item.id)}/viewed`),
        onSuccess: () =>
          client.invalidateQueries({
            queryKey: galleryKey,
            predicate: ({ queryKey }) =>
              Boolean((queryKey[3] as GalleryFilterValues | undefined)?.viewed),
            refetchType: "none",
          }),
      });
      void mutation.execute(undefined).catch(() => {});
    },
    [client],
  );
}
interface GalleryResultsPage {
  items: MediaItem[];
  nextCursor: string;
  previousCursor?: string;
  hasMore: boolean;
  revision?: number;
  /** How many items match, across every page. */
  totalApprox: number;
}
/** What a gallery listing shows; equal listings share their pages. */
export interface GalleryListing {
  search: string;
  kind: MediaKind;
  filters: GalleryFilterValues;
  tiles?: boolean;
  sort?: GallerySort;
  similar?: string;
  strictness?: string;
  setId?: string;
  /** One MCP chat's results (its conversation id), or one turn of it. */
  chat?: string;
  turn?: string;
}

interface GalleryPageParam {
  cursor: string;
  previous?: boolean;
}

function galleryParams(listing: GalleryListing) {
  const params = new URLSearchParams({
    q: listing.search,
    type: listing.kind,
  });
  appendGalleryFilters(params, listing.filters);
  if (listing.sort && listing.sort !== "newest") params.set("sort", listing.sort);
  if (listing.similar) {
    params.set("similar", listing.similar);
    params.set("strictness", listing.strictness || "");
  }
  if (listing.setId) params.set("set", listing.setId);
  if (listing.chat) params.set("chat", listing.chat);
  if (listing.chat && listing.turn) params.set("turn", listing.turn);
  return params;
}

function galleryPage(
  listing: GalleryListing,
  cursor: string,
  signal?: AbortSignal,
  {
    windowed,
    previous,
  }: {
    windowed?: boolean;
    previous?: boolean;
  } = {},
) {
  const params = galleryParams(listing);
  params.set("limit", "60");
  params.set(previous ? "beforeCursor" : "cursor", cursor);
  if (listing.tiles) params.set("tiles", "1");
  if (windowed) params.set("window", "1");
  return api<GalleryResultsPage>(`/api/gallery?${params}`, { signal });
}

const galleryListingKey = (listing: GalleryListing) =>
  [
    ...galleryKey,
    listing.search,
    // The kind stays third: GalleryPage keeps results only while it matches.
    listing.kind,
    listing.filters,
    listing.similar ? [listing.similar, listing.strictness] : null,
    listing.setId || null,
    listing.chat ? [listing.chat, listing.turn || null] : null,
    listing.sort || "newest",
    ...(listing.tiles ? (["tiles"] as const) : []),
  ] as const;

export const galleryReviewKey = ["gallery-review"] as const;

export const galleryQuery = (listing: GalleryListing, windowCursor?: string) =>
  infiniteQueryOptions({
    queryKey:
      windowCursor === undefined
        ? galleryListingKey(listing)
        : [...galleryListingKey(listing), "window", windowCursor],
    initialPageParam: { cursor: windowCursor ?? "" } as GalleryPageParam,
    queryFn: ({ pageParam, signal }) =>
      galleryPage(listing, pageParam.cursor, signal, {
        windowed: windowCursor !== undefined,
        previous: pageParam.previous,
      }),
    getNextPageParam: (last) => (last.hasMore ? { cursor: last.nextCursor } : undefined),
    getPreviousPageParam: (first) =>
      first.previousCursor ? { cursor: first.previousCursor, previous: true } : undefined,
  });

/** One gallery item in full for the viewer, Details and tile actions. */
export const galleryItemQuery = (id: string) =>
  queryOptions({
    queryKey: ["gallery-item", id],
    queryFn: ({ signal }) =>
      api<{ item: MediaItem }>(`/api/gallery/items/${encodeURIComponent(id)}`, { signal }),
  });
