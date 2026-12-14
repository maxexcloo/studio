// A preset is a Library item of kind "presets" whose data holds Radiance's own setting names, so
// presets saved elsewhere in Studio load here. The parts it keeps are the keys present.
import type { JSONValue, LibraryEntry } from "../../api/types.gen";
import {
  byRole,
  composer,
  draft,
  switchKind,
  updateDraft,
  type Draft,
  type Kind,
  type Lora,
} from "./draft";
import { ASPECTS, clipReferences, roleOf, slots } from "./profile";

export const PARTS = [
  "Prompt",
  "Model",
  "Size",
  "Count",
  "Settings",
  "LoRAs",
  "References",
] as const;
export type Part = (typeof PARTS)[number];

export type Data = {
  kind: Kind;
  parts?: string[];
  prompt?: string;
  negative_prompt?: string;
  model?: string;
  size?: string;
  n?: number;
  seconds?: number | string;
  num_inference_steps?: number;
  guidance_scale?: number;
  sampler?: string;
  loras?: Lora[];
  references?: { id: number; role?: string }[];
};
export const dataOf = (e: LibraryEntry) => e.data as unknown as Data;

/** The parts a preset keeps, from what its data holds. */
export function partsOf(d: Data): Part[] {
  const has = (...keys: (keyof Data)[]) => keys.some((k) => d[k] !== undefined);
  const present: Record<Part, boolean> = {
    Prompt: has("prompt", "negative_prompt"),
    Model: has("model"),
    Size: has("size"),
    Count: has("n", "seconds"),
    Settings: has("num_inference_steps", "guidance_scale", "sampler"),
    LoRAs: has("loras"),
    References: has("references"),
  };
  return PARTS.filter((p) => present[p]);
}

/** "Everything", "All but References", or the parts it keeps. */
export function partsSummary(parts: readonly string[]) {
  const missing = PARTS.filter((p) => !parts.includes(p));
  if (!missing.length) return "Everything";
  if (missing.length <= 2) return `All but ${missing.join(" & ")}`;
  return PARTS.filter((p) => parts.includes(p)).join(", ");
}

/** The aspect nearest a size, for the Size chip's shape. */
function aspectOf(size: string, kind: Kind) {
  const [w, h] = size.split("x").map(Number);
  const r = (a: string) => Number(a.split(":")[0]) / Number(a.split(":")[1]);
  return [...ASPECTS[kind]].sort((a, b) => Math.abs(r(a) - w! / h!) - Math.abs(r(b) - w! / h!))[0];
}

export function capture(d: Draft, parts: readonly Part[], caps: Parameters<typeof slots>[0]): Data {
  const has = (p: Part) => parts.includes(p);
  const roles = slots(caps, d.videoMode).map(roleOf);
  const data: Data = {
    kind: composer.kind,
    ...(has("Prompt") && d.prompt.trim() && { prompt: d.prompt }),
    ...(has("Prompt") && d.negative && { negative_prompt: d.negative }),
    ...(has("Model") && d.model && { model: d.model }),
    ...(has("Size") && d.size && { size: d.size }),
    ...(has("Count") &&
      (composer.kind === "video" ? d.seconds && { seconds: d.seconds } : { n: d.count })),
    ...(has("Settings") && d.steps !== undefined && { num_inference_steps: d.steps }),
    ...(has("Settings") && d.guidance !== undefined && { guidance_scale: d.guidance }),
    ...(has("Settings") && d.sampler && { sampler: d.sampler }),
    ...(has("LoRAs") && d.loras.length && { loras: d.loras }),
    ...(has("References") &&
      d.references.length + d.clips.length + d.sounds.length && {
        references: [
          ...d.references.map((id, i) => ({ id, role: roles[i] ?? "reference" })),
          ...clipReferences(d, caps),
        ],
      }),
  };
  const kept = partsOf(data);
  data.parts = [
    ...new Set(
      [
        kept.includes("Prompt") && "prompt",
        kept.includes("Prompt") && "negative",
        kept.includes("Size") && "size",
        kept.some((p) => ["Model", "Count", "Settings"].includes(p)) && "settings",
        kept.includes("LoRAs") && "loras",
        kept.includes("References") && "references",
      ].filter((p): p is string => !!p),
    ),
  ];
  return data;
}

/** Puts a preset's parts on the draft, leaving the rest as it is. */
export function apply(d: Data) {
  if (d.kind !== composer.kind) switchKind(d.kind);
  const kind = d.kind;
  const has = (p: Part) => partsOf(d).includes(p);
  updateDraft({
    ...(has("Prompt") && { prompt: d.prompt ?? "", negative: d.negative_prompt ?? "" }),
    ...(has("Model") && { model: d.model }),
    ...(has("Size") && d.size && { size: d.size, aspect: aspectOf(d.size, kind) }),
    ...(has("Count") && { count: d.n ?? draft().count, seconds: Number(d.seconds) || 0 }),
    ...(has("Settings") && {
      steps: d.num_inference_steps,
      guidance: d.guidance_scale,
      sampler: d.sampler,
    }),
    ...(has("LoRAs") && {
      loras: (d.loras ?? []).map((l) => ({
        ...l,
        triggers: Array.isArray(l.triggers) ? l.triggers : undefined,
      })),
    }),
    ...(has("References") && byRole(d.references ?? [])),
  } as Partial<Draft>);
}

/** Unsaved work a preset would overwrite. */
export const overwrites = (d: Data) =>
  (d.prompt !== undefined && !!draft().prompt.trim()) ||
  (d.loras !== undefined && !!draft().loras.length) ||
  (d.references !== undefined && !!draft().references.length);

export const asJson = (d: Data) => d as unknown as JSONValue;
