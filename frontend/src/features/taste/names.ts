import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { useFamilyName, useModelNameOrId } from "../../queries/models";
import { useTaste } from "../../queries/taste";
import { ROLES } from "../library/fields";

/** The shapes Likes and Dislikes offer, stored by ID, with an aspect to outline each. */
export const SHAPES = [
  { id: "square", name: "Square", aspect: "1:1" },
  { id: "landscape", name: "Landscape", aspect: "3:2" },
  { id: "portrait", name: "Portrait", aspect: "2:3" },
];

/** The broad traits Likes and Dislikes offer, in pairs of opposites A–Z, stored by ID. */
export const TRAITS = [
  { id: "censored", name: "Censored", opposite: "uncensored" },
  { id: "uncensored", name: "Uncensored", opposite: "censored" },
  { id: "cloud", name: "Cloud", opposite: "local" },
  { id: "local", name: "Local", opposite: "cloud" },
  { id: "fast", name: "Fast", opposite: "slow" },
  { id: "slow", name: "Slow", opposite: "fast" },
  { id: "loras", name: "With LoRAs", opposite: "no-loras" },
  { id: "no-loras", name: "Without LoRAs", opposite: "loras" },
];

export const KIND: Record<string, string> = {
  families: "Family",
  loras: "LoRA",
  models: "Model",
  resolutions: "Resolution",
  roles: "Role",
  shapes: "Shape",
  tags: "Tag",
  traits: "Trait",
  words: "Word",
};

/** A reference's or learnt value's name as a person reads it, each kind by what names it elsewhere. */
export function useRefName() {
  const modelName = useModelNameOrId();
  const familyName = useFamilyName();
  const loras = useLibraryItems(() => "loras");
  const taste = useTaste();
  return (kind: string, id: string) =>
    (kind === "families"
      ? familyName(id)
      : kind === "loras"
        ? loras.data?.find((l) => l.id === id)?.name
        : kind === "models"
          ? modelName(id)
          : kind === "resolutions"
            ? taste.data?.resolutions?.find((r) => r.id === id)?.name
            : kind === "roles"
              ? ROLES.find((r) => r.value === id)?.label
              : [...SHAPES, ...TRAITS].find((s) => s.id === id)?.name) || id;
}
export const sameRef = (a: TasteRef, b: TasteRef) => a.kind === b.kind && a.id === b.id;
