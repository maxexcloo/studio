// What Gallery shows: a view (everything, images, videos, sets or Trash), filters and search, as a
// `GET /api/media` filter. The viewer reads the same filter from its route params, so it pages the
// list the gallery already loaded.
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type MediaFilter, queries, useStudioEvent } from "studio-web";

export type View = "all" | "image" | "sets" | "trash" | "video";
export type RatingFilter = "all" | "dislike" | "like";

export type GalleryState = {
  newest: boolean;
  query: string;
  rating: RatingFilter;
  /** A set opened from the Sets view. */
  set?: string;
  view: View;
};

export const initialGallery: GalleryState = { newest: true, query: "", rating: "all", view: "all" };

/** The list filter; only set keys appear, so equal states share one cached list. */
export function filterOf({ newest, query, rating, set, view }: GalleryState): MediaFilter {
  const filter: MediaFilter = {};
  if (view === "image" || view === "video") filter.kind = view;
  if (view === "trash") filter.trash = "1";
  if (rating !== "all") filter.verdict = rating;
  if (query.trim()) filter.q = query.trim();
  if (!newest) filter.sort = "oldest";
  if (set) filter.set = set;
  return filter;
}

const FILTER_KEYS = ["kind", "q", "set", "sort", "trash", "verdict"] as const;

/** Route params for `/viewer/[id]`: the item's id plus the list filter. */
export const viewerParams = (id: number, filter: MediaFilter) => ({ ...filter, id: String(id) });

/** The list filter back from the viewer's route params. */
export function filterFromParams(params: Partial<Record<string, string | string[]>>) {
  const filter: MediaFilter = {};
  for (const key of FILTER_KEYS) {
    const value = params[key];
    if (typeof value === "string" && value) filter[key] = value;
  }
  return filter;
}

/** Waits for typing to pause before searching, so each keystroke is not a request. */
export function useSettled(value: string, delay = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** How many items match, from the per-day timeline; refreshed when media changes. */
export function useCount(filter: MediaFilter) {
  const client = useQueryClient();
  const queryKey = ["timeline", filter];
  const timeline = useQuery({
    queryFn: ({ signal }) => api.request("GET /api/gallery/timeline", { query: filter, signal }),
    queryKey,
  });
  const refresh = () => void client.invalidateQueries({ queryKey: ["timeline"] });
  useStudioEvent("media.created", refresh);
  useStudioEvent("media.deleted", refresh);
  useStudioEvent("media.purged", refresh);
  useStudioEvent("media.restored", refresh);
  useStudioEvent("media.verdict", refresh);
  return timeline.data?.reduce((total, day) => total + day.items, 0);
}

export function useSets() {
  const sets = useInfiniteQuery(queries.sets());
  return { ...sets, items: (sets.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

/** A set's newest item, as its cover; the set list itself names no media. */
export function useSetCover(set: string) {
  return useQuery({
    queryFn: async ({ signal }) => {
      const page = await api.request("GET /api/sets/{set}/media", {
        params: { set },
        query: { limit: "1" },
        signal,
      });
      return page.items?.[0] ?? null;
    },
    queryKey: ["sets", set, "cover"],
  });
}

export type PickedFile = { file?: Blob; name: string; type: string; uri: string };

/**
 * Uploads picked files and returns the names Studio could not import. The web picker hands over
 * the File itself; React Native's FormData takes a file reference by URI.
 */
export async function importFiles(files: PickedFile[]) {
  const form = new FormData();
  for (const { file, name, type, uri } of files) {
    if (file) form.append("file", file, name);
    else form.append("file", { name, type, uri } as unknown as Blob);
  }
  const results = await api.request("POST /api/media/import", { body: form });
  return (results ?? []).filter((result) => result.error).map((result) => result.name);
}

export const importUrl = (url: string) =>
  api.request("POST /api/media/import/url", { body: { url } });
