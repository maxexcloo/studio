import { createSignal, For, onSettled, Show } from "solid-js";

import { sortedBy } from "../../lib/sort";
import { ready } from "../../queries/client";
import { usePageCounts } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { FacetChoices, type FilterFacet, RATING_OPTIONS } from "../../ui/filter-popup";
import { Section } from "../../ui/group";
import { Guard } from "../../ui/guard";
import { FacetValues } from "./facet-values";
import { TITLES, useShownFacets } from "./facets";
import { COMPARISONS, LENGTHS, RANGES, VIEWED } from "./filters";
import { isImportedView } from "./link";
import { choices, choose, viewIsRating, type Choices, type Kind } from "./state";

const options = (o: Record<string, string>) =>
  Object.entries(o).map(([value, label]) => ({ value, label }));

/** Every filter with its choices in view at once, applied as picked; nothing to open first. */
export function FilterBody(props: { kind: Kind }) {
  const c = () => choices(props.kind);
  const me = useMe();
  const facets = useShownFacets(() => props.kind);
  const pages = usePageCounts(() => props.kind);
  // Comparisons narrows only a gallery that holds both compared items and others, so never imported views or Comparisons.
  const compared = () => {
    const counts = ready(pages);
    return (
      !isImportedView(c().view) &&
      c().view !== "comparisons" &&
      (!!c().comparison || (!!counts && counts.compared > 0 && counts.compared < counts.all))
    );
  };
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
  // The filters mount once the panel has painted, then one facet a frame, so no frame is long.
  const [step, setStep] = createSignal(0, { ownedWrite: true });
  onSettled(() => {
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(next)));
    const next = () => {
      setStep((n) => n + 1);
      if (step() <= Object.keys(TITLES).length) frame = requestAnimationFrame(next);
    };
    return () => cancelAnimationFrame(frame);
  });
  const singles = (): FilterFacet[] => [
    ...(hasPlugin(me, "compare") && compared()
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
      scale: true,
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
            scale: true,
            value: c().length === "any" ? "" : c().length,
            options: Object.entries(LENGTHS).map(([value, l]) => ({ value, label: l.label })),
            onChange: (v: string) => set({ length: (v || "any") as Choices["length"] }),
          },
        ]
      : []),
    // Liked and Disliked are ratings already.
    ...(viewIsRating(c())
      ? []
      : [
          {
            title: "Rating",
            value: c().rating,
            options: RATING_OPTIONS,
            onChange: (v: string) => set({ rating: v as Choices["rating"] }),
          },
        ]),
    ...(props.kind !== "audio" && !isImportedView(c().view)
      ? [
          {
            title: "Versions",
            value: c().originals ? "originals" : "",
            options: [{ value: "originals", label: "Originals Only" }],
            onChange: (v: string) => set({ originals: !!v }),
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
      <Guard compact what="the other filters">
        <facets.Failure />
      </Guard>
      <div
        aria-hidden="true"
        class="pointer-events-none sticky -bottom-4 -mx-4 h-6 bg-linear-to-t from-overlay to-transparent"
      />
    </Show>
  );
}
