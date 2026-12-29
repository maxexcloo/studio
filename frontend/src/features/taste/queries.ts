import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type {
  TastePreferenceEditInput,
  TasteProfile,
  TasteSide,
  TasteSuggestion,
} from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";
import { optimistic, queryClient } from "../../queries/client";
import { gated } from "../../queries/gate";
import { hasPlugin, useMe } from "../../queries/settings";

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

const showProfile = (change: (p: TasteProfile) => Partial<TasteProfile>) =>
  queryClient.setQueryData<TasteProfile | null>(key, (p) => p && { ...p, ...change(p) });

/** Removes something Taste learnt you keep asking for, for good, at once on every screen. */
export const useDismissAsk = () => {
  const dismiss = useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/taste/asks/{id}", { params: { id: String(id) } }),
  }));
  return optimistic(dismiss, (id: number) => {
    const gone = queryClient.getQueryData<TasteProfile>(key)?.asks?.filter((a) => a.id === id);
    showProfile((p) => ({ asks: p.asks?.filter((a) => a.id !== id) }));
    return () => showProfile((p) => ({ asks: [...(p.asks ?? []), ...(gone ?? [])] }));
  });
};

/** Adds a note, or edits one given its ID; taste.changed rereads the profile. */
export const useSaveNote = () =>
  useMutation(() => ({
    mutationFn: (note: { id?: number; text: string }) =>
      note.id
        ? api.request("PATCH /api/plugins/taste/notes/{id}", {
            params: { id: String(note.id) },
            body: { text: note.text },
          })
        : api.request("POST /api/plugins/taste/notes", { body: { text: note.text } }),
  }));

/** Removes a note; taste.changed rereads the profile. */
export const useRemoveNote = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/taste/notes/{id}", { params: { id: String(id) } }),
  }));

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

/** Confirms a suggested avoidance as a dislike marked never, which applies everywhere. */
export const useConfirmAvoid = () => {
  const save = useSaveTaste();
  return (phrase: string) => {
    const dislikes = queryClient.getQueryData<TasteProfile>(key)?.preferences.dislikes;
    if (!dislikes) return;
    const ref = { kind: "words", id: phrase, never: true };
    return save.mutate({ dislikes: { ...dislikes, refs: [...(dislikes.refs ?? []), ref] } });
  };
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

type Decision = { suggestion: TasteSuggestion; action: "accept" | "refuse"; phrase?: string };
export const decideSuggestion = ({ suggestion, action, phrase }: Decision) =>
  api.request("PUT /api/plugins/taste/suggestions/{id}", {
    params: { id: String(suggestion.id) },
    body: { action, phrase },
  });
/**
 * Accepts (`phrase` replacing the word it adds) or refuses one of Taste's tidy-ups, whose card goes
 * at once and comes back if that is refused; `onSuccess` hears of it once it lands.
 */
export const useDecideSuggestion = (onSuccess: (s: TasteSuggestion) => void) => {
  const decide = useMutation(() => ({ onSuccess, mutationFn: decideSuggestion }));
  return optimistic(decide, ({ suggestion }: Decision) => hideTidyUps([suggestion]));
};
/** Takes back an accepted or refused tidy-up, which shows again. */
export const undoSuggestion = async (id: number) =>
  showTidyUps([
    await api.request("DELETE /api/plugins/taste/suggestions/{id}", {
      params: { id: String(id) },
    }),
  ]);
