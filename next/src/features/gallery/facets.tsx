import { createMemo, For, Show } from "solid-js";
import type { StoreFacetValue } from "studio-web/types";

import { useFacets } from "../../queries/media";
import { modelName, useCloudModels, useModels } from "../../queries/models";
import { dataTrue } from "../../ui/state";
import { originName } from "./origins";
import { choices, choose, filterOf, transient, type Facet, type Kind } from "./state";

export const TITLES: Record<Facet, string> = {
  model: "Model",
  lora: "LoRA",
  aspect: "Aspect Ratio",
  size: "Size",
  origin: "Origin",
  tag: "Tag",
};
export const KEYS: Record<Facet, "models" | "loras" | "aspects" | "sizes" | "origins" | "tags"> = {
  model: "models",
  lora: "loras",
  aspect: "aspects",
  size: "sizes",
  origin: "origins",
  tag: "tags",
};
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
      <For each={props.values}>
        {(v) => (
          <button
            type="button"
            aria-pressed={props.selected.includes(v.value) ? "true" : "false"}
            data-selected={dataTrue(props.selected.includes(v.value))}
            onClick={() => toggle(v.value)}
            class="toggle-button toggle-button--default gap-1.5 rounded-full!"
          >
            {props.name(v.value)}
            <span class="text-xs text-muted tabular-nums">{v.count}</span>
          </button>
        )}
      </For>
    </div>
  );
}

/** A facet's values, grouped by model family for Models. */
export function FacetValues(props: { kind: Kind; facet: Facet; values: StoreFacetValue[] }) {
  const models = useModels(),
    cloud = useCloudModels();
  const c = () => choices(props.kind);
  const name = (v: string) =>
    props.facet === "model"
      ? modelName(ready(models), v)
      : props.facet === "origin"
        ? originName(v)
        : v;
  const groups = createMemo(() => {
    if (props.facet !== "model") return [{ family: "", values: props.values }];
    const by = new Map<string, StoreFacetValue[]>();
    for (const v of props.values) {
      const family = ready(cloud)?.some((m) => m.id === v.value)
        ? "Cloud"
        : (ready(models)?.find((m) => m.id === v.value)?.familyName ?? "Other");
      by.set(family, [...(by.get(family) ?? []), v]);
    }
    return [...by].map(([family, values]) => ({ family, values }));
  });
  return (
    <div class="space-y-2">
      <For each={groups()}>
        {(g) => (
          <>
            <Show when={g.family && groups().length > 1}>
              <p class="text-xs text-muted">{g.family}</p>
            </Show>
            <Values
              label={TITLES[props.facet]}
              values={g.values}
              selected={c()[props.facet]}
              name={name}
              onChange={(v) => choose(props.kind, { [props.facet]: v })}
            />
          </>
        )}
      </For>
    </div>
  );
}

/** The facets that would narrow the list: more than one value, or one already chosen. */
export function Facets(props: { kind: Kind }) {
  const facets = useFacets(() => filterOf(props.kind, choices(props.kind), transient(props.kind)));
  const c = () => choices(props.kind);
  const shown = () =>
    (Object.keys(TITLES) as Facet[]).filter(
      (f) => (facets.data?.[KEYS[f]]?.length ?? 0) > 1 || c()[f].length,
    );
  return (
    <For each={shown()}>
      {(f) => (
        <section class="space-y-2">
          <h3 class="text-sm font-medium">
            {TITLES[f]}
            {f === "tag" ? "s" : ""}
          </h3>
          <FacetValues kind={props.kind} facet={f} values={facets.data?.[KEYS[f]] ?? []} />
        </section>
      )}
    </For>
  );
}

export function FacetEdit(props: { kind: Kind; facet: Facet }) {
  const facets = useFacets(() => filterOf(props.kind, choices(props.kind), transient(props.kind)));
  return (
    <FacetValues
      kind={props.kind}
      facet={props.facet}
      values={facets.data?.[KEYS[props.facet]] ?? []}
    />
  );
}
