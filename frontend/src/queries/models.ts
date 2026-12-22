// Models as the data layer reads them: Radiance's list with Studio's names and states, then the cloud
// plugin's models, usage and fallbacks.
import { useQuery } from "@tanstack/solid-query";

import type { CloudGenerationModel, QueueCapabilities, StudioResponse } from "../api/types.gen";
import { keys, queries } from "../data/core";
import { cloudQueries } from "../data/plugins/cloud/queries";
import { queryClient } from "./client";
import { gated } from "./gate";
import { hasPlugin, useMe } from "./settings";

export type Model = NonNullable<StudioResponse<"GET /api/models">["data"]>[number];

/** Reads the models' states again, which change in Radiance without an event. */
export const rereadModels = () =>
  queryClient.refetchQueries({ exact: true, queryKey: keys.models });
export const useModels = () =>
  useQuery(() => ({ ...queries.models(), select: (models) => models.data ?? [] }));
export const useModelTimes = () => useQuery(() => queries.modelTimes());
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
/** A model's name on everyday screens, Radiance's or the cloud's: nothing while unknown, never its ID. */
export function useModelName() {
  const local = useModels(),
    cloud = useCloudModels();
  return (id: string) =>
    (local.data?.find((m) => m.id === id) ?? cloud.data?.find((m) => m.id === id))?.name ?? "";
}
export const useCloudUsage = () => useCloud(cloudQueries.usage, null);
export const useCloudFallbacks = () =>
  useCloud(cloudQueries.fallbacks, { data: null }, (fallbacks) => fallbacks.data ?? []);

/** A model's name: Studio's, else its ID as stored. */
export const modelName = (models: Model[] | undefined, id: string) =>
  models?.find((m) => m.id === id)?.name || id;
/** A family's name as its models show it, else its ID as stored (a LoRA's family may have no model here). */
export function useFamilyName() {
  const models = useModels();
  return (family: string) => models.data?.find((m) => m.family === family)?.familyName ?? family;
}
/** Whether a model's card says it makes `kind`; one whose card lists nothing yet waits for its first load in Library › Models. */
export const makes = (m: Model, kind: "image" | "video" | "audio") => m.capabilities.kind === kind;

/** A model that makes media, Radiance's or the cloud's, as every picker and menu lists it. */
export type MediaModel = {
  id: string;
  name: string;
  state: string;
  cloud: boolean;
  family: string;
  caps: QueueCapabilities;
  qualities?: string[];
  resolutions?: string[];
};

/** A Radiance model as model pickers list it. */
export const localModel = (m: Model): MediaModel => ({
  id: m.id,
  name: m.name,
  state: m.state,
  cloud: false,
  family: m.familyName ?? "Other",
  caps: m.capabilities,
});

function mediaModels(
  models: Model[],
  cloud: CloudGenerationModel[],
  kind: "image" | "video" | "audio",
) {
  return [
    ...models.filter((m) => makes(m, kind)).map(localModel),
    ...cloud
      .filter((m) => m.kind === kind)
      .map((m): MediaModel => ({
        id: m.id,
        name: m.name,
        state: "resident",
        cloud: true,
        family: "Cloud",
        caps: m.capabilities,
        qualities: m.qualities,
        resolutions: m.resolutions,
      })),
  ];
}

/**
 * Every model that makes an output, Radiance's then the cloud's: `list` waits for both to load,
 * `loaded` lists what has loaded so far, for menus that build without waiting.
 */
export function useMediaModels() {
  const local = useModels(),
    cloud = useCloudModels();
  return {
    list: (kind: "image" | "video" | "audio") =>
      mediaModels(local.data ?? [], cloud.data ?? [], kind),
    loaded: (kind: "image" | "video" | "audio") =>
      mediaModels(
        local.isSuccess ? (local.data ?? []) : [],
        cloud.isSuccess ? (cloud.data ?? []) : [],
        kind,
      ),
  };
}
