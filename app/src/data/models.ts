// The generation models the composer offers (user-facing text calls profiles models): Radiance's
// cards joined with Library names, defaults and presets, plus the cloud plugin's Grok models.
import { useQuery } from "@tanstack/react-query";
import { api, queries } from "studio-web";
import { libraryQueries } from "studio-web/library";
import type { JSONValue, LibraryEntry } from "studio-web/types";

import type { Tone } from "@/ui/types";

import { useAccess } from "./compose";

export type Kind = "image" | "video";
export type Card = { [key: string]: JSONValue };

export type Profile = {
  audio: boolean;
  /** Runs on the cloud plugin (`cloud.image`, `cloud.video`): one result, no LoRAs or references. */
  cloud: boolean;
  /** Settings the Library sets for this model; the request sends them unless changed. */
  defaults: Record<string, JSONValue>;
  /** Whether the model edits a reference image (Radiance's image_edit). */
  edit: boolean;
  /** The model's family from its Library record, which LoRAs are filtered by. */
  family?: string;
  /** The menu heading the model sits under: its state, or Cloud. */
  group: string;
  id: string;
  kind: Kind;
  name: string;
  presets: LibraryEntry[];
  /** The most reference images a request may carry, in any of the model's ways of taking them. */
  references: number;
  samplers: string[];
  status: string;
  tone: Tone;
  /**
   * Reference images a video model takes instead of start and end frames (its card's
   * video_max_ref_images); 0 when it takes at most a start frame.
   */
  videoReferences: number;
};

/** Radiance's model states: a resident model runs at once, a cold one loads on first use. */
const STATES: Record<string, [string, Tone]> = {
  closing: ["Unloading", "warn"],
  cold: ["Loads on Use", "warn"],
  failed: ["Failed", "bad"],
  loading: ["Loading", "warn"],
  parked: ["Parked", "bad"],
  resident: ["Ready", "ok"],
};
/** Menu headings in order; failed and parked models sit together at the end. */
export const GROUPS = ["Ready", "Loading", "Loads on Use", "Cloud", "Unavailable"];
const groupOf = (status: string) =>
  status === "Failed" || status === "Parked" || status === "Unknown"
    ? "Unavailable"
    : status === "Unloading"
      ? "Loads on Use"
      : status;

export const object = (value: JSONValue | undefined): Card =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** "flux-3-image-klein-iq8r-fast" reads "Flux 3 Image Klein IQ8R Fast" until the Library names it. */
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

function useCloudModels(enabled: boolean): Profile[] {
  const list = useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/models", { signal }),
    queryKey: ["compose", "cloud-models"],
    retry: false,
  }).data?.data;
  return (list ?? []).flatMap((model) => {
    const kind = model?.kind?.replace("cloud.", "");
    if (!model?.id || (kind !== "image" && kind !== "video")) return [];
    return [
      {
        audio: false,
        cloud: true,
        defaults: {},
        edit: false,
        group: "Cloud",
        id: model.id,
        kind,
        name: modelName(model.id),
        presets: [],
        references: 0,
        samplers: [],
        status: "Cloud",
        tone: "ok" as const,
        videoReferences: 0,
      },
    ];
  });
}

/** Today's cloud generations against the account's limit, such as "3 of 10 Today". */
export function useCloudUsage(enabled: boolean) {
  const usage = useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/usage", { signal }),
    queryKey: ["compose", "cloud-usage"],
    retry: false,
  }).data;
  return usage && usage.limit > 0 ? `${usage.used} of ${usage.limit} Today` : undefined;
}

/** Generation models with their state, Library name, family, defaults and presets. */
export function useProfiles() {
  const { cloud, library } = useAccess();
  const models = useQuery(queries.models());
  // The Library plugin refreshes these on its events.
  const entries = useQuery({ ...libraryQueries.models(), enabled: library });
  const clouds = useCloudModels(cloud);
  const rows = new Map(
    (entries.data?.data ?? []).map((row) => [String(object(row.model).id), row] as const),
  );
  const local: Profile[] = (models.data?.data ?? []).flatMap(({ capabilities, card, id }) => {
    const raw = object(card);
    // Adapters (base:adapter cards) are LoRAs, not models.
    if (raw.parent || (capabilities.kind !== "image" && capabilities.kind !== "video")) return [];
    const row = rows.get(id);
    const record = object(row?.preset?.data);
    const [status, tone] = STATES[String(raw.state)] ?? ["Unknown", "warn"];
    const edit = capabilities.kind === "image" && object(raw.capabilities).image_edit === true;
    const videoReferences =
      capabilities.kind === "video"
        ? Number(object(raw.capabilities).video_max_ref_images) || 0
        : 0;
    return [
      {
        audio: Boolean(capabilities.audio),
        cloud: false,
        defaults: object(record.defaults),
        edit,
        ...(typeof record.family === "string" && record.family ? { family: record.family } : {}),
        group: groupOf(status),
        id,
        kind: capabilities.kind,
        name: row?.preset?.name || modelName(id),
        presets: row?.presets ?? [],
        // Radiance's card states no image reference count; Studio's queue takes up to four. A
        // video model with reference images takes start and end frames or that many references.
        references:
          capabilities.kind === "image"
            ? edit
              ? 4
              : 0
            : videoReferences > 0
              ? Math.max(2, videoReferences)
              : (capabilities.references ?? 0),
        samplers: capabilities.samplers ?? [],
        status,
        tone,
        videoReferences,
      },
    ];
  });
  const order = (profile: Profile) => GROUPS.indexOf(profile.group);
  const profiles = [...local, ...clouds].toSorted(
    (a, b) => order(a) - order(b) || a.name.localeCompare(b.name),
  );
  return { ...models, profiles };
}

/** The first chat model, which writes for the prompt assistant. */
export function useChatModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return models.find(({ card }) => object(object(card).capabilities).chat === true)?.id;
}
