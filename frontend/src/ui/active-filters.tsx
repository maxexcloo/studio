import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { For, Show } from "solid-js";

import type { FilterFacet } from "./filter-popup";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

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
      <button
        type="button"
        aria-label={`Remove ${props.label}`}
        title={`Remove ${props.label}`}
        onClick={() => props.onRemove()}
        class="grid h-full w-8 touch-target cursor-pointer place-items-center rounded-md text-muted outline-none hover:text-foreground focus-visible:status-focused"
      >
        <Icon of={X} class="size-3.5" />
      </button>
    </span>
  );
}

/** The active filters under a toolbar, one tap each to remove; nothing when none. */
export function ActiveFilters(props: {
  active: unknown;
  children: JSX.Element;
  /** In the toolbar's row, scrolling sideways rather than wrapping under it. */
  inline?: boolean;
}) {
  return (
    <Show when={props.active}>
      <div
        class={[
          "flex gap-2",
          props.inline
            ? "min-w-0 items-center overflow-x-auto no-scrollbar"
            : "flex-wrap pb-3 pointer-coarse:gap-y-3",
        ]}
      >
        {props.children}
      </div>
    </Show>
  );
}

/** A Filters panel's chosen facets as chips, in the panel's order. */
export const FacetChips = (props: { facets: FilterFacet[] }) => (
  <ActiveFilters active={props.facets.some((f) => f.value)}>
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
