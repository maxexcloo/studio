// What Details adds to an item: its file and history, its versions, its upscales and what was made from it.
import { useQuery } from "@tanstack/solid-query";

import { queries } from "../../../data/cache/queries";
import { cachedVersions } from "../../../data/items/media";
import { queryClient } from "../../../queries/client/client";

/** An item's versions, read once per family as the viewer steps through it. */
export const useVersions = (id: () => number) =>
  useQuery(() => ({
    ...queries.versions(id()),
    initialData: () => cachedVersions(queryClient, id()),
  }));

/** An item's upscaled copies, newest first. */
export const useUpscales = (id: () => number, enabled?: () => boolean) =>
  useQuery(() => ({ ...queries.upscales(id()), enabled: enabled ? enabled() : true }));

export const useDerived = (id: () => number) =>
  useQuery(() => ({ ...queries.derived(id()), select: (items) => items ?? [] }));

/** An item's original file name, size, prompt history and timing, which only its own read carries. */
export const useDetail = (id: () => number) => useQuery(() => queries.detail(id()));

/** Reads what Details adds to an item ahead of its showing: its file, timing and versions. */
export const warmDetails = (id: number) => {
  void queryClient.prefetchQuery(queries.detail(id));
  if (!cachedVersions(queryClient, id)) void queryClient.prefetchQuery(queries.versions(id));
};
