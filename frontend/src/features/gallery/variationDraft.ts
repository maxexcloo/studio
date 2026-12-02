import { characterLead } from "../../../../shared/characters.ts";
import { maxPromptCharacters } from "../../../../shared/queue.ts";
import type { Change, VariationDirection } from "../../../../shared/suggestions";
import type { MediaItem, Profile } from "../../types";
import type { CharacterCard } from "../characters/queries";
import type { Draft, Variant } from "../generation/GenerationProvider";
import { referencePatch } from "../generation/payload.ts";

export const directionLabels: Record<VariationDirection, string> = {
  light: "Light",
  outfit: "Outfit",
  pose: "Pose",
  scene: "Scene",
  style: "Style",
};

// The directions a Style reference would hold back, so their variations leave it out.
const styleDirections = new Set<VariationDirection>(["light", "outfit", "style"]);
/** Retain each saved character's lead wording and images, freeing each direction's guide. */
export function variationVariants(
  draft: Draft,
  profile: Profile | undefined,
  seed: string | number | undefined,
  item: Pick<MediaItem, "resultSet">,
  cards: CharacterCard[],
  changes: Change[],
): Variant[] {
  const source = draft.input;
  const original = source.prompt.replace(/\s+/g, " ").trim();
  const linkedId = item.resultSet?.character?.id;
  const linked = cards.filter(
    (card) =>
      card.id === linkedId ||
      draft.references.some((asset) => card.references.some(({ id }) => id === asset.id)),
  );
  const lockedIds = new Set(linked.flatMap((card) => card.references.map(({ id }) => id)));
  const leads = linked
    .map((card) => characterLead(card.description))
    .filter((lead) => original.includes(lead));
  const variants = changes.map((change) => {
    const direction = change.request as VariationDirection;
    const prompt = leads.reduceRight(
      (text, lead) => (text.includes(lead) ? text : `${lead} ${text}`),
      change.prompt,
    );
    const references = draft.references.filter((asset) => {
      const slot = profile?.mediaInputs?.find(({ id }) => id === asset.slot);
      return (
        lockedIds.has(asset.id) ||
        slot?.required ||
        slot?.role !== "style" ||
        !styleDirections.has(direction)
      );
    });
    return {
      references,
      label: `${directionLabels[direction]} · ${change.label}`,
      input: {
        ...source,
        ...referencePatch(source, draft.references, references, profile),
        count: 1,
        seed: seed ?? "",
        prompt,
        inpaint: undefined,
      },
    };
  });
  const prompts = variants.map(({ input }) => input.prompt);
  if (
    prompts.some((prompt) => prompt === original || prompt.length > maxPromptCharacters) ||
    new Set(prompts).size !== prompts.length
  ) {
    throw new Error("The prompts could not be varied while keeping the character. Try again.");
  }
  return variants;
}
