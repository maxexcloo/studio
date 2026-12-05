// The card's ⋯ menu: questions for Radiance chat about the card, More Like This and Variations for
// a single result, the reasons to pass the result shown, and for a pair or set the verdicts that
// judge every member at once.
import type { DreamCard } from "studio-web";

import { type Choice, mediaOf, PASS_REASONS } from "@/data/dream";
import { prompt } from "@/ui/feedback";
import type { Action } from "@/ui/types";

/** Questions the menu offers about the card on screen. */
const QUESTIONS = ["Why This Card?", "What Would Make It Better?"];

/** How many new seeds Variations queues. */
const VARIATIONS = 4;

export function cardMenu({
  ask,
  card,
  judgeAll,
  judgeShown,
  more,
  variations,
}: {
  ask: (question: string) => void;
  card: DreamCard;
  judgeAll: (choice: Choice, reason?: string) => void;
  judgeShown: (choice: Choice, reason?: string) => void;
  more: () => void;
  variations: (count: number) => void;
}): Action[] {
  const several = mediaOf(card).length > 1;
  const single: Action[] = several
    ? []
    : [
        { icon: "vary", key: "more", onPress: more, title: "More Like This" },
        ...(card.kind === "image"
          ? [
              {
                icon: "iterate" as const,
                key: "variations",
                onPress: () => variations(VARIATIONS),
                title: "Variations",
              },
            ]
          : []),
      ];
  const all: Action[] = several
    ? [
        { icon: "check", key: "keep-all", onPress: () => judgeAll("keep"), title: "Accept All" },
        { icon: "like", key: "like-all", onPress: () => judgeAll("like"), title: "Super Like All" },
        { icon: "pass", key: "pass-all", onPress: () => judgeAll("pass"), title: "Pass All" },
      ]
    : [];
  const questions: Action[] = [
    ...QUESTIONS.map((question) => ({
      icon: "ai" as const,
      key: question,
      onPress: () => ask(question),
      title: question,
    })),
    {
      icon: "ai",
      key: "ask",
      onPress: () =>
        void prompt({
          confirm: "Ask",
          placeholder: "Ask about this card",
          title: "Ask About This Card",
        }).then((question) => question?.trim() && ask(question.trim())),
      title: "Ask…",
    },
  ];
  return [
    ...questions,
    ...single,
    ...PASS_REASONS.map(([reason, title]) => ({
      icon: "pass" as const,
      key: reason,
      onPress: () => judgeShown("pass", reason),
      title,
    })),
    ...all,
  ];
}
