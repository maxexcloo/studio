import type { StorePreferences } from "../../../api/types.gen";
import type { Output, Scope } from "../../../app/gallery/gallery-state";
import {
  layoutRows,
  showRows,
  tileShown,
  type Layout,
  type TileShow,
} from "../../../ui/media/tile-view";
import type { MenuItem } from "../../../ui/menus/menu";

/** What the gallery's tiles show. */
export const galleryShow = (p?: StorePreferences) =>
  tileShown({
    actions: p?.tileActions,
    badges: p?.tileBadges,
    captions: p?.tileCaptions,
    differences: p?.tileDifferences,
  });

type Display = { layout: Layout; output?: Output; upscales: boolean };

/** What each gallery's tiles can show or not. */
const PARTS: Record<Scope, (keyof TileShow)[]> = {
  discards: ["actions", "badges", "captions"],
  image: ["actions", "badges", "captions", "differences"],
  video: ["actions", "badges", "captions", "differences"],
};

/** A gallery's View rows: its layout, then what shows, A–Z. */
export function displayRows(
  kind: Scope,
  display: Display,
  prefs: StorePreferences | undefined,
  choose: (patch: Partial<Display>) => void,
  save: (patch: Partial<StorePreferences>) => void,
): MenuItem[] {
  const more: MenuItem[] = [];
  if (kind !== "discards")
    more.push({
      label: "Compact Days",
      description: "Days that fit share one row.",
      toggle: true,
      checked: prefs?.compactDays === true,
      onSelect: () => save({ compactDays: !prefs?.compactDays }),
    });
  if (kind === "image")
    more.push({
      label: "Upscales as Items",
      description: "Each upscale gets its own tile.",
      toggle: true,
      checked: display.upscales,
      onSelect: () => choose({ upscales: !display.upscales }),
    });
  return [
    ...layoutRows(display.layout, (layout) => choose({ layout })),
    ...showRows(
      galleryShow(prefs),
      (s) =>
        save({
          tileActions: s.actions,
          tileBadges: s.badges,
          tileCaptions: s.captions,
          tileDifferences: s.differences,
        }),
      // A sound always has its caption, having no picture to tell it by.
      PARTS[kind].filter((part) => display.output !== "audio" || part !== "captions"),
      more,
    ),
  ];
}
