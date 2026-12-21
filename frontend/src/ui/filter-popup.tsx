import type { JSX } from "@solidjs/web";
import { SlidersHorizontal } from "lucide";
import { For, Show } from "solid-js";

import { Button } from "./button";
import { ToggleChip } from "./chips";
import { CountBadge } from "./count-badge";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";
import { byFamily, defaultRow, group } from "./menu-items";
import { UseDefault } from "./picker-chip";
import { Popup } from "./popup";

/** A single-choice filter: Any (the empty value), then each option. */
export type FilterFacet = {
  title: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

/** Ratings' names wherever one is shown or filtered on. */
export const RATINGS = { star: "Liked", neutral: "Unrated", hide: "Disliked" } as const;
/** The rating filter's options; Any (no rating filter) goes before them. */
export const RATING_OPTIONS = (Object.keys(RATINGS) as (keyof typeof RATINGS)[]).map((value) => ({
  value,
  label: RATINGS[value],
}));

/** A titled filter, its choices in view. */
export const FilterSection = (props: { title: string; children: JSX.Element }) => (
  <section class="space-y-2">
    <h3 class="text-xs text-muted">{props.title}</h3>
    {props.children}
  </section>
);

/** A single-choice filter's choices, Any then each option, as one radio group of chips. */
export const FacetChoices = (props: FilterFacet) => (
  <div role="radiogroup" aria-label={props.title} class="flex flex-wrap gap-2">
    <For each={[{ value: "", label: "Any" }, ...props.options]} keyed={(o) => o.value}>
      {(o) => (
        <ToggleChip
          radio
          pressed={props.value === o().value}
          onChange={() => props.onChange(o().value)}
        >
          {o().label}
        </ToggleChip>
      )}
    </For>
  </div>
);

/** A filter on one model: Any, then the models under their families' headings, as every model picker lists them. */
export function ModelChoices(props: {
  value: string;
  models: { id: string; name: string; family: string }[];
  onChange: (id: string) => void;
}) {
  const families = () => {
    const out: { family: string; models: { id: string; name: string }[] }[] = [];
    for (const m of byFamily(props.models, (m) => m)) {
      if (m.section !== undefined) out.push({ family: m.section, models: [] });
      out.at(-1)!.models.push(m);
    }
    return out;
  };
  const Chip = (p: { id: string; label: string }) => (
    <ToggleChip radio pressed={props.value === p.id} onChange={() => props.onChange(p.id)}>
      {p.label}
    </ToggleChip>
  );
  return (
    <FilterSection title="Model">
      <div role="radiogroup" aria-label="Model" class="space-y-2">
        <div class="flex flex-wrap gap-2">
          <Chip id="" label="Any" />
        </div>
        <For each={families()} keyed={(f) => f.family}>
          {(f) => (
            <>
              <p class="text-xs text-muted">{f().family}</p>
              <div class="flex flex-wrap gap-2">
                <For each={f().models} keyed={(m) => m.id}>
                  {(m) => <Chip id={m().id} label={m().name} />}
                </For>
              </div>
            </>
          )}
        </For>
      </div>
    </FilterSection>
  );
}

/** Single-choice filters, each titled, its choices in view. */
export const FilterFacets = (props: { facets: FilterFacet[] }) => (
  <For each={props.facets} keyed={(f) => f.title}>
    {(f) => (
      <FilterSection title={f().title}>
        <FacetChoices {...f()} />
      </FilterSection>
    )}
  </For>
);

/** The Filters button, its badge counting the filters in use. */
const trigger = (p: object, props: { active: number; disabled?: boolean }): JSX.Element => (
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
);

/** Filters as a menu of checked choices under Use Default, greyed out while none is in use. */
export const FilterMenu = (props: {
  active: number;
  items: MenuItem[];
  onReset: () => void;
  disabled?: boolean;
}) => (
  <Menu
    label="Filters"
    items={() => [defaultRow(!!props.active, props.onReset), ...group(props.items)]}
    trigger={(p) => trigger(p, props)}
  />
);

/**
 * The Filters button and its panel: every choice in view, applied as made, with no footer; Use
 * Default in the title row clears them all, greyed out while none is in use.
 */
export function FilterPopup(props: {
  active: number;
  onReset: () => void;
  /** Whether Use Default has anything to put back, where the defaults narrow; else any filter in use. */
  changed?: boolean;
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
      actions={<UseDefault disabled={!(props.changed ?? props.active)} onClick={props.onReset} />}
      trigger={(p) => trigger(p, props)}
    >
      {() => <div class="space-y-4">{props.children}</div>}
    </Popup>
  );
}
