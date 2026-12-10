import { modelName as idName, object, type Profile } from "studio-web";
// What Details shows of an item's run, and Copy Details copies as text: its settings by their
// Radiance names, LoRAs, references and timing.
import type { JSONValue, StoreMedia } from "studio-web/types";

import { formatBytes } from "../../ui/bytes";
import { formatDateTime } from "../../ui/dates";
import { durationLabel } from "./ViewerPicture";

type Params = Record<string, JSONValue>;

/** An item's settings by their Radiance names, as its run's request named them. */
export function paramsOf({ settings: s }: Pick<StoreMedia, "settings">): Params {
  const params: Record<string, JSONValue | undefined> = {
    aspect_ratio: s.aspect,
    background: s.background,
    guidance_scale: s.guidance,
    n: s.count,
    negative_prompt: s.negative,
    num_inference_steps: s.steps,
    quality: s.quality,
    resolution: s.resolution,
    sampler: s.sampler,
    scheduler: s.scheduler,
    seconds: s.seconds,
    seed: s.seed,
    served: s.served,
    size: s.size,
    loraTriggers: Object.fromEntries(
      (s.loras ?? []).flatMap(({ name, triggers }) => (triggers ? [[name, triggers]] : [])),
    ),
    loras: s.loras?.map(({ name, strength }) => ({ name, strength })),
    referenceIds: s.references,
  };
  return Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined),
  ) as Params;
}

/** Generation settings worth showing, by their Radiance names. */
const settings: [string, string][] = [
  ["guidance_scale", "Guidance"],
  ["n", "Count"],
  ["num_inference_steps", "Steps"],
  ["quality", "Quality"],
  ["resolution", "Resolution"],
  ["sampler", "Sampler"],
  ["scheduler", "Scheduler"],
  ["seed", "Seed"],
  ["size", "Size"],
];

export type LoraUse = { name: string; strength: string };

/** "detail:0.8" or { name, strength }. */
export function lorasOf(params: Params): LoraUse[] {
  return (Array.isArray(params.loras) ? params.loras : []).flatMap((each) => {
    if (typeof each === "string") {
      const at = each.lastIndexOf(":");
      return at > 0
        ? [{ name: each.slice(0, at), strength: each.slice(at + 1) }]
        : [{ name: each, strength: "1" }];
    }
    const lora = object(each);
    return typeof lora.name === "string"
      ? [{ name: lora.name, strength: String(lora.strength ?? 1) }]
      : [];
  });
}

/** The gallery items a run took as references, with a video's role for each. */
export function referencesOf(params: Params): { id: number; role: string }[] {
  const roles = Array.isArray(params.referenceRoles) ? params.referenceRoles : [];
  return (Array.isArray(params.referenceIds) ? params.referenceIds : []).flatMap((each, index) => {
    const { id, role } = typeof each === "number" ? { id: each, role: roles[index] } : object(each);
    const name = role === "start" ? "Start Frame" : role === "end" ? "End Frame" : "Reference";
    return typeof id === "number" ? [{ id, role: name }] : [];
  });
}

/** "42s" or "1:05" */
function elapsed(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The model's name as its profile reads (`useModelName`), else one read from its ID. */
export const modelName = (item: Pick<StoreMedia, "model">, profiles: Profile[]) =>
  profiles.find((profile) => profile.id === item.model)?.name ?? idName(item.model);

/** Details › Model: its name, with Cloud for a model that runs there ("Grok Imagine · Cloud"). */
export function modelLabel(item: StoreMedia, profiles: Profile[]) {
  const cloud = profiles.find((profile) => profile.id === item.model)?.cloud;
  return cloud ? `${modelName(item, profiles)} · Cloud` : modelName(item, profiles);
}

/** "30 Steps", except for a model that takes one step count only. */
export function stepsLabel(fixed: boolean, value: JSONValue | undefined) {
  const steps = Number(value);
  return steps > 0 && !fixed ? `${steps} Steps` : "";
}

/** "1024 × 1536" */
export const sizeLabel = ({ width, height }: Pick<StoreMedia, "height" | "width">) =>
  width && height ? `${width} × ${height}` : "";

/** "Krea 2 · 30 Steps · 1024 × 1536 · 0:05", under the viewer's title. */
export function metaLine(item: StoreMedia, profiles: Profile[]) {
  const model = modelName(item, profiles);
  return [
    model,
    stepsLabel(
      profiles.some(({ fixedSteps, id }) => id === item.model && fixedSteps),
      paramsOf(item).num_inference_steps,
    ),
    sizeLabel(item),
    item.kind === "video" && item.duration ? durationLabel(item.duration) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What a version changed from the result it was made from, one line each. */
export function changesFrom(source: StoreMedia, item: StoreMedia, profiles: Profile[]) {
  const before = paramsOf(source);
  const after = paramsOf(item);
  const loras = (params: Params) =>
    new Map(lorasOf(params).map(({ name, strength }) => [name, strength]));
  const [was, now] = [loras(before), loras(after)];
  const references = (params: Params) =>
    referencesOf(params)
      .map(({ id, role }) => `${role}:${id}`)
      .join();
  return [
    source.model !== item.model &&
      `Model: ${modelName(source, profiles)} → ${modelName(item, profiles)}`,
    before.seed != null &&
      after.seed != null &&
      before.seed !== after.seed &&
      `Seed: ${String(before.seed)} → ${String(after.seed)}`,
    ...[...now].map(([name, strength]) =>
      !was.has(name)
        ? `Added ${name}`
        : was.get(name) !== strength && `${name}: ${was.get(name)} → ${strength}`,
    ),
    ...[...was.keys()].map((name) => !now.has(name) && `Removed ${name}`),
    source.prompt !== item.prompt && "Prompt changed",
    references(before) !== references(after) && "References changed",
  ].filter((line): line is string => Boolean(line));
}

export const settingRows = (item: StoreMedia): [string, string][] => {
  const params = paramsOf(item);
  return settings.map(([key, label]) => {
    // A single result goes without saying.
    const value =
      params[key] == null || (key === "n" && Number(params[key]) === 1) ? "" : String(params[key]);
    const size = key === "size" && /^(\d+)x(\d+)$/.exec(value);
    return [label, size ? sizeLabel({ width: Number(size[1]), height: Number(size[2]) }) : value];
  });
};

/** The file shown, with the size the model drew it at when that is its upscale (`original`). */
export const outputRows = (item: StoreMedia, original?: StoreMedia): [string, string][] => [
  ["Dimensions", sizeLabel(item)],
  ["Original Size", original ? sizeLabel(original) : ""],
  ["Length", item.kind === "video" && item.duration ? durationLabel(item.duration) : ""],
  ["File", item.fileName ?? ""],
  ["File Size", formatBytes(item.fileSize)],
  ["Type", item.mime],
  ["Made", formatDateTime(item.createdAt)],
];

/** How long the run waited, ran on its worker, and took in all. */
export function timingRows({ timing }: StoreMedia): [string, string][] {
  if (!timing) return [];
  return [
    ["Queue", timing.startedAt ? elapsed(timing.startedAt - timing.queuedAt) : ""],
    ["Active", timing.startedAt ? elapsed(timing.finishedAt - timing.startedAt) : ""],
    ["Total", elapsed(timing.finishedAt - timing.queuedAt)],
  ];
}

/** Every Details value as "Label: value" lines, empty ones left out. */
export function detailText(item: StoreMedia, profiles: Profile[]) {
  const params = paramsOf(item);
  const rows: [string, string][] = [
    ["Title", item.title],
    ["Prompt", item.prompt],
    ["Negative Prompt", typeof params.negative_prompt === "string" ? params.negative_prompt : ""],
    ["Caption", item.caption],
    ["Tags", (item.tags ?? []).join(", ")],
    ["Notes", item.notes],
    ["Model", modelName(item, profiles)],
    [
      "Ran On",
      typeof params.served === "string" ? modelName({ model: params.served }, profiles) : "",
    ],
    ["Fallback", item.fallback ?? ""],
    [
      "LoRAs",
      lorasOf(params)
        .map((lora) => `${lora.name} ${lora.strength}`)
        .join(", "),
    ],
    ...settingRows(item),
    ...outputRows(item),
    ...timingRows(item),
    ["Made From", item.parentId ? String(item.parentId) : ""],
  ];
  return rows
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}
