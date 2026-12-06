// The generation models the composer offers (user-facing text calls profiles models): Radiance's
// cards joined with their Library records, then the cloud plugin's models. Account and model
// events refresh the lists; nothing refetches on a timer.
import { useQuery } from "@tanstack/react-query";
import { queries } from "studio-web";
import { cloudQueries } from "studio-web/cloud";
import { libraryQueries } from "studio-web/library";
import type { JSONValue } from "studio-web/types";

import { useAccess } from "./access";

export type Kind = "image" | "video";
type Card = { [key: string]: JSONValue };

export type Profile = {
  id: string;
  kind: Kind;
  /** The Library record's name, else one read from the ID. */
  name: string;
  /** The model family LoRAs are filtered by, from the model's Library record. */
  family?: string;
  /** Runs on the cloud plugin (`cloud.image`, `cloud.video`): one result, no LoRAs or references. */
  cloud: boolean;
  /** Settings the Library record sets for this model; a request sends them unless changed. */
  defaults: Record<string, JSONValue>;
  /** Pictures an image request may carry: an editing model takes up to four. */
  references: number;
  /** An editing model whose edits repaint only where a mask is painted. */
  inpaint: boolean;
  /** A video model's start frame and, for a keyframe model, its end frame. */
  frames: { start: boolean; end: boolean };
  /** Reference pictures a video model takes instead of frames (Radiance's ref2va). */
  videoReferences: number;
  audio: boolean;
  samplers: string[];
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

/** "flux-3-image-klein-iq8r" reads "Flux 3 Image Klein IQ8R" until the Library names it. */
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
  return (list ?? []).flatMap((model) => {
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
        inpaint: false,
        kind,
        name: modelName(model.id),
        references: 0,
        samplers: [],
        status: "Cloud",
        videoReferences: 0,
      },
    ];
  });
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
  const clouds = useCloudModels(access.cloud);
  const rows = new Map(
    (records.data?.data ?? []).map((row) => [String(object(row.model).id), row] as const),
  );
  const local: Profile[] = (models.data?.data ?? []).flatMap(
    ({ capabilities, card, family, id }) => {
      const raw = object(card);
      // Adapters (base:adapter cards) are LoRAs, not models.
      if (raw.parent || (capabilities.kind !== "image" && capabilities.kind !== "video")) return [];
      const record = rows.get(id)?.preset;
      const data = object(record?.data);
      const [status, group, color] = modelState(raw.state);
      const video = capabilities.kind === "video" ? videoInputs(raw) : undefined;
      const recordFamily = typeof data.family === "string" ? data.family : undefined;
      return [
        {
          audio: Boolean(capabilities.audio),
          cloud: false,
          color,
          defaults: object(data.defaults),
          ...((family || recordFamily) && { family: family || recordFamily }),
          frames: video?.frames ?? { end: false, start: false },
          group,
          id,
          inpaint: Boolean(capabilities.inpaint),
          kind: capabilities.kind,
          name: record?.name || modelName(id),
          // Studio's queue sends an editing model up to four pictures.
          references:
            capabilities.kind === "image" && object(raw.capabilities).image_edit === true ? 4 : 0,
          samplers: capabilities.samplers ?? [],
          status,
          videoReferences: video?.videoReferences ?? 0,
        },
      ];
    },
  );
  const order = (profile: Profile) => modelGroups.indexOf(profile.group);
  const profiles = [...local, ...clouds].sort(
    (a, b) => order(a) - order(b) || a.name.localeCompare(b.name),
  );
  return { error: models.error, isPending: models.isPending, profiles };
}

/** The first chat model, which writes for the prompt assistant. */
export function useChatModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return models.find(({ card }) => object(object(card).capabilities).chat === true)?.id;
}

/** Whether the model takes reference pictures in any of its ways. */
export const takesReferences = (profile: Profile | undefined) =>
  Boolean(
    profile && (profile.references > 0 || profile.frames.start || profile.videoReferences > 0),
  );

// Families' published names, which their identifiers can't spell.
const familyNames: Record<string, string> = {
  flux3: "FLUX.3 [klein]",
  krea2: "Krea 2",
  minimax_h3: "MiniMax H3",
  moss_image: "MOSS-Image",
  qwen_image: "Qwen-Image",
  qwen_image_21: "Qwen-Image 2.1",
  sdxl: "SDXL",
  zimage: "Z-Image",
};

/** A family as people read it: a written name stays, an identifier ("qwen_image") is spelt out. */
export const familyLabel = (family: string) =>
  familyNames[family] ?? (/[A-Z ]/.test(family) ? family : modelName(family.replace(/_/g, " ")));
