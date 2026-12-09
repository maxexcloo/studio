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
/** Cloud queries stay enabled so a disabled one never parks its reader in a `<Loading>`; they answer empty when the plugin is off. */
const cloudQuery = <T>(key: readonly string[], fetch: () => Promise<T>, off: T) => {
  const me = useMe();
  return useQuery(() => ({
    queryKey: key,
    queryFn: () => (hasPlugin(me, "cloud") ? fetch() : Promise.resolve(off)),
  }));
};
export const useCloudModels = () =>
  cloudQuery(
    keys.cloudModels,
    async () => (await api.request("GET /api/plugins/cloud/models")).data ?? [],
    [],
  );
export const useCloudUsage = () =>
  cloudQuery(keys.cloudUsage, () => api.request("GET /api/plugins/cloud/usage"), null);
export const useCloudFallbacks = () =>
  cloudQuery(
    ["cloud-fallbacks"],
    async () => (await api.request("GET /api/plugins/cloud/fallbacks")).data ?? [],
    [],
  );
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

/** "flux-3-klein-iq8r" reads "Flux 3 Klein IQ8R", for a model Radiance doesn't list. */
export const readable = (id: string) =>
  id
    .split(/[-_\s/:]+/)
    .filter(Boolean)
    .map((w) =>
      /\d/.test(w) && /[a-z]/i.test(w) && w.length <= 5
        ? w.toUpperCase()
        : w[0]!.toUpperCase() + w.slice(1),
    )
    .join(" ");

/** A model's readable name, with " · fp8" style suffixes telling same-named twins apart. */
export function modelName(models: Model[] | undefined, id: string) {
  const m = models?.find((x) => x.id === id);
  if (!m) return CLOUD_NAMES[id] ?? readable(id);
  const twins = models!.filter((x) => x.name === m.name);
  return twins.length > 1 && twins[0] !== m ? `${m.name} · ${m.id.split("-").at(-1)}` : m.name;
}
