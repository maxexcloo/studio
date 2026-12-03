import type { GallerySort } from "./gallery-sort.ts";

/** The gallery's facets: a result matches any of a facet's values. */
export const galleryFacets = ["model", "lora", "size", "aspect", "tag", "origin"] as const;
export type GalleryFacet = (typeof galleryFacets)[number];
/** How many days back from the start of today each date filter reaches. */
export const galleryDateDays = { day: 0, week: 7, month: 30, year: 365 };
export type GalleryDate = "" | keyof typeof galleryDateDays;

export type GalleryReviewRating = "all" | "unrated" | "liked" | "disliked";

export interface GalleryFilterValues extends Record<GalleryFacet, string[]> {
  date: GalleryDate;
  rating: Exclude<GalleryReviewRating, "all"> | "";
  viewed: "" | "unviewed" | "viewed";
  comparison: "" | "compared" | "standalone";
  /** Uploaded images instead of generations. */
  uploads: boolean;
}

/** A named gallery view restores its search, filters and sort. */
export interface SavedGalleryView {
  id: string;
  name: string;
  search: string;
  filters: Partial<GalleryFilterValues>;
  sort: GallerySort;
}

/** A gallery filter set as the gallery and its saved views hold it. */
export type GalleryFilterParams = Partial<Record<GalleryFacet, string[]>> & {
  date?: GalleryDate;
  rating?: string;
  viewed?: string;
  comparison?: string;
  uploads?: boolean;
};

/** The gallery request's parameters for `filters` (GET /api/gallery). */
export function appendGalleryFilters(params: URLSearchParams, filters: GalleryFilterParams) {
  for (const key of galleryFacets)
    for (const value of filters[key] || []) params.append(key, value);
  if (filters.rating === "unrated") params.set("unrated", "1");
  else if (filters.rating) params.set("rating", filters.rating);
  if (filters.comparison) params.set("comparison", filters.comparison);
  if (filters.viewed) params.set("viewed", filters.viewed);
  params.set("uploads", filters.uploads ? "1" : "0");
  if (filters.date) {
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - galleryDateDays[filters.date]);
    params.set("since", since.toISOString());
  }
  return params;
}
