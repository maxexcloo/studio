import type { StoreMedia } from "studio-web/types";

import { useTimeline } from "../../queries/media";
import { choices, filterOf, transient, type Kind } from "../gallery/state";

/** "3 / 804": the item's place among every match, counted as the gallery counts them, not only those paged in. */
export function usePosition(kind: () => Kind, list: () => StoreMedia[], id: () => number) {
  const timeline = useTimeline(() =>
    filterOf(kind(), choices(kind()), { ...transient(kind()), jump: undefined }),
  );
  return () => {
    const i = list().findIndex((m) => m.id === id()),
      total = timeline.isSuccess ? (timeline.data ?? []).reduce((n, d) => n + d.items, 0) : 0;
    return i < 0 ? "" : `${i + 1} / ${Math.max(total, list().length)}`;
  };
}
