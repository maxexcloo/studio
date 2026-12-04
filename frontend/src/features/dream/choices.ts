import type { LucideIcon } from "lucide-react";

import { letter } from "../../../../shared/compare";
import type { Action, ActionGroups } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import type { ViewerActions } from "../gallery/MediaViewerActions";
import type { DeckCard, PairDeckCard } from "./deck";
import { type PairAnswer, comparisonVotes } from "./queries";

export type Verdict = "discard" | "keep" | "variations" | "like" | "refine" | "more";
export type ComparisonViewerChoice = PairAnswer | "keep" | "like";

interface ViewerChoice {
  choice: Verdict | PairAnswer;
  /** The viewer's action id, which its keyboard shortcuts find (E Edit, F Like). */
  id: string;
  label: string;
  icon: LucideIcon;
  /** A single card's verdicts: Pass, Like and Accept. */
  main?: boolean;
  primary?: boolean;
}

/**
 * A viewer's verdict labels: Pass dislikes it (Deny All on a set, Dislike when
 * rating the gallery), Accept keeps it unrated and Like accepts and rates it.
 */
function verdictLabels(card: DeckCard) {
  return {
    discard: card.kind === "library" ? "Dislike" : card.kind === "set" ? "Deny All" : "Pass",
    like: "Like",
    keep: "Accept",
  };
}

function viewerChoiceGroups(card: DeckCard, singleImageComparison = false): ViewerChoice[][] {
  if (card.kind === "pair" && !singleImageComparison)
    return [
      [
        { choice: "neither", id: "neither", label: "Pass", icon: icons.passAll },
        ...comparisonVotes.slice(0, card.items.length).map((choice, index) => ({
          choice,
          id: choice,
          label: letter(index),
          icon: icons.winner,
        })),
        { choice: "both", id: "both", label: "Accept", icon: icons.keepAll },
      ],
    ];
  const labels = verdictLabels(card);
  const ratings: ViewerChoice[] = [
    { choice: "discard", id: "discard", label: labels.discard, icon: icons.dislike, main: true },
    { choice: "like", id: "like", label: labels.like, icon: icons.like, main: true },
    { choice: "keep", id: "keep", label: labels.keep, icon: icons.keep, main: true, primary: true },
  ];
  // An image comparison in fullscreen judges the image shown, between Pass and Accept for every
  // side at the edges.
  if (card.kind === "pair") {
    const every = card.items.length > 2 ? "All" : "Both";
    return [
      [
        { choice: "neither", id: "neither", label: `Pass ${every}`, icon: icons.passAll },
        ...ratings,
        { choice: "both", id: "both", label: `Accept ${every}`, icon: icons.keepAll },
      ],
    ];
  }
  if (card.kind !== "dream" || card.item.type !== "image") return [ratings];
  return [
    [{ choice: "refine", id: "edit", label: "Edit", icon: icons.edit }],
    [
      { choice: "variations", id: "variations", label: "Variations", icon: icons.recreate },
      { choice: "more", id: "more-like-this", label: "More Like This", icon: icons.moreLikeThis },
    ],
    ratings,
  ];
}

/** A choice as a bar action; `emphasis` sets the ratings apart, Accept filled. */
const action =
  (act: (choice: ViewerChoice["choice"]) => void, emphasis = false) =>
  (choice: ViewerChoice): Action => ({
    id: choice.id,
    label: choice.label,
    icon: choice.icon,
    emphasis: emphasis && choice.main ? (choice.primary ? "filled" : "default") : undefined,
    onClick: () => act(choice.choice),
  });

export function comparisonViewerChoices(
  card: PairDeckCard,
  act: (choice: ComparisonViewerChoice) => void,
  pending: boolean,
): ViewerActions {
  const choose = action((choice) => act(choice as ComparisonViewerChoice), true);
  const groups = viewerChoiceGroups(card, card.items[0].type === "image").map((choices) =>
    choices
      .filter(({ id }) => id !== "discard")
      .map((choice) => ({ ...choose(choice), disabled: pending })),
  );
  return {
    label: "Dream Actions",
    groups,
    labelled: groups.flat().map(({ id }) => id),
  };
}

/**
 * A result's choices as the viewer's action groups, on one row in the item bar's order: Animate and
 * Edit, then Recreate ▾ holding More Like This and Variations, then the ratings, Accept the filled
 * one.
 */
export function viewerChoices(
  card: DeckCard,
  act: (choice: Verdict) => void,
  pending: boolean,
  animate: Action | null,
): ViewerActions {
  const all = viewerChoiceGroups(card).flatMap((group) =>
    group.map(action((choice) => act(choice as Verdict), true)),
  );
  const pick = (...ids: string[]) => ids.flatMap((id) => all.filter((choice) => choice.id === id));
  const dream = pick("more-like-this", "variations");
  const groups: ActionGroups = [
    [
      ...(animate ? [animate] : []),
      ...pick("edit").map((action) => ({ ...action, disabled: pending })),
      ...(dream.length
        ? [{ id: "recreate", label: "Recreate", icon: icons.recreate, menu: [dream] }]
        : []),
    ],
    pick("discard", "like", "keep"),
  ];
  return {
    label: "Dream Actions",
    groups,
    labelled: ["animate", "edit", "recreate", "discard", "like", "keep"],
  };
}
