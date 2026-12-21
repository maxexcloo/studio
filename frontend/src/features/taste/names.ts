import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { modelName, useModels, type Model } from "../../queries/models";

/** The shapes Likes and Dislikes offer, stored by ID, with an aspect to outline each. */
export const SHAPES = [
  { id: "square", name: "Square", aspect: "1:1" },
  { id: "landscape", name: "Landscape", aspect: "3:2" },
  { id: "portrait", name: "Portrait", aspect: "2:3" },
];

export const KIND: Record<string, string> = {
  loras: "LoRA",
  models: "Model",
  shapes: "Shape",
  tags: "Tag",
  words: "Word",
};

/** A reference or learnt value as a person reads it. */
export const refName = (kind: string, id: string, models?: Model[]) =>
  kind === "models" ? modelName(models, id) : kind === "shapes" ? (SHAPES.find((s) => s.id === id)?.name ?? id) : id;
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
