import { lazy } from "solid-js";

import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { preloadModels } from "../../queries/library";
import { timelineQuery } from "../../queries/media";
import { filterOf } from "../gallery/filters";
import { choices, transient, unfilteredReview, type Kind } from "../gallery/state";
import { trails } from "../iterate/shown";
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
  dreamScreen: lazy(() => import("../settings/dream-screen")),
  settings: lazy(() => import("../settings/settings")),
  viewer: lazy(() => import("../viewer/viewer")),
};

/** A gallery's first page, timeline and counts, as it reads them. */
export function preloadGallery(kind: Kind) {
  const c = choices(kind);
  const t = transient(kind);
  void queryClient.prefetchInfiniteQuery(queries.media(filterOf(kind, c, t)));
  if (!unfilteredReview(kind))
    void queryClient.prefetchQuery(timelineQuery(filterOf(kind, c, { ...t, jump: undefined })));
  void queryClient.prefetchQuery(queries.pageCounts(kind));
}

/** Each page's first data, as the page reads it. */
const data: Record<Page, () => void> = {
  chat: PLUGINS.chat.preload,
  dream: PLUGINS.dream.preload,
  iterate: () => void queryClient.prefetchQuery(queries.allSets(trails)),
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
