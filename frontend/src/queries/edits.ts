import { useMutation, useQuery } from "@tanstack/solid-query";

// Edits an item can have made to it: upscale engines, video edits and saved frames.
import { api } from "../api/client";
import { queries } from "../data/core";

export const useUpscalers = () =>
  useQuery(() => ({ ...queries.upscale(), select: (r) => r.engines ?? [] }));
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
    }) => api.request("POST /api/plugins/chat/more", { body: { count: 4, ...body } }),
  }));
