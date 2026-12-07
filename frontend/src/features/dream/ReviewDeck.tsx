import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { useUpscaleShown } from "../gallery/upscale";
import { libraryDeckCard } from "./deck";
import { DreamDeck } from "./DreamDeck";
import type { Judgement } from "./verdicts";

import classes from "./DreamPage.module.css";

/** Cards under the top one that load ahead; fewer left loads the next page. */
const ahead = 6;

/**
 * The listing's items, keeping in place those that have left it since being dealt: showing a card
 * marks it viewed, which drops it from an Unviewed review before its verdict.
 */
function keepDealt(dealt: StoreMedia[], items: StoreMedia[]) {
  const current = new Map(items.map((item) => [item.id, item]));
  const kept = dealt.map((item) => current.get(item.id) ?? item);
  const known = new Set(dealt.map((item) => item.id));
  return [...kept, ...items.filter((item) => !known.has(item.id))];
}

type Pages = {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
};

/**
 * Gallery Review: the gallery's unrated, unreviewed results dealt through Dream's deck. Like and
 * Dislike rate an item as the gallery does; Accept keeps it unrated, marked reviewed.
 */
export function ReviewDeck({
  items,
  pages,
  scope,
  empty,
}: {
  items: StoreMedia[];
  pages: Pages;
  /** The listing's search and filters: a change deals a new deck. */
  scope: string;
  empty: ReactNode;
}) {
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const [history, setHistory] = useState<Judgement[]>([]);
  const [upscaleShown] = useUpscaleShown();
  const [dealt, setDealt] = useState({ items, scope, kept: items });
  if (dealt.items !== items)
    setDealt({ items, scope, kept: dealt.scope === scope ? keepDealt(dealt.kept, items) : items });
  const cards = useMemo(
    () =>
      dealt.kept
        .map((item) => libraryDeckCard(item, upscaleShown))
        .filter((card) => !decided.has(card.key)),
    [dealt.kept, decided, upscaleShown],
  );
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = pages;
  useEffect(() => {
    if (cards.length <= ahead && hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
      void fetchNextPage();
  }, [cards.length, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  return (
    <div className={classes.review}>
      <DreamDeck
        key={scope}
        cards={cards}
        waiting={isFetchingNextPage || (hasNextPage && !isFetchNextPageError)}
        empty={empty}
        history={history}
        setHistory={setHistory}
        setDecided={setDecided}
      />
    </div>
  );
}
