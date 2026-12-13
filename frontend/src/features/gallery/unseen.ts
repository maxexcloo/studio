import { createEffect, createMemo, createSignal } from "solid-js";

import { useMediaList } from "../../queries/media";
import { usePreferences, useSavePreferences } from "../../queries/settings";
import { page } from "../shell/pages";
import { activeCount, choices, transient, type Kind } from "./state";

/**
 * The newest results the account has not had in view: later than its last-seen time, which moves
 * up to the newest result whenever the plain newest-first list shows at the top.
 */
export function useUnseen(kind: () => Kind) {
  const c = () => choices(kind());
  // Always the plain list's query: following the view's query here hangs the page on entering Review.
  const list = useMediaList(() => ({ kind: kind(), sort: "newest" }));
  const prefs = usePreferences();
  const save = useSavePreferences();
  const [atTop, setAtTop] = createSignal(true, { ownedWrite: true });
  const key = () => (kind() === "video" ? "seenVideos" : "seenImages");
  const plain = () =>
    c().view === "all" &&
    c().sort === "newest" &&
    !c().q.trim() &&
    !activeCount(c()) &&
    !Object.keys(transient(kind())).length;
  const items = () => list.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const seen = () => (prefs.isSuccess ? prefs.data?.[key()] : undefined);
  const unseen = createMemo(() => {
    const at = seen();
    return plain() && at !== undefined ? items().filter((m) => m.createdAt > at).length : 0;
  });
  createEffect(
    () => ({
      newest: items()[0]?.createdAt,
      ready:
        prefs.isSuccess &&
        plain() &&
        atTop() &&
        page() === (kind() === "video" ? "videos" : "images"),
      seen: seen(),
    }),
    ({ newest, ready, seen }) => {
      if (ready && newest !== undefined && (seen === undefined || newest > seen))
        save.mutate({ [key()]: newest });
    },
  );
  return { atTop, setAtTop, unseen };
}
