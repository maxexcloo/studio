import { createSignal, For, onSettled, Show } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import {
  type FilterFacet,
  FilterFacets,
  FilterSection,
  RATING_OPTIONS,
} from "../../ui/filter-popup";
import { SwitchRow } from "../../ui/switch";
import { FacetValues, TITLES, useShownFacets } from "./facets";
import {
  choices,
  choose,
  COMPARISONS,
  LENGTHS,
  RANGES,
  VIEWED,
  type Choices,
  type Kind,
} from "./state";

const options = (o: Record<string, string>) =>
  Object.entries(o).map(([value, label]) => ({ value, label }));

/** Every filter with its choices in view at once, applied as picked; nothing to open first. */
export function FilterBody(props: { kind: Kind }) {
  const c = () => choices(props.kind);
  const me = useMe();
  const facets = useShownFacets(() => props.kind);
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
  // The filters mount once the panel has painted, so opening Filters is one short frame.
  const [painted, setPainted] = createSignal(false);
  onSettled(() => {
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setPainted(true)));
    return () => cancelAnimationFrame(frame);
  });
  // A–Z by title; each filter's choices keep their scale's order.
  const singles = (): FilterFacet[] => [
    ...(hasPlugin(me, "compare")
      ? [
          {
            title: "Comparisons",
            value: c().comparison,
            options: options(COMPARISONS),
            onChange: (v: string) => set({ comparison: v as Choices["comparison"] }),
          },
        ]
      : []),
    {
      title: "Date",
      value: c().date,
      options: Object.entries(RANGES).map(([value, r]) => ({
        value,
        label: r.label.replace("Past ", ""),
      })),
      onChange: (v) => set({ date: v as Choices["date"] }),
    },
    ...(props.kind === "video"
      ? [
          {
            title: "Length",
            value: c().length === "any" ? "" : c().length,
            options: Object.entries(LENGTHS).map(([value, l]) => ({ value, label: l.label })),
            onChange: (v: string) => set({ length: (v || "any") as Choices["length"] }),
          },
        ]
      : []),
    {
      title: "Rating",
      value: c().rating,
      options: RATING_OPTIONS,
      onChange: (v: string) => set({ rating: v as Choices["rating"] }),
    },
    {
      title: "Viewed",
      value: c().viewed,
      options: options(VIEWED),
      onChange: (v) => set({ viewed: v as Choices["viewed"] }),
    },
  ];
  return (
    <Show when={painted()}>
      <FilterFacets facets={singles()} />
      <SwitchRow
        label="Originals Only"
        hint="Leave out edits, upscales and versions"
        checked={c().originals}
        onChange={(originals) => set({ originals })}
      />
      <For each={facets.shown()}>
        {(f) => (
          <FilterSection title={TITLES[f]}>
            <FacetValues kind={props.kind} facet={f} values={facets.values(f)} />
          </FilterSection>
        )}
      </For>
    </Show>
  );
}
