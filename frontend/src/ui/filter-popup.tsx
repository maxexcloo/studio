import type { JSX } from "@solidjs/web";
import { SlidersHorizontal } from "lucide";
import { For, Show } from "solid-js";

import { Button } from "./button";
import { ToggleChip } from "./chips";
import { CountBadge } from "./count-badge";
import { Icon } from "./icon";
import { Popup } from "./popup";

/** A single-choice filter: Any (the empty value), then each option. */
export type FilterFacet = {
  title: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

/** A titled filter, its choices in view. */
export const FilterSection = (props: { title: string; children: JSX.Element }) => (
  <section class="space-y-2">
    <h3 class="text-xs text-muted">{props.title}</h3>
    {props.children}
  </section>
);

/** Single-choice filters, each titled: Any, then each option, as one radio group of chips. */
export const FilterFacets = (props: { facets: FilterFacet[] }) => (
  <For each={props.facets} keyed={(f) => f.title}>
    {(f) => (
      <FilterSection title={f().title}>
        <div role="radiogroup" aria-label={f().title} class="flex flex-wrap gap-2">
          <For each={[{ value: "", label: "Any" }, ...f().options]} keyed={(o) => o.value}>
            {(o) => (
              <ToggleChip
                radio
                pressed={f().value === o().value}
                onChange={() => f().onChange(o().value)}
              >
                {o().label}
              </ToggleChip>
            )}
          </For>
        </div>
      </FilterSection>
    )}
  </For>
);

/** The Filters button and its panel: every choice in view, applied as made, with no footer. */
export function FilterPopup(props: {
  active: number;
  children: JSX.Element;
  class?: string;
  disabled?: boolean;
}) {
  return (
    <Popup
      title="Filters"
      tall
      class={props.class ?? "w-96"}
      placement="bottom-end"
      trigger={(p) => (
        <Button
          {...p}
          variant={props.active ? "secondary" : "ghost"}
          label="Filters"
          class="relative"
          disabled={props.disabled}
        >
          <Icon of={SlidersHorizontal} />
          <Show when={props.active}>
            <CountBadge count={props.active} />
          </Show>
        </Button>
      )}
    >
      {() => <div class="space-y-4">{props.children}</div>}
    </Popup>
  );
}
