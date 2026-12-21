import type { TasteRef } from "../../api/types.gen";
import { TIERS } from "../composer/profile";
import { useLibraryItems } from "../../queries/library";
import { modelName, useModels, type Model } from "../../queries/models";

/** The shapes Likes and Dislikes offer, stored by ID, with an aspect to outline each. */
export const SHAPES = [
  { id: "square", name: "Square", aspect: "1:1" },
  { id: "landscape", name: "Landscape", aspect: "3:2" },
  { id: "portrait", name: "Portrait", aspect: "2:3" },
];

/** The resolutions Likes and Dislikes offer, the composer's tiers, stored by their lowercased names. */
export const RESOLUTIONS = (["image", "video"] as const).flatMap((kind) =>
  TIERS[kind].map((t) => ({ id: t.name.toLowerCase(), name: t.name, kind })),
);

/** The broad traits Likes and Dislikes offer, in pairs of opposites, stored by ID. */
export const TRAITS = [
  { id: "loras", name: "With LoRAs", opposite: "no-loras" },
  { id: "no-loras", name: "Without LoRAs", opposite: "loras" },
  { id: "local", name: "Local", opposite: "cloud" },
  { id: "cloud", name: "Cloud", opposite: "local" },
];

export const KIND: Record<string, string> = {
  loras: "LoRA",
  models: "Model",
  resolutions: "Resolution",
  shapes: "Shape",
  tags: "Tag",
  traits: "Trait",
  words: "Word",
};

/** A reference or learnt value as a person reads it. */
export const refName = (kind: string, id: string, models?: Model[]) =>
  kind === "models"
    ? modelName(models, id)
    : kind === "shapes" || kind === "resolutions" || kind === "traits"
      ? ([...SHAPES, ...RESOLUTIONS, ...TRAITS].find((s) => s.id === id)
          ?.name ?? id)
      : id;
/** A reference's name as a person reads it, LoRAs by their Library names. */
export function useRefName() {
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  return (kind: string, id: string) =>
    kind === "loras"
      ? loras.data?.find((l) => l.id === id)?.name || id
      : refName(kind, id, models.data);
}
export const sameRef = (a: TasteRef, b: TasteRef) =>
  a.kind === b.kind && a.id === b.id;
