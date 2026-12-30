import { desktop } from "../../lib/screen/viewport";
import { ActiveFilters, FilterChip } from "../../ui/filters/active-filters";
import { FilterFacets } from "../../ui/filters/filter-facets";
import { FilterPopup } from "../../ui/filters/filter-popup";
import { layoutRows, showRows } from "../../ui/media/tile-view";
import type { MenuItem } from "../../ui/menus/menu";
import { choice } from "../../ui/menus/menu-items";
import { prefs, savePrefs, shown, type Veil } from "./reddit-state";

// From all of a post to none of it.
const VEILS: { value: Veil; label: string }[] = [
  { value: "show", label: "Show" },
  { value: "blur", label: "Blur" },
  { value: "hide", label: "Hide" },
];

/** How posts show, as View's rows, as Civitai's: their layout, then what shows, A–Z. */
export const viewItems = (): MenuItem[] => [
  ...layoutRows(prefs.display, (display) => savePrefs({ display })),
  // A feed's cards hold their actions, badges and captions themselves.
  ...showRows(
    shown(),
    (patch) => savePrefs({ show: { ...prefs.show, ...patch } }),
    prefs.display === "feed" ? [] : undefined,
    [
      choice("NSFW", undefined, VEILS, prefs.nsfw, (nsfw) => savePrefs({ nsfw })),
      choice("Spoilers", undefined, VEILS, prefs.spoilers, (spoilers) => savePrefs({ spoilers })),
    ],
  ),
];

/** Use Default: imported posts too. */
const reset = () => savePrefs({ hideImported: false });

/** Filters, as Civitai's. */
export function Filters() {
  return (
    <FilterPopup active={+prefs.hideImported} onReset={reset}>
      <FilterFacets
        facets={[
          {
            title: "Imported",
            value: prefs.hideImported ? "hide" : "",
            options: [{ value: "hide", label: "Hide Imported" }],
            onChange: (v) => savePrefs({ hideImported: !!v }),
          },
        ]}
      />
    </FilterPopup>
  );
}

/** What is chosen in Filters, removed at a tap. */
export const Chips = () => (
  <ActiveFilters active={prefs.hideImported} inline={desktop()} onReset={reset}>
    <FilterChip label="Hide Imported" onRemove={reset} />
  </ActiveFilters>
);
