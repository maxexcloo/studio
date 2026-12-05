import type { ActionSettings } from "./action-settings.ts";
import type { Appearance } from "./appearance.ts";
import type { CivitaiBookmark } from "./civitai.ts";
import type { SavedGalleryView } from "./gallery-filters.ts";
import type { RedlibFeed } from "./redlib.ts";
import type { TasteArea, TasteAreaSetting } from "./taste.ts";

/** Which unfinished work the gallery shows: none, work in progress, or queued work too. */
export const galleryWorkOptions = ["none", "running", "queued"] as const;
export type GalleryWorkPreference = (typeof galleryWorkOptions)[number];
/**
 * The account's own preferences; where work runs and how it
 * starts are Studio's (Settings › Where Work Runs).
 */
export interface Preferences {
  loras: boolean;
  tileCaptions: boolean;
  uncensoredModels: boolean;
  /** Which unfinished work the gallery shows; unsaved, none. */
  galleryWork?: GalleryWorkPreference;
  /** Per-account settings from the settled controls in media action menus. */
  actionSettings?: Partial<ActionSettings>;
  /** The Animate modifiers checked in action menus and available for a Dream animation. */
  animateModifiers?: string[];
  /** The header's Appearance settings; unsaved, the browser's. */
  appearance?: Partial<Appearance>;
  /** Creators and searches saved in Browse Civitai. */
  civitaiBookmarks?: CivitaiBookmark[];
  /** The gallery's saved views, in the order saved. */
  galleryViews?: SavedGalleryView[];
  redlibFeeds?: RedlibFeed[];
  /** Enabled (Settings › Taste); unsaved areas take `tasteAreasOf`'s defaults. */
  tasteAreas?: Partial<Record<TasteArea, Partial<TasteAreaSetting>>>;
}
