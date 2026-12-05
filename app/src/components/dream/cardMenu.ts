// The card's ⋯ menu: questions for Radiance chat about the card, its details and notes, More Like
// This and Variations for a single result, a pass with its reason for the result shown, and for a pair or set the verdicts
// that judge every member at once.
import type { DreamCard } from "studio-web";

import { type Choice, mediaOf, PASS_REASONS } from "@/data/dream";
import { prompt } from "@/ui/feedback";
import type { Action } from "@/ui/types";

/** Questions the menu offers about the card on screen. */
const QUESTIONS = ["Why This Card?", "What Would Make It Better?"];

/** How many new seeds Variations can queue. */
const VARIATIONS = [1, 2, 4];

export function cardMenu({
  ask,
  card,
  details,
  judgeAll,
  judgeShown,
  more,
  variations,
  writeNotes,
}: {
  ask: (question: string) => void;
  card: DreamCard;
  details: () => void;
  judgeAll: (choice: Choice, reason?: string) => void;
  judgeShown: (choice: Choice, reason?: string) => void;
  more: () => void;
  variations: (count: number) => void;
  writeNotes: (text: string) => void;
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
                menu: VARIATIONS.map((count) => ({
                  key: String(count),
                  onPress: () => variations(count),
                  title: count === 1 ? "1 Variation" : `${count} Variations`,
                })),
                onPress: () => undefined,
                title: "Variations",
              },
            ]
          : []),
      ];
  const all: Action[] = several
    ? [
        { icon: "check", key: "keep-all", onPress: () => judgeAll("keep"), title: "Accept All" },
        { icon: "like", key: "like-all", onPress: () => judgeAll("like"), title: "Like All" },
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
  const about: Action[] = [
    { icon: "details", key: "details", onPress: details, title: "Details" },
    {
      icon: "edit",
      key: "notes",
      onPress: () =>
        void prompt({
          confirm: "Save",
          placeholder: "What to remember about this card",
          title: "Card Notes",
          value: card.notes ?? "",
        }).then((text) => text !== null && writeNotes(text.trim())),
      title: card.notes ? "Edit Notes…" : "Add Notes…",
    },
  ];
  return [
    ...questions,
    ...about,
    ...single,
    {
      icon: "pass",
      key: "reason",
      menu: PASS_REASONS.map(([reason, title]) => ({
        key: reason,
        onPress: () => judgeShown("pass", reason),
        title,
      })),
      onPress: () => undefined,
      title: "Pass Because",
    },
    ...all,
  ];
}
