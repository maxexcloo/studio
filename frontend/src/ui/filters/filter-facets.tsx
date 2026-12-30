// What a Filters panel holds, apart from its button so the first screen loads only that.
import { For } from "solid-js";

import { sortedBy } from "../../lib/lists/sort";
import { ToggleChip } from "../buttons/chips";
import { byHeading } from "../menus/menu-items";
import { Section } from "../rows/section";

/** A single-choice filter: Any (the empty value), then each option. */
export type FilterFacet = {
  title: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  /** One option is always chosen, so there is no Any. */
  required?: boolean;
  /** Its options run along a scale, such as lengths, and keep their order rather than going A–Z. */
  scale?: boolean;
};

const inOrder = (f: FilterFacet) => (f.scale ? f.options : sortedBy(f.options, (o) => o.label));

/** A single-choice filter's choices, Any then each option, as one radio group of chips. */
export const FacetChoices = (props: FilterFacet) => (
  <div role="radiogroup" aria-label={props.title} class="flex flex-wrap gap-2">
    <For
      each={props.required ? inOrder(props) : [{ value: "", label: "Any" }, ...inOrder(props)]}
      keyed={(o) => o.value}
    >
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

/** A filter on one model: Any, then the models under their headings, as every model picker lists them. */
export function ModelChoices(props: {
  value: string;
  models: { id: string; name: string; family: string; caps?: { speed?: string } }[];
  onChange: (id: string) => void;
}) {
  const groups = () => {
    const out: { heading: string; models: { id: string; name: string }[] }[] = [];
    for (const m of byHeading(props.models, (m) => m)) {
      if (m.section !== undefined) out.push({ heading: m.section, models: [] });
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
    <Section title="Model">
      <div role="radiogroup" aria-label="Model" class="space-y-2">
        <div class="flex flex-wrap gap-2">
          <Chip id="" label="Any" />
        </div>
        <For each={groups()} keyed={(g) => g.heading}>
          {(g) => (
            <>
              <p class="text-xs text-muted">{g().heading}</p>
              <div class="flex flex-wrap gap-2">
                <For each={g().models} keyed={(m) => m.id}>
                  {(m) => <Chip id={m().id} label={m().name} />}
                </For>
              </div>
            </>
          )}
        </For>
      </div>
    </Section>
  );
}

/** Single-choice filters A–Z, each titled, its choices in view. */
export const FilterFacets = (props: { facets: FilterFacet[] }) => (
  <For each={sortedBy(props.facets, (f) => f.title)} keyed={(f) => f.title}>
    {(f) => (
      <Section title={f().title}>
        <FacetChoices {...f()} />
      </Section>
    )}
  </For>
);
