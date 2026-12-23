import { LayoutGrid } from "lucide";
import { Show } from "solid-js";

import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { choice } from "../../ui/menu-items";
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

/** How posts show, as the gallery's View menu: their layout, what each shows, then which are veiled or left out. */
export function ViewMenu() {
  const toggle = (
    label: string,
    description: string,
    key: "titles" | "mediaOnly" | "hideImported",
  ): MenuItem => ({
    label,
    description,
    checked: prefs[key],
    toggle: true,
    onSelect: () => savePrefs({ [key]: !prefs[key] }),
  });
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
        {
          ...toggle("Hide Imported", "Skips posts already imported.", "hideImported"),
          section: "Show",
        },
        toggle("Media Only", "Skips posts without media.", "mediaOnly"),
        ...(prefs.display === "feed"
          ? []
          : [toggle("Titles", "Each tile's title and place.", "titles")]),
        {
          ...choice("NSFW", undefined, VEILS, prefs.nsfw, (nsfw) => savePrefs({ nsfw })),
          section: "Flagged Posts",
        },
        choice("Spoilers", undefined, VEILS, prefs.spoilers, (spoilers) => savePrefs({ spoilers })),
      ]}
      trigger={(p) => (
        <Button {...p} variant={hiding() ? "secondary" : "ghost"} label="View" class="relative">
          <Icon of={LayoutGrid} />
          <Show when={hiding()}>
            <CountBadge count={hiding()} />
          </Show>
        </Button>
      )}
    />
  );
}
