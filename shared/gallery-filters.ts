/** The gallery's facets: a result matches any of a facet's values. */
export const galleryFacets = ["model", "lora", "size", "aspect", "tag", "origin"] as const;
export type GalleryFacet = (typeof galleryFacets)[number];
/** How many days back from the start of today each date filter reaches. */
export const galleryDateDays = { day: 0, week: 7, month: 30, year: 365 };
export type GalleryDate = "" | keyof typeof galleryDateDays;

/** A gallery filter set as the gallery and its saved views hold it (frontend GalleryFilters.tsx). */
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
