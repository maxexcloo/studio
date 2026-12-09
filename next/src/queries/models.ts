import { useQuery } from "@tanstack/solid-query";
import type { StudioResponse } from "studio-web/types";

import { api } from "../api/client";
import { keys } from "./keys";
import { hasPlugin, useMe } from "./settings";

export type Model = NonNullable<StudioResponse<"GET /api/models">["data"]>[number];

export const useModels = () =>
  useQuery(() => ({
    queryKey: keys.models,
    queryFn: async () => (await api.request("GET /api/models")).data ?? [],
  }));
export const useCloudModels = () => {
  const me = useMe();
  return useQuery(() => ({
    enabled: hasPlugin(me, "cloud"),
    queryKey: keys.cloudModels,
    queryFn: async () => (await api.request("GET /api/plugins/cloud/models")).data ?? [],
  }));
};
export const useCloudUsage = () => {
  const me = useMe();
  return useQuery(() => ({
    enabled: hasPlugin(me, "cloud"),
    queryKey: keys.cloudUsage,
    queryFn: () => api.request("GET /api/plugins/cloud/usage"),
  }));
};
export const useCloudFallbacks = () => {
  const me = useMe();
  return useQuery(() => ({
    enabled: hasPlugin(me, "cloud"),
    queryKey: ["cloud-fallbacks"],
    queryFn: async () => (await api.request("GET /api/plugins/cloud/fallbacks")).data ?? [],
  }));
};
export const useServices = () =>
  useQuery(() => ({
    queryKey: keys.services,
    queryFn: async () => (await api.request("GET /api/services/status")) ?? [],
  }));

/** Display names for cloud model ids, which Studio's cloud plugin names in its own UI. */
export const CLOUD_NAMES: Record<string, string> = {
  "nano-banana-pro": "Nano Banana Pro",
  "seedream-4": "Seedream 4",
  "veo-3-fast": "Veo 3 Fast",
};

/** A model's readable name, with " · fp8" style suffixes telling same-named twins apart. */
export function modelName(models: Model[] | undefined, id: string) {
  const m = models?.find((x) => x.id === id);
  if (!m) return CLOUD_NAMES[id] ?? id;
  const twins = models!.filter((x) => x.name === m.name);
  return twins.length > 1 && twins[0] !== m ? `${m.name} · ${m.id.split("-").at(-1)}` : m.name;
}
