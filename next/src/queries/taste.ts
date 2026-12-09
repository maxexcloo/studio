import { useMutation, useQuery } from "@tanstack/solid-query";
import type { TastePreferenceEditInput, TasteProfile } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";

const key = ["taste"];

export const useTaste = () =>
  useQuery(() => ({ queryKey: key, queryFn: () => api.request("GET /api/plugins/taste/profile") }));

/** Saves likes, dislikes and areas as they change; the cache takes the edit at once. */
export const useSaveTaste = () =>
  useMutation(() => ({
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
  }));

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
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  }));
