import { EyeOff, LayoutGrid } from "lucide";
import { Show } from "solid-js";

import { columnsOn, withColumns } from "../../lib/columns";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { choice, group } from "../../ui/menu-items";
import { Zoom } from "../../ui/zoom";
import { hiding, prefs, savePrefs, type Layout, type Veil } from "./reddit-state";

const LAYOUTS: { value: Layout; label: string }[] = [
  { value: "feed", label: "Feed" },
  { value: "grid", label: "Grid" },
  { value: "masonry", label: "Masonry" },
];
const VEILS: { value: Veil; label: string }[] = [
  { value: "show", label: "Show" },
  { value: "blur", label: "Blur" },
  { value: "hide", label: "Hide" },
];

/** How posts show: their layout and, but for a feed, their zoom, then which are veiled or left out. */
export function ViewPopup() {
  const toggle = (label: string, key: "titles" | "mediaOnly" | "hideImported"): MenuItem => ({
    label,
    checked: prefs[key],
    toggle: true,
    onSelect: () => savePrefs({ [key]: !prefs[key] }),
  });
  return (
    <Menu
      label="View"
      header={
        prefs.display === "feed" ? undefined : (
          <Zoom
            columns={columnsOn(prefs.columns)}
            onChange={(n) => savePrefs({ columns: withColumns(prefs.columns, n) })}
          />
        )
      }
      items={() => [
        ...LAYOUTS.map((l) => ({
          label: l.label,
          checked: prefs.display === l.value,
          onSelect: () => savePrefs({ display: l.value }),
        })),
        ...group([
          choice("NSFW", <Icon of={EyeOff} />, VEILS, prefs.nsfw, (nsfw) => savePrefs({ nsfw })),
          choice("Spoilers", <Icon of={EyeOff} />, VEILS, prefs.spoilers, (spoilers) =>
            savePrefs({ spoilers }),
          ),
        ]),
        ...group([
          toggle("Hide Imported", "hideImported"),
          toggle("Media Only", "mediaOnly"),
          ...(prefs.display === "feed" ? [] : [toggle("Titles", "titles")]),
        ]),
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
