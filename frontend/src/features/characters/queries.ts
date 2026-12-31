// Saving and deleting a character, making its pictures, and having the text model write one.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { StudioRoutes } from "../../api/types.gen";
import type { Role } from "../../app/openers/characters";
import { askAssistant } from "../../queries/models/assistant";

type CharacterInput = StudioRoutes["POST /api/characters"]["request"];

/** Makes one of a character's reference pictures, saved or not. */
export const makePicture = (body: StudioRoutes["POST /api/characters/pictures"]["request"]) =>
  api.request("POST /api/characters/pictures", { body });

/** What is plainly wrong with a character's picture, as Dream checks its own, or nothing. */
export const faultOf = async (mediaId: number, role: Role, appearance: string) =>
  (await api.request("POST /api/assistant/inspect", { body: { mediaId, role, appearance } })).issue;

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
