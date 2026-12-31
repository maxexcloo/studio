import type { Page } from "../../app/pages/pages";
import type { MediaFilter, SetFilter } from "../../data/cache/queries";

/** The gallery page that lists a filter's kind, which may name both of Videos' own. */
const galleryFor = (kind?: string): Page | undefined =>
  kind === "image" ? "images" : kind ? "videos" : undefined;
/** What only Dream's own pages read; its projects also fill menus on every other page. */
const DREAM_ONLY = new Set(["cards", "like-rates", "morning", "state"]);

/** The pages a media list is one of; none for one any page may hold, as of items chosen by ID. */
function mediaPages(filter: MediaFilter = {}) {
  const pages: Page[] = [];
  const gallery = galleryFor(filter.kind);
  if (gallery) pages.push(gallery);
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
    const gallery = galleryFor(kind);
    if (gallery) return shown === gallery;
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
