// What the LoRA chip does besides editing the stack: rating LoRAs, asking the assistant to suggest
// some for the prompt, and the family and strength rules the choices and stack share.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { libraryKeys } from "studio-web/library";
import type { LibraryLoraRating } from "studio-web/types";

import { useAccess } from "./access";
import { applyWithUndo } from "./assistStore";
import { type Lora, getDraft } from "./draft";
import type { LoraInfo } from "./loraData";
import { useChatModel } from "./models";
import { activeLoras } from "./request";
import { composerMutations } from "./settled";

/** Radiance takes up to eight enabled LoRAs a run. */
export const maxLoras = 8;

const familyKey = (family: string) => family.toLowerCase().replace(/[^a-z0-9]/g, "");
/**
 * Whether a LoRA's family is the model's, however each spells it. A LoRA whose family no one has
 * named may fit any model, so it is offered rather than hidden.
 */
export const fitsFamily = (lora: string | undefined, family: string) =>
  !lora || familyKey(lora) === familyKey(family);

/** The suggested strengths, or Radiance's usual range, and the strength a new LoRA starts at. */
export function strengthOf(info: LoraInfo | undefined) {
  const [min, max] = info?.range ?? [0, 2];
  return { max, min, start: info?.strength ?? 1, step: 0.05 };
}

/** A new stack entry at its default strength with every trigger word. */
export const newLora = (name: string, info: LoraInfo | undefined): Lora => ({
  enabled: true,
  name,
  strength: strengthOf(info).start,
  triggers: true,
});

type Rating = "dislike" | "like";

/** Likes and dislikes a LoRA, optimistically; the last tap wins, as ratings are set in order. */
export function useRateLora() {
  const client = useQueryClient();
  const key = libraryKeys.loraRatings;
  type Ratings = { items: LibraryLoraRating[] | null };
  const set = (name: string, rating?: LibraryLoraRating) =>
    client.setQueryData<Ratings>(key, (old) => ({
      items: [
        ...(old?.items ?? []).filter((item) => item.name !== name),
        ...(rating ? [rating] : []),
      ],
    }));
  return useMutation({
    mutationFn: ({ name, rating }: { name: string; rating: Rating | null }) =>
      api.request("PUT /api/plugins/library/loras/ratings", {
        body: { ratings: [{ name, rating }] },
      }),
    onMutate: ({ name, rating }) => {
      const previous = client.getQueryData<Ratings>(key)?.items?.find((item) => item.name === name);
      set(name, { name, rating });
      return previous;
    },
    onError: (_error, { name }, previous) => set(name, previous),
    scope: { id: "lora-ratings" },
  });
}

/**
 * Suggest LoRAs: the assistant picks LoRAs for the prompt from those the model offers, which join
 * the stack up to its free enabled places with Undo. `feedback` explains when none were added.
 */
export function useSuggestLoras(model: string | undefined, offered: string[]) {
  const access = useAccess();
  const chat = useChatModel();
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const suggest = useMutation({
    mutationKey: composerMutations.assistant,
    meta: { inlineError: true },
    mutationFn: (source: { prompt: string; model: string }) =>
      api.request("POST /api/plugins/chat/assistant", {
        body: {
          action: "loras",
          generationModel: source.model,
          model: chat ?? "",
          prompt: source.prompt,
        },
      }),
    onError: (error) => setFeedback({ error: true, message: error.message }),
    onSuccess: (result, source) => {
      const draft = getDraft();
      if (draft.prompt.trim() !== source.prompt)
        return setFeedback({ message: "Your prompt changed. Try again to use the current text." });
      const picked = result.loras ?? [];
      const usable = picked.filter((item) => offered.includes(item.name));
      if (!usable.length)
        return setFeedback({
          message: picked.length
            ? "The suggested LoRAs are no longer available for the selected model."
            : "No LoRAs fit this prompt.",
        });
      const room = maxLoras - activeLoras(draft.loras).length;
      const added = usable
        .filter((item) => !draft.loras.some((lora) => lora.name === item.name))
        .slice(0, Math.max(0, room));
      if (!added.length)
        return setFeedback({
          message:
            room > 0
              ? "The suggested LoRAs are already in the stack."
              : "Disable or remove a LoRA before adding another.",
        });
      setFeedback(undefined);
      // Studio adds enabled LoRAs' trigger words as the run is sent.
      applyWithUndo(added.length === 1 ? "LoRA added" : "LoRAs added", (current) => ({
        ...current,
        loras: [
          ...current.loras,
          ...added.map((item) => ({
            enabled: true,
            name: item.name,
            strength: item.strength,
            triggers: true,
          })),
        ],
      }));
    },
  });
  const available = access.assistant && Boolean(chat) && Boolean(model) && offered.length > 0;
  return {
    available,
    disabled: suggest.isPending,
    feedback: suggest.isPending ? { message: "Finding LoRAs…" } : feedback,
    loading: suggest.isPending,
    run: () => {
      const prompt = getDraft().prompt.trim();
      if (!model || !prompt) return;
      setFeedback(undefined);
      suggest.mutate({ model, prompt });
    },
  };
}
