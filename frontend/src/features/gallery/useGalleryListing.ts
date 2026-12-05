import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { type MediaFilter, queries } from "studio-web";

import { type GalleryEntry, entriesOf, useGalleryList, useTimeline, useWork } from "./galleryData";
import { type GalleryChoice, byDate, filterOf, filtered } from "./galleryState";

/** The routes that show a list of their own: Review's unrated items and Comparisons. */
export type ListRoute = "comparisons" | "review" | undefined;

/** The list filter a route shows over the gallery's choices. */
function routeFilter(choice: GalleryChoice, route: ListRoute): MediaFilter {
  const filter = filterOf(choice);
  if (route === "review")
    return { ...filter, source: undefined, trash: undefined, verdict: "neutral" };
  if (route === "comparisons") return { ...filter, comparison: "compared", kind: "image" };
  return filter;
}

/**
 * What the gallery lists for its choices: the media with unfinished work among it, by day where
 * the order runs by date, the day index and the count.
 */
export function useGalleryListing(choice: GalleryChoice, route: ListRoute, enabled: boolean) {
  const filter = Object.fromEntries(
    Object.entries(routeFilter(choice, route)).filter(([, each]) => each !== undefined),
  ) as MediaFilter;
  const scope = JSON.stringify(filter);
  const { transient } = choice;
  const list = useGalleryList(filter, transient.until, enabled);
  const dated = byDate(choice);
  const timeline = useTimeline(filter, enabled && !transient.similar);
  const preferences = useQuery(queries.preferences()).data;
  // Work shows in the plain gallery; a set shows its queued work too.
  const plain =
    !route && !choice.uploads && !transient.trash && !transient.similar && !transient.collection;
  const work = useWork(
    choice.kind,
    transient.set ? "queued" : (preferences?.galleryWork ?? "none"),
    enabled && plain && !choice.query && !filtered(choice.filters) && dated,
  );
  const older = list.older;
  // All leaves disliked items out; the Disliked filter shows them.
  const items = useMemo(
    () =>
      choice.filters.rating || route
        ? list.items
        : list.items.filter((item) => item.verdict !== "dislike"),
    [list.items, choice.filters.rating, route],
  );
  const entries: GalleryEntry[] = useMemo(
    () =>
      entriesOf(items, plain ? work : [], {
        byDay: dated,
        complete: !older.hasNextPage,
        oldest: choice.sort === "oldest",
      }),
    [items, work, dated, older.hasNextPage, choice.sort],
  );
  return {
    entries,
    filter,
    items,
    list,
    scope,
    timeline,
    /** Every page loaded, for Select All. */
    loadAll: async (signal: AbortSignal) => {
      let more = older.hasNextPage;
      while (more && !signal.aborted) more = (await older.fetchNextPage()).hasNextPage;
    },
    byDay: dated,
  };
}
export type GalleryListing = ReturnType<typeof useGalleryListing>;
