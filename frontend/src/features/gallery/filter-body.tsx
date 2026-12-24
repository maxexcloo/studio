import { createSignal, For, onSettled, Show } from "solid-js";

import { ready } from "../../queries/client";
import { usePageCounts } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { type FilterFacet, FilterFacets, RATING_OPTIONS } from "../../ui/filter-popup";
import { Section } from "../../ui/group";
import { Guard } from "../../ui/guard";
import { SwitchRow } from "../../ui/switch";
import { FacetValues, TITLES, useShownFacets } from "./facets";
import { COMPARISONS, LENGTHS, RANGES, VIEWED } from "./filters";
import { choices, choose, type Choices, type Kind } from "./state";

const ORIGINALS = "Originals Only";
const options = (o: Record<string, string>) =>
  Object.entries(o).map(([value, label]) => ({ value, label }));

/** Every filter with its choices in view at once, applied as picked; nothing to open first. */
export function FilterBody(props: { kind: Kind }) {
  const c = () => choices(props.kind);
  const me = useMe();
  const facets = useShownFacets(() => props.kind);
  const pages = usePageCounts(() => props.kind);
  // Comparisons narrows only a gallery that holds both compared items and others, so never Uploads.
  const compared = () => {
    const counts = ready(pages);
    return (
      c().view !== "uploads" &&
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
  // A–Z by title; each filter's choices keep their scale's order.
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
    // Liked is a rating already.
    ...(c().view === "liked"
      ? []
      : [
          {
            title: "Rating",
            value: c().rating,
            options: RATING_OPTIONS,
            onChange: (v: string) => set({ rating: v as Choices["rating"] }),
          },
        ]),
    {
      title: "Viewed",
      value: c().viewed,
      options: options(VIEWED),
      onChange: (v) => set({ viewed: v as Choices["viewed"] }),
    },
  ];
  return (
    <Show when={step()}>
      {/* The switch keeps its A–Z place among them; the filters after these wait on their counts. */}
      <FilterFacets facets={singles().filter((f) => f.title < ORIGINALS)} />
      <SwitchRow
        label={ORIGINALS}
        hint="Leaves out edits, upscales and versions."
        checked={c().originals}
        onChange={(originals) => set({ originals })}
      />
      <FilterFacets facets={singles().filter((f) => f.title > ORIGINALS)} />
      <Guard compact what="the other filters">
        <For each={facets.shown().slice(0, step() - 1)}>
          {(f) => (
            <Section title={TITLES[f]}>
              <FacetValues
                kind={props.kind}
                facet={f}
                values={facets.values(f)}
                more={f === "tag" && facets.moreTags()}
              />
            </Section>
          )}
        </For>
      </Guard>
      <div
        aria-hidden="true"
        class="pointer-events-none sticky -bottom-4 -mx-4 h-6 bg-linear-to-t from-overlay to-transparent"
      />
    </Show>
  );
}
