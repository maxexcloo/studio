import { LayoutGrid } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { FilterPopup } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { captions, choice } from "../../ui/menu-items";
import { SwitchRow } from "../../ui/switch";
import { hiding, prefs, savePrefs, type Layout, type Veil } from "./reddit-state";

const LAYOUTS: { value: Layout; label: string }[] = [
  { value: "feed", label: "Feed" },
  { value: "grid", label: "Grid" },
  { value: "masonry", label: "Masonry" },
];
// From all of a post to none of it.
const VEILS: { value: Veil; label: string }[] = [
  { value: "show", label: "Show" },
  { value: "blur", label: "Blur" },
  { value: "hide", label: "Hide" },
];

/** How posts show, as the gallery's View menu: their layout, then what shows, A–Z. */
export function ViewMenu() {
  return (
    <Menu
      label="View"
      items={() => [
        ...LAYOUTS.map((l, i) => ({
          section: i ? undefined : "Layout",
          label: l.label,
          checked: prefs.display === l.value,
          onSelect: () => savePrefs({ display: l.value }),
        })),
        ...(prefs.display === "feed"
          ? []
          : [captions(prefs.captions, (on) => savePrefs({ captions: on }))]),
        {
          label: "Media Only",
          description: "Skips posts without media.",
          checked: prefs.mediaOnly,
          toggle: true,
          onSelect: () => savePrefs({ mediaOnly: !prefs.mediaOnly }),
        },
        choice("NSFW", undefined, VEILS, prefs.nsfw, (nsfw) => savePrefs({ nsfw })),
        choice("Spoilers", undefined, VEILS, prefs.spoilers, (spoilers) => savePrefs({ spoilers })),
      ]}
      trigger={(p) => (
        <Button {...p} variant="ghost" label="View" class="relative">
          <Icon of={LayoutGrid} />
          <Show when={hiding()}>
            <CountBadge count={hiding()} />
          </Show>
        </Button>
      )}
    />
  );
}

/** What is chosen in Filters, removed at a tap. */
const Chosen = (props: { inline?: boolean }) => (
  <div class="shrink-0 empty:hidden">
    <ActiveFilters active={prefs.hideImported} inline={props.inline}>
      <FilterChip label="Hide Imported" onRemove={() => savePrefs({ hideImported: false })} />
    </ActiveFilters>
  </div>
);

/** Filters, as Civitai's: its chips follow it on desktop and lead its panel on a phone. */
export function Filters() {
  return (
    <>
      <FilterPopup active={+prefs.hideImported} onReset={() => savePrefs({ hideImported: false })}>
        <Show when={!desktop()}>
          <Chosen />
        </Show>
        <SwitchRow
          label="Hide Imported"
          hint="Skips posts already imported."
          checked={prefs.hideImported}
          onChange={(hideImported) => savePrefs({ hideImported })}
        />
      </FilterPopup>
      <Show when={desktop()}>
        <Chosen inline />
      </Show>
    </>
  );
}
