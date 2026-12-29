import type { TasteRef } from "../../api/types.gen";
import { ROLES } from "../../app/library-data";
import { useLibraryItems } from "../../queries/library";
import { makes, useModelNameOrId, useModels } from "../../queries/models";
import { useTaste } from "../../queries/taste";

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
  { id: "slow", name: "Quality", opposite: "fast" },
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
  themes: "Theme",
  traits: "Trait",
  words: "Word",
};

/**
 * The families of the models that make images or videos, by key, each named as its models show it;
 * families that share a name add what they make, such as "MiniMax H3 (Videos)".
 */
export function useFamilies() {
  const models = useModels();
  return () => {
    const made = (models.data ?? []).filter(
      (m) => m.family && (makes(m, "image") || makes(m, "video")),
    );
    const names = new Map(made.map((m) => [m.family!, m.familyName ?? m.family!]));
    const shared = (name: string) => [...names.values()].filter((n) => n === name).length > 1;
    return [...names].map(([id, name]) => ({
      id,
      name: shared(name)
        ? `${name} (${made.find((m) => m.family === id)!.capabilities.kind === "video" ? "Videos" : "Images"})`
        : name,
    }));
  };
}

/** A reference's or learnt value's name as a person reads it, each kind by what names it elsewhere. */
export function useRefName() {
  const modelName = useModelNameOrId();
  const families = useFamilies();
  const loras = useLibraryItems(() => "loras");
  const taste = useTaste();
  return (kind: string, id: string) =>
    (kind === "families"
      ? families().find((f) => f.id === id)?.name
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
/** The server keeps one ref per kind and name whatever its case, so `Cat` replaces `cat`. */
export const sameRef = (a: TasteRef, b: TasteRef) =>
  a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();
