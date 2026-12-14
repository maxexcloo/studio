import { createMemo, createSignal } from "solid-js";

import type { DreamCard, DreamFeedbackInput } from "../../api/types.gen";
import { dreamComparison } from "../../queries/compare";
import { useProjects } from "../../queries/dream-projects";
import { modelName, useModels } from "../../queries/models";
import { sidesOf } from "../compare/sides";
import { Deck, type DeckCard, type Judged } from "./deck";
import { Details } from "./details";
import { useDeckMenus } from "./menus";
import type { Verdict } from "./verdict";

/** A result's own verdict: Too Similar and Glitch only discard it, as they do a whole card. */
const member = (verdict: Verdict, { liked, reason }: Judged) =>
  verdict === "dislike"
    ? reason === "similar" || reason === "glitch"
      ? "pass"
      : "dislike"
    : verdict === "like" || liked
      ? "like"
      : "keep";

/**
 * A Dream comparison dealt as a deck: each result in turn gets Dislike, Like or Accept, and once
 * the last is judged the card's verdict is those answers together. Undo steps back one result.
 */
export function ComparisonDeck(props: {
  card: DreamCard;
  send: (body: DreamFeedbackInput, done: string) => void;
}) {
  const models = useModels();
  const projects = useProjects();
  const menus = useDeckMenus();
  const sides = createMemo(() =>
    sidesOf(dreamComparison(props.card), (id) => modelName(models.data, id)).filter((s) => s.media),
  );
  const [judged, setJudged] = createSignal<{ id: number; choice: string }[]>([]);
  const cards = createMemo(() =>
    sides().flatMap((s, i): DeckCard[] =>
      judged().some((j) => j.id === s.media!.id)
        ? []
        : [
            {
              id: s.media!.id,
              kind: props.card.kind,
              prompt: props.card.prompt,
              caption: `${s.label} · ${i + 1} of ${sides().length}`,
              media: s.media,
            },
          ],
    ),
  );
  const project = () => projects.data.find((p) => p.id === props.card.projectId);
  return (
    <Deck
      cards={cards()}
      empty={null}
      active
      canUndo={judged().length > 0}
      onUndo={() => setJudged((j) => j.slice(0, -1))}
      onJudge={(card, verdict, how) => {
        const all = [...judged(), { id: card.id, choice: member(verdict, how) }];
        setJudged(all);
        if (all.length < sides().length) return;
        props.send(
          { action: "members", members: Object.fromEntries(all.map((j) => [j.id, j.choice])) },
          "Judged Comparison",
        );
      }}
      menus={(_, media) => menus(props.card, media)}
      details={(p) => (
        <Details
          open={p.open}
          onOpenChange={p.onOpenChange}
          card={props.card}
          media={p.media}
          project={project()}
          onReport={p.onReport}
        />
      )}
    />
  );
}
