import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { optimistic } from "../../queries/client";
import { useReviewJudge, type ReviewAction } from "../../queries/dream";
import { useModels, modelName } from "../../queries/models";
import { holdSwipes, page } from "../shell/pages";
import { Deck, type DeckCard } from "./deck";

const ACTIONS = { accept: "skip", dislike: "dislike", like: "like" } as const;

/**
 * Gallery Review: the gallery's unrated, unreviewed results dealt through the Dream deck. Like and
 * Dislike rate an item as the gallery does; Skip leaves it unrated, marked reviewed.
 */
export function Review(props: {
  items: StoreMedia[];
  empty: JSX.Element;
  /** The gallery page this review sits on, which the deck's keys wait for. */
  page: "images" | "videos";
  onLow?: () => void;
}) {
  holdSwipes(untrack(() => props.page));
  const models = useModels();
  const deckCard = (m: StoreMedia): DeckCard => ({
    id: m.id,
    kind: m.kind,
    prompt: m.prompt,
    caption: modelName(models.data, m.model),
    media: [m],
  });
  const [done, setDone] = createSignal<{ id: number; action: ReviewAction }[]>([]);
  const judge = optimistic(
    useReviewJudge((id, action, undo) =>
      setDone((d) => (undo ? [...d, { id, action }] : d.filter((x) => x.id !== id))),
    ),
    ({ id, action, undo }) =>
      setDone((d) => (undo ? d.filter((x) => x.id !== id) : [...d, { id, action }])),
  );
  const left = () => props.items.filter((m) => !done().some((d) => d.id === m.id));
  createEffect(
    () => left().length,
    (n) => {
      if (n < 6) props.onLow?.();
    },
  );
  return (
    <Deck
      review
      cards={left().map(deckCard)}
      empty={props.empty}
      active={page() === props.page}
      canUndo={done().length > 0}
      onJudge={(card, verdict) => {
        judge({ id: card.id, action: ACTIONS[verdict] });
      }}
      onUndo={() => {
        const last = done().at(-1);
        if (!last) return;
        judge({ ...last, undo: true });
      }}
    />
  );
}
