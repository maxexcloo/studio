import {
  type QueryClient,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { loraName } from "../../../../shared/profiles";
import {
  type TasteFields,
  type TasteMarkKind,
  type TasteMarks,
  type TastePreferenceChanges,
  type TastePreferences,
  shapeName,
} from "../../../../shared/taste";
import { api } from "../../api";
import { modelsQuery } from "../generation/GenerationProvider";
import { loraInfoQuery } from "../generation/LoraPicker";
import { isProfile, profileName } from "../generation/payload";
import { suggestionsKey } from "./suggestions";

/** What Studio learnt and the person's own taste (backend/domain/taste.ts). */
export interface Taste {
  learnt: TasteFields;
  preferences: TastePreferences;
  loraScores: { name: string; strength?: number; score: number }[];
  updatedAt: string;
  signals: number;
  writer: boolean;
}
export const tasteQuery = queryOptions({
  queryKey: ["taste"],
  queryFn: () => api<Taste>("/api/taste"),
});

export function saveTasteCache(client: QueryClient, taste: Taste) {
  client.setQueryData(tasteQuery.queryKey, taste);
  void client.invalidateQueries({ queryKey: suggestionsKey, refetchType: "none" });
}

export const withoutTasteMark = (
  marks: TasteMarks | undefined,
  kind: TasteMarkKind,
  value: string,
) => ({
  ...marks,
  [kind]: (marks?.[kind] ?? []).filter((entry) => entry !== value),
});

/** Saves the person's own taste; each key replaces its whole value. A dialog shows its own error. */
export function useTasteChange(inlineError = false) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError },
    mutationFn: (preferences: TastePreferenceChanges) =>
      api<Taste>("/api/taste", { method: "PUT", body: JSON.stringify({ preferences }) }),
    onSuccess: (next) => saveTasteCache(client, next),
  });
}

/** Readable names for each kind of marked value; models no longer offered have none. */
export function useTasteValueNames() {
  const models = useQuery(modelsQuery);
  const loraInfo = useQuery(loraInfoQuery);
  return (kind: TasteMarkKind, value: string): string | undefined => {
    if (kind === "models") {
      const profile = models.data?.profiles.find((entry) => isProfile(entry, value));
      return profile && profileName(profile);
    }
    if (kind === "loras") return loraName(value, loraInfo.data?.loras[value]);
    if (kind === "shapes") return shapeName(value);
    return value;
  };
}
