// What an item's menus make of it at once: a video's edits, a saved frame and more like it.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../../api/client";

export const useVideoEdit = () =>
  useMutation(() => ({
    mutationFn: ({ id, edit }: { id: number; edit: string }) =>
      api.request("POST /api/media/{id}/video-edit", {
        params: { id: String(id) },
        body: { edit },
      }),
  }));

export const useSaveFrame = () =>
  useMutation(() => ({
    mutationFn: ({ id, at }: { id: number; at: number }) =>
      api.request("POST /api/media/{id}/frames", { params: { id: String(id) }, body: { at } }),
  }));

/** The assistant writes variations of the item's prompt, or of its whole run's (`scope: "set"`), and runs them. */
export const useMoreLikeThis = () =>
  useMutation(() => ({
    mutationFn: (body: {
      id: number;
      model: string;
      generationModel?: string;
      scope?: "set";
      count?: number;
    }) => api.request("POST /api/assistant/more", { body: { count: 4, ...body } }),
  }));
