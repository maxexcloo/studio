import { Tabs as KTabs } from "@kobalte/core/tabs";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { dataTrue } from "./state";

/** HeroUI's tab list on Kobalte tabs; content is the caller's, switched by `value`. */
export function TabList<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  label: string;
  class?: string;
  /** Tighter tabs, for a header that is short of width. */
  compact?: boolean;
}) {
  return (
    <KTabs value={props.value} onChange={(v) => props.onChange(v as T)} class={props.class}>
      <div class="tabs__list-container overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
        <KTabs.List
          aria-label={props.label}
          class="tabs__list isolate"
          data-orientation="horizontal"
        >
          <For each={props.options}>
            {(o) => (
              <KTabs.Trigger
                value={o.value}
                data-selected={dataTrue(props.value === o.value)}
                class={["tabs__tab gap-1.5 whitespace-nowrap", { "px-2": props.compact }]}
              >
                <Show when={props.value === o.value}>
                  <span class="tabs__indicator" />
                </Show>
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

/** A category list beside its panel: vertical tabs with an optional badge; `children` renders the chosen panel. */
export function SideTabs<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  label: string;
  class?: string;
  children: (value: T) => JSX.Element;
}) {
  return (
    <KTabs
      orientation="vertical"
      value={props.value}
      onChange={(v) => props.onChange(v as T)}
      class={["flex gap-3", props.class]}
    >
      <KTabs.List
        aria-label={props.label}
        class="flex w-32 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-separator pr-2 md:w-36"
      >
        <For each={props.options}>
          {(o) => (
            <KTabs.Trigger
              value={o.value}
              data-selected={dataTrue(props.value === o.value)}
              class="flex min-h-9 items-center justify-between gap-1 pointer-coarse:min-h-11 rounded-lg px-2 text-left text-sm data-[selected=true]:bg-default data-[selected=true]:font-medium hover:bg-default/60"
            >
              <span class="truncate">{o.label}</span>
              {o.count ? (
                <span class="rounded-full bg-foreground px-1.5 text-xs leading-4 text-background tabular-nums">
                  {o.count}
                </span>
              ) : null}
            </KTabs.Trigger>
          )}
        </For>
      </KTabs.List>
      <KTabs.Content value={props.value} class="min-w-0 flex-1 overflow-y-auto">
        {props.children(props.value)}
      </KTabs.Content>
    </KTabs>
  );
}
