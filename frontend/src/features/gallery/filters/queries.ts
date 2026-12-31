// What only the filters ask: a gallery's tags by name.
import { keepPreviousData } from "@tanstack/solid-query";

import { type MediaFilter, queries } from "../../../data/cache/queries";
import { useObserved } from "../../../queries/client/observed";

/**
 * A gallery's tags by name, for one with more than the filters list. Read as plain signals, so
 * clearing the search isn't held behind a read that never runs.
 */
export const useTags = (filter: () => MediaFilter, search: () => string) =>
  useObserved(() => ({
    ...queries.tags(filter(), search()),
    enabled: !!search(),
    placeholderData: keepPreviousData,
  }));
