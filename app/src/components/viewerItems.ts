// What the viewer pages through, as legacy offered it: the list it opened on (Gallery Results or a
// run's set), the item's own set, or the item's versions. The strip switches between them.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { queries, useMediaItem, useMediaList } from "studio-web";

import type { MediaItem } from "@/data/media";
import { filterFromParams } from "@/data/viewerFilter";
import type { SegmentedProps } from "@/ui/types";

const SOURCES = ["results", "set", "versions"] as const;
type Source = (typeof SOURCES)[number];
type Params = Partial<Record<string, string | string[]>>;

export function useViewerItems(params: Params, id: number) {
  const filter = filterFromParams(params);
  const [source, setSource] = useState<Source>("results");
  const list = useMediaList(filter);
  const single = useMediaItem(id);
  const listed = list.items.length > 1 && list.items.some((each) => each.id === id);
  const setId = single.data?.setId || list.items.find((each) => each.id === id)?.setId || "";
  // A list that is the item's set already offers no separate Set.
  const ownSet = setId !== "" && filter.set !== setId;
  const set = useMediaList({ set: setId }, { enabled: source === "set" && ownSet });
  const versions = useQuery({
    ...queries.versions(id),
    enabled: source === "versions" || (!list.isPending && !listed),
  });
  const lone = single.data ? [single.data] : [];
  const results = listed ? list.items : (versions.data ?? lone);
  const items: MediaItem[] =
    source === "set" && set.items.length
      ? set.items
      : source === "versions" && versions.data?.length
        ? versions.data
        : results;
  const index = Math.max(
    0,
    items.findIndex((each) => each.id === id),
  );

  const options: SegmentedProps["options"] = [
    ...(listed ? [{ label: filter.set ? "Set" : "Gallery Results", value: "results" }] : []),
    ...(ownSet ? [{ label: "Set", value: "set" }] : []),
    ...((versions.data?.length ?? 0) > 1 || listed
      ? [{ label: "Versions", value: "versions" }]
      : []),
  ];
  const strip: SegmentedProps | undefined =
    options.length > 1
      ? {
          label: "Show",
          onChange: (value) => setSource(SOURCES.find((each) => each === value) ?? "results"),
          options,
          value: source,
        }
      : undefined;

  const pending =
    list.isPending ||
    versions.isLoading ||
    (source === "set" && set.isLoading) ||
    (!items[index] && single.isLoading);
  /** Loads the next page of the opened list as the viewer nears its end. */
  const near = (at: number) => {
    if (
      source === "results" &&
      at >= items.length - 3 &&
      list.hasNextPage &&
      !list.isFetchingNextPage
    )
      void list.fetchNextPage();
  };
  return { index, item: items[index] ?? single.data, items, near, pending, single, source, strip };
}
