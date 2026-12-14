import { SegmentedControl } from "@kobalte/core/segmented-control";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { dataTrue } from "./state";

/**
 * A segmented control: Kobalte's radio semantics in HeroUI's tab styling. The indicator sits in the
 * selected item, as in HeroUI's markup; Kobalte's own misplaces itself in a modal that is scaling in.
 */
export function Segmented<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: JSX.Element }[];
  label: string;
  class?: string;
}) {
  return (
    <SegmentedControl
      value={props.value}
      onChange={(v) => v && props.onChange(v as T)}
      aria-label={props.label}
      class={["tabs__list-container inline-flex", props.class]}
    >
      <div class="tabs__list w-full! min-w-0!" data-orientation="horizontal">
        <For each={props.options}>
          {(o) => (
            <SegmentedControl.Item
              value={o.value}
              data-selected={dataTrue(props.value === o.value)}
              class="tabs__tab w-auto min-w-0 flex-auto gap-1.5 px-3 max-md:px-1.5 has-focus-visible:status-focused [&_svg]:size-4"
            >
              <SegmentedControl.ItemInput />
              <Show when={props.value === o.value}>
                <span class="tabs__indicator" />
              </Show>
              <SegmentedControl.ItemLabel class="block cursor-[inherit] whitespace-nowrap">
                {o.label}
              </SegmentedControl.ItemLabel>
            </SegmentedControl.Item>
          )}
        </For>
      </div>
    </SegmentedControl>
  );
}
