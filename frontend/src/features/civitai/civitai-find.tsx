import { createSignal, untrack } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { isMedia, SCREENFUL, view } from "./civitai-options";

/** Whether an image or video's prompt, creator, base model or tags hold every word of a search. */
export function matches(item: CivitaiItem, q: string) {
  if (!q) return true;
  const text = [
    item.generation?.prompt,
    item.username,
    item.baseModel,
    ...(item.tags ?? []).map((t) => t.name),
  ]
    .join(" ")
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** How many are read for a search before it asks, and the most it reads in all. */
const STEP = 2000;
const MOST = 10_000;
type Pages = {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
};

/**
 * Reading on for what narrows a listing here, as Civitai can't search prompts: while a stretch
 * finds less than a screenful it reads 2,000 by itself, then Search More reads 2,000 more, up to
 * 10,000 in all. Such pages are asked for a moment apart, within Civitai's rate limit.
 */
export function useScan(on: {
  place: () => string;
  read: () => number;
  found: () => number;
  source: () => Pages;
}) {
  const [since, setSince] = createSignal({ place: "", read: 0, found: 0 });
  const [pacing, setPacing] = createSignal(false);
  const from = () => (since().place === on.place() ? since() : { read: 0, found: 0 });
  const sparse = () => on.found() - from().found < SCREENFUL;
  const paused = () => isMedia() && sparse() && on.read() - from().read >= STEP;
  const spent = () => paused() && on.read() >= MOST;
  const next = () => {
    if (untrack(paused))
      setSince({ place: untrack(on.place), read: untrack(on.read), found: untrack(on.found) });
    if (!untrack(sparse) || !untrack(on.read)) return on.source().fetchNextPage();
    setPacing(true);
    setTimeout(() => {
      setPacing(false);
      void on.source().fetchNextPage();
    }, 250);
  };
  return {
    paused,
    /** Whether it reads on by itself for matches it is short of. */
    searching: () => sparse() && on.read() > on.found(),
    more: {
      get hasNextPage() {
        return on.source().hasNextPage && !spent();
      },
      get isFetchingNextPage() {
        return pacing() || on.source().isFetchingNextPage;
      },
      get isFetchNextPageError() {
        return on.source().isFetchNextPageError;
      },
      fetchNextPage: next,
    },
  };
}

const count = (n: number) => n.toLocaleString("en-AU");
/** How many of those read a search of images or videos has found. */
export const found = (found: number, read: number) =>
  `${count(found)} of the ${count(read)} ${view.tab} read so far`;
/** How far a search has read, beside Search More. */
export const searchedSoFar = (read: number) => `Searched ${count(read)}`;
