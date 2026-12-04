// Synthetic generation records for the viewer concepts: sets (results of one generation),
// lineage (what an item was iterated from) and edits (generations made from an item).
import { catalogue, type MediaItem } from "@/media/catalogue";

export type Generation = {
  created: string;
  guidance: number;
  id: string;
  items: MediaItem[];
  model: string;
  parent?: MediaItem;
  prompt: string;
  seed: number;
  steps: number;
};

const SIZES = [4, 1, 2, 3, 1, 4, 2];
const MODELS = ["Flux Dev", "Z-Image Turbo", "Qwen Image", "HiDream Full"];
const STYLES = [
  "soft volumetric light, 35 mm film grain",
  "long exposure, deep teal shadows, glowing edges",
  "matte painting, wide establishing shot",
  "macro detail, shallow depth of field",
];

function build() {
  const generations: Generation[] = [];
  let position = 0;
  while (position < catalogue.length) {
    const first = catalogue[position];
    if (!first) break;
    const index = generations.length;
    // Videos are animations of the previous generation's first image.
    const size = first.kind === "video" ? 1 : (SIZES[index % SIZES.length] ?? 1);
    const slice = catalogue.slice(position, position + size);
    const end = slice.findIndex((item) => item.kind !== first.kind);
    const items = end === -1 ? slice : slice.slice(0, end);
    const previous = generations[index - 1];
    const parent = first.kind === "video" || index % 3 === 1 ? previous?.items[0] : undefined;
    generations.push({
      created: new Date(Date.UTC(2026, 11, 5, 9) - index * 41 * 60_000).toISOString(),
      guidance: 3 + (index % 4) * 0.5,
      id: `generation-${index + 1}`,
      items,
      model:
        first.kind === "video" ? "Wan 2.2 Image to Video" : (MODELS[index % MODELS.length] ?? ""),
      parent,
      prompt: `${first.title.toLowerCase()}, ${STYLES[index % STYLES.length]}`,
      seed: 1000 + ((index * 7919) % 90_000),
      steps: first.kind === "video" ? 30 : 20 + (index % 3) * 8,
    });
    position += items.length;
  }
  return generations;
}

export const generations = build();

const byItem = new Map(generations.flatMap((g) => g.items.map((item) => [item.id, g] as const)));

/** The generation that produced an item. */
export function generationOf(item: MediaItem) {
  const generation = byItem.get(item.id);
  if (!generation) throw new Error(`No generation for ${item.id}`);
  return generation;
}

/** Generations iterated, edited or animated from an item, newest last. */
export function editsOf(item: MediaItem) {
  return generations.filter((g) => g.parent?.id === item.id).flatMap((g) => g.items);
}

/** The chain of items this one was made from, oldest first. */
export function lineageOf(item: MediaItem) {
  const chain: MediaItem[] = [];
  let parent = generationOf(item).parent;
  while (parent && chain.length < 8) {
    chain.unshift(parent);
    parent = generationOf(parent).parent;
  }
  return chain;
}

/** Settings rows for the details view. */
export function settingsOf(item: MediaItem) {
  const g = generationOf(item);
  return [
    { id: "model", label: "Model", value: g.model },
    { id: "size", label: "Size", value: `${item.width} × ${item.height}` },
    { id: "steps", label: "Steps", value: String(g.steps) },
    { id: "guidance", label: "Guidance", value: g.guidance.toFixed(1) },
    { id: "seed", label: "Seed", value: String(g.seed) },
    {
      id: "created",
      label: "Created",
      value: new Date(g.created).toLocaleString("en-AU", {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    },
  ];
}
