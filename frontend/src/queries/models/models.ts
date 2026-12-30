// Models as the data layer reads them: Radiance's list with Studio's names and states, then the cloud
// plugin's models and usage.
import { useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import { api } from "../../api/client";
import type { CloudGenerationModel, CapabilitySet, StudioResponse } from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";
import { keys, queries } from "../../data/cache/queries";
import { hasPlugin, useMe } from "../account/settings";
import { queryClient, shared } from "../client/client";
import { gated } from "../client/gate";

export type Model = NonNullable<StudioResponse<"GET /api/models">["data"]>[number];

/** Reads the models' states again, which change in Radiance without an event. */
export const rereadModels = () =>
  queryClient.refetchQueries({ exact: true, queryKey: keys.models });
export const useModels = shared(() =>
  useQuery(
    () => ({ ...queries.models(), select: (models) => models.data ?? [] }),
    () => queryClient,
  ),
);
/** What an image, edit and video come to with no model named, by kind, with why, as the server resolves them. */
export const useModelDefaults = shared(() =>
  useQuery(
    () => ({ ...queries.models(), select: (models) => models.defaults ?? {} }),
    () => queryClient,
  ),
);
/** The models Fast and Quality come to for the account, by kind (image, edit or video) then class. */
export const useModelSpeeds = shared(() =>
  useQuery(
    () => ({ ...queries.models(), select: (models) => models.speeds ?? {} }),
    () => queryClient,
  ),
);
/** Whether Radiance has yet to answer a read of its models, one tried again by itself included. */
export const unanswered = (models: { isError: boolean; failureCount: number }) =>
  models.isError || models.failureCount > 0;
/** The models read so far: none while Radiance has yet to answer, so what lists or names them still shows. */
export const answered = <T>(models: {
  data?: T[];
  isError: boolean;
  isSuccess: boolean;
  failureCount: number;
}): T[] => (!models.isSuccess && unanswered(models) ? [] : (models.data ?? []));
export const useModelTimes = () => useQuery(() => queries.modelTimes());
export const useServices = shared(() =>
  useQuery(
    () => ({ ...queries.services(), select: (services) => services ?? [] }),
    () => queryClient,
  ),
);

/** Every cloud query sits under one root. */
const cloudKeys = {
  credits: ["plugin", "cloud", "credits"],
  embedders: ["plugin", "cloud", "embedders"],
  models: ["plugin", "cloud", "models"],
} as const;

export const cloudQueries = {
  /** Text providers' balances, read from each provider when asked (administrators). */
  credits: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/text-credits"),
      queryKey: cloudKeys.credits,
    }),
  /** The models that embed both text and images (administrators). */
  embedders: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/embedding-models"),
      queryKey: cloudKeys.embedders,
    }),
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/models"),
      queryKey: cloudKeys.models,
      // A gateway that failed once is asked again when the connection returns, not only on reload.
      refetchOnReconnect: (query) => (query.state.status === "error" ? "always" : false),
    }),
};

/** A cloud query that answers `off` while the plugin is off. */
export function useCloud<T, R = T>(
  options: () => { queryKey: readonly unknown[]; queryFn?: (context: never) => T | Promise<T> },
  off: T,
  select?: (data: T) => R,
) {
  const me = useMe();
  return useQuery(
    () => ({
      ...gated(options() as Parameters<typeof gated<T, T>>[0], hasPlugin(me, "cloud"), off),
      select,
    }),
    () => queryClient,
  );
}
export const useCloudModels = shared(() =>
  useCloud(cloudQueries.models, { data: null }, (models) => models.data ?? []),
);
type Named = { id: string; name: string; family?: string; familyName?: string };
/**
 * A list's models by ID and its families' names, indexed once for every row that names one. A list
 * still loading holds none and never makes the index wait; whoever looks a name up waits instead.
 */
function indexed(list: { data?: Named[]; isSuccess: boolean }) {
  return createMemo(() => {
    const byId = new Map<string, Named>();
    const families = new Map<string, string | undefined>();
    for (const m of list.isSuccess ? (list.data ?? []) : []) {
      if (!byId.has(m.id)) byId.set(m.id, m);
      if (m.family && !families.has(m.family)) families.set(m.family, m.familyName);
    }
    return { byId, families };
  });
}
const modelIndex = shared(() => ({
  cloud: indexed(useCloudModels()),
  local: indexed(useModels()),
}));

/** A model's name on everyday screens, Radiance's or the cloud's: nothing while unknown, never its ID. */
export function useModelName() {
  const local = useModels(),
    cloud = useCloudModels(),
    index = modelIndex();
  return (id: string) => {
    // Read for its wait alone while it loads.
    if (!local.isSuccess) answered(local);
    const own = index.local().byId.get(id);
    if (own) return own.name;
    if (!cloud.isSuccess) void cloud.data;
    return index.cloud().byId.get(id)?.name ?? "";
  };
}

/**
 * A model's name where a row must show one nothing names by its ID: admin views and saved choices
 * (Iterate's filter, Taste's references, a project's limits). An item's own model, on its tile and
 * in the viewer, shows such an ID muted through `NameOrId`; the gallery's Filters take the server's
 * label, which reads it as words.
 */
export function useModelNameOrId() {
  const named = useModelName();
  return (id: string) => named(id) || id;
}
/** A family's name as its models show it, else its ID as stored (a LoRA's family may have no model here). */
export function useFamilyName() {
  const local = useModels(),
    cloud = useCloudModels(),
    index = modelIndex();
  return (family: string) => {
    if (!local.isSuccess) void local.data;
    const own = index.local().families.get(family);
    if (own !== undefined) return own;
    if (!cloud.isSuccess) void cloud.data;
    return index.cloud().families.get(family) ?? family;
  };
}
/**
 * The families of the models that make images or videos, by key, each named as its models show it;
 * families that share a name add what they make, such as "MiniMax H3 (Videos)".
 */
export function distinctFamilies(models: Pick<Model, "capabilities" | "family" | "familyName">[]) {
  const families = new Map<string, { kind?: string; name: string }>();
  const held = new Map<string, number>();
  for (const { capabilities, family, familyName } of models) {
    const { kind } = capabilities;
    if (!family || families.has(family) || (kind !== "image" && kind !== "video")) continue;
    const name = familyName ?? family;
    families.set(family, { kind, name });
    held.set(name, (held.get(name) ?? 0) + 1);
  }
  return new Map(
    [...families].map(([id, { kind, name }]) => [
      id,
      held.get(name)! > 1 ? `${name} (${kind === "video" ? "Videos" : "Images"})` : name,
    ]),
  );
}
const distinctIndex = shared(() => {
  const models = useModels();
  return createMemo(() => distinctFamilies(models.isSuccess ? (models.data ?? []) : []));
});
/** A family's name where families for images and for videos list together, told apart where they share one (`distinctFamilies`). */
export function useDistinctFamilyName() {
  const plain = useFamilyName(),
    distinct = distinctIndex();
  return (family: string) => {
    const name = plain(family);
    return distinct().get(family) ?? name;
  };
}
/** A family's name in a list of `shown` families, told apart only where another there shares it. */
export function useFamilyNameAmong(shown: () => string[]) {
  const plain = useFamilyName(),
    distinct = useDistinctFamilyName();
  return (family: string) => {
    const name = plain(family);
    return shown().some((f) => f !== family && plain(f) === name) ? distinct(family) : name;
  };
}
/**
 * A model's or file's kind as people read it, wherever one is named. A card's capabilities are
 * read in this order, so a model that does several is named for the first.
 */
export const KINDS: Record<string, string> = {
  chat: "Text",
  embedding: "Embedding",
  video: "Video",
  audio: "Audio",
  image: "Image",
  image_mask: "Mask",
  mask: "Mask",
  upscale: "Upscale",
  embed: "Embedding",
  lora: "LoRA",
  other: "Other",
};
/** Whether a model's card says it makes `kind`; one whose card lists nothing yet waits for its first load in Administration › Models. */
export const makes = (m: Model, kind: "image" | "video" | "audio") => m.capabilities.kind === kind;

/** A model that makes media, Radiance's or the cloud's, as every picker and menu lists it. */
export type MediaModel = {
  id: string;
  name: string;
  state: string;
  cloud: boolean;
  family: string;
  caps: CapabilitySet;
  /** The only shapes it takes, where it lists them. */
  aspects?: string[];
  qualities?: string[];
  resolutions?: string[];
  /** Whether it runs both alone and beside text, so its Speed can be chosen. */
  twoWays?: boolean;
  /** No administrator has reviewed its Library record, so choosers leave it out. */
  unreviewed?: boolean;
  /** An administrator has turned it off, so choosers leave it out. */
  disabled?: boolean;
  /** On a picker's Fast or Quality row, whose `id` is the class: the model it comes to. */
  comesTo?: string;
};

/** The models a chooser offers: reviewed ones turned on, and any of `keep` something already uses. */
export const offered = <T extends { id: string; disabled?: boolean; unreviewed?: boolean }>(
  list: T[],
  ...keep: (string | undefined)[]
) => list.filter((m) => (!m.unreviewed && !m.disabled) || keep.includes(m.id));

/** The image and video models a prompt rule or project may name, with any of `keep` it already does. */
export const pictureModels = (list: Model[], keep: string[] = []) =>
  offered(
    list.filter((m) => makes(m, "image") || makes(m, "video")),
    ...keep,
  );

/** A Radiance model as model pickers list it. */
export const localModel = (m: Model): MediaModel => ({
  id: m.id,
  name: m.name,
  state: m.state,
  cloud: false,
  family: m.familyName ?? "Other",
  caps: m.capabilities,
  twoWays: m.twoWays,
  unreviewed: m.unreviewed,
  disabled: m.disabled,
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
        aspects: m.aspects,
        qualities: m.qualities,
        resolutions: m.resolutions,
        unreviewed: m.unreviewed,
        disabled: m.disabled,
      })),
  ];
}

/**
 * Every model that makes an output, Radiance's then the cloud's: `list` waits for both to load
 * and fails as they do, `known` leaves out Radiance's while it isn't answering, and `loaded` lists
 * what has loaded so far, for menus that build without waiting.
 */
export function useMediaModels() {
  const local = useModels(),
    cloud = useCloudModels();
  return {
    list: (kind: "image" | "video" | "audio") =>
      mediaModels(local.data ?? [], cloud.data ?? [], kind),
    known: (kind: "image" | "video" | "audio") =>
      mediaModels(answered(local), cloud.data ?? [], kind),
    loaded: (kind: "image" | "video" | "audio") =>
      mediaModels(
        local.isSuccess ? (local.data ?? []) : [],
        cloud.isSuccess ? (cloud.data ?? []) : [],
        kind,
      ),
    settled: () => local.isSuccess && cloud.isSuccess,
  };
}

export const useUpscalers = () =>
  useQuery(() => ({ ...queries.upscale(), select: (r) => r.engines ?? [] }));
