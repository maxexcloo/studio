import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { StoreMedia } from "../api/types.gen.ts";
import { marksMutation, restoreMutation, trashMutation, verdictMutation } from "./mutations.ts";
import { queries, type MediaFilter } from "./queries.ts";

/**
 * `enabled: false` holds the list, such as while another view is shown. A changed filter keeps the
 * previous results as placeholder data until the new ones arrive, unless the kind changed.
 */
export function useMediaList(filter: MediaFilter, { enabled = true } = {}) {
  const list = useInfiniteQuery({
    ...queries.media(filter),
    enabled,
    placeholderData: (previous, query) =>
      (query?.queryKey[1] as MediaFilter | undefined)?.kind === filter.kind ? previous : undefined,
  });
  return { ...list, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

export function useMediaItem(id: number) {
  return useQuery(queries.item(id));
}

export function useVerdict() {
  return useMutation(verdictMutation(useQueryClient()));
}

export function useMarks() {
  return useMutation(marksMutation(useQueryClient()));
}

export function useFavourite() {
  const marks = useMarks();
  return {
    ...marks,
    toggle: (item: StoreMedia) =>
      marks.mutate({ id: item.id, marks: { favourite: !item.favourite } }),
  };
}

export function useTrash() {
  return useMutation(trashMutation(useQueryClient()));
}

export function useRestore() {
  return useMutation(restoreMutation(useQueryClient()));
}
