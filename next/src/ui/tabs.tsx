import { Tabs as KTabs } from "@kobalte/core/tabs";
import { For } from "solid-js";

import { dataTrue } from "./state";

/** HeroUI's tab list on Kobalte tabs; content is the caller's, switched by `value`. */
export function TabList<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  label: string;
  class?: string;
}) {
  return (
    <KTabs value={props.value} onChange={(v) => props.onChange(v as T)} class={props.class}>
      <div class="tabs__list-container overflow-x-auto [scrollbar-width:none]">
        <KTabs.List
          aria-label={props.label}
          class="tabs__list isolate"
          data-orientation="horizontal"
        >
          <KTabs.Indicator class="tabs__indicator inset-y-1 h-auto transition-transform! duration-(--duration-base)! ease-(--ease-spring)!" />
          <For each={props.options}>
            {(o) => (
              <KTabs.Trigger
                value={o.value}
                data-selected={dataTrue(props.value === o.value)}
                class="tabs__tab gap-1.5 whitespace-nowrap"
              >
                {o.label}
                {o.count !== undefined ? (
                  <span class="text-xs text-muted tabular-nums">{o.count}</span>
                ) : null}
              </KTabs.Trigger>
            )}
          </For>
        </KTabs.List>
      </div>
    </KTabs>
  );
}
