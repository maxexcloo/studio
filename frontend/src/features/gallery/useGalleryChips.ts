import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { type MediaFilter, queries } from "studio-web";

import { formatDate } from "../../ui/dates";
import { useAccount } from "../auth/AccountGate";
import type { FilterChip } from "./FilterChips";
import { useFilterChips } from "./FilterPanel";
import { useFacets, useTimeline } from "./galleryData";
import { type Strictness, emptyFilters } from "./galleryState";
import { itemTitle } from "./itemLabels";
import { runTitle } from "./RunCard";
import { similarChipLabels, similarStrictnessOptions } from "./similarStrictness";
import type { GalleryChoiceState } from "./useGalleryChoice";
import type { GalleryListing } from "./useGalleryListing";
import { useOriginThread } from "./useOriginThread";

/**
 * The toolbar's chips: each filter value, then Similar with its strictness, a run, a thread's
 * results or a collection shown alone and the date jump; and Clear, which keeps the view, search
 * and order.
 */
export function useGalleryChips(
  gallery: GalleryChoiceState,
  listing: GalleryListing,
  facetsWanted: boolean,
) {
  const { choice, setFilters, setStrictness, setTransient } = gallery;
  const { transient } = choice;
  const plugin = Boolean(useAccount().data?.enabledPlugins?.includes("compare"));
  const facets = useFacets(listing.filter, facetsWanted);
  // Comparison Status shows only where it would narrow: some items, but not all, are compared.
  // That is checked once as the panel opens, not again for each choice made in it.
  const chosen = Boolean(choice.filters.comparison);
  const [opening, setOpening] = useState<{
    filter: MediaFilter;
    total: number | null | undefined;
  }>();
  const open = useEffectEvent(() =>
    setOpening((kept) =>
      kept?.total === undefined ? { filter: listing.filter, total: listing.timeline.total } : kept,
    ),
  );
  const loaded = listing.timeline.total !== undefined;
  useEffect(() => {
    if (facetsWanted) open();
    else setOpening(undefined);
  }, [facetsWanted, loaded]);
  const compared = useTimeline(
    { ...opening?.filter, comparison: "compared" },
    plugin && !chosen && Boolean(opening),
    true,
  ).total;
  const compare = plugin && (chosen || (!!compared && compared < (opening?.total ?? 0)));
  const similarId = Number(transient.similar) || 0;
  const source = useQuery({ ...queries.item(similarId), enabled: Boolean(similarId) }).data;
  const collections = useQuery({
    ...queries.collections(),
    enabled: Boolean(transient.collection),
  }).data;
  const run = useInfiniteQuery({
    ...queries.sets({ set: transient.set }),
    enabled: Boolean(transient.set),
  }).data?.pages[0]?.items?.[0];
  // "Chat · Fox Ideas" for one thread's results.
  const thread = useOriginThread({
    origin: transient.thread?.origin ?? "composer",
    originRef: transient.thread?.ref,
  });
  const extra: FilterChip[] = [];
  if (transient.similar)
    extra.push({
      key: "similar",
      label: `${similarChipLabels[choice.strictness]} ${source ? itemTitle(source) : "Item"}`,
      remove: () => setTransient({ similar: undefined }, true),
      choice: {
        label: "Strictness",
        value: choice.strictness,
        options: similarStrictnessOptions,
        onChange: (value) => setStrictness(value as Strictness),
      },
    });
  if (transient.set)
    extra.push({
      key: "set",
      label: run ? runTitle(run) : "This Run",
      remove: () => setTransient({ set: undefined }, true),
    });
  if (transient.thread)
    extra.push({
      key: "thread",
      label: thread.label,
      remove: () => setTransient({ thread: undefined }, true),
    });
  if (transient.collection)
    extra.push({
      key: "collection",
      label: collections?.find((each) => each.id === transient.collection)?.name ?? "Collection",
      remove: () => setTransient({ collection: undefined }),
    });
  if (transient.until)
    extra.push({
      key: "until",
      label: `Before ${formatDate(transient.until)}`,
      remove: () => setTransient({ until: undefined }),
    });
  // Review lists unrated items alone, so it offers no Rating.
  const rating = listing.filter.review !== "pending";
  const chips = useFilterChips(choice.filters, setFilters, extra).filter(
    (chip) => rating || chip.key !== "rating",
  );
  return {
    chips,
    labels: chips.map((chip) => chip.label),
    clear: () => {
      setFilters(emptyFilters);
      setTransient({
        collection: undefined,
        set: undefined,
        similar: undefined,
        thread: undefined,
        until: undefined,
      });
    },
    facets,
    compare,
    rating,
  };
}
