// Taste over the Taste plugin: the account's own preferences, what Studio learnt from its ratings,
// and edits, resets and refreshes. Taste events keep both queries current.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import { tasteKeys, tasteQueries } from "studio-web/taste";
import type { TasteMarksInput, TastePreferenceEditInput } from "studio-web/types";

export type { TasteTrait } from "studio-web/taste";
export type MarkKind = keyof TasteMarksInput;
export type Area = "chats" | "dream" | "suggestions" | "writing";

/** Mark kinds as Favourites and Prefer Less name them, in legacy's order. */
export const MARK_KINDS: [MarkKind, string][] = [
  ["words", "Word"],
  ["models", "Model"],
  ["loras", "LoRA"],
  ["shapes", "Shape"],
  ["tags", "Tag"],
];
export const kindLabel = (kind: string) => MARK_KINDS.find(([each]) => each === kind)?.[1] ?? kind;

const NO_MARKS: TasteMarksInput = {
  loras: null,
  models: null,
  shapes: null,
  tags: null,
  words: null,
};
/** A Favourites or Prefer Less edit adding or removing one value. */
export const markEdit = (kind: MarkKind, value: string, remove = false) => {
  const one = { ...NO_MARKS, [kind]: [value] };
  return remove ? { add: NO_MARKS, remove: one } : { add: one, remove: NO_MARKS };
};

export function useTaste() {
  const client = useQueryClient();
  const profile = useQuery(tasteQueries.profile());
  const settle = () => client.invalidateQueries({ queryKey: tasteKeys.all });
  const edit = useMutation({
    mutationFn: (body: TastePreferenceEditInput) =>
      api.request("PATCH /api/plugins/taste/profile", { body }),
    onSuccess: (saved) => client.setQueryData(tasteKeys.profile, saved),
    onSettled: settle,
  });
  const reset = useMutation({
    mutationFn: () => api.request("POST /api/plugins/taste/reset"),
    onSettled: settle,
  });
  const clear = useMutation({
    mutationFn: () => api.request("DELETE /api/plugins/taste/profile"),
    onSettled: settle,
  });
  return { clear, edit, profile, reset };
}

export function useLearnt() {
  const client = useQueryClient();
  const learnt = useQuery(tasteQueries.explain());
  const refresh = useMutation({
    mutationFn: () => api.request("POST /api/plugins/taste/refresh"),
    onSettled: () => client.invalidateQueries({ queryKey: tasteKeys.all }),
  });
  return { learnt, refresh };
}
