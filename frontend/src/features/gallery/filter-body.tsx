import { createSignal, For, Loading, onSettled } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { type FilterFacet, FilterFacets, FilterSection } from "../../ui/filter-popup";
import { SwitchRow } from "../../ui/switch";
import { FacetEdit, TITLES, useShownFacets } from "./facets";
import {
  choices,
  choose,
  COMPARISONS,
  LENGTHS,
  RANGES,
  RATING_OPTIONS,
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
  // The panel paints first; the facets, often hundreds of chips, render once it has.
  const [painted, setPainted] = createSignal(false, { ownedWrite: true });
  onSettled(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => (timer = window.setTimeout(() => setPainted(true))));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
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
    ...(c().view !== "review"
      ? [
          {
            title: "Rating",
            value: c().rating,
            options: RATING_OPTIONS,
            onChange: (v: string) => set({ rating: v as Choices["rating"] }),
          },
        ]
      : []),
    {
      title: "Viewed",
      value: c().viewed,
      options: options(VIEWED),
      onChange: (v) => set({ viewed: v as Choices["viewed"] }),
    },
  ];
  return (
    <>
      <FilterFacets facets={singles()} />
      <SwitchRow
        label="Originals Only"
        hint="Leave out edits, upscales and versions"
        checked={c().originals}
        onChange={(originals) => set({ originals })}
      />
      <Loading fallback={<LoadingState label="Counting" />}>
        <For each={painted() ? facets() : []}>
          {(f) => (
            <FilterSection title={TITLES[f]}>
              <FacetEdit kind={props.kind} facet={f} />
            </FilterSection>
          )}
        </For>
      </Loading>
    </>
  );
}
