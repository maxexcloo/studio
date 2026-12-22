import { For, Show } from "solid-js";

import { ready } from "../../queries/client";
import { modelName, useModels } from "../../queries/models";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { RATINGS } from "../../ui/filter-popup";
import { TITLES, useShownFacets } from "./facets";
import { COMPARISONS, LENGTHS, RANGES, VIEWED } from "./filters";
import { originName } from "./origins";
import { choices, choose, setTransient, SIMILAR, transient, type Facet, type Kind } from "./state";

const threadName = (ref: string) => (ref.startsWith("trail:") ? "Iterate" : "Chat");

/** Active filters as chips: in the toolbar's row on desktop, under it on phones. */
export function FilterChips(props: { kind: Kind; inline?: boolean }) {
  const models = useModels();
  const c = () => choices(props.kind);
  const t = () => transient(props.kind);
  const facetChips = () =>
    (Object.keys(TITLES) as Facet[]).flatMap((f) => c()[f].map((v) => ({ f, v })));
  // The counts name only a chosen value, so a gallery with none chosen doesn't read them: they
  // list every tag, and every item made rereads them.
  const facets = useShownFacets(
    () => props.kind,
    () => facetChips().length > 0,
  );
  // A facet's own label names a Library record however its items spell it.
  const name = (f: Facet, v: string) =>
    facets.values(f).find((x) => x.value === v)?.label ??
    (f === "model" ? modelName(ready(models), v) : f === "origin" ? originName(v) : v);
  const any = () =>
    facetChips().length ||
    c().date ||
    c().rating ||
    c().viewed ||
    c().comparison ||
    c().originals ||
    c().length !== "any" ||
    Object.keys(t()).length;
  return (
    <ActiveFilters inline={props.inline} active={any()}>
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
        {(thread) => (
          <FilterChip
            label={
              thread().title
                ? `${threadName(thread().ref)}: ${thread().title}`
                : `From ${threadName(thread().ref)}`
            }
            onRemove={() => setTransient(props.kind, { ...t(), thread: undefined })}
          />
        )}
      </Show>
      <Show when={t().similar}>
        {(s) => (
          <FilterChip
            label={`Similar to ${s().title}`}
            menu={(Object.keys(SIMILAR) as (keyof typeof SIMILAR)[]).map((k) => ({
              label: SIMILAR[k],
              checked: c().similar === k,
              onSelect: () => choose(props.kind, { similar: k }),
            }))}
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
            onRemove={() =>
              choose(props.kind, { [chip().f]: c()[chip().f].filter((v) => v !== chip().v) })
            }
          />
        )}
      </For>
      <Show when={c().date}>
        <FilterChip
          label={RANGES[c().date as keyof typeof RANGES].label}
          onRemove={() => choose(props.kind, { date: "" })}
        />
      </Show>
      <Show when={c().length !== "any"}>
        <FilterChip
          label={LENGTHS[c().length as keyof typeof LENGTHS].label}
          onRemove={() => choose(props.kind, { length: "any" })}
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
