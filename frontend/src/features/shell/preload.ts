import { queries } from "../../data/core";
import { dreamQueries } from "../../data/plugins/dream/queries";

import { queryClient } from "../../queries/client";
import { prefs } from "../dream/state";
import { choices, filterOf, transient } from "../gallery/state";
import type { Page } from "./pages";

/** Fetches a page's code and first data ahead of the tap, on hover or focus of its tab. */
const ahead: Partial<Record<Page, () => unknown>> = {
  chat: () => import("../chat/chat"),
  dream: () => {
    void import("../dream/dream");
    return queryClient.prefetchQuery(dreamQueries.cards(prefs.kind));
  },
  videos: () =>
    queryClient.prefetchInfiniteQuery(
      queries.media(filterOf("video", choices("video"), transient("video"))),
    ),
};
export const preload = (p: Page) => void ahead[p]?.();

/** Settings' chunk, fetched as the account menu that opens it is reached. */
export const preloadSettings = () => void import("../settings/settings");
