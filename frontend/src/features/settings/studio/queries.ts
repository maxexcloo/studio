// Studio's own upkeep, connections, restart and updates.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import { settingsKeys, settingsQueries } from "../../../data/cache/settings";
import { cloudQueries } from "../../../data/plugin-cache/cloud";
import { queryClient } from "../../../queries/client/client";
import { useCloud } from "../../../queries/models/models";

export const useUpkeep = () =>
  useQuery(() => ({ ...settingsQueries.descriptions(), refetchInterval: 60_000 }));

/** Catch Up: runs what Upkeep has left now, before Dream, and answers with the new status. */
export const useCatchUp = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/gallery/descriptions"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.descriptions, status),
  }));

/**
 * Normalise Metadata: previews, or applies, mapping the models, LoRAs, guides and templates stored
 * data names that no longer exist; applied, every cached item reads its names again.
 */
export const useNormalise = () =>
  useMutation(() => ({
    mutationFn: (apply: boolean) =>
      apply
        ? api.request("POST /api/library/normalise")
        : api.request("GET /api/library/normalise"),
    onSuccess: (result) => {
      if (result.applied && result.mapped?.length) void queryClient.invalidateQueries();
    },
  }));

export const useTextCredits = () => useCloud(cloudQueries.credits, null);

/** Asks one connection, or every one, whether it answers. */
export const testConnections = async (id?: string) =>
  (await api.request("GET /api/admin/connections/health", { query: { id } })).data ?? [];

export const useRestart = () =>
  useMutation(() => ({ mutationFn: () => api.request("POST /api/admin/restart") }));

export const useUpdateStatus = (enabled: () => boolean) =>
  useQuery(() => ({ ...settingsQueries.update(), enabled: enabled() }));

export const useCheckUpdate = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/update/check"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.update, status),
  }));

export const useApplyUpdate = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/update"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.update, status),
  }));
