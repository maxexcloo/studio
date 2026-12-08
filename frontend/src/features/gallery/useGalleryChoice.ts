import { useDebouncedCallback } from "@mantine/hooks";
import { useCallback, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { useRemembered } from "../auth/useRemembered";
import {
  type GalleryChoice,
  type GalleryFilters,
  type Kind,
  type ShownChoice,
  type Sort,
  type Transient,
  emptyFilters,
} from "./galleryState";
import { useSimilarStrictness } from "./similarStrictness";
import { galleryKind, galleryRouteView, galleryViewPath } from "./viewerLink";

/** The gallery's remembered order, which the header's tabs warm their list with. */
export const useGallerySort = () => useRemembered<Sort>("gallery-sort", "newest");

/** Review starts on items not yet viewed. */
const reviewFilters: GalleryFilters = { ...emptyFilters, viewed: "unviewed" };
export const useReviewFilters = () =>
  useRemembered<GalleryFilters>("gallery-review-filters", reviewFilters);

/**
 * The gallery's choices: filters and order are remembered per account, Review's apart from the
 * gallery's; Trash and Uploads are routes, which an item opened from them keeps in history state;
 * the search lasts while the page does; a set, collection, Similar and the date jump live in
 * history state.
 * `query` follows typing; the list reads `search`, which settles a moment after it.
 */
export function useGalleryChoice() {
  const location = useLocation();
  const navigate = useNavigate();
  const kind: Kind = galleryKind(location.pathname) ?? "image";
  const transient = (location.state ?? {}) as Transient;
  const route = galleryRouteView(location.pathname);
  const review = route === "review";
  const list = route ?? transient.list;
  const galleryFilters = useRemembered<GalleryFilters>("gallery-filters", emptyFilters);
  const reviewChoices = useReviewFilters();
  const [filters, setFilters] = review ? reviewChoices : galleryFilters;
  const gallerySort = useGallerySort();
  const reviewSort = useRemembered<Sort>("gallery-review-sort", "newest");
  const [sort, setSort] = review ? reviewSort : gallerySort;
  const [strictness, setStrictness] = useSimilarStrictness();
  const [query, setQueryText] = useState("");
  const [search, setSearch] = useState("");
  const settle = useDebouncedCallback(setSearch, 250);
  const setQuery = useCallback(
    (value: string) => {
      setQueryText(value);
      if (value) settle(value);
      else {
        settle.cancel();
        setSearch("");
      }
    },
    [settle],
  );
  // Navigation reads the latest location, so these keep one identity across viewer steps.
  const latest = useRef(location);
  latest.current = location;
  /** Changes history state in place; `push` adds an entry Back returns from. */
  const setTransient = useCallback(
    (change: Partial<Transient> & Record<string, unknown>, push = false) => {
      const { pathname, state } = latest.current;
      void navigate(pathname, { replace: !push, state: { ...(state as object), ...change } });
    },
    [navigate],
  );
  const choice: GalleryChoice = {
    filters,
    kind,
    query: search,
    sort,
    strictness,
    transient,
    trash: list === "trash",
    uploads: list === "uploads",
  };
  return {
    choice,
    query,
    setFilters,
    setQuery,
    setSort,
    setStrictness,
    setTransient,
    /** Shows Uploads, as an import finishes. */
    showUploads: () => {
      if (list !== "uploads") void navigate(galleryViewPath(kind, "uploads"));
    },
    /** Shows a saved view's choices at once, without waiting for the search to settle; its
     * Uploads is the route's to show. */
    show: (next: ShownChoice) => {
      settle.cancel();
      setQueryText(next.query);
      setSearch(next.query);
      setFilters(next.filters);
      setSort(next.sort);
    },
  };
}
export type GalleryChoiceState = ReturnType<typeof useGalleryChoice>;
