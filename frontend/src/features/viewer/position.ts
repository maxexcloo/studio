import type { StoreMedia } from "../../api/types.gen";
import { useTimeline } from "../../queries/media";
import { choices, filterOf, transient, type Kind } from "../gallery/state";

/**
 * "3 / 804": the item's place in the gallery's list and among every match, counted as the gallery
 * counts them, not only those paged in. Without that count it gives no total while more pages
 * remain.
 */
export function usePosition(
  kind: () => Kind,
  pages: () => StoreMedia[],
  id: () => number,
  more: () => boolean,
) {
  const timeline = useTimeline(() => {
    const f = filterOf(kind(), choices(kind()), { ...transient(kind()), jump: undefined });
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
