import { lazy } from "solid-js";

import { choices, transient, type Kind } from "../../app/gallery/gallery-state";
import { inSession, trail, trailAt, trails, trailSteps } from "../../app/openers/trails";
import type { Page } from "../../app/pages/pages";
import { queries } from "../../data/cache/queries";
import { hasPlugin, meQuery } from "../../queries/account/settings";
import { queryClient } from "../../queries/client/client";
import { timelineQuery } from "../../queries/media/media";
import { unfilteredReview } from "../gallery/filters/defaults";
import { filterOf } from "../gallery/filters/filters";
import { PLUGINS } from "./plugins";

/**
 * The screens loaded on demand. Preloading one through its own `preload`, rather than importing its
 * module, lets its first render show it at once instead of passing through a loading state.
 */
export const screens = {
  chat: PLUGINS.chat.screen,
  dream: PLUGINS.dream.screen,
  storyboard: PLUGINS.storyboard.screen,
  gallery: lazy(() => import("../gallery/gallery").then((m) => ({ default: m.Gallery }))),
  dock: lazy(() => import("../composer/dock").then((m) => ({ default: m.Dock }))),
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
  // Videos counts audio beside its own.
  if (kind === "video") void queryClient.prefetchQuery(queries.pageCounts("audio"));
}

/** Whether chats are on, or may be until the account is read. */
const chatRuns = () => {
  const data = queryClient.getQueryData(meQuery.queryKey);
  return !data || hasPlugin({ data }, "chat");
};

/** Each page's first data, as the page reads it. */
export const data: Record<Page, (path?: string) => void> = {
  chat: (path) => {
    if (chatRuns()) PLUGINS.chat.preload(path);
    void queryClient.prefetchQuery(queries.allSets(trails));
    if (path ? trailAt(path) : inSession())
      void queryClient.prefetchInfiniteQuery(queries.media(trailSteps(trail())));
  },
  dream: PLUGINS.dream.preload,
  images: () => preloadGallery("image"),
  videos: () => preloadGallery("video"),
  storyboard: PLUGINS.storyboard.preload,
};

/** The screen a page shows; the galleries share one. */
export const pageScreen = (p: Page) => (p === "images" || p === "videos" ? "gallery" : p);

/**
 * Whether the composer's dock shows at an address: under the galleries and Iterate, and over a
 * viewer or a comparison. Elsewhere its code waits until the first screen has loaded.
 */
export const docks = (path: string) => /^\/(images|videos|iterate|create|compare)(\/|$)/.test(path);

/** Fetches a page's code and, unless `light`, its first data, ahead of the visit. */
export function preload(p: Page, light = false) {
  void screens[pageScreen(p)].preload();
  if (!light) data[p]();
}

/** Administration's code and, unless `light`, the first data of the section it opens on. */
export function preloadAdministration(light: boolean) {
  void screens.administration.preload();
  if (!light) void import("../../queries/library/library").then((m) => m.preloadModels());
}

/** Settings' chunk, fetched as the account menu that opens it is reached. */
export const preloadSettings = () => void screens.settings.preload();
