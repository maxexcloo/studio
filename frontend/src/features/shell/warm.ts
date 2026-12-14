import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { timelineQuery } from "../../queries/media";
import { choices, filterOf, transient } from "../gallery/state";
import { preload } from "./preload";

/**
 * Reads what the first screen waits for as the app starts, rather than as each part mounts: the
 * saved look the shell waits for and, on Images or Videos, the gallery's first page and timeline.
 */
export function warmStart() {
  if (location.pathname === "/sign-in") return;
  void queryClient.prefetchQuery(queries.preferences());
  const kind = ({ "/images": "image", "/videos": "video" } as const)[location.pathname];
  if (!kind || location.search) return;
  const c = choices(kind);
  if (c.view === "runs" || c.view === "comparisons") return;
  const filter = filterOf(kind, c, transient(kind));
  void queryClient.prefetchInfiniteQuery(queries.media(filter));
  void queryClient.prefetchQuery(timelineQuery(filter));
}

/** When the browser is idle, reads the composer's code and the other pages' code and first data, so a first visit shows at once; returns its cancel. */
export function warmPages(dream: boolean) {
  const warm = () => {
    void import("../composer/panel");
    preload("videos");
    if (dream) preload("dream");
  };
  if (!("requestIdleCallback" in window)) {
    const timer = setTimeout(warm, 500);
    return () => clearTimeout(timer);
  }
  const idle = requestIdleCallback(warm, { timeout: 2000 });
  return () => cancelIdleCallback(idle);
}
