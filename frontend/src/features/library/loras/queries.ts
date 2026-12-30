// What only the LoRA list asks: filling in details, checking for updates, and loading one.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import { libraryQueries } from "../../../data/library/library";
import { refresh } from "../../../queries/library/library";

/** A LoRA record with its empty fields filled in from its source and file, not saved. */
export const fillLora = (id: string) =>
  api.request("POST /api/library/fill/loras/{id...}", { params: { id } });

export const useFillLora = () => useMutation(() => ({ mutationFn: fillLora }));

export const useCheckUpdates = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/civitai/updates/check"),
  }));

/** Whether Radiance offers a LoRA for a model, and whether Studio manages its loading. */
export const useLoraInfo = (id: () => string, model: () => string) =>
  useQuery(() => libraryQueries.loraInfo(id(), model()));

/** Loads a Studio-managed LoRA into Radiance, or unloads it. */
export const useLoraActivation = () =>
  useMutation(() => ({
    mutationFn: (p: { id: string; load: boolean }) =>
      p.load
        ? api.request("POST /api/library/loras/activation", { body: { id: p.id } })
        : api.request("DELETE /api/library/loras/activation", { body: { id: p.id } }),
    onSuccess: refresh,
  }));
