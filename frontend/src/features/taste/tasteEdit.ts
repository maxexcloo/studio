import { api } from "studio-web";
import { type TasteProfile, tasteKeys } from "studio-web/taste";
import type { TasteMarks, TasteMarksInput, TastePreferenceEditInput } from "studio-web/types";

import { useSave } from "../settings/useSave";

export type MarkKind = keyof TasteMarks;
export const markKinds: MarkKind[] = ["loras", "models", "shapes", "tags", "words"];
const none: TasteMarksInput = { loras: [], models: [], shapes: [], tags: [], words: [] };
/** Marks of one kind, for an edit's `add` or `remove`. */
export const marks = (kind: MarkKind, values: string[]): TasteMarksInput => ({
  ...none,
  [kind]: values,
});

/** Marks a value in Favourites or Prefer Less, taking it out of the other. */
export function markAs(list: "favourites" | "less", kind: MarkKind, value: string) {
  const other = list === "favourites" ? "less" : "favourites";
  return {
    [list]: { add: marks(kind, [value]), remove: none },
    [other]: { add: none, remove: marks(kind, [value]) },
  } satisfies TastePreferenceEditInput;
}

const edited = (
  list: string[] | null,
  change?: { add?: string[] | null; remove?: string[] | null },
) =>
  [...new Set([...(list ?? []), ...(change?.add ?? [])])].filter(
    (value) => !change?.remove?.includes(value),
  );
const editedMarks = (current: TasteMarks, change?: TastePreferenceEditInput["favourites"]) =>
  Object.fromEntries(
    markKinds.map((kind) => [
      kind,
      edited(current[kind], { add: change?.add[kind], remove: change?.remove[kind] }),
    ]),
  ) as TasteMarks;

/**
 * Edits the account's own taste: what an edit adds or removes shows at once, and Studio's answer
 * settles it.
 */
export function useTasteEdit() {
  return useSave<TasteProfile, TastePreferenceEditInput>({
    queryKey: tasteKeys.profile,
    run: (body) => api.request("PATCH /api/plugins/taste/profile", { body }),
    apply: (profile, edit) => {
      const own = profile.preferences;
      const areas = { ...own.areas };
      for (const [area, change] of Object.entries(edit.areas ?? {})) {
        const key = area as keyof typeof areas;
        areas[key] = {
          guidance: change.guidance ?? areas[key].guidance,
          taste: change.taste ?? areas[key].taste,
        };
      }
      return {
        ...profile,
        preferences: {
          areas,
          exclusions: edited(own.exclusions, edit.exclusions ?? undefined),
          favourites: editedMarks(own.favourites, edit.favourites ?? undefined),
          less: editedMarks(own.less, edit.less ?? undefined),
          notes: edit.notes ?? own.notes,
        },
      };
    },
  });
}
