// The generation models the composer offers (user-facing text calls profiles models): Radiance's
// cards joined with their Library records, then the cloud plugin's models. Account and model
// events refresh the lists; nothing refetches on a timer.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { composerQueries, queries } from "studio-web";
import { cloudQueries } from "studio-web/cloud";
import { libraryQueries } from "studio-web/library";
import type { JSONValue, QueueVideoLength } from "studio-web/types";

import { useAccess } from "./access";

export type Kind = "image" | "video";
type Card = { [key: string]: JSONValue };

export type Profile = {
  id: string;
  /** Unknown until the model's card states what it makes, which Radiance learns on first use. */
  kind: Kind | "unknown";
  unknown: boolean;
  /** The Library record's name, else one read from the ID. */
  name: string;
  /** The model family LoRAs are filtered by, from the model's Library record. */
  family?: string;
  /** The family as Studio names it ("Krea 2"). */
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
  /** Pictures an image request may carry: as many as its card says, else four for an editing model. */
  references: number;
  /** A model that edits pictures, as its card says. */
  edit: boolean;
  /** An editing model whose edits repaint only where a mask is painted. */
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

export const object = (value: JSONValue | undefined): Card =>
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
export const modelState = (state: unknown) =>
  states[String(state)] ?? (["Offline", "Unavailable", "red"] as const);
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
            frames: { end: false, start: false },
            group: "Cloud",
            id: model.id,
            edit: false,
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

/** What a video model's card says it reads (internal/queue/references.go). */
function videoInputs(card: Card) {
  const can = object(card.capabilities);
  const images = Number(can.video_max_ref_images) || 0;
  const keyframes = typeof can.video_keyframes === "boolean" ? can.video_keyframes : images > 0;
  return {
    frames: { end: keyframes, start: keyframes || can.video_image_cond !== false },
    videoReferences: images,
  };
}

/** Every generation model with its state, Library name, family and defaults, in picker order. */
export function useProfiles() {
  const access = useAccess();
  const models = useQuery(queries.models());
  // The Library plugin's events refresh its records.
  const records = useQuery({ ...libraryQueries.models(), enabled: access.library });
  const nameOf = useModelName();
  const clouds = useCloudModels(access.cloud);
  const profiles = useMemo(() => {
    const rows = new Map(
      (records.data?.data ?? []).map((row) => [String(object(row.model).id), row] as const),
    );
    const local: Profile[] = (models.data?.data ?? []).flatMap(
      ({ capabilities, card, family, familyName, id }) => {
        const raw = object(card);
        // Adapters (base:adapter cards) are LoRAs, not models.
        const kind = capabilities.kind;
        if (raw.parent || (kind !== "image" && kind !== "video" && kind !== "unknown")) return [];
        const record = rows.get(id)?.preset;
        const data = object(record?.data);
        const [status, group, color] = modelState(raw.state);
        const video = kind === "video" ? videoInputs(raw) : undefined;
        const recordFamily = typeof data.family === "string" ? data.family : undefined;
        return [
          {
            audio: Boolean(capabilities.audio),
            build: !record,
            cloud: false,
            color,
            defaults: object(data.defaults),
            ...((family || recordFamily) && {
              family: family || recordFamily,
              familyName: familyName || spelt(family || recordFamily!),
            }),
            loras: Boolean(capabilities.loras),
            negative: Boolean(capabilities.negative),
            fixedSteps: capabilities.fixedSteps,
            maxPixels: capabilities.maxPixels,
            sizeMultiple: capabilities.sizeMultiple,
            frames: video?.frames ?? { end: false, start: false },
            group,
            id,
            edit: Boolean(capabilities.edit),
            inpaint: Boolean(capabilities.inpaint),
            kind,
            length: capabilities.length,
            name: nameOf(id),
            // Studio's queue sends an editing model up to four pictures.
            references:
              kind !== "image"
                ? 0
                : capabilities.references || (object(raw.capabilities).image_edit === true ? 4 : 0),
            samplers: capabilities.samplers ?? [],
            status,
            transparent: Boolean(capabilities.transparent),
            unknown: kind === "unknown",
            videoReferences: video?.videoReferences ?? 0,
          },
        ];
      },
    );
    const order = (profile: Profile) => modelGroups.indexOf(profile.group);
    return [...local, ...clouds].sort(
      (a, b) => order(a) - order(b) || a.name.localeCompare(b.name),
    );
  }, [models.data, records.data, nameOf, clouds]);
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

/** The model that writes text: Where Work Runs' Default Text Model, else the first chat model. */
export function useChatModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  const chosen = useQuery(composerQueries.work()).data?.textModel;
  return preferred(
    models.filter(({ capabilities }) => capabilities.kind === "chat"),
    chosen,
  )?.id;
}

/** Whether a run reads a negative prompt: Radiance applies one only with guidance above 1. */
export function readsNegative(profile: Profile | undefined, settings: { guidance_scale?: number }) {
  if (!profile || profile.cloud) return false;
  return settings.guidance_scale === undefined ? profile.negative : settings.guidance_scale > 1;
}

/** Whether the model takes reference pictures in any of its ways. */
export const takesReferences = (profile: Profile | undefined) =>
  Boolean(
    profile && (profile.references > 0 || profile.frames.start || profile.videoReferences > 0),
  );

/** A family identifier spelt out ("qwen_image" reads "Qwen Image") where no model names it. */
const spelt = (family: string) => modelName(family.replace(/_/g, " "));

/** Names a family as Radiance's models do ("krea2" reads "Krea 2"), else spells it out. */
export function useFamilyLabel() {
  const models = useQuery(queries.models()).data?.data;
  const names = new Map(
    (models ?? []).flatMap(({ family, familyName }) =>
      family && familyName ? [[family, familyName] as const] : [],
    ),
  );
  return (family: string) => names.get(family) ?? spelt(family);
}
