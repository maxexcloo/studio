// What Gallery shows: a view, search, filters and an order. Gallery and its Filters page share it,
// so it lives outside either screen for the session.
import { createStore } from "./store";

export type View =
  | "all"
  | "comparisons"
  | "image"
  | "review"
  | "sets"
  | "trash"
  | "uploads"
  | "video";
export type RatingFilter = "all" | "dislike" | "like";
export type Sort = "disliked" | "liked" | "newest" | "oldest" | "random" | "variety";
export type Strictness = "close" | "loose" | "similar";

/** Facets that take several values; any one matching is enough. */
export type FacetKey = "aspects" | "loras" | "models" | "origins" | "sizes" | "tags";

export type GalleryState = Record<FacetKey, string[]> & {
  /** A collection chosen in the view select. */
  collection?: string;
  comparison?: "compared" | "standalone";
  favourite: boolean;
  /** Only items made from nothing, not edits or versions of others. */
  originals: boolean;
  query: string;
  rating: RatingFilter;
  /** A saved view chosen in the view select; its filters fill the rest of the state. */
  saved?: string;
  /** A set opened from the Sets view. */
  set?: string;
  /** Items that look like this one. */
  similar?: { id: number; strictness: Strictness };
  sort: Sort;
  unviewed: boolean;
  /** The date scrubber's month: items made before this instant. */
  until?: number;
  view: View;
};

export const initialGallery: GalleryState = {
  aspects: [],
  favourite: false,
  loras: [],
  models: [],
  origins: [],
  originals: false,
  query: "",
  rating: "all",
  sizes: [],
  sort: "newest",
  tags: [],
  unviewed: false,
  view: "all",
};

export const galleryStore = createStore<GalleryState>(initialGallery);

/** Any change leaves a saved view, whose filter it no longer matches. */
export const changeGallery = (next: Partial<GalleryState>) =>
  galleryStore.set({ ...galleryStore.get(), saved: undefined, ...next });

/** How many filters narrow the view, for the Filter button and Clear Filters. */
export function filterCount(state: GalleryState) {
  const facets = (["aspects", "loras", "models", "origins", "sizes", "tags"] as const).reduce(
    (total, key) => total + state[key].length,
    0,
  );
  return (
    facets +
    [
      state.comparison,
      state.favourite,
      state.originals,
      state.rating !== "all",
      state.unviewed,
      state.until,
    ].filter(Boolean).length
  );
}
