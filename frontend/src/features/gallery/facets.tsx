import { createMemo, createSignal, For, Show } from "solid-js";

import type { StoreFacetValue } from "../../api/types.gen";
import { useFacets } from "../../queries/media";
import { modelName, useCloudModels, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { ToggleChip } from "../../ui/chips";
import { originName } from "./origins";
import { choices, choose, filterOf, transient, type Facet, type Kind } from "./state";

/** The facets' titles, in the filters' A–Z order. */
export const TITLES: Record<Facet, string> = {
  aspect: "Aspect Ratio",
  lora: "LoRA",
  model: "Model",
  origin: "Origin",
  size: "Size",
  tag: "Tag",
};
const KEYS: Record<Facet, "models" | "loras" | "aspects" | "sizes" | "origins" | "tags"> = {
  model: "models",
  lora: "loras",
  aspect: "aspects",
  size: "sizes",
  origin: "origins",
  tag: "tags",
};
// Tags run to thousands; the most used show until Show All.
const TAG_LIMIT = 20;
export const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** Toggle chips with counts. */
function Values(props: {
  label: string;
  values: StoreFacetValue[];
  selected: string[];
  name: (v: string) => string;
  onChange: (v: string[]) => void;
}) {
  const toggle = (v: string) =>
    props.onChange(
      props.selected.includes(v) ? props.selected.filter((x) => x !== v) : [...props.selected, v],
    );
  return (
    <div role="group" aria-label={props.label} class="flex flex-wrap gap-2">
      <For each={props.values} keyed={(v) => v.value}>
        {(v) => (
          <ToggleChip
            pressed={props.selected.includes(v().value)}
            onChange={() => toggle(v().value)}
          >
            <span class="min-w-0 truncate">{props.name(v().value)}</span>
            <span class="text-xs text-muted tabular-nums">{v().count}</span>
          </ToggleChip>
        )}
      </For>
    </div>
  );
}

/** A facet's values A–Z, grouped by model family for Models; Tags show the most used and the chosen. */
export function FacetValues(props: { kind: Kind; facet: Facet; values: StoreFacetValue[] }) {
  const models = useModels(),
    cloud = useCloudModels();
  const c = () => choices(props.kind);
  const [all, setAll] = createSignal(false);
  const capped = () => props.facet === "tag" && !all() && props.values.length > TAG_LIMIT;
  const values = createMemo(() => {
    if (!capped()) return props.values;
    const top = new Set(
      props.values
        .toSorted((a, b) => b.count - a.count)
        .slice(0, TAG_LIMIT)
        .map((v) => v.value),
    );
    return props.values.filter((v) => top.has(v.value) || c().tag.includes(v.value));
  });
  const name = (v: string) =>
    props.facet === "model"
      ? modelName(ready(models), v)
      : props.facet === "origin"
        ? originName(v)
        : v;
  const groups = createMemo(() => {
    const label = new Map(values().map((v) => [v.value, name(v.value)]));
    const sorted = values().toSorted((a, b) =>
      label.get(a.value)!.localeCompare(label.get(b.value)!, undefined, { numeric: true }),
    );
    if (props.facet !== "model") return [{ family: "", values: sorted }];
    const by = new Map<string, StoreFacetValue[]>();
    for (const v of sorted) {
      const family = ready(cloud)?.some((m) => m.id === v.value)
        ? "Cloud"
        : (ready(models)?.find((m) => m.id === v.value)?.familyName ?? "Other");
      by.set(family, [...(by.get(family) ?? []), v]);
    }
    return [...by]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([family, values]) => ({ family, values }));
  });
  return (
    <div class="space-y-2">
      <For each={groups()} keyed={(g) => g.family}>
        {(g) => (
          <>
            <Show when={g().family && groups().length > 1}>
              <p class="text-xs text-muted">{g().family}</p>
            </Show>
            <Values
              label={TITLES[props.facet]}
              values={g().values}
              selected={c()[props.facet]}
              name={name}
              onChange={(v) => choose(props.kind, { [props.facet]: v })}
            />
          </>
        )}
      </For>
      <Show when={capped()}>
        <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
          Show All ({props.values.length})
        </Button>
      </Show>
    </div>
  );
}

/** Each facet's values, and the facets that would narrow the list: more than one value, or one chosen. */
export function useShownFacets(kind: () => Kind) {
  const facets = useFacets(() => filterOf(kind(), choices(kind()), transient(kind())));
  const values = (f: Facet) => facets.data?.[KEYS[f]] ?? [];
  return {
    shown: () =>
      (Object.keys(TITLES) as Facet[]).filter(
        (f) => values(f).length > 1 || choices(kind())[f].length,
      ),
    values,
  };
}

/** One facet on its own, as its filter chip edits it. */
export function FacetEdit(props: { kind: Kind; facet: Facet }) {
  const facets = useShownFacets(() => props.kind);
  return <FacetValues kind={props.kind} facet={props.facet} values={facets.values(props.facet)} />;
}
