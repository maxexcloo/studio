import { createSignal } from "solid-js";

import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { hasPlugin, meQuery } from "../../queries/settings";
import { preloadActivity } from "../activity/activity";
import { listFilter } from "../gallery/filters";
import { kindAt } from "../gallery/state";
import { FilterBody } from "../gallery/toolbar";
import { type Page, PAGES, TABS } from "./pages";
import { preload, preloadGallery, preloadLibrary, screens } from "./preload";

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

let warmed = false;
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

/** Runs `work` once the frame under way has painted; returns its cancel. */
export function afterPaint(work: () => void) {
  let timer = 0;
  const frame = requestAnimationFrame(() => (timer = window.setTimeout(work)));
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

// When the reader last scrolled, tapped or typed, so pages mount ahead only while they're still.
let lastInput = 0;
for (const type of ["keydown", "pointerdown", "scroll", "wheel"])
  addEventListener(type, () => (lastInput = performance.now()), { capture: true, passive: true });

/** Mounts the pages one an idle moment, each once the reader has been still for a second, so none lands in a scroll. */
function mountAhead(pages: Page[]) {
  const [next, ...rest] = pages;
  if (!next) return;
  whenIdle(() => {
    if (performance.now() - lastInput < 1000) return mountAhead(pages);
    setAhead((a) => [...a, next]);
    mountAhead(rest);
  });
}
/**
 * When the browser is idle, reads the code of every screen, the composer, the queue and the gallery's Filters
 * and, unless the connection is slow or saving data, each page's first data and the galleries'
 * filter counts, so a first visit shows at once.
 * Runs once; returns its cancel.
 */
export function warmPages() {
  const run = () => {
    if (warmed) return;
    warmed = true;
    const connection = (
      navigator as { connection?: { saveData?: boolean; effectiveType?: string } }
    ).connection;
    const light = !!connection?.saveData || /2g/.test(connection?.effectiveType ?? "");
    const me = { data: queryClient.getQueryData(meQuery.queryKey) };
    // A warm-up a reload cuts short fails quietly; the screen that needs the code loads it again.
    import("../composer/panel").catch(() => {});
    preloadActivity();
    const shown = PAGES.filter((p) => !TABS[p].plugin || hasPlugin(me, TABS[p].plugin));
    for (const p of shown) preload(p, light);
    void screens.viewer.preload();
    preloadLibrary(light);
    void screens.settings.preload();
    void FilterBody.preload();
    if (light) return;
    setWarm(true);
    mountAhead(AHEAD.filter((p) => shown.includes(p)));
    // Kept past the usual unused lifetime, so Filters opened much later still shows at once.
    for (const kind of ["image", "video"] as const)
      void queryClient.prefetchQuery({
        ...queries.facets(listFilter(kind)),
        gcTime: Infinity,
      });
  };
  return whenIdle(run);
}
