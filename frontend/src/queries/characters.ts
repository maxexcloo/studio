// Saved characters: people kept the same across runs.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { StudioRoutes } from "../api/types.gen";
import { queries } from "../data/cache/queries";
import { askAssistant } from "./composer";

export type CharacterInput = StudioRoutes["POST /api/characters"]["request"];

export const useCharacters = () => useQuery(() => queries.characters());
/** Makes one of a character's reference pictures, saved or not. */
export const makePicture = (body: StudioRoutes["POST /api/characters/pictures"]["request"]) =>
  api.request("POST /api/characters/pictures", { body });
export const saveCharacter = ({ id, input }: { id?: number; input: CharacterInput }) =>
  id
    ? api.request("PUT /api/characters/{id}", { params: { id: String(id) }, body: input })
    : api.request("POST /api/characters", { body: input });
export const useDeleteCharacter = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/characters/{id}", { params: { id: String(id) } }),
  }));
/** A name and appearance the text model writes from a few words, pictures of the person or both. */
export const writeCharacter = async (model: string, words: string, pictures: number[]) => {
  const { name = "", text = "" } = await askAssistant({
    action: "character",
    model,
    prompt: words,
    referenceIds: pictures,
  });
  return { name, appearance: text };
};
/** Someone new the text model makes up for this account, unlike its characters and `unlike`. */
export const inventCharacter = async (model: string, unlike: string) => {
  const { name = "", text = "" } = await askAssistant({
    action: "character",
    model,
    prompt: "",
    offered: unlike.trim() ? [unlike.trim()] : [],
  });
  return { name, appearance: text };
};
