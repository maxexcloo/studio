// Taste's profile, whose LoRA ratings the composer and the Library show, and the suggestions Dream's pages
// count beside their own.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type {
  TastePreferenceEditInput,
  TasteProfile,
  TasteSide,
  TasteSuggestion,
} from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";
import { hasPlugin, useMe } from "../account/settings";
import { optimistic, queryClient } from "../client/client";
import { gated } from "../client/gate";

export const tasteKeys = {
  all: ["plugin", "taste"],
  profile: ["plugin", "taste", "profile"],
} as const;

export const tasteQueries = {
  profile: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/taste/profile"),
      queryKey: tasteKeys.profile,
    }),
};

const key = tasteKeys.profile;

export const useTaste = () => {
  const me = useMe();
  return useQuery(() => gated(tasteQueries.profile(), hasPlugin(me, "taste"), null));
};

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

const loraRefs = (side?: TasteSide) =>
  (side?.refs ?? []).filter((r) => r.kind === "loras").map((r) => r.id);

/** LoRAs liked ("star") and disliked ("hide") in Taste, by name; none while Taste is off. */
export const useLoraRatings = () => {
  const me = useMe();
  return useQuery(() => ({
    ...gated(tasteQueries.profile(), hasPlugin(me, "taste"), null),
    select: (p: TasteProfile | null) =>
      new Map<string, string>([
        ...loraRefs(p?.preferences.dislikes).map((id) => [id, "hide"] as const),
        ...loraRefs(p?.preferences.likes).map((id) => [id, "star"] as const),
      ]),
  }));
};

/** Likes, Dislikes or clears (null) a LoRA in Taste. */
export const useRateLora = () => {
  const save = useSaveTaste();
  return (name: string, rating: "star" | "hide" | null) => {
    const p = queryClient.getQueryData<TasteProfile>(key)?.preferences;
    if (!p) return;
    const without = (side: TasteSide) => ({
      ...side,
      refs: (side.refs ?? []).filter((r) => r.kind !== "loras" || r.id !== name),
    });
    const likes = without(p.likes),
      dislikes = without(p.dislikes);
    if (rating) (rating === "star" ? likes : dislikes).refs.push({ kind: "loras", id: name });
    save.mutate({ likes, dislikes });
  };
};

/** Changes the cached profile, on every screen that shows it. */
export const showProfile = (change: (p: TasteProfile) => Partial<TasteProfile>) =>
  queryClient.setQueryData<TasteProfile | null>(key, (p) => p && { ...p, ...change(p) });

/** Avoidances only Dream's passes suggest, until confirmed or dismissed; none while Taste is off. */
export const useSuggestedAvoids = () => {
  const me = useMe();
  return useQuery(() => ({
    ...gated(tasteQueries.profile(), hasPlugin(me, "taste"), null),
    select: (p: TasteProfile | null) =>
      (p?.asks ?? []).filter(
        (a) => a.suggested && !p!.preferences.dislikes.refs?.some((r) => r.id === a.phrase),
      ),
  }));
};

const showTidyUps = (back: TasteSuggestion[]) =>
  void showProfile((p) => ({
    suggestions: [
      ...(p.suggestions ?? []).filter((s) => !back.some((x) => x.id === s.id)),
      ...back,
    ].sort((a, b) => a.id - b.id),
  }));
/** Takes tidy-ups off every screen at once, and answers what shows them again. */
export const hideTidyUps = (gone: TasteSuggestion[]) => {
  showProfile((p) => ({
    suggestions: p.suggestions?.filter((s) => !gone.some((x) => x.id === s.id)),
  }));
  return () => showTidyUps(gone);
};

export type Decision = {
  suggestion: TasteSuggestion;
  action: "accept" | "refuse";
  phrase?: string;
};
export const decideSuggestion = ({ suggestion, action, phrase }: Decision) =>
  api.request("PUT /api/plugins/taste/suggestions/{id}", {
    params: { id: String(suggestion.id) },
    body: { action, phrase },
  });
/** Takes back an accepted or refused tidy-up, which shows again. */
export const undoSuggestion = async (id: number) =>
  showTidyUps([
    await api.request("DELETE /api/plugins/taste/suggestions/{id}", {
      params: { id: String(id) },
    }),
  ]);
