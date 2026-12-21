import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { modelName, useModels, type Model } from "../../queries/models";

/** The shapes Likes and Dislikes offer; Taste stores a shape as its width-over-height ratio. */
const SHAPES: [number, number][] = [
  [1, 1],
  [4, 5],
  [3, 4],
  [2, 3],
  [9, 16],
  [5, 4],
  [4, 3],
  [3, 2],
  [16, 9],
  [21, 9],
];
const shapeRatio = ([w, h]: [number, number]) => String(Math.round((w / h) * 100) / 100);
export const SHAPE_REFS = SHAPES.map((s) => ({ ratio: shapeRatio(s), label: `${s[0]}:${s[1]}` }));

/** A stored ratio as its name; trained buckets round common shapes, such as 1344 × 768 for 16:9. */
function shapeName(shape: string) {
  const ratio = Number(shape);
  const [near] = SHAPES.filter(([w, h]) => Math.abs(w / h - ratio) < 0.04).sort(
    ([a, b], [c, d]) => Math.abs(a / b - ratio) - Math.abs(c / d - ratio),
  );
  const orientation = ratio > 1.02 ? "Landscape" : ratio < 0.98 ? "Portrait" : "Square";
  return `${orientation} ${near ? `${near[0]}:${near[1]}` : `${shape}:1`}`;
}

export const KIND: Record<string, string> = {
  loras: "LoRA",
  models: "Model",
  shapes: "Shape",
  tags: "Tag",
  words: "Word",
};

/** A reference or learnt value as a person reads it. */
export const refName = (kind: string, id: string, models?: Model[]) =>
  kind === "models" ? modelName(models, id) : kind === "shapes" ? shapeName(id) : id;
/** A reference's name as a person reads it, LoRAs by their Library names. */
export function useRefName() {
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  return (kind: string, id: string) =>
    kind === "loras"
      ? loras.data?.find((l) => l.id === id)?.name || id
      : refName(kind, id, models.data);
}
export const sameRef = (a: TasteRef, b: TasteRef) => a.kind === b.kind && a.id === b.id;
