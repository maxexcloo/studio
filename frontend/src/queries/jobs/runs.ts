import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { StoreGallerySet, StoreMedia } from "../../api/types.gen";
import { keys, queries, type SetFilter } from "../../data/cache/queries";
import { queryClient } from "../client/client";
import { gated } from "../client/gate";

/** A run's name, from the run or one of its items: its own title, else its item's title or prompt. */
export const runTitle = (r?: StoreGallerySet | StoreMedia) =>
  (r && ("members" in r ? r.title || r.name : r.setTitle || r.title || r.prompt)) || "Untitled Run";
/** Every run of one thread, such as a chat's turns, newest first; none while it has no `filter`. */
export const useThreadRuns = (filter: () => SetFilter | undefined) =>
  useQuery(() => gated(queries.allSets(filter() ?? {}), !!filter(), [] as StoreGallerySet[]));

export const useRenameRun = () =>
  useMutation(() => ({
    mutationFn: ({ id, title, notes }: { id: number; title: string; notes?: string }) =>
      api.request("PUT /api/sets/{set}", { params: { set: String(id) }, body: { title, notes } }),
    // Title & Notes shows the failure in place.
    meta: { inlineError: true },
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
