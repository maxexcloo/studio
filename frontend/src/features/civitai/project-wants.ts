// What an image or video added to a Dream project was made with and this Studio lacks.
import type { CivitaiUsedResource } from "../../api/types.gen";
import type { Wanted } from "../../app/openers/project-downloads";
import type { CloneLora } from "./clone-plan";

/** One item's LoRAs, as `cloneLoras` matches them, the models it used and its own base model. */
export type MadeWith = { loras: CloneLora[]; used: CivitaiUsedResource[]; base?: string };

const UNNAMED = "Not Listed by Civitai";
const words = (name: string) =>
  name
    .replace(/\.safetensors$/i, "")
    .replaceAll("_", " ")
    .trim();

/**
 * The models, then the LoRAs, that items need and this Studio lacks, each once. A model is asked for
 * by its base, as Radiance serves converted models rather than Civitai's own files, and only where
 * nothing here runs it; `runs` says whether something does.
 */
export function wantedFrom(
  items: MadeWith[],
  site: "civitai" | "reddit",
  runs: (base: string) => boolean,
): Wanted[] {
  const bases = new Set<string>();
  const loras = new Map<string, Wanted>();
  for (const { base, loras: used, used: models } of items) {
    for (const b of [base, ...models.map((m) => m.baseModel), ...used.map((l) => l.base)])
      if (b && !runs(b)) bases.add(b);
    for (const l of used) {
      if (l.installed || (!l.version && (!l.name || l.name === UNNAMED))) continue;
      const key = l.version ? String(l.version) : l.name.toLowerCase();
      const link = l.version && `https://civitai.com/model-versions/${l.version}`;
      if (!loras.has(key))
        loras.set(key, {
          kind: "lora",
          name: l.name,
          from: link || words(l.name),
          source: { kind: "lora", site, title: l.name, ...(link && { link }) },
        });
    }
  }
  return [
    ...[...bases].map((base): Wanted => ({ kind: "model", name: base, from: base })),
    ...loras.values(),
  ];
}
