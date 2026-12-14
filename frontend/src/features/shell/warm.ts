import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { hasPlugin, meQuery } from "../../queries/settings";
import { PAGES, TABS } from "./pages";
import { preload, preloadGallery, preloadLibrary, screens } from "./preload";

/**
 * Reads what the first screen waits for as the app starts, rather than as each part mounts: the
 * saved look the shell waits for and, on Images or Videos, the gallery's first page and timeline.
 */
export function warmStart() {
  if (location.pathname === "/sign-in") return;
  void queryClient.prefetchQuery(queries.preferences());
  const kind = ({ "/images": "image", "/videos": "video" } as const)[location.pathname];
  if (kind && !location.search) preloadGallery(kind);
}

let warmed = false;
/**
 * When the browser is idle, reads the code of every screen and the composer and, unless the
 * connection is slow or saving data, each page's first data, so a first visit shows at once.
 * Runs once; returns its cancel.
 */
export function warmPages() {
  const warm = () => {
    if (warmed) return;
    warmed = true;
    const connection = (
      navigator as { connection?: { saveData?: boolean; effectiveType?: string } }
    ).connection;
    const light = !!connection?.saveData || /2g/.test(connection?.effectiveType ?? "");
    const me = { data: queryClient.getQueryData(meQuery.queryKey) };
    void import("../composer/panel");
    for (const p of PAGES) if (!TABS[p].plugin || hasPlugin(me, TABS[p].plugin)) preload(p, light);
    void screens.viewer.preload();
    preloadLibrary(light);
    void screens.settings.preload();
  };
  if (!("requestIdleCallback" in window)) {
    const timer = setTimeout(warm, 500);
    return () => clearTimeout(timer);
  }
  const idle = requestIdleCallback(warm, { timeout: 2000 });
  return () => cancelIdleCallback(idle);
}
