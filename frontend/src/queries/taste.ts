import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { TastePreferenceEditInput, TasteProfile } from "../api/types.gen";
import { tasteKeys, tasteQueries } from "../data/plugins/taste/queries";
import { optimistic, queryClient } from "./client";

const key = tasteKeys.profile;

export const useTaste = () => useQuery(() => tasteQueries.profile());

/** Saves likes, dislikes and areas as they change; the cache takes the edit at once. */
export const useSaveTaste = () => {
  const save = useMutation(() => ({
    mutationFn: (patch: TastePreferenceEditInput) =>
      api.request("PATCH /api/plugins/taste/profile", { body: patch }),
  }));
  return {
    mutate: optimistic(save, (patch) => {
      const previous = queryClient.getQueryData<TasteProfile>(key);
      if (!previous) return;
      queryClient.setQueryData(key, {
        ...previous,
        preferences: { ...previous.preferences, ...patch } as TasteProfile["preferences"],
      });
      return () => queryClient.setQueryData(key, previous);
    }),
  };
};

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

/** Removes a chat note; taste.changed rereads the profile. */
export const useRemoveNote = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/taste/notes/{id}", { params: { id: String(id) } }),
  }));
