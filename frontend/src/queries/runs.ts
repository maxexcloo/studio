import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { StoreGallerySet } from "../api/types.gen";
import { keys, queries, type SetFilter } from "../data/core";
import { queryClient } from "./client";
import { gated } from "./gate";

export const runTitle = (r: StoreGallerySet) => r.title || r.name || "Untitled Run";
/** Every run of one thread, such as a chat's turns, newest first; none while it has no `filter`. */
export const useThreadRuns = (filter: () => SetFilter | undefined) =>
  useQuery(() => gated(queries.allSets(filter() ?? {}), !!filter(), [] as StoreGallerySet[]));

export const useRenameRun = () =>
  useMutation(() => ({
    mutationFn: ({ id, title }: { id: number; title: string }) =>
      api.request("PUT /api/sets/{set}", { params: { set: String(id) }, body: { title } }),
  }));
/** Pins a run at once in the lists read whole, until Studio's set.updated refreshes them. */
export const usePinRun = () =>
  useMutation(() => ({
    mutationFn: ({ id, pinned }: { id: number; pinned: boolean }) =>
      api.request("PUT /api/sets/{set}", { params: { set: String(id) }, body: { pinned } }),
    onMutate: ({ id, pinned }) =>
      queryClient.setQueriesData<StoreGallerySet[]>({ queryKey: [...keys.sets, "all"] }, (sets) =>
        sets?.map((s) => (s.id === id ? { ...s, pinned } : s)),
      ),
    onError: () => void queryClient.invalidateQueries({ queryKey: keys.sets }),
  }));
