import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import type { FilterFacet } from "./filter-facets";
import { Menu, type MenuItem } from "./menu";
import { RemoveButton } from "./remove-button";

/** One active filter, which its ✕ removes; with a `menu`, its label opens the filter's choices. */
export function FilterChip(props: { label: string; onRemove: () => void; menu?: MenuItem[] }) {
  return (
    <span class="flex h-8 max-w-full shrink-0 items-center rounded-md bg-default text-sm">
      <Show when={props.menu} fallback={<span class="truncate pl-3">{props.label}</span>}>
        <Menu
          label={props.label}
          placement="bottom-start"
          items={() => props.menu!}
          trigger={(p) => (
            <button
              {...p}
              type="button"
              class="flex h-full min-w-0 touch-target cursor-pointer items-center rounded-md pl-3 outline-none focus-visible:status-focused"
            >
              <span class="truncate">{props.label}</span>
            </button>
          )}
        />
      </Show>
      <RemoveButton label={`Remove ${props.label}`} onRemove={props.onRemove} class="h-full w-8" />
    </span>
  );
}

/** The active filters under a toolbar, one tap each to remove; nothing when none. */
export function ActiveFilters(props: {
  active: unknown;
  children: JSX.Element;
  /** In the toolbar's row, scrolling sideways rather than wrapping under it. */
  inline?: boolean;
  class?: string;
}) {
  return (
    <Show when={props.active}>
      <div
        class={[
          "flex gap-2",
          props.inline
            ? "min-w-0 items-center overflow-x-auto no-scrollbar"
            : "flex-wrap pb-3 pointer-coarse:gap-y-3",
          props.class,
        ]}
      >
        {props.children}
      </div>
    </Show>
  );
}

/** A Filters panel's chosen facets as chips, in the panel's order, right under a Settings section's toolbar. */
export const FacetChips = (props: { facets: FilterFacet[] }) => (
  <ActiveFilters active={props.facets.some((f) => f.value)} class="-mt-5 pb-0">
    <For each={props.facets.filter((f) => f.value)} keyed={(f) => f.title}>
      {(f) => (
        <FilterChip
          label={f().options.find((o) => o.value === f().value)?.label ?? f().value}
          onRemove={() => f().onChange("")}
        />
      )}
    </For>
  </ActiveFilters>
);
