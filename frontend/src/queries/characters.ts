// Saved characters: people kept the same across runs.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { StudioRoutes } from "../api/types.gen";
import { queries } from "../data/core";

export type CharacterInput = StudioRoutes["POST /api/characters"]["request"];

export const useCharacters = () => useQuery(() => queries.characters());
export const saveCharacter = ({ id, input }: { id?: number; input: CharacterInput }) =>
  id
    ? api.request("PUT /api/characters/{id}", { params: { id: String(id) }, body: input })
    : api.request("POST /api/characters", { body: input });
export const useDeleteCharacter = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/characters/{id}", { params: { id: String(id) } }),
  }));
