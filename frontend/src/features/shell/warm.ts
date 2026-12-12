import { queries } from "../../data/core";
import { dreamQueries } from "../../data/plugins/dream/queries";
import { queryClient } from "../../queries/client";
import { prefs } from "../dream/state";
import { choices, filterOf, transient } from "../gallery/state";
import { preload } from "./preload";

/** When the browser is idle, reads the other pages' first data and Dream's code, so a first visit shows at once; returns its cancel. */
export function warmPages(dream: boolean) {
  const warm = () => fetchPages(dream);
  if (!("requestIdleCallback" in window)) {
    const timer = setTimeout(warm, 500);
    return () => clearTimeout(timer);
  }
  const idle = requestIdleCallback(warm, { timeout: 2000 });
  return () => cancelIdleCallback(idle);
}

function fetchPages(dream: boolean) {
  void queryClient.prefetchInfiniteQuery(
    queries.media(filterOf("video", choices("video"), transient("video"))),
  );
  if (!dream) return;
  preload("dream");
  void queryClient.prefetchQuery(dreamQueries.cards(prefs.kind));
}
