import { createMemo, createSignal, Show } from "solid-js";

import type { DreamCard, DreamFeedbackInput } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import { dreamComparison, useJudge, useWaitingComparisons } from "../../queries/compare";
import { isDecided } from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { modelName, useModels } from "../../queries/models";
import { Empty } from "../../ui/empty";
import { sidesOf } from "../compare/sides";
import { page } from "../shell/pages";
import { Deck, type DeckCard } from "./deck";
import { Details } from "./details";
import { useDeckMenus } from "./menus";
import { Note } from "./note";
import { feedback } from "./verdict";

/** Comparisons judged this session, newest last, so Undo works through them even on an empty deck. */
const [judged, setJudged] = createSignal<DreamCard[]>([]);
/** Comparisons Undo brought back, the latest first, which the deck deals on top until judged again. */
const [revived, setRevived] = createSignal<DreamCard[]>([]);
const without = (cards: DreamCard[], id: number) => cards.filter((c) => c.id !== id);

/**
 * Comparisons: Dream's cards with more than one result, dealt oldest first as Dream's deck with
 * their results side by side. Picking a winner is the verdict, or Dislike, Like or Accept answers
 * for them all; a verdict takes the card off at once and Undo brings it back.
 */
export function Comparisons() {
  const waiting = useWaitingComparisons(() => true);
  const judge = useJudge();
  const models = useModels();
  const projects = useProjects();
  const menus = useDeckMenus();
  const shown = createMemo(() => {
    const off = new Set(judged().map((c) => c.id));
    const list = waiting.isSuccess ? (waiting.data ?? []) : [];
    const back = revived()
      .filter((c) => !off.has(c.id))
      .map((c) => list.find((w) => w.id === c.id) ?? c);
    return [...back, ...list.filter((c) => !off.has(c.id) && !back.some((b) => b.id === c.id))];
  });
  const projectOf = (id?: number) => projects.data.find((p) => p.id === id);
  const deckCard = (c: DreamCard): DeckCard => {
    const sides = sidesOf(dreamComparison(c), (id) => modelName(models.data, id)).flatMap((s) =>
      s.media
        ? [{ label: s.label, model: modelName(models.data, s.variant.model), media: s.media }]
        : [],
    );
    return {
      id: c.id,
      kind: c.kind,
      prompt: c.prompt,
      caption: [c.question || "Which Is Better?", projectOf(c.projectId)?.name]
        .filter(Boolean)
        .join(" · "),
      media: sides[0]?.media,
      sides,
    };
  };
  const deck = createMemo(() => shown().map(deckCard));
  const find = (card: DeckCard) => shown().find((c) => c.id === card.id);

  const send = (card: DeckCard, body: DreamFeedbackInput) => {
    const c = find(card);
    if (!c) return;
    setJudged((j) => [...j, c]);
    setRevived((r) => without(r, c.id));
    judge.verdict(c.id, body).catch((error: unknown) => {
      setJudged((j) => without(j, c.id));
      // Decided elsewhere already, it stays off with nothing to undo.
      if (isDecided(error)) return;
      setRevived((r) => [c, ...without(r, c.id)]);
      reportError(error);
    });
  };
  const undo = () => {
    const c = judged().at(-1);
    if (!c) return;
    setJudged((j) => j.slice(0, -1));
    setRevived((r) => [c, ...without(r, c.id)]);
    judge.undo(c.id).catch((error: unknown) => {
      setRevived((r) => without(r, c.id));
      setJudged((j) => [...j, c]);
      reportError(error);
    });
  };

  return (
    <Show when={waiting.isSuccess}>
      <Deck
        cards={deck()}
        empty={
          <Empty>
            <Note title="No Comparisons Waiting">Cards with more than one result wait here.</Note>
          </Empty>
        }
        active={page() === "dream"}
        canUndo={judged().length > 0}
        onUndo={undo}
        onJudge={(card, verdict, { liked, reason }) => send(card, feedback(verdict, liked, reason))}
        onPick={(card, winner) => send(card, { action: "winner", winnerId: winner.id })}
        menus={(card, media) => {
          const c = find(card);
          return c && menus(c, media);
        }}
        details={(p) => (
          <Show when={find(p.card)}>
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
      />
    </Show>
  );
}
