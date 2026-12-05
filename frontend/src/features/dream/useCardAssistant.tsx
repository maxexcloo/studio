import { useState } from "react";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { comparisonDraft } from "../compare/compareDraft";
import { useAccess } from "../generation/composer/access";
import { CustomDialog } from "../generation/CustomDialog";
import { useStageDraft } from "../generation/openComposer";
import type { DeckCard } from "./deck";
import { DeckAssistant } from "./DeckActions";
import { DreamAsk } from "./DreamAsk";
import { variationCount } from "./useJudgements";

/** Questions the AI menu asks about the card on top. */
const questions = ["Why This Card?", "What Would Make It Better?"];

/**
 * The top card's AI control: the gallery's Edit and Recreate for the result shown, then questions
 * about a Dream card, for a single result More Like This and Variations, which keep it, and for
 * a comparison of images Edit Comparison, which stages its sides in the composer.
 */
export function useCardAssistant(
  card: DeckCard | undefined,
  side: number,
  act: (action: "more" | "variations") => void,
) {
  const [asking, setAsking] = useState<{ key: string; question: string }>();
  const [custom, setCustom] = useState<string>();
  const dream = card?.card;
  const single = card?.kind === "dream";
  const compare = useAccess().compare;
  const stage = useStageDraft();
  const sides = card?.kind === "pair" ? card.members.map(({ media }) => media) : [];
  const comparable = compare && sides.length > 1 && sides.every((each) => each.kind === "image");
  const actions: Action[] = dream
    ? [
        ...questions.map((question) => ({
          id: `ask:${question}`,
          label: question,
          icon: icons.assistant,
          onClick: () => setAsking({ key: card.key, question }),
        })),
        {
          id: "ask",
          label: "Ask…",
          icon: icons.custom,
          onClick: () => setCustom(""),
        },
        ...(single
          ? [
              {
                id: "more-like-this",
                label: "More Like This",
                icon: icons.moreLikeThis,
                onClick: () => act("more"),
              },
            ]
          : []),
        ...(single && dream.kind === "image"
          ? [
              {
                id: "variations",
                label: `${variationCount} Variations`,
                icon: icons.recreate,
                onClick: () => act("variations"),
              },
            ]
          : []),
        ...(comparable
          ? [
              {
                id: "edit-comparison",
                label: "Edit Comparison",
                icon: icons.compare,
                onClick: () =>
                  stage(
                    comparisonDraft({
                      prompt: sides[0]!.prompt,
                      variants: sides.map((each) => ({
                        kind: each.kind,
                        model: each.model,
                        settings: { ...(each.params as object), prompt: each.prompt },
                      })),
                    }),
                  ),
              },
            ]
          : []),
      ]
    : [];
  const item = card?.members[side]?.media;
  return {
    control: item && <DeckAssistant key={item.id} item={item} dream={actions} />,
    dialogs: dream && (
      <>
        {asking?.key === card.key && (
          <DreamAsk card={dream} question={asking.question} onClose={() => setAsking(undefined)} />
        )}
        <CustomDialog
          opened={custom !== undefined}
          title="Ask About This Card"
          action="Ask"
          label="Question"
          placeholder="Ask about this card"
          draft={{ value: custom ?? "", onChange: setCustom }}
          onClose={() => setCustom(undefined)}
          onSend={(question) => setAsking({ key: card.key, question })}
        />
      </>
    ),
  };
}
