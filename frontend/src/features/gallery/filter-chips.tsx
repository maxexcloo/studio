import { For, Loading, Show } from "solid-js";

import { ready } from "../../queries/client";
import { modelName, useModels } from "../../queries/models";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { LoadingState } from "../../ui/empty";
import { FacetChoices, RATINGS } from "../../ui/filter-popup";
import { FacetEdit, TITLES, useShownFacets } from "./facets";
import { COMPARISONS, LENGTHS, RANGES, VIEWED } from "./filters";
import { originName } from "./origins";
import {
  choices,
  choose,
  clearFilters,
  setTransient,
  transient,
  type Choices,
  type Facet,
  type Kind,
} from "./state";

/** Active filters as chips, with Clear All: in the toolbar's row on desktop, under it on phones. */
export function FilterChips(props: { kind: Kind; inline?: boolean }) {
  const models = useModels();
  const c = () => choices(props.kind);
  const t = () => transient(props.kind);
  const facets = useShownFacets(() => props.kind);
  // A facet's own label names a Library record however its items spell it.
  const name = (f: Facet, v: string) =>
    facets.values(f).find((x) => x.value === v)?.label ??
    (f === "model" ? modelName(ready(models), v) : f === "origin" ? originName(v) : v);
  const facetChips = () =>
    (Object.keys(TITLES) as Facet[]).flatMap((f) => c()[f].map((v) => ({ f, v })));
  const any = () =>
    facetChips().length ||
    c().date ||
    c().rating ||
    c().viewed ||
    c().comparison ||
    c().originals ||
    c().length !== "any" ||
    t().set ||
    t().ids ||
    t().jump ||
    t().thread;
  return (
    <ActiveFilters
      inline={props.inline}
      active={any()}
      onClear={() => {
        clearFilters(props.kind);
        setTransient(props.kind, {});
      }}
    >
      <Show when={t().jump}>
        {(j) => (
          <FilterChip
            label={`From ${j().label}`}
            onRemove={() => setTransient(props.kind, { ...t(), jump: undefined })}
          />
        )}
      </Show>
      <Show when={t().ids}>
        <FilterChip
          label="Chat Results"
          onRemove={() => setTransient(props.kind, { ...t(), ids: undefined })}
        />
      </Show>
      <Show when={t().thread}>
        <FilterChip
          label="From Chat"
          onRemove={() => setTransient(props.kind, { ...t(), thread: undefined })}
        />
      </Show>
      <Show when={t().similar}>
        {(s) => (
          <FilterChip
            label={`Similar to ${s().title}`}
            onRemove={() => setTransient(props.kind, { ...t(), similar: undefined })}
          />
        )}
      </Show>
      <Show when={t().set}>
        {(s) => (
          <FilterChip
            label={`Run: ${s().title}`}
            onRemove={() => setTransient(props.kind, { ...t(), set: undefined })}
          />
        )}
      </Show>
      <For each={facetChips()} keyed={(x) => `${x.f} ${x.v}`}>
        {(chip) => (
          <FilterChip
            label={name(chip().f, chip().v)}
            title={TITLES[chip().f]}
            onRemove={() =>
              choose(props.kind, { [chip().f]: c()[chip().f].filter((v) => v !== chip().v) })
            }
            edit={() => (
              <Loading fallback={<LoadingState label="Counting" />}>
                <FacetEdit kind={props.kind} facet={chip().f} />
              </Loading>
            )}
          />
        )}
      </For>
      <Show when={c().date}>
        <FilterChip
          label={RANGES[c().date as keyof typeof RANGES].label}
          title="Date"
          onRemove={() => choose(props.kind, { date: "" })}
          edit={(close) => (
            <FacetChoices
              title="Date"
              value={c().date}
              onChange={(date) => {
                choose(props.kind, { date: date as Choices["date"] });
                close();
              }}
              options={Object.entries(RANGES).map(([value, r]) => ({
                value,
                label: r.label.replace("Past ", ""),
              }))}
            />
          )}
        />
      </Show>
      <Show when={c().length !== "any"}>
        <FilterChip
          label={LENGTHS[c().length as keyof typeof LENGTHS].label}
          title="Length"
          onRemove={() => choose(props.kind, { length: "any" })}
          edit={(close) => (
            <FacetChoices
              title="Length"
              value={c().length}
              onChange={(length) => {
                choose(props.kind, { length: (length || "any") as Choices["length"] });
                close();
              }}
              options={Object.entries(LENGTHS).map(([value, l]) => ({ value, label: l.label }))}
            />
          )}
        />
      </Show>
      <Show when={c().rating}>
        <FilterChip
          label={RATINGS[c().rating as keyof typeof RATINGS]}
          onRemove={() => choose(props.kind, { rating: "" })}
        />
      </Show>
      <Show when={c().viewed}>
        <FilterChip
          label={VIEWED[c().viewed as keyof typeof VIEWED]}
          onRemove={() => choose(props.kind, { viewed: "" })}
        />
      </Show>
      <Show when={c().comparison}>
        <FilterChip
          label={COMPARISONS[c().comparison as keyof typeof COMPARISONS]}
          onRemove={() => choose(props.kind, { comparison: "" })}
        />
      </Show>
      <Show when={c().originals}>
        <FilterChip
          label="Originals Only"
          onRemove={() => choose(props.kind, { originals: false })}
        />
      </Show>
    </ActiveFilters>
  );
}
