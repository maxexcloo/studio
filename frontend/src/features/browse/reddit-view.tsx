import type { JSX } from "@solidjs/web";
import { SlidersHorizontal } from "lucide";
import { For, Show } from "solid-js";

import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { hiding, prefs, savePrefs, type Layout, type Veil } from "./reddit-state";

const Choice = (props: { label: string; children: JSX.Element }) => (
  <div class="space-y-1.5 py-2">
    <p class="text-xs text-muted">{props.label}</p>
    {props.children}
  </div>
);

const VEILS: { value: Veil; label: string }[] = [
  { value: "show", label: "Show" },
  { value: "blur", label: "Blur" },
  { value: "hide", label: "Hide" },
];

/** How posts show: their layout and size, and which are left out. Each choice applies as made. */
export function ViewPopup() {
  return (
    <Popup
      title="View"
      placement="bottom-end"
      trigger={(p) => (
        <Button {...p} variant={hiding() ? "secondary" : "ghost"} label="View" class="relative">
          <Icon of={SlidersHorizontal} />
          <Show when={hiding()}>
            <CountBadge count={hiding()} />
          </Show>
        </Button>
      )}
    >
      {() => (
        <div>
          <Choice label="Layout">
            <Segmented<Layout>
              label="Layout"
              class="w-full"
              value={prefs.layout}
              onChange={(layout) => savePrefs({ layout })}
              options={[
                { value: "masonry", label: "Masonry" },
                { value: "grid", label: "Grid" },
                { value: "feed", label: "Feed" },
              ]}
            />
          </Choice>
          <Show when={prefs.layout !== "feed"}>
            <Choice label="Size">
              <Segmented
                label="Size"
                class="w-full"
                value={prefs.size}
                onChange={(size) => savePrefs({ size })}
                options={[
                  { value: "small", label: "Small" },
                  { value: "medium", label: "Medium" },
                  { value: "large", label: "Large" },
                ]}
              />
            </Choice>
          </Show>
          <For
            each={
              [
                { key: "nsfw", label: "NSFW" },
                { key: "spoilers", label: "Spoilers" },
              ] as const
            }
            keyed={(c) => c.key}
          >
            {(c) => (
              <Choice label={c().label}>
                <Segmented<Veil>
                  label={c().label}
                  class="w-full"
                  value={prefs[c().key]}
                  onChange={(v) => savePrefs({ [c().key]: v })}
                  options={VEILS}
                />
              </Choice>
            )}
          </For>
          <div class="pt-1">
            <Show when={prefs.layout !== "feed"}>
              <SwitchRow
                label="Titles"
                checked={prefs.titles}
                onChange={(titles) => savePrefs({ titles })}
              />
            </Show>
            <SwitchRow
              label="Media Only"
              checked={prefs.mediaOnly}
              onChange={(mediaOnly) => savePrefs({ mediaOnly })}
            />
            <SwitchRow
              label="Hide Imported"
              checked={prefs.hideImported}
              onChange={(hideImported) => savePrefs({ hideImported })}
            />
          </div>
        </div>
      )}
    </Popup>
  );
}
