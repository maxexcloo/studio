// How the filters differ from how the page starts, and putting them back.
import {
  choices,
  type Choices,
  choose,
  FILTERS,
  type Kind,
  narrowedWithEntry,
  type Scope,
  unfiltered,
} from "../../../app/gallery/gallery-state";

/** Puts every filter back as the page starts and, unless one is given to keep, clears the search. */
export const clearFilters = (kind: Scope, q = "") =>
  choose(kind, { q, ...unfiltered(kind), saved: undefined, edited: undefined });

/** Whether the view is an origin already (Dream, Civitai, Reddit), so Origin neither shows nor counts there. */
export const viewIsOrigin = (c: Pick<Choices, "view">) =>
  c.view === "dream" || c.view === "civitai" || c.view === "reddit";

/** Whether the view is a rating already (Liked, Disliked), so Rating neither shows nor counts there. */
export const viewIsRating = (c: Choices) => c.view === "liked" || c.view === "disliked";

/** How many filters differ from how the page starts, each value of one that holds several counting: the Filters button's badge. */
export const filtersChanged = (kind: Scope) => {
  const start = unfiltered(kind);
  const c = choices(kind);
  // View › Liked and Disliked are ratings already, so Rating neither shows nor counts there.
  const off = (k: (typeof FILTERS)[number]) =>
    (k === "rating" && viewIsRating(c)) || (k === "origin" && viewIsOrigin(c));
  return FILTERS.reduce((n, k) => {
    const value = c[k];
    if (off(k) || String(value) === String(start[k])) return n;
    return n + (Array.isArray(value) ? value.length || 1 : 1);
  }, 0);
};

/** Whether the gallery is in Review at its default filters with no search or narrowing. */
export const unfilteredReview = (kind: Kind) => {
  const c = choices(kind);
  return c.view === "review" && !filtersChanged(kind) && !c.q.trim() && !narrowedWithEntry(kind);
};
