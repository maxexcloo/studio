import type { StoreMedia } from "../../../api/types.gen";
import { choices, transient, type Kind } from "../../../app/gallery/gallery-state";
import type { MediaFilter } from "../../../data/cache/queries";
import { cachedMedia, useTimeline } from "../../../queries/media/media";
import { filterOf, pileFilter } from "../../gallery/filters/filters";
import { pile } from "../../gallery/layout/pile";
import { comparisonOf, ofChats } from "../../items/facts/stands-for";

/**
 * What a viewer over the gallery pages through when it shows one of an open pile's items or a
 * `?ids=` narrowing (such as a Chat tool call's Show in Gallery): those items alone.
 */
export const viewerFilter = (kind: Kind, id: number): MediaFilter | undefined => {
  const listed = (transient(kind).ids ?? "").split(",").map(Number).filter(Boolean);
  if (listed.length && listed.includes(id)) return { id: listed.map(String) };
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
 * remain. Over another page, `listed` says its place in that page's own list.
 */
export function usePosition(
  kind: () => Kind,
  pages: () => StoreMedia[],
  id: () => number,
  more: () => boolean,
  listed?: (id: number) => string,
) {
  if (listed) return () => listed(id());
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
    if (timeline.isSuccess)
      return `${i + 1} / ${Math.max(
        (timeline.data ?? []).reduce((t, d) => t + d.items, 0),
        n,
      )}`;
    return more() ? `${i + 1}` : `${i + 1} / ${n}`;
  };
}
