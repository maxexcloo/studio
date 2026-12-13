import { createEffect, createMemo, Show } from "solid-js";

import type { DreamCard } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import { isDecided, mediaOf, prefetchCards, sendVerdict, useCards } from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { useQueueJobs } from "../../queries/jobs";
import { useMarks } from "../../queries/media";
import { useModels } from "../../queries/models";
import { page } from "../shell/pages";
import { AskSheet } from "./ask";
import { captionOf } from "./card";
import { deal } from "./deal";
import { Deck, type DeckCard } from "./deck";
import { DeckEmpty } from "./deck-empty";
import { undoLast } from "./deck-head";
import { DEPTH } from "./deck-stack";
import { Details } from "./details";
import { useDeckMenus } from "./menus";
import {
  bringBack,
  dropJudged,
  isOff,
  lastJudged,
  letGo,
  prefs,
  pushJudged,
  revive,
  revivedOf,
  takeOff,
} from "./state";
import { feedback } from "./verdict";

/**
 * Dream's deck: its ready cards, judged into Dream's feedback. A verdict takes its card off at once
 * and goes to Studio behind it; the card comes back if Studio refuses.
 */
export function DreamDeck() {
  const cards = useCards(() => prefs.kind);
  // The cards on screen, which keep their places as others arrive.
  let showing: number[] = [];
  const shown = createMemo(() => {
    const dealt = deal(cards.isSuccess ? cards.data : [], revivedOf(prefs.kind), showing).filter(
      (c) => !isOff(c.id),
    );
    showing = dealt.slice(0, DEPTH).map((c) => c.id);
    return dealt;
  });
  const models = useModels();
  const projects = useProjects();
  const menus = useDeckMenus();
  const marks = useMarks();
  const queue = useQueueJobs();
  const sent = new Set<number>();
  // A new version of the shown card is on its way, so judging waits for it.
  const making = (card?: DreamCard) =>
    !!card &&
    (queue.isSuccess ? (queue.data ?? []) : []).some(
      (j) =>
        (j.status === "queued" || j.status === "running") &&
        mediaOf(card).some((m) => m.id === j.parentId),
    );
  const projectOf = (id?: number) => projects.data.find((p) => p.id === id);
  const deckCard = (c: DreamCard): DeckCard => ({
    id: c.id,
    kind: c.kind,
    prompt: c.prompt,
    caption: captionOf(c, models.data, projectOf(c.projectId)?.name),
    media: mediaOf(c),
    parent: c.parent,
  });
  const deck = createMemo(() => shown().map(deckCard));
  createEffect(() => shown().slice(1, 7), prefetchCards);
  return (
    <Show when={cards.data}>
      <Deck
        cards={deck()}
        empty={<DeckEmpty />}
        hold={making(shown()[0])}
        menus={(card, media) => {
          const dream = shown().find((c) => c.id === card.id);
          return dream && menus(dream, media);
        }}
        onShown={(m) => {
          if (m.viewedAt || sent.has(m.id)) return;
          sent.add(m.id);
          void marks.mutate({ id: m.id, marks: { viewed: true } });
        }}
        active={page() === "dream"}
        canUndo={!!lastJudged(prefs.kind)}
        onUndo={undoLast}
        revive={revive}
        onJudge={(card, action, { focus, marks, reason }) => {
          const dream = shown().find((c) => c.id === card.id);
          if (!dream) return;
          takeOff(dream.id, true);
          letGo(dream.id);
          pushJudged({ card: dream, focus, marks });
          const ids = card.media.map((m) => m.id);
          sendVerdict(dream, feedback(ids, action, focus, marks, reason)).catch(
            (error: unknown) => {
              // Decided elsewhere already, it stays off with nothing to undo.
              if (!isDecided(error)) {
                bringBack(dream);
                takeOff(dream.id, false);
                reportError(error);
              }
              dropJudged(dream);
            },
          );
        }}
        details={(p) => (
          <Show when={shown().find((c) => c.id === p.card.id)}>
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
