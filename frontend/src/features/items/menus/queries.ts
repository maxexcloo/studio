// What an item's menus make of it at once: a video's edits, a saved frame and more like it; and its
// upscales, which one shows in its place.
import { useMutation } from "@tanstack/solid-query";
import { createSignal, onCleanup } from "solid-js";

import { api } from "../../../api/client";
import type { StoreUpscale } from "../../../api/types.gen";
import { queries } from "../../../data/cache/queries";
import { showUpscaleMutation } from "../../../data/changes/mutations";
import { heldOrAsked, queryClient, useRollback } from "../../../queries/client/client";

export const useVideoEdit = () =>
  useMutation(() => ({
    mutationFn: ({ id, edit }: { id: number; edit: string }) =>
      api.request("POST /api/media/{id}/video-edit", {
        params: { id: String(id) },
        body: { edit },
      }),
  }));

export const useSaveFrame = () =>
  useMutation(() => ({
    mutationFn: ({ id, at }: { id: number; at: number }) =>
      api.request("POST /api/media/{id}/frames", { params: { id: String(id) }, body: { at } }),
  }));

/** The assistant writes variations of the item's prompt, or of its whole run's (`scope: "set"`), and runs them. */
export const useMoreLikeThis = () =>
  useMutation(() => ({
    mutationFn: (body: {
      id: number;
      model: string;
      generationModel?: string;
      scope?: "set";
      count?: number;
    }) => api.request("POST /api/assistant/more", { body: { count: 4, ...body } }),
  }));

/** An item's upscaled copies, newest first: the cached list, else read from Studio. */
export const fetchUpscales = (id: number) =>
  queryClient.fetchQuery(queries.upscales(id)).then((list) => list ?? []);

/**
 * Reads any item's upscaled copies straight from the cache, as menus built for many items at once
 * need, asking for them the first time and again once a new copy lands; readers update as they do.
 */
export function useCachedUpscales() {
  const [changes, setChanges] = createSignal(0, { ownedWrite: true });
  onCleanup(
    queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[2] === "upscales" && event.type !== "observerResultsUpdated")
        setChanges((n) => n + 1);
    }),
  );
  return (id: number): StoreUpscale[] | undefined => {
    changes();
    const state = heldOrAsked(queries.upscales(id));
    return state?.data === undefined ? undefined : (state.data ?? []);
  };
}

/** Shows one of an item's upscales in its place, or the original without one. */
export const useShowUpscale = () => useRollback(showUpscaleMutation(queryClient));
