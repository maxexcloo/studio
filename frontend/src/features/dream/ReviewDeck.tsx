import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { useUpscaleShown } from "../gallery/upscale";
import { libraryDeckCard } from "./deck";
import { DreamDeck } from "./DreamDeck";
import type { Judgement } from "./verdicts";

import classes from "./DreamPage.module.css";

/** Cards under the top one that load ahead; fewer left loads the next page. */
const ahead = 6;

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
  const cards = useMemo(
    () =>
      items
        .map((item) => libraryDeckCard(item, upscaleShown))
        .filter((card) => !decided.has(card.key)),
    [items, decided, upscaleShown],
  );
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = pages;
  useEffect(() => {
    if (cards.length <= ahead && hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
      void fetchNextPage();
  }, [cards.length, hasNextPage, isFetchingNextPage, isFetchNextPageError]);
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
