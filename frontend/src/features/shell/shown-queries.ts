import type { SetFilter } from "../../data/core";
import type { Kind } from "../gallery/state";
import type { Page } from "./pages";

const GALLERIES: Record<Kind, Page> = { audio: "audio", image: "images", video: "videos" };
/** What only Dream's own pages read; its projects also fill menus on every other page. */
const DREAM_ONLY = new Set(["cards", "state", "like-rates"]);

/** Whether the page shown, at its address, reads a query, so one only a hidden page reads waits for it. */
export function readBy([head, second, third]: readonly unknown[], shown: Page, path: string) {
  if (head === "gallery-timeline" || head === "gallery-facets" || head === "gallery-counts") {
    const kind =
      typeof second === "string" ? second : (second as { kind?: string } | undefined)?.kind;
    // The top bar reads Audio's counts on every page, for whether to show its tab.
    if (head === "gallery-counts" && kind === "audio") return true;
    if (kind === "image" || kind === "video" || kind === "audio") return shown === GALLERIES[kind];
  }
  if (head === "plugin" && second === "dream" && DREAM_ONLY.has(String(third)))
    return shown === "dream" || path.startsWith("/dream-settings");
  if (head === "sets" && second === "all" && third && typeof third === "object") {
    const filter = third as SetFilter;
    if (filter["origin-ref-prefix"] === "trail:") return shown === "iterate";
    if (filter.origin === "chat") return shown === "chat";
  }
  return true;
}
