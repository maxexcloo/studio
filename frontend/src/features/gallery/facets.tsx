import { createMemo, createSignal, For, Show } from "solid-js";

import type { StoreFacetValue } from "../../api/types.gen";
import { createSearch } from "../../lib/search";
import { collate, sortedBy } from "../../lib/sort";
import { ready } from "../../queries/client";
import { useLibraryItems } from "../../queries/library";
import { useFacets, useTags } from "../../queries/media";
import { useCloudModels, useFamilyName, useModels } from "../../queries/models";
import { ToggleChip } from "../../ui/chips";
import { Empty } from "../../ui/empty";
import { ShowMore } from "../../ui/group";
import { familyOrder } from "../../ui/menu-items";
import { SearchField } from "../../ui/text-field";
import { listFilter } from "./filters";
import { originName } from "./origins";
import { choices, choose, viewIsOrigin, type Facet, type Kind } from "./state";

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
// A facet with more values than this is long: searchable, most used first, its first screenful shown
// (the chosen, then the most used) until Show All or a search mounts the rest.
const LONG = 12;
const TOP = 8;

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

const az = (l: Map<string, string>, a: StoreFacetValue, b: StoreFacetValue) =>
  collate(l.get(a.value)!, l.get(b.value)!);

/**
 * A facet's values, A–Z (Size small to large), short lists of Models and LoRAs grouped by family. Long
 * ones have a search field and show the most used and the chosen until Show All. One with `more` values
 * than it was given searches them in Studio.
 */
export function FacetValues(props: {
  kind: Kind;
  facet: Facet;
  values: StoreFacetValue[];
  more?: boolean;
}) {
  const models = useModels(),
    cloud = useCloudModels(),
    familyName = useFamilyName();
  const c = () => choices(props.kind);
  const [all, setAll] = createSignal(false);
  const [typed, settled, type] = createSearch();
  const q = () => (props.more ? settled() : typed().trim());
  const found = useTags(
    () => listFilter(props.kind),
    () => (props.more ? settled() : ""),
  );
  const long = () => props.values.length > LONG;
  // Studio labels a model or LoRA by its record, else as words, and a size or aspect in Title Case; the rest read better as below.
  const name = (v: StoreFacetValue) =>
    (v.label !== v.value && v.label) || (props.facet === "origin" ? originName(v.value) : v.value);
  const labels = createMemo(() => new Map(props.values.map((v) => [v.value, name(v)])));
  /** Values in the order they read; sizes already come small to large. */
  const ordered = (values: StoreFacetValue[]) =>
    props.facet === "size" ? values : sortedBy(values, name);
  const shown = createMemo(() => {
    const needle = q().toLowerCase(),
      l = labels();
    const used = (a: StoreFacetValue, b: StoreFacetValue) => b.count - a.count || az(l, a, b);
    if (needle && props.more) return ordered(ready(found) ?? []);
    if (needle)
      return ordered(props.values.filter((v) => l.get(v.value)!.toLowerCase().includes(needle)));
    if (all() || props.values.length <= TOP) return ordered(props.values);
    // The chosen, then the most used, picked in one pass rather than sorting every value.
    const chosen = c()[props.facet];
    const top: StoreFacetValue[] = [];
    for (const v of props.values) {
      if (chosen.includes(v.value)) continue;
      if (top.length === TOP && used(v, top[TOP - 1]!) >= 0) continue;
      const at = top.findIndex((t) => used(v, t) < 0);
      top.splice(at < 0 ? top.length : at, 0, v);
      top.length = Math.min(top.length, TOP);
    }
    return ordered(props.values.filter((v) => chosen.includes(v.value) || top.includes(v)));
  });
  // A LoRA's family is its base model's.
  const loras = useLibraryItems(() => "loras");
  const familyOf = (v: string) => {
    if (props.facet === "model")
      return ready(cloud)?.some((m) => m.id === v)
        ? "Cloud"
        : ready(models)?.find((m) => m.id === v)?.familyName;
    const family = (ready(loras)?.find((e) => e.id === v)?.data as { family?: string } | undefined)
      ?.family;
    return family && familyName(family);
  };
  const groups = createMemo(() => {
    if (long()) return [{ family: "", values: shown() }];
    // Sizes come small to large.
    if (props.facet === "size") return [{ family: "", values: props.values }];
    const l = labels();
    const sorted = props.values.toSorted((a, b) => az(l, a, b));
    if (props.facet !== "model" && props.facet !== "lora") return [{ family: "", values: sorted }];
    const by = new Map<string, StoreFacetValue[]>();
    for (const v of sorted) {
      const family = familyOf(v.value) || "Other";
      by.set(family, [...(by.get(family) ?? []), v]);
    }
    return [...by]
      .sort(([a], [b]) => familyOrder(a, b))
      .map(([family, values]) => ({ family, values }));
  });
  const label = (v: string) =>
    name(props.values.find((x) => x.value === v) ?? { value: v, count: 0 });
  return (
    <div class="space-y-2">
      <Show when={long()}>
        <SearchField label={`Search ${TITLES[props.facet]}s`} value={typed()} onChange={type} />
      </Show>
      <Show when={q() && !shown().length && !(props.more && found.isPending)}>
        <Empty compact>No Matches</Empty>
      </Show>
      <For each={groups()} keyed={(g) => g.family}>
        {(g) => (
          <>
            <Show when={g().family}>
              <p class="text-xs text-muted">{g().family}</p>
            </Show>
            <Values
              label={TITLES[props.facet]}
              values={g().values}
              selected={c()[props.facet]}
              name={(v) => {
                // Under its family's heading a name needn't repeat it.
                const name = label(v),
                  suffix = ` (${g().family})`;
                return g().family && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
              }}
              onChange={(v) => choose(props.kind, { [props.facet]: v })}
            />
          </>
        )}
      </For>
      <Show when={long() && !all() && !q() && props.values.length > TOP}>
        <ShowMore
          expanded={false}
          onToggle={() => setAll(true)}
          all={!props.more}
          count={props.more ? undefined : props.values.length}
        />
      </Show>
    </div>
  );
}

/**
 * Each facet's values, and the facets that would narrow the list: more than one value, or one chosen.
 * A reader that isn't `wanted` takes what is cached and keeps the counts from being reread for it.
 */
export function useShownFacets(kind: () => Kind, wanted?: () => boolean) {
  const facets = useFacets(() => listFilter(kind()), wanted);
  // Only counts that have landed are read, so the filters that need none show without them.
  const data = () => (facets.isSuccess ? facets.data : undefined);
  const values = (f: Facet) => data()?.[KEYS[f]] ?? [];
  return {
    /** Throws counts that failed to load, for the Guard around what lists them. */
    shown: () => {
      if (facets.isError) throw facets.error;
      return (Object.keys(TITLES) as Facet[]).filter(
        (f) =>
          !(f === "origin" && viewIsOrigin(choices(kind()))) &&
          (values(f).length > 1 || choices(kind())[f].length),
      );
    },
    values,
    /** Whether the gallery holds more tags than the counts list. */
    moreTags: () => !!data()?.moreTags,
  };
}
