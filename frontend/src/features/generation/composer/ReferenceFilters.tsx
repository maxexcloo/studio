import type { MediaFilter } from "studio-web";

import { FilterPanel } from "../../gallery/FilterPanel";
import { useFacets } from "../../gallery/galleryData";
import { filterOf, type GalleryFilters, type Sort } from "../../gallery/galleryState";

/** The gallery's images as the picker's search, filters and order choose them. */
export const galleryFilter = (query: string, filters: GalleryFilters, sort: Sort) =>
  filterOf({
    filters,
    kind: "image",
    query,
    sort,
    strictness: "similar",
    transient: {},
    trash: false,
    uploads: false,
  });

/** The gallery's Filter, its counts loading while it is open. */
export function ReferenceFilters({
  filter,
  value,
  onChange,
}: {
  filter: MediaFilter;
  value: GalleryFilters;
  onChange: (value: GalleryFilters) => void;
}) {
  const facets = useFacets(filter, true);
  return (
    <FilterPanel value={value} onChange={onChange} facetCounts={facets} compare={false} rating />
  );
}
