import type { StorePreferences } from "../../../api/types.gen";
import type { Output, Scope } from "../../../app/gallery/gallery-state";
import { layoutRows, showRows, tileShown, type Layout } from "../../../ui/media/tile-view";
import type { MenuItem } from "../../../ui/menus/menu";

/** What the gallery's tiles show. */
export const galleryShow = (p?: StorePreferences) =>
  tileShown({
    actions: p?.tileActions,
    badges: p?.tileBadges,
    captions: p?.tileCaptions,
  });

type Display = { layout: Layout; output?: Output; upscales: boolean };

/** A gallery's View rows: its layout, then what shows, A–Z. */
export function displayRows(
  kind: Scope,
  display: Display,
  prefs: StorePreferences | undefined,
  choose: (patch: Partial<Display>) => void,
  save: (patch: Partial<StorePreferences>) => void,
): MenuItem[] {
  const more: MenuItem[] = [];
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
        }),
      // A sound always has its caption, having no picture to tell it by.
      display.output === "audio" ? ["actions", "badges"] : undefined,
      more,
    ),
  ];
}
