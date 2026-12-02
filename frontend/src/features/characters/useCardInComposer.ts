import { profileForRun } from "../../../../shared/profiles.ts";
import {
  type Draft,
  defaultProfile,
  draftForProfile,
  useGeneration,
} from "../generation/GenerationProvider";
import { useOpenComposer } from "../generation/openComposer";
import { isProfile, referenceDetails, referencePatch } from "../generation/payload";
import { orderedReferences } from "../generation/references";
import { promptCardApplied, rememberCard, withPromptCard } from "./cardParts";
import { characterEditor } from "./CharacterChoices";
import { useCharacterPlacement } from "./CharacterPlacement";
import {
  type CharacterCard,
  type PromptCard,
  type PromptCardKind,
  characterApplied,
} from "./queries";

/**
 * Library's Use in Composer: stages a card in the image composer's draft as picking it in the
 * References sheet does, then opens the composer. A card already in the draft stays as it is.
 */
export function useCardInComposer() {
  const { changeKind, draftForKind, setDraft, profiles, models } = useGeneration();
  const placement = useCharacterPlacement();
  const openComposer = useOpenComposer();
  function stage(update: (draft: Draft) => Draft) {
    changeKind("image");
    setDraft(update);
    openComposer("image");
  }
  return {
    dialog: placement.dialog,
    character(card: CharacterCard, review = false) {
      const draft = draftForKind("image");
      const selected = draft.input.profileId
        ? profiles.find((profile) => isProfile(profile, draft.input.profileId))
        : defaultProfile(models.data, "image");
      const profile = profileForRun(selected, true);
      const prompt = String(draft.input.prompt || "");
      const parts = draft.input.cardParts;
      const references = orderedReferences(
        referenceDetails(draft.references, draft.input, profile),
        profile,
      );
      if (!review && characterApplied(card, references, prompt, parts)) {
        openComposer("image");
        return;
      }
      placement.choose(
        {
          card,
          context: {
            references,
            prompt,
            parts,
            profile,
            editor: characterEditor(profile, models.data),
          },
          apply: (next) =>
            stage((previous) =>
              next.profile
                ? draftForProfile(previous, next.profile, next)
                : {
                    ...previous,
                    references: next.references,
                    input: {
                      ...previous.input,
                      prompt: next.prompt,
                      cardParts: next.cardParts,
                      ...referencePatch(
                        previous.input,
                        previous.references,
                        next.references,
                        profile,
                      ),
                    },
                  },
            ),
        },
        review,
      );
    },
    promptCard(kind: PromptCardKind, card: PromptCard) {
      stage((draft) => {
        const prompt = String(draft.input.prompt || "");
        if (promptCardApplied(kind, card, prompt, draft.input.cardParts)) return draft;
        const next = withPromptCard(kind, card, prompt, draft.input.cardParts);
        return {
          ...draft,
          input: {
            ...draft.input,
            prompt: next,
            cardParts: rememberCard(draft.input.cardParts, kind, card, prompt, next),
          },
        };
      });
    },
  };
}
