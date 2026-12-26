import { createSignal } from "solid-js";

import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { hasPlugin, meQuery } from "../../queries/settings";
import { preloadActivity } from "../activity/activity";
import { listFilter } from "../gallery/filters";
import { Review } from "../gallery/review-preload";
import { kindAt } from "../gallery/state";
import { FilterBody } from "../gallery/toolbar";
import { type Page, PAGES, TABS } from "./pages";
import { preload, preloadGallery, preloadAdministration, screens } from "./preload";

/**
 * Reads what the first screen waits for as the app starts, rather than as each part mounts: the
 * saved look the shell waits for and, on Images or Videos, the gallery's first page and timeline.
 */
export function warmStart() {
  if (location.pathname === "/sign-in") return;
  void queryClient.prefetchQuery(queries.preferences());
  const kind = kindAt(location.pathname);
  if (kind && !location.search) preloadGallery(kind);
}

let warmed = false,
  waiting = false;
/** Whether the idle warm-up has run, on a connection that can spare it, so pages may mount ahead. */
export const [warm, setWarm] = createSignal(false, { ownedWrite: true });
/** The pages the page stack mounts ahead of their first visit, once the idle warm-up has run. */
export const [ahead, setAhead] = createSignal<Page[]>([]);
const AHEAD: Page[] = ["dream", "chat", "iterate"];

/** Runs `work` once the browser is idle, or after half a second where it can't say; returns its cancel. */
export function whenIdle(work: () => void) {
  if (!("requestIdleCallback" in window)) {
    const timer = setTimeout(work, 500);
    return () => clearTimeout(timer);
  }
  const idle = requestIdleCallback(work, { timeout: 2000 });
  return () => cancelIdleCallback(idle);
}

// When the reader last scrolled, tapped or typed, so pages mount ahead only while they're still.
let lastInput = 0;
for (const type of ["keydown", "pointerdown", "scroll", "wheel"])
  addEventListener(type, () => (lastInput = performance.now()), { capture: true, passive: true });

/**
 * Runs `work` in an idle moment once the reader has been still for a second, so it lands in no
 * scroll, nor the motion a tap starts; returns its cancel.
 */
export function whenStill(work: () => void) {
  let cancel = () => {};
  const wait = () =>
    (cancel = whenIdle(() => (performance.now() - lastInput < 1000 ? wait() : work())));
  wait();
  return () => cancel();
}

/** Mounts the pages one per still moment. */
function mountAhead(pages: Page[]) {
  const [next, ...rest] = pages;
  if (!next) return;
  whenStill(() => {
    setAhead((a) => [...a, next]);
    mountAhead(rest);
  });
}
/**
 * Whether the connection has proved slow: the data-saving setting or a 2G or 3G link where the
 * browser says, else measured from Studio's own recent requests, since iPhones say nothing. Slow is
 * a first byte waited for over half a second, or larger downloads arriving under about 2 Mbps.
 */
export function slowLink() {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "")) return true;
  const own = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
    .filter((e) => e.name.startsWith(location.origin) && e.transferSize > 0 && e.responseStart > 0)
    .slice(-30);
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  if (own.length >= 3 && median(own.map((e) => e.responseStart - e.requestStart)) > 500)
    return true;
  const big = own.filter((e) => e.encodedBodySize > 20_000 && e.responseEnd > e.responseStart);
  // Bits a millisecond are kilobits a second.
  const kbps = big.map((e) => (e.encodedBodySize * 8) / (e.responseEnd - e.responseStart));
  return big.length >= 2 && median(kbps) < 2000;
}

/**
 * Reads what a first visit to each screen needs, a step at a time in still, idle moments once the
 * screen in view has nothing left loading: the code of every screen, the composer, Activity and the
 * gallery's Filters and, while the connection hasn't proved slow, each page's first data and the
 * galleries' filter counts, then mounts pages ahead. Runs once; returns its cancel.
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
    ...shown.map((p) => () => preload(p, slowLink())),
    () => me.data?.role === "administrator" && preloadAdministration(slowLink()),
    () => void screens.settings.preload(),
    () => void FilterBody.preload(),
    () => void Review.preload(),
    () => {
      if (slowLink()) return;
      setWarm(true);
      mountAhead(AHEAD.filter((p) => shown.includes(p)));
      // Kept past the usual unused lifetime, so Filters opened much later still shows at once.
      for (const kind of ["image", "video"] as const)
        void queryClient.prefetchQuery({ ...queries.facets(listFilter(kind)), gcTime: Infinity });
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
