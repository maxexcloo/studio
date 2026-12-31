// The voices saved to clone again, and changes to them, which every device hears of as events.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import { queries } from "../../../data/cache/queries";
import { ready } from "../../../queries/client/client";
import type { VoiceDraft } from "./voice";

export function useSavedVoices() {
  const saved = useQuery(() => queries.savedVoices());
  return {
    voices: () => ready(saved)?.voices ?? [],
    starters: () => ready(saved)?.starters ?? [],
    pending: () => saved.isPending,
    failed: () => saved.isError,
  };
}

export const useSaveVoice = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: ({ id, media, name = "", transcript }: VoiceDraft) => {
      const body = { media, name, transcript };
      return id
        ? api.request("PUT /api/voices/{id}", { params: { id: String(id) }, body })
        : api.request("POST /api/voices", { body });
    },
  }));

/** Adds one of Studio's own voices to the account's, its clip to the gallery. */
export const useAddStarter = () =>
  useMutation(() => ({
    mutationFn: (name: string) => api.request("POST /api/voices/starter", { body: { name } }),
  }));

export const useDeleteVoice = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/voices/{id}", { params: { id: String(id) } }),
  }));
