// The models Studio offers (user-facing text calls profiles models), read only from what Studio
// says of each: its capabilities, name, family and state. The hooks in model-hooks.ts add the
// Library record's defaults, then the cloud plugin's models.
import type { JSONValue, QueueVideoLength, StudioResponse } from "../api/types.gen.ts";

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
  /** The card's default and most steps, where it states them and no one count is fixed. */
  defaultSteps?: number;
  maxSteps?: number;
  /** A cloud model's quality choices, where it offers any. */
  qualities?: string[];
  /** The largest image it makes, as width × height, and the number each side divides by. */
  maxPixels?: number;
  sizeMultiple?: number;
  /** A Radiance build no Library record names, so it reads its ID. */
  build?: boolean;
  /** Runs on the cloud provider: one result, no LoRAs or references. */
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

/** The first chat model that reads images, which inspects them. */
export const visionModel = (models: StudioResponse<"GET /api/models">["data"] | undefined) =>
  models?.find(({ capabilities }) => capabilities.kind === "chat" && capabilities.vision)?.id;

/** Whether a run reads a negative prompt: Radiance applies one only with guidance above 1. */
export function readsNegative(profile: Profile | undefined, settings: { guidance_scale?: number }) {
  if (!profile || profile.cloud) return false;
  return settings.guidance_scale === undefined ? profile.negative : settings.guidance_scale > 1;
}
