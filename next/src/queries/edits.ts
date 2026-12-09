import { useMutation, useQuery } from "@tanstack/solid-query";

// Edits an item can have made to it: upscale engines, video edits and saved frames.
import { api } from "../api/client";

export const useUpscalers = () =>
  useQuery(() => ({
    queryKey: ["upscalers"],
    queryFn: async () => (await api.request("GET /api/upscale")).engines ?? [],
  }));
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
