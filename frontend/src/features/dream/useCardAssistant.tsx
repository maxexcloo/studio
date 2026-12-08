import { useState } from "react";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { CustomDialog } from "../generation/CustomDialog";
import type { DeckCard } from "./deck";
import { DeckAssistant } from "./DeckActions";
import { DreamAsk } from "./DreamAsk";
import { variationCount } from "./useJudgements";

/** Questions the AI menu asks about the card on top. */
const questions = ["Why This Card?", "What Would Make It Better?"];

/**
 * The top card's AI control: the gallery's Edit and Recreate for the result shown, then questions
 * about a Dream card, and for a single result More Like This and Variations, which keep it, as
 * taking it to the composer does.
 */
export function useCardAssistant(
  card: DeckCard | undefined,
  side: number,
  act: (action: "keep" | "more" | "variations") => void,
) {
  const [asking, setAsking] = useState<{ key: string; question: string }>();
  const [custom, setCustom] = useState<string>();
  const dream = card?.card;
  const single = card?.kind === "dream";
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
      ]
    : [];
  const item = card?.members[side]?.media;
  return {
    control: item && (
      <DeckAssistant
        key={item.id}
        item={item}
        dream={actions}
        onLeave={card.kind === "set" ? undefined : () => act("keep")}
      />
    ),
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
