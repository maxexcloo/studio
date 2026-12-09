import { ToggleGroup } from "@kobalte/core/toggle-group";
import { For } from "solid-js";

import { dataTrue } from "./state";

/** Multi-select toggle chips. */
export function Chips(props: {
  value: string[];
  onChange: (v: string[]) => void;
  options: string[];
  label: string;
}) {
  return (
    <ToggleGroup
      multiple
      value={props.value}
      onChange={props.onChange}
      aria-label={props.label}
      class="flex flex-wrap gap-2"
    >
      <For each={props.options}>
        {(o) => (
          <ToggleGroup.Item
            value={o}
            data-selected={dataTrue(props.value.includes(o))}
            class="toggle-button toggle-button--default rounded-full! data-[selected=true]:bg-foreground! data-[selected=true]:text-background!"
          >
            {o}
          </ToggleGroup.Item>
        )}
      </For>
    </ToggleGroup>
  );
}
