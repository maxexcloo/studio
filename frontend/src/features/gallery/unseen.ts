import { createEffect, createMemo, createSignal } from "solid-js";

import { choices, galleryPage, transient, type Kind } from "../../app/gallery/gallery-state";
import { page } from "../../app/pages/pages";
import { usePreferences, useSavePreferences } from "../../queries/account/settings";
import { useMediaList } from "../../queries/media/media";
import { activeCount } from "./filters/filters";

const SEEN = { audio: "seenAudio", image: "seenImages", video: "seenVideos" } as const;

/**
 * The results new since the last visit: later than the last-seen time as the page opened, plus any
 * that arrive while it shows, until `dismiss`. The last-seen time itself moves up to the newest
 * result whenever the plain newest-first list shows at the top.
 */
export function useUnseen(kind: () => Kind) {
  const c = () => choices(kind());
  // Always the plain list's query: following the view's query here hangs the page on entering Review.
  const list = useMediaList(() => ({ kind: kind(), sort: "newest" }));
  const prefs = usePreferences();
  const save = useSavePreferences();
  const [atTop, setAtTop] = createSignal(true);
  const key = () => SEEN[kind()];
  const plain = () =>
    c().view === "all" &&
    c().sort === "newest" &&
    !c().q.trim() &&
    !activeCount(c()) &&
    !Object.keys(transient(kind())).length;
  const items = () => list.items();
  const seen = () => (prefs.isSuccess ? prefs.data?.[key()] : undefined);
  const shown = () => page() === galleryPage(kind());
  // The last-seen time as the page opened; leaving the page forgets it, so the next visit counts afresh.
  const [visit, setVisit] = createSignal<number | undefined>(undefined);
  createEffect(
    () => (shown() && prefs.isSuccess ? (seen() ?? 0) : undefined),
    (at) => {
      if (at === undefined) setVisit(undefined);
      else if (visit() === undefined) setVisit(at);
    },
  );
  const own = createMemo(() => items().filter((m) => m.origin !== "dream"));
  const unseen = createMemo(() => {
    const at = visit();
    return plain() && at ? own().filter((m) => m.createdAt > at).length : 0;
  });
  const dismiss = () => setVisit(own()[0]?.createdAt);
  createEffect(
    () => ({
      newest: own()[0]?.createdAt,
      ready: prefs.isSuccess && plain() && atTop() && shown(),
      seen: seen(),
    }),
    ({ newest, ready, seen }) => {
      if (ready && newest !== undefined && (seen === undefined || newest > seen))
        save.mutate({ [key()]: newest });
    },
  );
  return { atTop, setAtTop, unseen, dismiss };
}
