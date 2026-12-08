// The models Studio offers (user-facing text calls profiles models), read only from what Studio
// says of each: its capabilities, name, family and state, with its Library record's defaults, then
// the cloud plugin's models. Account and model events refresh the lists; nothing refetches on a
// timer.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useAccess } from "./access.ts";
import type { JSONValue, QueueVideoLength } from "./api/types.gen.ts";
import { composerQueries } from "./cache/composer.ts";
import { queries } from "./cache/queries.ts";
import { cloudQueries } from "./plugins/cloud/queries.ts";
import { libraryQueries } from "./plugins/library/queries.ts";

export type Kind = "image" | "video";

export type Profile = {
  id: string;
  /** Unknown until the model's card states what it makes, which Radiance learns on first use. */
  kind: Kind | "unknown";
  unknown: boolean;
  /** Studio's name for it: the Library record's, else one read from the ID. */
  name: string;
  /** The model family LoRAs are filtered by, and the family as Studio names it ("Krea 2"). */
  family?: string;
  familyName?: string;
  /** Takes LoRAs: its family names the adapters that fit. */
  loras?: boolean;
  /** Applies a negative prompt at its default guidance. */
  negative: boolean;
  /** An image model whose card says it makes a transparent background. */
  transparent?: boolean;
  /** The only step count a distilled model takes, so neither Steps nor Quality applies. */
  fixedSteps?: number;
  /** A cloud model's quality choices, where it offers any. */
  qualities?: string[];
  /** The largest image it makes, as width × height, and the number each side divides by. */
  maxPixels?: number;
  sizeMultiple?: number;
  /** A Radiance build no Library record names, so it reads its ID. */
  build?: boolean;
  /** Runs on the cloud plugin (`cloud.image`, `cloud.video`): one result, no LoRAs or references. */
  cloud: boolean;
  /** Settings the Library record sets for this model; a request sends them unless changed. */
  defaults: Record<string, JSONValue>;
  /** Pictures an image request may carry. */
  references: number;
  /** A model that edits pictures, and one whose edits repaint only where a mask is painted. */
  edit: boolean;
  inpaint: boolean;
  /** A video model's start frame and, for a keyframe model, its end frame. */
  frames: { start: boolean; end: boolean };
  /** Reference pictures a video model takes instead of frames (Radiance's ref2va). */
  videoReferences: number;
  audio: boolean;
  samplers: string[];
  /** The clip lengths a video model makes, once its card says. */
  length?: QueueVideoLength;
  /** Its readiness, the menu group it sits under and the swatch colour shown with it. */
  status: string;
  group: string;
  color: string;
};

/** A JSON value as an object, or an empty one, for records' free-form data. */
export const object = (value: JSONValue | undefined): { [key: string]: JSONValue } =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Radiance's model states: a resident model runs at once, a cold one loads on first use. */
const states: Record<string, [status: string, group: string, color: string]> = {
  closing: ["Unloading", "Loads on Use", "gray"],
  cold: ["Loads on Use", "Loads on Use", "gray"],
  failed: ["Failed", "Unavailable", "red"],
  loading: ["Loading", "Loading", "yellow"],
  // An administrator parked it on purpose, so it reads Stopped rather than failing.
  parked: ["Stopped", "Unavailable", "gray"],
  resident: ["Ready", "Ready", "green"],
};
/** A Radiance state's name, picker group and colour; an unknown one reads Offline. */
export const modelState = (state: string) =>
  states[state] ?? (["Offline", "Unavailable", "red"] as const);
/** The picker's groups in order. */
export const modelGroups = ["Ready", "Loading", "Loads on Use", "Cloud", "Unavailable"];

/** "flux-3-image-klein-iq8r" reads "Flux 3 Image Klein IQ8R", for a model Radiance doesn't list. */
export const modelName = (id: string) =>
  id
    .split(/[-_\s/:]+/)
    .filter(Boolean)
    .map((word) =>
      /\d/.test(word) && /[a-z]/i.test(word) && word.length <= 5
        ? word.toUpperCase()
        : word[0]!.toUpperCase() + word.slice(1),
    )
    .join(" ");

/** A model's name everywhere Studio shows one: Studio's name for it, else one read from its ID. */
export function useModelName() {
  const models = useQuery(queries.models()).data?.data;
  const names = useMemo(
    () => new Map((models ?? []).map(({ id, name }) => [id, name] as const)),
    [models],
  );
  return useCallback((id: string) => names.get(id) || modelName(id), [names]);
}

/** The cloud plugin's day of use against the account's limit, which `cloud.quota` keeps current. */
export function useCloudUsage(enabled: boolean) {
  return useQuery({ ...cloudQueries.usage(), enabled }).data;
}

/** The local model each cloud kind runs on when the cloud refuses work or the limit is used. */
export function useCloudFallbacks(enabled: boolean) {
  return useQuery({ ...cloudQueries.fallbacks(), enabled }).data?.data;
}

function useCloudModels(enabled: boolean): Profile[] {
  const list = useQuery({ ...cloudQueries.models(), enabled }).data?.data;
  return useMemo(
    () =>
      (list ?? []).flatMap((model) => {
        const kind = model?.kind?.replace("cloud.", "");
        if (!model?.id || (kind !== "image" && kind !== "video")) return [];
        return [
          {
            audio: false,
            cloud: true,
            color: "green",
            defaults: {},
            edit: false,
            frames: { end: false, start: false },
            group: "Cloud",
            id: model.id,
            inpaint: false,
            kind,
            name: modelName(model.id),
            negative: false,
            ...(model.qualities?.length && { qualities: model.qualities }),
            references: 0,
            samplers: [],
            status: "Cloud",
            unknown: false,
            videoReferences: 0,
          },
        ];
      }),
    [list],
  );
}

/** Every generation model with its state, name, family and defaults, in picker order. */
export function useProfiles() {
  const access = useAccess();
  const models = useQuery(queries.models());
  // The Library plugin's events refresh its records.
  const library = useQuery({ ...libraryQueries.models(), enabled: access.library });
  const clouds = useCloudModels(access.cloud);
  const profiles = useMemo(() => {
    // Library lists every Radiance model; one with a preset has a record.
    const records = new Map(
      (library.data?.data ?? []).flatMap((row) =>
        row.preset
          ? [[String(object(row.model).id), object(object(row.preset.data).defaults)] as const]
          : [],
      ),
    );
    const local: Profile[] = (models.data?.data ?? []).flatMap(
      ({ capabilities: can, family, familyName, id, name, state }) => {
        const kind = can.kind;
        if (kind !== "image" && kind !== "video" && kind !== "unknown") return [];
        const [status, group, color] = modelState(state);
        return [
          {
            audio: Boolean(can.audio),
            cloud: false,
            build: !records.has(id),
            color,
            defaults: records.get(id) ?? {},
            edit: Boolean(can.edit),
            family,
            familyName,
            fixedSteps: can.fixedSteps,
            frames: { end: Boolean(can.endFrame), start: Boolean(can.startFrame) },
            group,
            id,
            inpaint: Boolean(can.inpaint),
            kind,
            length: can.length,
            loras: Boolean(can.loras),
            maxPixels: can.maxPixels,
            name,
            negative: Boolean(can.negative),
            references: can.references ?? 0,
            samplers: can.samplers ?? [],
            sizeMultiple: can.sizeMultiple,
            status,
            transparent: Boolean(can.transparent),
            unknown: kind === "unknown",
            videoReferences: can.videoReferences ?? 0,
          },
        ];
      },
    );
    const order = (profile: Profile) => modelGroups.indexOf(profile.group);
    return [...local, ...clouds].sort(
      (a, b) => order(a) - order(b) || a.name.localeCompare(b.name),
    );
  }, [models.data, library.data, clouds]);
  return { error: models.error, isPending: models.isPending, profiles };
}

/** The models that make `kind`, with those not yet known offered for it too. */
export const ofKind = (profiles: Profile[], kind: Kind) =>
  profiles.flatMap((profile) =>
    profile.kind === kind ? [profile] : profile.unknown ? [{ ...profile, kind }] : [],
  );

/** The first of `models` whose ID is among `ids`, in that order, else the first model. */
export const preferred = <Model extends { id: string }>(
  models: Model[],
  ...ids: (string | undefined)[]
) => ids.flatMap((id) => models.filter((model) => id && model.id === id))[0] ?? models[0];

/** The model that writes text: Settings › Defaults' Default Text Model, else the first chat model. */
export function useChatModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  const chosen = useQuery(composerQueries.work()).data?.textModel;
  return preferred(
    models.filter(({ capabilities }) => capabilities.kind === "chat"),
    chosen,
  )?.id;
}

/** The first chat model that reads images, which inspects them. */
export function useVisionModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return models.find(({ capabilities }) => capabilities.kind === "chat" && capabilities.vision)?.id;
}

/** Whether a run reads a negative prompt: Radiance applies one only with guidance above 1. */
export function readsNegative(profile: Profile | undefined, settings: { guidance_scale?: number }) {
  if (!profile || profile.cloud) return false;
  return settings.guidance_scale === undefined ? profile.negative : settings.guidance_scale > 1;
}

/** Names a family as Studio's models do ("krea2" reads "Krea 2"), else by its identifier. */
export function useFamilyLabel() {
  const models = useQuery(queries.models()).data?.data;
  const names = new Map(
    (models ?? []).flatMap(({ family, familyName }) =>
      family && familyName ? [[family, familyName] as const] : [],
    ),
  );
  return (family: string) => names.get(family) ?? family;
}
