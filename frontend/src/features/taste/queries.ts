// What only Taste's own page changes of the profile, which `queries/plugins/taste.ts` reads for the rest of Studio.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { TasteProfile, TasteSuggestion } from "../../api/types.gen";
import { tasteKeys } from "../../data/plugin-cache/taste";
import { optimistic, queryClient } from "../../queries/client/client";
import {
  decideSuggestion,
  type Decision,
  hideTidyUps,
  showProfile,
  useSaveTaste,
} from "../../queries/plugins/taste";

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

/** Removes something Taste learnt you keep asking for, for good, at once on every screen. */
export const useDismissAsk = () => {
  const dismiss = useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/taste/asks/{id}", { params: { id: String(id) } }),
  }));
  return optimistic(dismiss, (id: number) => {
    const gone = queryClient
      .getQueryData<TasteProfile>(tasteKeys.profile)
      ?.asks?.filter((a) => a.id === id);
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

/** Confirms a suggested avoidance as a dislike marked never, which applies everywhere. */
export const useConfirmAvoid = () => {
  const save = useSaveTaste();
  return (phrase: string) => {
    const dislikes = queryClient.getQueryData<TasteProfile>(tasteKeys.profile)?.preferences
      .dislikes;
    if (!dislikes) return;
    const ref = { kind: "words", id: phrase, never: true };
    return save.mutate({ dislikes: { ...dislikes, refs: [...(dislikes.refs ?? []), ref] } });
  };
};

/**
 * Accepts (`phrase` replacing the word it adds) or refuses one of Taste's tidy-ups, whose card goes
 * at once and comes back if that is refused; `onSuccess` hears of it once it lands.
 */
export const useDecideSuggestion = (onSuccess: (s: TasteSuggestion) => void) => {
  const decide = useMutation(() => ({ onSuccess, mutationFn: decideSuggestion }));
  return optimistic(decide, ({ suggestion }: Decision) => hideTidyUps([suggestion]));
};
