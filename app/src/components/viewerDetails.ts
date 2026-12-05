// The rows of the viewer's Details, which Copy Details also copies as text.
import type { JSONValue } from "studio-web/types";

import { dayLabel, type MediaItem, timeLabel } from "@/data/media";

/** Generation settings worth showing, by their Radiance names. */
const SETTINGS: [string, string][] = [
  ["size", "Size"],
  ["num_inference_steps", "Steps"],
  ["guidance_scale", "Guidance"],
  ["sampler", "Sampler"],
  ["seconds", "Length"],
  ["negative_prompt", "Negative Prompt"],
  ["seed", "Seed"],
];

type Params = Record<string, JSONValue>;
const object = (value: JSONValue | undefined): Params =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Where a run that left its first model went instead, such as a cloud limit sending it local. */
const fallbackOf = (params: Params) => {
  const message = object(params.fallbackFrom).message;
  return typeof message === "string" ? message : "";
};

/** "detail-lora 0.8, film-grain" */
const lorasOf = (params: Params) =>
  (Array.isArray(params.loras) ? params.loras : [])
    .map((each) => {
      if (typeof each === "string") return each;
      const lora = object(each);
      const strength = typeof lora.strength === "number" ? ` ${lora.strength}` : "";
      return typeof lora.name === "string" ? lora.name + strength : "";
    })
    .filter(Boolean)
    .join(", ");

const referencesOf = (params: Params) => {
  const count = Array.isArray(params.referenceIds) ? params.referenceIds.length : 0;
  return count ? `${count} Image${count === 1 ? "" : "s"}` : "";
};

/** "4.2 s" or "1 min 5 s" */
function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 100) / 10);
  if (seconds < 60) return `${seconds} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

/** How long the run took on its provider, and how long it waited in the queue first. */
function timingOf({ timing }: MediaItem): [string, string][] {
  if (!timing) return [];
  const started = timing.startedAt ?? timing.queuedAt;
  return [
    ["Run Time", duration(timing.finishedAt - started)],
    ["Queue Wait", timing.startedAt ? duration(timing.startedAt - timing.queuedAt) : ""],
  ];
}

/** Label and value pairs, empty values left out. */
export function detailRows(item: MediaItem): [string, string][] {
  const params = object(item.params);
  const rows: [string, string][] = [
    ["Title", item.title],
    ["Prompt", item.prompt],
    ["Caption", item.caption],
    ["Notes", item.notes],
    ["Tags", (item.tags ?? []).join(", ")],
    ["Made", `${timeLabel(item.createdAt)}, ${dayLabel(item.createdAt)}`],
    ["Model", item.model],
    ["Fallback", fallbackOf(params)],
    ...timingOf(item),
    ["Dimensions", `${item.width} × ${item.height}`],
    ...SETTINGS.map(([key, label]): [string, string] => [
      label,
      params[key] === undefined || params[key] === null ? "" : String(params[key]),
    ]),
    ["LoRAs", lorasOf(params)],
    ["References", referencesOf(params)],
    ["Made From", item.parentId ? `Item ${item.parentId}` : ""],
    ["Origin", item.origin],
  ];
  return rows.filter(([, value]) => value);
}

export const detailText = (item: MediaItem) =>
  detailRows(item)
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
