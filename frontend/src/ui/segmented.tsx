import { SegmentedControl } from "@kobalte/core/segmented-control";
import type { JSX } from "@solidjs/web";
import { For } from "solid-js";

import { TabIndicator } from "./tab-indicator";

/**
 * A segmented control: Kobalte's radio semantics drawn as a tab list. Kobalte's
 * own indicator misplaces itself in a modal that is scaling in.
 */
export function Segmented<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  /** `title` names a segment that shows only an icon. */
  options: { value: T; label: JSX.Element; title?: string }[];
  label: string;
  class?: string;
}) {
  return (
    <SegmentedControl
      value={props.value}
      onChange={(v) => v && props.onChange(v as T)}
      aria-label={props.label}
      class={["tabs__list-container inline-flex bg-default!", props.class]}
    >
      <div class="tabs__list w-full! min-w-0!" data-orientation="horizontal">
        <TabIndicator value={props.value} values={props.options.map((o) => o.value)} />
        <For each={props.options} keyed={(o) => o.value}>
          {(o) => (
            <SegmentedControl.Item
              value={o().value}
              title={o().title}
              class="tabs__tab w-auto min-w-0 flex-auto gap-1.5 px-3 max-md:px-1.5 has-focus-visible:status-focused"
            >
              <SegmentedControl.ItemInput />
              <SegmentedControl.ItemLabel class="inline-flex cursor-[inherit] items-center gap-1.5 whitespace-nowrap">
                {o().label}
              </SegmentedControl.ItemLabel>
            </SegmentedControl.Item>
          )}
        </For>
      </div>
    </SegmentedControl>
  );
}
