import { lazy } from "solid-js";

import { queries } from "../../data/core";
import { chatQueries } from "../../data/plugins/chat/queries";
import { dreamQueries } from "../../data/plugins/dream/queries";
import { queryClient } from "../../queries/client";
import { preloadModels } from "../../queries/library";
import { timelineQuery } from "../../queries/media";
import { current } from "../chat/current";
import { prefs } from "../dream/state";
import { filterOf } from "../gallery/filters";
import { choices, transient, type Kind } from "../gallery/state";
import type { Page } from "./pages";

/**
 * The screens loaded on demand. Preloading one through its own `preload`, rather than importing its
 * module, lets its first render show it at once instead of passing through a loading state.
 */
export const screens = {
  chat: lazy(() => import("../chat/chat")),
  dream: lazy(() => import("../dream/dream")),
  iterate: lazy(() => import("../iterate/iterate")),
  library: lazy(() => import("../library/library")),
  settings: lazy(() => import("../settings/settings")),
  viewer: lazy(() => import("../viewer/viewer")),
};

/** A gallery's first page, timeline and counts, as it reads them; Runs and Comparisons read their own. */
export function preloadGallery(kind: Kind) {
  const c = choices(kind);
  if (c.view === "runs" || c.view === "comparisons") return;
  const filter = filterOf(kind, c, transient(kind));
  void queryClient.prefetchInfiniteQuery(queries.media(filter));
  void queryClient.prefetchQuery(timelineQuery(filter));
  void queryClient.prefetchQuery(queries.pageCounts(kind));
}

/** Each page's first data, as the page reads it. */
const data: Record<Page, () => void> = {
  chat: () => {
    void queryClient.prefetchQuery(chatQueries.models());
    // The chat it opens: the one picked, else the latest.
    const list = chatQueries.conversations();
    void queryClient.prefetchInfiniteQuery(list).then(() => {
      const id = current() ?? queryClient.getQueryData(list.queryKey)?.pages[0]?.items?.[0]?.id;
      if (id && id !== "new") return queryClient.prefetchQuery(chatQueries.conversation(id));
    });
  },
  dream: () => {
    void queryClient.prefetchQuery(dreamQueries.cards(prefs.kind));
    void queryClient.prefetchQuery(dreamQueries.state());
    import("../../data/plugins/dream/views")
      .then((m) => queryClient.prefetchQuery(m.dreamViews.projects()))
      .catch(() => {});
  },
  // The account's latest trail, then its steps, which Iterate opens on.
  iterate: () =>
    void import("../iterate/trail")
      .then(async (m) => {
        const trails = queries.allSets(m.trails);
        await queryClient.prefetchQuery(trails);
        const ref = queryClient.getQueryData(trails.queryKey)?.[0]?.originRef;
        if (ref) await queryClient.prefetchInfiniteQuery(queries.media(m.trailSteps(ref)));
      })
      .catch(() => {}),
  images: () => preloadGallery("image"),
  videos: () => preloadGallery("video"),
  audio: () => preloadGallery("audio"),
};

/** Fetches a page's code and, unless `light`, its first data, ahead of the visit. */
export function preload(p: Page, light = false) {
  if (p === "chat" || p === "dream" || p === "iterate") void screens[p].preload();
  if (!light) data[p]();
}

/** Library's code and, unless `light`, the first data of the section it opens on. */
export function preloadLibrary(light: boolean) {
  void screens.library.preload();
  if (!light) preloadModels();
}

/** Settings' chunk, fetched as the account menu that opens it is reached. */
export const preloadSettings = () => void screens.settings.preload();
