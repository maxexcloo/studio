import {
  type QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";

import {
  type GalleryFilterValues,
  type GalleryReviewRating,
  appendGalleryFilters,
} from "../../../../shared/gallery-filters";
import {
  type GalleryCollectionSort,
  type GalleryReviewSort,
  type GallerySort,
  seededReviewSort,
} from "../../../../shared/gallery-sort";
import type { MediaItem, MediaKind } from "../../../../shared/media";
import { api, post } from "../../api";
import { emptyGalleryFilters } from "./GalleryFilters";
import { type GalleryState, isResultNumber } from "./viewerLink";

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
interface GalleryChatSet {
  id: string;
  title: string | null;
  subject: string | null;
  series: string | null;
  notes: string | null;
  count: number;
  at: number | null;
}

export const galleryChatSetsQuery = (type: MediaKind, chat: string, turn: string) =>
  queryOptions({
    queryKey: [...galleryKey, "chat-sets", type, chat, turn],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ type, chat });
      if (turn) params.set("turn", turn);
      return api<{ sets: GalleryChatSet[] }>(`/api/gallery/chat-sets?${params}`, { signal });
    },
    staleTime: 30_000,
  });

export type CollectionGroup = "chats" | "sets";
export interface GalleryCollection extends Pick<MediaItem, "playbackDurationMs" | "settings"> {
  id: string;
  title: string;
  subject: string | null;
  count: number;
  at: number | null;
  url: string;
  thumbnailUrl: string | null;
}

export const galleryCollectionCountsQuery = (type: MediaKind) =>
  queryOptions({
    queryKey: [...galleryKey, "collection-counts", type],
    queryFn: ({ signal }) =>
      api<Record<CollectionGroup, number>>(`/api/gallery/collections?type=${type}`, { signal }),
    staleTime: 30_000,
  });

export const galleryCollectionsQuery = (
  type: MediaKind,
  group: CollectionGroup,
  q: string,
  sort: GalleryCollectionSort,
  filters: GalleryFilterValues,
) =>
  infiniteQueryOptions({
    queryKey: [...galleryKey, "collections", type, filters, group, q, sort],
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ type, group, q, sort, offset: String(pageParam) });
      appendGalleryFilters(params, filters);
      return api<{ collections: GalleryCollection[]; nextOffset: number | null; total: number }>(
        `/api/gallery/collections?${params}`,
        { signal },
      );
    },
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    staleTime: 30_000,
  });

export interface GalleryResultsPage {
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

export type GalleryQuickSelect = "all" | "failed";

export interface GalleryDate {
  day: string;
  count: number;
  cursor: string;
}

export interface GalleryPageParam {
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

export function galleryPage(
  listing: GalleryListing,
  cursor: string,
  signal?: AbortSignal,
  {
    selection,
    windowed,
    previous,
    review,
    count,
  }: {
    selection?: GalleryQuickSelect;
    count?: boolean;
    windowed?: boolean;
    previous?: boolean;
    review?: { rating: GalleryReviewRating; since: number; sort: GalleryReviewSort; seed: string };
  } = {},
) {
  const params = galleryParams(listing);
  params.set("limit", count ? "1" : "60");
  if (count) params.set("count", "1");
  params.set(previous ? "beforeCursor" : "cursor", cursor);
  if (selection) params.set("select", selection);
  else if (listing.tiles) params.set("tiles", "1");
  if (windowed) params.set("window", "1");
  if (review) {
    params.set("unreviewed", "1");
    if (review.rating === "unrated") params.set("unrated", "1");
    if (review.since) params.set("since", new Date(review.since).toISOString());
    if (review.seed) {
      params.set("sort", review.sort);
      params.set("reviewSeed", review.seed);
    }
  }
  return api<GalleryResultsPage>(`/api/gallery?${params}`, { signal });
}

export const galleryListingKey = (listing: GalleryListing) =>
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

export const galleryTimelineQuery = (listing: GalleryListing) => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return queryOptions({
    queryKey: [...galleryListingKey(listing), "timeline", timeZone],
    queryFn: ({ signal }) => {
      const params = galleryParams(listing);
      params.set("timeZone", timeZone);
      return api<{ days: GalleryDate[] }>(`/api/gallery/timeline?${params}`, { signal });
    },
    staleTime: 60_000,
  });
};

export const galleryArrivalsQuery = (listing: GalleryListing, leftAt: number) =>
  queryOptions({
    queryKey: ["gallery-arrivals", galleryListingKey(listing), leftAt],
    queryFn: async ({ signal }) => {
      const params = galleryParams({ ...listing, sort: "newest" });
      params.set("finished", "1");
      params.set("limit", "1");
      params.set("since", new Date(leftAt + 1).toISOString());
      const results = await api<GalleryResultsPage>(`/api/gallery?${params}`, { signal });
      return results.items.length > 0;
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

/** How many results a listing holds, reading a single item; `unrated` counts Review's. */
async function galleryCount(listing: GalleryListing, signal: AbortSignal, unrated?: boolean) {
  const params = galleryParams(listing);
  params.set("limit", "1");
  if (unrated) {
    params.set("unrated", "1");
    params.set("unreviewed", "1");
  }
  return (await api<GalleryResultsPage>(`/api/gallery?${params}`, { signal })).totalApprox;
}

/** How many results the gallery, Uploads and Review (unrated) each hold, for the view menu. */
export const galleryViewCountsQuery = (kind: MediaKind) =>
  queryOptions({
    queryKey: [...galleryKey, "view-counts", kind],
    queryFn: async ({ signal }) => {
      const count = (uploads: boolean, unrated?: boolean) =>
        galleryCount(
          { search: "", kind, filters: { ...emptyGalleryFilters, uploads } },
          signal,
          unrated,
        );
      const [gallery, uploads, review] = await Promise.all([
        count(false),
        count(true),
        count(false, true),
      ]);
      return { gallery, uploads, review };
    },
    staleTime: 30_000,
  });

/** How many results a saved view's listing holds, for the view menu. */
export const galleryListingCountQuery = (listing: GalleryListing) =>
  queryOptions({
    queryKey: [...galleryListingKey(listing), "count"],
    queryFn: ({ signal }) => galleryCount(listing, signal),
    staleTime: 30_000,
  });

export const galleryReviewKey = ["gallery-review"] as const;

export const galleryReviewQueries = (
  listing: GalleryListing,
  rating: GalleryReviewRating,
  since: number,
  sort: GalleryReviewSort,
  seed: string,
) => {
  const reviewed: GalleryListing = {
    ...listing,
    sort: seededReviewSort(sort) ? "newest" : sort,
    filters: {
      ...listing.filters,
      rating: rating === "liked" || rating === "disliked" ? rating : "",
    },
  };
  const reviewSeed = seededReviewSort(sort) ? seed : "";
  const key = [...galleryReviewKey, galleryListingKey(reviewed), rating, since, sort, reviewSeed];
  return {
    pages: infiniteQueryOptions({
      queryKey: key,
      queryFn: ({ pageParam, signal }) =>
        galleryPage(reviewed, pageParam, signal, {
          review: { rating, since, sort, seed: reviewSeed },
        }),
      initialPageParam: "",
      getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
      staleTime: Infinity,
      gcTime: 0,
    }),
    remaining: queryOptions({
      queryKey: [...key, "remaining"],
      queryFn: async ({ signal }) => {
        const { revision, totalApprox } = await galleryPage(
          { ...reviewed, sort: "newest" },
          "",
          signal,
          {
            count: true,
            review: { rating, since, sort: "newest", seed: "" },
          },
        );
        return { revision, totalApprox };
      },
      enabled: false,
      gcTime: 0,
    }),
  };
};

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

/** Warms a cold mode tab, keeping already loaded pages for the gallery's own refresh. */
export function prefetchGalleryHome(
  client: QueryClient,
  kind: MediaKind,
  sort: GallerySort,
  {
    chat,
    collectionFilters,
    set,
    show,
    turn,
  }: Pick<GalleryState, "chat" | "collectionFilters" | "set" | "show" | "turn"> = {},
) {
  const options = galleryQuery({
    search: "",
    kind,
    tiles: true,
    filters: collectionFilters ?? emptyGalleryFilters,
    sort,
    chat,
    setId: set,
    turn: show === "chat" ? undefined : turn,
  });
  if (!client.getQueryData(options.queryKey)) void client.prefetchInfiniteQuery(options);
}

/** One gallery item in full for the viewer, Details and tile actions. */
export const galleryItemQuery = (id: string) =>
  queryOptions({
    queryKey: ["gallery-item", id],
    queryFn: ({ signal }) =>
      api<{ item: MediaItem }>(`/api/gallery/items/${encodeURIComponent(id)}`, { signal }),
  });

export const galleryRelatedQuery = (id: string) =>
  queryOptions({
    queryKey: [...galleryKey, "related", id],
    queryFn: ({ signal }) =>
      api<{ items: MediaItem[] }>(`/api/gallery/items/${encodeURIComponent(id)}/related`, {
        signal,
      }),
  });

/** Resolves an account's result number without changing the media-ID API used by Details. */
export const viewerItemQuery = (id: string) =>
  isResultNumber(id)
    ? queryOptions({
        queryKey: [...galleryKey, "result", id],
        queryFn: () => api<{ item: MediaItem }>(`/api/gallery/results/${id}`),
      })
    : galleryItemQuery(id);
