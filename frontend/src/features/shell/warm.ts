import { kindAt } from "../../app/gallery/gallery-state";
import { isPage, PAGES, TABS } from "../../app/pages/pages";
import { Review } from "../../app/pages/slots";
import { setAhead, slowLink, whenIdle, whenStill } from "../../app/pages/warm";
import { queries } from "../../data/cache/queries";
import { hasPlugin, meQuery } from "../../queries/account/settings";
import { queryClient } from "../../queries/client/client";
import { preloadActivity } from "../activity/activity";
import { FilterBody } from "../gallery/filters/filter-preload";
import { listFilter } from "../gallery/filters/filters";
import {
  data,
  docks,
  pageScreen,
  preload,
  preloadGallery,
  preloadAdministration,
  screens,
} from "./preload";

/**
 * Reads what the first screen waits for as the app starts, beside the account rather than after it
 * and each part's code in turn: the saved look, the page's own code and first data, and the
 * composer's dock where it shows. A plugin that is off only fails a read nothing then shows.
 */
export function warmStart() {
  if (location.pathname === "/sign-in") return;
  void queryClient.prefetchQuery(queries.preferences());
  const { pathname, search } = location;
  // The root moves on to Images.
  const name = pathname === "/" ? "images" : pathname.split("/")[1]!;
  if (docks(`/${name}`)) void screens.dock.preload();
  if (!isPage(name)) return;
  void screens[pageScreen(name)].preload();
  // A link's query narrows a gallery before it is read, and an item opens over one read as it closes.
  const kind = kindAt(`/${name}`);
  if (!kind) data[name](pathname);
  else if (kindAt(pathname) && !search) preloadGallery(kind);
}

let warmed = false,
  waiting = false;
/**
 * Reads what a first visit to each screen needs, a step at a time in still, idle moments once the
 * screen in view has nothing left loading: the code of every screen, the composer, Activity and the
 * gallery's Filters and, while the connection hasn't proved slow, the galleries' filter counts. A
 * page's own data waits until its tab is reached for. Runs once; returns its cancel.
 */
export function warmPages() {
  if (warmed || waiting) return () => {};
  waiting = true;
  const me = { data: queryClient.getQueryData(meQuery.queryKey) };
  const shown = PAGES.filter((p) => !TABS[p].plugin || hasPlugin(me, TABS[p].plugin));
  // A warm-up a reload cuts short fails quietly; the screen that needs the code loads it again.
  const steps: (() => void)[] = [
    () => void import("../composer/panel").catch(() => {}),
    preloadActivity,
    ...shown.map((p) => () => preload(p, true)),
    () => me.data?.role === "administrator" && preloadAdministration(slowLink()),
    () => void screens.settings.preload(),
    () => void FilterBody.preload(),
    () => void Review.preload(),
    () => {
      if (slowLink()) return;
      setAhead(shown);
      for (const kind of ["image", "video"] as const)
        void queryClient.prefetchQuery(queries.facets(listFilter(kind)));
    },
  ];
  // The viewer's code comes first and at once: a tap on a tile is the likeliest next step.
  const first = whenIdle(() => void screens.viewer.preload());
  let cancel = () => {};
  const next = () => {
    cancel = whenStill(() => {
      // What is on screen comes first: nothing more starts while it still loads.
      if (queryClient.isFetching()) {
        const timer = setTimeout(next, 500);
        cancel = () => clearTimeout(timer);
        return;
      }
      // Begun, it runs to its end; another caller's would only repeat it.
      warmed = true;
      steps.shift()?.();
      if (steps.length) next();
    });
  };
  next();
  return () => {
    first();
    if (warmed) return;
    cancel();
    waiting = false;
  };
}
