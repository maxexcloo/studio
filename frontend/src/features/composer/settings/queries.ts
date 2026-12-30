// Saving and deleting a recipe, and the LoRAs its model still takes.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { StoreRecipeInput } from "../../../api/types.gen";
import { libraryQueries } from "../../../data/library/library";
import { gated } from "../../../queries/client/gate";

/** Saves a recipe, over the one of its name; the change reaches every list as an event. */
export const useSaveRecipe = () =>
  useMutation(() => ({
    mutationFn: (body: StoreRecipeInput) => api.request("PUT /api/library/recipes", { body }),
  }));

export const useDeleteRecipe = () =>
  useMutation(() => ({
    mutationFn: (name: string) => api.request("DELETE /api/library/recipes", { query: { name } }),
  }));

/** The names of the LoRAs Radiance offers for a model, gated until one is wanted. */
export const useLoraNames = (model: () => string | undefined) =>
  useQuery(() => ({
    ...gated(libraryQueries.loras(model() ?? ""), !!model(), { data: [] }),
    select: (listing: { data?: unknown[] | null }) =>
      (listing.data ?? []).map((r) => String((r as { id?: unknown } | null)?.id)),
  }));
