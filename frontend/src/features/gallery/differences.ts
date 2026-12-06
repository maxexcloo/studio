// What sets a gallery tile apart from the related tiles beside it, such as a LoRA's strengths.
import { useMemo } from "react";
import type { StoreMedia } from "studio-web/types";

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

/** Media of one kind from the same prompt or source. */
const related = (a: GalleryEntry, b: GalleryEntry) =>
  a.type === "media" &&
  b.type === "media" &&
  a.item.kind === b.item.kind &&
  ((Boolean(a.item.prompt.trim()) && a.item.prompt.trim() === b.item.prompt.trim()) ||
    (Boolean(a.item.parentId) && a.item.parentId === b.item.parentId));

/**
 * By entry key, what sets each item apart from the related items beside it ("Detail 0.8 · CFG 4"):
 * only the settings that differ within its run. Runs that differ in nothing but the seed, as a
 * batch does, get none.
 */
export function variantDifferences(entries: GalleryEntry[], name: Namer) {
  const differences = new Map<string, string>();
  let start = 0;
  for (let end = 1; end <= entries.length; end++) {
    if (end < entries.length && related(entries[end - 1], entries[end])) continue;
    const run = entries.slice(start, end);
    start = end;
    if (run.length < 2) continue;
    const items = run.flatMap((entry) => (entry.type === "media" ? [entry.item] : []));
    const settings = items.map((item) => variantSettings(item, name));
    const keys = [...new Set(settings.flatMap((labels) => [...labels.keys()]))];
    const varied = keys.filter(
      (key) => new Set(settings.map((labels) => labels.get(key))).size > 1,
    );
    if (varied.every((key) => key === "seed")) continue;
    run.forEach((entry, index) => {
      // Each item's labels keep the line's order; `varied` gathers keys across items.
      const line = [...settings[index]]
        .filter(([key]) => varied.includes(key))
        .map(([, label]) => label)
        .join(" · ");
      if (line) differences.set(entry.key, line);
    });
  }
  return differences;
}

/** The entries, each with the line under its tile that names how it differs from its run. */
export function useDifferences(entries: GalleryEntry[]) {
  const loras = useMemo(
    () => entries.some((entry) => entry.type === "media" && lorasOf(paramsOf(entry.item)).length),
    [entries],
  );
  const name = useFacetNames(loras);
  return useMemo(() => {
    const lines = variantDifferences(entries, name);
    if (!lines.size) return entries;
    return entries.map((entry) =>
      lines.has(entry.key) ? { ...entry, line: lines.get(entry.key) } : entry,
    );
  }, [entries, name]);
}
