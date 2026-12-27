import type { StoreMedia } from "../../api/types.gen";
import type { MediaFilter } from "../../data/core";
import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { cachedMedia, useTimeline } from "../../queries/media";
import { filterOf, meaningFilter, pileFilter } from "../gallery/filters";
import { comparisonOf, ofChats } from "../gallery/stack";
import { choices, pile, transient, type Kind } from "../gallery/state";

/**
 * What a viewer over the gallery pages through when it shows one of an open pile's items, what a
 * search found by meaning or a `?ids=` narrowing (such as a Chat tool call's Show in Gallery):
 * those items alone.
 */
export const viewerFilter = (kind: Kind, id: number): MediaFilter | undefined => {
  const listed = (transient(kind).ids ?? "").split(",").map(Number).filter(Boolean);
  if (listed.length && listed.includes(id)) return { id: listed.map(String) };
  const meaning = meaningFilter(kind);
  if (
    meaning &&
    queryClient
      .getQueryData(queries.media(meaning).queryKey)
      ?.pages.some((page) => page.items?.some((m) => m.id === id))
  )
    return meaning;
  const p = pile(kind),
    m = p && cachedMedia(id);
  const dealt =
    m &&
    (comparisonOf(p)
      ? m.comparisonId === p.comparisonId
      : ofChats(p)
        ? m.originRef === p.originRef
        : m.setId === p.setId);
  return dealt ? pileFilter(p) : undefined;
};

/**
 * "3 / 804": the item's place in the gallery's list and among every match, counted as the gallery
 * counts them, not only those paged in. Without that count it gives no total while more pages
 * remain. Among a chat card's results, which are the whole list, it is "1 / 2".
 */
export function usePosition(
  kind: () => Kind,
  pages: () => StoreMedia[],
  id: () => number,
  more: () => boolean,
  scoped: boolean,
) {
  if (scoped)
    return () => {
      const i = pages().findIndex((m) => m.id === id());
      return i < 0 ? "" : `${i + 1} / ${pages().length}`;
    };
  const timeline = useTimeline(() => {
    const f =
      viewerFilter(kind(), id()) ??
      filterOf(kind(), choices(kind()), { ...transient(kind()), jump: undefined });
    // The timeline answers time orders only, and the count is the same in any order.
    return f.sort === "newest" || f.sort === "oldest"
      ? f
      : { ...f, sort: undefined, seed: undefined };
  });
  return () => {
    const i = pages().findIndex((m) => m.id === id()),
      n = pages().length;
    if (i < 0) return "";
    // The timeline doesn't narrow to what a search finds by meaning.
    if (timeline.isSuccess && !viewerFilter(kind(), id())?.meaning)
      return `${i + 1} / ${Math.max(
        (timeline.data ?? []).reduce((t, d) => t + d.items, 0),
        n,
      )}`;
    return more() ? `${i + 1}` : `${i + 1} / ${n}`;
  };
}
