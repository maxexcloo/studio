import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import type { MediaKind } from "../../../../shared/media";

/** Generated outputs use their permanent account number; uploads already have short IDs. */
export const viewerItemId = (item: { id: string; number?: number }) =>
  item.number ? String(item.number) : item.id;

export const isResultNumber = (id: string) => /^[1-9]\d{0,8}$/.test(id);

export const galleryPath = (kind: MediaKind) => (kind === "video" ? "/videos" : "/images");

/** The gallery's views with their own address. Comparisons hold images only. */
const galleryRouteViews = ["chats", "comparisons", "review", "sets"] as const;
export type GalleryRouteView = (typeof galleryRouteViews)[number];
export const isCollectionView = (view: string | undefined): view is "chats" | "sets" =>
  view === "chats" || view === "sets";

export const galleryViewPath = (kind: MediaKind, view: GalleryRouteView) =>
  `${galleryPath(view === "comparisons" ? "image" : kind)}/${view}`;

/** The gallery a path shows, with or without an item in its viewer. */
export const galleryKind = (pathname: string): MediaKind | undefined =>
  /^\/images(\/|$)/.test(pathname)
    ? "image"
    : /^\/videos(\/|$)/.test(pathname)
      ? "video"
      : undefined;

export const galleryRouteView = (pathname: string) => {
  const kind = galleryKind(pathname);
  const path = pathname.replace(/\/$/, "");
  return kind ? galleryRouteViews.find((view) => path === galleryViewPath(kind, view)) : undefined;
};

/**
 * The item a gallery path names, or "". Read from the path itself: React Router's params turn a
 * literal "%2F" into "/", and a generated item's ID is its media URL, whose subfolder has one.
 */
export const viewerPathId = (pathname: string) => {
  if (galleryRouteView(pathname)) return "";
  const segment = /^\/(?:images|videos)\/([^/]+)/.exec(pathname)?.[1] || "";
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/**
 * A followed result opens in the gallery's viewer as a step of its own, so closing it returns to
 * the result it was followed from, here or on another page.
 */
export const followed = { viewer: true };

/** An item's permanent address: `/images/<id>` or `/videos/<id>`. */
export const viewerPath = (item: { id: string; number?: number; type: MediaKind }) =>
  `${galleryPath(item.type)}/${encodeURIComponent(viewerItemId(item))}`;

/**
 * The gallery's transient state, held in history rather than the address: a result set or
 * Similar ranking shown alone, a search from a caption tag, an image shared to the installed app,
 * or an MCP chat's results: one turn, or the whole chat with `show` "chat".
 */
export interface GalleryState {
  chat?: string;
  collection?: string;
  collectionFilters?: GalleryFilterValues;
  q?: string;
  set?: string;
  shared?: string;
  show?: string;
  similar?: string;
  turn?: string;
}
