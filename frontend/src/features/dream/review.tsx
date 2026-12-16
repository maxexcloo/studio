import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import { isDecided, sendReview, type ReviewAction } from "../../queries/dream";
import { useModels, modelName } from "../../queries/models";
import { holdSwipes, page } from "../shell/pages";
import { Deck, type DeckCard } from "./deck";
import { useDeckMenus } from "./menus";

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
  const menus = useDeckMenus();
  const deckCard = (m: StoreMedia): DeckCard => ({
    id: m.id,
    kind: m.kind,
    prompt: m.prompt,
    caption: modelName(models.data, m.model),
    media: m,
  });
  const [done, setDone] = createSignal<{ id: number; action: ReviewAction }[]>([]);
  const apply = ({ id, action, undo }: { id: number; action: ReviewAction; undo?: boolean }) =>
    setDone((d) => (undo ? d.filter((x) => x.id !== id) : [...d, { id, action }]));
  const judge = (j: { id: number; action: ReviewAction; undo?: boolean }) => {
    apply(j);
    sendReview(j).catch((error: unknown) => {
      if (isDecided(error)) return;
      apply({ ...j, undo: !j.undo });
      reportError(error);
    });
  };
  const left = createMemo(() => props.items.filter((m) => !done().some((d) => d.id === m.id)));
  const cards = createMemo(() => left().map(deckCard));
  createEffect(
    () => left().length,
    (n) => {
      if (n < 6) props.onLow?.();
    },
  );
  return (
    <Deck
      review
      menus={menus}
      cards={cards()}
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
