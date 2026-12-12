import { createEffect, Show } from "solid-js";

import type { DreamCard } from "../../api/types.gen";
import { mediaOf, prefetchCards, useCards, useVerdict } from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { useModels } from "../../queries/models";
import { page } from "../shell/pages";
import { AskSheet } from "./ask";
import { captionOf } from "./card";
import { Deck, type DeckCard } from "./deck";
import { DeckEmpty } from "./deck-empty";
import { useUndoLast } from "./deck-head";
import { Details } from "./details";
import { dropJudged, lastJudged, prefs, pushJudged, revive } from "./state";
import { feedback } from "./verdict";

/** Dream's deck: its ready cards, judged into Dream's feedback. */
export function DreamDeck() {
  const cards = useCards(() => prefs.kind);
  const models = useModels();
  const projects = useProjects();
  const verdict = useVerdict(dropJudged);
  const undo = useUndoLast();
  const projectOf = (id?: number) => projects.data.find((p) => p.id === id);
  const deckCard = (c: DreamCard): DeckCard => ({
    id: c.id,
    kind: c.kind,
    prompt: c.prompt,
    caption: captionOf(c, models.data, projectOf(c.projectId)?.name),
    media: mediaOf(c),
    parent: c.parent,
  });
  createEffect(() => cards.data.slice(1, 7), prefetchCards);
  return (
    <Show when={cards.data}>
      <Deck
        cards={cards.isSuccess ? cards.data.map(deckCard) : []}
        empty={<DeckEmpty />}
        active={page() === "dream"}
        canUndo={!!lastJudged(prefs.kind)}
        onUndo={undo}
        revive={revive}
        onJudge={(card, action, { focus, marks, reason }) => {
          const dream = cards.data.find((c) => c.id === card.id);
          if (!dream) return;
          verdict({
            card: dream,
            verdict: feedback(
              card.media.map((m) => m.id),
              action,
              focus,
              marks,
              reason,
            ),
          });
          pushJudged({ card: dream, focus, marks });
        }}
        details={(p) => (
          <Show when={cards.data.find((c) => c.id === p.card.id)}>
            {(c) => (
              <Details
                open={p.open}
                onOpenChange={p.onOpenChange}
                card={c()}
                media={p.media}
                project={projectOf(c().projectId)}
                onReport={p.onReport}
              />
            )}
          </Show>
        )}
      >
        <AskSheet />
      </Deck>
    </Show>
  );
}
