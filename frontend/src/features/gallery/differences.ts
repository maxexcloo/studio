// What sets a gallery tile apart from the related tiles beside it, such as a LoRA's strengths.
import { useMemo } from "react";
import type { StoreMedia } from "studio-web/types";

import { useTriggerWords } from "../generation/composer/loraData";
import { useFacetNames } from "./facetNames";
import type { GalleryEntry } from "./galleryData";
import { lorasOf, paramsOf, sizeLabel, stepsLabel } from "./MediaDetailsRows";

/** A model's or LoRA's readable name, as the gallery's filter labels give it. */
type Namer = (facet: string, value: string) => string;

/** The settings a variant can differ in, labelled in the order the line lists them. */
function variantSettings(item: StoreMedia, name: Namer) {
  const params = paramsOf(item);
  const loras = lorasOf(params);
  const model = name("models", item.model);
  const cfg = Number(params.guidance_scale);
  const seed = params.seed == null ? "" : String(params.seed);
  return new Map(
    (
      [
        ["lora", loras.length ? "" : "No LoRA"],
        ...loras.map(({ name: lora, strength }) => [
          `lora:${lora}`,
          `${name("loras", lora)} ${Number(Number(strength).toFixed(2))}`,
        ]),
        ["model", model],
        ["steps", stepsLabel(model, params.num_inference_steps)],
        ["cfg", cfg > 0 ? `CFG ${cfg}` : ""],
        ["size", sizeLabel(item)],
        ["seed", seed && `Seed ${seed}`],
      ] as [string, string][]
    ).filter(([, label]) => label),
  );
}

/** A LoRA's trigger words by its adapter name. */
type Triggers = (lora: string) => string[];

/**
 * The prompt as typed, so a LoRA run's trigger words don't split it: the recorded typed prompt
 * where there is one, otherwise the prompt without its LoRAs' trigger words.
 */
function typedPrompt(item: StoreMedia, triggers: Triggers) {
  const params = paramsOf(item);
  const typed = typeof params.typedPrompt === "string" ? params.typedPrompt.trim() : "";
  const words = new Set(
    typed
      ? []
      : lorasOf(params)
          .flatMap(({ name }) => triggers(name.replace(/\.safetensors$/i, "")))
          .map((word) => word.trim().toLowerCase()),
  );
  // Both forms split the same way, so a typed prompt matches its plain neighbours.
  return (typed || item.prompt)
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !words.has(part.toLowerCase()))
    .join(", ");
}

/** Media of one kind from the same typed prompt or source. */
const related = (a: GalleryEntry, b: GalleryEntry, prompts: Map<string, string>) =>
  a.type === "media" &&
  b.type === "media" &&
  a.item.kind === b.item.kind &&
  ((Boolean(prompts.get(a.key)) && prompts.get(a.key) === prompts.get(b.key)) ||
    (Boolean(a.item.parentId) && a.item.parentId === b.item.parentId));

/** How far back a tile looks for a related one; LoRA runs over a few prompts interleave by date. */
const reach = 4;

/** Labels the items of one run with the settings that vary within it; seed-only runs get none. */
function labelRun(run: GalleryEntry[], name: Namer, differences: Map<string, string>) {
  const items = run.flatMap((entry) => (entry.type === "media" ? [entry.item] : []));
  const settings = items.map((item) => variantSettings(item, name));
  const keys = [...new Set(settings.flatMap((labels) => [...labels.keys()]))];
  const varied = keys.filter((key) => new Set(settings.map((labels) => labels.get(key))).size > 1);
  if (varied.every((key) => key === "seed")) return;
  run.forEach((entry, index) => {
    // Each item's labels keep the line's order; `varied` gathers keys across items.
    const line = [...settings[index]]
      .filter(([key]) => varied.includes(key))
      .map(([, label]) => label)
      .join(" · ");
    if (line) differences.set(entry.key, line);
  });
}

/**
 * By entry key, what sets each item apart from the related items around it ("Detail 0.8 · CFG 4"):
 * only the settings that differ within its run. A run is related items at most `reach` tiles apart,
 * so runs over two prompts that interleave by date are each found.
 */
export function variantDifferences(
  entries: GalleryEntry[],
  name: Namer,
  triggers: Triggers = () => [],
) {
  const prompts = new Map(
    entries.flatMap((entry) =>
      entry.type === "media" ? [[entry.key, typedPrompt(entry.item, triggers)] as const] : [],
    ),
  );
  const differences = new Map<string, string>();
  // Each run: related entries in gallery order, and the index of its latest.
  const runs: { entries: GalleryEntry[]; last: number }[] = [];
  entries.forEach((entry, index) => {
    // Unfinished work between related items ends their runs.
    if (entry.type !== "media") {
      for (const each of runs) each.last = -Infinity;
      return;
    }
    const run = runs.find(
      (each) =>
        index - each.last <= reach &&
        related(each.entries[each.entries.length - 1], entry, prompts),
    );
    if (run) {
      run.entries.push(entry);
      run.last = index;
    } else runs.push({ entries: [entry], last: index });
  });
  for (const run of runs) if (run.entries.length > 1) labelRun(run.entries, name, differences);
  return differences;
}

/** The entries, each with the line under its tile that names how it differs from its run. */
export function useDifferences(entries: GalleryEntry[]) {
  const loras = useMemo(
    () => entries.some((entry) => entry.type === "media" && lorasOf(paramsOf(entry.item)).length),
    [entries],
  );
  const name = useFacetNames(loras);
  const words = useTriggerWords(loras);
  return useMemo(() => {
    const lines = variantDifferences(entries, name, (lora) => words.get(lora) ?? []);
    if (!lines.size) return entries;
    return entries.map((entry) =>
      lines.has(entry.key) ? { ...entry, line: lines.get(entry.key) } : entry,
    );
  }, [entries, name, words]);
}
