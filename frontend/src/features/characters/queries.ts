import { queryOptions } from "@tanstack/react-query";

import type { Character } from "../../../shared/characters";
import type { ReferenceAsset } from "../../../shared/media";
import { api } from "../../api";

/** A character as `/api/characters` lists it: its images that still exist, as reference assets. */
export interface CharacterCard extends Character {
  references: ReferenceAsset[];
  missing: number;
}

export const charactersQuery = queryOptions({
  queryKey: ["characters"],
  queryFn: async () => (await api<{ characters: CharacterCard[] }>("/api/characters")).characters,
});
