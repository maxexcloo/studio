import { lazy } from "solid-js";

import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { preloadModels } from "../../queries/library";
import { timelineQuery } from "../../queries/media";
import { filterOf } from "../gallery/filters";
import { choices, transient, type Kind } from "../gallery/state";
import type { Page } from "./pages";
import { PLUGINS } from "./plugins";

/**
 * The screens loaded on demand. Preloading one through its own `preload`, rather than importing its
 * module, lets its first render show it at once instead of passing through a loading state.
 */
export const screens = {
  chat: PLUGINS.chat.screen,
  dream: PLUGINS.dream.screen,
  iterate: lazy(() => import("../iterate/iterate")),
  administration: lazy(() => import("../settings/administration")),
  settings: lazy(() => import("../settings/settings")),
  viewer: lazy(() => import("../viewer/viewer")),
};

/** A gallery's first page, timeline and counts, as it reads them. */
export function preloadGallery(kind: Kind) {
  const c = choices(kind);
  const filter = filterOf(kind, c, transient(kind));
  void queryClient.prefetchInfiniteQuery(queries.media(filter));
  void queryClient.prefetchQuery(timelineQuery(filter));
  void queryClient.prefetchQuery(queries.pageCounts(kind));
}

/** Each page's first data, as the page reads it. */
const data: Record<Page, () => void> = {
  chat: PLUGINS.chat.preload,
  dream: PLUGINS.dream.preload,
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

/** Administration's code and, unless `light`, the first data of the section it opens on. */
export function preloadAdministration(light: boolean) {
  void screens.administration.preload();
  if (!light) preloadModels();
}

/** Settings' chunk, fetched as the account menu that opens it is reached. */
export const preloadSettings = () => void screens.settings.preload();
