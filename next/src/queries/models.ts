// Models as studio-web reads them: Radiance's list with Studio's names and states, then the cloud
// plugin's models, usage and fallbacks.
import { useQuery, type QueryFunction } from "@tanstack/solid-query";
import { cloudQueries } from "studio-web/cloud";
import { modelName as readable, queries, visionModel } from "studio-web/core";
import type { StudioResponse } from "studio-web/types";

import { hasPlugin, useMe } from "./settings";

export type Model = NonNullable<StudioResponse<"GET /api/models">["data"]>[number];

export const useModels = () =>
  useQuery(() => ({ ...queries.models(), select: (models) => models.data ?? [] }));
/** The first chat model that reads images, which Inspect Image uses. */
export const useVisionModel = () => {
  const models = useQuery(() => queries.models());
  return () => visionModel(models.data?.data);
};
export const useServices = () =>
  useQuery(() => ({ ...queries.services(), select: (services) => services ?? [] }));

/**
 * A cloud query that answers `off` under its own key while the plugin is off, so a reader inside
 * `<Loading>` never waits on a disabled query.
 */
export function useCloud<T, R = T>(
  options: () => { queryKey: readonly unknown[]; queryFn?: (context: never) => T | Promise<T> },
  off: T,
  select?: (data: T) => R,
) {
  const me = useMe();
  return useQuery(() => {
    const { queryFn, queryKey } = options();
    const on = hasPlugin(me, "cloud");
    return {
      queryKey: on ? queryKey : [...queryKey, "off"],
      queryFn: (on ? queryFn! : () => off) as QueryFunction<T>,
      select,
    };
  });
}
export const useCloudModels = () =>
  useCloud(cloudQueries.models, { data: null }, (models) => models.data ?? []);
export const useCloudUsage = () => useCloud(cloudQueries.usage, null);
export const useCloudFallbacks = () =>
  useCloud(cloudQueries.fallbacks, { data: null }, (fallbacks) => fallbacks.data ?? []);

/** A model's name: Studio's, else one read from its ID. */
export const modelName = (models: Model[] | undefined, id: string) =>
  models?.find((m) => m.id === id)?.name || readable(id);
