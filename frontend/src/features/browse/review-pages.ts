import { createEffect } from "solid-js";

import type { Pages } from "../../ui/pages/load-more";

/** A listing's pages as Review reads them: `paused` once the grid would stop and offer Search More. */
export type ReviewPages = { more: Pages; paused: boolean };

/** How few cards may be left before the next page is read. */
const LOW = 15;

/** Reads on while few cards are left, stopping where the grid does and after a page that failed. */
export function useReviewPages(cards: () => number, pages: () => ReviewPages) {
  createEffect(
    () => {
      const { more, paused } = pages();
      // An array, so each page that lands is weighed afresh.
      return [
        cards() < LOW &&
          !paused &&
          more.hasNextPage &&
          !more.isFetchingNextPage &&
          !more.isFetchNextPageError,
      ] as const;
    },
    ([ready]) => void (ready && pages().more.fetchNextPage()),
  );
}

/** What Review says with no cards left. */
export function reviewEnd({ more, paused }: ReviewPages) {
  if (more.isFetchingNextPage) return "loading";
  if (more.isFetchNextPageError) return "failed";
  if (paused) return "paused";
  return more.hasNextPage ? "loading" : "done";
}
