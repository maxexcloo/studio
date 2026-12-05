// Gallery's state as a `GET /api/media` filter, its counts by month and its facets.
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ImagePickerAsset } from "expo-image-picker";
import { api, type MediaFilter, queries, useStudioEvent } from "studio-web";

import type { GalleryState } from "@/state/gallery";

import { filePart } from "./upload";

/** Random and Variety keep one order for the session, so paging never repeats an item. */
const seed = Math.random().toString(36).slice(2, 10);

const FACETS = [
  ["aspects", "aspect"],
  ["loras", "lora"],
  ["models", "model"],
  ["origins", "origin"],
  ["sizes", "size"],
  ["tags", "tag"],
] as const;

const VIEW_FILTERS: Partial<Record<GalleryState["view"], MediaFilter>> = {
  comparisons: { comparison: "compared" },
  image: { kind: "image" },
  review: { review: "pending" },
  trash: { trash: "1" },
  uploads: { source: "upload" },
  video: { kind: "video" },
};

/** The list filter; only set keys appear, so equal states share one cached list. */
export function filterOf(state: GalleryState): MediaFilter {
  const filter: MediaFilter = { ...VIEW_FILTERS[state.view] };
  if (state.collection) filter.collection = state.collection;
  if (state.comparison && state.view !== "comparisons") filter.comparison = state.comparison;
  if (state.rating !== "all") filter.verdict = state.rating;
  if (state.favourite) filter.favourite = "true";
  if (state.unviewed) filter.viewed = "false";
  if (state.originals) filter.originals = "true";
  for (const [key, param] of FACETS) if (state[key].length) filter[param] = state[key];
  if (state.until) filter.until = String(state.until);
  if (state.query.trim()) filter.q = state.query.trim();
  if (state.sort !== "newest") filter.sort = state.sort;
  if (state.sort === "random" || state.sort === "variety") filter.seed = seed;
  if (state.set) filter.set = state.set;
  if (state.similar) {
    filter.similar = String(state.similar.id);
    filter.strictness = state.similar.strictness;
  }
  return filter;
}

/** Whether the list runs by date, so it has day sections and a date scrubber. */
export const byDate = (state: GalleryState) =>
  !state.similar && (state.sort === "newest" || state.sort === "oldest");

/** The timeline takes date orders only and has no Similar or date scrubber position. */
function timelineFilter(filter: MediaFilter): MediaFilter {
  const {
    seed: _seed,
    similar: _similar,
    sort,
    strictness: _strictness,
    until: _until,
    ...rest
  } = filter;
  return sort === "oldest" ? { ...rest, sort } : rest;
}

export type Month = { count: number; label: string; until: number; year: string };

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "2026-12" → the first instant of the next month, in this device's time zone. */
const endOf = (period: string) => {
  const [year, month] = period.split("-").map(Number);
  return new Date(year!, month!, 1).getTime();
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (period: string) => {
  const [year, month] = period.split("-");
  return `${MONTHS[Number(month) - 1]} ${year}`;
};

/**
 * How many items match and how they fall by month, for the count and the date scrubber;
 * refreshed when media changes.
 */
export function useTimeline(filter: MediaFilter, enabled: boolean) {
  const client = useQueryClient();
  const query = { ...timelineFilter(filter), period: "month", timeZone };
  const timeline = useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/gallery/timeline", { query, signal }),
    queryKey: ["timeline", query],
  });
  const refresh = () => void client.invalidateQueries({ queryKey: ["timeline"] });
  useStudioEvent("media.created", refresh);
  useStudioEvent("media.deleted", refresh);
  useStudioEvent("media.purged", refresh);
  useStudioEvent("media.restored", refresh);
  useStudioEvent("media.verdict", refresh);
  const periods = timeline.data ?? [];
  const months: Month[] = periods
    .filter((each) => each.period !== "undated")
    .map((each) => ({
      count: each.items,
      label: monthLabel(each.period),
      until: endOf(each.period),
      year: each.period.slice(0, 4),
    }));
  const total = timeline.data && periods.reduce((sum, day) => sum + day.items, 0);
  return { months, total };
}

/**
 * Each facet's values with how many items in the view have them. Facet choices are left out, so
 * every value stays offered while others in its facet are chosen.
 */
export function useFacets(filter: MediaFilter, enabled: boolean) {
  const query = timelineFilter(filter);
  for (const [, param] of FACETS) delete query[param];
  return useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/gallery/filters", { query, signal }),
    queryKey: ["gallery-filters", query],
  });
}

export function useSets(enabled: boolean) {
  const sets = useInfiniteQuery({ ...queries.sets(), enabled });
  return { ...sets, items: (sets.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

/** Uploads picked files and returns the names Studio could not import. */
export async function importFiles(assets: ImagePickerAsset[]) {
  const form = new FormData();
  for (const asset of assets) form.append("file", filePart(asset), nameOf(asset));
  const results = await api.request("POST /api/media/import", { body: form });
  return (results ?? []).filter((result) => result.error).map((result) => result.name);
}

export const nameOf = (asset: ImagePickerAsset) =>
  asset.fileName ?? asset.uri.split("/").at(-1) ?? "file";

export const importUrl = (url: string) =>
  api.request("POST /api/media/import/url", { body: { url } });
