import { api } from "studio-web";
import { type TasteProfile, tasteKeys } from "studio-web/taste";
import type { TastePreferenceEditInput, TasteRef } from "studio-web/types";

import { useSave } from "../settings/useSave";

export type Side = "likes" | "dislikes";
/** How many values Likes and Dislikes each hold, and Never Include's entries (internal/plugins/taste/profile.go). */
export const maxRefs = 48;
export const maxNever = 40;

const same = (a: TasteRef, b: TasteRef) =>
  a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();

/**
 * Edits the account's own taste: each field an edit carries replaces the old one at once, and
 * Studio's answer settles it. Liking a value takes it out of Dislikes, and the other way round.
 */
export function useTasteEdit() {
  return useSave<TasteProfile, TastePreferenceEditInput>({
    queryKey: tasteKeys.profile,
    run: (body) => api.request("PATCH /api/plugins/taste/profile", { body }),
    apply: (profile, edit) => {
      const next = { ...profile.preferences };
      for (const [side, other] of [
        ["likes", "dislikes"],
        ["dislikes", "likes"],
      ] as const) {
        const change = edit[side];
        if (!change) continue;
        next[side] = { refs: change.refs ?? [], text: change.text };
        next[other] = {
          ...next[other],
          refs: (next[other].refs ?? []).filter(
            (ref) => !change.refs?.some((picked) => same(ref, picked)),
          ),
        };
      }
      if (edit.never) next.never = edit.never;
      if (edit.areas) next.areas = edit.areas;
      return { ...profile, preferences: next };
    },
  });
}

/** Adds one value to Likes or Dislikes, as a learnt value's menu does. */
export function pick(profile: TasteProfile, side: Side, ref: TasteRef): TastePreferenceEditInput {
  const current = profile.preferences[side];
  return { [side]: { refs: [...(current.refs ?? []), ref], text: current.text } };
}
