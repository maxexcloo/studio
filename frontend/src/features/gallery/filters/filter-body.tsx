import { createSignal, For, onSettled, Show } from "solid-js";

import type { StoreFacetValue } from "../../../api/types.gen";
import { isImportedView } from "../../../app/gallery/gallery-link";
import {
  choices,
  choose,
  viewIsRating,
  type Choices,
  type Scope,
} from "../../../app/gallery/gallery-state";
import { Guard } from "../../../app/pages/guard";
import { sortedBy } from "../../../lib/lists/sort";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { FacetChoices, type FilterFacet } from "../../../ui/filters/filter-facets";
import { RATING_OPTIONS } from "../../../ui/filters/filter-popup";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { Section } from "../../../ui/rows/group";
import { FacetValues } from "./facet-values";
import { TITLES, useShownFacets } from "./facets";
import { COMPARISONS, LENGTHS, RANGES, VIEWED } from "./filters";

const options = (o: Record<string, string>) =>
  Object.entries(o).map(([value, label]) => ({ value, label }));

/** Keeps only options present in the list's facet counts, plus any currently selected value. */
const present = (
  all: { value: string; label: string }[],
  found: StoreFacetValue[] | null | undefined,
  active: string,
) => {
  const have = new Set((found ?? []).map((v) => v.value));
  return all.filter((o) => have.has(o.value) || (active && o.value === active));
};

/** Every filter with its choices in view at once, applied as picked; nothing to open first. */
export function FilterBody(props: { kind: Scope }) {
  const c = () => choices(props.kind);
  const me = useMe();
  const facets = useShownFacets(() => props.kind);
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
  // The filters mount once the panel has painted, then one facet a frame, so no frame is long.
  const [step, setStep] = createSignal(0);
  onSettled(() => {
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(next)));
    const next = () => {
      setStep((n) => n + 1);
      if (step() <= Object.keys(TITLES).length) frame = requestAnimationFrame(next);
    };
    return () => cancelAnimationFrame(frame);
  });
  const singles = (): FilterFacet[] => {
    const data = facets.raw();
    if (!data) return [];
    const comparisonOptions =
      hasPlugin(me, "compare") && !isImportedView(c().view) && c().view !== "comparisons"
        ? present(options(COMPARISONS), data.comparisons, c().comparison)
        : [];
    const dateOptions = present(
      Object.entries(RANGES).map(([value, r]) => ({
        value,
        label: r.label.replace("Past ", ""),
      })),
      data.dates,
      c().date,
    );
    const lengthValue = c().length === "any" ? "" : c().length;
    const lengthOptions =
      props.kind === "video" || (props.kind === "discards" && c().view === "video")
        ? present(
            Object.entries(LENGTHS).map(([value, l]) => ({ value, label: l.label })),
            data.lengths,
            lengthValue,
          )
        : [];
    const ratingOptions = !viewIsRating(c())
      ? present(RATING_OPTIONS, data.ratings, c().rating)
      : [];
    const viewedOptions = present(options(VIEWED), data.viewed, c().viewed);
    return [
      ...(comparisonOptions.length > 1 || c().comparison
        ? [
            {
              title: "Comparison",
              value: c().comparison,
              options: comparisonOptions,
              onChange: (v: string) => set({ comparison: v as Choices["comparison"] }),
            },
          ]
        : []),
      ...(dateOptions.length
        ? [
            {
              title: "Date",
              scale: true,
              value: c().date,
              options: dateOptions,
              onChange: (v: string) => set({ date: v as Choices["date"] }),
            },
          ]
        : []),
      ...(lengthOptions.length > 1 || lengthValue
        ? [
            {
              title: "Length",
              scale: true,
              value: lengthValue,
              options: lengthOptions,
              onChange: (v: string) => set({ length: (v || "any") as Choices["length"] }),
            },
          ]
        : []),
      // Liked and Disliked are ratings already.
      ...(ratingOptions.length > 1 || c().rating
        ? [
            {
              title: "Rating",
              value: c().rating,
              options: ratingOptions,
              onChange: (v: string) => set({ rating: v as Choices["rating"] }),
            },
          ]
        : []),
      ...(props.kind !== "audio" && !isImportedView(c().view) && (data.hasVersions || c().originals)
        ? [
            {
              title: "Versions",
              value: c().originals ? "originals" : "",
              options: [{ value: "originals", label: "Originals Only" }],
              onChange: (v: string) => set({ originals: !!v }),
            },
          ]
        : []),
      ...(viewedOptions.length > 1 || c().viewed
        ? [
            {
              title: "Viewed",
              value: c().viewed,
              options: viewedOptions,
              onChange: (v: string) => set({ viewed: v as Choices["viewed"] }),
            },
          ]
        : []),
    ];
  };
  // Every filter A–Z by its title, those with counts among the rest.
  const all = () =>
    sortedBy(
      [
        ...singles().map((single) => ({ title: single.title, single, facet: undefined })),
        ...facets
          .shown()
          .slice(0, step() - 1)
          .map((facet) => ({ title: TITLES[facet], facet, single: undefined })),
      ],
      (f) => f.title,
    );
  return (
    <Show when={step()}>
      <Show when={!facets.pending()} fallback={<LoadingState label="Loading Filters" />}>
        <Show when={all().length} fallback={<Empty compact>No Filters</Empty>}>
          <For each={all()} keyed={(f) => f.title}>
            {(f) => (
              <Section title={f().title}>
                <Show when={f().single}>{(single) => <FacetChoices {...single()} />}</Show>
                <Show when={f().facet}>
                  {(facet) => (
                    <FacetValues
                      kind={props.kind}
                      facet={facet()}
                      values={facets.values(facet())}
                      more={facet() === "tag" && facets.moreTags()}
                    />
                  )}
                </Show>
              </Section>
            )}
          </For>
        </Show>
      </Show>
      <Guard compact what="the other filters">
        <facets.Failure />
      </Guard>
      {/* The fade at its foot sits in the panel's own padding, adding no height. */}
      <div
        aria-hidden="true"
        class="pointer-events-none sticky -bottom-4 -mx-4 -my-4 h-6 bg-linear-to-t from-overlay to-transparent"
      />
    </Show>
  );
}
