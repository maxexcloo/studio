import type { Kind } from "../../app/gallery/gallery-state";
import type { Page } from "../../app/pages/pages";
import type { MediaFilter, SetFilter } from "../../data/cache/queries";

const GALLERIES: Record<Kind, Page> = { audio: "audio", image: "images", video: "videos" };
/** What only Dream's own pages read; its projects also fill menus on every other page. */
const DREAM_ONLY = new Set(["cards", "like-rates", "morning", "state"]);

/** The pages a media list is one of; none for one any page may hold, as of items chosen by ID. */
function mediaPages(filter: MediaFilter = {}) {
  const pages: Page[] = [];
  const kind = filter.kind as Kind | undefined;
  if (kind && kind in GALLERIES) pages.push(GALLERIES[kind]);
  // A gallery narrowed to one chat or session reads its items too.
  if ((filter["origin-ref-prefix"] ?? filter["origin-ref"])?.startsWith("trail:"))
    pages.push("iterate");
  if ([filter.origin ?? []].flat().join() === "chat") pages.push("chat");
  return pages;
}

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
  if (head === "media") {
    const pages = mediaPages(second as MediaFilter | undefined);
    return !pages.length || pages.includes(shown);
  }
  // Settings lists the presets too.
  if (head === "plugin" && second === "chat" && third !== "presets") return shown === "chat";
  if (head === "sets" && second === "all" && third && typeof third === "object") {
    const filter = third as SetFilter;
    if (filter["origin-ref-prefix"] === "trail:") return shown === "iterate";
    if (filter.origin === "chat") return shown === "chat";
  }
  return true;
}
