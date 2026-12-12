import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { TastePreferenceEditInput, TasteProfile } from "../api/types.gen";
import { tasteKeys, tasteQueries } from "../data/plugins/taste/queries";
import { queryClient, withRollback } from "./client";

const key = tasteKeys.profile;

export const useTaste = () => useQuery(() => tasteQueries.profile());

/** Saves likes, dislikes and areas as they change; the cache takes the edit at once. */
export const useSaveTaste = () =>
  useMutation(() =>
    withRollback({
      mutationFn: (patch: TastePreferenceEditInput) =>
        api.request("PATCH /api/plugins/taste/profile", { body: patch }),
      onMutate: (patch) => {
        const previous = queryClient.getQueryData<TasteProfile>(key);
        if (previous)
          queryClient.setQueryData(key, {
            ...previous,
            preferences: { ...previous.preferences, ...patch } as TasteProfile["preferences"],
          });
        return { previous };
      },
      onError: (_e, _p, context) => queryClient.setQueryData(key, context?.previous),
    }),
  );

/** Refresh learns from recent ratings, Reset forgets what was learnt, Clear empties the whole profile. */
export const useTasteAction = () =>
  useMutation(() => ({
    mutationFn: (action: "refresh" | "reset" | "clear") =>
      action === "clear"
        ? api.request("DELETE /api/plugins/taste/profile")
        : api.request(
            action === "refresh"
              ? "POST /api/plugins/taste/refresh"
              : "POST /api/plugins/taste/reset",
          ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tasteKeys.all }),
  }));
