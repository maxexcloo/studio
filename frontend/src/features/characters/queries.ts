import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";

import type { Character } from "../../../../shared/characters";
import type { ReferenceAsset } from "../../../../shared/media";
import { api, post } from "../../api";

/** A character as `/api/characters` lists it: its images that still exist, as reference assets. */
export interface CharacterCard extends Character {
  references: ReferenceAsset[];
  missing: number;
}
interface CharacterFields {
  name: string;
  description: string;
  referenceIds?: string[];
}

export const charactersQuery = queryOptions({
  queryKey: ["characters"],
  queryFn: async () => (await api<{ characters: CharacterCard[] }>("/api/characters")).characters,
});

export function requestPersonIdeas(
  assetIds: string[],
  options?: { request?: string; avoid?: string[] },
) {
  return post<{ options: string[] }>("/api/assistant/cards/ideas", { assetIds, ...options });
}

export const personIdeasQuery = (assetIds: string[]) =>
  queryOptions({
    queryKey: ["person-ideas", ...assetIds],
    queryFn: () => requestPersonIdeas(assetIds),
    staleTime: Infinity,
  });

export function deleteCharacter(id: string) {
  return api(`/api/characters/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Saves a new character, or `id`'s changes, and refreshes the list. */
export function useSaveCharacter(id?: string) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: async (fields: CharacterFields) =>
      (
        await api<{ character: CharacterCard }>(
          id ? `/api/characters/${encodeURIComponent(id)}` : "/api/characters",
          { method: id ? "PUT" : "POST", body: JSON.stringify(fields) },
        )
      ).character,
    onSuccess: () => client.invalidateQueries({ queryKey: charactersQuery.queryKey }),
  });
}
