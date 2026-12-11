// Models as the data layer reads them: Radiance's list with Studio's names and states, then the cloud
// plugin's models, usage and fallbacks.
import { useQuery } from "@tanstack/solid-query";

import type { StudioResponse } from "../api/types.gen";
import { modelName as readable, queries, visionModel } from "../data/core";
import { cloudQueries } from "../data/plugins/cloud/queries";
import { gated } from "./gate";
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

/** A cloud query that answers `off` while the plugin is off. */
export function useCloud<T, R = T>(
  options: () => { queryKey: readonly unknown[]; queryFn?: (context: never) => T | Promise<T> },
  off: T,
  select?: (data: T) => R,
) {
  const me = useMe();
  return useQuery(() => ({
    ...gated(options() as Parameters<typeof gated<T, T>>[0], hasPlugin(me, "cloud"), off),
    select,
  }));
}
export const useCloudModels = () =>
  useCloud(cloudQueries.models, { data: null }, (models) => models.data ?? []);
export const useCloudUsage = () => useCloud(cloudQueries.usage, null);
export const useCloudFallbacks = () =>
  useCloud(cloudQueries.fallbacks, { data: null }, (fallbacks) => fallbacks.data ?? []);

/** A model's name: Studio's, else one read from its ID. */
export const modelName = (models: Model[] | undefined, id: string) =>
  models?.find((m) => m.id === id)?.name || readable(id);
/** Whether a model makes `kind`; Radiance reads a cold model's card on first use, so until then it may make either. */
export const makes = (m: Model, kind: "image" | "video") =>
  m.capabilities.kind === kind || m.capabilities.kind === "unknown";
