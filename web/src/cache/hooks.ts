import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import type { StoreMedia } from "../api/types.gen.ts";
import {
  marksMutation,
  reportMutation,
  restoreMutation,
  trashMutation,
  verdictMutation,
} from "./mutations.ts";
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

export function useVerdict() {
  return useMutation(verdictMutation(useQueryClient()));
}

export function useMarks() {
  return useMutation(marksMutation(useQueryClient()));
}

export function useReport() {
  return useMutation(reportMutation());
}

/** Toggles an item's star: a starred item goes back to neutral. */
export function useStar() {
  const verdict = useVerdict();
  return {
    ...verdict,
    toggle: (item: StoreMedia) =>
      verdict.mutate({ id: item.id, verdict: item.verdict === "star" ? "neutral" : "star" }),
  };
}

export function useTrash() {
  return useMutation(trashMutation(useQueryClient()));
}

export function useRestore() {
  return useMutation(restoreMutation(useQueryClient()));
}
